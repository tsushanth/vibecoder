// Dashboard from a spreadsheet on the API (DATA_DASH_ENABLED, off by default; the build worker has its own switch of the same name).
// - /generate with outputType "dashboard" and dataFile { name, data (base64) }: the file is parsed HERE into typed rows (data.json shape,
//   worker/lib/dash/dash.js) and sent to the worker, which stores them with the app. Only the worker's profile of the rows (names,
//   types, figures, 5 sample rows) reaches a model; the rows themselves never do.
// - POST /api/projects/:id/data (routes/dataDash.routes.js): a new file for the same dashboard replaces data.json; the spec stays.
// CSV/TSV are read with the small parser below. XLSX is read with the API's own capped ZIP reader (lib/bundleZip.js readTextFiles:
// only the XML parts are inflated, sizes bounded), the same way lib/sourceDoc.js reads DOCX/PPTX: no spreadsheet library is added.
import { readTextFiles } from './bundleZip.js';
import { decodeXml } from './sourceDoc.js';

export const dataDashEnabled = (env = process.env) => env.DATA_DASH_ENABLED === 'true';
export const wantsDataDash = (body, env = process.env) => dataDashEnabled(env) && body?.outputType === 'dashboard';

export const DATA_LIMITS = Object.freeze({
    fileBytes: 5 * 1024 * 1024, rows: 50000, columns: 50, columnName: 80, cell: 200,
    dataBytes: 4 * 1024 * 1024, // data.json as stored (the worker refuses more: worker/lib/dash/dash.js LIMITS.dataBytes)
    sheetXmlBytes: 64 * 1024 * 1024, metaXmlBytes: 16 * 1024 * 1024,
});
export const MAX_DATA_BASE64_CHARS = Math.ceil(DATA_LIMITS.fileBytes / 3) * 4 + 4;
export const DATA_KINDS = ['csv', 'tsv', 'txt', 'xlsx'];

// Refusals: shown to the creator in the client's language (web lib/dataDash.ts maps the codes). English here is the fallback.
export const DATA_DASH_MESSAGES = Object.freeze({
    data_missing: 'The spreadsheet could not be read. Please attach it again.',
    data_type: 'Please attach a CSV or Excel (.xlsx) file.',
    data_too_large: 'That file is too large. Please attach one under 5 MB.',
    data_unreadable: 'The spreadsheet could not be read. Please try another file.',
    data_empty: 'No rows were found. The first row should hold the column names.',
    data_too_many_rows: 'That file has more than 50,000 rows. Please attach a smaller one.',
    data_too_many_columns: 'That file has more than 50 columns. Please attach one with fewer.',
    data_too_big: 'That file holds too much data to show. Please attach fewer rows or columns.',
    columns_changed: "None of the charts fit the new file's columns. Please attach a file with the same column names.",
    not_a_dashboard: 'This project is not a dashboard',
    save_failed: 'Could not save the new data. Please try again.',
});

/** Rows bucket for usage events (never the count itself). */
export function rowsBucket(n) {
    if (!(n > 0)) return '0';
    if (n <= 100) return '1-100';
    if (n <= 1000) return '101-1k';
    if (n <= 10000) return '1k-10k';
    return '10k-50k';
}

export function kindOfData(name) {
    const ext = String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || '';
    return DATA_KINDS.includes(ext) ? ext : null;
}

function decodeText(buf) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\uFEFF/, ''); }
    catch { return new TextDecoder('windows-1252').decode(buf); } // older Excel "CSV" exports
}

/** The delimiter of a CSV: the one of , ; tab | seen most (outside quotes) on the first line. */
export function sniffDelimiter(text) {
    const line = [];
    let q = false;
    for (const ch of text.slice(0, 20000)) {
        if (ch === '"') q = !q;
        else if (!q && (ch === '\n' || ch === '\r')) break;
        line.push(q ? '' : ch);
    }
    let best = ',', n = 0;
    for (const d of [',', ';', '\t', '|']) { const c = line.filter((x) => x === d).length; if (c > n) { best = d; n = c; } }
    return best;
}

