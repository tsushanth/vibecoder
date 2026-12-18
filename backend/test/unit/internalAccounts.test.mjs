import test from 'node:test';
import assert from 'node:assert/strict';
import { createInternalMatcher, matches, MIN_CONTAINS_LENGTH } from '../../lib/internalAccounts.js';

// Fixtures use example addresses only and a neutral marker; nothing here says how the real accounts are named.
const ENV = {
    INTERNAL_ACCOUNT_USER_IDS: 'tg_1, uid-2',
    INTERNAL_ACCOUNT_EMAILS: 'Staff.One@Example.com',
    INTERNAL_ACCOUNT_EMAIL_DOMAINS: '@staff.example',
    INTERNAL_ACCOUNT_EMAIL_CONTAINS: 'ci-account-marker',
};

test('nothing is internal when nothing is configured', async () => {
    const m = createInternalMatcher({ env: {} });
    assert.equal(await m.isInternal({ userId: 'u', email: 'a@b.com' }), false);
    assert.equal(m.isInternalSync({}), false);
});

test('env lists: exact id, exact email (any case), domain (with or without @), substring', async () => {
    const m = createInternalMatcher({ env: ENV });
    assert.equal(await m.isInternal({ userId: 'tg_1' }), true);
    assert.equal(await m.isInternal({ userId: 'tg_10' }), false, 'ids are exact, not prefixes');
    assert.equal(await m.isInternal({ userId: 'x', email: 'staff.one@example.COM' }), true);
    assert.equal(await m.isInternal({ userId: 'x', email: 'someone@staff.example' }), true);
    assert.equal(await m.isInternal({ userId: 'x', email: 'someone@notstaff.example' }), false);
    assert.equal(await m.isInternal({ userId: 'x', email: 'a.CI-ACCOUNT-MARKER.9@mail.example' }), true);
    assert.equal(await m.isInternal({ userId: 'x', email: 'real.person@mail.example' }), false);
    assert.equal(await m.isInternal({ userId: 'x' }), false);
});

test('a short email_contains value is refused, so "test" cannot flag real people', async () => {
    assert.equal(MIN_CONTAINS_LENGTH, 6);
    const warn = console.warn; let warned = 0; console.warn = () => { warned++; };
    try {
        for (const value of ['test', 'qa', 'abcde', '@abcde']) {
            const m = createInternalMatcher({ env: { INTERNAL_ACCOUNT_EMAIL_CONTAINS: value } });
            for (const email of ['latest.news@mail.example', 'dave+test@mail.example', 'abcde@mail.example']) assert.equal(await m.isInternal({ email }), false, `${value} / ${email}`);
        }
        const exactly = createInternalMatcher({ env: { INTERNAL_ACCOUNT_EMAIL_CONTAINS: 'abcdef' } });
        assert.equal(await exactly.isInternal({ email: 'x.abcdef@mail.example' }), true);
    } finally { console.warn = warn; }
    assert.ok(warned >= 1, 'the refusal is logged');
    const client = { from: () => ({ select: () => ({ limit: async () => ({ data: [{ kind: 'email_contains', value: 'test' }], error: null }) }) }) };
    assert.equal(await createInternalMatcher({ env: {}, getClient: () => client }).isInternal({ email: 'latest.news@mail.example' }), false, 'the table list obeys the same rule');
});

test('a regex-looking value is plain text, so a typo cannot break a signup', async () => {
    const m = createInternalMatcher({ env: { INTERNAL_ACCOUNT_EMAIL_CONTAINS: '(.*+' + 'abcdef' } });
    assert.equal(await m.isInternal({ email: 'a@b.com' }), false);
    assert.equal(await m.isInternal({ email: 'weird(.*+abcdef@b.com' }), true);
});

test('the table list is read, cached for 5 minutes, and merged with the env lists', async () => {
    let reads = 0; let t = 1_000;
    const client = { from: (name) => { assert.equal(name, 'vibebuild_internal_accounts'); return { select: () => ({ limit: async () => { reads++; return { data: [{ kind: 'email', value: 'Lab@Example.org' }, { kind: 'bogus', value: 'x' }, { kind: 'user_id', value: 'tbl-1' }], error: null }; } }) }; } };
    const m = createInternalMatcher({ env: ENV, getClient: () => client, now: () => t });
    assert.equal(await m.isInternal({ email: 'lab@example.org' }), true);
    assert.equal(await m.isInternal({ userId: 'tbl-1' }), true);
    assert.equal(await m.isInternal({ userId: 'tg_1' }), true);
    assert.equal(reads, 1);
    t += 6 * 60_000;
    await m.isInternal({ userId: 'u' });
    assert.equal(reads, 2);
});

test('a missing, failing or slow table falls back to the env lists, never throws, and never holds the caller past the timeout', async () => {
    const failing = { from: () => ({ select: () => ({ limit: async () => ({ data: null, error: { code: '42P01' } }) }) }) };
    const throwing = { from: () => { throw new Error('boom'); } };
    for (const client of [failing, throwing]) {
        const m = createInternalMatcher({ env: ENV, getClient: () => client });
        assert.equal(await m.isInternal({ userId: 'tg_1' }), true);
        assert.equal(await m.isInternal({ userId: 'nobody' }), false);
    }
    const hang = { from: () => ({ select: () => ({ limit: () => new Promise(() => {}) }) }) };
    const m = createInternalMatcher({ env: ENV, getClient: () => hang, timeoutMs: 30 });
    const t0 = Date.now();
    assert.equal(await m.isInternal({ userId: 'tg_1' }), true);
    assert.ok(Date.now() - t0 < 500);
});

test('matches() ignores junk input', () => {
    const lists = { user_id: new Set(), email: new Set(['a@b.c']), email_domain: new Set(), email_contains: new Set() };
    assert.equal(matches(lists, undefined), false);
    assert.equal(matches(lists, { email: 5 }), false);
    assert.equal(matches(lists, { email: ' A@B.C ' }), true);
});
