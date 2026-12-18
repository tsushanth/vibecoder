// Turns the rows of one table into a file the app's maker can download. Everything in a row was typed by other people, so it is treated
// as hostile: a CSV cell that a spreadsheet would run as a formula is made plain text, and nothing here builds HTML.
const NUMERIC = new Set(['integer', 'number']);
const PLAIN_NUMBER = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/;
// A cell is neutralised when, after any leading blanks, it starts with = + - @ or a tab or carriage return (spreadsheets read all of
// those as the start of a formula or a command).
const FORMULA = /^[\t\r ]*[=+\-@]|^[\t\r]/;

/** One CSV cell: quoted when needed, quotes doubled, a formula-looking text prefixed with an apostrophe so it stays text. */
export function csvCell(value, type) {
    if (value === null || value === undefined) return '';
    let s = typeof value === 'object' ? JSON.stringify(value) : String(value);
    // a real number or boolean column holding a plain number is not text a spreadsheet could run (a minus sign is data, not a formula)
    const plain = (NUMERIC.has(type) && PLAIN_NUMBER.test(s)) || (type === 'boolean' && (s === 'true' || s === 'false'));
    if (!plain && FORMULA.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}

/** columns: [{ name, type }]; rows: objects keyed by column name. Returns the file text, starting with a byte order mark so Excel reads UTF-8. */
export function toCsv(columns, rows) {
    const head = columns.map((c) => csvCell(c.name, 'text')).join(',');
    const lines = rows.map((r) => columns.map((c) => csvCell(r[c.name], c.type)).join(','));
    return `﻿${[head, ...lines].join('\r\n')}\r\n`;
}

/** A json column arrives as text (cut at the platform's own limit, so whole); give it back as a value when it parses. */
export function toJsonRows(columns, rows) {
    const jsonCols = columns.filter((c) => c.type === 'json').map((c) => c.name);
    return rows.map((r) => { const o = { ...r }; for (const n of jsonCols) if (typeof o[n] === 'string') { try { o[n] = JSON.parse(o[n]); } catch { /* keep the text */ } } return o; });
}
