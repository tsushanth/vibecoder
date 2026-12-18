// The Slack app, on Bolt for JavaScript (@slack/bolt) with an ExpressReceiver mounted at /api/slack.
//
//   /vibebuild <idea>          builds an app in that channel or DM
//   @VibeBuild <idea>          the same from a mention (the reply goes in the mention's thread)
//   a DM to the app            the same
//   @VibeBuild <change> in an app's thread, or a reply in a DM thread: changes that app (its builder only)
//   Remix button               a private copy for whoever tapped it
//
// Bolt verifies every request's signature (X-Slack-Signature, HMAC-SHA256 of the raw body with the signing secret, timestamps older
// than 5 minutes refused) before any listener runs, which is why server.js leaves /api/slack bodies unparsed. Single-workspace
// install: one bot token (SLACK_BOT_TOKEN). The core (core.js) does the work; this file only translates.
import bolt from '@slack/bolt';
import { languageFromCode } from '../telegram/format.js';
import { createChatCore } from './core.js';
import { createChatStore } from './store.js';

const { App, ExpressReceiver, LogLevel } = bolt;
const SLACK_TEXT_MAX = 3000; // a section block's text limit

/** Slack mrkdwn needs only &, < and > escaped. */
export const escapeSlack = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const cut = (s, max = SLACK_TEXT_MAX) => (s.length <= max ? s : `${s.slice(0, max - 1)}…`);
const plain = (s, max = 75) => ({ type: 'plain_text', text: cut(String(s || ' '), max), emoji: true });

/** Neutral view (core.js) -> { text, blocks } for chat.postMessage / chat.update / respond. */
export function renderSlack(view) {
    if (view.card) {
        const c = view.card;
        const body = [`*${escapeSlack(c.headline)}*`, c.title ? escapeSlack(c.title) : '', c.previewUrl ? `<${c.previewUrl}|${escapeSlack(c.previewUrl.replace(/^https:\/\//, ''))}>` : ''].filter(Boolean).join('\n');
        const section = { type: 'section', text: { type: 'mrkdwn', text: cut(body) } };
        if (c.imageUrl) section.accessory = { type: 'image', image_url: c.imageUrl, alt_text: cut(c.title || 'App preview', 100) };
        const blocks = [section];
        if (c.notes) blocks.push({ type: 'section', text: { type: 'mrkdwn', text: cut(escapeSlack(c.notes)) } });
        blocks.push(actions(c.buttons));
        if (c.hint) blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: cut(escapeSlack(c.hint)) }] });
        return { text: cut(`${c.headline}${c.title ? ` ${c.title}` : ''}${c.previewUrl ? ` ${c.previewUrl}` : ''}`), blocks };
    }
    const text = cut(escapeSlack(view.text || ''));
    if (!view.buttons?.length) return { text, blocks: [{ type: 'section', text: { type: 'mrkdwn', text } }] };
    return { text, blocks: [{ type: 'section', text: { type: 'mrkdwn', text } }, actions(view.buttons)] };
}

function actions(buttons = []) {
    return {
        type: 'actions',
        elements: buttons.slice(0, 5).map((b, i) => (b.url
            ? { type: 'button', action_id: `vb_open_${i}`, text: plain(b.label), url: b.url }
            : { type: 'button', action_id: `vb_${b.action}`, text: plain(b.label), value: String(b.value || '').slice(0, 2000), ...(b.action === 'remix' && { style: 'primary' }) })),
    };
}

/** Mentions of anyone (the app included) are never part of an idea. */
export const stripMentions = (text) => String(text || '').replace(/<@[A-Z0-9]+(?:\|[^>]*)?>/gi, ' ').replace(/\s+/g, ' ').trim();

/**
 * @param {object} o
 * @param {string} o.signingSecret SLACK_SIGNING_SECRET
 * @param {string} o.botToken SLACK_BOT_TOKEN (xoxb-)
 * @param {object} o.deps { db, link, builds, events, config, now, sleep, log } for the core
 * @param {object} [o.clientOptions] passed to Bolt's WebClient (tests point slackApiUrl at a fake)
 */
