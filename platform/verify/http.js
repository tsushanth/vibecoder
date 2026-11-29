// HTTP mapping for vibe.verify. `handle` answers null for any path that is not a verify route, and for every path while the feature is off,
// so the proxy mounts it like notify and an off feature is indistinguishable from a route that never existed.
//   POST /<app>/verify/email    JSON {address}                       -> {verdict, reason}
//   POST /<app>/verify/find     JSON {business, country, website?}  -> {address, source_url, verdict, reason}   (Bearer session required)
//   POST /<app>/verify/report   JSON {address, outcome}             -> {ok:true}   (bounce feedback)
// Same origin rules as the other app routes (the app's own host or its custom domains). Errors are short codes; a 429 also carries a
// plain sentence in `message`. Nothing that was sent (address, business) is ever echoed back in an error.
export const VERIFY_OPS = ['email', 'find', 'report'];
export const VERIFY_ROUTE = new RegExp(`^/([a-z0-9][a-z0-9-]{0,62})/verify/(${VERIFY_OPS.join('|')})$`);
const MAX_BODY = 4_000;
const STATUS = {
    invalid_input: 400, unauthorized: 401, creator_not_verified: 403, app_disabled: 403, unknown_app: 404,
    verify_rate_limited_ip: 429, verify_rate_limited_user: 429, verify_request_cap: 429, find_daily_cap: 429, find_monthly_quota: 429, verify_monthly_quota: 429,
    unavailable: 503,
};

function originAllowed(origin, appId, app, baseDomain) {
    let u; try { u = new URL(origin); } catch { return false; }
    return u.protocol === 'https:' && (u.hostname === `${appId}.${baseDomain}` || (app.domains || []).includes(u.hostname));
}

async function readJsonObject(req, max) {
    let size = 0; const chunks = [];
    for await (const c of req) {
        size += c.length;
        if (size > 4 * max) { req.destroy(); return { error: 413 }; }
        if (size <= max) chunks.push(c);
    }
    if (size > max) return { error: 413 };
    try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'); return v && typeof v === 'object' && !Array.isArray(v) ? { value: v } : { error: 400 }; } catch { return { error: 400 }; }
}

export function createVerifyHttp({ svc, auth, appStore, limiter, baseDomain }) {
    return {
        async handle(req, url, ip) {
            const m = VERIFY_ROUTE.exec(url.pathname);
            if (!m) return null;
            const [, appId, op] = m;
            const out = (status, body, headers = {}) => ({ appId, op, status, headers, body: JSON.stringify(body) });
            const json = (status, obj, headers = {}) => out(status, obj, { 'content-type': 'application/json', ...headers });
            if (!svc) return null;   // feature off: the path is not a route at all (the proxy answers its ordinary 404, meters nothing, touches no table)
            const app = await appStore.get(appId);
            if (!app) return json(404, { error: 'unknown_app' });
            const origin = req.headers.origin;
            const okOrigin = origin ? originAllowed(origin, appId, app, baseDomain) : true;
            const cors = origin && okOrigin ? { 'access-control-allow-origin': origin, vary: 'Origin' } : {};
            if (req.method === 'OPTIONS') {
                if (!origin || !okOrigin) return json(403, { error: 'origin_not_allowed' });
                return out(204, '', { ...cors, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type, authorization', 'access-control-max-age': '600' });
            }
            if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' }, cors);
            if (!okOrigin) return json(403, { error: 'origin_not_allowed' });
            if (!app.enabled) return json(403, { error: 'app_disabled' }, cors);
            // The platform's existing guard first: per-address and per-app windows, daily call cap and the per-app kill switch.
            const gate = await limiter.check({ appId, ip });
            if (!gate.ok) return json(gate.reason === 'app_disabled' ? 403 : 429, { error: gate.reason }, { ...cors, ...(gate.retryAfterSec ? { 'retry-after': String(gate.retryAfterSec) } : {}) });
            const body = await readJsonObject(req, MAX_BODY);
            if (body.error) return json(body.error, { error: body.error === 413 ? 'request_too_large' : 'bad_json' }, cors);
            // The end user is only ever the one the session proves. A user id in the body is ignored.
            let userId = null;
            const bearer = /^Bearer (\S+)$/.exec(String(req.headers.authorization || ''))?.[1];
            if (bearer && auth) {
                const session = await auth.verifySession({ appId, token: bearer });
                if (!session.ok) return json(401, { error: 'unauthorized' }, cors);
                userId = session.user.id;
            }
            const v = body.value;
            let r;
            if (op === 'email') r = await svc.email({ appId, userId, ip, address: v.address });
            else if (op === 'find') r = await svc.find({ appId, userId, ip, input: { business: v.business, country: v.country, website: v.website } });
            else r = await svc.report({ appId, userId, ip, address: v.address, outcome: v.outcome });
            if (r.ok) return json(200, r.body, cors);
            const extra = { ...cors, ...(r.retryAfterSec ? { 'retry-after': String(r.retryAfterSec) } : {}) };
            return json(STATUS[r.reason] ?? 500, { error: r.reason, ...(r.message ? { message: r.message } : {}), ...(r.detail ? { detail: r.detail } : {}) }, extra);
        },
    };
}
