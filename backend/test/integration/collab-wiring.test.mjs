import '../helpers/env.mjs';
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase, eqOf } from '../helpers/supabaseStub.mjs';
const { supabase } = await import('../../config/database.js');

// The real project routes with PROJECT_COLLAB on and off. Off: a member's request is refused exactly as before and the membership table is never read.
// On: an editor passes the creator check on the routes that allow it and on no others, a viewer on none, and an unproven id on none.
const PID = '01234567-89ab-cdef-0123-456789abcdef';
const OTHER = '76543210-89ab-cdef-0123-456789abcdef';
const ACCOUNTS = { 'real-owner': 'owner@example.com', 'ed': 'ed@example.com', 'vw': 'vw@example.com', 'stranger': 's@example.com', 'device-9': null, 'device-owner': null };
let members, events, memberReads, projectReads, writes, ownerOf;
stubSupabase(supabase, (q) => {
    if (q.table === 'vibebuild_project_members') { memberReads += 1; const rows = members.filter((r) => r.project_id === eqOf(q, 'project_id') && r.user_id === eqOf(q, 'user_id') && r.status === eqOf(q, 'status')); return { data: rows[0] ?? null, error: null }; }
    if (q.table === 'vibebuild_project_member_events') { events.push(q.payload); return { data: null, error: null }; }
    if (q.op !== 'select') writes.push({ table: q.table, op: q.op });
    if (q.table === 'users') { const id = eqOf(q, 'user_id'); return { data: id in ACCOUNTS ? { email: ACCOUNTS[id] } : null, error: null }; }
    if (q.table === 'projects') {
        projectReads += 1;
        if (q.single) return { data: { id: eqOf(q, 'id') || PID, title: 'T', creator_id: ownerOf, status: 'failed', initial_prompt: 'a todo app', bundle: 'QUJD', github_repo: 'app-1', free_tweaks_remaining: 3, project_type: 'react', description: 'd', creator_name: 'n' }, error: null };
        return { data: [], error: null };
    }
    return q.single ? { data: null, error: { code: 'PGRST116' } } : { data: [], error: null };
});
supabase.auth.getUser = async (t) => (String(t).startsWith('tok-') ? { data: { user: { id: String(t).slice(4) } }, error: null } : { data: { user: null }, error: { message: 'bad token' } });
const { default: router } = await import('../../routes/projects.routes.js');

const realFetch = globalThis.fetch; let srv;
const origLog = { log: console.log, warn: console.warn, error: console.error };
before(async () => {
    globalThis.fetch = (url, opts = {}) => { const u = new URL(String(url)); if (u.hostname === '127.0.0.1') return realFetch(url, opts); return Promise.resolve(new Response('{"error":"stop"}', { status: 500, headers: { 'content-type': 'application/json' } })); };
    const app = express(); app.use(express.json({ limit: '5mb' })); app.locals.proxyAdmin = { configured: false }; app.use('/api/projects', router);
    srv = await listen(app);
});
after(async () => { globalThis.fetch = realFetch; Object.assign(console, origLog); delete process.env.PROJECT_COLLAB; await srv.close(); });
const seat = (userId, role, extra = {}) => members.push({ project_id: PID, user_id: userId, role, status: 'active', ...extra });
beforeEach(() => { members = []; events = []; memberReads = 0; projectReads = 0; writes = []; ownerOf = 'real-owner'; delete process.env.PROJECT_COLLAB; });

