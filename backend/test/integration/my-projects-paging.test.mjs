import '../helpers/env.mjs';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase } from '../helpers/supabaseStub.mjs';
const { supabase } = await import('../../config/database.js');

// GET /api/projects/my past the last page: Supabase answers PGRST103 "Requested range not satisfiable". That is an empty page
// with the real total, not a 500 (RiddleVerse #585 / #590 sibling).
const TOTAL = 3;
const seen = [];
stubSupabase(supabase, (q) => {
    const range = q.filters.find((f) => f[0] === 'range');
    const sel = q.filters.find((f) => f[0] === 'select');
    seen.push({ range: range?.slice(1), head: !!sel?.[2]?.head });
    if (sel?.[2]?.head) return { data: null, error: null, count: TOTAL };
    if (range && range[1] >= TOTAL) return { data: null, error: { code: 'PGRST103', message: 'Requested range not satisfiable' }, count: null };
    const rows = Array.from({ length: TOTAL }, (_, i) => ({ id: `p${i}`, title: `App ${i}`, creator_id: 'u1', status: 'ready' }));
    return { data: rows.slice(range[1], range[2] + 1), error: null, count: TOTAL };
});
const { default: projects } = await import('../../routes/projects.routes.js');

let srv;
before(async () => { const app = express(); app.use(express.json()); app.use('/api/projects', projects); srv = await listen(app); });
after(async () => { await srv.close(); });
const get = async (p) => { const e = console.error; console.error = () => {}; try { const r = await fetch(`${srv.base}${p}`); return { status: r.status, body: await r.json() }; } finally { console.error = e; } };

test('an offset past the last row answers 200 with an empty page and the real total', async () => {
    const r = await get('/api/projects/my?userId=u1&limit=10&offset=50');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.projects, []);
    assert.equal(r.body.totalCount, TOTAL);
    assert.equal(r.body.hasMore, false);
});

test('limit and offset are clamped: negative offset and zero/huge limit read a valid range', async () => {
    seen.length = 0;
    const r = await get('/api/projects/my?userId=u1&limit=0&offset=-5');
    assert.equal(r.status, 200);
    assert.deepEqual(seen[0].range, [0, 49]);
    seen.length = 0;
    await get('/api/projects/my?userId=u1&limit=-3');
    assert.deepEqual(seen[0].range, [0, 0]);
    seen.length = 0;
    await get('/api/projects/my?userId=u1&limit=1000');
    assert.deepEqual(seen[0].range, [0, 99]);
});

test('a normal page is unchanged', async () => {
    const r = await get('/api/projects/my?userId=u1&limit=2&offset=0');
    assert.equal(r.status, 200);
    assert.equal(r.body.projects.length, 2);
    assert.equal(r.body.totalCount, TOTAL);
    assert.equal(r.body.hasMore, true);
});
