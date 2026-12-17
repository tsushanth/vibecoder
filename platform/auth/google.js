// "Continue with Google" for end users of generated apps. Off unless GOOGLE_AUTH_ENABLED is exactly "true" (then the routes answer 404).
//   GET /<app>/auth/google/start?return=<https url on the app's own origin>  -> 302 to Google (scope openid email, PKCE S256)
//   GET /auth/google/callback?code&state                                      -> 302 back to the return url with ?vibe_login=<one-time token>
// One shared OAuth client and ONE fixed redirect URI for every app. The state carries the app, the return url, the OIDC nonce and the
// PKCE verifier, sealed with AES-256-GCM under a key derived from VIBE_MASTER_KEY: it cannot be read (so the verifier stays secret even
// though the state travels through the browser) or changed, and it expires after 10 minutes. After Google answers, the person is signed
// in through the magic-link machinery: a one-time login link (2 minutes) is stored for (app, email) and the SDK's existing
// ?vibe_login consume path trades it for a session. Errors go back to the app as ?vibe_login_error=<code>; tokens are never echoed or logged.
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';

export const GOOGLE_START = /^\/([a-z0-9][a-z0-9-]{0,62})\/auth\/google\/start$/;
export const GOOGLE_CALLBACK_PATH = '/auth/google/callback';
export const GOOGLE_REDIRECT_URI = 'https://vibe-proxy.vibebuild.cc/auth/google/callback';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
const STATE_TTL_MS = 10 * 60_000;
const LINK_TTL_MS = 2 * 60_000;
const MAX_RETURN = 2048;
const EMAIL = /^[^\s@<>"',;:\\()[\]]{1,64}@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;
const LOGIN_PARAMS = ['vibe_login', 'vibe_login_error'];
const b64u = (b) => Buffer.from(b).toString('base64url');
const sha = (t) => createHash('sha256').update(t).digest();

const page = (text) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sign-in</title><style>body{font:16px system-ui,sans-serif;max-width:28rem;margin:4rem auto;padding:0 1rem;color:#222}</style></head><body><p>${text}</p></body></html>`;
const HTML = { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'", 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' };

export function stateKey(masterKeyHex) {
    if (typeof masterKeyHex !== 'string' || !/^[0-9a-f]{64}$/i.test(masterKeyHex)) throw new Error('master key must be 64 hex characters');
    return Buffer.from(hkdfSync('sha256', Buffer.from(masterKeyHex, 'hex'), Buffer.from('vibe-google'), Buffer.from('vibe-google-oauth-state-v1'), 32));
}
export function sealState(key, obj) {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', key, iv);
    const body = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
    return b64u(Buffer.concat([iv, c.getAuthTag(), body]));
}
export function openState(key, s) {
    if (typeof s !== 'string' || s.length < 40 || s.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(s)) return null;
    try {
        const raw = Buffer.from(s, 'base64url');
        const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
        d.setAuthTag(raw.subarray(12, 28));
        const v = JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8'));
        return v && typeof v === 'object' ? v : null;
    } catch { return null; }
}

/** The return url, normalised, when it is https on the app's own origin (<app>.<base> or one of its domains); otherwise null. */
export function allowedReturn(ret, appId, app, baseDomain) {
    if (typeof ret !== 'string' || !ret || ret.length > MAX_RETURN) return null;
    let u; try { u = new URL(ret); } catch { return null; }
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (u.hostname !== `${appId}.${baseDomain}` && !(app.domains || []).includes(u.hostname)) return null;
    for (const p of LOGIN_PARAMS) u.searchParams.delete(p);
    return u.toString();
}
// adds one param, keeping the rest of the query and the hash
const withParam = (ret, name, value) => { const u = new URL(ret); u.searchParams.set(name, value); return u.toString(); };
function decodeJwtPayload(t) {
    if (typeof t !== 'string' || t.length > 8192) return null;
    const parts = t.split('.');
    if (parts.length !== 3) return null;
    try { const v = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); return v && typeof v === 'object' ? v : null; } catch { return null; }
}
/** The verified email from Google's id_token claims, or null. The token came straight from Google's token endpoint over TLS, so per
 *  OIDC Core 3.1.3.7 the claims are checked and the signature is not. */
export function checkIdClaims(c, { clientId, nonce, nowSec }) {
    if (!c || !ISSUERS.has(c.iss)) return null;
    const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
    if (!aud.includes(clientId) || (aud.length > 1 && c.azp !== clientId)) return null;
    if (typeof c.exp !== 'number' || c.exp <= nowSec) return null;
    if (typeof c.nonce !== 'string' || c.nonce !== nonce) return null;
    if (c.email_verified !== true && c.email_verified !== 'true') return null;
    const e = typeof c.email === 'string' ? c.email.trim().toLowerCase() : '';
    return e.length <= 254 && EMAIL.test(e) ? e : null;
}

export function createGoogleAuth({ enabled, clientId, clientSecret, masterKey, appStore, authStore, limiterStore, baseDomain, fetchImpl = globalThis.fetch, now = () => Date.now(), redirectUri = GOOGLE_REDIRECT_URI, limits = {} }) {
    const L = { startsPerIpPerHour: 30, callbacksPerIpPerHour: 30, ...limits };
    const key = enabled ? stateKey(masterKey) : null;
    const hour = () => Math.floor(now() / 3_600_000);

    return {
        async handle(req, url, ip) {
            const sm = GOOGLE_START.exec(url.pathname);
            const isCb = url.pathname === GOOGLE_CALLBACK_PATH;
            if (!sm && !isCb) return null;
            const op = sm ? 'start' : 'callback';
            let appId = sm ? sm[1] : '-';
            const out = (status, body, headers = {}) => ({ appId, route: `auth/google/${op}`, status, headers, body });
            const json = (status, obj) => out(status, JSON.stringify(obj), { 'content-type': 'application/json' });
            const html = (status, text) => out(status, page(text), HTML);
            const go = (location) => out(302, '', { location, 'referrer-policy': 'no-referrer' });
            if (!enabled) return json(404, { error: 'not_found' });
            if (req.method !== 'GET') return json(405, { error: 'method_not_allowed' });

            if (op === 'start') {
                let n; try { n = await limiterStore.incr(`gauthstart:${ip}:${hour()}`, 7200); } catch { return html(503, 'Sign-in is not available right now. Try again soon.'); }
                if (n > L.startsPerIpPerHour) return html(429, 'Too many sign-in attempts. Wait a while and try again.');
                const app = await appStore.get(appId);
                if (!app) return json(404, { error: 'unknown_app' });
                const ret = allowedReturn(url.searchParams.get('return'), appId, app, baseDomain);
                if (!ret) return html(400, 'This sign-in link is not valid. Go back to the app and try again.');
                if (!app.enabled) return go(withParam(ret, 'vibe_login_error', 'app_disabled'));
                const nonce = b64u(randomBytes(16));
                const verifier = b64u(randomBytes(32));
                const state = sealState(key, { a: appId, r: ret, n: nonce, v: verifier, e: now() + STATE_TTL_MS });
                const q = new URLSearchParams({
                    client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: 'openid email', prompt: 'select_account',
                    state, nonce, code_challenge: b64u(sha(verifier)), code_challenge_method: 'S256',
                });
                return go(`${AUTH_URL}?${q}`);
            }

            // callback: nothing redirects anywhere until the state is proven ours, so the return url is one we checked at start
            const st = openState(key, url.searchParams.get('state'));
            if (!st || typeof st.a !== 'string' || typeof st.r !== 'string' || typeof st.n !== 'string' || typeof st.v !== 'string' || typeof st.e !== 'number' || !GOOGLE_START.test(`/${st.a}/auth/google/start`)) {
                return html(400, 'This sign-in link is not valid. Go back to the app and try again.');
            }
            appId = st.a;
            const app = await appStore.get(appId);
            const ret = app ? allowedReturn(st.r, appId, app, baseDomain) : null; // re-checked: a domain may have been removed since
            if (!ret) return html(400, 'This sign-in link is not valid. Go back to the app and try again.');
            const back = (code) => go(withParam(ret, 'vibe_login_error', code));
            let n; try { n = await limiterStore.incr(`gauthcb:${ip}:${hour()}`, 7200); } catch { return back('unavailable'); }
            if (n > L.callbacksPerIpPerHour) return back('rate_limited');
            if (st.e <= now()) return back('expired');
            if (!app.enabled) return back('app_disabled');
            const gerr = url.searchParams.get('error');
            if (gerr) return back(gerr === 'access_denied' ? 'cancelled' : 'google_failed');
            const code = url.searchParams.get('code');
            if (!code || code.length > 2048) return back('google_failed');

            let tok;
            try {
                const r = await fetchImpl(TOKEN_URL, {
                    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
                    body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code', code_verifier: st.v }).toString(),
                    signal: AbortSignal.timeout(10_000),
                });
                if (!r.ok) return back('google_failed');
                tok = await r.json();
            } catch { return back('google_failed'); }
            const claims = decodeJwtPayload(tok?.id_token);
            if (claims && claims.email_verified !== true && claims.email_verified !== 'true' && ISSUERS.has(claims.iss) && claims.nonce === st.n) return back('email_not_verified');
            const email = checkIdClaims(claims, { clientId, nonce: st.n, nowSec: Math.floor(now() / 1000) });
            if (!email) return back('google_failed');

            const token = randomBytes(32).toString('base64url');
            try { await authStore.addLink({ tokenHash: sha(token), appId, email, expiresAt: now() + LINK_TTL_MS }); } catch { return back('unavailable'); }
            return go(withParam(ret, 'vibe_login', token));
        },
    };
}
