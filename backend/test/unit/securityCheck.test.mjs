import test from 'node:test';
import assert from 'node:assert/strict';
import { writeZip } from '../../lib/zipKit.js';
import { findingsFor, checkBundle, adminViewIn, hasMakerGate, secretIn, isOwnFile, tablesAnyoneCanDelete } from '../../lib/securityCheck.js';

const zip = (files) => writeZip(Object.entries(files).map(([path, data]) => ({ path, data: Buffer.from(data) }))).toString('base64');
const kinds = (f) => f.map((x) => x.kind);
// Key-shaped test values are put together at run time so no literal in the repo looks like a real key (pre-push secrets scan).
const P = { ant: ['sk', 'ant', 'api03', ''].join('-'), google: ['AI', 'za'].join(''), gh: ['gh', 'p_'].join(''), live: ['sk', 'live', ''].join('_') };

// The WhatsApp shop from the 16 Dec report: a customer page plus a "Shop manager" section (edit products, list orders), no maker gate.
const SHOP_HTML = `<!doctype html><html><head><title>A Small Shop Page</title><script src="vibe.js"></script></head><body>
<header><h1>A Small Shop Page</h1></header>
<section id="shop"><h2>Our products</h2><div id="products"></div><button id="order">Order on WhatsApp</button></section>
<section id="manager" hidden>
  <h2>🛠️ Shop manager</h2>
  <h3>Edit products</h3>
  <form id="productForm"><input name="name"><input name="price"><button>Save product</button></form>
  <h3>Orders</h3><ul id="orderList"></ul>
</section>
<nav><a href="#manager">Manage</a></nav>
<script src="app.js"></script></body></html>`;
const SHOP_JS = `const products = await vibe.db.list('products');
document.querySelector('#order').onclick = () => location.href = 'https://wa.me/' + settings.phone;
async function showManager() { document.querySelector('#manager').hidden = false; renderOrders(await vibe.db.list('orders')); }
if (location.hash === '#manager') showManager();`;
const GATED_JS = `const products = await vibe.db.list('products');
async function showManager() {
  if (!(await vibe.auth.isMaker())) return;
  document.querySelector('#manager').hidden = false;
}
if (location.hash === '#manager') showManager();`;

test('the WhatsApp shop draft with an open "Shop manager" is public_admin', () => {
    const f = checkBundle(zip({ 'index.html': SHOP_HTML, 'app.js': SHOP_JS, 'vibe.js': '/* platform */' }));
    assert.deepEqual(f, [{ kind: 'public_admin', file: 'index.html' }]);
});

test('the same draft gated with vibe.auth.isMaker() has no findings', () => {
    assert.deepEqual(checkBundle(zip({ 'index.html': SHOP_HTML, 'app.js': GATED_JS, 'vibe.js': '/* platform */' })), []);
});

test('a .maker read on the user from vibe.auth.user() is also a maker gate; .maker without user() is not', () => {
    assert.equal(hasMakerGate(`const u = await vibe.auth.user(); if (u && u.maker) show();`), true);
    assert.equal(hasMakerGate(`const { maker } = await vibe.auth.user();`), true);
    assert.equal(hasMakerGate(`if (state.maker) show();`), false);
    assert.equal(hasMakerGate(`vibe.auth.user(); obj.maker = true;`), false);
});

test('admin views are found in headings, labels, ids and routes; ordinary shop and tracker pages are not', () => {
    for (const s of ['<h2>Admin</h2>', '<h3>Manage products</h3>', '<h2>Orders</h2>', '<button>Admin panel</button>', '<div id="adminPanel">',
        '<section data-view="manage-orders">', `location.hash = '#admin'`, `fetch("/admin")`, '<h2>Settings for the owner</h2>', '<h2>Shop setup</h2>',
        '<h2><span>📦</span> All orders</h2>', '<a href="#x">Owner settings</a>']) assert.equal(adminViewIn(s), true, s);
    for (const s of ['<h2>Order now</h2>', '<h2>Your orders</h2>', '<h1>My Dashboard</h1>', '<h2>Our products</h2>', '<button>Order on WhatsApp</button>',
        '<h2>Settings</h2>', '<p>Manage your habits every day</p>', '<title>Inventory Manager</title>']) assert.equal(adminViewIn(s), false, s);
});

