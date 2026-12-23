import '../helpers/env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import express from 'express';
import { createReportsRouter, cleanNote, NOTE_MAX } from '../../routes/reports.routes.js';
import { listen } from '../helpers/http.mjs';

const P = '137636bf-adb2-4327-8201-231ec91b2bd1';
const U = '0b6a3c58-3f0e-4c55-9d7e-6f3a0d6c2b11';

async function serve({ user = null, error = null, ip = '1.2.3.4' } = {}) {
    const rows = []; const alerts = [];
    const client = { from: (t) => ({ insert: async (row) => { rows.push({ t, ...row }); return { error }; } }) };
    const app = express();
    app.use(express.json());
    app.use('/api/reports', createReportsRouter({ verifyUser: async () => user, client, report: (flow, err, ctx) => alerts.push({ flow, message: err.message, ctx }), ipOf: () => ip }));
    const s = await listen(app);
    const post = (body, headers = {}) => fetch(`${s.base}/api/reports`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { rows, alerts, post, close: s.close };
}

test('a signed-in report is stored with the token user, and the owner is alerted without the note', async () => {
    const s = await serve({ user: U });
    const r = await s.post({ projectId: P, reason: 'offensive', note: '  bad words here ', surface: 'browse', reporterId: 'someone-else' }, { 'x-platform': 'android' });
    await s.close();
    assert.equal(r.status, 201);
    assert.deepEqual(s.rows, [{ t: 'vibebuild_content_reports', project_id: P, reporter_id: U, reason: 'offensive', note: 'bad words here', surface: 'browse', platform: 'android' }]);
    assert.equal(s.alerts.length, 1);
    assert.equal(s.alerts[0].flow, 'content_report');
    assert.ok(!JSON.stringify(s.alerts).includes('bad words'));
    assert.equal(s.alerts[0].ctx.project_id, P);
});

test('without sign-in the report is stored with no reporter; bad input is refused before the database', async () => {
    const s = await serve();
    assert.equal((await s.post({ projectId: P, reason: 'sexual' })).status, 201);
    assert.equal(s.rows[0].reporter_id, null);
    assert.equal(s.rows[0].note, null);
    assert.equal(s.rows[0].surface, 'other');
    assert.equal((await s.post({ projectId: 'nope', reason: 'sexual' })).status, 400);
    assert.equal((await s.post({ projectId: P, reason: 'spam' })).status, 400);
    assert.equal(s.rows.length, 1);
    await s.close();
});

test('an address without sign-in is limited to 5 an hour', async () => {
    const s = await serve();
    for (let i = 0; i < 5; i += 1) assert.equal((await s.post({ projectId: P, reason: 'other' })).status, 201);
    assert.equal((await s.post({ projectId: P, reason: 'other' })).status, 429);
    assert.equal(s.rows.length, 5);
    await s.close();
});

test('a signed-in person is limited to 10 an hour', async () => {
    const s = await serve({ user: U });
    for (let i = 0; i < 10; i += 1) assert.equal((await s.post({ projectId: P, reason: 'violent' })).status, 201);
    assert.equal((await s.post({ projectId: P, reason: 'violent' })).status, 429);
    await s.close();
});

test('a second report of the same project is answered as received; a missing project is 404; a store error is 503 and reported', async () => {
    const dup = await serve({ user: U, error: { code: '23505' } });
    const r = await dup.post({ projectId: P, reason: 'illegal' });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).duplicate, true);
    assert.equal(dup.alerts.length, 0);
    await dup.close();
    const gone = await serve({ error: { code: '23503' } });
    assert.equal((await gone.post({ projectId: P, reason: 'illegal' })).status, 404);
    await gone.close();
    const broken = await serve({ error: { code: '42P01' } });
    assert.equal((await broken.post({ projectId: P, reason: 'illegal' })).status, 503);
    assert.deepEqual(broken.alerts.map((a) => a.flow), ['content_report:store']);
    await broken.close();
});

test('notes are cleaned and cut', () => {
    assert.equal(cleanNote(''), null);
    assert.equal(cleanNote(42), null);
    assert.equal(cleanNote('a\u0000b\nc'), 'a b\nc');
    assert.equal([...cleanNote('x'.repeat(NOTE_MAX + 50))].length, NOTE_MAX);
});

test('the table has RLS on and no grants for anon or authenticated', () => {
    const sql = readFileSync(new URL('../../supabase/migrations/20261222200000_content_reports.sql', import.meta.url), 'utf8');
    assert.match(sql, /alter table public\.vibebuild_content_reports enable row level security/);
    assert.match(sql, /revoke all on public\.vibebuild_content_reports from public, anon, authenticated/);
    assert.doesNotMatch(sql, /create policy/i);
    assert.match(sql, /references auth\.users\(id\) on delete cascade/);
});
