// Report items 7 and 9 (16 Dec 2026 hands-on comparison): no admin page open to visitors, and a designed first impression.
// Fakes only: a stand-in model, no network, no key.
import test from 'node:test';
import assert from 'node:assert/strict';
import { adminProblems, findAdminView, hasMakerGate, withAdminCheck, withAdminRules, ADMIN_RULES_MAKER, ADMIN_RULES_NO_MAKER, adminGuardOn } from '../../lib/admincheck.js';
import { PHOTOS, photosUsed, injectPhotos, appNameOf, withDesignRules, DESIGN_RULES, MAX_PHOTOS, designOn } from '../../lib/design.js';
import { withSdkFlags, usesMaker } from '../../lib/sdkflags.js';
import { injectSdk, loadVibeSdk } from '../../lib/vibe.js';
import { generateApp } from '../../lib/generate.js';
import { staticChecks } from '../../lib/checks.js';
import { parseSchemaFile } from '../../lib/dataschema.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SHOP = 'a small shop page where people can order by WhatsApp';
const reply = (files) => Object.entries(files).map(([p, c]) => `<file path="${p}">\n${c}\n</file>`).join('\n');
const llmOf = (...texts) => { const calls = []; return { calls, chat: async ({ messages }) => { calls.push(messages.map((m) => m.content)); return { text: texts[Math.min(calls.length - 1, texts.length - 1)], costUsd: 0.001 }; } }; };
const withEnv = async (env, fn) => { const old = {}; for (const k of Object.keys(env)) { old[k] = process.env[k]; process.env[k] = env[k]; } try { return await fn(); } finally { for (const k of Object.keys(env)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } } };

// The draft the report saw from a competitor for this exact prompt: a shop plus a "Shop manager" anyone can open.
const OPEN_SHOP = {
    'index.html': `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>Bodega</title></head><body>
<header><h1>Bodega</h1><a href="#manager">Shop manager</a></header>
<main id="shop"><button onclick="order()">Order on WhatsApp</button></main>
<section id="manager" hidden><h2>Shop manager</h2><button onclick="addProduct()">Add product</button><ul id="orders"></ul></section>
<script>const WHATSAPP_NUMBER='+12025550123';function order(){location.assign('https://wa.me/'+WHATSAPP_NUMBER.replace(/\\D/g,'')+'?text=hi')}function addProduct(){}
document.querySelector('a[href="#manager"]').onclick=()=>{document.getElementById('manager').hidden=false};</script></body></html>`,
};
// The repaired draft: the manager view only after the server says this is the maker; products in maker_write, orders in inbox.
const GATED_SHOP = {
    'index.html': OPEN_SHOP['index.html'].replace('<a href="#manager">Shop manager</a>', '<a href="#" id="signin">Sign in</a>').replace('Order on WhatsApp</button>', 'Order on WhatsApp</button><p>What you send here, and your email address, can be seen by the person who made this app.</p>').replace('<script>', '<script src="vibe.js"></script><script>vibe.auth.ready.then(async()=>{if(await vibe.auth.isMaker()){document.getElementById("manager").hidden=false;vibe.db.from("orders").select().catch(()=>{})}vibe.db.from("products").select().catch(()=>{})});').replace("document.querySelector('a[href=\"#manager\"]').onclick=()=>{document.getElementById('manager').hidden=false};", ''),
    'vibe.schema.json': '{"version":1,"tables":{"products":{"access":"maker_write","columns":{"name":{"type":"text","required":true},"price":{"type":"number"}}},"orders":{"access":"inbox","columns":{"items":{"type":"text","required":true}}}}}',
};

test('item 7: the WhatsApp shop with an open "Shop manager" is found and sent back; gated on vibe.auth.isMaker() it passes', () => {
    assert.deepEqual(findAdminView(OPEN_SHOP), { file: 'index.html', why: 'title' });
    assert.equal(hasMakerGate(OPEN_SHOP), false);
    const [p] = adminProblems(OPEN_SHOP, { on: true, maker: true });
    assert.match(p, /can be opened by anyone/);
    assert.match(p, /vibe\.auth\.isMaker\(\)/);
    assert.equal(hasMakerGate(GATED_SHOP), true);
    assert.deepEqual(adminProblems(GATED_SHOP, { on: true, maker: true }), []);
});

