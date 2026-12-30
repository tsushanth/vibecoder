// Paged reads of 1000 rows at a time: when the row count is an exact multiple of the page size, the next page starts past the
// last row and PostgREST answers PGRST103 ("Requested range not satisfiable"). That means "no more rows", not a failure
// (same rule as GET /api/projects/my, #764).
import '../helpers/env.mjs';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { makeBuilder } from '../helpers/supabaseStub.mjs';
const { createTelegramRouter } = await import('../../routes/telegram.routes.js');
const { supabaseActiveCreatorsLoader } = await import('../../lib/costGuard.js');
const { supabaseStore } = await import('../../scripts/lib/nextStepNotify/store.mjs');

// A client whose tables hold `tables[name]` rows and that answers a range starting past the last row the way PostgREST does.
function pagingClient(tables) {
    const handler = (q) => {
        const rows = tables[q.table];
        if (!rows) return { data: null, error: { code: '42P01' } };
        const range = q.filters.find((f) => f[0] === 'range');
        if (!range) return { data: rows, error: null };
        const [, from, to] = range;
        if (from > 0 && from >= rows.length) return { data: null, error: { code: 'PGRST103', message: 'Requested range not satisfiable' } };
        return { data: rows.slice(from, to + 1), error: null };
    };
    return { from: (table) => makeBuilder(table, handler) };
}
const many = (n, make) => Array.from({ length: n }, (_, i) => make(i));

test('cost guard: 1000 matching events (one full page, then past the end) is a count, not a failed read', async () => {
    const client = pagingClient({ app_events: many(1000, (i) => ({ user_id: `u${i % 13}` })) });
    assert.equal(await supabaseActiveCreatorsLoader(client)(), 13);
    const two = pagingClient({ app_events: many(2000, (i) => ({ user_id: `u${i}` })) });
    assert.equal(await supabaseActiveCreatorsLoader(two)(), 2000);
});

test('cost guard: other errors on a later page still fail the read', async () => {
    let calls = 0;
    const client = { from: (table) => makeBuilder(table, (q) => (++calls === 1 ? { data: many(1000, (i) => ({ user_id: `u${i}` })), error: null } : { data: null, error: { code: '57014' } })) };
    await assert.rejects(supabaseActiveCreatorsLoader(client)(), /count failed: 57014/);
});

const SECRET = 'test-worker-secret';
const servers = [];
after(async () => { for (const s of servers) await s.close(); });
async function stats(tables) {
    const app = express(); app.use(express.json());
    app.use('/api/telegram', createTelegramRouter({ supabase: pagingClient(tables), workerSecret: SECRET, now: () => Date.now(), verifyUser: async () => null }));
    const s = await listen(app); servers.push(s);
    const r = await fetch(`${s.base}/api/telegram/stats?days=7`, { headers: { 'x-worker-secret': SECRET } });
    return { status: r.status, body: await r.json() };
}

test('telegram /stats: exactly 1000 channel events and 1000 promotion events are counted, not a 503 or a dropped block', async () => {
    const at = new Date().toISOString();
    const { status, body } = await stats({
        channel_events: many(1000, (i) => ({ event: 'start', language: 'en', chat_ref: `c${i}`, props: { start_payload: 'app' }, created_at: at })),
        app_events: many(1000, (i) => ({ event: 'promo_impression', user_id: `u${i}`, props: { surface: 'banner', lang: 'en' }, created_at: at })),
    });
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.events, 1000); assert.equal(body.totals.start, 1000); assert.equal(body.distinctChats, 1000);
    assert.notEqual(body.promotion, null);
    assert.equal(body.promotion.events, 1000);
});

test('telegram /stats: a missing channel_events table is still the 503 it was', async () => {
    const { status } = await stats({});
    assert.equal(status, 503);
});

test('next-step notify store: 1000 ready projects (a full page, then past the end) are read, not a failed read', async () => {
    const store = supabaseStore(pagingClient({ projects: many(1000, (i) => ({ id: `p${i}`, creator_id: `u${i}` })) }));
    const rows = await store.projects({ sinceIso: new Date(0).toISOString() });
    assert.equal(rows.length, 1000);
});
