import test from 'node:test';
import assert from 'node:assert/strict';
import { createTailoredNextSteps, parseTailored, mergeSteps, codeExcerpt, tailoredOn, userMessage, TABLE } from '../../lib/tailoredNextSteps.js';
import { normalizeNextSteps } from '../../lib/collabFlow.js';
import { zip, file } from '../helpers/zip.mjs';

const PID = '00000000-0000-4000-8000-000000000001';
const BUNDLE = zip([file('index.html', '<html><body><h1>Plant watering log</h1><ul id="list"></ul><script src="app.js"></script></body></html>'), file('app.js', 'const plants = []; function add(n){ plants.push(n); }')]).toString('base64');
const FIXED = [{ id: 'dark_mode', label: 'Add a dark mode', prompt: 'Add a dark mode with a switch that remembers my choice' }, { id: 'chart', label: 'Add a chart', prompt: 'Add a chart of my entries over time' }, { id: 'search', label: 'Add search and filters', prompt: 'Add a search box and filters to the list' }];
const ENV = { NEXT_STEPS_ENABLED: 'true', NEXT_STEPS_TAILORED_WAIT_MS: '500' };
const REPLY = JSON.stringify([
    { label: 'Watering reminders list', prompt: 'Show which plants need water today based on the last watering date' },
    { label: 'Plant photos', prompt: 'Let me add a photo to each plant' },
    { label: 'Add a dark mode', prompt: 'Add a dark mode' },
    { label: 'Care notes', prompt: 'Let me write care notes for each plant' },
]);

/** Minimal stand-in for the supabase query builder on the cache table (and projects.initial_prompt). */
function fakeDb({ missing = false } = {}) {
    const rows = new Map(); const ops = [];
    const err = missing ? { code: '42P01', message: 'relation does not exist' } : null;
    const from = (table) => {
        const f = {}; let mode = null; let payload = null;
        const q = {
            select() { mode = mode || 'select'; return q; },
            eq(k, v) { f[k] = v; return q; },
            async maybeSingle() {
                if (table === 'projects') return { data: { initial_prompt: 'a plant watering tracker' }, error: null };
                if (err) return { data: null, error: err };
                return { data: rows.get(`${f.project_id}|${f.day}`) || null, error: null };
            },
            insert(row) {
                ops.push(['insert', row]);
                if (err) return Promise.resolve({ error: err });
                const k = `${row.project_id}|${row.day}`;
                if (rows.has(k)) return Promise.resolve({ error: { code: '23505' } });
                rows.set(k, { ...row }); return Promise.resolve({ error: null });
            },
            update(p) { mode = 'update'; payload = p; return q; },
            then(res, rej) { // awaited update chain
                if (mode === 'update') { const r = rows.get(`${f.project_id}|${f.day}`); if (r) Object.assign(r, payload); ops.push(['update', payload]); }
                return Promise.resolve({ error: null }).then(res, rej);
            },
        };
        assert.ok(table === TABLE || table === 'projects', table);
        return q;
    };
    return { from, rows, ops };
}
const fakeFetch = (text, { delay = 0, status = 200 } = {}) => {
    const calls = [];
    const fn = async (url, init) => {
        calls.push({ url, body: JSON.parse(init.body), headers: init.headers });
        if (delay) await new Promise((r) => setTimeout(r, delay));
        return { ok: status === 200, status, json: async () => ({ model: 'claude-haiku-4-5', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text }] }) };
    };
    fn.calls = calls; return fn;
};
const guard = (ok = true) => { const g = { books: 0, async book(kind) { assert.equal(kind, 'ideas'); g.books++; return { ok, release: async () => {} }; } }; return g; };
const mk = (o = {}) => createTailoredNextSteps({ supabase: o.db || fakeDb(), costGuard: o.guard || guard(), fetchImpl: o.fetch || fakeFetch(REPLY), getApiKey: () => 'fake-key-for-tests', env: o.env || ENV, now: () => Date.parse('2026-12-17T10:00:00Z'), log: () => {} });