const call = async (method, path, body, token) => {
    projectReads = 0; writes.length = 0;
    console.log = console.warn = console.error = () => {};
    try { return await realFetch(`${srv.base}/api/projects${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }); }
    finally { Object.assign(console, origLog); }
};
const passed = (r) => ![401, 403].includes(r.status);

const ALLOWED_TO_EDITORS = [
    ['tweak', 'POST', `/${PID}/tweak`, { tweakDescription: 'make the buttons blue' }],
    ['revert', 'POST', `/${PID}/revert/abc1234`, {}],
    ['retry', 'POST', `/${PID}/retry`, {}],
    ['export-apk', 'POST', `/${PID}/export-apk`, {}],
    ['rename', 'PATCH', `/${PID}`, { title: 'New name' }],
];
const OWNER_ONLY = [
    ['delete', 'DELETE', `/${PID}`, {}],
    ['change visibility', 'PATCH', `/${PID}`, { isPublic: false }],
    ['rename + visibility together', 'PATCH', `/${PID}`, { title: 'New name', isPublic: false }],
];

for (const [name, method, path, extra] of [...ALLOWED_TO_EDITORS, ...OWNER_ONLY]) {
    test(`${name}, flag OFF: a member is refused as before and the membership table is never read`, async () => {
        seat('ed', 'editor');
        const r = await call(method, path, { userId: 'ed', ...extra }, 'tok-ed'); await r.text();
        assert.equal(r.status, 403); assert.equal(memberReads, 0); assert.equal(events.length, 0); assert.deepEqual(writes, []);
    });
    test(`${name}, flag OFF: the owner is unchanged and the membership table is never read`, async () => {
        const r = await call(method, path, { userId: 'real-owner', ...extra }, 'tok-real-owner'); await r.text();
        assert.ok(passed(r), `status ${r.status}`); assert.equal(memberReads, 0);
    });
    test(`${name}, flag ON: the owner never touches the membership table or the audit trail`, async () => {
        process.env.PROJECT_COLLAB = 'on';
        const r = await call(method, path, { userId: 'real-owner', ...extra }, 'tok-real-owner'); await r.text();
        assert.ok(passed(r), `status ${r.status}`); assert.equal(memberReads, 0); assert.equal(events.length, 0);
    });
}

for (const [name, method, path, extra] of ALLOWED_TO_EDITORS) {
    test(`${name}, flag ON: an editor with their own token gets through, and the action is audited`, async () => {
        process.env.PROJECT_COLLAB = 'on'; seat('ed', 'editor');
        const r = await call(method, path, { userId: 'ed', ...extra }, 'tok-ed'); await r.text();
        assert.ok(passed(r), `status ${r.status}`); assert.ok(projectReads >= 1);
        assert.equal(events.length, 1); assert.equal(events[0].actor_id, 'ed'); assert.equal(events[0].event, 'member_action');
    });
    test(`${name}, flag ON: a viewer is refused (403) and nothing is written`, async () => {
        process.env.PROJECT_COLLAB = 'on'; seat('vw', 'viewer');
        const r = await call(method, path, { userId: 'vw', ...extra }, 'tok-vw'); await r.text();
        assert.equal(r.status, 403); assert.equal(events.length, 0); assert.deepEqual(writes, []);
    });
    test(`${name}, flag ON: a stranger, a pending invitee and a removed member are refused`, async () => {
        process.env.PROJECT_COLLAB = 'on'; seat('ed', 'editor', { status: 'pending' }); seat('vw', 'editor', { status: 'removed' });
        for (const who of ['stranger', 'ed', 'vw']) { const r = await call(method, path, { userId: who, ...extra }, `tok-${who}`); await r.text(); assert.equal(r.status, 403, who); }
        assert.equal(events.length, 0);
    });
    test(`${name}, flag ON: a membership in another project grants nothing here`, async () => {
        process.env.PROJECT_COLLAB = 'on'; members.push({ project_id: OTHER, user_id: 'ed', role: 'editor', status: 'active' });
        const r = await call(method, path, { userId: 'ed', ...extra }, 'tok-ed'); await r.text();
        assert.equal(r.status, 403); assert.equal(events.length, 0);
    });
    test(`${name}, flag ON: an unproven id never acts as a member (anonymous device id with a seat row, no token; another user's token for the member's id)`, async () => {
        process.env.PROJECT_COLLAB = 'on'; seat('device-9', 'editor'); seat('ed', 'editor');
        let r = await call(method, path, { userId: 'device-9', ...extra }); await r.text(); assert.equal(r.status, 403);
        r = await call(method, path, { userId: 'ed', ...extra }, 'tok-stranger'); await r.text(); assert.equal(r.status, 403);
        r = await call(method, path, { userId: 'ed', ...extra }); await r.text(); assert.equal(r.status, 401);
        assert.equal(events.length, 0);
    });
}

for (const [name, method, path, extra] of OWNER_ONLY) {
    test(`${name}, flag ON: an editor is refused and nothing is written`, async () => {
        process.env.PROJECT_COLLAB = 'on'; seat('ed', 'editor');
        const r = await call(method, path, { userId: 'ed', ...extra }, 'tok-ed'); await r.text();
        assert.equal(r.status, 403); assert.deepEqual(writes, []); assert.equal(events.length, 0);
    });
}

test('a seat does not let an anonymous-device-id OWNER be impersonated: the creator check still decides for the creator', async () => {
    process.env.PROJECT_COLLAB = 'on'; ownerOf = 'device-owner';
    const r = await call('PATCH', `/${PID}`, { userId: 'device-owner', title: 'X' }); await r.text();
    assert.ok(passed(r)); assert.equal(memberReads, 0); // unchanged behaviour for anonymous owners
});

test('static guard: only these five actions are wired into the project routes, so delete, publish, domains, secrets and source export stay creator-only', () => {
    const dir = new URL('../../routes/', import.meta.url);
    const seen = [];
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.js'))) {
        const src = fs.readFileSync(new URL(f, dir), 'utf8');
        for (const m of src.matchAll(/collabAllows\(req, project, userId, ([^)]*?)\)/g)) seen.push([f, m[1].trim()]);
    }
    assert.deepEqual(seen.map(([f, a]) => `${f}:${a}`).sort(), [
        "projects.routes.js:'export_apk'", "projects.routes.js:'is_public' in update.fields ? 'visibility' : 'rename'", "projects.routes.js:'retry'", "projects.routes.js:'revert'", "projects.routes.js:'tweak'",
    ]);
    for (const f of ['deploy.routes.js', 'domains.routes.js', 'secrets.routes.js', 'github.routes.js', 'appdata.routes.js']) assert.ok(!fs.readFileSync(new URL(f, dir), 'utf8').includes('collab'), f);
    // delete keeps its original line
    assert.match(fs.readFileSync(new URL('projects.routes.js', dir), 'utf8'), /if \(project\.creator_id !== userId\) \{\n\s+return res\.status\(403\)\.json\(\{ error: 'Only the project creator can delete this project' \}\);/);
});
