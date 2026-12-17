// The `guest` access level: anyone reads and anyone adds one row at a time without sign-in (shared polls, sign-up sheets, group lists).
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSpec, planMigration } from '../schema.js';
import { buildQuery, VIEWABLE_ACCESS, PEOPLE_ACCESS } from '../query.js';

const T = (tables) => ({ version: 1, tables });
const votes = { access: 'guest', columns: { voter: { type: 'text', required: true }, choice: { type: 'text', required: true } } };
const spec = validateSpec(T({ votes }), { allowGuest: true }).spec;
const USER = '11111111-2222-3333-4444-555555555555';
const q = (request, userId) => buildQuery({ spec, schemaName: 'app_x', request, userId });

test('guest is refused unless the caller allows it, and never with password, card or ID columns', () => {
    assert.deepEqual(validateSpec(T({ votes })).errors, [{ code: 'bad_access', table: 'votes' }]);
    assert.equal(validateSpec(T({ votes }), { allowGuest: true }).ok, true);
    assert.equal(validateSpec(T({ votes }), { allowInbox: true }).ok, false, 'the inbox switch does not allow guest');
    for (const bad of ['password', 'card_number', 'ssn', 'national_id', 'iban']) {
        const v = validateSpec(T({ votes: { access: 'guest', columns: { [bad]: { type: 'text' } } } }), { allowGuest: true });
        assert.deepEqual(v.errors, [{ code: 'sensitive_column', table: 'votes', column: bad }], bad);
    }
});

test('an existing table is never switched to guest, however much is confirmed; a new guest table is created', () => {
    const cur = validateSpec(T({ votes: { ...votes, access: 'public_read' } })).spec;
    const plan = planMigration(cur, spec, { allowDestructive: true, allowWiderAccess: true });
    assert.deepEqual([plan.ok, plan.errors], [false, [{ code: 'guest_needs_new_table', table: 'votes' }]]);
    const fresh = planMigration(null, spec);
    assert.equal(fresh.ok, true);
    assert.match(fresh.statements[0], /create table "votes"/);
    // moving away from guest narrows and needs no confirmation
    const narrowed = validateSpec(T({ votes: { ...votes, access: 'public_read' } })).spec;
    assert.equal(planMigration(spec, narrowed).ok, true);
});

test('anyone reads every row of a guest table, signed in or not', () => {
    for (const who of [undefined, null, USER]) {
        const r = q({ op: 'select', table: 'votes' }, who);
        assert.equal(r.ok, true);
        assert.doesNotMatch(r.text, /"user_id" =/, 'not scoped to the caller');
    }
});

test('a visitor without sign-in adds one row at a time, with no author', () => {
    const r = q({ op: 'insert', table: 'votes', rows: [{ voter: 'Ana', choice: 'Tacos' }] }, null);
    assert.equal(r.ok, true);
    assert.match(r.text, /VALUES \(\$1, \$2, NULL\)/);
    assert.deepEqual(r.values, ['Ana', 'Tacos']);
    const many = q({ op: 'insert', table: 'votes', rows: [{ voter: 'a', choice: 'x' }, { voter: 'b', choice: 'x' }] }, null);
    assert.deepEqual([many.ok, many.code], [false, 'too_many_rows']);
});

test('a signed-in person adds rows under their own id and changes or deletes only their own rows', () => {
    const ins = q({ op: 'insert', table: 'votes', rows: [{ voter: 'a', choice: 'x' }, { voter: 'b', choice: 'y' }] }, USER);
    assert.equal(ins.ok, true);
    assert.ok(ins.values.includes(USER));
    const up = q({ op: 'update', table: 'votes', set: { choice: 'Pizza' }, where: [{ col: 'voter', op: 'eq', val: 'a' }] }, USER);
    assert.equal(up.ok, true);
    assert.match(up.text, /"user_id" = /);
    const del = q({ op: 'delete', table: 'votes', where: [{ col: 'voter', op: 'eq', val: 'a' }] }, USER);
    assert.match(del.text, /"user_id" = /);
});

test('without sign-in nothing can be changed or deleted in a guest table', () => {
    for (const request of [
        { op: 'update', table: 'votes', set: { choice: 'Pizza' }, where: [{ col: 'voter', op: 'eq', val: 'a' }] },
        { op: 'delete', table: 'votes', where: [{ col: 'voter', op: 'eq', val: 'a' }] },
    ]) assert.deepEqual([q(request, null).ok, q(request, null).status], [false, 401]);
});

test('other access levels still need sign-in to add a row', () => {
    for (const access of ['owner', 'public_read', 'authenticated', 'inbox']) {
        const s = validateSpec(T({ t: { access, columns: { v: { type: 'text' } } } }), { allowInbox: true }).spec;
        const r = buildQuery({ spec: s, schemaName: 'app_x', request: { op: 'insert', table: 't', rows: [{ v: 'x' }] }, userId: null });
        assert.deepEqual([r.ok, r.status], [false, 401], access);
    }
});

test('the maker can read guest rows in the dashboard; rows never name a person', () => {
    assert.ok(VIEWABLE_ACCESS.includes('guest'));
    assert.ok(!PEOPLE_ACCESS.includes('guest'));
});