test('platform files, vendor folders and minified libraries are not scanned', () => {
    assert.equal(isOwnFile('index.html'), true); assert.equal(isOwnFile('js/app.js'), true);
    for (const n of ['vibe.js', 'vibedata.js', 'vendor/lib.js', 'js/vendor/x.js', 'chart.min.js', 'vibe.schema.json', '.env', 'style.css', 'logo.png']) assert.equal(isOwnFile(n), false, n);
    assert.deepEqual(findingsFor({ files: [{ name: 'vendor/admin.js', text: '<h2>Admin</h2>' }, { name: 'vibe.js', text: `${P.ant}abcdefghijklmnopqrstuvwxyz` }] }), []);
});

test('secret_in_code: provider key shapes and quoted key assignments, not placeholders or plain code', () => {
    assert.equal(secretIn(`const key = "${P.ant}${'a'.repeat(30)}";`), true);
    assert.equal(secretIn(`fetch(url + '?key=${P.google}${'B'.repeat(35)}')`), true);
    const fake = ['q8Zr1', 'fP0x9', 'LmK2v', 'T7hY3', 'wN6c'].join(''); // built at run time so no key-shaped literal sits in the repo
    assert.equal(secretIn(`const config = { apiKey: "${fake}" };`), true);
    assert.equal(secretIn(`const config = { apiKey: "YOUR_API_KEY_GOES_HERE_1234" };`), false);
    assert.equal(secretIn(`const token = localStorage.getItem('token'); const password = document.getElementById('pw1').value;`), false);
    assert.equal(secretIn(`vibe.api('youtube', '/search', { q })`), false);
    const f = findingsFor({ files: [{ name: 'index.html', text: '<h1>Weather</h1>' }, { name: 'app.js', text: `const k = "${P.gh}${'x1'.repeat(20)}";` }] });
    assert.deepEqual(f, [{ kind: 'secret_in_code', file: 'app.js' }]);
});

test('anyone_can_delete: none of today\'s access levels, a future anyone-delete level, and DELETE through vibe.api without vibe.db', () => {
    const today = { version: 1, tables: Object.fromEntries(['owner', 'public_read', 'authenticated', 'private', 'inbox', 'guest', 'maker_write'].map((a) => [`t_${a}`, { access: a, columns: { x: { type: 'text' } } }])) };
    assert.deepEqual(tablesAnyoneCanDelete(today), []);
    assert.deepEqual(findingsFor({ files: [{ name: 'index.html', text: '<h1>x</h1><script>vibe.db.list("t_owner")</script>' }], schema: today }), []);
    const future = { version: 1, tables: { notes: { access: 'public_write', columns: { x: { type: 'text' } } } } };
    assert.deepEqual(findingsFor({ files: [{ name: 'index.html', text: '<h1>x</h1>' }], schema: future }), [{ kind: 'anyone_can_delete', file: 'vibe.schema.json' }]);
    const api = `await vibe.api('airtable', '/v0/base/rows/' + id, { method: 'DELETE' });`;
    assert.deepEqual(kinds(findingsFor({ files: [{ name: 'index.html', text: '<h1>x</h1>' }, { name: 'app.js', text: api }] })), ['anyone_can_delete']);
    assert.deepEqual(findingsFor({ files: [{ name: 'app.js', text: `${api}\nvibe.db.list('x')` }] }), []);
});

test('several findings come together, in a fixed order', () => {
    const f = checkBundle(zip({ 'index.html': SHOP_HTML, 'app.js': `${SHOP_JS}\nconst s = "${P.live}${'a1'.repeat(12)}";`,
        'vibe.schema.json': JSON.stringify({ version: 1, tables: { products: { access: 'open', columns: { name: { type: 'text' } } } } }) }));
    assert.deepEqual(f, [{ kind: 'public_admin', file: 'index.html' }, { kind: 'secret_in_code', file: 'app.js' }, { kind: 'anyone_can_delete', file: 'vibe.schema.json' }]);
});

test('an unreadable bundle gives null (the route answers 503)', () => {
    assert.equal(checkBundle('not a zip'), null);
    assert.equal(checkBundle(''), null);
    assert.equal(checkBundle(null), null);
});
