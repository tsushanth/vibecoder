// End-user sign-in for generated apps: request a magic link by email, consume it once for a session token, verify and revoke
// sessions. Tokens are per-app JWTs plus a server-side session row, so sign-out and kill switches take effect immediately.
import { createHash, createHmac, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { deriveAppKey } from './keys.js';
import { signToken, verifyToken } from './jwt.js';

const EMAIL = /^[^\s@<>"',;:\\()[\]]{1,64}@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;
const LINK_TTL_MS = 15 * 60_000;
const SESSION_TTL_SEC = 30 * 24 * 3600;
const CODE_TTL_MS = 10 * 60_000;
const CODE = /^\d{6}$/;
const sha = (t) => createHash('sha256').update(t).digest();

// codes: one-time sign-in codes by email (AUTH_CODE_ENABLED). Off, request({method:'code'}) still sends a link and nothing else changes.
export function createAuthService({ store, limiterStore, mailer, linkFor, masterKey, now = () => Date.now(), limits = {}, limitsFor, codes = false }) {
    const L = { perEmailPerHour: 5, perIpPerHour: 20, perAppPerDay: 200, codeTriesPerCode: 5, codeFailsPerIpPerHour: 30, codeFailsPerAddressPer6h: 10, ...limits };
    const key = (appId) => deriveAppKey(masterKey, appId);
    const hour = () => Math.floor(now() / 3_600_000);
    const day = () => new Date(now()).toISOString().slice(0, 10);

    // A code is bound to the app and the address, and stored only as a keyed hash: six digits are guessable from a plain hash.
    const codeHash = (appId, e, code) => createHmac('sha256', deriveAppKey(masterKey, appId, 'vibe-enduser-code-v1')).update(`code\0${appId}\0${e}\0${code}`).digest();
    const normEmail = (email) => { const e = typeof email === 'string' ? email.trim().toLowerCase() : ''; return e.length > 254 || !EMAIL.test(e) ? null : e; };

    async function startSession(appId, email) {
        const userId = await store.upsertUser({ appId, email });
        const jti = randomUUID();
        await store.createSession({ jti, appId, userId, expiresAt: now() + SESSION_TTL_SEC * 1000 });
        return { ok: true, token: signToken({ key: key(appId), appId, sub: userId, jti, ttlSec: SESSION_TTL_SEC, now: now() }), user: { id: userId, email } };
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
            if (codes && method === 'code') { // the same email, hourly, per-address and daily caps as a link: asking for a code cannot be used to get around them
                const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
                try {
                    await store.addCode({ codeHash: codeHash(appId, e, code), appId, email: e, expiresAt: now() + CODE_TTL_MS });
                    await mailer.sendCode({ to: e, appId, code });
                } catch { return { ok: false, reason: 'send_failed' }; }
                return { ok: true };
            }
            const token = randomBytes(32).toString('base64url');
            try {
                await store.addLink({ tokenHash: sha(token), appId, email: e, expiresAt: now() + LINK_TTL_MS });
                await mailer.send({ to: e, appId, link: await linkFor(appId, token) });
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
            return { ok: true, user: { id: s.userId, email: s.email } };
        },

        async signOut({ appId, token }) {
            const v = verifyToken({ key: key(appId), appId, token, now: now() });
            if (!v.ok) return { ok: false, reason: v.reason };
            await store.revokeSession({ jti: v.claims.jti, appId, now: now() });
            return { ok: true };
        },
    };

    if (codes) {
        // Checks a code the person typed. Wrong, expired, used and never-issued codes all answer the same 'invalid_code'. Only FAILED tries count, and
        // they are counted before the comparison (so parallel guesses cannot exceed a cap) and handed back when the code turns out right:
        //   5 per issued code (then that code is dead), 10 per address per 6 hours across codes, 30 per IP per hour across addresses.
        // At most about 40 guesses a day against one address, against 10^6 possible codes.
        svc.consumeCode = async ({ appId, email, code, ip }) => {
            const e = normEmail(email);
            if (!e || typeof code !== 'string' || !CODE.test(code)) return { ok: false, reason: 'invalid_code' };
            const keys = [];
            try {
                const active = await store.activeCode({ appId, email: e, now: now() });
                if (!active) return { ok: false, reason: 'invalid_code' };
                const count = async (k, ttl) => { keys.push([k, ttl]); return limiterStore.incr(k, ttl); };
                if ((await count(`authcodeip:${appId}:${ip}:${hour()}`, 7200)) > L.codeFailsPerIpPerHour) return { ok: false, reason: 'rate_limited' };
                if ((await count(`authcodeaddr:${appId}:${e}:${Math.floor(now() / 21_600_000)}`, 43_200)) > L.codeFailsPerAddressPer6h) return { ok: false, reason: 'too_many_attempts' };
                if ((await count(`authcode:${appId}:${e}:${active.expiresAt}`, 1800)) > L.codeTriesPerCode) {
                    await store.burnCodes({ appId, email: e, now: now() });
                    return { ok: false, reason: 'too_many_attempts' };
                }
            } catch { return { ok: false, reason: 'unavailable' }; }
            const ok = await store.consumeCode({ codeHash: codeHash(appId, e, code), appId, email: e, now: now() });
            if (!ok) return { ok: false, reason: 'invalid_code' };
            for (const [k, ttl] of keys) await limiterStore.add(k, -1, ttl).catch(() => {}); // a right code is not a failed try
            return startSession(appId, e);
        };
    }
    return svc;
}
