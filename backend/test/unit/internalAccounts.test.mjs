import test from 'node:test';
import assert from 'node:assert/strict';
import { createInternalMatcher, matches } from '../../lib/internalAccounts.js';

const ENV = {
    INTERNAL_ACCOUNT_USER_IDS: 'tg_1, uid-2',
    INTERNAL_ACCOUNT_EMAILS: 'Owner@Example.com',
    INTERNAL_ACCOUNT_EMAIL_DOMAINS: '@staff.test',
    INTERNAL_ACCOUNT_EMAIL_CONTAINS: 'testlab',
};

test('nothing is internal when nothing is configured', async () => {
    const m = createInternalMatcher({ env: {} });
    assert.equal(await m.isInternal({ userId: 'u', email: 'a@b.com' }), false);
    assert.equal(m.isInternalSync({}), false);
});

test('env lists: exact id, exact email (any case), domain, substring', async () => {
    const m = createInternalMatcher({ env: ENV });
    assert.equal(await m.isInternal({ userId: 'tg_1' }), true);
    assert.equal(await m.isInternal({ userId: 'tg_10' }), false, 'ids are exact, not prefixes');
    assert.equal(await m.isInternal({ userId: 'x', email: 'owner@example.COM' }), true);
    assert.equal(await m.isInternal({ userId: 'x', email: 'someone@staff.test' }), true);
    assert.equal(await m.isInternal({ userId: 'x', email: 'someone@notstaff.test' }), false, 'domain is not a suffix match on the whole address');
    assert.equal(await m.isInternal({ userId: 'x', email: 'a.TESTLAB.9@gmail.com' }), true);
    assert.equal(await m.isInternal({ userId: 'x', email: 'real.person@gmail.com' }), false);
    assert.equal(await m.isInternal({ userId: 'x' }), false);
});

test('a regex-looking value is plain text, so a typo cannot break a signup', async () => {
    const m = createInternalMatcher({ env: { INTERNAL_ACCOUNT_EMAIL_CONTAINS: '(.*+' } });
    assert.equal(await m.isInternal({ email: 'a@b.com' }), false);
    assert.equal(await m.isInternal({ email: 'weird(.*+@b.com' }), true);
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

test('a missing or failing table falls back to the env lists and never throws', async () => {
    const failing = { from: () => ({ select: () => ({ limit: async () => ({ data: null, error: { code: '42P01' } }) }) }) };
    const throwing = { from: () => { throw new Error('boom'); } };
    for (const client of [failing, throwing]) {
        const m = createInternalMatcher({ env: ENV, getClient: () => client });
        assert.equal(await m.isInternal({ userId: 'tg_1' }), true);
        assert.equal(await m.isInternal({ userId: 'nobody' }), false);
    }
});

test('matches() ignores junk input', () => {
    const lists = { user_id: new Set(), email: new Set(['a@b.c']), email_domain: new Set(), email_contains: new Set() };
    assert.equal(matches(lists, undefined), false);
    assert.equal(matches(lists, { email: 5 }), false);
    assert.equal(matches(lists, { email: ' A@B.C ' }), true);
});
