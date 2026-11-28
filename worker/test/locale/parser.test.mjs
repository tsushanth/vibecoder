import test from 'node:test';
import assert from 'node:assert/strict';

// ---- a complete page in a markdown fence followed by a summary (3 of 16 replies of the multilingual replay, 2026-11-28)
import { parseFiles } from '../../lib/files.js';
test('a fenced, unclosed <file> that ends with </html> and a closing fence is accepted even when an explanation follows', () => {
    const page = '<!doctype html><html><body>hi</body></html>';
    const reply = `\`\`\`html\n<file path="index.html">\n${page}\n\`\`\`\n\n## Summary\n\nI built it.`;
    assert.equal(parseFiles(reply).files['index.html'], page);
    // the same without the opening fence
    assert.equal(parseFiles(`<file path="index.html">\n${page}\n\`\`\`\nDone.`).files['index.html'], page);
});

test('a reply that is cut off, or has more page after the closing tag, is still rejected', () => {
    assert.deepEqual(parseFiles('<file path="index.html">\n<!doctype html><html><body>hi').files, {});
    assert.deepEqual(parseFiles('<file path="index.html">\n<html><body>x</body></html>\nmore text after, no fence').files, {});
    assert.deepEqual(parseFiles('<file path="app.js">\nlet a = 1;\n```\nnot html').files, {});
});

// ---- review of PR 172, item 4: the page ends at the first </html> that closes it, not at the last one in the reply ----
test('an explanation with a second fenced html snippet does not end up inside index.html', () => {
    const page = '<!doctype html><html><body>hi</body></html>';
    const reply = `\`\`\`html\n<file path="index.html">\n${page}\n\`\`\`\n\n## Summary\n\nTo change the colour, edit this part:\n\n\`\`\`html\n<html><body style="color:red">x</body></html>\n\`\`\`\n\nDone.`;
    const out = parseFiles(reply).files['index.html'];
    assert.equal(out, page);
    assert.ok(!out.includes('Summary') && !out.includes('```'));
});

test('a page that holds the text </html> inside a script string is still taken whole', () => {
    const page = '<!doctype html><html><body><script>const t = "</html>"; document.title = t;</script><p>more page</p></body></html>';
    assert.equal(parseFiles(`<file path="index.html">\n${page}\n\`\`\`\nDone.`).files['index.html'], page);
    assert.equal(parseFiles(`<file path="index.html">\n${page}`).files['index.html'], page);
});

// ---- second review of PR 172: lower-casing the reply shifts indexes on Turkish İ ----
test('an unclosed fenced page that contains Turkish capital İ is accepted whole', () => {
    const page = '<!doctype html><html><body><h1>İstanbul İptal İçecek</h1><p>İŞ</p></body></html>';
    const reply = `\`\`\`html\n<file path="index.html">\n${page}\n\`\`\`\n\nÖzet: İstanbul için bir sayfa yaptım.`;
    assert.equal(parseFiles(reply).files['index.html'], page);
    assert.equal(parseFiles(`<file path="index.html">\n${page}`).files['index.html'], page);
});

test('upper-case closing tags and a Turkish page followed by a fenced snippet still end at the page', () => {
    const page = '<!DOCTYPE html><HTML><BODY>İİİ</BODY></HTML>';
    const reply = `<file path="index.html">\n${page}\n\`\`\`\nİşte bir parça:\n\`\`\`html\n<html></html>\n\`\`\``;
    assert.equal(parseFiles(reply).files['index.html'], page);
});
