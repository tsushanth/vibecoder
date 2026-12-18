// The cost guard's refusals in the person's language (answer 87): every refusal says "try again later" in plain words.
//
// Words: lib/refusalStrings.json (generated from the Android app's own strings, 74 languages: scripts/gen-refusal-strings.mjs) and
// lib/refusalCapacityStrings.json (the one sentence the app does not have, by hand). English keeps the guard's own sentences.
//
// Language, in order: what the request says (body language/lang, ?lang, x-app-language, then Accept-Language, which browsers send),
// then the person's last reported app language (app_events props.lang, the Android heartbeat), looked up only when a refusal is sent,
// cached for 6 hours, and never allowed to delay the answer by more than `timeoutMs`. Anything unknown is English.
import { readFileSync } from 'node:fs';
import { chineseTag } from './langTag.js';

const load = (f) => { try { return JSON.parse(readFileSync(new URL(f, import.meta.url), 'utf8')).langs || {}; } catch { return {}; } };
const ANDROID = load('./refusalStrings.json');
const CAPACITY = load('./refusalCapacityStrings.json');
export const REFUSAL_LANGS = Object.freeze([...new Set([...Object.keys(ANDROID), ...Object.keys(CAPACITY)])]);
const KNOWN = new Set(REFUSAL_LANGS);
const ALIASES = { in: 'id', iw: 'he', no: 'nb', fil: 'tl' };

/** A language tag the strings cover, or null. Accepts `pt-BR`, `zh-Hant-TW`, `in`, `iw`, ... */
export function refusalLang(raw) {
    if (typeof raw !== 'string' || !raw.trim()) return null;
    const [p, ...rest] = raw.trim().toLowerCase().split(/[-_]/);
    const tag = p === 'zh' ? chineseTag(rest) : (ALIASES[p] || p);
    return KNOWN.has(tag) ? tag : null;
}

/** The first supported language of an Accept-Language header, highest q first. */
export function fromAcceptLanguage(header) {
    if (typeof header !== 'string' || !header) return null;
    const items = header.split(',').map((part, i) => {
        const [tag, ...params] = part.trim().split(';');
        const q = params.map((x) => /^\s*q=([\d.]+)/.exec(x)).find(Boolean);
        return { tag, q: q ? Number(q[1]) : 1, i };
    }).filter((x) => x.tag && x.tag !== '*' && x.q > 0).sort((a, b) => b.q - a.q || a.i - b.i);
    for (const x of items) { const t = refusalLang(x.tag); if (t) return t; }
    return null;
}

/** The language the request itself names, or null. Never throws. */
export function langFromRequest(req) {
    try {
        const named = req?.body?.language ?? req?.body?.lang ?? req?.query?.lang ?? req?.headers?.['x-app-language'];
        return refusalLang(typeof named === 'string' ? named : '') || fromAcceptLanguage(req?.headers?.['accept-language']);
    } catch { return null; }
}

/** Which message a refusal decision shows. English keeps the guard's sentence; other languages use these keys. */
const MESSAGE_OF = { ip_limit: 'rate_limit', user_hourly: 'rate_limit', user_daily: 'rate_limit', daily_capacity: 'capacity', paused: 'busy', budget_unavailable: 'busy' };

/** The refusal's text in `lang`, or null when English (or unknown) should keep the guard's own sentence. */
export function refusalText(decision, lang) {
    if (!lang || lang === 'en') return null;
    const key = MESSAGE_OF[decision];
    if (!key) return null;
    return key === 'capacity' ? (CAPACITY[lang] || null) : (ANDROID[lang]?.[key] || null);
}

/**
 * Looks up a person's last reported app language (app_events props.lang, last 90 days). `get(userId)` resolves to a tag or null, never
 * throws and never takes longer than `timeoutMs`. `peek(userId)` is the cached answer only (sync).
 */
export function createUserLangLookup({ client = null, timeoutMs = 800, ttlMs = 6 * 3_600_000, now = () => Date.now(), maxKeys = 5000 } = {}) {
    const cache = new Map(); // userId -> { lang, at }
    let resolveClient = typeof client === 'function' ? client : () => client;
    const remember = (id, lang) => { cache.delete(id); cache.set(id, { lang, at: now() }); while (cache.size > maxKeys) cache.delete(cache.keys().next().value); return lang; };
    return {
        peek(userId) { const e = userId && cache.get(userId); return e && now() - e.at < ttlMs ? e.lang : null; },
        async get(userId) {
            if (!userId || typeof userId !== 'string') return null;
            const e = cache.get(userId);
            if (e && now() - e.at < ttlMs) return e.lang;
            const c = resolveClient();
            if (!c) return null;
            let timer;
            try {
                const since = new Date(now() - 90 * 86_400_000).toISOString();
                const q = c.from('app_events').select('props').eq('user_id', userId).not('props->>lang', 'is', null).gte('created_at', since).order('created_at', { ascending: false }).limit(1);
                const limit = new Promise((res) => { timer = setTimeout(() => res({ timedOut: true }), timeoutMs); timer.unref?.(); });
                const r = await Promise.race([q, limit]);
                if (r?.timedOut || r?.error) return null; // not cached: try again next time
                return remember(userId, refusalLang(r?.data?.[0]?.props?.lang));
            } catch { return null; } finally { clearTimeout(timer); }
        },
        setClient(cl) { resolveClient = typeof cl === 'function' ? cl : () => cl; },
        _cache: cache,
    };
}

export const userLangLookup = createUserLangLookup();
