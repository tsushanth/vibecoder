// Adapters that let the bot use the app's own endpoints without leaving the process.
//
// The bot goes through POST /api/projects/generate and GET /api/projects/:id/progress on this same server (127.0.0.1), not a
// copy of their logic: prompt guard, secret capture, hourly and fair-use limits, the worker dispatch, the progress store (which is
// in memory inside the projects router) and usage recording all stay in one place. Loopback costs no network egress.
import { signInternalAuth, internalKey, INTERNAL_AUTH_HEADER } from '../internalAuth.js';

const DEFAULT_BASE = () => `http://127.0.0.1:${process.env.PORT || 8080}`;

export function createLoopbackBuilds({ baseUrl = DEFAULT_BASE, fetchImpl = (...a) => globalThis.fetch(...a), startTimeoutMs = 75_000, secret = () => internalKey(), nowMs = () => Date.now() } = {}) {
    const base = () => (typeof baseUrl === 'function' ? baseUrl() : baseUrl);
    const internalHeaders = (userId) => {
        const v = signInternalAuth(typeof secret === 'function' ? secret() : secret, userId, nowMs());
        return v ? { [INTERNAL_AUTH_HEADER]: v } : {};
    };

    /** @returns {Promise<{ok:true,projectId:string}|{ok:false,status:number,error?:string,systemBusy?:boolean}>} */
    async function start({ prompt, userId, userName, source = 'telegram', capabilities = ['ask', 'notes', 'answer', 'openQuestions'], lang }) {
        const res = await fetchImpl(`${base()}/api/projects/generate`, {
            method: 'POST',
            // The bot's userId is not backed by a token (unlinked chats use a bot-owned id), so it proves itself with the internal
            // signature (lib/internalAuth.js). No header is sent when there is no secret: the server then treats the call as public.
            // The chat's language rides as X-App-Locale (growth signals: the locale of a person who has none yet); never in the body.
            headers: { 'Content-Type': 'application/json', 'x-client-platform': 'api', ...(typeof lang === 'string' && lang && { 'x-app-locale': lang }), ...internalHeaders(userId) },
            body: JSON.stringify({ prompt, userId, userName, stream: false, source, capabilities }), // Telegram shows a question, notes and a reply in words (bot.js); Slack and Google Chat skip questions (lib/chatapps)
            signal: AbortSignal.timeout(startTimeoutMs),
        });
        if (!res.ok) {
            let j = null; try { j = await res.json(); } catch { /* not JSON */ }
            return { ok: false, status: res.status, error: typeof j?.error === 'string' ? j.error.slice(0, 200) : undefined };
        }
        // stream:false => the server writes a `queued` event (or an `error` event) and closes the response.
        const text = await res.text();
        let projectId = null; let failure = null;
        for (const line of text.split('\n')) {
            if (!line.startsWith('data:')) continue;
            let evt; try { evt = JSON.parse(line.slice(5)); } catch { continue; }
            if (evt.type === 'queued' && typeof evt.projectId === 'string') projectId = evt.projectId;
            if (evt.type === 'error') failure = evt;
        }
        if (failure) return { ok: false, status: failure.systemBusy || failure.quotaExhausted ? 429 : 502, systemBusy: !!(failure.systemBusy || failure.quotaExhausted), error: String(failure.error || '').slice(0, 200) };
        return projectId ? { ok: true, projectId } : { ok: false, status: 502 };
    }

    /** Answers the question a build came back with: an option index or the person's own words. */
    async function answer({ projectId, userId, option, text, round }) {
        const res = await fetchImpl(`${base()}/api/projects/${encodeURIComponent(projectId)}/answer`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-client-platform': 'api', ...internalHeaders(userId) },
            body: JSON.stringify({ userId, option, text, round, source: 'telegram', capabilities: ['ask', 'notes'] }),
            signal: AbortSignal.timeout(startTimeoutMs),
        });
        return res.ok ? { ok: true, projectId } : { ok: false, status: res.status };
    }

    /** The same payload the apps poll: { status: building|ready|failed|question, phase, percent, ... } or null. */
    async function progress(projectId, userId, capabilities = ['ask', 'notes', 'answer', 'openQuestions'], locale = null) {
        const q = `?${capabilities.map((c) => `${encodeURIComponent(c)}=1`).join('&')}${userId ? `&userId=${encodeURIComponent(userId)}` : ''}${locale ? `&locale=${encodeURIComponent(locale)}` : ''}`;
        const res = await fetchImpl(`${base()}/api/projects/${encodeURIComponent(projectId)}/progress${q}`, { signal: AbortSignal.timeout(10_000) });
        return res.ok ? res.json() : null;
    }

    /**
     * POST /api/projects/:id/tweak (the same route the apps use: ownership, fair-use and cost checks, redeploy of the live preview).
     * The route streams SSE until the change is applied, so this waits for the whole change.
     * @returns {Promise<{ok:true}|{ok:true,reply:string}|{ok:false,status:number,error?:string,systemBusy?:boolean}>}
     */
    async function tweak({ projectId, userId, text, openAnswer = null, timeoutMs = 6 * 60_000 }) {
        let res;
        try {
            res = await fetchImpl(`${base()}/api/projects/${encodeURIComponent(projectId)}/tweak`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-client-platform': 'api', ...internalHeaders(userId) },
                // openAnswer: an answer to an open question (lib/openQuestions); the server makes the change from it, not from `text`
                body: JSON.stringify({ userId, tweakDescription: text, capabilities: ['notes', 'answer'], ...(openAnswer && { openAnswer }) }),
                signal: AbortSignal.timeout(timeoutMs),
            });
        } catch { return { ok: false, status: 504 }; }
        if (!res.ok) {
            let j = null; try { j = await res.json(); } catch { /* not JSON */ }
            return { ok: false, status: res.status, error: typeof j?.error === 'string' ? j.error.slice(0, 200) : undefined };
        }
        let body = '';
        try { body = await res.text(); } catch { return { ok: false, status: 504 }; }
        let outcome = null;
        for (const line of body.split('\n')) {
            if (!line.startsWith('data:')) continue;
            let evt; try { evt = JSON.parse(line.slice(5)); } catch { continue; }
            if (evt.type === 'result' && evt.success) outcome = { ok: true, notes: evt.notes || null, ...(Array.isArray(evt.openQuestions) && { openQuestions: evt.openQuestions }) };
            else if (evt.type === 'reply' && typeof evt.reply === 'string') outcome = { ok: true, reply: evt.reply.slice(0, 2000) };
            else if (evt.type === 'error' && !outcome) outcome = { ok: false, status: evt.systemBusy ? 429 : 502, systemBusy: !!evt.systemBusy };
        }
        return outcome || { ok: false, status: 502 };
    }

    /** The maker keeps an open question's default: POST /api/projects/:id/open-questions/:qid/keep. -> { ok, status } */
    async function keepOpen({ projectId, userId, questionId }) {
        let res;
        try {
            res = await fetchImpl(`${base()}/api/projects/${encodeURIComponent(projectId)}/open-questions/${encodeURIComponent(questionId)}/keep`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-client-platform': 'api', ...internalHeaders(userId) },
                body: JSON.stringify({ userId }),
                signal: AbortSignal.timeout(15_000),
            });
        } catch { return { ok: false, status: 504 }; }
        return { ok: res.ok, status: res.status };
    }

    /** The open questions of a project, in its request's language: GET /api/projects/:id/open-questions. -> array or null */
    async function openQuestions({ projectId, userId, locale = null }) {
        try {
            const res = await fetchImpl(`${base()}/api/projects/${encodeURIComponent(projectId)}/open-questions?userId=${encodeURIComponent(userId)}${locale ? `&locale=${encodeURIComponent(locale)}` : ''}`, {
                headers: { 'x-client-platform': 'api', ...internalHeaders(userId) }, signal: AbortSignal.timeout(10_000),
            });
            if (!res.ok) return null;
            const j = await res.json();
            return Array.isArray(j?.questions) ? j.questions : null;
        } catch { return null; }
    }

    /** POST /api/projects/:id/fork: a private copy owned by userId. -> { ok:true, projectId, title } | { ok:false, status } */
    async function fork({ projectId, userId, userName }) {
        let res;
        try {
            res = await fetchImpl(`${base()}/api/projects/${encodeURIComponent(projectId)}/fork`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-client-platform': 'api', ...internalHeaders(userId) },
                body: JSON.stringify({ userId, userName }),
                signal: AbortSignal.timeout(startTimeoutMs),
            });
        } catch { return { ok: false, status: 504 }; }
        let j = null; try { j = await res.json(); } catch { /* not JSON */ }
        if (!res.ok || !j?.projectId) return { ok: false, status: res.ok ? 502 : res.status };
        return { ok: true, projectId: String(j.projectId), title: typeof j.title === 'string' ? j.title : '' };
    }

    return { start, answer, progress, tweak, fork, keepOpen, openQuestions };
}

/** Idea buttons come from GET /api/projects/suggestions?lang= (translated and cached by lib/suggestionI18n.js). */
export function createLoopbackSuggestions({ baseUrl = DEFAULT_BASE, fetchImpl = (...a) => globalThis.fetch(...a), timeoutMs = 8000 } = {}) {
    return {
        async fetch(lang, count = 3) {
            const b = typeof baseUrl === 'function' ? baseUrl() : baseUrl;
            const res = await fetchImpl(`${b}/api/projects/suggestions?count=${count}&lang=${encodeURIComponent(lang)}`, { signal: AbortSignal.timeout(timeoutMs) });
            if (!res.ok) return [];
            const j = await res.json();
            return Array.isArray(j?.suggestions) ? j.suggestions : [];
        },
    };
}
