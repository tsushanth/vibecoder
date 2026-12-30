import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {
    parseDataFile, parseCsv, sniffDelimiter, toNumber, toDate, inferType, typedTable, readXlsx, excelDate, isDateFormatCode,
    rowsBucket, kindOfData, wantsDataDash, dataDashEnabled, DATA_LIMITS, MAX_DATA_BASE64_CHARS, DATA_DASH_MESSAGES,
} from '../../lib/dataDash.js';
import { writeZip } from '../../lib/zipKit.js';

const b64 = (s) => Buffer.from(s).toString('base64');
const csv = (text, name = 'sales.csv') => parseDataFile({ name, data: b64(text) });

test('switch: off unless DATA_DASH_ENABLED=true, and only for outputType dashboard', () => {
    assert.equal(dataDashEnabled({}), false);
    assert.equal(dataDashEnabled({ DATA_DASH_ENABLED: '1' }), false);
    assert.equal(wantsDataDash({ outputType: 'dashboard' }, {}), false);
    assert.equal(wantsDataDash({ outputType: 'dashboard' }, { DATA_DASH_ENABLED: 'true' }), true);
    assert.equal(wantsDataDash({ outputType: 'slides' }, { DATA_DASH_ENABLED: 'true' }), false);
});

test('CSV: quotes, doubled quotes, CRLF, newlines in quotes, BOM, delimiters', () => {
    assert.deepEqual(parseCsv('a,b\r\n"x, y","he said ""hi"""\n"multi\nline",2'), [['a', 'b'], ['x, y', 'he said "hi"'], ['multi\nline', '2']]);
    assert.equal(sniffDelimiter('a;b;c\n1;2;3'), ';');
    assert.equal(sniffDelimiter('a\tb\n1\t2'), '\t');
    assert.equal(sniffDelimiter('"a;b",c\n'), ',');
    const r = csv('\uFEFFRegion;Revenue\nWest;1.234,5\n');
    assert.equal(r.data.columns[0].name, 'Region');
    const t = parseDataFile({ name: 'x.tsv', data: b64('a\tb\n1\t2\n') });
    assert.deepEqual(t.data.rows, [[1, 2]]);
});

test('numbers, dates and types are read the way spreadsheets write them', () => {
    for (const [s, n] of [['1,234.50', 1234.5], ['$12', 12], ['-$1,500', -1500], ['12%', 12], ['(40)', -40], ['-3.5e2', -350], ['.5', 0.5], ['€ 9', 9]]) assert.equal(toNumber(s), n, s);
    for (const s of ['12a', '1,23', '', '$', '1.2.3', 'abc']) assert.equal(toNumber(s), null, s);
    assert.equal(toDate('2026-03-14'), '2026-03-14');
    assert.equal(toDate('2026/3/4'), '2026-03-04');
    assert.equal(toDate('2026-03-14T10:00:00Z'), '2026-03-14');
    assert.equal(toDate('3/14/2026'), '2026-03-14');
    assert.equal(toDate('14/3/2026', true), '2026-03-14');
    assert.equal(toDate('2026-02-30'), null);
    assert.deepEqual(inferType(['1', '2', 'n/a', '']), { type: 'number' });
    assert.deepEqual(inferType(['02134', '00501']), { type: 'text' }); // zip codes keep their zeros
    assert.deepEqual(inferType(['13/3/2026', '25/3/2026', '1/2/2026']), { type: 'date', dayFirst: true });
    assert.deepEqual(inferType(['3/14/2026', '25/3/2026']), { type: 'text' }); // mixed orders: not guessed
    assert.deepEqual(inferType(['3/4/2026', '5/6/2026']), { type: 'date', dayFirst: false });
    assert.deepEqual(inferType(['West', '3']), { type: 'text' });
    assert.deepEqual(inferType([null, '']), { type: 'text' });
});

test('a typed table: header row, blank rows skipped, names fixed, values coerced', () => {
    const r = csv('Date,Region,Revenue,,Revenue\n\n2026-01-05,West,100,,1\n2026-01-20,East,n/a,,2\n,,,,\n');
    assert.ok(r.ok);
    assert.deepEqual(r.data.columns, [{ name: 'Date', type: 'date' }, { name: 'Region', type: 'text' }, { name: 'Revenue', type: 'number' }, { name: 'Column 4', type: 'text' }, { name: 'Revenue (2)', type: 'number' }]);
    assert.deepEqual(r.data.rows, [['2026-01-05', 'West', 100, null, 1], ['2026-01-20', 'East', null, null, 2]]);
    assert.equal(r.rows, 2);
    assert.equal(r.data.version, 1);
    assert.equal(r.data.name, 'sales.csv');
});

