// The `submit` access level: visitors send orders, bookings and contact messages to the app's maker without signing in, through the
// guarded path in data/submit.js. No database needed here (proxy-app/test/submit-e2e.test.mjs runs it against Postgres).
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSpec, planMigration, SUBMIT_COLUMNS } from '../schema.js';
import { buildQuery, buildReceiptSelect, buildAdminQuery, VIEWABLE_ACCESS, PEOPLE_ACCESS } from '../query.js';
import { createSubmitGuard, personProblem, SUBMIT_DEFAULTS } from '../submit.js';
import { handleDb } from '../routes.js';

const MASTER = 'ab'.repeat(32);
const T = (tables) => ({ version: 1, tables });
const orders = { access: 'submit', columns: { name: { type: 'text', required: true }, contact: { type: 'text', required: true }, items: { type: 'text' }, pickup: { type: 'text' } } };
const spec = validateSpec(T({ orders, notes: { access: 'owner', columns: { body: { type: 'text' } } } }), { allowSubmit: true }).spec;
const ANN = '11111111-2222-3333-4444-555555555555';
const q = (request, userId, maker = false) => buildQuery({ spec, schemaName: 'app_x', request, userId, maker });

test('schema: submit is refused unless the caller allows it, needs text name and contact, and never sensitive columns', () => {
    assert.deepEqual(SUBMIT_COLUMNS, ['name', 'contact']);
    assert.deepEqual(validateSpec(T({ orders })).errors, [{ code: 'bad_access', table: 'orders' }]);
    assert.equal(validateSpec(T({ orders }), { allowInbox: true, allowGuest: true, allowMakerWrite: true }).ok, false, 'no other switch allows submit');
    assert.equal(validateSpec(T({ orders }), { allowSubmit: true }).ok, true);
    const noContact = validateSpec(T({ orders: { access: 'submit', columns: { name: { type: 'text' }, items: { type: 'text' } } } }), { allowSubmit: true });
    assert.deepEqual(noContact.errors, [{ code: 'submit_needs_name_and_contact', table: 'orders', column: 'contact' }]);
    const intName = validateSpec(T({ orders: { access: 'submit', columns: { name: { type: 'integer' }, contact: { type: 'text' } } } }), { allowSubmit: true });
    assert.deepEqual(intName.errors, [{ code: 'submit_needs_name_and_contact', table: 'orders', column: 'name' }]);
    for (const bad of ['password', 'card_number', 'ssn']) {
        const v = validateSpec(T({ orders: { ...orders, columns: { ...orders.columns, [bad]: { type: 'text' } } } }), { allowSubmit: true });
        assert.deepEqual(v.errors, [{ code: 'sensitive_column', table: 'orders', column: bad }], bad);
    }
});

test('schema: an existing table is never switched to submit; a new submit table is created; apps already built are untouched', () => {
    const cur = validateSpec(T({ orders: { ...orders, access: 'inbox' } }), { allowInbox: true }).spec;
    const plan = planMigration(cur, spec, { allowDestructive: true, allowWiderAccess: true });
    assert.deepEqual([plan.ok, plan.errors], [false, [{ code: 'submit_needs_new_table', table: 'orders' }]]);
    const fresh = planMigration(null, spec);
    assert.equal(fresh.ok, true);
    assert.match(fresh.statements.join('\n'), /create table "orders"/);
});

