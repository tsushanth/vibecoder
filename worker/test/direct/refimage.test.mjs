import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareImage, visionModelSet, DEFAULT_VISION_MODELS } from '../../lib/refimage.js';
import { generateApp, buildMessages } from '../../lib/generate.js';

const APP = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>t</title></head><body><button id="b">go</button><div id="out">${'x'.repeat(120)}</div><script>document.getElementById('b').onclick=()=>{document.getElementById('out').textContent='ok'}</script></body></html>`;
const reply = { text: `<file path="index.html">\n${APP}\n</file>`, costUsd: 0 };
const IMAGE = { dataUrl: 'data:image/png;base64,AAAA' };
const parts = (messages) => (Array.isArray(messages[1].content) ? messages[1].content.map((p) => p.type) : 'text');
const fakeLlm = (answer = () => reply) => { const calls = []; return { calls, chat: async ({ model, messages }) => { calls.push({ model, parts: parts(messages) }); return answer(calls.length, model); } }; };
const refuse = (status) => { const e = new Error(`HTTP ${status}`); e.status = status; throw e; };
const run = (llm, o = {}) => generateApp({ prompt: 'a notes app', llm, rules: 'r', models: ['sees', 'blind'], image: IMAGE, visionModels: new Set(['sees']), ...o });

// ---------- pictures
const seg = (marker, body) => { const h = Buffer.from([0xff, marker, 0, 0]); h.writeUInt16BE(body.length + 2, 2); return Buffer.concat([h, body]); };
// little-endian Exif with orientation 6 and a text that stands for a location
const EXIF = Buffer.concat([Buffer.from('Exif\0\0II'), Buffer.from([0x2a, 0, 8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0]), Buffer.from('GPS-SECRET-PLACE')]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xe0, Buffer.from('JFIF\0xxxxxxx')), seg(0xe1, EXIF), seg(0xfe, Buffer.from('COMMENT-SECRET')), seg(0xe2, Buffer.from('MPF\0SECOND-IMAGE')), seg(0xdb, Buffer.alloc(65, 1)),
    seg(0xda, Buffer.from([1, 1, 0, 0, 63, 0])), Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56]), Buffer.from([0xff, 0xd9]), Buffer.from('MOTION-VIDEO-SECRET')]);
const decode = (r) => Buffer.from(r.image.dataUrl.split(',')[1], 'base64');

test('a camera JPEG loses its location, comments and appended video but keeps its picture data and which way up it goes', () => {
    const r = prepareImage(JPEG.toString('base64'));
    assert.equal(r.ok, true);
    assert.equal(r.image.mime, 'image/jpeg');
    const out = decode(r);
    assert.doesNotMatch(out.toString('latin1'), /SECRET|SECOND-IMAGE/);
    assert.ok(out.includes(Buffer.from('JFIF')));
    assert.ok(out.includes(Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56, 0xff, 0xd9])));
    assert.ok(out.includes(Buffer.from([0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06]))); // orientation 6
    assert.deepEqual(out.subarray(-2), Buffer.from([0xff, 0xd9]));
});

const chunk = (type, body) => { const h = Buffer.alloc(8); h.writeUInt32BE(body.length, 0); h.write(type, 4); return Buffer.concat([h, body, Buffer.alloc(4)]); };
test('PNG text and Exif chunks and anything after the end are dropped', () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', Buffer.alloc(13)), chunk('tEXt', Buffer.from('SECRET-1')), chunk('eXIf', Buffer.from('SECRET-2')), chunk('IDAT', Buffer.from('pixels')), chunk('IEND', Buffer.alloc(0)), Buffer.from('SECRET-3')]);
    const out = decode(prepareImage(png.toString('base64'))).toString('latin1');
    assert.doesNotMatch(out, /SECRET/);
    assert.match(out, /IHDR[\s\S]*IDAT[\s\S]*pixels[\s\S]*IEND/);
});

const riff = (type, body) => { const h = Buffer.alloc(8); h.write(type, 0); h.writeUInt32LE(body.length, 4); return Buffer.concat([h, body, Buffer.alloc(body.length & 1)]); };
test('WebP Exif and XMP chunks are dropped and the header is put right', () => {
    const body = Buffer.concat([Buffer.from('WEBP'), riff('VP8X', Buffer.from([0x0c, 0, 0, 0, 0, 0, 0, 0, 0, 0])), riff('VP8 ', Buffer.from('pixels!')), riff('EXIF', Buffer.from('SECRET-1')), riff('XMP ', Buffer.from('SECRET-2'))]);
    const out = decode(prepareImage(riff('RIFF', body).toString('base64')));
    assert.doesNotMatch(out.toString('latin1'), /SECRET/);
    assert.equal(out.readUInt32LE(4), out.length - 8);
    assert.equal(out[20] & 0x0c, 0);
});

test('unreadable, unsupported and oversized pictures are refused with a reason', () => {
    const heic = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic'), Buffer.alloc(40)]);
    for (const bad of [undefined, '', 'not a picture', heic.toString('base64'), JPEG.subarray(0, 30).toString('base64')]) assert.deepEqual(prepareImage(bad), { ok: false, reason: 'image_unreadable' });
    assert.deepEqual(prepareImage(JPEG.toString('base64'), { maxBytes: 50 }), { ok: false, reason: 'image_too_large' });
    assert.equal(prepareImage(`data:image/jpeg;base64,${JPEG.toString('base64')}`).ok, true);
});

test('which models get pictures: the two that accept them by default, replaceable, and none when set empty', () => {
    assert.deepEqual([...visionModelSet({})], DEFAULT_VISION_MODELS);
    assert.ok(!visionModelSet({}).has('deepseek/deepseek-v4-pro'));
    assert.deepEqual([...visionModelSet({ DIRECT_VISION_MODELS: ' a , b ' })], ['a', 'b']);
    assert.equal(visionModelSet({ DIRECT_VISION_MODELS: '' }).size, 0);
});

// ---------- the builder
test('generate: a model that accepts pictures gets it, with the request', async () => {
    const llm = fakeLlm();
    const r = await run(llm);
    assert.deepEqual(llm.calls, [{ model: 'sees', parts: ['text', 'image_url'] }]);
    assert.equal(r.imageUsed, true);
});
test('generate: a text-only model further down the chain gets plain text', async () => {
    const llm = fakeLlm((n) => { if (n === 1) refuse(500); return reply; });
    const r = await run(llm);
    assert.deepEqual(llm.calls.map((c) => [c.model, c.parts]), [['sees', ['text', 'image_url']], ['blind', 'text']]);
    assert.equal(r.imageUsed, false);
});
test('generate: a refused picture is retried on the same model without it, even at the call limit', async () => {
    const llm = fakeLlm((n) => { if (n === 1) refuse(400); return reply; });
    const r = await run(llm, { maxCalls: 1 });
    assert.deepEqual(llm.calls.map((c) => [c.model, c.parts]), [['sees', ['text', 'image_url']], ['sees', 'text']]);
    assert.equal(r.ok, true);
    assert.equal(r.imageUsed, false);
});
test('generate: other errors are not retried as a picture problem', async () => {
    const llm = fakeLlm((n) => { if (n === 1) refuse(401); return reply; });
    await run(llm);
    assert.deepEqual(llm.calls.map((c) => c.model), ['sees', 'blind']);
});
test('generate: the repair pass still has the picture', async () => {
    const llm = fakeLlm((n) => (n === 1 ? { text: '<file path="index.html">\n<p></p>\n</file>', costUsd: 0 } : reply));
    const r = await run(llm);
    assert.deepEqual(llm.calls.map((c) => c.parts), [['text', 'image_url'], ['text', 'image_url']]);
    assert.equal(r.fixes, 1);
});
test('generate: a change sends its picture too (2026-12-22); picture-less builds and changes send plain text as before', async () => {
    const llm = fakeLlm();
    await run(llm, { kind: 'tweak', existing: { 'index.html': APP } });
    const r = await run(llm, { image: null });
    await run(llm, { kind: 'tweak', existing: { 'index.html': APP }, image: null });
    assert.deepEqual(llm.calls.map((c) => c.parts), [['text', 'image_url'], 'text', 'text']);
    assert.equal('imageUsed' in r, false);
    assert.deepEqual(buildMessages({ rules: 'r', prompt: 'p' }), buildMessages({ rules: 'r', prompt: 'p', image: null }));
});
