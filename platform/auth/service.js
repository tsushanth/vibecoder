// End-user sign-in for generated apps: request a magic link by email, consume it once for a session token, verify and revoke
// sessions. Tokens are per-app JWTs plus a server-side session row, so sign-out and kill switches take effect immediately.
import { createHash, createHmac, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { deriveAppKey } from './keys.js';
import { signToken, verifyToken } from './jwt.js';
import { isMakerTag } from './maker.js';

const EMAIL = /^[^\s@<>"',;:\\()[\]]{1,64}@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;
const LINK_TTL_MS = 15 * 60_000;
const SESSION_TTL_SEC = 30 * 24 * 3600;
const CODE_TTL_MS = 10 * 60_000;
const CODE = /^\d{6}$/;
const sha = (t) => createHash('sha256').update(t).digest();

// codes: one-time sign-in codes by email (AUTH_CODE_ENABLED). Off, request({method:'code'}) still sends a link and nothing else changes.
export function createAuthService({ store, limiterStore, mailer, linkFor, masterKey, now = () => Date.now(), limits = {}, limitsFor, codes = false, noticeFor, makerFor }) {
    const L = { perEmailPerHour: 5, perIpPerHour: 20, perAppPerDay: 200, codeTriesPerCode: 5, codeFailsPerIpPerHour: 30, codeFailsPerAddressPer6h: 10, ...limits };
    const key = (appId) => deriveAppKey(masterKey, appId);
    const hour = () => Math.floor(now() / 3_600_000);
    const day = () => new Date(now()).toISOString().slice(0, 10);

    // A code is bound to the app and the address, and stored only as a keyed hash: six digits are guessable from a plain hash.
    const codeMac = (appId, text) => createHmac('sha256', deriveAppKey(masterKey, appId, 'vibe-enduser-code-v1')).update(text).digest();
    const codeHash = (appId, e, code) => codeMac(appId, `code\0${appId}\0${e}\0${code}`);
    const addressTag = (appId, e) => codeMac(appId, `address\0${appId}\0${e}`).toString('base64url').slice(0, 22); // counter keys hold this, never the address
    const normEmail = (email) => { const e = typeof email === 'string' ? email.trim().toLowerCase() : ''; return e.length > 254 || !EMAIL.test(e) ? null : e; };

    // makerFor(appId) -> the app maker's tag (auth/maker.js) or null; only with MAKER_ROLE_ENABLED. Without it users carry no maker field,
    // exactly as before. A lookup failure answers maker: false (fails closed: an admin view stays shut, sign-in still works).
    async function withMaker(appId, user) {
        if (!makerFor) return user;
        let tag = null;
        try { tag = await makerFor(appId); } catch { tag = null; }
        return { ...user, maker: isMakerTag(masterKey, appId, user.email, tag) };
    }

    async function startSession(appId, email) {
        const userId = await store.upsertUser({ appId, email });
        const jti = randomUUID();
        await store.createSession({ jti, appId, userId, expiresAt: now() + SESSION_TTL_SEC * 1000 });
        return { ok: true, token: signToken({ key: key(appId), appId, sub: userId, jti, ttlSec: SESSION_TTL_SEC, now: now() }), user: await withMaker(appId, { id: userId, email }) };
    }

    const svc = {
        // Always answers the same for a well-formed email, whether or not an account exists.
        async requestLink({ appId, email, ip, method }) {
            const e = typeof email === 'string' ? email.trim().toLowerCase() : '';
            if (e.length > 254 || !EMAIL.test(e)) return { ok: false, reason: 'invalid_email' };
            try {
                const o = limitsFor ? await limitsFor(appId) : null; // per-app override of the emails-per-day cap
                const appCap = Number.isInteger(o?.emailsPerDay) ? o.emailsPerDay : L.perAppPerDay;
                if ((await limiterStore.incr(`authmail:${appId}:${e}:${hour()}`, 7200)) > L.perEmailPerHour) return { ok: false, reason: 'rate_limited' };
                if ((await limiterStore.incr(`authip:${appId}:${ip}:${hour()}`, 7200)) > L.perIpPerHour) return { ok: false, reason: 'rate_limited' };
                if ((await limiterStore.incr(`authapp:${appId}:${day()}`, 26 * 3600)) > appCap) return { ok: false, reason: 'rate_limited' };
            } catch { return { ok: false, reason: 'unavailable' }; }
            let notice = null; // a fixed sentence for apps whose maker reads what people send (data/inboxNotice.js); a lookup failure sends none
            if (noticeFor) { try { notice = (await noticeFor(appId)) || null; } catch { notice = null; } }
            if (codes && method === 'code') { // the same email, hourly, per-address and daily caps as a link: asking for a code cannot be used to get around them
                const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
                try {
                    await store.addCode({ codeHash: codeHash(appId, e, code), appId, email: e, expiresAt: now() + CODE_TTL_MS });
                    await mailer.sendCode({ to: e, appId, code, ...(notice ? { notice } : {}) });
                } catch { return { ok: false, reason: 'send_failed' }; }
                return { ok: true };
            }
            const token = randomBytes(32).toString('base64url');
            try {
                await store.addLink({ tokenHash: sha(token), appId, email: e, expiresAt: now() + LINK_TTL_MS });
                await mailer.send({ to: e, appId, link: await linkFor(appId, token), ...(notice ? { notice } : {}) });
            } catch { return { ok: false, reason: 'send_failed' }; }
            return { ok: true };
        },

        async consumeLink({ appId, token }) {
            if (typeof token !== 'string' || token.length < 20 || token.length > 100) return { ok: false, reason: 'invalid_link' };
            const email = await store.consumeLink({ tokenHash: sha(token), appId, now: now() });
            if (!email) return { ok: false, reason: 'invalid_link' };
            return startSession(appId, email);
        },

        async verifySession({ appId, token }) {
            const v = verifyToken({ key: key(appId), appId, token, now: now() });
            if (!v.ok) return { ok: false, reason: v.reason };
            const s = await store.activeSession({ jti: v.claims.jti, appId, now: now() });
            if (!s || s.userId !== v.claims.sub) return { ok: false, reason: 'revoked' };
            return { ok: true, user: await withMaker(appId, { id: s.userId, email: s.email }) };
        },

        async signOut({ appId, token }) {
            const v = verifyToken({ key: key(appId), appId, token, now: now() });
            if (!v.ok) return { ok: false, reason: v.reason };
            await store.revokeSession({ jti: v.claims.jti, appId, now: now() });
            return { ok: true };
        },
    };

    if (codes) {
        // Checks a code the person typed. Wrong, expired, used, never-issued and over-limit all answer the same 'invalid_code', and the same
        // steps run whether or not a code is waiting, so a try tells the caller nothing about an address. Only FAILED tries count; they are
        // counted before the comparison (so parallel tries cannot exceed a cap) and handed back when the code turns out right:
        //   5 per issued code (then that code is dead), 10 per address per 6 hours across codes, 30 per IP per hour across addresses.
        // At most about 40 tries a day against one address, against 10^6 possible codes. Only the IP cap answers differently ('rate_limited').
        svc.consumeCode = async ({ appId, email, code, ip }) => {
            const e = normEmail(email);
            if (!e || typeof code !== 'string' || !CODE.test(code)) return { ok: false, reason: 'invalid_code' };
            const taken = [];
            const count = (k, ttl) => { taken.push([k, ttl]); return limiterStore.incr(k, ttl); };
            let used = false;
            try {
                if ((await count(`authcodeip:${appId}:${ip}:${hour()}`, 7200)) > L.codeFailsPerIpPerHour) return { ok: false, reason: 'rate_limited' };
                const live = await store.activeCode({ appId, email: e, now: now() });
                const tag = addressTag(appId, e);
                // with nothing waiting the counts go to separate keys, so they never use up the budget of a code sent later
                const byAddress = await count(`${live ? 'authcodeaddr' : 'authcodeidle'}:${appId}:${tag}:${Math.floor(now() / 21_600_000)}`, 43_200);
                const byCode = await count(`authcodetry:${appId}:${tag}:${live ? live.expiresAt : 'idle'}`, 1800);
                if (live && byCode > L.codeTriesPerCode) await store.burnCodes({ appId, email: e, now: now() });
                const allowed = Boolean(live) && byAddress <= L.codeFailsPerAddressPer6h && byCode <= L.codeTriesPerCode;
                // liveHash is the one code these counts belong to; null matches nothing
                used = await store.consumeCode({ codeHash: codeHash(appId, e, code), liveHash: allowed ? live.hash : null, appId, email: e, now: now() });
            } catch { return { ok: false, reason: 'unavailable' }; }
            if (!used) return { ok: false, reason: 'invalid_code' };
            for (const [k, ttl] of taken) await limiterStore.add(k, -1, ttl).catch(() => {}); // a right code is not a failed try
            return startSession(appId, e);
        };
    }
    return svc;
}
