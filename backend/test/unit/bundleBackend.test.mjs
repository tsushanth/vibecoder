import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { bundleUsesBackend } from '../../lib/bundleBackend.js';
import { createBuildEvents } from '../../lib/buildEvents.js';

// a minimal stored zip, enough for the capped reader
function zip(files) {
    const parts = []; const dir = []; let off = 0;
    for (const [name, text] of Object.entries(files)) {
        const n = Buffer.from(name); const d = zlib.deflateRawSync(Buffer.from(text)); const size = Buffer.byteLength(text);
        const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(8, 8); l.writeUInt32LE(d.length, 18); l.writeUInt32LE(size, 22); l.writeUInt16LE(n.length, 26);
        const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(size, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42);
        parts.push(l, n, d); dir.push(c, n); off += 30 + n.length + d.length;
    }
    const cd = Buffer.concat(dir); const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(Object.keys(files).length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
    return Buffer.concat([...parts, cd, e]).toString('base64');
}

test('a bundle that signs people in or declares tables counts; the platform SDK file alone does not', () => {
    assert.equal(bundleUsesBackend(zip({ 'index.html': '<script>vibe.auth.user()</script>' })), true);
    assert.equal(bundleUsesBackend(zip({ 'index.html': '<p>x</p>', 'vibe.schema.json': '{}' })), true);
    assert.equal(bundleUsesBackend(zip({ 'index.html': 'vibe.ai.ask("x")', 'vibe.js': 'window.vibe.auth = {}; vibe.db' })), false);
    assert.equal(bundleUsesBackend('not a zip'), undefined);
    assert.equal(bundleUsesBackend(undefined), undefined);
});

test('build_ready carries only the yes or no', async () => {
    const seen = [];
    const ev = createBuildEvents({ emit: (event, o) => seen.push([event, o.props]) });
    ev.buildStarted({ projectId: 'p', userId: null, source: 'web', prompt: 'x' });
    await ev.buildReady('p', { bundle: zip({ 'index.html': 'vibe.db.from("a")' }) });
    const ready = seen.find(([e]) => e === 'build_ready')[1];
    assert.equal(ready.uses_backend, true);
    seen.length = 0;
    await ev.buildFailed('q', { code: 'TIMEOUT' });
    assert.equal(seen.find(([e]) => e === 'build_failed')[1].uses_backend, undefined);
});
