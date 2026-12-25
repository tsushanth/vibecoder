// vibe.ai: lets a generated app call a platform-chosen model with no key. The platform key, model choice,
// size caps and spend are controlled here; the app only supplies messages.
import { isAccountRefusal, modelChain, REFUSAL_FALLBACK_MODEL, sharedRefusals } from './refusal.js';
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

export async function aiChat({ req, appId, ip, apiKey, fetchImpl, limiter, meter, config = {}, refusals = sharedRefusals, log = () => {} }) {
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
        let res; let raw; let served = null;
        for (const m of modelChain(model, cfg.refusalFallbackModel)) {
            if (refusals.skipped(m)) continue;
            res = await fetchImpl(`${cfg.baseUrl}/chat/completions`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ model: m, messages: msgs.map((x) => ({ role: x.role, content: x.content })), max_tokens: maxTokens, temperature, usage: { include: true } }),
                redirect: 'manual',
                signal: ctrl.signal,
            });
            raw = await res.text();
            if (!res.ok && isAccountRefusal(res.status, raw)) {
                refusals.refuse(m);
                log(JSON.stringify({ ts: new Date().toISOString(), event: 'ai_model_refused', connector: 'ai', model: m, skipMin: 60 }));
                continue;
            }
            if (res.ok && refusals.accept(m)) log(JSON.stringify({ ts: new Date().toISOString(), event: 'ai_model_back', connector: 'ai', model: m }));
            served = m;
            break;
        }
        if (!served || !res.ok) return done(fail(502, 'upstream_error'), 'upstream_error', chars);
        let j;
        try { j = JSON.parse(raw); } catch { return done(fail(502, 'upstream_error'), 'upstream_error', chars); }
        const cost = Number(j?.usage?.cost);
        const micros = Number.isFinite(cost) && cost > 0 ? Math.round(cost * 1e6) : cfg.minChargeMicros;
        await limiter.recordSpend({ appId, micros });
        // Which model answered and what it cost, so luna and the fallback can be compared (no messages are logged).
        log(JSON.stringify({ ts: new Date().toISOString(), event: 'ai_served', connector: 'ai', appId, model: served, fallback: served !== model, costMicros: micros, promptTokens: j?.usage?.prompt_tokens ?? 0, completionTokens: j?.usage?.completion_tokens ?? 0 }));
        const text = j?.choices?.[0]?.message?.content;
        if (!text) return done(fail(502, 'empty_reply'), 'empty_reply', chars);
        return done(out(200, { text, usage: { promptTokens: j.usage?.prompt_tokens ?? 0, completionTokens: j.usage?.completion_tokens ?? 0 } }), 'ok', chars);
    } catch (e) {
        return e?.name === 'AbortError' ? done(fail(504, 'upstream_timeout'), 'upstream_timeout', chars) : done(fail(502, 'upstream_error'), 'upstream_error', chars);
    } finally {
        clearTimeout(timer);
    }
}
