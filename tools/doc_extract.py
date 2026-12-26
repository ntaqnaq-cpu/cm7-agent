import sys, os
p = sys.argv[1]
ext = os.path.splitext(p)[1].lower()
if ext == '.pdf':
    import pypdf
    r = pypdf.PdfReader(p)
    print("\n".join((pg.extract_text() or "") for pg in r.pages))
elif ext == '.docx':
    import docx
    d = docx.Document(p)
    print("\n".join(par.text for par in d.paragraphs))
elif ext in ('.xlsx', '.xlsm'):
    import openpyxl
    wb = openpyxl.load_workbook(p, data_only=True)
    for ws in wb:
        print("== " + ws.title + " ==")
        for row in ws.iter_rows(values_only=True):
            print("\t".join("" if c is None else str(c) for c in row))
else:
    with open(p, 'r', encoding='utf-8', errors='replace') as fh:
        sys.stdout.write(fh.read())