test('query: a visitor never lists or reads a submit table; a signed-in non-maker neither; the maker reads, changes and deletes everything', () => {
    assert.deepEqual([q({ op: 'select', table: 'orders' }, null).status, q({ op: 'select', table: 'orders' }, null).code], [401, 'unauthenticated']);
    assert.deepEqual([q({ op: 'select', table: 'orders' }, ANN).status, q({ op: 'select', table: 'orders' }, ANN).code], [403, 'maker_only']);
    for (const op of [{ op: 'update', table: 'orders', set: { items: 'x' }, where: [{ col: 'name', op: 'eq', val: 'a' }] }, { op: 'delete', table: 'orders', where: [{ col: 'name', op: 'eq', val: 'a' }] }]) {
        assert.equal(q(op, null).status, 401);
        assert.equal(q(op, ANN).status, 403);
        const m = q(op, ANN, true);
        assert.equal(m.ok, true);
        assert.doesNotMatch(m.text, /"user_id" =/, 'the maker is not scoped to own rows');
    }
    const all = q({ op: 'select', table: 'orders' }, ANN, true);
    assert.equal(all.ok, true);
    assert.doesNotMatch(all.text, /"user_id" =/);
    assert.equal(q({ op: 'insert', table: 'orders', rows: [{ name: 'a', contact: 'a@b.co' }, { name: 'b', contact: 'b@b.co' }] }, ANN, true).code, 'too_many_rows');
});

test('query: the receipt read names one row by id, only on a submit table', () => {
    const id = '0f0e0d0c-0b0a-4908-8706-050403020100';
    const r = buildReceiptSelect({ spec, schemaName: 'app_x', table: 'orders', id });
    assert.equal(r.ok, true);
    assert.match(r.text, /WHERE "id" = \$1$/);
    assert.doesNotMatch(r.text, /user_id/);
    assert.deepEqual(r.values, [id]);
    assert.deepEqual(buildReceiptSelect({ spec, schemaName: 'app_x', table: 'notes', id }), { ok: false, status: 403, code: 'forbidden' });
    assert.deepEqual(buildReceiptSelect({ spec, schemaName: 'app_x', table: 'orders', id: 'x' }), { ok: false, status: 400, code: 'bad_receipt' });
});

test('dashboard: the maker sees submit rows, with the contact marked as not verified and no person named', () => {
    assert.ok(VIEWABLE_ACCESS.includes('submit'));
    assert.equal(PEOPLE_ACCESS.includes('submit'), false);
    const page = buildAdminQuery({ spec, schemaName: 'app_x', request: { op: 'page', table: 'orders' } });
    assert.equal(page.ok, true);
    assert.equal(page.people, false);
    assert.deepEqual(page.columns.find((c) => c.name === 'contact'), { name: 'contact', type: 'unverified' });
    assert.deepEqual(page.columns.find((c) => c.name === 'name'), { name: 'name', type: 'text' });
});

test('personProblem: a name of 1-80 characters and an email or a phone of 7-15 digits', () => {
    const ok = (name, contact) => personProblem({ name, contact });
    assert.equal(ok('Ana', 'ana@example.com'), null);
    assert.equal(ok('  José Pérez ', '+34 612-345-678'), null);
    assert.equal(ok('李', '(020) 7946 0958'), null);
    assert.equal(ok('a'.repeat(80), '1234567'), null);
    assert.equal(ok('a'.repeat(81), '1234567'), 'name_invalid');
    assert.equal(ok('', 'ana@example.com'), 'name_invalid');
    assert.equal(ok('   ', 'ana@example.com'), 'name_invalid');
    assert.equal(ok(42, 'ana@example.com'), 'name_invalid');
    assert.equal(ok('A\u0000b', 'ana@example.com'), 'name_invalid');
    for (const bad of ['', '123456', '1234567890123456', 'ana@', 'ana@example', 'call me', '12-34-ab-5678', '@example.com', 'a b@example.com', 'x'.repeat(300)]) assert.equal(ok('Ana', bad), 'contact_invalid', bad);
    assert.equal(personProblem({ name: 'Ana' }), 'contact_invalid');
});

function guard(settings = {}) {
    let t = Date.parse('2026-12-18T10:00:00Z');
    const logs = [];
    const g = createSubmitGuard({ masterKey: MASTER, settings, now: () => t, log: (l) => logs.push(JSON.parse(l)) });
    return { g, logs, tick: (ms) => { t += ms; }, at: (v) => { t = Date.parse(v); } };
}
const row = (extra = {}) => ({ name: 'Ana', contact: 'ana@example.com', items: '2 croissants', ...extra });

