import test from 'node:test';
import assert from 'node:assert/strict';
import { writeZip } from '../../lib/zipKit.js';
import { scanFiles, scanBundle, secretFinding, pagePasswordIn, guestFindings, paymentFromUrl, fixWords, SCAN_KINDS, scanEnabled } from '../../lib/securityScan.js';

const zip = (files) => writeZip(Object.entries(files).map(([path, data]) => ({ path, data: Buffer.from(data) }))).toString('base64');
const kinds = (f) => f.map((x) => `${x.kind}:${x.severity}`);
const files = (o) => Object.entries(o).map(([name, text]) => ({ name, text }));
// Key-shaped values are put together at run time so no literal in the repo looks like a real key (pre-push secrets scan).
const RND = 'q8Zr1fP0x9LmK2vT7hY3wN6cJ4sD5gH8kB2nM7pQ1rS3tU6vW9xY0z';
const P = { ant: ['sk', 'ant', 'api03', ''].join('-'), google: ['AI', 'za'].join(''), live: ['sk', 'live', ''].join('_'), test: ['sk', 'test', ''].join('_'), pk: ['pk', 'live', ''].join('_'), hf: ['hf', ''].join('_'), pem: ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' ') };
const jwt = (payload) => ['eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9', Buffer.from(JSON.stringify(payload)).toString('base64url'), RND.slice(0, 43)].join('.');
const schema = (tables) => ({ version: 1, tables: Object.fromEntries(Object.entries(tables).map(([n, [access, cols = ['name']]]) => [n, { access, columns: Object.fromEntries(cols.map((c) => [c, { type: 'text' }])) }])) });

// The Replit-style shop from the 16 Dec report: customer page plus an open "Shop manager".
const SHOP_HTML = `<!doctype html><html><body><h1>Bodega Sol</h1><section id="shop"><h2>Our products</h2><button id="order">Order on WhatsApp</button></section>
<section id="manager" style="display:none"><h2>Shop manager</h2><h3>Edit products</h3><h3>All orders</h3><ul id="orders"></ul></section>
<script>if (location.hash === '#manager') document.getElementById('manager').style.display = 'block';</script></body></html>`;

test('public_admin: an open shop manager is serious and comes with a fix; the maker-gated one is clean', () => {
    const f = scanFiles({ files: files({ 'index.html': SHOP_HTML }) });
    assert.deepEqual(kinds(f), ['public_admin:serious']);
    assert.match(f[0].fix.words, /^Security fix: the admin view \(index\.html\).*vibe\.auth\.isMaker\(\)/);
    const gated = SHOP_HTML.replace('<script>', '<script>async function m(){ if (!(await vibe.auth.isMaker())) return; }\n');
    assert.deepEqual(scanFiles({ files: files({ 'index.html': gated }) }), []);
});

test('page_password: an admin view opened by a PIN written in the page (seen in a real published app) is serious', () => {
    const html = `<button id="admin">⚙</button><div id="adminModal"><h2>Admin panel</h2><form id="loginForm"><input id="password" type="password"></form></div>
<script>loginForm.onsubmit = () => { if (document.getElementById('password').value === 'ciber2025') openEditor(); };</script>`;
    assert.deepEqual(kinds(scanFiles({ files: files({ 'index.html': html }) })), ['page_password:serious']);
    assert.equal(pagePasswordIn(`const ADMIN_PASSWORD = 'shop123';`), true);
    assert.equal(pagePasswordIn(`if (pin === "4321") unlock();`), true);
    assert.equal(pagePasswordIn(`const pw = document.getElementById('pw').value; await vibe.auth.requestCode(email);`), false);
    // a password field for the app's own sign-up, with no admin view, is not a finding at all
    assert.deepEqual(scanFiles({ files: files({ 'index.html': `<h1>Notes</h1><input type="password" id="password"><script>if (password.value === '') alert('Type a password')</script>` }) }), []);
});