/** RFC 4180 CSV -> rows of strings (quoted fields, doubled quotes, CRLF/LF, newlines inside quotes). Stops past maxRows rows with a value. */
export function parseCsv(text, { delimiter = sniffDelimiter(text), maxRows = Infinity } = {}) {
    const rows = [];
    let row = [], field = '', q = false, i = 0, filled = 0;
    const n = text.length;
    while (i < n) {
        const ch = text[i];
        if (q) {
            if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i += 2; continue; } q = false; i++; continue; }
            field += ch; i++; continue;
        }
        if (ch === '"' && field === '') { q = true; i++; continue; }
        if (ch === delimiter) { row.push(field); field = ''; i++; continue; }
        if (ch === '\n' || ch === '\r') {
            row.push(field); rows.push(row);
            if (row.some((f) => f.trim() !== '') && ++filled > maxRows) return rows;
            row = []; field = '';
            i += ch === '\r' && text[i + 1] === '\n' ? 2 : 1; continue;
        }
        field += ch; i++;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows;
}

// ---- XLSX ----

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
// a custom number format shows a date when, outside quoted text and [..] parts, it has a day or year, or a month without hours/seconds
export const isDateFormatCode = (code) => {
    const c = String(code).replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '').replace(/\\./g, '').toLowerCase();
    return /[dy]/.test(c) || (/m/.test(c) && !/[hs]/.test(c));
};
const textOf = (xml) => { let s = ''; for (const m of String(xml).replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)) s += decodeXml(m[1]); return s; };
const colIndex = (ref) => { const m = /^([A-Z]+)/.exec(ref || ''); if (!m) return -1; let n = 0; for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
const attr = (attrs, name) => new RegExp(`\\b${name}="([^"]*)"`).exec(attrs)?.[1];

/** Excel serial day -> "YYYY-MM-DD" (1900 system, or 1904 when the workbook says so). */
export function excelDate(serial, date1904 = false) {
    if (!Number.isFinite(serial) || serial < 0 || serial > 2958465) return null;
    const ms = Math.round((serial + (date1904 ? 1462 : 0)) * 86400000) + Date.UTC(1899, 11, 30);
    return new Date(ms).toISOString().slice(0, 10);
}

/** First worksheet of an XLSX (base64) -> rows of cells (string | number | null; date cells as "YYYY-MM-DD"). null when unreadable. */
export function readXlsx(base64, { maxRows = Infinity } = {}) {
    const meta = readTextFiles(base64, (n) => ['xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/sharedStrings.xml', 'xl/styles.xml'].includes(n),
        { maxBytes: DATA_LIMITS.metaXmlBytes, maxFiles: 4, maxTotalBytes: DATA_LIMITS.metaXmlBytes * 2 });
    if (meta.status !== 'ok') return null;
    const get = (n) => meta.files.find((f) => f.name === n)?.text || '';
    const wb = get('xl/workbook.xml');
    if (!wb) return null;
    const date1904 = /<workbookPr\b[^>]*\bdate1904="(1|true)"/.test(wb);
    let target = 'worksheets/sheet1.xml';
    const firstSheet = /<sheet\b([^>]*)\/?>/.exec(wb)?.[1];
    const rid = firstSheet && attr(firstSheet, 'r:id');
    if (rid) {
        for (const m of get('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b([^>]*)\/?>/g)) {
            if (attr(m[1], 'Id') === rid) { target = String(attr(m[1], 'Target') || target).replace(/^\/?xl\//, '').replace(/^\//, ''); break; }
        }
    }
    const sheetPath = `xl/${target}`;
    const shared = [];
    for (const m of get('xl/sharedStrings.xml').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>|<si\s*\/>/g)) shared.push(m[1] ? textOf(m[1]) : '');
    const styles = get('xl/styles.xml');
    const custom = new Map();
    for (const m of styles.matchAll(/<numFmt\b([^>]*)\/?>/g)) custom.set(Number(attr(m[1], 'numFmtId')), decodeXml(attr(m[1], 'formatCode') || ''));
    const dateStyle = [];
    const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)?.[1] || '';
    for (const m of xfs.matchAll(/<xf\b([^>]*?)(?:\/>|>)/g)) {
        const id = Number(attr(m[1], 'numFmtId') || 0);
        dateStyle.push(BUILTIN_DATE_FORMATS.has(id) || (custom.has(id) && isDateFormatCode(custom.get(id))));
    }
    const sheet = readTextFiles(base64, (n) => n === sheetPath, { maxBytes: DATA_LIMITS.sheetXmlBytes, maxFiles: 1, maxTotalBytes: DATA_LIMITS.sheetXmlBytes });
    if (sheet.status !== 'ok' || !sheet.files.length) return null;
    const xml = sheet.files[0].text;
    const rows = [];
    let filled = 0;
    for (const rm of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
        const rowNo = Number(attr(rm[1], 'r'));
        if (Number.isInteger(rowNo) && rowNo > 0) while (rows.length < rowNo - 1) rows.push([]); // keep blank rows' places
        const row = [];
        let next = 0;
        for (const cm of String(rm[2] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
            const a = cm[1];
            let ci = colIndex(attr(a, 'r'));
            if (ci < 0) ci = next;
            next = ci + 1;
            if (ci >= DATA_LIMITS.columns + 1) continue; // past the limit: the caller reports too many columns from the header
            const t = attr(a, 't') || 'n';
            const inner = cm[2] || '';
            const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
            let val = null;
            if (t === 's') val = v !== undefined ? shared[Number(v)] ?? null : null;
            else if (t === 'inlineStr') val = textOf(inner);
            else if (t === 'str') val = v !== undefined ? decodeXml(v) : null;
            else if (t === 'b') val = v === '1' ? 'TRUE' : v === '0' ? 'FALSE' : null;
            else if (t === 'e') val = null;
            else if (v !== undefined) {
                const num = Number(v);
                if (Number.isFinite(num)) val = dateStyle[Number(attr(a, 's') || 0)] ? excelDate(num, date1904) : num;
            }
            row[ci] = val;
        }
        for (let k = 0; k < row.length; k++) if (row[k] === undefined) row[k] = null;
        rows.push(row);
        if (row.some((v) => v !== null && v !== '') && ++filled > maxRows) break;
    }
    return rows;
}

// ---- typing ----

const EMPTY = /^(n\/?a|null|none|nan|-|—|–)$/i;
const isEmpty = (v) => v === null || v === undefined || (typeof v === 'string' && (v.trim() === '' || EMPTY.test(v.trim())));

/** "1,234.50", "$12", "12%", "(40)", "-3.5e2" -> number; anything else -> null. */
export function toNumber(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    let s = String(v).trim();
    let neg = false;
    if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1).trim(); }
    s = s.replace(/^[-+]?\s*(US\$|R\$|A\$|C\$|[$€£¥₹₩])\s*/, (m) => (m.trim().startsWith('-') ? '-' : '')).replace(/\s*%$/, '');
    if (!/^[-+]?(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?([eE][-+]?\d+)?$/.test(s) || !/\d/.test(s)) return null;
    const n = Number(s.replace(/,/g, ''));
    return Number.isFinite(n) ? (neg ? -n : n) : null;
}

const pad = (n) => String(n).padStart(2, '0');
const validDate = (y, m, d) => { const t = new Date(Date.UTC(y, m - 1, d)); return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null; };

/** "2026-03-14", "2026/3/14", "2026-03-14T10:00", "3/14/2026" (or "14/3/2026" when dayFirst) -> "YYYY-MM-DD"; else null. */
export function toDate(v, dayFirst = false) {
    if (typeof v !== 'string') return null;
    const s = v.trim();
    let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/.exec(s);
    if (m) return validDate(+m[1], +m[2], +m[3]);
    m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:[ T][\d:.]+)?$/.exec(s);
    if (m) return dayFirst ? validDate(+m[3], +m[2], +m[1]) : validDate(+m[3], +m[1], +m[2]);
    return null;
}

/** A column's values -> its type: "number" or "date" when every filled value reads as one (after "n/a" and the like), else "text". */
export function inferType(values) {
    const filled = values.filter((v) => !isEmpty(v));
    if (!filled.length) return { type: 'text' };
    if (filled.every((v) => toNumber(v) !== null) && !filled.every((v) => typeof v === 'string' && /^0\d+$/.test(v.trim()))) return { type: 'number' };
    // a/b/yyyy: day first when some first part is over 12, month first otherwise
    const dayFirst = filled.some((v) => typeof v === 'string' && /^(1[3-9]|2\d|3[01])[/.-]\d{1,2}[/.-]\d{4}/.test(v.trim()));
    if (filled.every((v) => toDate(typeof v === 'string' ? v : '', dayFirst) !== null)) return { type: 'date', dayFirst };
    return { type: 'text' };
}

/** Rows of raw cells (first non-empty row = column names) -> { ok, data } | { ok:false, code } in the data.json shape. */
export function typedTable(grid, name) {
    const keep = grid.filter((r) => Array.isArray(r) && r.some((v) => !isEmpty(v) && String(v).trim() !== ''));
    if (keep.length < 2) return { ok: false, code: 'data_empty' };
    const head = keep[0];
    let width = head.length;
    while (width > 0 && isEmpty(head[width - 1])) width--;
    // a column with no name but values under it still counts
    for (const r of keep) { let w = r.length; while (w > width && isEmpty(r[w - 1])) w--; if (w > width) width = w; }
    if (width > DATA_LIMITS.columns) return { ok: false, code: 'data_too_many_columns' };
    const body = keep.slice(1);
    if (body.length > DATA_LIMITS.rows) return { ok: false, code: 'data_too_many_rows' };
    const seen = new Set();
    const columns = [];
    for (let i = 0; i < width; i++) {
        const base = String(head[i] ?? '').replace(/\s+/g, ' ').trim().slice(0, DATA_LIMITS.columnName) || `Column ${i + 1}`;
        let nm = base;
        for (let k = 2; seen.has(nm.toLowerCase()); k++) nm = `${base.slice(0, DATA_LIMITS.columnName - 6)} (${k})`;
        seen.add(nm.toLowerCase());
        const t = inferType(body.map((r) => r[i]));
        columns.push({ name: nm, type: t.type, dayFirst: t.dayFirst });
    }
    const rows = body.map((r) => columns.map((c, i) => {
        const v = r[i];
        if (isEmpty(v)) return null;
        if (c.type === 'number') return toNumber(v);
        if (c.type === 'date') return toDate(v, c.dayFirst);
        return String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, DATA_LIMITS.cell) || null;
    }));
    const data = { version: 1, name: String(name || 'data').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 120), columns: columns.map(({ name: n, type }) => ({ name: n, type })), rows };
    if (Buffer.byteLength(JSON.stringify(data)) > DATA_LIMITS.dataBytes) return { ok: false, code: 'data_too_big' };
    return { ok: true, data };
}

