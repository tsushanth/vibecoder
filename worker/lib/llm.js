// OpenRouter chat client: retries, reasoning-model token handling, cost and daily budget, per-model circuit breaker.
export class ProviderError extends Error {
    constructor(message, { retryable = false, status } = {}) {
        super(message);
        this.name = 'ProviderError';
        this.retryable = retryable;
        this.status = status;
    }
}
export class BudgetExceededError extends Error {
    constructor(message) { super(message); this.name = 'BudgetExceededError'; }
}

// A refusal of the whole account, not of one request: since 25 Dec 2026 ~08:19 UTC every openai/* call through this OpenRouter account
// answers 403 "The request is prohibited due to a violation of provider Terms Of Service", even "Say ok". Retrying it every five minutes
// (the ordinary breaker) only adds noise; the model is skipped for an hour at a time until the provider lets the account back in.
export const ACCOUNT_REFUSAL = /terms of service|account (?:is )?(?:suspended|disabled|banned)/i;
export const ACCOUNT_REFUSAL_MS = 60 * 60 * 1000;

export class OpenRouterClient {
    constructor({
        apiKey,
        baseUrl = 'https://openrouter.ai/api/v1',
        fetchImpl = globalThis.fetch,
        sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
        now = () => Date.now(),
        dailyBudgetUsd = Infinity,
        breakerFailures = 3,
        breakerMs = 5 * 60 * 1000,
        maxAttempts = 3,
        ledger = null, // shared with another client (lib/llm.js ModelRouter): one daily budget for every route
    } = {}) {
        this.apiKey = apiKey;
        this.baseUrl = baseUrl;
        this.fetchImpl = fetchImpl;
        this.sleep = sleep;
        this.now = now;
        this.dailyBudgetUsd = dailyBudgetUsd;
        this.breakerFailures = breakerFailures;
        this.breakerMs = breakerMs;
        this.maxAttempts = maxAttempts;
        this.breakers = new Map();
        this.ledger = ledger || { spent: 0, day: this.today() };
    }

    get spentToday() { return this.ledger.spent; }
    set spentToday(v) { this.ledger.spent = v; }
    get day() { return this.ledger.day; }
    set day(v) { this.ledger.day = v; }

    today() { return new Date(this.now()).toISOString().slice(0, 10); }
    rollDay() { const d = this.today(); if (d !== this.day) { this.day = d; this.spentToday = 0; } }
    backoffMs(i) { return Math.min(60000, 5000 * 2 ** i); }

    isOpen(model) {
        const b = this.breakers.get(model);
        return !!b && b.openUntil > this.now();
    }
    recordSuccess(model) { this.breakers.set(model, { fails: 0, openUntil: 0 }); }
    recordFailure(model) {
        const b = this.breakers.get(model) || { fails: 0, openUntil: 0 };
        b.fails += 1;
        if (b.fails >= this.breakerFailures) { b.openUntil = this.now() + this.breakerMs; b.fails = 0; }
        this.breakers.set(model, b);
    }
    /** The provider refuses this account outright (see ACCOUNT_REFUSAL): skip the model for an hour, from the first refusal. */
    recordRefusal(model) { this.breakers.set(model, { fails: 0, openUntil: this.now() + ACCOUNT_REFUSAL_MS }); }
    /** An answer that refuses this account rather than this request (skipped for an hour). */
    isRefusal(status, raw) { return (status === 401 || status === 403) && ACCOUNT_REFUSAL.test(raw); }
    /** The request body for this provider. */
    requestBody({ model, messages, tokens, temperature, extra }) {
        return { model, messages, max_tokens: tokens, temperature, usage: { include: true }, ...extra };
    }
    /** What the call cost in dollars (OpenRouter reports it). */
    costOf(j, _model) { return j.usage?.cost || 0; }
    /** Extra body fields for a streamed call (OpenRouter puts usage in the last chunk because of usage.include). */
    streamBody() { return { stream: true }; }