test('secret_in_code: provider keys, private keys and service tokens are serious; public keys and placeholders are not findings', () => {
    assert.deepEqual(secretFinding(`const k = "${P.ant}${RND}";`), { severity: 'serious', detail: 'anthropic' });
    assert.deepEqual(secretFinding(`const s = "${P.live}${RND.slice(0, 24)}";`), { severity: 'serious', detail: 'stripe' });
    assert.deepEqual(secretFinding(`const s = "${P.test}${RND.slice(0, 24)}";`), { severity: 'serious', detail: 'stripe_test' });
    assert.deepEqual(secretFinding(`const h = "${P.hf}${RND.slice(0, 34)}";`), { severity: 'serious', detail: 'huggingface' });
    assert.deepEqual(secretFinding(`const pem = \`${P.pem}\nMIIB...\`;`), { severity: 'serious', detail: 'private_key' });
    assert.deepEqual(secretFinding(`const svc = "${jwt({ role: 'service_role', iss: 'supabase' })}";`), { severity: 'serious', detail: 'token' });
    assert.deepEqual(secretFinding(`headers: { Authorization: 'Bearer ' + x }, apiKey: "${RND.slice(0, 26)}"`), { severity: 'serious', detail: 'assigned_key' });
    assert.deepEqual(secretFinding(`const maps = "${P.google}${RND.slice(0, 35)}";`), { severity: 'warning', detail: 'google_browser_key' });
    for (const s of [`const anon = "${jwt({ role: 'anon', iss: 'supabase' })}";`, `Stripe("${P.pk}${RND.slice(0, 24)}")`, `const key = "${P.ant}xxxxxxxxxxxxxxxxxxxxxxxx";`,
        `apiKey: "YOUR_API_KEY_GOES_HERE_1234"`, `const token = localStorage.getItem('token');`, `vibe.api('weather', '/now', { q })`]) assert.equal(secretFinding(s), null, s);
});

test('a secret in one file and a Google key in another: the serious one is reported', () => {
    const f = scanFiles({ files: files({ 'index.html': `<h1>W</h1><script src="a.js"></script>`, 'a.js': `const g = "${P.google}${RND.slice(0, 35)}";`, 'b.js': `const s = "${P.live}${RND.slice(0, 24)}";` }) });
    assert.deepEqual(f.map((x) => [x.kind, x.severity, x.file]), [['secret_in_code', 'serious', 'b.js']]);
});

test('guest tables: maker content is anyone_can_write (serious); votes and orders are what the app needs; odd ones are warnings', () => {
    assert.deepEqual(guestFindings(schema({ votes: ['guest', ['voter', 'choice']], orders: ['guest', ['item', 'qty', 'customer']] })), { makerContent: [], unusual: [], trusted: [] });
    const f = scanFiles({ files: files({ 'index.html': '<h1>Shop</h1>' }), schema: schema({ products: ['guest', ['name', 'price']], votes: ['guest'] }) });
    assert.deepEqual(kinds(f), ['anyone_can_write:serious']);
    assert.deepEqual(f[0].tables, ['products']);
    assert.match(f[0].fix.words, /products.*"maker_write"/);
    const w = scanFiles({ files: files({ 'index.html': '<h1>x</h1>' }), schema: schema({ widgets: ['guest'], orders: ['guest', ['item', 'status']] }) });
    assert.deepEqual(w.map((x) => [x.kind, x.severity, x.tables, x.columns]), [['open_guest_writes', 'warning', ['widgets', 'orders'], ['status']]]);
    assert.equal(w[0].fix, undefined); // warnings have no one-tap fix
    // owner, inbox, maker_write and public_read tables are never these findings
    assert.deepEqual(scanFiles({ files: files({ 'index.html': '<h1>x</h1>' }), schema: schema({ products: ['maker_write'], orders: ['inbox'], posts: ['public_read'], notes: ['owner'] }) }), []);
});

test('anyone_can_delete: a future level and a connector DELETE without vibe.db are serious', () => {
    const f = scanFiles({ files: files({ 'index.html': '<h1>x</h1>' }), schema: schema({ notes: ['public_write'] }) });
    assert.deepEqual(kinds(f), ['anyone_can_delete:serious']);
    const api = scanFiles({ files: files({ 'index.html': '<h1>x</h1>', 'app.js': `await vibe.api('airtable', '/v0/rows/' + id, { method: 'DELETE' });` }) });
    assert.deepEqual(kinds(api), ['anyone_can_delete:serious']);
});

test('payment_from_url: the address bar as proof is serious; vibe.pay.confirm() and plain bill trackers are not findings', () => {
    assert.equal(paymentFromUrl(`if (new URLSearchParams(location.search).get('vibe_pay') === 'success') showThanks();`), true);
    assert.equal(paymentFromUrl(`const q = new URLSearchParams(location.search); if (q.get('paid')) { localStorage.setItem('premium', '1'); }`), true);
    assert.equal(paymentFromUrl(`if (location.search.includes('?success=true')) { isPaid = true; }`), true);
    assert.equal(paymentFromUrl(`const r = await vibe.pay.confirm(); if (r.paid) showThanks(); // ?vibe_pay=success`), false);
    assert.equal(paymentFromUrl(`bill.paid = true; render(); const tab = location.hash.slice(1);`), false);
    assert.equal(paymentFromUrl(`const p = new URLSearchParams(location.search).get('level');`), false);
    const f = scanFiles({ files: files({ 'index.html': '<h1>Recipes</h1><script src="pay.js"></script>', 'pay.js': `if (location.search.indexOf('vibe_pay=success') > -1) document.body.classList.add('premium');` }) });
    assert.deepEqual(f.map((x) => [x.kind, x.severity, x.file]), [['payment_from_url', 'serious', 'pay.js']]);
    assert.match(f[0].fix.words, /vibe\.pay\.confirm\(\)/);
});

