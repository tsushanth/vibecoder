// The guarded send path for `submit` tables (data/schema.js): orders, bookings and contact messages that visitors send to the app's maker
// WITHOUT signing in. Everything here runs on the server; the form in the app only makes a real person's send pass.
//
//   - every row needs a name (1-80 characters) and a contact: an email address, or a phone number of 7-15 digits once + spaces dashes
//     dots and brackets are taken out. Anything else is refused with a code the app turns into words in the visitor's language;
//   - a hidden honeypot field: when a bot fills it, the send "succeeds" (a made-up id and receipt) and nothing is stored;
//   - a form token signed by the server when the page asked for it; a send sooner than SUBMIT_MIN_MS after it, or with no valid token,
//     is refused;
//   - per address and app: SUBMIT_PER_IP sends in SUBMIT_PER_IP_WINDOW_MIN minutes; per app: SUBMIT_PER_APP_DAY sends a day (UTC);
//   - one row of at most SUBMIT_MAX_ROW_BYTES, text cells of at most SUBMIT_MAX_TEXT characters;
//   - the same row sent again to the same table within SUBMIT_DEDUPE_SEC seconds is refused.
// A refusal is logged with its reason and the running count for that reason (never the values sent), so one can see whether real
// customers are being turned away.
//
// The counters live in this process's memory: the proxy runs as one machine, and a restart only forgets recent counts (it never lets
// stored data out). Receipts are signed, not stored: a receipt reads back the one row it names until it expires (SUBMIT_RECEIPT_DAYS).
import { createHmac, createHash, randomUUID, timingSafeEqual } from 'node:crypto';

export const SUBMIT_DEFAULTS = Object.freeze({
    perIp: 5, perIpWindowMin: 10, perAppDay: 200, minMs: 2000, formMaxAgeHours: 24, dedupeSec: 60, maxRowBytes: 8192, maxText: 2000, receiptDays: 7,
});
export const NAME_MAX = 80;
export const CONTACT_MAX = 254;

