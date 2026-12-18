// Validates a generated app's data schema (vibe.schema.json) and plans the Postgres migration from the current schema to a new one.
// Nothing here talks to a database. Every identifier is validated to a strict pattern and emitted double-quoted; the only
// literals that reach DDL are defaults, which are restricted to simple escaped scalars.
import { createHash } from 'node:crypto';

export const NAME = /^[a-z][a-z0-9_]{0,40}$/;
export const TYPES = { text: 'text', integer: 'bigint', number: 'double precision', boolean: 'boolean', timestamp: 'timestamptz', json: 'jsonb' };
export const ACCESS = ['owner', 'public_read', 'authenticated', 'private', 'inbox', 'guest', 'maker_write', 'submit'];
// `submit`: what visitors send to the app's maker without signing in (orders, bookings, contact messages). Anyone may add ONE row at a time,
// through the guarded submit path only (data/submit.js: required name and contact, honeypot, minimum time, rate limits, dedupe); nobody but
// the app's maker reads, changes or deletes rows, and a visitor reads back only the row they sent, with the receipt the insert returned.
// The table must have text columns "name" and "contact" (SUBMIT_COLUMNS). Only on a new table, never with a column for passwords, card or
// ID numbers. validateSpec accepts it only when the caller says so (the proxy's SUBMIT_ENABLED switch).
export const SUBMIT_COLUMNS = ['name', 'contact'];
// `maker_write`: anyone reads every row (like `public_read`); only the app's maker (auth/maker.js) adds, changes or deletes rows. For what the
// maker publishes and visitors only look at: a shop's products, a menu, announcements. validateSpec accepts it only when the caller says so
// (the proxy's MAKER_ROLE_ENABLED switch).
// `inbox`: in the app's browser it behaves exactly like `owner` (each signed-in person reads and changes only their own rows); in the
// VibeBuild dashboard the app's maker can also read every row, with the address the person signed in with. Only on a table that does not
// exist yet (a table that has held private entries is never reopened to its maker), and never with a column for passwords, card or ID
// numbers. validateSpec accepts it only when the caller says so (the proxy's INBOX_ENABLED switch).
// `guest`: anyone reads every row (like `public_read`) and anyone, signed in or not, may add one row at a time; a row added without sign-in
// has no user_id and can never be changed or deleted from the browser, a signed-in person changes and deletes only their own rows. For
// shared votes, sign-up sheets and group lists where visitors type a name instead of signing in. Only on a new table, never with a column for
// passwords, card or ID numbers. validateSpec accepts it only when the caller says so (the proxy's GUEST_WRITE_ENABLED switch).
// How many people each access mode lets read a table: a higher number is a wider audience (`guest` also lets anyone write).
const AUDIENCE = { private: 0, owner: 1, inbox: 1, submit: 1, authenticated: 2, public_read: 3, maker_write: 3, guest: 4 };
const IMPLICIT = new Set(['id', 'user_id', 'created_at']);
export const LIMITS = { tables: 20, columns: 30, indexesPerTable: 3, indexColumns: 3, defaultText: 200 };

const TOP_KEYS = new Set(['version', 'tables']);
const TABLE_KEYS = new Set(['access', 'columns', 'indexes']);
const COL_KEYS = new Set(['type', 'required', 'default']);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const q = (id) => `"${id}"`;

function checkDefault(type, v) {
    if (type === 'text') return typeof v === 'string' && v.length <= LIMITS.defaultText && !/[\u0000]/.test(v);
    if (type === 'integer') return Number.isSafeInteger(v);
    if (type === 'number') return typeof v === 'number' && Number.isFinite(v);
    if (type === 'boolean') return typeof v === 'boolean';
    if (type === 'timestamp') return v === 'now';
    return false; // json defaults are not supported
}

// Column names that say a table is meant to hold passwords, payment card numbers or government ID numbers. A heuristic on the words of a
// snake_case name: it catches the plain cases and misses disguised ones, which is why the Terms also forbid collecting them.
const words = (name) => new Set(name.split('_').filter(Boolean));
export function looksSensitive(name) {
    const w = words(name); const has = (...xs) => xs.some((x) => w.has(x));
    if (has('password', 'passwd', 'pwd', 'passcode', 'passphrase', 'cvv', 'cvc', 'cvn', 'ccnum', 'iban', 'ssn', 'passport', 'aadhaar', 'aadhar', 'nric', 'cardnumber', 'creditcard', 'debitcard')) return true;
    if (w.has('card') && has('credit', 'debit', 'payment', 'number', 'num', 'no', 'expiry', 'exp', 'security')) return true;
    if (w.has('security') && has('code')) return true;
    if (w.has('id') && has('national', 'government', 'govt', 'tax', 'passport', 'licence', 'license')) return true;
    if (has('driver', 'drivers', 'driving') && has('licence', 'license')) return true;
    if (w.has('social') && w.has('security')) return true;
    return false;
}