test('limits: type, size, rows, columns, stored size, empty and unreadable files', () => {
    assert.equal(parseDataFile(null).code, 'data_missing');
    assert.equal(parseDataFile({ name: 'x.csv', data: '' }).code, 'data_missing');
    assert.equal(parseDataFile({ name: 'x.xls', data: 'AAAA' }).code, 'data_type');
    assert.equal(parseDataFile({ name: 'x.pdf', data: 'AAAA' }).code, 'data_type');
    assert.equal(parseDataFile({ name: 'x.csv', data: 'A'.repeat(MAX_DATA_BASE64_CHARS + 1) }).code, 'data_too_large');
    assert.equal(parseDataFile({ name: 'x.csv', data: Buffer.alloc(DATA_LIMITS.fileBytes + 1, 0x41).toString('base64') }).code, 'data_too_large');
    assert.equal(csv('only,a,header\n').code, 'data_empty');
    assert.equal(csv('\n\n').code, 'data_empty');
    assert.equal(parseDataFile({ name: 'x.csv', data: Buffer.from([0x50, 0, 1, 2]).toString('base64') }).code, 'data_unreadable');
    assert.equal(parseDataFile({ name: 'x.xlsx', data: b64('not a zip at all') }).code, 'data_unreadable');
    const wide = Array.from({ length: 51 }, (_, i) => `c${i}`).join(',');
    assert.equal(csv(`${wide}\n${wide}\n`).code, 'data_too_many_columns');
    const ok50 = Array.from({ length: 50 }, (_, i) => `c${i}`).join(',');
    assert.ok(csv(`${ok50}\n${ok50}\n`).ok);
    const many = 'n\n' + '1\n'.repeat(DATA_LIMITS.rows + 1);
    assert.equal(csv(many).code, 'data_too_many_rows');
    assert.equal(csv('n\n' + '1\n'.repeat(DATA_LIMITS.rows)).rows, DATA_LIMITS.rows);
    // blank lines never hide rows past the limit
    assert.equal(csv('n\n' + '\n'.repeat(10) + '1\n'.repeat(DATA_LIMITS.rows + 1)).code, 'data_too_many_rows');
    // under the 5 MB file cap but over the 4 MB stored cap once read
    const fat = 'a,b\n' + `${'x'.repeat(199)},${'y'.repeat(199)}\n`.repeat(11000);
    assert.ok(Buffer.byteLength(fat) < DATA_LIMITS.fileBytes);
    assert.equal(csv(fat).code, 'data_too_big');
    for (const c of ['data_missing', 'data_type', 'data_too_large', 'data_unreadable', 'data_empty', 'data_too_many_rows', 'data_too_many_columns', 'data_too_big', 'columns_changed']) assert.ok(DATA_DASH_MESSAGES[c], c);
});

test('Windows-1252 CSV (an older Excel export) reads too', () => {
    const r = parseDataFile({ name: 'x.csv', data: Buffer.from([0x43, 0x61, 0x66, 0xe9, 0x0a, 0x31, 0x0a]).toString('base64') });
    assert.equal(r.data.columns[0].name, 'Café');
});

// ---- a hand-made XLSX ----
function xlsx({ sheet, shared = [], numFmts = '', xfs = '<xf numFmtId="0"/>', date1904 = false, sheetTarget = 'worksheets/sheet1.xml', deflate = true }) {
    const files = {
        '[Content_Types].xml': '<?xml version="1.0"?><Types/>',
        'xl/workbook.xml': `<workbook xmlns:r="r">${date1904 ? '<workbookPr date1904="1"/>' : ''}<sheets><sheet name="Data" sheetId="1" r:id="rId7"/><sheet name="Other" sheetId="2" r:id="rId8"/></sheets></workbook>`,
        'xl/_rels/workbook.xml.rels': `<Relationships><Relationship Id="rId8" Target="worksheets/sheet2.xml"/><Relationship Id="rId7" Target="${sheetTarget}"/></Relationships>`,
        'xl/sharedStrings.xml': `<sst>${shared.map((s) => (s.startsWith('<') ? `<si>${s}</si>` : `<si><t>${s}</t></si>`)).join('')}</sst>`,
        'xl/styles.xml': `<styleSheet>${numFmts ? `<numFmts>${numFmts}</numFmts>` : ''}<cellXfs count="9">${xfs}</cellXfs></styleSheet>`,
        [`xl/${sheetTarget}`]: `<worksheet><sheetData>${sheet}</sheetData></worksheet>`,
        'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>WRONG SHEET</t></is></c></row></sheetData></worksheet>',
    };
    if (!deflate) return writeZip(Object.entries(files).filter(([p]) => !p.startsWith('[')).map(([p, d]) => ({ path: p, data: Buffer.from(d) }))).toString('base64');
    // a deflated zip, as Excel writes: build it by hand (local headers + central directory)
    const locals = [], centrals = [];
    let off = 0;
    for (const [name, text] of Object.entries(files)) {
        const raw = Buffer.from(text), comp = zlib.deflateRawSync(raw), nm = Buffer.from(name);
        const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nm.length, 26);
        const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(off, 42);
        locals.push(lh, nm, comp); centrals.push(ch, nm);
        off += 30 + nm.length + comp.length;
    }
    const cd = Buffer.concat(centrals);
    const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
    return Buffer.concat([...locals, cd, end]).toString('base64');
}