export function createSlackIntegration({ signingSecret, botToken, deps, clientOptions }) {
    const log = deps.log || console;
    const receiver = new ExpressReceiver({ signingSecret, endpoints: '/events', processBeforeResponse: false, logLevel: LogLevel.ERROR });
    // tokenVerificationEnabled:false = no auth.test call at boot (the first event makes it), so a Slack outage cannot stop the API starting.
    const app = new App({ token: botToken, receiver, tokenVerificationEnabled: false, clientOptions, logLevel: LogLevel.ERROR });
    const client = app.client;
    const locales = new Map(); // `${team}:${user}` -> { lang, at }
    const seenEvents = new Map(); // event_id -> ts (Slack retries deliveries)

    const messenger = {
        async post(conv, view, opts = {}) {
            const { text, blocks } = renderSlack(view);
            if (opts.private) {
                // A slash command can always answer its caller through response_url, even where the app cannot post.
                if (typeof conv.respond === 'function') { await conv.respond({ response_type: 'ephemeral', text, blocks }); return { ephemeral: true }; }
                if (conv.isDirect) { const r = await client.chat.postMessage({ channel: conv.channel, text, blocks, ...(conv.threadTs && { thread_ts: conv.threadTs }), unfurl_links: false, unfurl_media: false }); return r?.ok ? { channel: r.channel, ts: r.ts } : null; }
                await client.chat.postEphemeral({ channel: conv.channel, user: conv.user, text, blocks, ...(conv.threadTs && { thread_ts: conv.threadTs }) });
                return { ephemeral: true };
            }
            const r = await client.chat.postMessage({
                channel: conv.channel, text, blocks, unfurl_links: false, unfurl_media: false,
                ...(conv.threadTs && { thread_ts: conv.threadTs, ...(opts.broadcast && conv.broadcast && { reply_broadcast: true }) }),
            });
            return r?.ok ? { channel: r.channel, ts: r.ts } : null;
        },
        async update(ref, view) {
            if (!ref?.ts) return false;
            const { text, blocks } = renderSlack(view);
            const r = await client.chat.update({ channel: ref.channel, ts: ref.ts, text, blocks });
            return !!r?.ok;
        },
        threadKey: (conv) => (conv?.threadTs ? `${conv.team}:${conv.channel}:${conv.threadTs}` : null),
        // A slash command posts its status at the top of the channel: the card then goes in that message's thread and is also sent
        // to the channel, so people see it without opening the thread.
        inThread: (conv, ref) => (conv.threadTs ? conv : { team: conv.team, channel: ref?.channel || conv.channel, user: conv.user, isDirect: conv.isDirect, threadTs: ref?.ts, broadcast: true }),
    };

    const store = createChatStore({ db: deps.db, channel: 'slack', now: deps.now, log });
    const core = createChatCore({ channel: 'slack', messenger, store, ...deps, log });

    async function actorFor(team, user, name) {
        const k = `${team}:${user}`;
        let lang = 'en';
        const hit = locales.get(k);
        if (hit && Date.now() - hit.at < 6 * 60 * 60 * 1000) lang = hit.lang;
        else {
            try {
                const r = await client.users.info({ user, include_locale: true });
                lang = languageFromCode(r?.user?.locale);
                name = name || r?.user?.profile?.display_name || r?.user?.real_name;
            } catch { /* no users:read, or Slack is slow: English */ }
            locales.set(k, { lang, at: Date.now() });
            while (locales.size > 20_000) locales.delete(locales.keys().next().value);
        }
        return { key: k, anonId: `slack_${team}_${user}`.slice(0, 64), displayName: name ? String(name).slice(0, 80) : 'Slack user', lang };
    }

    const firstTime = (id) => {
        if (!id) return true;
        if (seenEvents.has(id)) return false;
        seenEvents.set(id, Date.now());
        while (seenEvents.size > 5000) seenEvents.delete(seenEvents.keys().next().value);
        return true;
    };
    const detach = (p) => { Promise.resolve(p).catch((e) => log.warn?.(`[slack] ${e?.name || 'error'}`)); };

    app.command('/vibebuild', async ({ command, ack, respond }) => {
        await ack();
        const actor = await actorFor(command.team_id, command.user_id, command.user_name);
        const isDirect = command.channel_name === 'directmessage' || String(command.channel_id || '').startsWith('D');
        detach(core.handleText({ actor, conv: { team: command.team_id, channel: command.channel_id, user: command.user_id, threadTs: null, isDirect, respond }, text: command.text, viaCommand: true, isDirect }));
    });

    app.event('app_mention', async ({ event, body }) => {
        if (event.bot_id || event.subtype || !event.user || !firstTime(body.event_id)) return;
        const team = body.team_id || event.team;
        const actor = await actorFor(team, event.user);
        const conv = { team, channel: event.channel, user: event.user, threadTs: event.thread_ts || event.ts, broadcast: !event.thread_ts, isDirect: false };
        detach(core.handleText({ actor, conv, text: stripMentions(event.text) }));
    });

    // Direct messages to the app (message.im). Channel messages are not subscribed to: the app only sees what is addressed to it.
    app.event('message', async ({ event, body }) => {
        if (event.channel_type !== 'im' || event.bot_id || event.subtype || !event.user || !firstTime(body.event_id)) return;
        const team = body.team_id || event.team;
        const actor = await actorFor(team, event.user);
        const conv = { team, channel: event.channel, user: event.user, threadTs: event.thread_ts || event.ts, broadcast: false, isDirect: true };
        detach(core.handleText({ actor, conv, text: stripMentions(event.text), isDirect: true }));
    });

    app.action('vb_remix', async ({ ack, body, action }) => {
        await ack();
        const team = body.team?.id || body.user?.team_id;
        const actor = await actorFor(team, body.user?.id, body.user?.name);
        const msg = body.message || {};
        const channel = body.channel?.id || body.container?.channel_id;
        const isDirect = String(channel || '').startsWith('D');
        detach(core.handleRemix({ actor, conv: { team, channel, user: body.user?.id, threadTs: msg.thread_ts || msg.ts, isDirect }, projectId: action?.value }));
    });
    // Link buttons still send an interaction; acknowledge it so Slack shows no error.
    app.action(/^vb_open_\d$/, async ({ ack }) => { await ack(); });

    app.error(async (e) => { log.warn?.(`[slack] ${e?.code || e?.name || 'error'}`); });

    return { router: receiver.router, app, core };
}

export const _test = { renderSlack, stripMentions };