/** Returns { ok: true, spec } with a normalized copy, or { ok: false, errors: [{ code, table?, column? }] }. */
export function validateSpec(input, { allowInbox = false, allowGuest = false, allowMakerWrite = false, allowSubmit = false } = {}) {
    const errors = [];
    const err = (code, table, column) => errors.push({ code, ...(table ? { table } : {}), ...(column ? { column } : {}) });
    if (!isObj(input)) return { ok: false, errors: [{ code: 'not_an_object' }] };
    for (const k of Object.keys(input)) if (!TOP_KEYS.has(k)) err('unknown_key');
    if (input.version !== 1) err('bad_version');
    if (!isObj(input.tables)) { err('no_tables'); return { ok: false, errors }; }
    const names = Object.keys(input.tables);
    if (names.length > LIMITS.tables) err('too_many_tables');
    const spec = { version: 1, tables: {} };
    for (const t of names) {
        if (!NAME.test(t) || t.startsWith('pg_') || t === 'sql') { err('bad_table_name', t); continue; }
        const def = input.tables[t];
        if (!isObj(def)) { err('bad_table', t); continue; }
        for (const k of Object.keys(def)) if (!TABLE_KEYS.has(k)) err('unknown_key', t);
        const access = def.access === undefined ? 'owner' : def.access;
        if (!ACCESS.includes(access) || (access === 'inbox' && !allowInbox) || (access === 'guest' && !allowGuest) || (access === 'maker_write' && !allowMakerWrite) || (access === 'submit' && !allowSubmit)) err('bad_access', t);
        if (!isObj(def.columns)) { err('no_columns', t); continue; }
        const cols = Object.keys(def.columns);
        if (cols.length === 0) err('no_columns', t);
        if (cols.length > LIMITS.columns) err('too_many_columns', t);
        const outCols = {};
        for (const c of cols) {
            if (!NAME.test(c)) { err('bad_column_name', t, c); continue; }
            if (IMPLICIT.has(c)) { err('reserved_column', t, c); continue; }
            if ((access === 'inbox' || access === 'guest' || access === 'submit') && looksSensitive(c)) { err('sensitive_column', t, c); continue; }
            const cd = def.columns[c];
            if (!isObj(cd)) { err('bad_column', t, c); continue; }
            for (const k of Object.keys(cd)) if (!COL_KEYS.has(k)) err('unknown_key', t, c);
            if (!own(TYPES, cd.type)) { err('bad_type', t, c); continue; }
            if (cd.required !== undefined && typeof cd.required !== 'boolean') err('bad_required', t, c);
            if (cd.default !== undefined && !checkDefault(cd.type, cd.default)) err('bad_default', t, c);
            const o = { type: cd.type };
            if (cd.required === true) o.required = true;
            if (cd.default !== undefined) o.default = cd.default;
            outCols[c] = o;
        }
        // a submit table carries who sent it and how to reach them: the server checks both on every row (data/submit.js)
        if (access === 'submit') for (const c of SUBMIT_COLUMNS) if (outCols[c]?.type !== 'text') err('submit_needs_name_and_contact', t, c);
        const indexes = [];
        if (def.indexes !== undefined) {
            if (!Array.isArray(def.indexes) || def.indexes.length > LIMITS.indexesPerTable) err('bad_indexes', t);
            else for (const ix of def.indexes) {
                if (!Array.isArray(ix) || ix.length < 1 || ix.length > LIMITS.indexColumns || !ix.every((c) => typeof c === 'string' && (own(outCols, c) || c === 'created_at'))) { err('bad_index', t); continue; }
                if (new Set(ix).size !== ix.length) { err('bad_index', t); continue; }
                indexes.push([...ix]);
            }
        }
        spec.tables[t] = { access, columns: outCols, indexes };
    }
    return errors.length ? { ok: false, errors } : { ok: true, spec };
}

const literal = (type, v) => {
    if (type === 'text') return `'${v.replace(/'/g, "''")}'`;
    if (type === 'timestamp') return 'now()';
    return String(v);
};
const colSql = (name, c, { forAdd = false } = {}) => `${q(name)} ${TYPES[c.type]}${c.required ? ' not null' : ''}${c.default !== undefined ? ` default ${literal(c.type, c.default)}` : ''}`;
export const indexName = (table, cols) => `ix_${table}_${createHash('sha256').update(cols.join(',')).digest('hex').slice(0, 8)}`;
const sameIdx = (a, b) => a.join(',') === b.join(',');

