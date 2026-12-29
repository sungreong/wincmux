use calamine::{Data, Reader};
use parquet::file::reader::{FileReader, SerializedFileReader};
use rusqlite::{types::ValueRef, Connection, OpenFlags};
use serde_json::{json, Value};
use std::{
    io::{Cursor, Read},
    path::Path,
};
use wincmux_runtime::store::Result;

const ROWS: usize = 500;
const COLS: usize = 128;
pub mod records;
pub fn streamed(ext: &str) -> bool {
    matches!(ext, "csv" | "tsv" | "jsonl" | "ndjson")
}
const MAX_CELL: usize = 4096;
pub fn format(path: &str, p: &Value) -> Option<String> {
    if p["dataView"] != true {
        return None;
    }
    let ext = path.rsplit_once('.')?.1.to_ascii_lowercase();
    matches!(
        ext.as_str(),
        "csv"
            | "tsv"
            | "xls"
            | "xlsx"
            | "xlsm"
            | "json"
            | "jsonl"
            | "ndjson"
            | "parquet"
            | "sqlite"
            | "sqlite3"
            | "db"
    )
    .then_some(ext)
}
pub fn database(ext: &str) -> bool {
    matches!(ext, "sqlite" | "sqlite3" | "db")
}
pub fn limit(ext: &str, media: usize) -> usize {
    match ext {
        "json" | "jsonl" | "ndjson" => 2 * 1024 * 1024,
        "csv" | "tsv" => media.min(16 * 1024 * 1024),
        _ => media,
    }
}
fn offset(p: &Value) -> usize {
    p["dataOffset"]
        .as_u64()
        .unwrap_or(0)
        .min(9_007_199_254_740_991) as usize
}
fn page(ext: &str, p: &Value) -> Value {
    json!({"kind":"data","format":ext,"rows":[],"columns":[],"offset":offset(p)})
}
fn add(out: &mut Value, values: impl IntoIterator<Item = String>, budget: &mut usize) -> bool {
    let mut cells = vec![];
    for mut s in values.into_iter().take(COLS + 1) {
        if cells.len() == COLS {
            out["clipped"] = json!(true);
            break;
        }
        if s.len() > MAX_CELL {
            s.truncate(s.floor_char_boundary(MAX_CELL));
            s.push('…');
            out["clipped"] = json!(true)
        }
        *budget = budget.saturating_sub(s.len() + 4);
        cells.push(s);
    }
    let rows = out["rows"].as_array_mut().unwrap();
    if rows.len() >= ROWS || (*budget == 0 && !rows.is_empty()) {
        out["more"] = json!(true);
        return false;
    }
    rows.push(json!(cells));
    true
}
fn select(out: &mut Value, names: Vec<String>, p: &Value) -> Result<Option<String>> {
    let Some(name) = names
        .get(p["dataIndex"].as_u64().unwrap_or(0) as usize)
        .cloned()
    else {
        if names.is_empty() {
            return Ok(None);
        }
        return Err("Selection no longer exists".into());
    };
    if p["dataName"].as_str().is_some_and(|v| v != name) {
        return Err("Selection changed".into());
    }
    out["names"] = json!(names);
    out["name"] = json!(name);
    Ok(Some(name))
}
pub fn sqlite(path: &Path, ext: &str, p: &Value) -> Result<Value> {
    let mut header = [0u8; 16];
    std::fs::File::open(path)?.read_exact(&mut header)?;
    if &header != b"SQLite format 3\0" {
        return Err("Not a SQLite database".into());
    }
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    db.busy_timeout(std::time::Duration::from_millis(400))?;
    db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN")?;
    let names=db.prepare("SELECT name FROM pragma_table_list WHERE schema='main' AND type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name LIMIT 500")?.query_map([],|r|r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
    let mut out = page(ext, p);
    let Some(name) = select(&mut out, names, p)? else {
        return Ok(out);
    };
    let mut stmt = db.prepare(&format!(
        "SELECT * FROM main.\"{}\" LIMIT ?1 OFFSET ?2",
        name.replace('"', "\"\"")
    ))?;
    out["columns"] = json!(stmt
        .column_names()
        .into_iter()
        .take(COLS)
        .collect::<Vec<_>>());
    out["types"] = json!(stmt
        .columns()
        .iter()
        .take(COLS)
        .map(|c| c.decl_type().unwrap_or(""))
        .collect::<Vec<_>>());
    let n = stmt.column_count();
    if n > COLS {
        out["clipped"] = json!(true)
    }
    let mut rows = stmt.query([ROWS + 1, offset(p)])?;
    let mut budget = 1_500_000;
    while let Some(r) = rows.next()? {
        let mut cells = vec![];
        for i in 0..n.min(COLS) {
            cells.push(match r.get_ref(i)? {
                ValueRef::Null => "NULL".into(),
                ValueRef::Integer(v) => v.to_string(),
                ValueRef::Real(v) => v.to_string(),
                ValueRef::Text(v) => {
                    String::from_utf8_lossy(&v[..v.len().min(MAX_CELL + 4)]).into_owned()
                }
                ValueRef::Blob(v) => format!("BLOB ({} B)", v.len()),
            });
        }
        if !add(&mut out, cells, &mut budget) {
            break;
        }
    }
    Ok(out)
}
fn excel(buf: Vec<u8>, ext: &str, p: &Value, out: &mut Value) -> Result<()> {
    let mut budget = 1_500_000;
    if ext == "xls" {
        let mut book = calamine::Xls::new(Cursor::new(buf))?;
        let Some(name) = select(out, book.sheet_names(), p)? else {
            return Ok(());
        };
        let data = book.worksheet_range(&name)?;
        for row in data.rows().skip(offset(p)) {
            if !add(out, row.iter().map(ToString::to_string), &mut budget) {
                break;
            }
        }
        return Ok(());
    }
    let mut archive = zip::ZipArchive::new(Cursor::new(buf))?;
    if archive.len() > 10000 {
        return Err("Too many workbook entries".into());
    }
    let mut size = 0u64;
    for i in 0..archive.len() {
        size = size.saturating_add(archive.by_index_raw(i)?.size());
    }
    if size > 128 * 1024 * 1024 {
        return Err("Workbook exceeds 128 MiB uncompressed".into());
    }
    let mut book = calamine::Xlsx::new(archive.into_inner())?;
    let Some(name) = select(out, book.sheet_names(), p)? else {
        return Ok(());
    };
    let mut reader = book.worksheet_cells_reader(&name)?;
    let mut index = offset(p);
    let mut row = vec![];
    while let Some(cell) = reader.next_cell()? {
        let (r, c) = cell.get_position();
        if (r as usize) < index {
            continue;
        }
        while index < r as usize {
            if !add(out, std::mem::take(&mut row), &mut budget) {
                return Ok(());
            }
            index += 1;
        }
        if c as usize >= COLS {
            out["clipped"] = json!(true);
            continue;
        }
        if row.len() <= c as usize {
            row.resize(c as usize + 1, String::new())
        }
        row[c as usize] = Data::from(cell.get_value().clone()).to_string();
    }
    if !row.is_empty() {
        add(out, row, &mut budget);
    }
    Ok(())
}
fn parquet_rows<R: FileReader>(reader: R, p: &Value) -> Result<Value> {
    let mut out = page("parquet", p);
    let meta = reader.metadata().file_metadata();
    out["total"] = json!(meta.num_rows());
    out["columns"] = json!(meta
        .schema()
        .get_fields()
        .iter()
        .take(COLS)
        .map(|f| f.name())
        .collect::<Vec<_>>());
    out["types"] = json!(meta
        .schema()
        .get_fields()
        .iter()
        .take(COLS)
        .map(|f| if f.is_primitive() {
            format!("{:?}", f.get_physical_type())
        } else {
            "Group".into()
        })
        .collect::<Vec<_>>());
    let mut skip = offset(p);
    let mut budget = 1_500_000;
    for i in 0..reader.num_row_groups() {
        let count = reader.metadata().row_group(i).num_rows() as usize;
        if skip >= count {
            skip -= count;
            continue;
        }
        let group = reader.get_row_group(i)?;
        for row in group.get_row_iter(None)?.skip(skip) {
            let row = row?;
            if !add(
                &mut out,
                row.get_column_iter().map(|(_, v)| match v {
                    parquet::record::Field::Str(s) => s.clone(),
                    parquet::record::Field::Bytes(b) => format!("{} B", b.len()),
                    _ => v.to_string(),
                }),
                &mut budget,
            ) {
                return Ok(out);
            }
        }
        skip = 0;
    }
    Ok(out)
}
pub fn local_parquet(path: &Path, p: &Value) -> Result<Value> {
    parquet_rows(SerializedFileReader::new(std::fs::File::open(path)?)?, p)
}
pub fn decode(buf: Vec<u8>, ext: &str, p: &Value) -> Result<Value> {
    let mut out = page(ext, p);
    match ext {
        "sqlite" | "sqlite3" | "db" => {
            if buf == b"NO_SNAPSHOT" {
                return Ok(json!({"kind":"data","format":ext,"snapshotUnavailable":true}));
            }
            let tmp = tempfile::NamedTempFile::new()?;
            std::fs::write(tmp.path(), buf)?;
            return sqlite(tmp.path(), ext, p);
        }
        "parquet" => return parquet_rows(SerializedFileReader::new(bytes::Bytes::from(buf))?, p),
        "xlsx" | "xlsm" | "xls" => excel(buf, ext, p, &mut out)?,
        _ => {
            out["raw"] = json!(std::str::from_utf8(
                buf.strip_prefix(&[239, 187, 191]).unwrap_or(&buf)
            )?)
        }
    }
    Ok(out)
}
