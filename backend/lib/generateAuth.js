// Who may start a build as a given userId. POST /api/projects/generate used to trust the userId in the body, so anyone who knew
// a user id could start builds as that user. This gate is rolled out in three steps behind GENERATE_AUTH_MODE:
//   off      nothing happens (no lookup, no counting)
//   report   (default) behaviour is unchanged for every request; each request is classified and counted, without PII
//   enforce  401 unless the caller proves the user: a valid access token for the SAME user, or a valid internal signature
// See docs/security-generate-auth.md.
import { lookupUser } from './verifiedUser.js';
import { checkInternalAuth } from './internalAuth.js';
import { isEstablished, costGuard } from './costGuard.js';
import { sourceFromRequest } from './appEvents.js';

export const MODES = ['off', 'report', 'enforce'];
let warnedBadMode = false;

/** Unset or unrecognised -> 'report' (never silently 'enforce' or 'off'). */
export function generateAuthMode(env = process.env) {
    const raw = String(env.GENERATE_AUTH_MODE ?? '').trim().toLowerCase();
    if (!raw) return 'report';
    if (MODES.includes(raw)) return raw;
    if (!warnedBadMode) { warnedBadMode = true; console.warn('[generate-auth] unknown GENERATE_AUTH_MODE, using report'); }
    return 'report';
}

// Outcomes, in the order they are decided. would_block is what enforce mode would refuse.
export const OUTCOMES = {
    internal_ok: { allow: true },        // valid internal signature for this user id
    token_match: { allow: true },        // valid token, same user as the body
    token_mismatch: { allow: false },    // valid token for a different user (or no usable body userId)
    token_invalid: { allow: false },     // a bearer token was sent but it does not verify (expired, forged, another audience)
    auth_unavailable: { allow: false },  // a bearer token was sent but the sign-in service could not be asked (retryable: 503, not 401)
    no_token: { allow: false },          // no bearer token at all
};

const VERSION = /^\d{1,4}(\.\d{1,4}){0,3}$/;
const PLATFORMS = new Set(['web', 'android', 'ios', 'api']);

/** The app version the client claims (digits and dots only), or null. A claim, not proof. */
export function clientVersion(req) {
    const v = String(req?.headers?.['x-app-version'] ?? '').trim();
    return /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v) ? v : null;
}

/** Labels that are safe to store: bounded sets only. Client-supplied, so they describe what the caller claims, not proof. */
export function labelsFor(req) {
    const h = String(req?.headers?.['x-platform'] ?? '').trim().toLowerCase();
    const platform = PLATFORMS.has(h) ? h : sourceFromRequest(req);
    const v = String(req?.headers?.['x-app-version'] ?? '').trim();
    const version = !v ? 'none' : VERSION.test(v) ? v : 'invalid';
    return { platform: PLATFORMS.has(platform) ? platform : 'api', version };
}

/** The lookup, whichever way a caller supplies it (tests inject `verifyUser` returning an id or null; production uses lookupUser). */
async function lookupFor(req, { lookup, verifyUser }) {
    if (lookup) return lookup(req);
    if (verifyUser) { const v = await verifyUser(req); return v ? { state: 'ok', user: typeof v === 'string' ? { id: v } : v } : { state: 'invalid' }; }
    return lookupUser(req);
}

/**
 * Classifies one request. Never reads the token or user id into the stats.
 * @returns {Promise<{outcome:string, allow:boolean, forgedInternal:boolean, platform:string, version:string, user?:object}>}
 */
export async function classifyGenerateRequest(req, userId, { verifyUser, lookup, internal = checkInternalAuth } = {}) {
    const labels = labelsFor(req);
    const internalState = internal(req, userId);
    const forgedInternal = internalState === 'invalid';
    if (internalState === 'valid') return { outcome: 'internal_ok', allow: true, forgedInternal, ...labels };
    const hasBearer = /^Bearer\s+\S/i.test(String(req?.headers?.authorization || ''));
    if (!hasBearer) return { outcome: 'no_token', allow: false, forgedInternal, ...labels };
    const r = await lookupFor(req, { lookup, verifyUser });
    let outcome = 'token_invalid';
    if (r.state === 'unavailable') outcome = 'auth_unavailable';
    else if (r.state === 'ok') outcome = typeof userId === 'string' && userId && r.user.id === userId ? 'token_match' : 'token_mismatch';
    return { outcome, allow: OUTCOMES[outcome].allow, forgedInternal, ...labels, ...(outcome === 'token_match' && { user: r.user }) };
}

/**
 * In-memory counters (per process: they reset on restart and each machine has its own) plus a log line at most once a minute per
 * outcome class. Stores only outcome, platform and version counts.
 */
