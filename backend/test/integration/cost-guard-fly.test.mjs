// The per-address caps must see the REAL caller on Fly. Fly's proxy puts the real address in Fly-Client-IP, and with `trust proxy 1`
// Express's req.ip can be the app's own shared address (the last X-Forwarded-For hop). Every other test uses `trust proxy true`, which
// cannot show this; this file runs the app exactly as server.js configures it (`trust proxy 1`) with Fly's header shape.
import '../helpers/env.mjs';
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase } from '../helpers/supabaseStub.mjs';
const { supabase } = await import('../../config/database.js');
const usage = []; let seq = 0;
stubSupabase(supabase, (q) => {
    if (q.table === 'subscription_usage') {
        if (q.op === 'insert') { const r = { id: ++seq, ...q.payload }; usage.push(r); return { data: { id: r.id }, error: null }; }
        if (q.op === 'delete') return { data: null, error: null };
        return { data: [], count: usage.length, error: null };
    }
    if (q.table === 'projects' && q.op === 'insert') return { data: { id: q.payload?.id }, error: null };
    if (q.single) return { data: null, error: { code: 'PGRST116' } };
    return { data: [], error: null };
});
const { default: projects } = await import('../../routes/projects.routes.js');
const { costGuard } = await import('../../lib/costGuard.js');

const realFetch = globalThis.fetch; let workerCalls = 0, srv;
before(async () => {
    globalThis.fetch = (url, o = {}) => {
        const u = new URL(String(url));
        if (u.hostname === '127.0.0.1') return realFetch(url, o);
        if (u.pathname === '/generate') workerCalls++;
        return Promise.resolve(new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }));
    };
    const app = express(); app.set('trust proxy', 1); app.use(express.json());   // exactly as server.js
    app.get('/whoami', (req, res) => res.json({ ip: req.ip }));
    app.use('/api/projects', projects);
    srv = await listen(app);
    await new Promise((r) => setTimeout(r, 100));
});
after(async () => { globalThis.fetch = realFetch; delete process.env.FLY_APP_NAME; await srv.close(); });
beforeEach(() => { process.env.COST_GUARD_MODE = 'enforce'; process.env.COST_IP_BUILDS_PER_HOUR = '3'; delete process.env.FLY_APP_NAME; workerCalls = 0; usage.length = 0; costGuard.reset(); });

const quiet = async (fn) => { const o = [console.log, console.warn, console.error]; console.log = console.warn = console.error = () => {}; try { return await fn(); } finally { [console.log, console.warn, console.error] = o; } };
let n = 0;
// What Fly sends: the real caller in Fly-Client-IP, and X-Forwarded-For = "<caller>, <the app's shared address>".
const viaFly = (caller) => ({ 'fly-client-ip': caller, 'x-forwarded-for': `${caller}, 172.16.9.9` });
const gen = (headers) => quiet(async () => { const r = await realFetch(`${srv.base}/api/projects/generate`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ prompt: 'a habit tracker with streaks', userId: `fly-user-${++n}`, stream: false }) }); await r.text(); return r.status; });

test('PROOF of the hazard: with `trust proxy 1` and Fly\'s X-Forwarded-For shape, req.ip is the shared last hop for every caller', async () => {
    const who = async (caller) => (await (await realFetch(`${srv.base}/whoami`, { headers: viaFly(caller) })).json()).ip;
    assert.equal(await who('198.51.100.1'), await who('198.51.100.2'));   // the same address for two different people
});

test('on Fly (FLY_APP_NAME set) two different callers get two different buckets, and the 4th build of ONE caller is refused', async () => {
    process.env.FLY_APP_NAME = 'vibecoder-api';
    const a = [], b = [];
    for (let i = 0; i < 5; i++) a.push(await gen(viaFly('198.51.100.1')));
    assert.deepEqual(a, [200, 200, 200, 429, 429]);
    for (let i = 0; i < 3; i++) b.push(await gen(viaFly('198.51.100.2')));      // a different person is not locked out by the first
    assert.deepEqual(b, [200, 200, 200]);
});

test('a caller who sends their own X-Forwarded-For or a fake Fly-Client-IP value cannot pick another bucket: Fly overwrites its header', async () => {
    process.env.FLY_APP_NAME = 'vibecoder-api';
    // Fly replaces Fly-Client-IP with the true address; what the test sends is what Fly would have written. Spoofed XFF entries are ignored.
    const out = [];
    for (let i = 0; i < 4; i++) out.push(await gen({ 'fly-client-ip': '198.51.100.3', 'x-forwarded-for': `10.${i}.0.1, 198.51.100.3, 172.16.9.9` }));
    assert.deepEqual(out, [200, 200, 200, 429]);
});

test('IPv6 callers are limited per /64: new addresses inside one prefix do not reset the window', async () => {
    process.env.FLY_APP_NAME = 'vibecoder-api';
    const out = [];
    for (let i = 0; i < 5; i++) out.push(await gen(viaFly(`2001:db8:aa:bb:${i}:${i}:${i}:${i}`)));
    assert.deepEqual(out, [200, 200, 200, 429, 429]);
    assert.equal(await gen(viaFly('2001:db8:aa:cc::1')), 200);
});

test('the default is REPORT: a deploy with no env refuses nothing, however many requests share an address', async () => {
    delete process.env.COST_GUARD_MODE; process.env.FLY_APP_NAME = 'vibecoder-api';
    const out = [];
    for (let i = 0; i < 8; i++) out.push(await gen(viaFly('198.51.100.9')));
    assert.ok(out.every((x) => x === 200), out.join(','));
});