/**
 * { name, data (base64) } -> { ok:true, kind, data, rows, columns } | { ok:false, code }
 * codes: data_missing, data_type, data_too_large, data_unreadable, data_empty, data_too_many_rows, data_too_many_columns, data_too_big
 */
export function parseDataFile(file) {
    if (!file || typeof file !== 'object' || typeof file.data !== 'string' || !file.data) return { ok: false, code: 'data_missing' };
    const kind = kindOfData(file.name);
    if (!kind) return { ok: false, code: 'data_type' };
    if (file.data.length > MAX_DATA_BASE64_CHARS) return { ok: false, code: 'data_too_large' };
    const buf = Buffer.from(file.data, 'base64');
    if (buf.length > DATA_LIMITS.fileBytes) return { ok: false, code: 'data_too_large' };
    if (!buf.length) return { ok: false, code: 'data_empty' };
    let grid;
    try {
        if (kind === 'xlsx') {
            if (buf.readUInt32LE(0) !== 0x04034b50) return { ok: false, code: 'data_unreadable' };
            grid = readXlsx(file.data, { maxRows: DATA_LIMITS.rows + 1 });
            if (!grid) return { ok: false, code: 'data_unreadable' };
        } else {
            if (buf.subarray(0, 8192).includes(0)) return { ok: false, code: 'data_unreadable' };
            const text = decodeText(buf);
            grid = parseCsv(text, { delimiter: kind === 'tsv' ? '\t' : sniffDelimiter(text), maxRows: DATA_LIMITS.rows + 1 });
        }
    } catch {
        return { ok: false, code: 'data_unreadable' };
    }
    const t = typedTable(grid, file.name);
    if (!t.ok) return t;
    return { ok: true, kind, data: t.data, rows: t.data.rows.length, columns: t.data.columns.length };
}