    /**
     * Reads a streamed (SSE) reply into the same shape as a whole one: { choices: [{ message: { content }, finish_reason }], usage }.
     * seen(kind) is called on every data event: 'first' for the first, 'data' for each one after it, and once more with 'content'
     * when the reply's first words arrive (a reasoning model may send other data before that). Comment lines
     * (OpenRouter's ": OPENROUTER PROCESSING" keep-alives) are not progress and are not counted. A data event carrying `error`
     * (a provider failing mid-reply) throws a retryable ProviderError.
     */
    async readStream(res, seen) {
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        let content = '';
        let finish = null;
        let usage = null;
        let any = false;
        const take = (line) => {
            if (!line.startsWith('data:')) return;
            const data = line.slice(5).trim();
            if (!data || data === '[DONE]') return;
            let j;
            try { j = JSON.parse(data); } catch { return; }
            if (j.error) throw new ProviderError(`stream error: ${String(j.error?.message || j.error).slice(0, 60)}`, { retryable: true, status: j.error?.code });
            seen(any ? 'data' : 'first');
            any = true;
            const c = j.choices?.[0];
            if (typeof c?.delta?.content === 'string' && c.delta.content) { if (!content) seen('content'); content += c.delta.content; }
            if (c?.finish_reason) finish = c.finish_reason;
            if (j.usage) usage = j.usage;
        };
        for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            let i;
            while ((i = buf.indexOf('\n')) >= 0) { take(buf.slice(0, i).replace(/\r$/, '')); buf = buf.slice(i + 1); }
        }
        if (buf) take(buf.trim());
        return { choices: [{ message: { content }, finish_reason: finish }], usage: usage || {} };
    }

    /**
     * Returns { text, finish, costUsd, usage }. Throws ProviderError or BudgetExceededError.
     * maxAttempts: tries for this call. breaker:false: a failure here does not count against the model. extra: more body fields.
     * retryTimeouts:false: a call that ran into timeoutMs is not asked again, so the caller can turn to another model while there is time.
     * retryMinMs: a timed-out call is asked again only while at least this much time is left before the deadline.
     */
    async chat({ model, messages, maxTokens = 24000, temperature = 0.4, timeoutMs = 150000, deadline = Infinity, maxAttempts = this.maxAttempts, breaker = true, retryTimeouts = true, retryMinMs = 0, extra = null, watch = null }) {
        this.rollDay();
        if (this.spentToday > this.dailyBudgetUsd) throw new BudgetExceededError(`daily budget of $${this.dailyBudgetUsd} reached`);
        const w = stallWatch(watch);
        let tokens = maxTokens;
        let lastErr = new ProviderError('no attempt made', { retryable: true });
        let stalls = 0; // calls given up on because nothing came for too long (watch), each asked again at once
        let tries = maxAttempts;
        for (let i = 0; i < tries; i++) {
            const last = i === tries - 1;
            // overall build deadline: never start (or keep waiting on) a call past it
            const remaining = deadline - this.now();
            if (remaining < 3000) { const e = new ProviderError('deadline exceeded', { retryable: false }); e.deadline = true; if (stalls) e.stalls = stalls; throw e; }
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), Math.min(timeoutMs, remaining));
            // watch: a streamed call that sends nothing for firstMs, or stops sending for idleMs, is stalled: it is dropped and asked again
            const t0 = this.now();
            const st = { firstMs: null, contentMs: null, lastAt: t0, maxGapMs: 0, stalled: null };
            const seen = (kind) => {
                const t = this.now();
                if (kind === 'content') { st.contentMs = t - t0; return; }
                if (kind === 'first') st.firstMs = t - t0; else st.maxGapMs = Math.max(st.maxGapMs, t - st.lastAt);
                st.lastAt = t;
            };
            const dog = w && setInterval(() => {
                const t = this.now();
                if (st.firstMs === null && t - t0 >= w.firstMs) st.stalled = 'first';
                else if (st.firstMs !== null && t - st.lastAt >= w.idleMs) st.stalled = 'idle';
                if (st.stalled) ctrl.abort();
            }, w.tickMs);
            try {
                const res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
                    method: 'POST',
                    headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ...this.requestBody({ model, messages, tokens, temperature, extra }), ...(w && this.streamBody()) }),
                    signal: ctrl.signal,
                });
                if (!res.ok) {
                    const raw = await res.text();
                    const retryable = res.status === 429 || res.status >= 500;
                    const refused = this.isRefusal(res.status, raw);
                    lastErr = new ProviderError(`HTTP ${res.status}${refused ? ' account refused' : ''}`, { retryable: retryable && !refused, status: res.status });
                    if (refused) { if (breaker) this.recordRefusal(model); throw lastErr; }
                    if (!retryable) { if (breaker) this.recordFailure(model); throw lastErr; }
                    if (!last) { await this.sleep(this.backoffMs(i)); continue; }
                    break;
                }
                const j = w ? await this.readStream(res, seen) : JSON.parse(await res.text());
                const cost = this.costOf(j, model);
                this.spentToday += cost;
                const c = j.choices?.[0];
                const text = c?.message?.content;
                if (!text) {
                    lastErr = new ProviderError('empty reply', { retryable: true });
                    lastErr.costUsd = cost; // paid for, though nothing came back
                    // reasoning models can spend the whole budget thinking: retry with more room
                    if (c?.finish_reason === 'length') tokens = Math.min(tokens * 2, 48000);
                    if (!last) { await this.sleep(this.backoffMs(i)); continue; }
                    break;
                }
                this.recordSuccess(model);
                return { text, finish: c.finish_reason, costUsd: cost, usage: j.usage || {}, ...(w && { stream: { firstMs: st.firstMs, contentMs: st.contentMs, maxGapMs: st.maxGapMs, stalls } }) };
            } catch (e) {
                if (e instanceof ProviderError && (!e.retryable || e.deadline)) throw e;
                const aborted = e?.name === 'AbortError' || st.stalled;
                if (st.stalled) {
                    stalls += 1;
                    lastErr = new ProviderError(st.stalled === 'first' ? `stalled: nothing in ${Math.round(w.firstMs / 1000)}s` : `stalled: nothing for ${Math.round(w.idleMs / 1000)}s mid-reply`, { retryable: true });
                    lastErr.stall = st.stalled;
                    lastErr.stalls = stalls;
                    // asked again at once, with no backoff and without using up a try, while stall retries remain and the rest fits
                    if (stalls <= w.retries && deadline - this.now() >= Math.max(retryMinMs, 15000)) { tries += 1; continue; }
                    break;
                }
                lastErr = e instanceof ProviderError ? e : new ProviderError(aborted ? 'timeout' : String(e?.message || e), { retryable: true });
                if (stalls) lastErr.stalls = stalls;
                if (w) lastErr.stream = { firstMs: st.firstMs, contentMs: st.contentMs, quietMs: this.now() - st.lastAt }; // where a watched call was when it failed
                if (aborted && (!retryTimeouts || (retryMinMs > 0 && deadline - this.now() < retryMinMs))) break; // retryMinMs: a retry that cannot finish before the deadline is not started
                if (!last) { await this.sleep(this.backoffMs(i)); continue; }
            } finally {
                clearTimeout(timer);
                if (dog) clearInterval(dog);
            }
        }
        if (breaker) this.recordFailure(model);
        throw lastErr;
    }
}

