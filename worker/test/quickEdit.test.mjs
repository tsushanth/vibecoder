import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyQuickEdit, decodeEntities, readSet, withStyle } from '../lib/quickEdit.js';

const PAGE = `<!doctype html><html><head><title>Shop</title><style>h1{color:red}</style></head><body>
<h1 class="hero">Fresh   bread daily</h1>
<p>Open 7&nbsp;days &amp; nights</p>
<button id="go" style="padding: 4px; color: #000">Sign up</button>
<div><span>Hi</span> there</div>
<p>Twice</p><p>Twice</p>
<a href="/x">
  Menu
</a>
<script>document.body.insertAdjacentHTML('beforeend', '<p>From script</p>')</script>
</body></html>`;
const files = { 'index.html': PAGE };

test('text change: only the element text changes, escaped, whitespace kept', () => {
    const r = applyQuickEdit(files, { tag: 'h1', text: 'Fresh bread daily' }, { text: 'Bread & <cakes>' });
    assert.equal(r.ok, true);
    assert.equal(r.file, 'index.html');
    assert.ok(r.html.includes('<h1 class="hero">Bread &amp; &lt;cakes&gt;</h1>'));
    assert.equal(r.html.replace('<h1 class="hero">Bread &amp; &lt;cakes&gt;</h1>', ''), PAGE.replace('<h1 class="hero">Fresh   bread daily</h1>', ''));
    const a = applyQuickEdit(files, { tag: 'a', text: 'Menu' }, { text: 'Our menu' });
    assert.ok(a.html.includes('<a href="/x">\n  Our menu\n</a>'));
});

test('entities in the file match the text on screen', () => {
    const r = applyQuickEdit(files, { tag: 'p', text: 'Open 7 days & nights' }, { color: '#112233' });
    assert.equal(r.ok, true);
    assert.ok(r.html.includes('<p style="color: #112233">Open 7&nbsp;days &amp; nights</p>'));
});

test('styles merge into an existing style attribute, replacing the same property', () => {
    const r = applyQuickEdit(files, { tag: 'button', text: 'Sign up' }, { color: '#FFFFFF', background: '#7c3aed', fontSize: 20 });
    assert.ok(r.html.includes('<button id="go" style="padding: 4px; color: #ffffff; background-color: #7c3aed; font-size: 20px">Sign up</button>'), r.html);
    assert.equal(r.summary, '<button> "Sign up": colour, background, size');
});

test('CSS text-transform: upper-case text on screen still finds the element', () => {
    assert.equal(applyQuickEdit(files, { tag: 'button', text: 'SIGN UP' }, { fontSize: 18 }).ok, true);
});

test('not editable: nested markup, repeated text, script-drawn text, skipped tags, unknown text', () => {
    for (const el of [{ tag: 'div', text: 'Hi there' }, { tag: 'p', text: 'Twice' }, { tag: 'p', text: 'From script' }, { tag: 'title', text: 'Shop' }, { tag: 'h1', text: 'Nope' }, { tag: 'img', text: '' }]) {
        assert.deepEqual(applyQuickEdit(files, el, { text: 'x' }), { ok: false, code: 'not_editable' }, JSON.stringify(el));
    }
    // a picked text cut at 200 characters cannot be matched safely
    assert.equal(applyQuickEdit({ 'a.html': `<p>${'a'.repeat(250)}</p>` }, { tag: 'p', text: 'a'.repeat(200) }, { text: 'b' }).code, 'not_editable');
});

test('the same text in two files is ambiguous; in one of several files it is found', () => {
    assert.equal(applyQuickEdit({ 'a.html': '<h2>Hello</h2>', 'b.html': '<h2>Hello</h2>' }, { tag: 'h2', text: 'Hello' }, { text: 'Hey' }).code, 'not_editable');
    const r = applyQuickEdit({ 'a.html': '<h2>Hello</h2>', 'b.html': '<h2>Bye</h2>' }, { tag: 'h2', text: 'Bye' }, { text: 'Later' });
    assert.equal(r.file, 'b.html');
    assert.equal(r.html, '<h2>Later</h2>');
});

test('bad requests are refused', () => {
    for (const set of [null, {}, { text: '' }, { text: 5 }, { color: 'red' }, { color: '#fff' }, { fontSize: 7 }, { fontSize: 97 }, { fontSize: 12.5 }, { background: 'url(x)' }]) {
        assert.equal(applyQuickEdit(files, { tag: 'h1', text: 'Fresh bread daily' }, set).code, 'bad_request', JSON.stringify(set));
    }
    assert.equal(applyQuickEdit(files, { tag: 'h1 onclick', text: 'Fresh bread daily' }, { text: 'x' }).code, 'bad_request');
});

test('helpers', () => {
    assert.equal(decodeEntities('a&amp;b&#39;c&#x41;&nbsp;&bogus;'), "a&b'cA &bogus;");
    assert.deepEqual(readSet({ text: '  a   b ', fontSize: '16' }), { text: 'a b', fontSize: 16 });
    assert.equal(withStyle(' class="x"', { color: '#000000' }), ' class="x" style="color: #000000"');
    assert.equal(withStyle(" style='font-size:10px;color:red'", { 'font-size': '12px' }), ' style="color:red; font-size: 12px"');
});
