// A refusal of the whole account, not of one request: since 25 Dec 2026 ~08:41 UTC every openai/* call through this OpenRouter account
// answers 403 "The request is prohibited due to a violation of provider Terms Of Service", even "Say ok". The refused model is skipped for
// an hour, then tried again, so vibe.ai and vibe.ai.see go back to luna on their own once the account is let back in (same pattern as
// worker/lib/llm.js, #630). Meanwhile the next model in the chain (Claude Haiku 5.5, same key) answers.
export const ACCOUNT_REFUSAL = /terms of service|account (?:is )?(?:suspended|disabled|banned)/i;
export const ACCOUNT_REFUSAL_MS = 60 * 60 * 1000;
// Text and pictures; $0.10/M in, $0.50/M out on OpenRouter (2026-12-25), cheaper than gpt-5.6-luna.
export const REFUSAL_FALLBACK_MODEL = 'anthropic/claude-haiku-5.5';

export const isAccountRefusal = (status, raw) => (status === 401 || status === 403) && ACCOUNT_REFUSAL.test(String(raw || ''));

/** Per-process memory of refused models. now() is injectable for tests. */
export function createRefusalGate({ now = () => Date.now(), ms = ACCOUNT_REFUSAL_MS } = {}) {
    const until = new Map();
    return {
        skipped: (model) => (until.get(model) ?? 0) > now(),
        refuse: (model) => { until.set(model, now() + ms); },
        /** true when the model had been refused before (it is back). */
        accept: (model) => until.delete(model),
        reset: () => until.clear(),
    };
}

// One gate for the process, shared by vibe.ai and vibe.ai.see.
export const sharedRefusals = createRefusalGate();

/** The models to try, in order: the configured one, then the fallback (when set and different). */
export const modelChain = (primary, fallback) => (fallback && fallback !== primary ? [primary, fallback] : [primary]);