test('guard: a good send passes once the form has been open 2 s; sooner is too_fast; no token or a forged one is refused', () => {
    const { g, tick } = guard();
    const tok = g.formToken('cafe');
    tick(1500);
    assert.deepEqual(g.check({ appId: 'cafe', ip: '1.1.1.1', table: 'orders', row: row(), form: { t: tok } }), { ok: false, status: 400, code: 'too_fast', retryAfter: 2 });
    tick(600);
    const v = g.check({ appId: 'cafe', ip: '1.1.1.1', table: 'orders', row: row(), form: { t: tok, hp: '' } });
    assert.equal(v.ok, true);
    assert.equal(g.check({ appId: 'cafe', ip: '1.1.1.2', table: 'orders', row: row({ items: 'b' }), form: {} }).code, 'form_missing');
    assert.equal(g.check({ appId: 'cafe', ip: '1.1.1.2', table: 'orders', row: row({ items: 'b' }) }).code, 'form_missing');
    const [ts] = tok.split('.');
    assert.equal(g.check({ appId: 'cafe', ip: '1.1.1.2', table: 'orders', row: row({ items: 'c' }), form: { t: `${ts}.${'A'.repeat(32)}` } }).code, 'form_invalid');
    assert.equal(g.check({ appId: 'other', ip: '1.1.1.2', table: 'orders', row: row({ items: 'd' }), form: { t: tok } }).code, 'form_invalid', 'a token is for one app');
    tick(25 * 3600000);
    assert.equal(g.check({ appId: 'cafe', ip: '1.1.1.2', table: 'orders', row: row({ items: 'e' }), form: { t: tok } }).code, 'form_expired');
});

test('guard: a filled honeypot gets fake success and nothing counts against real people', () => {
    const { g, tick, logs } = guard();
    const tok = g.formToken('cafe'); tick(3000);
    for (const hp of ['x', ' bot ', 1]) assert.deepEqual(g.check({ appId: 'cafe', ip: '2.2.2.2', table: 'orders', row: row(), form: { t: tok, hp } }), { fake: true });
    assert.deepEqual(g.check({ appId: 'cafe', ip: '2.2.2.2', table: 'orders', row: { junk: 1 }, form: { hp: 'x' } }), { fake: true }, 'fake even with nothing else right');
    assert.equal(g.check({ appId: 'cafe', ip: '2.2.2.2', table: 'orders', row: row(), form: { t: tok, hp: '' } }).ok, true, 'the same address and row still go through');
    assert.equal(g.stats().honeypot, 4);
    assert.deepEqual(logs.at(-1), { ts: logs.at(-1).ts, event: 'submit_reject', reason: 'honeypot', appId: 'cafe', count: 4 });
    assert.equal(JSON.stringify(logs).includes('ana@example.com'), false, 'a refusal never logs what was sent');
});

test('guard: name and contact, size and text length are checked on the server', () => {
    const { g, tick } = guard();
    const form = { t: g.formToken('cafe') }; tick(3000);
    const c = (r) => g.check({ appId: 'cafe', ip: '3.3.3.3', table: 'orders', row: r, form });
    assert.deepEqual(c(row({ name: '' })), { ok: false, status: 400, code: 'name_invalid' });
    assert.deepEqual(c(row({ contact: '123' })), { ok: false, status: 400, code: 'contact_invalid' });
    assert.deepEqual(c(row({ items: 'x'.repeat(2001) })), { ok: false, status: 400, code: 'text_too_long' });
    assert.deepEqual(c(row({ a: 'x'.repeat(1990), b: 'x'.repeat(1990), d: 'x'.repeat(1990), e: 'x'.repeat(1990), f: 'x'.repeat(1990) })), { ok: false, status: 413, code: 'row_too_large' });
    assert.deepEqual(c([row()]), { ok: false, status: 400, code: 'bad_rows' });
    assert.deepEqual(c(null), { ok: false, status: 400, code: 'bad_rows' });
    assert.deepEqual(g.stats(), { name_invalid: 1, contact_invalid: 1, text_too_long: 1, row_too_large: 1, bad_rows: 2 });
});

