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
