// The providers vibe.ai and vibe.ai.see try, in order (25 Dec 2026, owner Yes): the configured model on OpenRouter; then, for an openai/*
// model and only when OPENAI_DIRECT_API_KEY is set, the same model straight from OpenAI (api.openai.com, our own OpenAI account); then the
// refusal fallback (Claude Haiku 5.5 on OpenRouter). A step is left for the next one only when it is refused for the account (skipped for
// an hour, refusal.js) or, for the direct step, when it fails in any way (it is a backup route: Haiku still answers).
import { isAccountRefusal, modelChain } from './refusal.js';

export const OPENAI_DIRECT_BASE = 'https://api.openai.com/v1';
export const DIRECT_PREFIX = 'openai-direct/';

// OpenAI standard-tier list prices per million tokens (2026-12-25; the same figures OpenRouter lists for its OpenAI endpoint). OpenAI does
// not report a cost, so it is worked out from the tokens.
export const OPENAI_PRICES = {
    'gpt-5.6-luna': { in: 0.20, cachedIn: 0.02, out: 1.20, longFrom: 272000, longIn: 0.40, longCachedIn: 0.04, longOut: 1.80 },
};
export function openAiCostMicros(model, usage = {}) {
    const p = OPENAI_PRICES[model];
    if (!p) return 0;
    const prompt = usage.prompt_tokens || 0;
    const cached = Math.min(prompt, usage.prompt_tokens_details?.cached_tokens || 0);
    const out = usage.completion_tokens || 0;
    const long = prompt > p.longFrom;
    const [pin, pc, po] = long ? [p.longIn, p.longCachedIn, p.longOut] : [p.in, p.cachedIn, p.out];
    return Math.round((prompt - cached) * pin + cached * pc + out * po); // dollars per million tokens x tokens = micros
}

/** The steps to try. `id` is what refusals and logs use: OpenRouter ids as before, "openai-direct/<model>" for the direct step. */
export function upstreamSteps({ model, fallback, baseUrl, apiKey, directKey = null }) {
    const steps = [];
    for (const [i, m] of modelChain(model, fallback).entries()) {
        steps.push({ id: m, route: 'openrouter', url: `${baseUrl}/chat/completions`, key: apiKey, model: m });
        if (i === 0 && directKey && m.startsWith('openai/')) {
            const bare = m.slice('openai/'.length);
            steps.push({ id: `${DIRECT_PREFIX}${bare}`, route: 'openai', url: `${OPENAI_DIRECT_BASE}/chat/completions`, key: directKey, model: bare, direct: true });
        }
    }
    return steps;
}

// luna on OpenAI is a reasoning model: only the default temperature, max_completion_tokens, and low effort so short replies are not spent
// thinking. OpenRouter keeps the body it had.
export function stepBody(step, { messages, maxTokens, temperature }) {
    if (step.direct) return { model: step.model, messages, max_completion_tokens: maxTokens, reasoning_effort: 'low' };
    return { model: step.model, messages, max_tokens: maxTokens, temperature, usage: { include: true } };
}

/** Refused for the account, so skipped for an hour: OpenRouter's ToS refusal; for the direct key also a bad key or no credit left. */
export function stepRefused(step, status, raw) {
    if (isAccountRefusal(status, raw)) return true;
    return !!step.direct && (status === 401 || (status === 429 && /insufficient_quota/.test(String(raw || ''))));
}

/** The call's cost in micros, or NaN when the provider gave none (the caller books its minimum then). */
export function stepCostMicros(step, j) {
    if (step.direct) { const m = openAiCostMicros(step.model, j?.usage); return m > 0 ? m : NaN; }
    const cost = Number(j?.usage?.cost);
    return Number.isFinite(cost) && cost > 0 ? Math.round(cost * 1e6) : NaN;
}

/**
 * Runs the steps in order. Returns { res, raw, step } for the step that answered (res may be a non-2xx from a non-direct step, which
 * the caller handles as before), or { step: null } when every step was skipped or refused. A thrown AbortError (the caller's timeout)
 * propagates; any other error of the direct step moves on to the next step.
 */
export async function callSteps({ steps, body, fetchImpl, signal, refusals, log, connector, now = () => Date.now() }) {
    for (const step of steps) {
        if (refusals.skipped(step.id)) continue;
        let res; let raw;
        try {
            res = await fetchImpl(step.url, {
                method: 'POST',
                headers: { Authorization: `Bearer ${step.key}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(stepBody(step, body)),
                redirect: 'manual',
                signal,
            });
            raw = await res.text();
        } catch (e) {
            if (!step.direct || e?.name === 'AbortError') throw e;
            log(JSON.stringify({ ts: new Date(now()).toISOString(), event: 'ai_route_failed', connector, model: step.id, error: 'network' }));
            continue;
        }
        if (!res.ok && stepRefused(step, res.status, raw)) {
            refusals.refuse(step.id);
            log(JSON.stringify({ ts: new Date(now()).toISOString(), event: 'ai_model_refused', connector, model: step.id, status: res.status, skipMin: 60 }));
            continue;
        }
        if (!res.ok && step.direct) {
            log(JSON.stringify({ ts: new Date(now()).toISOString(), event: 'ai_route_failed', connector, model: step.id, status: res.status }));
            continue;
        }
        if (res.ok && refusals.accept(step.id)) log(JSON.stringify({ ts: new Date(now()).toISOString(), event: 'ai_model_back', connector, model: step.id }));
        return { res, raw, step };
    }
    return { step: null };
}