test('guard: 5 sends per address per app in 10 minutes, then 429 with when to try again; another address or app is not affected', () => {
    const { g, tick } = guard();
    const form = { t: g.formToken('cafe') }; tick(3000);
    for (let i = 0; i < SUBMIT_DEFAULTS.perIp; i++) { const v = g.check({ appId: 'cafe', ip: '4.4.4.4', table: 'orders', row: row({ items: `n${i}` }), form }); assert.equal(v.ok, true); v.commit(); }
    const sixth = g.check({ appId: 'cafe', ip: '4.4.4.4', table: 'orders', row: row({ items: 'n6' }), form });
    assert.deepEqual([sixth.status, sixth.code], [429, 'too_many_submits']);
    assert.ok(sixth.retryAfter > 590 && sixth.retryAfter <= 600, String(sixth.retryAfter));
    assert.equal(g.check({ appId: 'cafe', ip: '4.4.4.5', table: 'orders', row: row({ items: 'n6' }), form }).ok, true);
    const form2 = { t: g.formToken('bakery') }; tick(3000);
    assert.equal(g.check({ appId: 'bakery', ip: '4.4.4.4', table: 'orders', row: row({ items: 'n6' }), form: form2 }).ok, true);
    tick(10 * 60000);
    assert.equal(g.check({ appId: 'cafe', ip: '4.4.4.4', table: 'orders', row: row({ items: 'n7' }), form }).ok, true, 'the window moves on');
});

test('guard: 200 stored sends per app a day, counted only when stored; the next UTC day starts again', () => {
    const { g, tick, at } = guard({ perAppDay: 3, perIp: 100 });
    at('2026-12-18T23:00:00Z');
    const form = { t: g.formToken('cafe') }; tick(3000);
    const notStored = g.check({ appId: 'cafe', ip: '5.5.5.0', table: 'orders', row: row({ items: 'lost' }), form });
    assert.equal(notStored.ok, true); // never committed: the insert failed
    for (let i = 0; i < 3; i++) g.check({ appId: 'cafe', ip: `5.5.5.${i + 1}`, table: 'orders', row: row({ items: `d${i}` }), form }).commit();
    const over = g.check({ appId: 'cafe', ip: '5.5.5.9', table: 'orders', row: row({ items: 'd9' }), form });
    assert.deepEqual([over.status, over.code], [429, 'app_submit_limit']);
    assert.ok(over.retryAfter > 3000 && over.retryAfter <= 3600);
    at('2026-12-19T00:00:10Z');
    const form2 = { t: g.formToken('cafe') }; tick(3000);
    assert.equal(g.check({ appId: 'cafe', ip: '5.5.5.9', table: 'orders', row: row({ items: 'd9' }), form: form2 }).ok, true);
});

test('guard: the same row sent again within 60 s is a duplicate; after 60 s, or with any change, it goes through', () => {
    const { g, tick } = guard();
    const form = { t: g.formToken('cafe') }; tick(3000);
    g.check({ appId: 'cafe', ip: '6.6.6.6', table: 'orders', row: row(), form }).commit();
    tick(1000);
    assert.deepEqual(g.check({ appId: 'cafe', ip: '6.6.6.7', table: 'orders', row: { items: '2 croissants', contact: 'ana@example.com', name: 'Ana' }, form }), { ok: false, status: 409, code: 'duplicate' }, 'key order does not matter');
    assert.equal(g.check({ appId: 'cafe', ip: '6.6.6.7', table: 'orders', row: row({ items: '3 croissants' }), form }).ok, true);
    assert.equal(g.check({ appId: 'cafe', ip: '6.6.6.7', table: 'other', row: row(), form }).ok, true, 'another table');
    tick(60000);
    assert.equal(g.check({ appId: 'cafe', ip: '6.6.6.7', table: 'orders', row: row(), form }).ok, true);
});

