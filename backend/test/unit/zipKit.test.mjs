import test from 'node:test';
import assert from 'node:assert/strict';
import { readZip, writeZip, cleanEntryPath, ZipError, IMPORT_LIMITS } from '../../lib/zipKit.js';
import { rawZip, SYMLINK, UNIX } from '../helpers/zipRaw.mjs';

const code = (fn) => { try { fn(); } catch (e) { assert.ok(e instanceof ZipError, String(e)); return e.code; } return null; };
const ok = (name = 'index.html', data = '<h1>x</h1>') => ({ name, data });

test('round trip: what writeZip writes, readZip reads back (including unicode names and binary data)', () => {
    const files = [{ path: 'index.html', data: Buffer.from('<h1>hi</h1>') }, { path: 'img/logo.png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255]) }, { path: 'café menu.css', data: Buffer.from('a{}') }];
    const { files: back, skipped } = readZip(writeZip(files));
    assert.deepEqual(back.map((f) => [f.path, f.data.toString('hex')]), files.map((f) => [f.path, f.data.toString('hex')]));
    assert.deepEqual(skipped, []);
});

test('writeZip refuses an unsafe path (a programming error, never silently written)', () => {
    for (const p of ['../x', '/etc/passwd', 'a\\b', 'a/../b', 'C:/x']) assert.equal(code(() => writeZip([{ path: p, data: Buffer.from('x') }])), 'unsafe_path', p);
});

test('path traversal, absolute, backslash, NUL, drive letter, dot segments and control characters refuse the whole archive', () => {
    for (const bad of ['../evil.html', 'a/../../evil.html', '/abs.html', 'C:/x.html', 'c:evil.html', 'a\\b.html', 'a\\..\\b.html', 'a/./b.html', 'a//b.html', 'x\0y.html', 'x\ny.html', '..']) {
        assert.equal(code(() => readZip(rawZip([ok('index.html'), ok(bad)]))), 'unsafe_path', JSON.stringify(bad));
    }
});

test('stored bundles (skip mode) drop an unsafe entry and report it instead of failing the whole read', () => {
    const r = readZip(rawZip([ok('index.html'), ok('../x.html')]), { onUnsafePath: 'skip' });
    assert.deepEqual(r.files.map((f) => f.path), ['index.html']);
    assert.deepEqual(r.skipped, [{ path: '../x.html', reason: 'unsafe_path' }]);
});

test('cleanEntryPath: plain relative paths pass, odd ones do not', () => {
    for (const p of ['index.html', 'js/app.min.js', 'assets/index-DiwrgTda.js', '_next/static/a_b.css', 'my file (1).png', 'ünï/ç.html']) assert.equal(cleanEntryPath(p), p, p);
    for (const p of ['', '.', '..', 'a/', 'a/b.', 'a /b', 'a$b', 'a%2e%2e/b', 'a;b', 'a|b', 'a<b>.html', 'x'.repeat(241)]) assert.equal(cleanEntryPath(p), null, p);
});

test('symlinks and other special files are skipped and reported, never stored', () => {
    const r = readZip(rawZip([ok(), { name: 'link.html', data: '/etc/passwd', ...SYMLINK }, { name: 'dev', data: 'x', ...UNIX(0o020666) }, { name: 'real.css', data: 'a{}', ...UNIX(0o100644) }]));
    assert.deepEqual(r.files.map((f) => f.path), ['index.html', 'real.css']);
    assert.deepEqual(r.skipped.map((s) => [s.path, s.reason]), [['link.html', 'symlink'], ['dev', 'special_file']]);
});

test('duplicate names are refused, also when only the case differs', () => {
    assert.equal(code(() => readZip(rawZip([ok('index.html'), ok('index.html')]))), 'duplicate_entry');
    assert.equal(code(() => readZip(rawZip([ok('index.html'), ok('INDEX.html')]))), 'duplicate_entry');
});

test('encrypted entries, unknown compression, ZIP64 markers and split archives are refused', () => {
    assert.equal(code(() => readZip(rawZip([{ ...ok(), flags: 1 }]))), 'encrypted_entry');
    assert.equal(code(() => readZip(rawZip([ok()]))), null); // sanity: a normal archive reads
    const z = rawZip([ok()]); z.writeUInt16LE(12, z.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 10);
    assert.equal(code(() => readZip(z)), 'unsupported_compression');
    assert.equal(code(() => readZip(rawZip([ok()], { eocd: { cdOffset: 0xFFFFFFFF } }))), 'unsupported_zip');
    assert.equal(code(() => readZip(rawZip([ok()], { eocd: { total: 0xFFFF, entriesOnDisk: 0xFFFF } }))), 'unsupported_zip');
    assert.equal(code(() => readZip(rawZip([ok()], { eocd: { disk: 1 } }))), 'unsupported_zip');
});

test('zip bomb: a tiny archive that inflates enormously is refused before inflating (ratio and size caps)', () => {
    const bomb = Buffer.alloc(IMPORT_LIMITS.maxFileBytes, 0x61); // 2 MB of "a" deflates to ~2 KB: ratio ~1000
    assert.equal(code(() => readZip(rawZip([ok(), { name: 'big.js', data: bomb }]))), 'suspicious_compression');
    const over = Buffer.alloc(IMPORT_LIMITS.maxFileBytes + 1, 0x61);
    assert.equal(code(() => readZip(rawZip([ok(), { name: 'big.js', data: over }]))), 'file_too_large');
    // many files each under the cap but over the total
    const chunk = Buffer.from(Array.from({ length: 1_500_000 }, (_, i) => (i * 2654435761) & 255)); // incompressible-ish
    const many = Array.from({ length: 9 }, (_, i) => ({ name: `f${i}.js`, data: chunk, method: 0 }));
    assert.equal(code(() => readZip(rawZip(many), { limits: { ...IMPORT_LIMITS, maxZipBytes: 20 * 1024 * 1024 } })), 'archive_too_large_unpacked');
});

test('an entry that lies about its size (claims small, inflates large) is refused, never inflated past its claim', () => {
    const real = Buffer.alloc(100_000, 0x62);
    assert.equal(code(() => readZip(rawZip([ok(), { name: 'x.js', data: real, usize: 10 }]))), 'corrupt_entry');
    assert.equal(code(() => readZip(rawZip([ok(), { name: 'x.js', data: 'abc', usize: 10 }]))), 'corrupt_entry'); // claims more than it holds
});

test('a wrong checksum is refused', () => {
    assert.equal(code(() => readZip(rawZip([ok(), { name: 'x.js', data: 'abc', crc: 1234 }]))), 'corrupt_entry');
});

test('overlapping entries (many names pointing at the same bytes) are refused', () => {
    const z = rawZip([ok('a.html', 'x'.repeat(100)), { name: 'b.html', data: 'x'.repeat(100), shareDataWith: 0 }]);
    assert.equal(code(() => readZip(z)), 'overlapping_entries');
});

test('too many entries, too many files and an oversized archive are refused', () => {
    const lots = Array.from({ length: IMPORT_LIMITS.maxEntries + 1 }, (_, i) => ({ name: `f${i}.txt`, data: 'x' }));
    assert.equal(code(() => readZip(rawZip(lots))), 'too_many_entries');
    assert.equal(code(() => readZip(Buffer.alloc(IMPORT_LIMITS.maxZipBytes + 1))), 'zip_too_large');
    const dirsAndFiles = Array.from({ length: IMPORT_LIMITS.maxFiles + 1 }, (_, i) => ({ name: `f${i}.txt`, data: 'x' }));
    assert.equal(code(() => readZip(rawZip(dirsAndFiles))), 'too_many_files');
});

test('garbage, truncated and empty input is an invalid_zip, never a crash', () => {
    for (const b of [Buffer.alloc(0), Buffer.from('not a zip at all, just some text that is long enough'), rawZip([ok()]).subarray(0, 40), Buffer.alloc(200, 0x50)]) assert.equal(code(() => readZip(b)), 'invalid_zip');
    assert.equal(code(() => readZip('not a buffer')), 'invalid_zip');
    // a central directory that points past the end
    const z = rawZip([ok()]); z.writeUInt32LE(0x00ffffff, z.length - 6);
    assert.ok(['invalid_zip'].includes(code(() => readZip(z))));
    // random bit flips never throw anything but a ZipError
    const base = rawZip([ok(), ok('a.css', 'a{color:red}')]);
    for (let i = 0; i < base.length; i += 3) { const m = Buffer.from(base); m[i] ^= 0xff; try { readZip(m); } catch (e) { assert.ok(e instanceof ZipError, `byte ${i}: ${e}`); } }
});

test('directory entries are ignored', () => {
    const r = readZip(rawZip([{ name: 'css/', data: '' }, ok(), { name: 'css/a.css', data: 'a{}' }]));
    assert.deepEqual(r.files.map((f) => f.path), ['index.html', 'css/a.css']);
});

test('every inflate is capped at the size the entry declares (memory is bounded before the size check)', async () => {
    const zlib = (await import('node:zlib')).default;
    const { mock } = await import('node:test');
    const spy = mock.method(zlib, 'inflateRawSync');
    try {
        readZip(rawZip([ok('a.html', '<p>hello</p>'), { name: 'b.js', data: 'x'.repeat(5000) }]));
        assert.equal(spy.mock.calls.length, 2);
        assert.deepEqual(spy.mock.calls.map((c) => c.arguments[1].maxOutputLength), [12, 5000]);
        spy.mock.resetCalls();
        // a bomb whose header claims 10 bytes: the inflate is told to stop at 10, so nothing larger is ever built
        assert.equal(code(() => readZip(rawZip([ok(), { name: 'x.js', data: Buffer.alloc(20_000_000, 97), usize: 10 }]), { limits: { ...IMPORT_LIMITS, maxZipBytes: 30e6 } })), 'corrupt_entry');
        assert.equal(spy.mock.calls.at(-1).arguments[1].maxOutputLength, 10);
    } finally { spy.mock.restore(); }
});

test('a file and a folder with the same path are refused', () => {
    assert.equal(code(() => readZip(rawZip([ok(), { name: 'a.html', data: 'x' }, { name: 'a.html/b.css', data: 'y' }]))), 'path_conflict');
    assert.equal(code(() => readZip(rawZip([ok(), { name: 'A/b', data: 'x' }, { name: 'a', data: 'y' }]))), 'path_conflict');
    assert.equal(code(() => readZip(rawZip([ok(), { name: 'a/b.css', data: 'x' }, { name: 'a/c.css', data: 'y' }, { name: 'ab', data: 'z' }]))), null);
});