/**
 * The stall watch for one call ({ firstMs, idleMs, retries }), or null (not streamed, as before). firstMs: longest wait for the first
 * data event; idleMs: longest silence once it has started; retries: how many stalled calls are asked again at once (then the
 * caller turns to its next model). Out-of-range values fall back to the defaults.
 */
export const STALL_DEFAULTS = { firstMs: 45000, idleMs: 30000, retries: 1, tickMs: 1000 };
export function stallWatch(watch) {
    if (!watch) return null;
    const pick = (v, lo, hi, d) => (Number.isFinite(v) && v >= lo && v <= hi ? v : d);
    return {
        firstMs: pick(watch.firstMs, 5000, 140000, STALL_DEFAULTS.firstMs),
        idleMs: pick(watch.idleMs, 5000, 140000, STALL_DEFAULTS.idleMs),
        retries: pick(watch.retries, 0, 2, STALL_DEFAULTS.retries),
        tickMs: pick(watch.tickMs, 1, 5000, STALL_DEFAULTS.tickMs),
    };
}

// gpt-5.6-luna straight from OpenAI (api.openai.com), the backup route while OpenRouter refuses openai/* for the account (25 Dec 2026).
// OpenAI standard-tier list prices per million tokens, the same figures OpenRouter shows for its OpenAI endpoint (2026-12-25): $0.20 in,
// $0.02 cached in, $1.20 out; a prompt over 272k tokens is billed at $0.40 / $0.04 / $1.80. OpenAI does not report cost, so it is worked out here.
export const OPENAI_PRICES = {
    'gpt-5.6-luna': { in: 0.20, cachedIn: 0.02, out: 1.20, longFrom: 272000, longIn: 0.40, longCachedIn: 0.04, longOut: 1.80 },
};
export function openAiCostUsd(model, usage = {}) {
    const p = OPENAI_PRICES[model];
    if (!p) return 0;
    const prompt = usage.prompt_tokens || 0;
    const cached = Math.min(prompt, usage.prompt_tokens_details?.cached_tokens || 0);
    const out = usage.completion_tokens || 0;
    const long = p.longFrom && prompt > p.longFrom;
    const [pin, pcached, pout] = long ? [p.longIn, p.longCachedIn, p.longOut] : [p.in, p.cachedIn, p.out];
    return ((prompt - cached) * pin + cached * pcached + out * pout) / 1e6;
}