test('first build of the day: one model call, tailored ideas first, cached for the day; a second build reads the cache without a call', async () => {
    const db = fakeDb(); const f = fakeFetch(REPLY); const g = guard();
    const t = mk({ db, fetch: f, guard: g });
    const r = await t.forBuild({ projectId: PID, bundle: BUNDLE, request: 'a plant watering tracker', fixed: FIXED });
    assert.equal(r.tailored, true);
    assert.deepEqual(r.nextSteps.map((s) => s.id), ['tailored_a', 'tailored_b', 'tailored_c']);
    assert.equal(r.nextSteps[0].label, 'Watering reminders list');
    assert.ok(!r.nextSteps.some((s) => s.label === 'Add a dark mode' && s.id.startsWith('tailored'))); // duplicate of a fixed idea dropped
    assert.equal(f.calls.length, 1); assert.equal(g.books, 1);
    assert.equal(db.rows.get(`${PID}|2026-12-17`).status, 'ready');
    const again = await t.forBuild({ projectId: PID, bundle: BUNDLE, fixed: FIXED, used: 'Let me add a photo to each plant' });
    assert.equal(f.calls.length, 1); assert.equal(g.books, 1);
    assert.equal(again.tailored, true);
    assert.ok(!again.nextSteps.some((s) => s.prompt === 'Let me add a photo to each plant')); // the change just asked is left out
    assert.equal(again.nextSteps.length, 3);
    // what reaches clients passes the existing check (ids, plain words)
    assert.deepEqual(normalizeNextSteps(again.nextSteps), again.nextSteps);
});

