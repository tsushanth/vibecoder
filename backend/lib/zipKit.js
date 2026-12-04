// A hardened ZIP reader and a plain ZIP writer, used by the code view, the ZIP download and the project import.
//
// The reader works on an in-memory Buffer only: nothing is ever written to disk or executed, and every size is bounded BEFORE any
// byte is inflated. It is written for archives from strangers:
//   - path traversal / absolute paths / backslashes / NUL / drive letters / control characters in a name
//   - zip bombs: caps on the archive size, the entry count, each file, the total, and the compression ratio; inflating is capped at the
//     size the entry declares, and the real size and CRC-32 must match what it declared
//   - overlapping entries (the "quine" bomb that points many entries at the same bytes), duplicate names (also by case)
//   - encrypted entries, ZIP64, multi-disk archives, unknown compression methods
//   - symlinks and other special files (they are skipped and reported, never stored)
// Anything that is off is a ZipError with a stable `code`; the caller decides what to tell the person.
import zlib from 'node:zlib';

export class ZipError extends Error {
    constructor(code, detail) { super(detail ? `${code}: ${detail}` : code); this.name = 'ZipError'; this.code = code; }
}

export const IMPORT_LIMITS = Object.freeze({
    maxZipBytes: 5 * 1024 * 1024,        // the archive as uploaded
    maxEntries: 600,                     // entries in the central directory (directories included)
    maxFiles: 300,                       // files kept
    maxFileBytes: 2 * 1024 * 1024,       // one file, inflated
    maxTotalBytes: 12 * 1024 * 1024,     // all files, inflated
    maxRatio: 150,                       // inflated / compressed, for entries over `ratioFloorBytes`
    ratioFloorBytes: 64 * 1024,
});

/** Looser caps for a bundle the platform itself stored (the code view and the download). Still bounded, still untrusted. */
export const STORED_LIMITS = Object.freeze({
    maxZipBytes: 25 * 1024 * 1024,
    maxEntries: 5000,
    maxFiles: 2000,
    maxFileBytes: 8 * 1024 * 1024,
    maxTotalBytes: 40 * 1024 * 1024,
    maxRatio: Infinity,                  // our own bundles: repetitive data can compress a lot; the size caps above still bound memory
    ratioFloorBytes: 64 * 1024,
});

const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
})();
export function crc32(buf) { let c = 0xFFFFFFFF; for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }

const SIG_EOCD = 0x06054b50, SIG_CEN = 0x02014b50, SIG_LOC = 0x04034b50;
const S_IFMT = 0o170000, S_IFLNK = 0o120000, S_IFREG = 0o100000, S_IFDIR = 0o040000;

// Files that never leave with a copy of an app: anything in a dot folder or named with a leading dot (.well-known excepted), and key
// or credential files. The same rule the other copies of an app follow.
const SECRET_NAME = /^(?:id_(?:rsa|dsa|ecdsa|ed25519)|credentials\.json|secrets\.json|service[-_]?account[^/]*\.json|[^/]*firebase-adminsdk[^/]*\.json|[^/]*\.(?:pem|key|p12|pfx|jks|keystore))$/;
const hiddenSegment = (segment) => {
    const s = segment.replace(/^ +|[ .]+$/g, '');
    return (s.startsWith('.') && s !== '.well-known') || SECRET_NAME.test(s);
};
export const isHiddenName = (name) => String(name).replace(/[\u0000-\u001f\u007f]/g, '').toLowerCase().split(/[/\\]/).some(hiddenSegment);

/**
 * A path inside the archive is acceptable only when it is plainly relative and plain. Returns the path or null.
 * Deliberately narrow: the same shape the GitHub import already allows, plus a few more characters that real static sites use.
 */
export function cleanEntryPath(name) {
    if (typeof name !== 'string' || !name || name.length > 240) return null;
    if (/[\0-\x1f\x7f\\]/.test(name)) return null;           // NUL, control characters, backslash
    if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return null;   // absolute, drive letter
    const segs = name.split('/');
    for (const s of segs) {
        if (!s || s === '.' || s === '..') return null;
        if (s.length > 120) return null;
        if (!/^[\p{L}\p{N}_.@+ ()~,=&-]+$/u.test(s)) return null;
        if (/[. ]$/.test(s)) return null;                    // trailing dot/space: Windows aliases
    }
    return segs.join('/');
}

