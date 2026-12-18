// Usage of exported Android apps (APKs). An exported app loads its pages from inside the APK, so the published-page visit counter
// (deploy-server/visits.js) never sees it. Two signals instead, both anonymous:
//
//   - Opens: the API adds a few lines of script to the bundle's index.html before the build worker packs it, so every shell (the
//     legacy WebView shell and the Capacitor shell both load that file) carries it without a change on the build box. On the
//     app's first open it makes a random install id (32 hex characters, localStorage of the app's WebView: never derived from the
//     device), then posts it with the project id to POST /api/apk/open at most once per UTC day, a few seconds after start, and
//     only once that post went out. Offline or blocked: nothing happens and the app is never held up. The database keeps only a
//     hash of the id salted with the project id (vibebuild_record_apk_open).
//   - Downloads: each APK file the API hands out. A download link is now a signed API address that counts the fetch and
//     redirects to a fresh short-lived storage link; the inline file (older Android releases, the website) counts on delivery.
//
// Nothing here stores or logs an address, a user agent or the install id itself.
import zlib from 'node:zlib';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { entriesOf } from './referencePicture.js';
import { crc32 } from './zipKit.js';

export const INSTALL_KEY = '__vb_iid';
export const INSTALL_DAY_KEY = '__vb_iid_day';
export const MARKER = 'data-vb-apk-ping';
export const DEFAULT_PING_URL = `${process.env.SELF_URL || 'https://vibecoder-api.fly.dev'}/api/apk/open`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_INDEX = 5_000_000;
const MAX_ENTRIES = 5000;

/** The script added to the exported app's index.html. Only a project id (a uuid) and an https address are put into it. */
export function pingScript(projectId, pingUrl = DEFAULT_PING_URL) {
    if (!UUID.test(String(projectId))) throw new Error('invalid project id');
    const u = new URL(pingUrl);
    if (u.protocol !== 'https:' || u.username || u.password) throw new Error('ping url must be plain https');
    const body = JSON.stringify(`p=${String(projectId).toLowerCase()}&i=`);
    return `<script ${MARKER}>(function(){try{var K="${INSTALL_KEY}",D="${INSTALL_DAY_KEY}",id="",s=window.localStorage;id=s.getItem(K)||"";if(!/^[0-9a-f]{32}$/.test(id)){var b=new Uint8Array(16);crypto.getRandomValues(b);id="";for(var i=0;i<16;i++)id+=(b[i]<16?"0":"")+b[i].toString(16);s.setItem(K,id)}var d=new Date().toISOString().slice(0,10);if(s.getItem(D)===d)return;setTimeout(function(){try{if(navigator.onLine===false)return;fetch(${JSON.stringify(u.href)},{method:"POST",mode:"no-cors",keepalive:true,headers:{"content-type":"text/plain"},body:${body}+id}).then(function(){try{s.setItem(D,d)}catch(e){}},function(){})}catch(e){}},3000)}catch(e){}})();</script>`;
}

/** index.html text with the script added once (before </body>, else at the end). Unchanged when it already has it. */
export function injectPing(html, projectId, pingUrl) {
    if (html.includes(MARKER)) return html;
    const script = pingScript(projectId, pingUrl);
    const at = html.lastIndexOf('</body>');
    return at === -1 ? html + script : html.slice(0, at) + script + html.slice(at);
}

// ---- zip rewrite: the bundle is a base64 zip; only the root index.html changes, every other entry is copied byte for byte.
function rawData(zip, e) {
    const from = e.local + 30 + zip.readUInt16LE(e.local + 26) + zip.readUInt16LE(e.local + 28);
    if (from + e.compSize > zip.length) throw new Error('entry runs past the end');
    return zip.subarray(from, from + e.compSize);
}

/**
 * The bundle (base64 zip) with the open ping added to its root index.html. Returns the input unchanged when there is no root
 * index.html, it already carries the ping, or anything about the zip is unexpected: an export is never refused because of this.
 */
