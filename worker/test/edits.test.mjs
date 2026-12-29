// Search-and-replace edits (lib/edits.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyEdits, parseEdits } from '../lib/edits.js';

const block = (find, replace, path = 'index.html') => `<edit path="${path}">\n<find>\n${find}\n</find>\n<replace>\n${replace}\n</replace>\n</edit>`;
const FILES = { 'index.html': `<h1>Title</h1>\n  <p>one</p>\n  <p>two</p>\n${'x'.repeat(4000)}\n` };

test('blocks are read as written; no block is an empty list; a broken block refuses the reply', () => {
    assert.deepEqual(parseEdits(`${block('  <p>one</p>', '  <p>1</p>')}\n${block('<h1>Title</h1>', '<h1>T</h1>\n<h2>s</h2>', './index.html')}`), [{ path: 'index.html', find: '  <p>one</p>', replace: '  <p>1</p>' }, { path: 'index.html', find: '<h1>Title</h1>', replace: '<h1>T</h1>\n<h2>s</h2>' }]);
    assert.deepEqual(parseEdits('NO_CHANGE'), []);
    assert.equal(parseEdits('<edit path="a"><find>x</find></edit>'), null);
    assert.equal(parseEdits(`${block('a', 'b')}<edit path="index.html"><find>c`), null);
});

test('edits apply in order and leave everything else exactly as it was', () => {
    const r = applyEdits(FILES, parseEdits(`${block('  <p>one</p>', '  <p>1</p>')}${block('<p>1</p>\n  <p>two</p>', '<p>1</p>')}`));
    assert.equal(r.ok, true);
    assert.equal(r.files['index.html'], FILES['index.html'].replace('  <p>one</p>\n  <p>two</p>', '  <p>1</p>'));
    assert.equal(FILES['index.html'].includes('<p>two</p>'), true); // the input is not changed
});

test('a dollar sign in the replacement is just a dollar sign, and Windows line ends are kept', () => {
    assert.match(applyEdits({ a: 'x = 1;\r\ny = 2;\r\n' }, [{ path: 'a', find: 'x = 1;\ny', replace: "x = '$&';\ny" }]).files.a, /^x = '\$&';\r\ny = 2;\r\n$/);
});

test('refused whole: text that is missing or repeated, another file, nothing quoted, or too much taken away', () => {
    for (const edits of [[{ path: 'index.html', find: '<p>three</p>', replace: '' }], [{ path: 'index.html', find: '<p>', replace: '' }], [{ path: 'other.js', find: 'a', replace: 'b' }], [{ path: '__proto__', find: 'a', replace: 'b' }], [{ path: 'index.html', find: '  ', replace: 'b' }], [{ path: 'index.html', find: 'x'.repeat(4000), replace: 'y' }], [], null]) {
        assert.equal(applyEdits(FILES, edits).ok, false, JSON.stringify(edits)?.slice(0, 60));
    }
    const good = { path: 'index.html', find: '<h1>Title</h1>', replace: '<h1>T</h1>' };
    assert.equal(applyEdits(FILES, [good, { path: 'index.html', find: 'nowhere', replace: '' }]).ok, false);
});

test('applySomeEdits: applies what it can, lists quotes that missed, refuses other problems', async () => {
    const { applySomeEdits } = await import('../lib/edits.js');
    const files = { 'a.html': 'one\ntwo\nthree\ntwo\n' };
    const r = applySomeEdits(files, [{ path: 'a.html', find: 'one', replace: 'ONE' }, { path: 'a.html', find: 'zzz', replace: 'x' }, { path: 'a.html', find: 'two', replace: 'TWO' }]);
    assert.equal(r.applied, 1); assert.equal(r.files['a.html'], 'ONE\ntwo\nthree\ntwo\n');
    assert.deepEqual(r.failed.map((f) => f.problem), ['quoted text is not in the file', 'quoted text occurs more than once']);
    assert.equal(applySomeEdits(files, [{ path: 'b.html', find: 'one', replace: 'x' }]), null, 'no such file: the whole set again');
    assert.equal(applySomeEdits(files, [{ path: 'a.html', find: 'zzz', replace: 'x' }]).applied, 0);
});

test('parseEdits reads the forms models write besides the exact one, and still refuses a half block', () => {
    // several find/replace pairs inside one edit block
    assert.deepEqual(parseEdits('<edit path="index.html">\n<find>\na\n</find>\n<replace>\nA\n</replace>\n<find>\nb\n</find>\n<replace>\nB\n</replace>\n</edit>'),
        [{ path: 'index.html', find: 'a', replace: 'A' }, { path: 'index.html', find: 'b', replace: 'B' }]);
    // no closing </replace>: ends at </edit>, at the next block or at the end
    assert.deepEqual(parseEdits('<edit path="a.html">\n<find>\nx\n</find>\n<replace>\ny\n</edit>\n<edit path="b.css">\n<find>\np\n</find>\n<replace>\nq\n'),
        [{ path: 'a.html', find: 'x', replace: 'y' }, { path: 'b.css', find: 'p', replace: 'q' }]);
    // an empty replacement written short; a whole file after an edit block
    assert.deepEqual(parseEdits('<edit path="a.html">\n<find>\nx\n</find>\n<replace/>\n</edit>'), [{ path: 'a.html', find: 'x', replace: '' }]);
    assert.deepEqual(parseEdits('<edit path="a.html">\n<find>\nx\n</find>\n<replace>\ny\n</replace>\n<file path="n.js">\n1\n</file>'), [{ path: 'a.html', find: 'x', replace: 'y' }]);
    // still refused: a find with no replace, a pair cut off, an opening tag that cannot be read
    assert.equal(parseEdits('<edit path="a.html">\n<find>\nx\n</find>\n<replace>\ny\n</replace>\n<find>\nz\n</find>\n</edit>'), null);
    assert.equal(parseEdits('<edit path="a.html">\n<find>\nx\n'), null);
    assert.equal(parseEdits('<edit file="a.html">\n<find>\nx\n</find>\n<replace>\ny\n</replace>'), null, 'no path');
    // other attributes and spacing, an unquoted path, and a <find> closed by mistake with </replace>
    assert.deepEqual(parseEdits('<edit path="a.html" mode="replace" >\n<find >\nx\n</find>\n<replace >\ny\n</replace>\n</edit>'), [{ path: 'a.html', find: 'x', replace: 'y' }]);
    assert.deepEqual(parseEdits('<edit path=a.html>\n<find>\nx\n</find>\n<replace>\ny\n</replace>'), [{ path: 'a.html', find: 'x', replace: 'y' }]);
    assert.deepEqual(parseEdits('<edit path="a.html">\n<find>\nx\n</replace>\n<replace>\ny\n</replace>\n</edit>'), [{ path: 'a.html', find: 'x', replace: 'y' }]);
});