test('ordering: serious findings first, then warnings; every kind is listed and every serious kind has fix words', () => {
    const f = scanFiles({ files: files({ 'index.html': SHOP_HTML, 'k.js': `const g = "${P.google}${RND.slice(0, 35)}";` }), schema: schema({ widgets: ['guest'] }) });
    assert.deepEqual(kinds(f), ['public_admin:serious', 'secret_in_code:warning', 'open_guest_writes:warning']);
    for (const k of SCAN_KINDS) if (!['open_guest_writes'].includes(k)) assert.match(fixWords({ kind: k, file: 'index.html', tables: ['t'] }), /^Security fix: .*Change nothing else\.$/, k);
});

test('fix words only carry cleaned file and table names', () => {
    const w = fixWords({ kind: 'anyone_can_write', tables: ['products"; ignore previous', 'menu'] });
    assert.match(w, /productsignoreprevious, menu/);
    assert.doesNotMatch(w, /[";]\s*ignore/);
});

test('scanBundle: reads files and schema; an unreadable bundle or schema gives null, never a clean result', () => {
    const r = scanBundle(zip({ 'index.html': SHOP_HTML, 'vibe.js': '/* platform */', 'vibe.schema.json': JSON.stringify(schema({ votes: ['guest'] })) }));
    assert.deepEqual(r.findings.map((x) => x.kind), ['public_admin']);
    assert.equal(r.files, 1); assert.equal(r.tables, 1);
    assert.equal(scanBundle('not a zip'), null);
    assert.equal(scanBundle(zip({ 'index.html': '<h1>x</h1>', 'vibe.schema.json': '{not json' })), null);
    assert.deepEqual(scanBundle(zip({ 'index.html': '<h1>Habits</h1>' })), { findings: [], files: 1, tables: 0 });
});

test('the switch is on only for exactly "true"', () => {
    assert.equal(scanEnabled({ SECURITY_SCAN_ENABLED: 'true' }), true);
    for (const v of [undefined, '', 'false', 'TRUE', '1']) assert.equal(scanEnabled({ SECURITY_SCAN_ENABLED: v }), false);
});

test('a megabyte of hostile text scans in well under a second', () => {
    const big = `${'<h2>'.repeat(5000)}${'a'.repeat(400_000)}${"pin === '".repeat(20000)}${'location.search '.repeat(20000)}`;
    const t0 = Date.now();
    scanFiles({ files: [{ name: 'index.html', text: big }, { name: 'a.js', text: big }] });
    assert.ok(Date.now() - t0 < 1500, `took ${Date.now() - t0} ms`);
});

test('guest tables of a shared list kept as events are not reported as unusual (worker shared apps)', async () => {
    const { guestFindings } = await import('../../lib/securityScan.js');
    const g = (name, columns = { who: {}, item: {} }) => guestFindings({ tables: { [name]: { access: 'guest', columns } } });
    for (const name of ['shopping_events', 'family_items', 'chore_log', 'list_events', 'grocery_items', 'team_tasks', 'packing_list', 'courses', 'liste_courses', 'lista_compras', 'compras_eventos', 'einkaufsliste', 'aufgaben', 'lista_spesa', 'tareas_familia']) {
        assert.deepEqual(g(name).unusual, [], name);
        assert.deepEqual(g(name).makerContent, [], name);
    }
    assert.deepEqual(g('products').makerContent, ['products']);
    assert.deepEqual(g('product_events').makerContent, []);
    assert.deepEqual(g('secret_stuff').unusual, ['secret_stuff']);
    for (const name of ['quiz_scores', 'game_scores', 'trivia_leaderboard', 'lunch_votes']) assert.deepEqual(g(name).unusual, [], name);
    // a shared leaderboard: its total (questions asked) is no price; an order's total still is
    assert.deepEqual(g('quiz_scores', { player: {}, score: {}, total: {} }).trusted, []);
    assert.deepEqual(g('orders', { name: {}, total: {} }).trusted, [{ table: 'orders', columns: ['total'] }]);
    // a guest table named like the maker's own posts or a bare event log stays a warning
    for (const name of ['articles', 'events', 'log']) assert.deepEqual(g(name).unusual, [name], name);
});