export function withApkPing(bundle, projectId, { pingUrl = DEFAULT_PING_URL, log = () => {} } = {}) {
    try {
        if (typeof bundle !== 'string' || !bundle || !UUID.test(String(projectId))) return bundle;
        const zip = Buffer.from(bundle, 'base64');
        const read = entriesOf(zip);
        if (!read || read.list.length > MAX_ENTRIES) return bundle;
        const index = read.list.find((e) => e.name === 'index.html' || e.name === './index.html');
        if (!index || (index.method !== 0 && index.method !== 8)) return bundle;
        let html = rawData(zip, index);
        html = index.method === 8 ? zlib.inflateRawSync(html, { maxOutputLength: MAX_INDEX }) : Buffer.from(html);
        const text = html.toString('utf8');
        const next = injectPing(text, projectId, pingUrl);
        if (next === text) return bundle;
        const plain = Buffer.from(next, 'utf8');
        const packed = zlib.deflateRawSync(plain);

        const locals = []; const central = []; let at = 0;
        for (const e of read.list) {
            const r = e.record;
            const name = r.subarray(46, 46 + r.readUInt16LE(28));
            const isIndex = e === index;
            const data = isIndex ? packed : rawData(zip, e);
            const crc = isIndex ? crc32(plain) : r.readUInt32LE(16);
            const size = isIndex ? plain.length : r.readUInt32LE(24);
            const method = isIndex ? 8 : r.readUInt16LE(10);
            const flags = r.readUInt16LE(8) & ~0x0008 & ~0x0001; // sizes are written up front; nothing here is encrypted
            if (r.readUInt16LE(8) & 0x0001) return bundle;
            const lh = Buffer.alloc(30);
            lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(r.readUInt16LE(6), 4); lh.writeUInt16LE(flags, 6); lh.writeUInt16LE(method, 8);
            lh.writeUInt16LE(r.readUInt16LE(12), 10); lh.writeUInt16LE(r.readUInt16LE(14), 12); lh.writeUInt32LE(crc, 14);
            lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(size, 22); lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
            const ch = Buffer.alloc(46);
            r.copy(ch, 0, 0, 46);
            ch.writeUInt16LE(flags, 8); ch.writeUInt16LE(method, 10); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20);
            ch.writeUInt32LE(size, 24); ch.writeUInt16LE(0, 30); ch.writeUInt16LE(0, 32); ch.writeUInt32LE(at, 42);
            locals.push(lh, name, data); central.push(ch, name);
            at += 30 + name.length + data.length;
        }
        const dir = Buffer.concat(central);
        const end = Buffer.alloc(22);
        end.writeUInt32LE(0x06054b50, 0);
        end.writeUInt16LE(read.list.length, 8); end.writeUInt16LE(read.list.length, 10);
        end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
        return Buffer.concat([...locals, dir, end]).toString('base64');
    } catch (e) {
        log(`[apk-usage] ping not added: ${e?.name || 'error'}`);
        return bundle;
    }
}

// ---- counted download links: <base>/api/apk/download/<payload>.<mac>, payload = base64url JSON { p: project, s: storage path, f: file name, e: expiry (s) }
const mac = (secret, payload) => createHmac('sha256', secret).update(`vb-apk-dl:v1:${payload}`).digest('base64url').slice(0, 32);

export function downloadToken(secret, { projectId, path, fileName, expiresAtSec }) {
    const payload = Buffer.from(JSON.stringify({ p: projectId, s: path, f: fileName, e: expiresAtSec })).toString('base64url');
    return `${payload}.${mac(secret, payload)}`;
}

/** The token's contents when it is genuine and not expired; else null. */
export function readDownloadToken(secret, token, nowMs = Date.now()) {
    const m = /^([A-Za-z0-9_-]{10,2000})\.([A-Za-z0-9_-]{32})$/.exec(typeof token === 'string' ? token : '');
    if (!secret || !m) return null;
    const want = Buffer.from(mac(secret, m[1])); const given = Buffer.from(m[2]);
    if (want.length !== given.length || !timingSafeEqual(want, given)) return null;
    let v;
    try { v = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8')); } catch { return null; }
    if (!v || !UUID.test(String(v.p)) || typeof v.s !== 'string' || !/^_apk-exports\/[0-9a-f]{8,64}\.apk$/.test(v.s)
        || typeof v.f !== 'string' || !/^[A-Za-z0-9_]{1,40}\.apk$/.test(v.f) || !Number.isInteger(v.e) || v.e * 1000 < nowMs) return null;
    return { projectId: v.p, path: v.s, fileName: v.f, expiresAtSec: v.e };
}