test('XLSX: first sheet by its relationship, shared/inline/rich strings, dates by style, booleans, errors, gaps', () => {
    const data = xlsx({
        shared: ['Date', 'Region', 'Revenue', 'Paid', '<r><t>We</t></r><r><t>st</t></r><rPh><t>x</t></rPh>', 'East &amp; Co'],
        numFmts: '<numFmt numFmtId="164" formatCode="dd/mm/yyyy"/><numFmt numFmtId="165" formatCode="0.00&quot;d&quot;"/>',
        xfs: '<xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/>',
        sheet: [
            '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c></row>',
            '<row r="2"><c r="A2" s="1"><v>46027</v></c><c r="B2" t="s"><v>4</v></c><c r="C2" s="3"><v>100.5</v></c><c r="D2" t="b"><v>1</v></c></row>',
            '<row r="4"><c r="A4" s="2"><v>46028</v></c><c r="B4" t="inlineStr"><is><t>North</t></is></c><c r="C4" t="e"><v>#DIV/0!</v></c><c r="D4" t="b"><v>0</v></c></row>',
            '<row r="5"><c r="A5" s="1"><v>46029</v></c><c r="B5" t="s"><v>5</v></c><c r="D5" t="str"><v>TRUE</v></c></row>',
        ].join(''),
    });
    const r = parseDataFile({ name: 'book.xlsx', data });
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal(r.kind, 'xlsx');
    assert.deepEqual(r.data.columns, [{ name: 'Date', type: 'date' }, { name: 'Region', type: 'text' }, { name: 'Revenue', type: 'number' }, { name: 'Paid', type: 'text' }]);
    assert.deepEqual(r.data.rows, [['2026-01-05', 'West', 100.5, 'TRUE'], ['2026-01-06', 'North', null, 'FALSE'], ['2026-01-07', 'East & Co', null, 'TRUE']]);
    assert.ok(!JSON.stringify(r).includes('WRONG SHEET'));
});

test('XLSX: stored (not deflated) zips, the 1904 date system, a sheet target with a leading slash, cells without r', () => {
    const data = xlsx({ deflate: false, date1904: true, xfs: '<xf numFmtId="0"/><xf numFmtId="14"/>', sheetTarget: 'worksheets/data.xml', sheet: '<row><c t="inlineStr"><is><t>When</t></is></c><c t="inlineStr"><is><t>N</t></is></c></row><row><c s="1"><v>0</v></c><c><v>7</v></c></row>' });
    const r = parseDataFile({ name: 'b.xlsx', data });
    assert.deepEqual(r.data.rows, [['1904-01-01', 7]]);
    assert.equal(excelDate(1), '1899-12-31');
    assert.equal(excelDate(60), '1900-02-28'); // Excel's own 1900 leap-day quirk lands here
    assert.equal(excelDate(-1), null);
    assert.equal(isDateFormatCode('yyyy-mm-dd'), true);
    assert.equal(isDateFormatCode('mmm'), true);
    assert.equal(isDateFormatCode('[h]:mm:ss'), false);
    assert.equal(isDateFormatCode('#,##0.00 "days"'), false);
    assert.equal(isDateFormatCode('0.00%'), false);
    assert.equal(readXlsx(b64('PK junk')), null);
});

test('XLSX: too many rows and columns are refused, not cut', () => {
    const rows = ['<row r="1"><c r="A1" t="inlineStr"><is><t>n</t></is></c></row>'];
    for (let i = 2; i <= DATA_LIMITS.rows + 2; i++) rows.push(`<row r="${i}"><c r="A${i}"><v>${i}</v></c></row>`);
    assert.equal(parseDataFile({ name: 'big.xlsx', data: xlsx({ sheet: rows.join('') }) }).code, 'data_too_many_rows');
    const head = Array.from({ length: 52 }, (_, i) => `<c t="inlineStr"><is><t>c${i}</t></is></c>`).join('');
    assert.equal(parseDataFile({ name: 'wide.xlsx', data: xlsx({ sheet: `<row>${head}</row><row>${head}</row>` }) }).code, 'data_too_many_columns');
});

test('rows bucket and kinds', () => {
    assert.deepEqual([0, 1, 100, 101, 1000, 1001, 10000, 10001, 50000].map(rowsBucket), ['0', '1-100', '1-100', '101-1k', '101-1k', '1k-10k', '1k-10k', '10k-50k', '10k-50k']);
    assert.equal(kindOfData('A.XLSX'), 'xlsx');
    assert.equal(kindOfData('a.numbers'), null);
    assert.equal(typedTable([['a'], ['1']], 'n').data.columns[0].type, 'number');
});