test('item 7: without the maker role an admin view is never allowed, even gated; with the guard off nothing changes', () => {
    assert.match(adminProblems(GATED_SHOP, { on: true, maker: false })[0], /Remove it.*inbox.*constants/s);
    assert.deepEqual(adminProblems(OPEN_SHOP, { on: false, maker: true }), []);
    assert.equal(adminGuardOn({ ADMIN_GUARD_ENABLED: 'true' }), true);
    assert.equal(adminGuardOn({ ADMIN_GUARD_ENABLED: '1' }), false);
    assert.equal(withAdminRules('R', { on: false }), 'R');
    assert.ok(withAdminRules('R', { on: true, maker: true }).endsWith(ADMIN_RULES_MAKER));
    assert.ok(withAdminRules('R', { on: true, maker: false }).endsWith(ADMIN_RULES_NO_MAKER));
});

test('item 7: ordinary apps are not mistaken for admin views', () => {
    const plain = { 'index.html': '<h1>Streaks</h1><p>No admin needed: your habits stay yours.</p><div class="dashboard">Today</div><script>const settings={}</script>' };
    assert.equal(findAdminView(plain), null);
    assert.equal(findAdminView({ 'vibe.js': '<h2>Admin panel</h2>' }), null, 'the SDK is not the app');
    assert.ok(findAdminView({ 'app.js': 'route("#admin")' }));
    assert.ok(findAdminView({ 'index.html': '<div id="admin-panel"></div>' }));
});

test('item 7, WhatsApp shop prompt end to end with a stand-in model: the open manager is repaired into the gated one', async () => {
    const llm = llmOf(reply(OPEN_SHOP), reply(GATED_SHOP));
    const check = withAdminCheck((files) => staticChecks(files, { vibe: true }), { on: true, maker: true });
    const r = await withEnv({ MAKER_ROLE_ENABLED: 'true', VIBE_PROXY_ENABLED: 'true', INBOX_ENABLED: 'true' }, () => generateApp({ prompt: SHOP, llm, models: ['a'], rules: withAdminRules('R', { on: true, maker: true }), check }));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(llm.calls.length, 2, 'one repair');
    assert.match(llm.calls[0][0], /Admin views \(never open to visitors\)/, 'the rules reach the model');
    assert.match(llm.calls[1].join('\n'), /can be opened by anyone/, 'the repair is told what is wrong');
    assert.match(r.files['index.html'], /vibe\.auth\.isMaker\(\)/, JSON.stringify(r.attempts));
});

test('item 7: an unprotected admin view that survives the repair is soft: the build still ships (the publish sheet warns)', async () => {
    const check = withAdminCheck(async () => ({ ok: true }), { on: true, maker: true });
    const c = await check(OPEN_SHOP);
    assert.equal(c.ok, false);
    assert.equal(c.soft, true);
    const hard = await withAdminCheck(async () => ({ ok: false, problems: ['x'] }), { on: true, maker: true })(OPEN_SHOP);
    assert.equal(hard.soft, undefined);
    assert.equal(hard.problems.length, 2);
});

test('maker_write passes the worker schema check only with the maker role on', async () => {
    const text = GATED_SHOP['vibe.schema.json'];
    assert.equal((await withEnv({ MAKER_ROLE_ENABLED: 'false', INBOX_ENABLED: 'true', VIBE_PROXY_ENABLED: 'true' }, async () => parseSchemaFile(text))).ok, false);
    assert.equal((await withEnv({ MAKER_ROLE_ENABLED: 'true', INBOX_ENABLED: 'true', VIBE_PROXY_ENABLED: 'true' }, async () => parseSchemaFile(text))).ok, true);
});

