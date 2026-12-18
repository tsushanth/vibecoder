// A creator's reference picture is an input to a build, but the builder used to leave it in the app's files as reference.png
// (with whatever the camera wrote into it), so stored bundles still hold it. Copies handed to anyone else, or built to be
// passed around, leave it out unless the app itself displays a file of that name. Stored bundles are not changed.
import zlib from 'node:zlib';

const NAME = Buffer.from('reference.png');
const MAX_ENTRIES = 5000;
const MAX_TEXT_FILE = 5_000_000;
const MAX_TEXT_TOTAL = 30_000_000;
const TEXT_FILE = /\.(?:html?|css|js|mjs|json|svg|webmanifest)$/i;
// The name used as an address: quoted, in url( ), after "=", or ending such a path. A mention in prose or a comment is not
// the app showing the picture. Same rule as deploy-server/referencePhoto.js (each service deploys on its own).
const USE = /(?:["'`(=]|,\s)\s*(?:[^"'`()<>\s=,]*\/)?reference\.png(?![\w-])/i;

const isPicture = (name) => name.replace(/\\/g, '/').split('/').pop().toLowerCase() === 'reference.png';
const mayHoldIt = (zip) => zip.toString('latin1').toLowerCase().includes(NAME.toString());

export function entriesOf(zip) {
    let eocd = -1;
    for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65535); i--) if (zip.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) return null;
    const total = zip.readUInt16LE(eocd + 10);
    const start = zip.readUInt32LE(eocd + 16);
    if (total > MAX_ENTRIES) return null;
    const list = [];
    for (let n = 0, off = start; n < total; n++) {
        if (off + 46 > zip.length || zip.readUInt32LE(off) !== 0x02014b50) return null;
        const len = 46 + zip.readUInt16LE(off + 28) + zip.readUInt16LE(off + 30) + zip.readUInt16LE(off + 32);
        const local = zip.readUInt32LE(off + 42);
        if (off + len > zip.length || local + 30 > start || zip.readUInt32LE(local) !== 0x04034b50) return null;
        list.push({ record: zip.subarray(off, off + len), local, method: zip.readUInt16LE(off + 10), compSize: zip.readUInt32LE(off + 20), name: zip.toString('utf8', off + 46, off + 46 + zip.readUInt16LE(off + 28)) });
        off += len;
    }
    return { list, start };
}

function displays(zip, list) {
    let total = 0;
    for (const e of list) {
        if (!TEXT_FILE.test(e.name)) continue;
        const from = e.local + 30 + zip.readUInt16LE(e.local + 26) + zip.readUInt16LE(e.local + 28);
        let data = zip.subarray(from, from + e.compSize);
        try {
            if (e.method === 8) data = zlib.inflateRawSync(data, { maxOutputLength: MAX_TEXT_FILE });
            else if (e.method !== 0) continue;
        } catch { continue; }
        total += data.length;
        if (total > MAX_TEXT_TOTAL) return false;
        if (USE.test(data.toString('utf8'))) return true;
    }
    return false;
}

/** Cheap test used to skip any further work (including a sign-in lookup) for the apps that hold no such file. */
export const mayHoldReferencePicture = (bundle) => typeof bundle === 'string' && !!bundle && mayHoldIt(Buffer.from(bundle, 'base64'));

/**
 * The bundle without a leftover reference.png. Unchanged (the same string) when it holds none or the app displays it.
 * null when it names one but cannot be rewritten: nothing is handed out then.
 */
export function withoutReferencePicture(bundle) {
    if (!mayHoldReferencePicture(bundle)) return bundle;
    const zip = Buffer.from(bundle, 'base64');
    const read = entriesOf(zip);
    if (!read) return null;
    const { list, start } = read;
    const drop = new Set(list.filter((e) => isPicture(e.name)));
    if (!drop.size || displays(zip, list.filter((e) => !drop.has(e)))) return bundle;
    return rewriteWithout(zip, list, start, drop);
}

/** The zip (as base64) without the entries in `drop`. */
export function rewriteWithout(zip, list, start, drop) {
    // each entry's bytes run to the next entry (or the directory), which covers a trailing data descriptor
    const order = [...list].sort((a, b) => a.local - b.local);
    const parts = [];
    const moved = new Map();
    let at = 0;
    order.forEach((e, i) => {
        if (drop.has(e)) return;
        const bytes = zip.subarray(e.local, i + 1 < order.length ? order[i + 1].local : start);
        moved.set(e, at);
        parts.push(bytes);
        at += bytes.length;
    });
    const directory = list.filter((e) => !drop.has(e)).map((e) => { const r = Buffer.from(e.record); r.writeUInt32LE(moved.get(e), 42); return r; });
    const size = directory.reduce((n, r) => n + r.length, 0);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(directory.length, 8);
    end.writeUInt16LE(directory.length, 10);
    end.writeUInt32LE(size, 12);
    end.writeUInt32LE(at, 16);
    return Buffer.concat([...parts, ...directory, end]).toString('base64');
}
