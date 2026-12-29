// Changes asked for as edit blocks (EDIT_CHANGES_ENABLED): prompts with the switch off are what they were, edits apply, an edit that does
// not apply costs one retry for whole files, and a repair is laid over the first draft. No model is called.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EDIT_FORMAT } from '../lib/edits.js';
import { FORMAT, buildMessages, generateApp } from '../lib/generate.js';

const HTML = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>t</title><style>body{background:#fff}</style></head><body><button id="b">go</button><p id="o">${'x'.repeat(200)}</p><script>document.getElementById('b').onclick=function(){document.getElementById('o').textContent='ok'}</script></body></html>`;
const CSS = 'p { margin: 0 }\nh1 { color: red }\n';
const existing = { 'index.html': HTML, 'style.css': CSS };
const edit = (path, find, replace) => `<edit path="${path}">\n<find>\n${find}\n</find>\n<replace>\n${replace}\n</replace>\n</edit>`;
const run = (replies, extra = {}) => {
    const calls = [];
    const llm = { isOpen: () => false, chat: async ({ model, messages }) => { calls.push({ model, messages: messages.map((m) => ({ ...m })) }); return { text: replies[Math.min(calls.length - 1, replies.length - 1)], costUsd: 0.001 }; } };
    return generateApp({ kind: 'tweak', prompt: 'darker background', existing, rules: 'R', models: ['a', 'b'], llm, edits: true, ...extra }).then((r) => ({ r, calls }));
};

test('off: the prompts are exactly what they were', () => {
    const change = { rules: 'R', kind: 'tweak', prompt: 'x', existing };
    assert.deepEqual(buildMessages({ ...change, edits: false }), buildMessages(change));
    assert.ok(buildMessages(change)[0].content.endsWith(FORMAT));
    assert.ok(!JSON.stringify(buildMessages(change)).includes('<edit path'));
    // a new app never changes, whatever the switch says
    assert.deepEqual(buildMessages({ rules: 'R', prompt: 'x', edits: true }), buildMessages({ rules: 'R', prompt: 'x' }));
});

test('on: a change is asked for with edit blocks and the files are still shown', () => {
    const m = buildMessages({ rules: 'R', kind: 'tweak', prompt: 'x', existing, edits: true });
    assert.ok(m[0].content.endsWith(EDIT_FORMAT));
    assert.ok(!m[0].content.includes('Reply with ONLY the project files'));
    assert.match(m[1].content, /edit blocks/);
    assert.match(m[1].content, /<file path="style.css">/);
});

test('on: edits are applied, only changed files come back as changed, one call', async () => {
    const { r, calls } = await run([edit('index.html', 'background:#fff', 'background:#111')]);
    assert.equal(r.ok, true); assert.equal(calls.length, 1); assert.equal(r.fixes, 0); assert.equal(r.edits, 'applied');
    assert.ok(r.files['index.html'].includes('background:#111')); assert.equal(r.files['style.css'], CSS);
    assert.ok(!r.unchanged);
});

test('on: an edit block and a whole new file in the same reply', async () => {
    const { r } = await run([`${edit('index.html', 'background:#fff', 'background:#111')}\n<file path="extra.js">\nconsole.log(1)\n</file>`]);
    assert.equal(r.ok, true); assert.equal(r.files['extra.js'], 'console.log(1)'); assert.ok(r.files['index.html'].includes('#111'));
});

test('on: an edit that does not apply gets one retry for whole files, and it is delivered', async () => {
    const whole = `<file path="index.html">\n${HTML.replace('#fff', '#111')}\n</file>`;
    const { r, calls } = await run([edit('index.html', 'not in the file', 'x'), whole]);
    assert.equal(r.ok, true); assert.equal(calls.length, 2); assert.equal(r.fixes, 1); assert.equal(r.edits, 'fallback');
    assert.match(calls[1].messages.at(-1).content, /could not be applied \(quoted text is not in the file\)/);
    assert.ok(r.files['index.html'].includes('#111'));
});

test('on: a quote that occurs twice, a missing file and an unreadable block all fail the same way', async () => {
    for (const bad of [edit('index.html', 'o', 'x'), edit('nope.html', 'a', 'b'), '<edit path="index.html">\n<find>\nx\n</find>\n</edit>']) {
        const { r, calls } = await run([bad, bad]);
        assert.equal(r.ok, false, bad); assert.equal(r.cause, 'no_files'); assert.equal(calls.length, 2 * 2); // both models, one retry each
    }
});

test('on: a failed check is repaired over the first draft, so edits to other files are not lost', async () => {
    let n = 0;
    const check = async (files) => (n++ === 0 ? { ok: false, problems: ['css broken'] } : files['index.html'].includes('#111') && files['style.css'].includes('blue') ? { ok: true } : { ok: false, problems: ['lost an edit'] });
    const first = `${edit('index.html', 'background:#fff', 'background:#111')}`;
    const second = '<file path="style.css">\np { margin: 0 }\nh1 { color: blue }\n</file>';
    const { r, calls } = await run([first, second], { check });
    assert.equal(r.ok, true, JSON.stringify(r.attempts)); assert.equal(calls.length, 2); assert.equal(r.fixes, 1);
    assert.match(calls[1].messages.at(-1).content, /every file that still needs to change/);
    assert.ok(r.files['index.html'].includes('#111')); assert.ok(r.files['style.css'].includes('blue'));
});

test('on: whole-file replies still work (the model ignored the format)', async () => {
    const { r } = await run([`<file path="index.html">\n${HTML.replace('#fff', '#111')}\n</file>`]);
    assert.equal(r.ok, true); assert.equal(r.edits, 'whole'); assert.ok(r.files['index.html'].includes('#111'));
});

test('off: a reply of edit blocks is not read as edits', async () => {
    const { r } = await run([edit('index.html', 'background:#fff', 'background:#111')], { edits: false });
    assert.equal(r.ok, false); assert.equal(r.edits, undefined);
});

// ---- repairs by edit blocks (editRepairs): the repair reply is the fixing lines, laid over the first draft
test('editRepairs: a failed check is repaired with edit blocks over the first draft, other edits kept', async () => {
    let n = 0;
    const check = async (files) => (n++ === 0 ? { ok: false, problems: ['css broken'] } : files['index.html'].includes('#111') && files['style.css'].includes('blue') ? { ok: true } : { ok: false, problems: ['lost an edit'] });
    const first = edit('index.html', 'background:#fff', 'background:#111');
    const fix = edit('style.css', 'h1 { color: red }', 'h1 { color: blue }');
    const { r, calls } = await run([first, fix], { check, editRepairs: true });
    assert.equal(r.ok, true, JSON.stringify(r.attempts)); assert.equal(calls.length, 2); assert.equal(r.fixes, 1);
    assert.match(calls[1].messages.at(-1).content, /Fix them with edit blocks against the files as they stand now/);
    assert.ok(r.files['index.html'].includes('#111')); assert.ok(r.files['style.css'].includes('blue'));
});

test('editRepairs: a repair may quote text the first draft wrote', async () => {
    let n = 0;
    const check = async (files) => (n++ === 0 ? { ok: false, problems: ['too dark'] } : files['index.html'].includes('background:#222') ? { ok: true } : { ok: false, problems: ['x'] });
    const { r } = await run([edit('index.html', 'background:#fff', 'background:#111'), edit('index.html', 'background:#111', 'background:#222')], { check, editRepairs: true });
    assert.equal(r.ok, true, JSON.stringify(r.attempts));
});

test('editRepairs: repair edit blocks that do not apply are asked again once, then one whole-file repair, then it is delivered', async () => {
    let n = 0;
    const check = async (files) => (n++ === 0 ? { ok: false, problems: ['css broken'] } : files['style.css'].includes('blue') && files['index.html'].includes('#111') ? { ok: true } : { ok: false, problems: ['still broken'] });
    const whole = '<file path="style.css">\np { margin: 0 }\nh1 { color: blue }\n</file>';
    const { r, calls } = await run([edit('index.html', 'background:#fff', 'background:#111'), edit('style.css', 'h1 { color: rd }', 'x'), edit('style.css', 'still not there', 'x'), whole], { check, editRepairs: true });
    assert.equal(r.ok, true, JSON.stringify(r.attempts)); assert.equal(calls.length, 4); assert.equal(r.fixes, 3);
    assert.match(calls[2].messages.at(-1).content, /None of your edit blocks could be applied/);
    assert.match(calls[2].messages.at(-1).content, /The file has these lines near there now:\n[^]*h1 \{ color: red \}/, 'the real lines are shown');
    assert.match(calls[3].messages.at(-1).content, /could not be applied/);
    assert.equal(r.attempts[0].wholeAfterEdits, true);
    assert.ok(r.files['index.html'].includes('#111'), 'the first draft is kept under the whole-file repair');
});

test('editRepairs off: the repair prompt is what it was', async () => {
    let n = 0;
    const check = async () => (n++ === 0 ? { ok: false, problems: ['css broken'] } : { ok: true });
    const { calls } = await run([edit('index.html', 'background:#fff', 'background:#111'), '<file path="style.css">\nh1{}\n</file>'], { check });
    assert.match(calls[1].messages.at(-1).content, /every file that still needs to change/);
});

// ---- editRepairs: only the edit blocks that missed are asked for again
test('editRepairs: blocks that apply are kept, only the missed one is asked again, and it is delivered as patched', async () => {
    const first = `${edit('index.html', 'background:#fff', 'background:#111')}\n${edit('style.css', 'h1 { color: green }', 'h1 { color: blue }')}`;
    const fix = edit('style.css', 'h1 { color: red }', 'h1 { color: blue }');
    const { r, calls } = await run([first, fix], { editRepairs: true });
    assert.equal(r.ok, true, JSON.stringify(r.attempts)); assert.equal(calls.length, 2); assert.equal(r.edits, 'patched');
    const asked = calls[1].messages.at(-1).content;
    assert.match(asked, /Some of your edit blocks could not be applied\. The others were applied/);
    assert.match(asked, /In style\.css, the quoted text is not in the file/); assert.ok(!asked.includes('background:#fff'), 'the applied block is not sent back');
    assert.ok(r.files['index.html'].includes('#111')); assert.ok(r.files['style.css'].includes('blue'));
    assert.equal(r.attempts[0].missedEdits, 1);
});

test('editRepairs: when the second try at the missed blocks also misses, one whole-file repair over the applied draft', async () => {
    const first = `${edit('index.html', 'background:#fff', 'background:#111')}\n${edit('style.css', 'nope', 'x')}`;
    const whole = '<file path="style.css">\np { margin: 0 }\nh1 { color: blue }\n</file>';
    const { r, calls } = await run([first, edit('style.css', 'still nope', 'x'), whole], { editRepairs: true });
    assert.equal(r.ok, true, JSON.stringify(r.attempts)); assert.equal(calls.length, 3);
    assert.match(calls[2].messages.at(-1).content, /Return every file you change in full/);
    assert.ok(r.files['index.html'].includes('#111'), 'the block that applied is kept');
    assert.ok(r.files['style.css'].includes('blue'));
});

test('editRepairs: when no block applies, the blocks are asked again first (a short reply), and a good answer is delivered as patched', async () => {
    const { r, calls } = await run([edit('index.html', 'background: #fff', 'background:#111').replace('background: #fff', 'backgrnd:#fff'), edit('index.html', 'background:#fff', 'background:#111')], { editRepairs: true });
    assert.equal(r.ok, true, JSON.stringify(r.attempts)); assert.equal(calls.length, 2); assert.equal(r.edits, 'patched');
    assert.match(calls[1].messages.at(-1).content, /None of your edit blocks could be applied/);
});

test('without editRepairs, a first draft whose blocks miss still gets the whole-file retry', async () => {
    const whole = `<file path="index.html">\n${HTML.replace('#fff', '#111')}\n</file>`;
    const { calls } = await run([edit('index.html', 'not in the file', 'x'), whole]);
    assert.match(calls[1].messages.at(-1).content, /could not be applied \(quoted text is not in the file\)/);
});

test('an unreadable edit reply records the order of its tags only (no paths, no text)', async () => {
    const whole = `<file path="index.html">\n${HTML.replace('#fff', '#111')}\n</file>`;
    const { r } = await run(['<edit path="secret/name.html">\n<find>\nprivate words\n</find>\n<edit path="x">', whole]);
    assert.equal(r.attempts[0].editWhy, 'unreadable');
    assert.equal(r.attempts[0].editShape, '<edit path><find></find><edit path>');
});