/**
 * Reads a ZIP buffer into [{ path, data }]. Nothing is returned for directories. Throws ZipError.
 * @param {Buffer} zip
 * @param {object} [o]
 * @param {typeof IMPORT_LIMITS} [o.limits]
 * @param {'reject'|'skip'} [o.onUnsafePath] reject = refuse the whole archive (uploads); skip = drop that entry and report it (stored bundles)
 * @returns {{ files: {path:string, data:Buffer}[], skipped: {path:string, reason:string}[] }}
 */
export function readZip(zip, { limits = IMPORT_LIMITS, onUnsafePath = 'reject' } = {}) {
    if (!Buffer.isBuffer(zip)) throw new ZipError('invalid_zip');
    if (zip.length > limits.maxZipBytes) throw new ZipError('zip_too_large');
    if (zip.length < 22) throw new ZipError('invalid_zip');

    let eocd = -1;
    for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65535); i--) if (zip.readUInt32LE(i) === SIG_EOCD) { eocd = i; break; }
    if (eocd < 0) throw new ZipError('invalid_zip');
    const diskNo = zip.readUInt16LE(eocd + 4), cdDisk = zip.readUInt16LE(eocd + 6);
    const entriesOnDisk = zip.readUInt16LE(eocd + 8), total = zip.readUInt16LE(eocd + 10);
    const cdSize = zip.readUInt32LE(eocd + 12), cdOffset = zip.readUInt32LE(eocd + 16);
    if (diskNo !== 0 || cdDisk !== 0 || entriesOnDisk !== total) throw new ZipError('unsupported_zip', 'multi-disk');
    if (total === 0xFFFF || cdSize === 0xFFFFFFFF || cdOffset === 0xFFFFFFFF) throw new ZipError('unsupported_zip', 'zip64');
    if (total > limits.maxEntries) throw new ZipError('too_many_entries');
    if (cdOffset + cdSize > eocd) throw new ZipError('invalid_zip');

    const entries = [];
    let off = cdOffset;
    for (let n = 0; n < total; n++) {
        if (off + 46 > eocd || zip.readUInt32LE(off) !== SIG_CEN) throw new ZipError('invalid_zip');
        const madeBy = zip.readUInt16LE(off + 4), flags = zip.readUInt16LE(off + 8), method = zip.readUInt16LE(off + 10);
        const crc = zip.readUInt32LE(off + 16), csize = zip.readUInt32LE(off + 20), usize = zip.readUInt32LE(off + 24);
        const nl = zip.readUInt16LE(off + 28), el = zip.readUInt16LE(off + 30), cl = zip.readUInt16LE(off + 32);
        const extAttr = zip.readUInt32LE(off + 38), lho = zip.readUInt32LE(off + 42);
        if (off + 46 + nl + el + cl > eocd) throw new ZipError('invalid_zip');
        const name = zip.subarray(off + 46, off + 46 + nl).toString('utf8');
        off += 46 + nl + el + cl;
        entries.push({ name, madeBy, flags, method, crc, csize, usize, extAttr, lho, nl });
    }

    const out = [], skipped = [], seen = new Set(), ranges = [];
    let declaredTotal = 0;
    for (const e of entries) {
        const isDir = e.name.endsWith('/');
        const unixMode = (e.madeBy >> 8) === 3 ? (e.extAttr >>> 16) & 0xFFFF : 0;
        const shown = e.name.replace(/[^\x20-\x7e]/g, '?').slice(0, 120);
        if (isDir) continue;
        const path = cleanEntryPath(e.name);
        if (!path) {
            if (onUnsafePath === 'reject') throw new ZipError('unsafe_path', shown);
            skipped.push({ path: shown, reason: 'unsafe_path' }); continue;
        }
        const key = path.toLowerCase();
        if (seen.has(key)) throw new ZipError('duplicate_entry', shown);
        seen.add(key);
        if (unixMode && (unixMode & S_IFMT) === S_IFLNK) { skipped.push({ path, reason: 'symlink' }); continue; }
        if (unixMode && (unixMode & S_IFMT) !== S_IFREG && (unixMode & S_IFMT) !== 0 && (unixMode & S_IFMT) !== S_IFDIR) { skipped.push({ path, reason: 'special_file' }); continue; }
        if (e.flags & 0x1) throw new ZipError('encrypted_entry');
        if (e.method !== 0 && e.method !== 8) throw new ZipError('unsupported_compression', String(e.method));
        if (e.usize === 0xFFFFFFFF || e.csize === 0xFFFFFFFF) throw new ZipError('unsupported_zip', 'zip64');
        if (e.usize > limits.maxFileBytes) throw new ZipError('file_too_large', shown);
        if (e.method === 0 && e.csize !== e.usize) throw new ZipError('invalid_zip', 'stored size mismatch');
        if (e.usize > limits.ratioFloorBytes && e.csize > 0 && e.usize / e.csize > limits.maxRatio) throw new ZipError('suspicious_compression', shown);
        if (e.usize > limits.ratioFloorBytes && e.csize === 0) throw new ZipError('suspicious_compression', shown);
        declaredTotal += e.usize;
        if (declaredTotal > limits.maxTotalBytes) throw new ZipError('archive_too_large_unpacked');
        if (e.lho + 30 > zip.length || zip.readUInt32LE(e.lho) !== SIG_LOC) throw new ZipError('invalid_zip', 'local header');
        const lnl = zip.readUInt16LE(e.lho + 26), lel = zip.readUInt16LE(e.lho + 28);
        if (lnl !== e.nl) throw new ZipError('invalid_zip', 'name mismatch');
        const start = e.lho + 30 + lnl + lel;
        const end = start + e.csize;
        if (end > cdOffset || end > zip.length) throw new ZipError('invalid_zip', 'data range');
        ranges.push([e.lho, end]);
        if (out.length >= limits.maxFiles) throw new ZipError('too_many_files');
        let data;
        if (e.method === 0) data = Buffer.from(zip.subarray(start, end));
        else {
            try { data = zlib.inflateRawSync(zip.subarray(start, end), { maxOutputLength: Math.max(1, e.usize) }); }
            catch { throw new ZipError('corrupt_entry', shown); }
        }
        if (data.length !== e.usize) throw new ZipError('corrupt_entry', 'size');
        if (crc32(data) !== e.crc) throw new ZipError('corrupt_entry', 'checksum');
        out.push({ path, data });
    }
    // A file and a folder with the same path ("a.html" and "a.html/b.css") can not both be written to a disk.
    for (const key of seen) {
        const parts = key.split('/');
        for (let i = 1; i < parts.length; i++) if (seen.has(parts.slice(0, i).join('/'))) throw new ZipError('path_conflict', key.slice(0, 120));
    }
    // Two entries whose bytes overlap are how a small file claims a huge tree; real archives never do this.
    ranges.sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < ranges.length; i++) if (ranges[i][0] < ranges[i - 1][1]) throw new ZipError('overlapping_entries');
    return { files: out, skipped };
}