const EMAIL = /^[^\s@<>()[\]\\,;:"]{1,64}@[^\s@<>()[\]\\,;:"]{1,251}\.[^\s@<>()[\]\\,;:".]{2,63}$/;
const PHONE_JUNK = /[+\s\-.()]/g;

/** The code for what is wrong with the name or contact of a row, or null. */
export function personProblem(row) {
    const name = typeof row?.name === 'string' ? row.name.trim() : '';
    if (!name || [...name].length > NAME_MAX || /[\u0000-\u001f\u007f]/.test(name)) return 'name_invalid';
    const contact = typeof row?.contact === 'string' ? row.contact.trim() : '';
    if (!contact || contact.length > CONTACT_MAX) return 'contact_invalid';
    if (contact.includes('@')) return EMAIL.test(contact) ? null : 'contact_invalid';
    const digits = contact.replace(PHONE_JUNK, '');
    return /^[0-9]{7,15}$/.test(digits) ? null : 'contact_invalid';
}

const b64 = (buf) => Buffer.from(buf).toString('base64url');
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const canonical = (v) => (Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}` : JSON.stringify(v));

export function createSubmitGuard({ masterKey, settings = {}, now = () => Date.now(), log = () => {} } = {}) {
    if (typeof masterKey !== 'string' || masterKey.length < 32) throw new Error('submit guard needs the master key');
    const cfg = { ...SUBMIT_DEFAULTS, ...Object.fromEntries(Object.entries(settings).filter(([, v]) => v !== undefined)) };
    // its own key, derived from the master key: a form token or receipt can never be confused with anything else the proxy signs
    const key = createHmac('sha256', Buffer.from(masterKey, 'hex')).update('vibe-submit-v1').digest();
    const sign = (text) => b64(createHmac('sha256', key).update(text).digest()).slice(0, 32);
    const same = (a, b) => typeof a === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

    const ipHits = new Map(); // app|ip -> [send times]
    const appDay = new Map(); // app|day -> sends
    const recent = new Map(); // hash of app, table and row -> time stored
    const rejects = new Map(); // reason -> count since start
    const prune = (t) => {
        if (ipHits.size > 20000) for (const [k, v] of ipHits) if (!v.length || v[v.length - 1] < t - cfg.perIpWindowMin * 60000) ipHits.delete(k);
        if (recent.size > 20000) for (const [k, v] of recent) if (v < t - cfg.dedupeSec * 1000) recent.delete(k);
        if (appDay.size > 20000) { const d = day(t); for (const k of appDay.keys()) if (!k.endsWith(`|${d}`)) appDay.delete(k); }
    };

    function reject(reason, appId) {
        const count = (rejects.get(reason) || 0) + 1;
        rejects.set(reason, count);
        log(JSON.stringify({ ts: new Date(now()).toISOString(), event: 'submit_reject', reason, appId, count }));
        return count;
    }

    return {
        settings: cfg,
        /** A token the page asks for when it shows its form; a send must come at least cfg.minMs later. */
        formToken(appId) {
            const t = now();
            return `${t.toString(36)}.${sign(`form|${appId}|${t}`)}`;
        },
        /** null when the token is good and old enough, else the refusal code. */
        formProblem(appId, token) {
            const m = typeof token === 'string' ? /^([0-9a-z]{6,12})\.([A-Za-z0-9_-]{32})$/.exec(token) : null;
            if (!m) return 'form_missing';
            const t = parseInt(m[1], 36);
            if (!Number.isSafeInteger(t) || !same(m[2], sign(`form|${appId}|${t}`))) return 'form_invalid';
            const age = now() - t;
            if (age < cfg.minMs) return 'too_fast';
            if (age > cfg.formMaxAgeHours * 3600000) return 'form_expired';
            return null;
        },
        receiptFor(appId, table, id) {
            const exp = (now() + cfg.receiptDays * 86400000).toString(36);
            return `${id}.${exp}.${sign(`receipt|${appId}|${table}|${id}|${exp}`)}`;
        },
        /** The row id a receipt names, or null (bad, for another app or table, or expired). */
        readReceipt(appId, table, receipt) {
            const m = typeof receipt === 'string' ? /^([0-9a-f-]{36})\.([0-9a-z]{6,12})\.([A-Za-z0-9_-]{32})$/.exec(receipt) : null;
            if (!m || !same(m[3], sign(`receipt|${appId}|${table}|${m[1]}|${m[2]}`))) return null;
            return parseInt(m[2], 36) >= now() ? m[1] : null;
        },
        /**
         * Everything checked before a row is stored, in order. Returns { ok: true, commit } (call commit() once the row is stored),
         * { fake: true } for a filled honeypot (answer as if stored, store nothing), or { ok: false, status, code, retryAfter? }.
         */
        check({ appId, ip, table, row, form }) {
            const t = now();
            prune(t);
            const no = (status, code, extra = {}) => { reject(code, appId); return { ok: false, status, code, ...extra }; };
            if (row === null || typeof row !== 'object' || Array.isArray(row)) return no(400, 'bad_rows');
            let size;
            try { size = Buffer.byteLength(JSON.stringify(row)); } catch { return no(400, 'bad_rows'); }
            if (size > cfg.maxRowBytes) return no(413, 'row_too_large');
            if (Object.values(row).some((v) => typeof v === 'string' && v.length > cfg.maxText)) return no(400, 'text_too_long');
            // a filled honeypot is a bot: it is told the send worked, and nothing is kept
            const hp = form && typeof form === 'object' ? form.hp : undefined;
            if (hp !== undefined && hp !== null && String(hp).trim() !== '') { reject('honeypot', appId); return { fake: true }; }
            const person = personProblem(row);
            if (person) return no(400, person);
            const formCode = this.formProblem(appId, form && typeof form === 'object' ? form.t : undefined);
            if (formCode) return no(400, formCode, formCode === 'too_fast' ? { retryAfter: Math.ceil(cfg.minMs / 1000) } : {});
            const ipKey = `${appId}|${ip}`;
            const hits = (ipHits.get(ipKey) || []).filter((x) => x > t - cfg.perIpWindowMin * 60000);
            if (hits.length >= cfg.perIp) { ipHits.set(ipKey, hits); return no(429, 'too_many_submits', { retryAfter: Math.max(1, Math.ceil((hits[0] + cfg.perIpWindowMin * 60000 - t) / 1000)) }); }
            const dayKey = `${appId}|${day(t)}`;
            if ((appDay.get(dayKey) || 0) >= cfg.perAppDay) return no(429, 'app_submit_limit', { retryAfter: Math.ceil((Date.parse(`${day(t)}T00:00:00Z`) + 86400000 - t) / 1000) });
            const hash = createHash('sha256').update(`${appId}|${table}|${canonical(row)}`).digest('base64url');
            const seen = recent.get(hash);
            if (seen !== undefined && seen > t - cfg.dedupeSec * 1000) return no(409, 'duplicate');
            // the attempt counts against the address now (a failing insert still cost a request); the day and the dedupe only once stored
            hits.push(t); ipHits.set(ipKey, hits);
            return { ok: true, commit() { recent.set(hash, now()); appDay.set(dayKey, (appDay.get(dayKey) || 0) + 1); } };
        },
        fakeRow(row) { return { id: randomUUID(), created_at: new Date(now()).toISOString(), ...row }; },
        /** Refusals since the process started, by reason. */
        stats() { return Object.fromEntries(rejects); },
    };
}
