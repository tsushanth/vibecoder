import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMessages } from '../lib/generate.js';
import { generateOrLoop } from '../lib/toolloop.js';

test('a change with a picture sends it with the change words; without one the message is plain text as before', () => {
    const image = { dataUrl: 'data:image/png;base64,iVBOR' };
    const withPic = buildMessages({ rules: 'R', kind: 'tweak', prompt: 'make it look like this', existing: { 'index.html': '<p>x</p>' }, image });
    const parts = withPic[1].content;
    assert.ok(Array.isArray(parts));
    assert.match(parts[0].text, /make it look like this/);
    assert.match(parts[0].text, /attached a picture with this change/);
    assert.match(parts[0].text, /CURRENT FILES/);
    assert.deepEqual(parts[1], { type: 'image_url', image_url: { url: image.dataUrl } });
    const plain = buildMessages({ rules: 'R', kind: 'tweak', prompt: 'bigger title', existing: { 'index.html': '<p>x</p>' } });
    assert.equal(typeof plain[1].content, 'string');
    assert.doesNotMatch(plain[1].content, /picture/);
});

test('a change with a picture skips the tool loop (it cannot send pictures) unless the project is too big for the generator', async () => {
    const seen = [];
    const generateApp = async (a) => { seen.push('gen'); return { ok: true, files: {} }; };
    const config = { enabled: true };
    await generateOrLoop({ kind: 'tweak', existing: { a: '1' }, image: { dataUrl: 'x' } }, { generateApp, config, ledger: null });
    assert.deepEqual(seen, ['gen']);
});