/** Writes [{ path, data:Buffer }] as a ZIP (deflate). Paths must already be clean; an unclean one is a programming error. */
export function writeZip(files) {
    const locals = [], centrals = [];
    let offset = 0;
    for (const f of files) {
        if (cleanEntryPath(f.path) !== f.path) throw new ZipError('unsafe_path', 'refusing to write');
        const name = Buffer.from(f.path, 'utf8');
        const comp = zlib.deflateRawSync(f.data);
        const crc = crc32(f.data);
        const lh = Buffer.alloc(30);
        lh.writeUInt32LE(SIG_LOC, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(8, 8);
        lh.writeUInt16LE(0, 10); lh.writeUInt16LE(0x21, 12);       // 1980-01-01 00:00: no clock in the file
        lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(f.data.length, 22); lh.writeUInt16LE(name.length, 26);
        const ch = Buffer.alloc(46);
        ch.writeUInt32LE(SIG_CEN, 0); ch.writeUInt16LE((3 << 8) | 20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10);
        ch.writeUInt16LE(0, 12); ch.writeUInt16LE(0x21, 14);
        ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(f.data.length, 24); ch.writeUInt16LE(name.length, 28);
        ch.writeUInt32LE(((S_IFREG | 0o644) << 16) >>> 0, 38);       // a plain 0644 file when it is extracted
        ch.writeUInt32LE(offset, 42);
        locals.push(lh, name, comp); centrals.push(ch, name);
        offset += 30 + name.length + comp.length;
    }
    const cd = Buffer.concat(centrals);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(SIG_EOCD, 0); eocd.writeUInt16LE(files.length, 8); eocd.writeUInt16LE(files.length, 10);
    eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, cd, eocd]);
}
