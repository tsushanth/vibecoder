// A ZIP writer for hostile-archive tests: every header field can be overridden, so an entry can lie about its size, point at another
// entry's bytes, claim to be a symlink, be marked encrypted, and so on. Returns a Buffer.
import zlib from 'node:zlib';
import { crc32 } from '../../lib/zipKit.js';

/** entries: [{ name, data, method?:0|8, madeBy?, extAttr?, flags?, usize?, csize?, crc?, shareDataWith?:index }] */
export function rawZip(entries, { eocd = {} } = {}) {
    const parts = []; const metas = []; let offset = 0;
    entries.forEach((e, i) => {
        const raw = Buffer.from(e.data ?? '');
        const method = e.method ?? 8;
        const body = method === 0 ? raw : zlib.deflateRawSync(raw);
        const name = Buffer.from(e.name, 'utf8');
        if (e.shareDataWith !== undefined) { metas.push({ ...metas[e.shareDataWith], e, name }); return; }
        const lh = Buffer.alloc(30);
        lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(e.flags ?? 0, 6); lh.writeUInt16LE(method, 8);
        lh.writeUInt32LE(e.crc ?? crc32(raw), 14); lh.writeUInt32LE(e.csize ?? body.length, 18); lh.writeUInt32LE(e.usize ?? raw.length, 22); lh.writeUInt16LE(name.length, 26);
        parts.push(lh, name, body);
        metas.push({ e, name, lho: offset, raw, body });
        offset += 30 + name.length + body.length;
    });
    const cen = [];
    for (const m of metas) {
        const { e, name } = m;
        const ch = Buffer.alloc(46);
        ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(e.madeBy ?? 20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(e.flags ?? 0, 8); ch.writeUInt16LE(e.method ?? 8, 10);
        ch.writeUInt32LE(e.crc ?? crc32(m.raw), 16); ch.writeUInt32LE(e.csize ?? m.body.length, 20); ch.writeUInt32LE(e.usize ?? m.raw.length, 24);
        ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE((e.extAttr ?? 0) >>> 0, 38); ch.writeUInt32LE(m.lho, 42);
        cen.push(ch, name);
    }
    const cd = Buffer.concat(cen);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(eocd.disk ?? 0, 4); end.writeUInt16LE(eocd.entriesOnDisk ?? metas.length, 8); end.writeUInt16LE(eocd.total ?? metas.length, 10);
    end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(eocd.cdOffset ?? offset, 16);
    return Buffer.concat([...parts, cd, end]);
}
export const UNIX = (mode) => ({ madeBy: (3 << 8) | 20, extAttr: ((mode << 16) >>> 0) });
export const SYMLINK = UNIX(0o120777);