export class OpenAIDirectClient extends OpenRouterClient {
    constructor(opts = {}) { super({ baseUrl: 'https://api.openai.com/v1', ...opts }); }
    // A bad key (401), an account refusal (403) or no credit left (429 insufficient_quota) will not clear in minutes: skip for an hour.
    isRefusal(status, raw) {
        return status === 401 || (status === 403 && ACCOUNT_REFUSAL.test(raw)) || (status === 429 && /insufficient_quota/.test(raw));
    }
    // luna is a reasoning model on OpenAI: it takes only the default temperature and max_completion_tokens. OpenRouter-only fields
    // (usage.include, provider, reasoning) are dropped; reasoning.effort becomes reasoning_effort.
    requestBody({ model, messages, tokens, extra }) {
        const { reasoning, provider, usage, ...rest } = extra || {};
        return { model, messages, max_completion_tokens: tokens, ...(reasoning?.effort && { reasoning_effort: reasoning.effort }), ...rest };
    }
    streamBody() { return { stream: true, stream_options: { include_usage: true } }; } // OpenAI sends usage in a last chunk only when asked
    costOf(j, model) { return openAiCostUsd(model, j.usage); } // priced by the model asked for (a dated snapshot in j.model is the same price)
}

// Per-model call time limits for builds, from "model=ms,model=ms" (DIRECT_MODEL_TIMEOUTS). Bad parts are skipped; 10 s to 470 s only.
export function parseModelTimeouts(spec) {
    const out = {};
    for (const part of String(spec || '').split(',').map((p) => p.trim())) {
        const i = part.lastIndexOf('=');
        if (i < 1) continue;
        const ms = parseInt(part.slice(i + 1), 10);
        if (ms >= 10000 && ms <= 470000) out[part.slice(0, i).trim()] = ms;
    }
    return out;
}

