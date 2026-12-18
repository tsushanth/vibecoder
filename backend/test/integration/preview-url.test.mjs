import '../helpers/env.mjs';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase, eqOf } from '../helpers/supabaseStub.mjs';

const { supabase } = await import('../../config/database.js');
const PID = 'abcdef12-3456-7890-abcd-ef1234567890';
const queries = [];
let row = null;
stubSupabase(supabase, (q) => {
    queries.push(q);
    if (q.single && row && eqOf(q, 'id') === PID) return { data: row, error: null };
    if (q.single) return { data: null, error: { code: 'PGRST116' } };
    return { data: [], error: null };
});
const { default: router } = await import('../../routes/projects.routes.js');
let srv;
before(async () => { const app = express(); app.set('trust proxy', true); app.use(express.json()); app.use('/api/projects', router); srv = await listen(app); });
after(async () => { await srv.close(); });
const get = async (id) => { const r = await fetch(`${srv.base}/api/projects/${id}/preview-url`); return { status: r.status, body: await r.json() }; };

test('preview-url: the two addresses of a project, read only, with no play counted', async () => {
    row = { preview_url: 'https://prev-abcdef12.vibebuild.cc', published_url: null };
    queries.length = 0;
    assert.deepEqual(await get(PID), { status: 200, body: { success: true, previewUrl: 'https://prev-abcdef12.vibebuild.cc', publishedUrl: null } });
    assert.deepEqual(queries.map((q) => q.op), ['select']);
});

test('preview-url: unknown and malformed ids are a plain 404', async () => {
    row = null;
    assert.equal((await get(PID)).status, 404);
    assert.equal((await get('not-an-id')).status, 404);
});
