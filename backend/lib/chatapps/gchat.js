// The Google Chat app: an HTTP endpoint (POST /api/gchat/events) for the Chat API's interaction events.
//
//   /vibebuild <idea> (slash command), @VibeBuild <idea> in a space, or a DM to the app   -> builds an app
//   a reply in the app card's thread (in a DM: any message after an app was built)        -> changes that app (its builder only)
//   Remix button                                                                          -> a private copy for whoever tapped it
//
// Request verification: Google Chat sends "Authorization: Bearer <JWT>" signed by chat@system.gserviceaccount.com. Every request's
// token is checked with google-auth-library against Google's published certificates, issuer chat@system.gserviceaccount.com and
// audience = the Cloud project number (GCHAT_PROJECT_NUMBER, the "Project number" authentication audience in the Chat API
// configuration). Anything else gets 401 before the body is looked at.
//
// The endpoint answers each event at once with {} and posts the replies afterwards with the Chat API as the app
// (spaces.messages.create / patch, scope chat.bot), authenticated with the service account key in GCHAT_SERVICE_ACCOUNT_JSON.
import express from 'express';
import { OAuth2Client, JWT } from 'google-auth-library';
import { languageFromCode } from '../telegram/format.js';
import { createChatCore, tx } from './core.js';
import { createChatStore } from './store.js';

export const CHAT_ISSUER = 'chat@system.gserviceaccount.com';
const CERTS_URL = 'https://www.googleapis.com/service_accounts/v1/metadata/x509/chat@system.gserviceaccount.com';
const CHAT_API = 'https://chat.googleapis.com/v1';
const SCOPE = 'https://www.googleapis.com/auth/chat.bot';

/** Google's signing certificates for Chat, cached for an hour (they rotate over days). */
export function createCertSource({ fetchImpl = (...a) => globalThis.fetch(...a), ttlMs = 60 * 60 * 1000, now = () => Date.now() } = {}) {
    let cached = null; let at = 0;
    return async () => {
        if (cached && now() - at < ttlMs) return cached;
        const r = await fetchImpl(CERTS_URL, { signal: AbortSignal.timeout(5000) });
        if (!r.ok) throw new Error(`certs ${r.status}`);
        cached = await r.json(); at = now();
        return cached;
    };
}

