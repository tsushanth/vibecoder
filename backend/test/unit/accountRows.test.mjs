import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { USER_ROWS, PROJECT_ROWS, userRowsFor } from '../../lib/accountRows.js';

const sql = readFileSync(new URL('../../supabase/migrations/20261222120000_account_row_purge.sql', import.meta.url), 'utf8');
const route = readFileSync(new URL('../../routes/auth.routes.js', import.meta.url), 'utf8');

// Every table with a user-id column that VibeBuild writes (checked against the live schema on 2026-12-22). A new one must be added
// to lib/accountRows.js and to the purge function, or this test fails.
const ROUTE_BY_NAME = ['project_chats', 'project_feedback', 'push_tokens', 'deployments', 'projects', 'coin_transactions', 'user_coins', 'users'];
const EVENTS = ['app_events', 'channel_events'];

test('the database purge removes every table the route removes', () => {
    for (const { table, column } of [...USER_ROWS, ...PROJECT_ROWS]) {
        assert.match(sql, new RegExp(`delete from public\\.${table} where [^;]*\\b${column}\\b`), `${table}.${column} missing from the purge function`);
    }
    for (const table of [...ROUTE_BY_NAME, ...EVENTS]) assert.match(sql, new RegExp(`delete from public\\.${table}\\b`), `${table} missing from the purge function`);
});

test('the route applies the shared list before the users row', () => {
    assert.match(route, /userRowsFor\(userId\)[\s\S]*run\('users'/);
    assert.match(route, /PROJECT_ROWS[\s\S]*run\('projects', \(q\) => q\.delete\(\)/);
});

test('uuid-only tables are skipped for an id that is not a uuid (the delete would fail on the cast and keep the login)', () => {
    assert.ok(userRowsFor('device-123').every((r) => !r.uuid));
    assert.ok(userRowsFor('137636bf-adb2-4327-8201-231ec91b2bd1').some((r) => r.table === 'offer_grants'));
});

test('tables with a foreign key to users(user_id) are all in the list (one leftover row made the users delete fail)', () => {
    const fk = ['coin_transactions.creator_id', 'creator_earnings.creator_id', 'creator_earnings.spender_id', 'payout_requests.creator_id', 'stripe_accounts.user_id', 'custom_domains.user_id', 'deployments.user_id'];
    const have = new Set(USER_ROWS.map((r) => `${r.table}.${r.column}`));
    for (const f of fk) assert.ok(have.has(f), f);
});
