"""Generate isolated viewer fixtures. Requires openpyxl, xlwt and pyarrow."""
from pathlib import Path
import sqlite3
import sys
import zipfile
import openpyxl
import xlwt
import pyarrow as pa
import pyarrow.parquet as pq

folder = Path(sys.argv[1])
folder.mkdir(exist_ok=True)
(folder / 'grid.csv').write_text('name,value\n"한글,샘플",2\nBeta,10\n', encoding='cp949')
(folder / 'grid.tsv').write_text('title\tvalue\n' + ''.join(f'row{i}\t{i}\n' for i in range(502)), encoding='utf-8')
(folder / 'grid.json').write_text('[{"id":9007199254740993,"name":"<b>text</b>"}]',encoding='utf-8')
(folder / 'grid.jsonl').write_text('{"id":123}\ninvalid\n{"id":456}',encoding='utf-8')
(folder / 'grid.ndjson').write_text('{"id":789}',encoding='utf-8')
book=openpyxl.Workbook()
book.active.append(['First', 125])
book.create_sheet('두 번째').append(['Second', 200])
book.save(folder / 'grid.xlsx')
legacy=xlwt.Workbook()
legacy.add_sheet('Sample').write(0,0,'Legacy Excel')
legacy.save(str(folder / 'grid.xls'))
with zipfile.ZipFile(folder / 'grid.xlsx') as source, zipfile.ZipFile(folder / 'grid.xlsm','w') as dest:
    for filename in source.namelist():
        content=source.read(filename)
        if filename=='[Content_Types].xml':
            content=content.replace(b'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
                                    b'application/vnd.ms-excel.sheet.macroEnabled.main+xml')
        dest.writestr(filename,content)
pq.write_table(pa.table({'label':['Columnar','Next'],'id':[1,2]}),folder / 'grid.parquet',row_group_size=1)
db=sqlite3.connect(folder / 'grid.db')
db.executescript('CREATE TABLE items (id INTEGER, name TEXT); INSERT INTO items VALUES (1,"SQLite sample");')
db.close()
for ext in ['sqlite','sqlite3']:
    (folder / ('grid.'+ext)).write_bytes((folder/'grid.db').read_bytes())
