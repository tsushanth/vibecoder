// vibe.ai: lets a generated app call a platform-chosen model with no key. The platform key, model choice,
// size caps and spend are controlled here; the app only supplies messages.
import { REFUSAL_FALLBACK_MODEL, sharedRefusals } from './refusal.js';
import { callSteps, stepCostMicros, upstreamSteps } from './upstream.js';
const DEFAULTS = {
    baseUrl: 'https://openrouter.ai/api/v1',
    models: ['openai/gpt-5.6-luna'],
    defaultModel: 'openai/gpt-5.6-luna',
    // Answers only while the chosen model is refused for the whole account (refusal.js); '' turns it off.
    refusalFallbackModel: REFUSAL_FALLBACK_MODEL,
    maxOutputTokens: 800,
    maxInputChars: 8000,
    maxMessages: 20,
    timeoutMs: 30_000,
    minChargeMicros: 200, // charged when the provider reports no cost, so the cap still binds
};
const ROLES = new Set(['system', 'user', 'assistant']);
const DENY_STATUS = { app_disabled: 403, limiter_unavailable: 503, bad_request: 400 };
const json = { 'content-type': 'application/json' };
// The day's AI money is used up (the app's own cap, its maker's budget across all their apps, or the platform backstop). The app gets
// one clear error it can show; the SDK translates `message` for the visitor (sdk/vibe.js). `reason` says which cap it was.
const AI_LIMIT_REASONS = new Set(['spend_cap', 'maker_ai_cap', 'platform_ai_cap']);
export const AI_LIMIT_MESSAGE = 'AI limit reached for today, resets at 00:00 UTC';
const nextUtcMidnight = (ms) => new Date(Math.floor(ms / 86_400_000) * 86_400_000 + 86_400_000).toISOString();
const out = (status, obj, headers = {}) => ({ status, headers: { ...json, ...headers }, body: JSON.stringify(obj) });
const fail = (status, error) => out(status, { error });

export async function aiChat({ req, appId, ip, apiKey, directKey = null, fetchImpl, limiter, meter, config = {}, refusals = sharedRefusals, log = () => {} }) {
    const cfg = { ...DEFAULTS, ...config };
    const t0 = meter.now();
    const done = async (res, outcome, requestBytes = 0) => {
        await meter.record({ appId, connector: 'ai', status: res.status, outcome, requestBytes, responseBytes: res.body.length, ms: meter.now() - t0 });
        return res;
    };
    const msgs = req?.messages;
    if (!Array.isArray(msgs) || !msgs.length || msgs.length > cfg.maxMessages || msgs.some((m) => !m || !ROLES.has(m.role) || typeof m.content !== 'string')) return done(fail(400, 'bad_request'), 'bad_request');
    const chars = msgs.reduce((n, m) => n + m.content.length, 0);
    if (chars > cfg.maxInputChars) return done(fail(413, 'request_too_large'), 'request_too_large', chars);
    if (!apiKey) return done(fail(503, 'ai_unavailable'), 'ai_unavailable', chars);

    const chk = await limiter.check({ appId, ip });
    if (!chk.ok) {
        const status = DENY_STATUS[chk.reason] || 429;
        const body = AI_LIMIT_REASONS.has(chk.reason)
            ? { error: 'ai_limit_reached', reason: chk.reason, message: AI_LIMIT_MESSAGE, resetsAt: nextUtcMidnight(meter.now()) }
            : { error: chk.reason };
        return done(out(status, body, chk.retryAfterSec > 0 ? { 'retry-after': String(chk.retryAfterSec) } : {}), chk.reason, chars);
    }

    const model = cfg.models.includes(req.model) ? req.model : cfg.defaultModel;
    const maxTokens = Math.min(Number.isFinite(req.maxTokens) && req.maxTokens > 0 ? Math.floor(req.maxTokens) : cfg.maxOutputTokens, cfg.maxOutputTokens);
    const temperature = Math.min(Math.max(Number.isFinite(req.temperature) ? req.temperature : 0.7, 0), 1.2);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), cfg.timeoutMs);
    try {
        // OpenRouter model -> the same model direct from OpenAI (when directKey is set) -> the refusal fallback (upstream.js)
        const steps = upstreamSteps({ model, fallback: cfg.refusalFallbackModel, baseUrl: cfg.baseUrl, apiKey, directKey });
        const body = { messages: msgs.map((x) => ({ role: x.role, content: x.content })), maxTokens, temperature };
        const { res, raw, step } = await callSteps({ steps, body, fetchImpl, signal: ctrl.signal, refusals, log, connector: 'ai' });
        if (!step || !res.ok) return done(fail(502, 'upstream_error'), 'upstream_error', chars);
        let j;
        try { j = JSON.parse(raw); } catch { return done(fail(502, 'upstream_error'), 'upstream_error', chars); }
        const cost = stepCostMicros(step, j);
        const micros = Number.isFinite(cost) ? cost : cfg.minChargeMicros;
        await limiter.recordSpend({ appId, micros });
        // Which route and model answered and what it cost, so luna, luna direct and the fallback can be compared (no messages are logged).
        log(JSON.stringify({ ts: new Date().toISOString(), event: 'ai_served', connector: 'ai', appId, route: step.route, model: step.id, fallback: step.id !== model, costMicros: micros, promptTokens: j?.usage?.prompt_tokens ?? 0, completionTokens: j?.usage?.completion_tokens ?? 0 }));
        const text = j?.choices?.[0]?.message?.content;
        if (!text) return done(fail(502, 'empty_reply'), 'empty_reply', chars);
        return done(out(200, { text, usage: { promptTokens: j.usage?.prompt_tokens ?? 0, completionTokens: j.usage?.completion_tokens ?? 0 } }), 'ok', chars);
    } catch (e) {
        return e?.name === 'AbortError' ? done(fail(504, 'upstream_timeout'), 'upstream_timeout', chars) : done(fail(502, 'upstream_error'), 'upstream_error', chars);
    } finally {
        clearTimeout(timer);
    }
}
