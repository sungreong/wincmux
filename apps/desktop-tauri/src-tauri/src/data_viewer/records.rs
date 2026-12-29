use super::*;

// A read window may end inside a quoted CSV field or a UTF-8 code point.
// Only advance to a position reported by the parser, never by decoded length.
pub fn window(buf: &[u8], ext: &str, p: &Value, cap: usize) -> Result<Value> {
    let start = position(p);
    let cut = buf.len() > cap;
    let bytes = &buf[..buf.len().min(cap)];
    let mut out = page(ext, p);
    let mut used = 0;
    if matches!(ext, "csv" | "tsv") {
        let encoding = match p["dataEncoding"].as_str() {
            Some("UTF-8") => encoding_rs::UTF_8,
            Some("CP949") => encoding_rs::EUC_KR,
            _ if std::str::from_utf8(bytes).is_err_and(|e| e.error_len().is_some() || !cut) => {
                encoding_rs::EUC_KR
            }
            _ => encoding_rs::UTF_8,
        };
        out["encoding"] = json!(if encoding == encoding_rs::EUC_KR {
            "CP949"
        } else {
            "UTF-8"
        });
        let mut reader = csv::ReaderBuilder::new()
            .has_headers(false)
            .flexible(true)
            .delimiter(if ext == "tsv" { b'\t' } else { b',' })
            .from_reader(bytes);
        let mut header = start == 0;
        let mut budget = 1_500_000;
        let mut row = csv::ByteRecord::new();
        while reader.read_byte_record(&mut row)? {
            let end = reader.position().byte() as usize;
            if cut && end >= bytes.len() {
                break;
            }
            let cells = row
                .iter()
                .take(COLS + 1)
                .map(|field| {
                    let (text, errors) = encoding.decode_without_bom_handling(field);
                    if errors {
                        out["invalid"] = json!(true)
                    }
                    text.into_owned()
                })
                .collect::<Vec<_>>();
            if header {
                out["columns"] = json!(cells
                    .iter()
                    .take(COLS)
                    .map(|v| v.chars().take(256).collect::<String>())
                    .collect::<Vec<_>>());
                if cells.len() > COLS || cells.iter().any(|v| v.chars().count() > 256) {
                    out["clipped"] = json!(true)
                }
                header = false;
            } else if !add(&mut out, cells, &mut budget) {
                break;
            }
            used = end;
        }
        if !cut && !out["more"].as_bool().unwrap_or(false) {
            used = bytes.len()
        }
        if start == 0 && !cut && bytes.len() <= 512 * 1024 {
            out["raw"] = json!(encoding.decode(bytes).0)
        }
    } else {
        let mut count = 0;
        for line in bytes.split_inclusive(|b| *b == b'\n') {
            if cut && line.last() != Some(&b'\n') {
                break;
            }
            if !line.iter().all(u8::is_ascii_whitespace) {
                if count == ROWS {
                    break;
                }
                count += 1;
            }
            used += line.len();
        }
        let part = &bytes[..used];
        out["raw"] = json!(std::str::from_utf8(
            part.strip_prefix(&[239, 187, 191]).unwrap_or(part)
        )?);
        out["chunk"] = json!(true);
    }
    if used < buf.len() {
        if used == 0 {
            return Ok(json!({"kind":"data","format":ext,"limit":cap}));
        }
        out["more"] = json!(true);
        out["nextByte"] = json!(start + used as u64);
    }
    Ok(out)
}
pub fn position(p: &Value) -> u64 {
    p["dataByte"]
        .as_u64()
        .unwrap_or_default()
        .min(9_007_199_254_740_991)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn quoted_multiline_cp949_and_continuation() -> Result<()> {
        let csv = encoding_rs::EUC_KR
            .encode("항목,수량\r\n\"이름,\r\n하나\",1\r\n다음,2\r\n")
            .0;
        let a = window(&csv, "csv", &json!({}), csv.len() - 3)?;
        assert_eq!(a["rows"], json!([["이름,\r\n하나", "1"]]));
        let next = a["nextByte"].as_u64().unwrap();
        let b = window(
            &csv[next as usize..],
            "csv",
            &json!({"dataByte":next,"dataEncoding":"CP949"}),
            100,
        )?;
        assert_eq!(b["rows"], json!([["다음", "2"]]));
        Ok(())
    }
    #[test]
    fn utf8_split_never_creates_a_partial_json_record() -> Result<()> {
        let bytes = "{\"id\":1}\n\"한글\"\n".as_bytes();
        let a = window(bytes, "jsonl", &json!({}), 11)?;
        assert_eq!(a["raw"], "{\"id\":1}\n");
        assert_eq!(a["nextByte"], 9);
        Ok(())
    }
}