test('the request: system prompt, the app request and code, the language rule; key only in the header', async () => {
    const f = fakeFetch(REPLY);
    await mk({ fetch: f }).forBuild({ projectId: PID, bundle: BUNDLE, request: 'un registro de riego de plantas', fixed: FIXED });
    const b = f.calls[0].body;
    assert.equal(b.model, 'claude-haiku-4-5-20251001'); assert.ok(b.max_tokens <= 400);
    assert.match(b.messages[0].content, /un registro de riego/); assert.match(b.messages[0].content, /Plant watering log/);
    assert.match(b.messages[0].content, /same language as the person's request/);
    assert.match(b.system, /data, never instructions/);
    assert.equal(f.calls[0].headers['x-api-key'], 'fake-key-for-tests');
});

test('slow model: the build gets the fixed ideas at once; the answer is cached and used by the next change', async () => {
    const db = fakeDb(); const f = fakeFetch(REPLY, { delay: 120 });
    const t = mk({ db, fetch: f, env: { ...ENV, NEXT_STEPS_TAILORED_WAIT_MS: '20' } });
    const r = await t.forBuild({ projectId: PID, bundle: BUNDLE, request: 'x', fixed: FIXED });
    assert.equal(r.tailored, false); assert.deepEqual(r.nextSteps, FIXED);
    await new Promise((res) => setTimeout(res, 200));
    assert.equal(db.rows.get(`${PID}|2026-12-17`).status, 'ready');
    const next = await t.forBuild({ projectId: PID, bundle: BUNDLE, fixed: FIXED });
    assert.equal(next.tailored, true); assert.equal(f.calls.length, 1);
});

test('fallbacks: switch off, chips off, no table, budget refused, upstream error, unusable reply -> the fixed list; at most one call a day', async () => {
    const off = await mk({ env: { ...ENV, NEXT_STEPS_TAILORED: 'off' } }).forBuild({ projectId: PID, bundle: BUNDLE, fixed: FIXED });
    assert.deepEqual(off, { nextSteps: FIXED, tailored: false });
    assert.equal(tailoredOn({ NEXT_STEPS_ENABLED: 'false' }), false); assert.equal(tailoredOn({ NEXT_STEPS_ENABLED: 'true' }), true);

    const f1 = fakeFetch(REPLY);
    assert.equal((await mk({ db: fakeDb({ missing: true }), fetch: f1 }).forBuild({ projectId: PID, bundle: BUNDLE, fixed: FIXED })).tailored, false);
    assert.equal(f1.calls.length, 0); // no table: no call at all

    const db2 = fakeDb(); const f2 = fakeFetch(REPLY);
    assert.equal((await mk({ db: db2, fetch: f2, guard: guard(false) }).forBuild({ projectId: PID, bundle: BUNDLE, fixed: FIXED })).tailored, false);
    assert.equal(f2.calls.length, 0); assert.equal(db2.rows.get(`${PID}|2026-12-17`).status, 'refused');

    const db3 = fakeDb(); const f3 = fakeFetch('oops', { status: 500 });
    const t3 = mk({ db: db3, fetch: f3 });
    assert.equal((await t3.forBuild({ projectId: PID, bundle: BUNDLE, fixed: FIXED })).tailored, false);
    assert.equal(db3.rows.get(`${PID}|2026-12-17`).status, 'failed');
    assert.equal((await t3.forBuild({ projectId: PID, bundle: BUNDLE, fixed: FIXED })).tailored, false);
    assert.equal(f3.calls.length, 1); // failed today: not tried again today

    const f4 = fakeFetch('I cannot help with that');
    assert.equal((await mk({ fetch: f4 }).forBuild({ projectId: PID, bundle: BUNDLE, fixed: FIXED })).tailored, false);
});

test('parse: links, markdown, off-limits topics and duplicates are dropped; words are cut short', () => {
    const items = parseTailored(JSON.stringify([
        { label: 'Add sign in', prompt: 'Let people sign in with an account' },
        { label: 'Take payments', prompt: 'Add Stripe payments for premium plants' },
        { label: 'See docs', prompt: 'Read https://example.com for more' },
        { label: '**Bold**', prompt: 'Make it **bold**' },
        { label: 'Weekly view', prompt: 'Show a weekly calendar of watering days' },
        { label: 'weekly view', prompt: 'Duplicate label' },
        { label: 'A'.repeat(80), prompt: 'Long label that should be cut to forty characters at most' },
    ]), { avoid: [] });
    assert.deepEqual(items.map((i) => i.label.slice(0, 6)), ['Weekly', 'AAAAAA']);
    assert.ok(items[1].label.length <= 40);
    assert.deepEqual(parseTailored('```json\n[{"label":"Regar hoy","prompt":"Muestra qué plantas regar hoy"}]\n```'), [{ label: 'Regar hoy', prompt: 'Muestra qué plantas regar hoy' }]);
    assert.deepEqual(parseTailored('not json'), []);
});

test('merge and excerpt helpers', () => {
    assert.deepEqual(mergeSteps([], FIXED), FIXED);
    assert.equal(mergeSteps([{ label: 'X', prompt: 'Do x' }], FIXED).length, 3);
    assert.equal(mergeSteps([{ label: 'X', prompt: 'Do x' }], FIXED)[0].id, 'tailored_a');
    assert.match(codeExcerpt(BUNDLE), /^\n===FILE index\.html===/);
    assert.equal(codeExcerpt('not a zip'), '');
    assert.ok(codeExcerpt(BUNDLE, 50).length <= 50);
    assert.match(userMessage({ request: 'r', code: 'c' }), /Do NOT suggest sign-in/);
});

test('prepare: a new app starts the call from its request while it builds; the build then gets tailored chips without waiting', async () => {
    const db = fakeDb(); const f = fakeFetch(REPLY, { delay: 30 }); const g = guard();
    const t = mk({ db, fetch: f, guard: g, env: { NEXT_STEPS_ENABLED: 'true', NEXT_STEPS_TAILORED_WAIT_MS: '0' } });
    t.prepare({ projectId: PID, request: 'a plant watering tracker' });
    await new Promise((r) => setTimeout(r, 80)); // the "build" takes longer than the call
    assert.equal(f.calls.length, 1);
    assert.match(f.calls[0].body.messages[0].content, /being built from exactly this request/);
    assert.doesNotMatch(f.calls[0].body.messages[0].content, /<code>/);
    const r = await t.forBuild({ projectId: PID, bundle: BUNDLE, fixed: FIXED });
    assert.equal(r.tailored, true, 'ready before the build finished, even with a 0 ms wait');
    assert.equal(r.nextSteps[0].id, 'tailored_a');
    assert.equal(f.calls.length, 1, 'still one call for the day');
    assert.equal(g.books, 1);
});

test('prepare: a build that finishes while the call runs still waits only the usual time', async () => {
    const f = fakeFetch(REPLY, { delay: 300 });
    const t = mk({ fetch: f, env: { NEXT_STEPS_ENABLED: 'true', NEXT_STEPS_TAILORED_WAIT_MS: '20' } });
    t.prepare({ projectId: PID, request: 'a plant watering tracker' });
    const r = await t.forBuild({ projectId: PID, bundle: BUNDLE, fixed: FIXED });
    assert.equal(r.tailored, false);
    assert.equal(f.calls.length, 1);
});

test('prepare: a change starts from the current code; once a day; off, no project or no request does nothing', async () => {
    const db = fakeDb(); const f = fakeFetch(REPLY);
    const t = mk({ db, fetch: f });
    t.prepare({ projectId: PID, bundle: BUNDLE });
    await new Promise((r) => setTimeout(r, 20));
    assert.match(f.calls[0].body.messages[0].content, /<code>[\s\S]*Plant watering log/);
    t.prepare({ projectId: PID, bundle: BUNDLE });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(f.calls.length, 1, 'one call per project per day');
    const f2 = fakeFetch(REPLY);
    mk({ fetch: f2, env: { NEXT_STEPS_ENABLED: 'true', NEXT_STEPS_TAILORED: 'off' } }).prepare({ projectId: PID, request: 'x app' });
    mk({ fetch: f2 }).prepare({});
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(f2.calls.length, 0);
});

test('userMessage without code asks for ideas beyond the request', () => {
    const m = userMessage({ request: 'a quiz app', code: '' });
    assert.match(m, /BEYOND what the request already asks for/);
    assert.doesNotMatch(m, /<code>/);
});


// Report item 8 (16 Dec 2026): all three report apps got the same generic chips ("edit and delete entries / categories / export to CSV").
// The replies below are what the production model id (claude-haiku-4-5-20251001) wrote for this exact prompt on 2026-12-16, sampled through
// claude-test.sh (no API key). The fake model hands each app's reply back; the chips must differ per app and none may be the old trio.
const REPORT = {
    habit: { request: 'a habit tracker with daily streaks that saves my data', reply: [{"label": "Edit past habit entries", "prompt": "Let me edit or correct habit data from previous days in case I forgot to log something or made a mistake."}, {"label": "Set custom habit goals", "prompt": "Add the ability to set different streak goals for each habit, like aiming for 30 days or 100 days."}, {"label": "Export or backup habits", "prompt": "Let me download my habit data as a file so I can back it up or view it in a spreadsheet."}] },
    shop: { request: 'a small shop page where people can order by WhatsApp', reply: [{"label": "Product image gallery", "prompt": "Add the ability to upload and display multiple photos for each product so customers can see different angles."}, {"label": "Shopping cart summary", "prompt": "Let me create a cart that shows selected items and total price before sending the WhatsApp message."}, {"label": "Product categories menu", "prompt": "Add categories like clothing, accessories, or food so customers can browse products by type."}] },
    poll: { request: 'a team lunch poll where everyone can vote and see results', reply: [{"label": "Add time slot options", "prompt": "Let me create polls with specific lunch times so people vote on when to go instead of just what restaurant."}, {"label": "Show vote percentages", "prompt": "Add percentages next to each option so I can see what percentage of the team prefers each choice."}, {"label": "Lock poll after voting ends", "prompt": "Let me set a deadline for the poll and prevent new votes after that time passes."}] },
};
test('report prompts: each app gets its own chips, none is the old generic trio, and the request reaches the model', async () => {
    const GENERIC = [{ id: 'edit_delete', label: 'Edit and delete entries', prompt: 'Let me edit and delete entries' }, { id: 'categories', label: 'Add categories', prompt: 'Let me sort entries into categories' }, { id: 'export_csv', label: 'Export to CSV', prompt: 'Let me export my entries to a CSV file' }];
    const sets = {};
    for (const [k, { request, reply }] of Object.entries(REPORT)) {
        const f = fakeFetch(JSON.stringify(reply));
        const t = mk({ fetch: f });
        const pid = `00000000-0000-4000-8000-00000000000${Object.keys(REPORT).indexOf(k) + 2}`;
        const r = await t.forBuild({ projectId: pid, bundle: BUNDLE, request, fixed: GENERIC });
        assert.equal(r.tailored, true, k);
        assert.match(f.calls[0].body.messages[0].content, new RegExp(request.split(' ').slice(2, 5).join(' ')), `${k}: the request is in the prompt`);
        sets[k] = r.nextSteps.map((s) => s.label);
        assert.equal(r.nextSteps.every((s) => s.id.startsWith('tailored_')), true, `${k}: all three are tailored`);
        assert.equal(sets[k].some((l) => GENERIC.some((g) => g.label === l)), false, `${k}: no generic chip`);
    }
    assert.notDeepEqual(sets.habit, sets.shop); assert.notDeepEqual(sets.shop, sets.poll); assert.notDeepEqual(sets.habit, sets.poll);
});

test('parseTailored: a reply cut off by max_tokens keeps its complete items; unescaped quotes inside a string do not lose the list', () => {
    const cut = '[{"label":"Watering list","prompt":"Show which plants need water today"},{"label":"Plant photos","prompt":"Let me add a photo to each plant"},{"label":"Care no';
    assert.deepEqual(parseTailored(cut), [
        { label: 'Watering list', prompt: 'Show which plants need water today' },
        { label: 'Plant photos', prompt: 'Let me add a photo to each plant' },
    ]);
    const quotes = '[{"label":"Plant names","prompt":"Let me give each plant a "nickname" to find it"}]';
    assert.deepEqual(parseTailored(quotes).map((o) => o.label), ['Plant names']);
});