/**
 * Plans the DDL from `current` (a validated spec or null) to `next` (a validated spec). Returns
 * { ok: true, statements: [sql...], destructive: [{ kind, table, column? }] } or { ok: false, errors }.
 * Changes that need the creator's confirmation are listed in `destructive`. Dropping a table or column, changing a type and tightening
 * to required are only planned when allowDestructive is true. Widening who can read an existing table (widen_access) is only accepted
 * when allowWiderAccess is true: confirming a data change is not a confirmation of an access change. A refusal lists what is still
 * unconfirmed. Narrowing access needs no confirmation.
 */
export function planMigration(current, next, { allowDestructive = false, allowWiderAccess = false } = {}) {
    const cur = current?.tables || {};
    const statements = [];
    const destructive = [];
    const errors = [];
    const dangerous = (kind, table, column) => destructive.push({ kind, table, ...(column ? { column } : {}) });
    for (const [t, def] of Object.entries(next.tables)) {
        const old = cur[t];
        if (!old) {
            const body = [`"id" uuid primary key default gen_random_uuid()`, `"user_id" uuid`, `"created_at" timestamptz not null default now()`, ...Object.entries(def.columns).map(([c, cd]) => colSql(c, cd))];
            statements.push(`create table ${q(t)} (${body.join(', ')})`);
            statements.push(`create index ${q(`ix_${t}_user`)} on ${q(t)} ("user_id")`);
            for (const ix of def.indexes) statements.push(`create index ${q(indexName(t, ix))} on ${q(t)} (${ix.map(q).join(', ')})`);
            continue;
        }
        if (def.access === 'inbox' && (old.access ?? 'owner') !== 'inbox') { errors.push({ code: 'inbox_needs_new_table', table: t }); continue; }
        if (def.access === 'guest' && (old.access ?? 'owner') !== 'guest') { errors.push({ code: 'guest_needs_new_table', table: t }); continue; }
        if (def.access === 'submit' && (old.access ?? 'owner') !== 'submit') { errors.push({ code: 'submit_needs_new_table', table: t }); continue; }
        if (AUDIENCE[def.access] > AUDIENCE[old.access ?? 'owner']) dangerous('widen_access', t);
        else if ((old.access ?? 'owner') === 'maker_write' && def.access !== 'maker_write' && AUDIENCE[def.access] >= AUDIENCE.public_read) dangerous('widen_access', t); // more people may write
        for (const [c, cd] of Object.entries(def.columns)) {
            const oc = old.columns[c];
            if (!oc) {
                if (cd.required && cd.default === undefined) { errors.push({ code: 'required_needs_default', table: t, column: c }); continue; }
                statements.push(`alter table ${q(t)} add column ${colSql(c, cd)}`);
                continue;
            }
            if (oc.type !== cd.type) { dangerous('change_type', t, c); if (allowDestructive) statements.push(`alter table ${q(t)} alter column ${q(c)} type ${TYPES[cd.type]} using ${q(c)}::${TYPES[cd.type]}`); }
            if (!oc.required && cd.required) {
                dangerous('make_required', t, c);
                if (allowDestructive) {
                    if (cd.default !== undefined) statements.push(`update ${q(t)} set ${q(c)} = ${literal(cd.type, cd.default)} where ${q(c)} is null`);
                    statements.push(`alter table ${q(t)} alter column ${q(c)} set not null`);
                }
            }
            if (oc.required && !cd.required) statements.push(`alter table ${q(t)} alter column ${q(c)} drop not null`);
            if (oc.default !== cd.default) statements.push(cd.default === undefined ? `alter table ${q(t)} alter column ${q(c)} drop default` : `alter table ${q(t)} alter column ${q(c)} set default ${literal(cd.type, cd.default)}`);
        }
        for (const c of Object.keys(old.columns)) if (!def.columns[c]) { dangerous('drop_column', t, c); if (allowDestructive) statements.push(`alter table ${q(t)} drop column ${q(c)}`); }
        for (const ix of def.indexes) if (!old.indexes.some((o) => sameIdx(o, ix))) statements.push(`create index ${q(indexName(t, ix))} on ${q(t)} (${ix.map(q).join(', ')})`);
        for (const ix of old.indexes) if (!def.indexes.some((n) => sameIdx(n, ix))) statements.push(`drop index if exists ${q(indexName(t, ix))}`);
    }
    for (const t of Object.keys(cur)) if (!next.tables[t]) { dangerous('drop_table', t); if (allowDestructive) statements.push(`drop table ${q(t)}`); }
    if (errors.length) return { ok: false, errors };
    const unconfirmed = destructive.filter((d) => !(d.kind === 'widen_access' ? allowWiderAccess : allowDestructive));
    if (unconfirmed.length) return { ok: false, errors: [{ code: 'destructive_change_needs_confirmation' }], destructive: unconfirmed };
    return { ok: true, statements, destructive };
}