// Build model ids name their route: "openai-direct/<model>" is sent to OpenAI with the direct key; every other id goes to OpenRouter
// as before. Each route keeps its own breakers, so an OpenRouter refusal of openai/gpt-5.6-luna does not skip openai-direct/gpt-5.6-luna.
// A route with no client (no key) counts as open: the build skips it. onCall gets one line per call: route, model, ok, cost, tokens, time
// (never messages or replies).
export const DIRECT_PREFIX = 'openai-direct/';
export class ModelRouter {
    constructor({ openrouter = null, openai = null, onCall = () => {}, now = () => Date.now() } = {}) {
        this.openrouter = openrouter;
        this.openai = openai;
        this.onCall = onCall;
        this.now = now;
    }
    route(model) {
        const m = String(model || '');
        if (m.startsWith(DIRECT_PREFIX)) return this.openai ? { name: 'openai', client: this.openai, upstream: m.slice(DIRECT_PREFIX.length) } : null;
        return this.openrouter ? { name: 'openrouter', client: this.openrouter, upstream: m } : null;
    }
    isOpen(model) { const r = this.route(model); return !r || r.client.isOpen(r.upstream); }
    get dailyBudgetUsd() { return (this.openrouter || this.openai)?.dailyBudgetUsd; }
    get spentToday() { return (this.openrouter || this.openai)?.spentToday ?? 0; }
    set spentToday(v) { const c = this.openrouter || this.openai; if (c) c.spentToday = v; }

    async chat(args, fields = {}, also = null) {
        const r = this.route(args?.model);
        if (!r) throw new ProviderError(`no route for ${args?.model}`, { retryable: false });
        const t0 = this.now();
        const line = (o) => {
            const rec = { route: r.name, model: r.upstream, ...fields, ...o, ms: this.now() - t0 };
            try { this.onCall(rec); } catch { /* logging never breaks a build */ }
            try { also?.(rec); } catch { /* likewise */ }
        };
        try {
            const res = await r.client.chat({ ...args, model: r.upstream });
            const u = res.usage || {};
            line({ ok: true, costUsd: res.costUsd || 0, promptTokens: u.prompt_tokens || 0, completionTokens: u.completion_tokens || 0, cachedTokens: u.prompt_tokens_details?.cached_tokens || 0, reasoningTokens: u.completion_tokens_details?.reasoning_tokens || 0, ...(res.stream && { firstMs: res.stream.firstMs, contentMs: res.stream.contentMs, maxGapMs: res.stream.maxGapMs, ...(res.stream.stalls && { stalls: res.stream.stalls }) }) });
            return res;
        } catch (e) {
            line({ ok: false, costUsd: e?.costUsd || 0, error: String(e?.message || e).slice(0, 80), ...(e?.status && { status: e.status }), ...(e?.stalls && { stalls: e.stalls }), ...(e?.stall && { stall: e.stall }), ...(e?.stream && { firstMs: e.stream.firstMs, contentMs: e.stream.contentMs, quietMs: e.stream.quietMs }) });
            throw e;
        }
    }

    /**
     * The router for one build: its log lines carry `fields` (e.g. requestId). skip(model) true: the model is treated as open for this
     * build only (the worker's skip-openrouter test flag); nothing else is changed. onCall(line): also gets this build's call lines
     * (the same fields as the llm_call log line), so a build can say where its model time went.
     */
    view({ fields = {}, skip = null, onCall = null } = {}) {
        const self = this;
        return {
            isOpen: (model) => (skip?.(model) ?? false) || self.isOpen(model),
            chat: (args) => (skip?.(args?.model) ? Promise.reject(new ProviderError(`${args?.model} skipped for this build`, { retryable: false })) : self.chat(args, fields, onCall)),
            get dailyBudgetUsd() { return self.dailyBudgetUsd; },
            get spentToday() { return self.spentToday; },
        };
    }
}