test('guard: receipts name one row of one table of one app, and expire', () => {
    const { g, tick } = guard();
    const id = '0f0e0d0c-0b0a-4908-8706-050403020100';
    const r = g.receiptFor('cafe', 'orders', id);
    assert.equal(g.readReceipt('cafe', 'orders', r), id);
    assert.equal(g.readReceipt('cafe', 'bookings', r), null);
    assert.equal(g.readReceipt('bakery', 'orders', r), null);
    assert.equal(g.readReceipt('cafe', 'orders', r.replace(id, '1f0e0d0c-0b0a-4908-8706-050403020100')), null, 'another row id with the same signature');
    assert.equal(g.readReceipt('cafe', 'orders', 'junk'), null);
    const other = createSubmitGuard({ masterKey: 'cd'.repeat(32) });
    assert.equal(other.readReceipt('cafe', 'orders', r), null, 'another platform key');
    tick(8 * 86400000);
    assert.equal(g.readReceipt('cafe', 'orders', r), null, 'expired');
    assert.throws(() => createSubmitGuard({}), /master key/);
});

// ---- handleDb with a fake database: the order the guards run in and what reaches the database ----
function fakeDb() {
    const rows = [];
    let n = 0;
    return {
        rows,
        async currentSpec() { return { spec }; },
        async ensure() { return 'app_x'; },
        async totalRows() { return rows.length; },
        async run(appId, built) {
            if (built.kind === 'insert') {
                const r = { id: `0f0e0d0c-0b0a-4908-8706-0504030201${String(++n).padStart(2, '0')}`, created_at: '2026-12-18T10:00:00Z', user_id: built.values.at(-1) ?? null, text: built.text, values: built.values };
                rows.push(r);
                return { ok: true, rows: [r] };
            }
            if (/WHERE "id" = \$1$/.test(built.text)) return { ok: true, rows: rows.filter((r) => r.id === built.values[0]) };
            return { ok: true, rows };
        },
    };
}
const auth = (users = {}) => ({ async verifySession({ token }) { return users[token] ? { ok: true, user: users[token] } : { ok: false }; } });

test('handleDb: a visitor sends without sign-in, gets a receipt, reads back only that row, and cannot list the table', async () => {
    const { g, tick } = guard();
    const db = fakeDb();
    const call = (body, bearer, ip = '7.7.7.7') => handleDb({ body, bearer, appId: 'cafe', auth: auth({ ann: { id: ANN, maker: false }, mk: { id: ANN, maker: true } }), executor: db, submitGuard: g, ip, limitsFor: async () => ({ rowCap: 1000 }) });
    const form = await call({ op: 'form' });
    assert.equal(form.status, 200);
    tick(2500);
    const sent = await call({ op: 'insert', table: 'orders', rows: [row({ name: '  Ana  ' })], form: { t: form.body.token, hp: '' } });
    assert.equal(sent.status, 200);
    assert.deepEqual(Object.keys(sent.body).sort(), ['count', 'created_at', 'id', 'receipt']);
    assert.equal(db.rows.length, 1);
    assert.match(db.rows[0].text, /NULL\) RETURNING/, 'no author on the row');
    assert.equal(db.rows[0].values[0], 'Ana', 'the name is stored trimmed');
    const back = await call({ op: 'receipt', table: 'orders', receipt: sent.body.receipt });
    assert.deepEqual([back.status, back.body.rows.length, back.body.rows[0].id], [200, 1, sent.body.id]);
    assert.deepEqual(await call({ op: 'receipt', table: 'orders', receipt: sent.body.receipt.slice(0, -2) + 'AA' }), { status: 403, body: { error: 'bad_receipt' } });
    assert.deepEqual(await call({ op: 'receipt', table: 'notes', receipt: sent.body.receipt }), { status: 400, body: { error: 'unknown_table' } });
    assert.deepEqual(await call({ op: 'select', table: 'orders' }), { status: 401, body: { error: 'unauthenticated' } });
    assert.deepEqual(await call({ op: 'select', table: 'orders' }, 'ann'), { status: 403, body: { error: 'maker_only' } });
    assert.equal((await call({ op: 'select', table: 'orders' }, 'mk')).body.rows.length, 1, 'the maker reads everything');
    // a signed-in person sending still leaves no author on the row
    tick(1000);
    const again = await call({ op: 'insert', table: 'orders', rows: [row({ items: 'tea' })], form: { t: form.body.token } }, 'ann');
    assert.equal(again.status, 200);
    assert.match(db.rows[1].text, /NULL\) RETURNING/);
    assert.equal(db.rows[1].values.includes(ANN), false);
});