/** -> async (authorizationHeader) => boolean. Fails closed: no project number, no token, or any verification error is false. */
export function createChatVerifier({ projectNumber, getCerts = createCertSource(), client = new OAuth2Client() }) {
    const audience = String(projectNumber || '').trim();
    return async (header) => {
        if (!/^\d{6,20}$/.test(audience)) return false;
        const m = /^Bearer\s+([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(String(header || ''));
        if (!m) return false;
        try {
            const certs = await getCerts();
            const ticket = await client.verifySignedJwtWithCertsAsync(m[1], certs, audience, [CHAT_ISSUER]);
            const p = ticket.getPayload();
            return p?.iss === CHAT_ISSUER && p?.aud === audience;
        } catch { return false; }
    };
}

/** The Chat REST calls the app makes, as the app. `token()` returns a bearer token for scope chat.bot. */
export function createChatApi({ credentials, token, fetchImpl = (...a) => globalThis.fetch(...a) }) {
    let jwt = null;
    const getToken = token || (async () => {
        jwt ||= new JWT({ email: credentials.client_email, key: credentials.private_key, scopes: [SCOPE] });
        const t = await jwt.getAccessToken();
        return t?.token;
    });
    async function call(method, path, body) {
        const t = await getToken();
        const r = await fetchImpl(`${CHAT_API}/${path}`, { method, headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
        if (!r.ok) throw new Error(`chat api ${r.status}`);
        return r.json();
    }
    return {
        create: (space, message) => call('POST', `${space}/messages?messageReplyOption=REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD`, message),
        patch: (name, message) => call('PATCH', `${name}?updateMask=text,cardsV2`, message),
    };
}

// Card text widgets take a small HTML subset, so text going into them is escaped. Plain message text is shown as written.
const escapeHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const cut = (s, max) => (s.length <= max ? s : `${s.slice(0, max - 1)}…`);

function buttonList(buttons = []) {
    return {
        buttonList: {
            buttons: buttons.slice(0, 5).map((b) => (b.url
                ? { text: cut(b.label, 40), onClick: { openLink: { url: b.url } } }
                : { text: cut(b.label, 40), onClick: { action: { function: `vb_${b.action}`, parameters: [{ key: 'projectId', value: String(b.value || '') }] } } })),
        },
    };
}

/** Neutral view (core.js) -> a Chat message body ({ text } or { text, cardsV2 }). */
export function renderChat(view) {
    if (view.card) {
        const c = view.card;
        const widgets = [];
        if (c.imageUrl) widgets.push({ image: { imageUrl: c.imageUrl, altText: cut(c.title || 'App preview', 100) } });
        if (c.previewUrl) widgets.push({ textParagraph: { text: `<a href="${escapeHtml(c.previewUrl)}">${escapeHtml(c.previewUrl.replace(/^https:\/\//, ''))}</a>` } });
        if (c.notes) widgets.push({ textParagraph: { text: cut(escapeHtml(c.notes), 2000) } });
        widgets.push(buttonList(c.buttons));
        if (c.hint) widgets.push({ textParagraph: { text: `<i>${escapeHtml(c.hint)}</i>` } });
        return { text: cut(c.headline, 4000), cardsV2: [{ cardId: 'vibebuild-app', card: { header: { title: cut(c.title || c.headline, 200) }, sections: [{ widgets }] } }] };
    }
    const text = cut(String(view.text || ''), 4000);
    if (!view.buttons?.length) return { text, cardsV2: [] };
    return { text, cardsV2: [{ cardId: 'vibebuild-actions', card: { sections: [{ widgets: [buttonList(view.buttons)] }] } }] };
}

const isDm = (space) => space?.type === 'DM' || space?.spaceType === 'DIRECT_MESSAGE' || space?.singleUserBotDm === true;

/**
 * @param {object} o
 * @param {(header:string)=>Promise<boolean>} o.verify request verifier (createChatVerifier)
 * @param {ReturnType<typeof createChatApi>} o.api
 * @param {object} o.deps { db, link, builds, events, config, now, sleep, log } for the core
 */
export function createGchatIntegration({ verify, api, deps }) {
    const log = deps.log || console;
    const seen = new Map(); // message name / event key -> ts (Chat may redeliver)

    const messenger = {
        async post(conv, view, opts = {}) {
            const body = renderChat(view);
            if (!body.cardsV2.length) delete body.cardsV2;
            if (conv.thread) body.thread = { name: conv.thread };
            // A private message in a space is shown only to that person; in a DM everything is private anyway.
            if (opts.private && !conv.isDirect && conv.user) body.privateMessageViewer = { name: conv.user };
            const m = await api.create(conv.space, body);
            return m?.name ? { name: m.name, thread: m.thread?.name || conv.thread || null, private: !!body.privateMessageViewer } : null;
        },
        async update(ref, view) {
            if (!ref?.name) return false;
            await api.patch(ref.name, renderChat(view));
            return true;
        },
        threadKey: (conv) => conv?.thread || null,
        inThread: (conv, ref) => (conv.thread ? conv : { ...conv, thread: ref?.thread || null }),
        // DMs with the app are usually not threaded: there a plain message changes the app built last in that DM, and /vibebuild
        // always starts a new one.
        dmKey: (conv) => (conv?.isDirect && conv.space ? `dm:${conv.space}` : null),
    };

    const store = createChatStore({ db: deps.db, channel: 'gchat', now: deps.now, log });
    const core = createChatCore({ channel: 'gchat', messenger, store, ...deps, log });

    const actorFor = (e) => {
        const user = String(e.user?.name || '');
        const digits = user.replace(/^users\//, '').replace(/[^A-Za-z0-9]/g, '').slice(0, 40);
        return { key: user, anonId: `gchat_${digits}`, displayName: e.user?.displayName ? String(e.user.displayName).slice(0, 80) : 'Google Chat user', lang: languageFromCode(e.common?.userLocale || e.user?.locale) };
    };
    const firstTime = (k) => {
        if (!k) return true;
        if (seen.has(k)) return false;
        seen.set(k, Date.now());
        while (seen.size > 5000) seen.delete(seen.keys().next().value);
        return true;
    };
    const detach = (p) => { Promise.resolve(p).catch((e) => log.warn?.(`[gchat] ${e?.name || 'error'}`)); };

    const router = express.Router();
    router.post('/events', express.json({ limit: '1mb' }), async (req, res) => {
        let ok = false;
        try { ok = await verify(req.get('authorization')); } catch { ok = false; }
        if (!ok) return res.status(401).json({ error: 'Unauthorized' });
        const e = req.body || {};
        const type = String(e.type || '');
        if (!e.user?.name || e.user?.type === 'BOT' || !e.space?.name) return res.json({});
        const actor = actorFor(e);
        const direct = isDm(e.space);
        const conv = { space: e.space.name, thread: e.message?.thread?.name || null, user: e.user.name, isDirect: direct };

        if (type === 'ADDED_TO_SPACE' && !e.message) {
            // Answered in the response itself: no Chat API call is needed to say hello.
            return res.json({ text: tx(actor.lang, 'chatHelp') });
        }
        if (type === 'MESSAGE' || (type === 'ADDED_TO_SPACE' && e.message)) {
            if (!firstTime(e.message?.name)) return res.json({});
            res.json({});
            const viaCommand = !!e.message?.slashCommand;
            const text = typeof e.message?.argumentText === 'string' ? e.message.argumentText : String(e.message?.text || '');
            return detach(core.handleText({ actor, conv, text, viaCommand, isDirect: direct }));
        }
        if (type === 'CARD_CLICKED') {
            const fn = e.common?.invokedFunction || e.action?.actionMethodName;
            const params = e.common?.parameters || Object.fromEntries((e.action?.parameters || []).map((p) => [p.key, p.value]));
            res.json({});
            if (fn === 'vb_remix' && firstTime(`${e.message?.name}:${e.user.name}:${e.eventTime}`)) detach(core.handleRemix({ actor, conv, projectId: params?.projectId }));
            return;
        }
        return res.json({});
    });

    return { router, core };
}