export function createGenerateAuthStats({ now = () => Date.now(), log = console.log, maxVersions = 40, logEveryMs = 60_000 } = {}) {
    let since = now();
    const counts = new Map();         // `${outcome}|${platform}|${version}` -> n
    const versions = new Set();
    const lastLog = new Map();        // outcome -> { at, pending }
    let forgedInternal = 0;

    function record(mode, c) {
        let version = c.version;
        if (version !== 'none' && version !== 'invalid' && !versions.has(version)) {
            if (versions.size >= maxVersions) version = 'other'; else versions.add(version);
        }
        const key = `${c.outcome}|${c.platform}|${version}`;
        counts.set(key, (counts.get(key) || 0) + 1);
        if (c.forgedInternal) forgedInternal += 1;
        const st = lastLog.get(c.outcome) || { at: -Infinity, pending: 0 };
        st.pending += 1;
        if (now() - st.at >= logEveryMs) {
            const wouldBlock = !OUTCOMES[c.outcome].allow;
            try { log(`[generate-auth] mode=${mode} class=${c.outcome} would_block=${wouldBlock} platform=${c.platform} version=${version} count_since_last_log=${st.pending}`); } catch { /* logging never breaks a request */ }
            st.at = now(); st.pending = 0;
        }
        lastLog.set(c.outcome, st);
    }

    function snapshot() {
        const totals = {}; const byPlatform = {}; const byVersion = {}; const rows = [];
        let wouldBlock = 0; let total = 0;
        for (const [key, n] of counts) {
            const [outcome, platform, version] = key.split('|');
            rows.push({ outcome, platform, version, count: n });
            totals[outcome] = (totals[outcome] || 0) + n;
            (byPlatform[platform] ||= {})[outcome] = (byPlatform[platform][outcome] || 0) + n;
            (byVersion[version] ||= {})[outcome] = (byVersion[version][outcome] || 0) + n;
            total += n; if (!OUTCOMES[outcome].allow) wouldBlock += n;
        }
        rows.sort((a, b) => b.count - a.count);
        return { since: new Date(since).toISOString(), total, wouldBlock, forgedInternalHeader: forgedInternal, totals, byPlatform, byVersion, rows };
    }

    function reset() { counts.clear(); versions.clear(); lastLog.clear(); forgedInternal = 0; since = now(); }
    return { record, snapshot, reset };
}

export const generateAuthStats = createGenerateAuthStats();

// The persisted name of a blocked outcome (lib/costDecisions.js).
const DECISION = { no_token: 'auth_required', token_invalid: 'auth_required', token_mismatch: 'identity_mismatch', auth_unavailable: 'auth_unavailable' };

/** Sends the refusal for a blocked outcome. 401 = prove who you are (sign in again); 403 = you proved someone else; 503 = we could not check. */
export function sendAuthRefusal(res, outcome) {
    if (outcome === 'token_mismatch') return res.status(403).json({ error: 'You can only build as the account you are signed in with.', code: 'identity_mismatch' });
    if (outcome === 'auth_unavailable') { res.set('Retry-After', '5'); return res.status(503).json({ error: 'We could not check your sign-in just now. Please try again in a moment.', code: 'auth_unavailable' }); }
    return res.status(401).json({ error: 'Sign in again to start a build.', code: 'auth_required', reason: outcome });
}

/** True when the request carries a valid internal signature for this user id (our own bot). Judged once per request, in every mode. */
export function isInternalRequest(req, userId) { return checkInternalAuth(req, userId) === 'valid'; }

// The timer is cleared once the race is decided, so a fast lookup leaves nothing pending (a test process can exit at once).
const withTimeout = (p, ms) => { let t; return Promise.race([p, new Promise((r) => { t = setTimeout(r, ms, null); })]).finally(() => clearTimeout(t)); };

/**
 * The identity gate. Call at the top of the generate handler (AFTER the per-address precheck, so junk tokens cost no lookup).
 * Returns { done: true } when it has already answered (401/403/503: the route must return), else { userId, verified, internal, established }.
 * In enforce mode userId is ONLY an id proven by the access token or a valid internal signature, never an unproven body value.
 * In report/off mode userId is the body id as before and `verified` is false, EXCEPT that the token is still looked up (report: bounded to
 * 2 s, never fails the request) so `established` and the would-block counters are real. `internal` is judged in every mode.
 */
export async function resolveGenerateIdentity(req, res, bodyUserId, { env = process.env, stats = generateAuthStats, ...deps } = {}) {
    const mode = generateAuthMode(env);
    const internalNow = isInternalRequest(req, bodyUserId);
    if (mode === 'off') return { userId: bodyUserId, verified: false, proved: internalNow, internal: internalNow, established: false };
    if (mode === 'report') {
        let c = null;
        try { c = await withTimeout(classifyGenerateRequest(req, bodyUserId, deps), 2000); } catch { c = null; }
        if (c) { try { stats.record(mode, c); if (!c.allow) costGuard.note('generate', `would_${DECISION[c.outcome]}`, 'report', req); } catch { /* counting never fails a request */ } }
        // `proved`: the token (or the bot's signature) really is this user, even though report mode does not REQUIRE it. Windows are keyed only on proved ids.
        const proved = Boolean(c && (c.outcome === 'token_match' || c.outcome === 'internal_ok')) || internalNow;
        return { userId: bodyUserId, verified: false, proved, internal: internalNow, established: Boolean(c?.user && isEstablished(c.user, env)), outcome: c?.outcome };
    }
    let c;
    try { c = await classifyGenerateRequest(req, bodyUserId, deps); } catch { c = { outcome: 'auth_unavailable', allow: false, forgedInternal: false, ...labelsFor(req) }; }
    stats.record(mode, c);
    if (!c.allow) { costGuard.note('generate', DECISION[c.outcome], 'enforce', req); sendAuthRefusal(res, c.outcome); return { done: true, outcome: c.outcome }; }
    return { userId: bodyUserId, verified: true, proved: true, internal: c.outcome === 'internal_ok', established: Boolean(c.user && isEstablished(c.user, env)), outcome: c.outcome };
}

/** Boolean form kept for callers that only need "did it answer": true when the 401/403/503 has been sent. */
export async function guardGenerate(req, res, userId, opts) {
    return Boolean((await resolveGenerateIdentity(req, res, userId, opts)).done);
}