test('handleDb: honeypot answers like a real send and stores nothing; every refusal stores nothing', async () => {
    const { g, tick } = guard();
    const db = fakeDb();
    const call = (body, ip = '8.8.8.8') => handleDb({ body, appId: 'cafe', auth: auth(), executor: db, submitGuard: g, ip });
    const tok = (await call({ op: 'form' })).body.token;
    tick(2500);
    const bot = await call({ op: 'insert', table: 'orders', rows: [row()], form: { t: tok, hp: 'http://spam.example' } });
    assert.equal(bot.status, 200);
    assert.deepEqual(Object.keys(bot.body).sort(), ['count', 'created_at', 'id', 'receipt']);
    assert.equal(db.rows.length, 0, 'nothing stored');
    const refused = [
        [{ op: 'insert', table: 'orders', rows: [row({ contact: 'nope' })], form: { t: tok } }, 400, 'contact_invalid'],
        [{ op: 'insert', table: 'orders', rows: [row()], form: {} }, 400, 'form_missing'],
        [{ op: 'insert', table: 'orders', rows: [row(), row()], form: { t: tok } }, 400, 'too_many_rows'],
        [{ op: 'insert', table: 'orders', rows: [row()], form: { t: tok }, extra: 1 }, 400, 'invalid_request'],
        [{ op: 'insert', table: 'orders', rows: [row({ user_id: ANN })], form: { t: tok } }, 400, 'reserved_column'],
    ];
    for (const [body, status, error] of refused) assert.deepEqual(await call(body), { status, body: { error } }, error);
    assert.equal(db.rows.length, 0);
    const ok = await call({ op: 'insert', table: 'orders', rows: [row()], form: { t: tok } });
    assert.equal(ok.status, 200);
    assert.deepEqual(await call({ op: 'insert', table: 'orders', rows: [row()], form: { t: tok } }), { status: 409, body: { error: 'duplicate' } });
    assert.equal(db.rows.length, 1);
});

test('handleDb: without the guard, sends and form tokens are refused, and other tables work as before', async () => {
    const db = fakeDb();
    const call = (body, bearer) => handleDb({ body, bearer, appId: 'cafe', auth: auth({ ann: { id: ANN } }), executor: db });
    assert.deepEqual(await call({ op: 'form' }), { status: 503, body: { error: 'submit_unavailable' } });
    assert.deepEqual(await call({ op: 'insert', table: 'orders', rows: [row()] }), { status: 503, body: { error: 'submit_unavailable' } });
    assert.equal((await call({ op: 'insert', table: 'notes', rows: [{ body: 'x' }] }, 'ann')).status, 200);
    assert.equal((await call({ op: 'insert', table: 'notes', rows: [{ body: 'x' }] })).status, 401);
});