test('SDK: the isMaker block is cut unless the maker role is on or the app already calls it', () => {
    const sdk = loadVibeSdk();
    assert.match(sdk, /BEGIN vibe\.auth\.maker/);
    assert.doesNotMatch(withSdkFlags(sdk, {}), /isMaker/);
    assert.match(withSdkFlags(sdk, { maker: true }), /window\.vibe\.auth\.isMaker = /);
    assert.equal(usesMaker(GATED_SHOP), true);
    const out = injectSdk({ 'index.html': GATED_SHOP['index.html'] }, { sdk, enabled: true });
    assert.match(out['vibe.js'], /isMaker/, 'an app that calls it keeps it');
    const plain = injectSdk({ 'index.html': '<script src="vibe.js"></script><script>vibe.auth.user()</script>' }, { sdk, enabled: true });
    assert.doesNotMatch(plain['vibe.js'], /isMaker/);
});

// ---- item 9 ----

test('item 9: every listed photo exists, is a small JPEG, and is public domain (CC0 or PDM) in CREDITS.json', () => {
    const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'assets', 'photos');
    const credits = JSON.parse(fs.readFileSync(path.join(dir, 'CREDITS.json'), 'utf8'));
    let total = 0;
    for (const name of Object.keys(PHOTOS)) {
        const buf = fs.readFileSync(path.join(dir, `${name}.jpg`));
        assert.equal(buf[0], 0xff); assert.equal(buf[1], 0xd8, `${name} is a JPEG`);
        assert.ok(buf.length < 60_000, `${name} is small`);
        assert.ok(/^(cc0|pdm)-1\.0$/.test(credits[name]?.license), `${name} is public domain`);
        total += buf.length;
    }
    assert.ok(total * (MAX_PHOTOS / Object.keys(PHOTOS).length) < 250_000);
});

test('item 9: only referenced, known photos are copied in, at most 6; nothing happens with the flag off', () => {
    const files = { 'index.html': '<img src="photos/croissant.jpg"><img src="photos/croissant.jpg"><img src="photos/unicorn.jpg">', 'app.js': "const p=['photos/coffee.jpg','photos/pizza.jpg','photos/burger.jpg','photos/salad.jpg','photos/pasta.jpg','photos/tacos.jpg']" };
    assert.deepEqual(photosUsed(files), ['croissant', 'coffee', 'pizza', 'burger', 'salad', 'pasta']);
    const out = injectPhotos(files, { enabled: true });
    assert.ok(Buffer.isBuffer(out['photos/croissant.jpg']));
    assert.equal(Object.keys(out).filter((k) => k.startsWith('photos/')).length, 6);
    assert.equal(out['photos/unicorn.jpg'], undefined);
    assert.equal(injectPhotos(files, { enabled: false }), files);
    assert.equal(designOn({ DESIGN_RULES_ENABLED: 'true' }), true);
});

test('item 9: the brand name is read from <meta name="application-name">, cleaned and bounded', () => {
    assert.equal(appNameOf({ 'index.html': '<meta name="application-name" content="Honeycrumb">' }), 'Honeycrumb');
    assert.equal(appNameOf({ 'index.html': '<meta content="Bodega &amp; Sol" name="application-name">' }), 'Bodega & Sol');
    assert.equal(appNameOf({ 'index.html': '<title>x</title>' }), null);
    assert.equal(appNameOf({ 'index.html': `<meta name="application-name" content="${'x'.repeat(40)}">` }), null);
});

test('item 9: the design rules ask for a brand name, marked samples that never count, idea chips, and only local photos', () => {
    assert.equal(withDesignRules('R', false), 'R');
    const r = withDesignRules('R', true);
    assert.ok(r.endsWith(DESIGN_RULES));
    assert.match(DESIGN_RULES, /application-name/);
    assert.match(DESIGN_RULES, /"Sample" badge/);
    assert.match(DESIGN_RULES, /never counted in totals, votes, streaks or results/);
    assert.match(DESIGN_RULES, /Never invent people, voters, orders, reviews or sales/);
    assert.match(DESIGN_RULES, /idea chips/);
    assert.match(DESIGN_RULES, /Never any other image URL/);
    assert.ok(DESIGN_RULES.length < 2200, 'the rules stay short: they ride on every new build');
});

test('item 9: a local photo passes the external-resource checks', () => {
    const html = '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><h1>Pizza place</h1><p>Fresh every day, baked in a stone oven, picked up at the counter.</p><img src="photos/pizza.jpg" alt="Pizza"></body></html>';
    assert.equal(staticChecks({ 'index.html': html }, {}).ok, true);
});
