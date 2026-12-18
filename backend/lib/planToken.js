// The outline a person confirmed on the web, carried back to the build by the browser instead of only by this machine's memory
// (lib/collabFlow.js createPlanMemory forgets it on a restart, a deploy, another machine or after 30 minutes).
// POST /plan signs the plan it returns; POST /generate uses a plan from the request body only when the signature matches the
// same person, the same words and the same plan. So a client can only send back an outline this server wrote for that request:
// it cannot add its own text after the prompt checks. HMAC-SHA256 with INTERNAL_SECRET (already set; no new secret), domain
// separated by the `vb-plan:v1` label. No secret, or a short one: no token, and the build goes on as before.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const PLAN_TOKEN_TTL_SECONDS = 24 * 60 * 60;
const MIN_SECRET_LENGTH = 16;

const secretFrom = (env) => (typeof env.INTERNAL_SECRET === 'string' && env.INTERNAL_SECRET.length >= MIN_SECRET_LENGTH ? env.INTERNAL_SECRET : null);
const promptHash = (prompt) => createHash('sha256').update(String(prompt ?? '').trim()).digest('hex');
const canonical = (plan) => JSON.stringify([plan.summary, plan.features, plan.style]);
const mac = (secret, exp, userId, prompt, plan) =>
    createHmac('sha256', secret).update(`vb-plan:v1:${exp}:${userId}:${promptHash(prompt)}:${canonical(plan)}`).digest('base64url');

/** `<exp>.<mac>` for a plan already normalized by the /plan route, or null (no secret, no user, no plan). */
export function signPlan({ userId, prompt, plan, now = Date.now(), env = process.env }) {
    const secret = secretFrom(env);
    if (!secret || typeof userId !== 'string' || !userId || !plan) return null;
    const exp = Math.floor(now / 1000) + PLAN_TOKEN_TTL_SECONDS;
    return `${exp}.${mac(secret, exp, userId, prompt, plan)}`;
}

/**
 * The plan from a /generate body when its token is this server's, for this person and these words, and not expired; else null.
 * `normalize` is the /plan route's own normalizer, so the plan is checked in the exact shape that was signed.
 */
export function readSignedPlan({ userId, prompt, plan, token, normalize, now = Date.now(), env = process.env }) {
    const secret = secretFrom(env);
    if (!secret || typeof userId !== 'string' || !userId || typeof token !== 'string' || token.length > 200) return null;
    const m = /^(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(token);
    if (!m) return null;
    const exp = Number(m[1]);
    if (exp * 1000 < now) return null;
    const clean = normalize(plan);
    if (!clean) return null;
    const want = Buffer.from(mac(secret, exp, userId, prompt, clean));
    const given = Buffer.from(m[2]);
    return want.length === given.length && timingSafeEqual(want, given) ? clean : null;
}
