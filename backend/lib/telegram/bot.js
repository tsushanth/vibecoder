// The Telegram bot: a thin client of the same generation pipeline the apps use.
//
//   webhook update -> handleUpdate() -> (commands | free text) -> builds.start()  == POST /api/projects/generate (same limits,
//   same prompt guard, same fair-use caps, same worker) -> poll builds.progress() == GET /api/projects/:id/progress -> edit the
//   status message with localized phase progress -> send the live preview link.
//
// Everything outside this file is injected (Telegram API, database, build pipeline, suggestions, events), so the whole flow is
// testable with no network. Nothing here stores message text: prompts go to the pipeline and are never written to the bot tables.
import { createWindowLimiter } from '../rateWindow.js';
import { promptLengthBucket } from '../appEvents.js';
import { escapeHtml, cleanText, truncate, clampMessage, t, tPlain, progressBar, languageFromCode } from './format.js';
import { STRINGS, LANGUAGES, NATIVE_NAMES } from './strings.js';
import { isNotAnAppDescription } from './notAnApp.js';

export const PHASES = Object.freeze(['generate', 'validate', 'fix', 'polish', 'verify', 'package']);
const PHASE_KEY = { generate: 'generate', validate: 'validate', fix: 'fix', polish: 'polish', verify: 'verify', package: 'pkg' };

const HEX_CODE = /^[A-Fa-f0-9]{6}$/;
const MAX_PROMPT = 2000;
const DAY = 24 * 60 * 60 * 1000;
const START_PAYLOAD = (p) => {
    if (!p) return 'none';
    if (p === 'app' || p === 'app_card' || p === 'app_build' || p === 'app_settings' || p === 'web' || p === 'web_home' || p === 'web_connect') return p;
    if (/^link_/i.test(p)) return 'link';
    return 'other';
};

export const DEFAULT_CONFIG = Object.freeze({
    botUsername: 'Vibebuilder_bot',
    webBase: 'https://vibebuild.cc',
    pollMs: 5000,                 // progress poll interval
    editMinMs: 2500,              // never edit the status message more often than this
    maxWaitMs: 12 * 60 * 1000,    // stop following a build after this long (it may still finish; /apps shows it)
    previewWaitMs: 45_000,        // ready -> preview_url is set a little later by the deploy step
    msgPerMin: 20,                // incoming messages per chat per minute
    chatBuildsPerHour: 8,         // builds per chat per hour (the server's own per-user limit still applies on top)
    anonBuildsPerDay: 3,          // builds per UNLINKED chat per day; linking an account lifts this to the server's fair-use cap
    anonBuildsGlobalPerDay: 20,   // circuit breaker: unlinked builds across all chats per day (20 x the 0.10 booked per build is the anonymous-chat pool of the daily budget)
    maxActiveBuilds: 12,          // builds followed at once by this process
    ideas: 3,
    chatCacheMs: 10 * 60 * 1000,
    userCacheMs: 60 * 1000,
    pruneEveryMs: 6 * 60 * 60 * 1000,
    resumeWindowMs: 15 * 60 * 1000,
    answerWindowMs: 60 * 60 * 1000, // how long a typed message counts as the answer to the last question (buttons keep working)
});
const MAX_ANSWER = 1000;

/**
 * @param {object} deps
 * @param {ReturnType<import('./api.js').createTelegramApi>} deps.api
 * @param {any} deps.db supabase client
 * @param {ReturnType<import('../telegramLink.js').createLinkService>} deps.link
 * @param {{ start: Function, answer: Function, progress: Function }} deps.builds
 * @param {{ fetch: Function }} deps.suggestions
 * @param {{ emit: Function }} deps.events
 */
export function createBot({ api, db, link, builds, suggestions, events, config = {}, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = console }) {
    const cfg = { ...DEFAULT_CONFIG, ...config };
    const seen = new Map();            // update_id -> ts
    const chats = new Map();           // telegram id -> { row, at }
    const userCache = new Map();       // telegram id -> { value, at }
    const active = new Map();          // telegram id -> { projectId, messageId, startedAt, cancelled, lang }
    const ideas = new Map();           // telegram id -> { items, at }
    const floodNotified = new Map();   // telegram id -> ts
    const questions = new Map();       // telegram id -> { projectId, round, options, at }: the question waiting for this chat's answer
    const openCards = new Map();       // telegram id -> { projectId, items, messages: { messageId: index }, at }: open questions shown after a build
    const openTyping = new Map();      // telegram id -> { projectId, index, at }: "type your own" was tapped; the next text is the answer

    const msgs = createWindowLimiter({ windowMs: 60_000, max: cfg.msgPerMin, now });
    const hourly = createWindowLimiter({ windowMs: 60 * 60 * 1000, max: cfg.chatBuildsPerHour, now });
    const anonDaily = createWindowLimiter({ windowMs: DAY, max: cfg.anonBuildsPerDay, now });
    const anonGlobal = createWindowLimiter({ windowMs: DAY, max: cfg.anonBuildsGlobalPerDay, maxKeys: 1, now });
    let lastPrune = now();

    const safe = async (fn, fallback = null) => { try { return await fn(); } catch (e) { log.warn?.(`[telegram-bot] ${e?.name || 'error'}: ${String(e?.message || '').replace(/bot\d+:[\w-]+/g, 'bot***').slice(0, 120)}`); return fallback; } };
    const send = (chatId, text, extra) => safe(() => api.sendMessage(chatId, clampMessage(text), extra));
    const edit = (chatId, messageId, text, extra) => safe(() => api.editMessageText(chatId, messageId, clampMessage(text), extra));

    // ---------------------------------------------------------------- chats and identity
    async function loadChat(from) {
        const id = String(from.id);
        const hit = chats.get(id);
        if (hit && now() - hit.at < cfg.chatCacheMs) return hit.row;
        let row = null;
        const { data, error } = await safe(() => db.from('telegram_chats').select('*').eq('telegram_id', id).maybeSingle(), { data: null, error: { code: 'x' } });
        if (!error && data) row = data;
        if (!row) {
            row = {
                telegram_id: id, language: languageFromCode(from.language_code), language_chosen: false, anon_user_id: `tg_${id}`,
                display_name: truncate(cleanText([from.first_name, from.last_name].filter(Boolean).join(' ')), 60) || null,
                username: from.username ? String(from.username).slice(0, 64) : null, start_payload: null, _new: true,
            };
            await safe(() => db.from('telegram_chats').insert({ telegram_id: id, language: row.language, anon_user_id: row.anon_user_id, display_name: row.display_name, username: row.username }));
        }
        if (!LANGUAGES.includes(row.language)) row.language = 'en';
        chats.set(id, { row, at: now() });
        return row;
    }
    const patchChat = (chat, patch) => {
        Object.assign(chat, patch);
        const { _new, ...clean } = patch;
        return safe(() => db.from('telegram_chats').update({ ...clean, updated_at: new Date(now()).toISOString() }).eq('telegram_id', chat.telegram_id));
    };

    /** The account this chat builds as: its linked VibeBuild account, else its own anonymous id. */
    async function resolveUser(chat) {
        const cached = userCache.get(chat.telegram_id);
        if (cached && now() - cached.at < cfg.userCacheMs) return cached.value;
        const { data } = await safe(() => db.from('users').select('user_id, display_name, subscription_tier').eq('telegram_id', chat.telegram_id).maybeSingle(), { data: null });
        const value = data?.user_id
            ? { userId: data.user_id, displayName: data.display_name || chat.display_name || 'Builder', linked: true }
            : { userId: chat.anon_user_id || `tg_${chat.telegram_id}`, displayName: chat.display_name || 'Telegram user', linked: false };
        userCache.set(chat.telegram_id, { value, at: now() });
        return value;
    }

    // projects.creator_id references users(user_id), so the anonymous identity needs a users row before its first build.
    async function ensureAnonUser(chat, user) {
        if (user.linked || chat._anonReady) return true;
        const { error } = await safe(() => db.from('users').upsert({ user_id: user.userId, display_name: truncate(user.displayName, 100), email: null, updated_at: new Date(now()).toISOString() }, { onConflict: 'user_id' }), { error: { code: 'x' } });
        if (!error) chat._anonReady = true;
        return !error;
    }

    const ev = (event, chat, extra = {}) => events.emit(event, { channel: 'telegram', chatId: chat.telegram_id, language: chat.language, ...extra });

    // ---------------------------------------------------------------- update entry point
    async function handleUpdate(update) {
        try {
            const id = update?.update_id;
            if (!Number.isSafeInteger(id)) return { handled: false, reason: 'invalid' };
            if (seen.has(id)) return { handled: false, reason: 'duplicate' };
            seen.set(id, now());
            if (seen.size > 5000) for (const k of [...seen.keys()].slice(0, 1000)) seen.delete(k);
            if (!(await firstDelivery(id))) return { handled: false, reason: 'duplicate' };

            if (update.my_chat_member) { onMyChatMember(update.my_chat_member); return { handled: true }; }
            if (update.callback_query) { await onCallback(update.callback_query); return { handled: true }; }
            const m = update.message;
            if (m && m.from && !m.from.is_bot && m.chat) { await onMessage(m); return { handled: true }; }
            return { handled: false, reason: 'ignored' };
        } catch (e) {
            log.warn?.(`[telegram-bot] update failed: ${e?.name || 'error'}`);
            try {
                const ref = update?.message?.chat?.id ?? update?.callback_query?.from?.id;
                if (ref !== undefined && ref !== null) events.emit('bot_error', { channel: 'telegram', chatId: ref, language: chats.get(String(ref))?.row?.language, props: { error_code: 'HANDLER' } });
            } catch { /* metrics only */ }
            return { handled: false, reason: 'error' };
        }
    }

    /** The person blocked or unblocked the bot (private chats only). Metrics only: no chat row is created or changed. */
    function onMyChatMember(u) {
        try {
            if (u?.chat?.type !== 'private' || !u.new_chat_member) return;
            const status = u.new_chat_member.status;
            const event = status === 'kicked' ? 'bot_blocked' : (status === 'member' && u.old_chat_member?.status === 'kicked') ? 'bot_unblocked' : null;
            if (event) events.emit(event, { channel: 'telegram', chatId: u.chat.id, language: chats.get(String(u.chat.id))?.row?.language });
        } catch { /* metrics only */ }
    }

    async function firstDelivery(id) {
        if (now() - lastPrune > cfg.pruneEveryMs) {
            lastPrune = now();
            safe(() => db.from('telegram_updates').delete().lt('received_at', new Date(now() - 3 * DAY).toISOString()));
        }
        const { error } = await safe(() => db.from('telegram_updates').insert({ update_id: id }), { error: null });
        return !(error && error.code === '23505'); // any other failure (table missing, timeout) fails open: the in-memory check already ran
    }

    async function floodOk(chatId) {
        if (msgs.hit(String(chatId))) return true;
        const last = floodNotified.get(String(chatId)) || 0;
        if (now() - last > 60_000) { floodNotified.set(String(chatId), now()); return 'notify'; }
        return false;
    }

    async function onMessage(m) {
        const chat = await loadChat(m.from);
        const flood = await floodOk(m.chat.id);
        if (flood !== true) {
            ev('rate_limited', chat, { props: { cap: 'chat_flood' } });
            if (flood === 'notify') await send(m.chat.id, t(chat.language, 'slow'));
            return;
        }
        const isNew = !!chat._new; delete chat._new;
        const text = typeof m.text === 'string' ? cleanText(m.text) : '';
        const cmd = text.startsWith('/') ? parseCommand(text) : null;
        ev('update_received', chat, { props: { command: cmd ? (['start', 'apps', 'language', 'link', 'stop', 'help'].includes(cmd.name) ? cmd.name : 'unknown') : (text ? 'text' : 'unknown'), new_chat: isNew } });

        if (m.chat.type !== 'private') { await send(m.chat.id, t(chat.language, 'privateOnly')); return; }
        if (cmd && cmd.foreign) return; // addressed to another bot
        if (cmd) return runCommand(chat, m, cmd, isNew);
        if (!text) { ev('unsupported_message', chat); await send(m.chat.id, t(chat.language, 'textOnly')); return; }
        if (HEX_CODE.test(text)) return doLink(chat, m.from, text);
        // While a question is waiting, what the person types is the answer: an option's number, or their own words.
        const pending = openQuestion(chat.telegram_id);
        const n = pending && /^([1-4])[.)]?$/.exec(text);
        if (n && Number(n[1]) <= pending.options.length) return answerBuild(chat, m.from, pending, { option: Number(n[1]) - 1 }, 'text');
        // An open question (shown after a build): "type your own" was tapped, or the person replied to the question's message.
        const typing = openTypingFor(chat.telegram_id, m.reply_to_message?.message_id);
        if (typing && text.length <= 300) return answerOpen(chat, m.from, typing.projectId, typing.index, { text }, 'text');
        // "delete", "ok", "hello" and the like: show what the bot can do instead of building an app named after the word.
        if (isNotAnAppDescription(text)) { ev('help', chat, { props: { command: 'text' } }); return send(m.chat.id, t(chat.language, 'help')); }
        if (pending && text.length <= MAX_ANSWER) return answerBuild(chat, m.from, pending, { text }, 'text');
        return startBuild(chat, m.from, text, 'text');
    }

    function parseCommand(text) {
        const mm = /^\/([A-Za-z_]{1,32})(?:@(\w+))?(?:\s+([\s\S]*))?$/.exec(text);
        if (!mm) return { name: 'unknown', arg: '' };
        const target = mm[2];
        return { name: mm[1].toLowerCase(), arg: (mm[3] || '').trim(), foreign: !!target && target.toLowerCase() !== cfg.botUsername.toLowerCase() };
    }

    async function runCommand(chat, m, cmd, isNew) {
        switch (cmd.name) {
            case 'start': return cmdStart(chat, m, cmd.arg, isNew);
            case 'apps': return cmdApps(chat, m);
            case 'language': return cmdLanguage(chat, m);
            case 'link': return cmdLink(chat, m, cmd.arg);
            case 'stop': return cmdStop(chat, m);
            case 'help': ev('help', chat); return send(m.chat.id, t(chat.language, 'help'));
            default: return send(m.chat.id, t(chat.language, 'help'));
        }
    }

    // ---------------------------------------------------------------- commands
    async function cmdStart(chat, m, payload, isNew) {
        const bucket = START_PAYLOAD(payload);
        if (!chat.start_payload) patchChat(chat, { start_payload: bucket });
        ev('start', chat, { props: { start_payload: bucket, new_chat: isNew } });
        const linkMatch = /^link_([A-Fa-f0-9]{6})$/.exec(payload || '');
        if (linkMatch) return doLink(chat, m.from, linkMatch[1]);

        safe(() => api.sendChatAction(m.chat.id));
        const name = truncate(cleanText(m.from.first_name || m.from.username || ''), 40) || '\u{1F44B}';
        let items = await safe(() => suggestions.fetch(chat.language, cfg.ideas), []);
        items = (Array.isArray(items) ? items : []).filter((i) => i && typeof i.prompt === 'string' && i.prompt.trim()).slice(0, cfg.ideas);
        if (items.length) ideas.set(chat.telegram_id, { items, at: now() });
        const reply_markup = items.length
            ? { inline_keyboard: items.map((it, i) => [{ text: truncate(cleanText(it.label || it.prompt), 56), callback_data: `i:${i}` }]) }
            : undefined;
        await send(m.chat.id, t(chat.language, 'welcome', { name }), reply_markup ? { reply_markup } : undefined);
    }

    async function cmdApps(chat, m) {
        const user = await resolveUser(chat);
        const ids = [...new Set([user.userId, chat.anon_user_id].filter(Boolean))];
        const { data } = await safe(() => db.from('projects').select('id, title, status, preview_url').in('creator_id', ids).order('created_at', { ascending: false }).limit(5), { data: [] });
        const rows = Array.isArray(data) ? data : [];
        ev('apps_listed', chat, { userId: user.userId, props: { linked: user.linked } });
        const dash = { reply_markup: { inline_keyboard: [[{ text: tPlain(chat.language, 'openApp'), url: `${cfg.webBase}/dashboard` }]] } };
        if (!rows.length) return send(m.chat.id, t(chat.language, 'appsEmpty'));
        const lines = rows.map((p, i) => {
            const title = escapeHtml(truncate(cleanText(p.title || '...'), 60));
            const icon = p.status === 'ready' ? '✅' : p.status === 'failed' ? '❌' : p.status === 'question' ? '\u{2753}' : '⏳';
            const shown = p.status === 'ready' && /^https:\/\//.test(p.preview_url || '') ? `<a href="${escapeHtml(p.preview_url)}">${title}</a>` : title;
            return `${i + 1}. ${icon} ${shown}`;
        });
        return send(m.chat.id, `<b>${t(chat.language, 'appsTitle')}</b>\n\n${lines.join('\n')}`, dash);
    }

    async function cmdLanguage(chat, m) {
        const buttons = LANGUAGES.map((code) => ({ text: NATIVE_NAMES[code], callback_data: `l:${code}` }));
        const rows = []; for (let i = 0; i < buttons.length; i += 3) rows.push(buttons.slice(i, i + 3));
        return send(m.chat.id, t(chat.language, 'langPrompt'), { reply_markup: { inline_keyboard: rows } });
    }

    async function cmdLink(chat, m, arg) {
        if (arg && HEX_CODE.test(arg)) return doLink(chat, m.from, arg);
        const user = await resolveUser(chat);
        if (user.linked) return send(m.chat.id, t(chat.language, 'alreadyLinked', { name: user.displayName }));
        ev('link_started', chat);
        const url = `${cfg.webBase}/connect?tg_id=${encodeURIComponent(chat.telegram_id)}&src=tg`;
        return send(m.chat.id, t(chat.language, 'linkIntro'), { reply_markup: { inline_keyboard: [[{ text: tPlain(chat.language, 'linkButton'), url }]] } });
    }

    async function cmdStop(chat, m) {
        const a = active.get(chat.telegram_id);
        if (!a) return send(m.chat.id, t(chat.language, 'nothingToStop'));
        a.cancelled = true;
        active.delete(chat.telegram_id);
        patchChat(chat, { active_project_id: null, active_message_id: null, active_started_at: null });
        ev('build_stopped', chat, { projectId: a.projectId });
        if (a.messageId) await edit(m.chat.id, a.messageId, t(chat.language, 'stopped'));
        else await send(m.chat.id, t(chat.language, 'stopped'));
    }

    async function doLink(chat, from, code) {
        const r = await link.consume({ code, key: `tg:${chat.telegram_id}`, telegramId: chat.telegram_id, telegramUsername: from.username || null });
        if (!r.ok) {
            ev('link_failed', chat, { props: { error_code: r.status === 429 ? 'LIMIT' : 'REJECTED' } });
            return send(chat.telegram_id, t(chat.language, r.status === 429 ? 'slow' : 'linkBad'));
        }
        userCache.delete(chat.telegram_id);
        // Builds made anonymously from this chat move to the real account, so they appear in the app.
        if (chat.anon_user_id && chat.anon_user_id !== r.userId) {
            await safe(() => db.from('projects').update({ creator_id: r.userId }).eq('creator_id', chat.anon_user_id));
        }
        ev('link_done', chat, { userId: r.userId });
        return send(chat.telegram_id, t(chat.language, 'linkOk', { name: r.displayName }));
    }

    // ---------------------------------------------------------------- callbacks
    async function onCallback(cq) {
        if (!cq.from || cq.from.is_bot) return;
        const chat = await loadChat(cq.from);
        const isNew = !!chat._new; delete chat._new;
        safe(() => api.answerCallbackQuery(cq.id));
        const chatId = cq.message?.chat?.id ?? cq.from.id;
        const flood = await floodOk(chatId);
        if (flood !== true) { ev('rate_limited', chat, { props: { cap: 'chat_flood' } }); return; }
        ev('update_received', chat, { props: { command: 'callback', new_chat: isNew } });
        const data = String(cq.data || '');
        let mm;
        if ((mm = /^l:([A-Za-z]{2}(?:-[A-Za-z]{2})?)$/.exec(data)) && LANGUAGES.includes(mm[1])) {
            const from_language = chat.language;
            await patchChat(chat, { language: mm[1], language_chosen: true });
            ev('language_changed', chat, { props: { from_language } });
            const text = t(chat.language, 'langSet');
            if (cq.message?.message_id) await edit(chatId, cq.message.message_id, text); else await send(chatId, text);
            return;
        }
        if ((mm = /^q:([A-Za-z0-9-]{1,40}):(\d):([0-3]|o)$/.exec(data))) {
            const [, projectId, round, choice] = mm;
            const known = questions.get(chat.telegram_id);
            const pending = { ...(known?.projectId === projectId ? known : { projectId, options: [] }), round: Number(round), at: now() };
            if (choice === 'o') { questions.set(chat.telegram_id, pending); await send(chatId, t(chat.language, 'askType')); return; }
            return answerBuild(chat, cq.from, pending, { option: Number(choice) }, 'callback');
        }
        if ((mm = /^oq:([A-Za-z0-9-]{1,40}):(\d):(\d|o)$/.exec(data))) {
            const [, projectId, index, choice] = mm;
            if (choice === 'o') {
                openTyping.set(chat.telegram_id, { projectId, index: Number(index), at: now() });
                await send(chatId, t(chat.language, 'askType'));
                return;
            }
            return answerOpen(chat, cq.from, projectId, Number(index), { optionIndex: Number(choice) }, 'callback', cq.message?.message_id);
        }
        if ((mm = /^i:(\d)$/.exec(data))) {
            const offered = ideas.get(chat.telegram_id);
            const item = offered && now() - offered.at < 60 * 60 * 1000 ? offered.items[Number(mm[1])] : null;
            if (!item) { await send(chatId, t(chat.language, 'ideasExpired')); return; }
            ev('idea_picked', chat, { props: { idea_index: Number(mm[1]) } });
            return startBuild(chat, cq.from, cleanText(item.prompt).slice(0, MAX_PROMPT), 'idea');
        }
    }

    // ---------------------------------------------------------------- builds
    async function startBuild(chat, from, prompt, via) {
        const chatId = chat.telegram_id;
        const lang = chat.language;
        if (prompt.length > MAX_PROMPT) return send(chatId, t(lang, 'tooLong'));
        if (active.has(chatId)) { ev('rate_limited', chat, { props: { cap: 'active_build' } }); return send(chatId, t(lang, 'busy')); }
        if (hourly.count(chatId) >= cfg.chatBuildsPerHour) { ev('rate_limited', chat, { props: { cap: 'hourly_chat' } }); return send(chatId, t(lang, 'limit')); }
        const user = await resolveUser(chat);
        if (!user.linked) {
            if (anonDaily.count(chatId) >= cfg.anonBuildsPerDay) { ev('rate_limited', chat, { userId: user.userId, props: { cap: 'anon_daily' } }); return send(chatId, t(lang, 'anonCap')); }
            if (anonGlobal.count('all') >= cfg.anonBuildsGlobalPerDay) { ev('rate_limited', chat, { userId: user.userId, props: { cap: 'anon_global_daily' } }); return send(chatId, t(lang, 'limit')); }
        }
        if (active.size >= cfg.maxActiveBuilds) { ev('rate_limited', chat, { userId: user.userId, props: { cap: 'global_active' } }); return send(chatId, escapeHtml(STRINGS[lang]?.capacity || STRINGS.en.capacity)); }

        const slot = { projectId: null, messageId: null, startedAt: now(), cancelled: false, lang };
        active.set(chatId, slot); // reserved before any await: a second message cannot start a second build
        const statusMsg = await send(chatId, t(lang, 'confirm', { prompt: truncate(prompt.replace(/\s+/g, ' '), 200) }));
        slot.messageId = statusMsg?.message_id ?? null;
        if (!statusMsg) { active.delete(chatId); return; }

        if (!(await ensureAnonUser(chat, user))) { active.delete(chatId); await edit(chatId, slot.messageId, t(lang, 'failed')); ev('build_failed', chat, { userId: user.userId, props: { error_code: 'DISPATCH' } }); return; }
        const r = await safe(() => builds.start({ prompt, userId: user.userId, userName: truncate(user.displayName, 80), lang }), { ok: false, status: 500 });
        if (!r?.ok || !r.projectId) {
            active.delete(chatId);
            const status = Number(r?.status) || 500;
            const [key, code, cap] = status === 429 ? [r?.systemBusy ? 'capacity' : 'limit', r?.systemBusy ? 'BUSY' : 'LIMIT', 'server_429'] : status === 400 ? ['rejected', 'REJECTED'] : ['failed', 'DISPATCH'];
            if (cap) ev('rate_limited', chat, { userId: user.userId, props: { cap } });
            await edit(chatId, slot.messageId, key === 'capacity' ? escapeHtml(STRINGS[lang]?.capacity || STRINGS.en.capacity) : t(lang, key));
            ev('build_failed', chat, { userId: user.userId, props: { error_code: code, prompt_length_bucket: promptLengthBucket(prompt.length) } });
            return;
        }
        slot.projectId = r.projectId;
        questions.delete(chatId); // a new build: what is typed next is not an answer to an older question
        hourly.hit(chatId);
        if (!user.linked) { anonDaily.hit(chatId); anonGlobal.hit('all'); }
        patchChat(chat, { active_project_id: r.projectId, active_message_id: slot.messageId, active_started_at: new Date(slot.startedAt).toISOString() });
        ev('build_queued', chat, { userId: user.userId, projectId: r.projectId, props: { prompt_length_bucket: promptLengthBucket(prompt.length), linked: user.linked, command: via === 'idea' ? 'callback' : 'text' } });
        watch(chat, slot, user).catch(() => {});
    }

    // ---------------------------------------------------------------- ask, then build
    function openQuestion(chatId) {
        const q = questions.get(chatId);
        if (q && now() - q.at >= cfg.answerWindowMs) { questions.delete(chatId); return null; }
        return q || null;
    }

    /** The build came back as a question: the options as buttons, plus "something else" for the person's own words. */
    async function showQuestion(chat, slot, user, question) {
        const chatId = chat.telegram_id;
        const lang = slot.lang;
        const options = question.options.slice(0, 4);
        questions.set(chatId, { projectId: slot.projectId, round: question.round, options, at: now() });
        const key = `q:${slot.projectId}:${question.round}`;
        const keyboard = options.map((o, i) => [{ text: truncate(cleanText(`${i + 1}. ${o.label}`), 56), callback_data: `${key}:${i}` }]);
        keyboard.push([{ text: tPlain(lang, 'askOther'), callback_data: `${key}:o` }]);
        const list = options.map((o, i) => `${i + 1}. <b>${escapeHtml(o.label)}</b>${o.result ? `\n${escapeHtml(o.result)}` : ''}`).join('\n\n');
        if (slot.messageId) await edit(chatId, slot.messageId, '\u{2753}');
        // A new message (not an edit) so the person's phone actually notifies them.
        await send(chatId, `\u{2753} <b>${escapeHtml(question.question)}</b>\n\n${list}\n\n${t(lang, 'askTap')}`, { reply_markup: { inline_keyboard: keyboard } });
        ev('question_shown', chat, { userId: user?.userId, projectId: slot.projectId, props: { duration_ms: now() - slot.startedAt } });
    }

    /** Builds the answer in the question's own project. The question already counted against this chat's build caps. */
    async function answerBuild(chat, from, pending, answer, via) {
        const chatId = chat.telegram_id;
        const lang = chat.language;
        if (active.has(chatId)) { ev('rate_limited', chat, { props: { cap: 'active_build' } }); return send(chatId, t(lang, 'busy')); }
        const user = await resolveUser(chat);
        if (active.size >= cfg.maxActiveBuilds) { ev('rate_limited', chat, { userId: user.userId, props: { cap: 'global_active' } }); return send(chatId, escapeHtml(STRINGS[lang]?.capacity || STRINGS.en.capacity)); }
        const slot = { projectId: null, messageId: null, startedAt: now(), cancelled: false, lang };
        active.set(chatId, slot);
        const chosen = answer.text ?? pending.options[answer.option]?.label ?? String(answer.option + 1);
        const statusMsg = await send(chatId, t(lang, 'confirm', { prompt: truncate(chosen.replace(/\s+/g, ' '), 200) }));
        slot.messageId = statusMsg?.message_id ?? null;
        if (!statusMsg) { active.delete(chatId); return; }
        const r = await safe(() => builds.answer({ projectId: pending.projectId, userId: user.userId, round: pending.round, ...answer }), { ok: false, status: 500 });
        if (!r?.ok) {
            active.delete(chatId);
            const status = Number(r?.status) || 500;
            if (status === 409 || status === 404 || status === 403) { questions.delete(chatId); await edit(chatId, slot.messageId, t(lang, 'askGone')); return; }
            const [key, code] = status === 429 ? ['limit', 'LIMIT'] : status === 400 ? ['rejected', 'REJECTED'] : ['failed', 'DISPATCH'];
            await edit(chatId, slot.messageId, t(lang, key));
            ev('build_failed', chat, { userId: user.userId, projectId: pending.projectId, props: { error_code: code } });
            return;
        }
        questions.delete(chatId);
        slot.projectId = pending.projectId;
        patchChat(chat, { active_project_id: slot.projectId, active_message_id: slot.messageId, active_started_at: new Date(slot.startedAt).toISOString() });
        ev('question_answered', chat, { userId: user.userId, projectId: slot.projectId, props: { command: answer.text ? 'text' : via } });
        watch(chat, slot, user).catch(() => {});
    }

    // ---------------------------------------------------------------- questions that don't stop the build
    function openTypingFor(chatId, replyTo) {
        const typed = openTyping.get(chatId);
        if (typed && now() - typed.at < cfg.answerWindowMs) return typed;
        if (typed) openTyping.delete(chatId);
        const cards = openCards.get(chatId);
        if (replyTo && cards && cards.messages[replyTo] !== undefined && now() - cards.at < cfg.answerWindowMs) return { projectId: cards.projectId, index: cards.messages[replyTo] };
        return null;
    }

    /** The app is ready: each open question as its own message, the recommended answer marked, plus "type your own" where it fits. */
    async function showOpenQuestions(chat, slot, user, items) {
        const chatId = chat.telegram_id;
        const lang = slot.lang;
        const cards = { projectId: slot.projectId, items, messages: {}, at: now() };
        openCards.set(chatId, cards);
        await send(chatId, `<b>${t(lang, 'oqHeading')}</b>\n${t(lang, 'oqIntro')}`);
        for (const [index, q] of items.entries()) {
            if (q?.status !== 'open' || !Array.isArray(q.options)) continue;
            const key = `oq:${slot.projectId}:${index}`;
            const keyboard = q.options.slice(0, 4).map((o, i) => [{ text: truncate(cleanText(o.recommended ? `\u2714 ${o.label} (${tPlain(lang, 'oqRecommended')})` : o.label), 60), callback_data: `${key}:${i}` }]);
            if (q.free) keyboard.push([{ text: `\u270F\uFE0F ${tPlain(lang, 'oqTypeOwn')}`, callback_data: `${key}:o` }]);
            const sent = await send(chatId, `\u2754 <b>${escapeHtml(truncate(cleanText(q.question), 200))}</b>\n<i>${t(lang, 'oqUsing', { value: truncate(cleanText(q.usingNow || ''), 80) })}</i>`, { reply_markup: { inline_keyboard: keyboard } });
            if (sent?.message_id) cards.messages[sent.message_id] = index;
        }
        ev('open_questions_shown', chat, { userId: user?.userId, projectId: slot.projectId, props: { count: items.length } });
    }

    /** An answer to an open question: the default is kept with no change; anything else is a change to the app (not counted). */
    async function answerOpen(chat, from, projectId, index, answer, via, messageId = null) {
        const chatId = chat.telegram_id;
        const lang = chat.language;
        openTyping.delete(chatId);
        const user = await resolveUser(chat);
        let cards = openCards.get(chatId);
        if (!cards || cards.projectId !== projectId) {
            const items = await safe(() => builds.openQuestions({ projectId, userId: user.userId, locale: lang }), null);
            if (!items) { await send(chatId, t(lang, 'oqGone')); return; }
            cards = { projectId, items, messages: {}, at: now() };
            openCards.set(chatId, cards);
        }
        const q = cards.items[index];
        if (!q || q.status !== 'open') { await send(chatId, t(lang, 'oqGone')); return; }
        const option = answer.optionIndex !== undefined ? q.options[answer.optionIndex] : null;
        if (answer.optionIndex !== undefined && !option) return;
        const say = (text) => (messageId ? edit(chatId, messageId, text) : send(chatId, text));
        const label = option ? option.label : answer.text;
        if (option?.recommended) {
            const r = await safe(() => builds.keepOpen({ projectId, userId: user.userId, questionId: q.id }), { ok: false, status: 500 });
            if (r.ok) { q.status = 'kept'; await say(`\u2714 ${t(lang, 'oqKept', { value: truncate(cleanText(label), 80) })}`); } else await say(t(lang, r.status === 409 ? 'oqGone' : 'oqFailed'));
            ev('open_question_answered', chat, { userId: user.userId, projectId, props: { command: via } });
            return;
        }
        q.status = 'changing';
        await say(`<b>${escapeHtml(truncate(cleanText(q.question), 200))}</b>\n\u27A1\uFE0F ${escapeHtml(truncate(cleanText(label), 200))}\n\n\u23F3 ${t(lang, 'oqChanging')}`);
        const openAnswer = { questionId: q.id, ...(option ? { option: option.id } : { text: answer.text }) };
        const r = await safe(() => builds.tweak({ projectId, userId: user.userId, text: truncate(cleanText(label), 200), openAnswer }), { ok: false, status: 500 });
        ev('open_question_answered', chat, { userId: user.userId, projectId, props: { command: via } });
        if (r?.ok && !r.reply) {
            q.status = 'answered';
            await send(chatId, `\u2705 ${t(lang, 'oqAnswered')}`);
            return;
        }
        q.status = r?.status === 409 ? 'answered' : 'open';
        await send(chatId, t(lang, r?.status === 409 ? 'oqGone' : r?.status === 400 ? 'rejected' : 'oqFailed'));
    }

    // stageText: this app's own line for the stage (API PROGRESS_TEXT_ENABLED, lib/progressText.js), in the request's language.
    function statusText(lang, phase, percent, stageText = null) {
        const idx = Math.max(0, PHASES.indexOf(phase));
        const lines = PHASES.map((p, i) => `${i < idx ? '✅' : i === idx ? '▶️' : '▫️'} ${escapeHtml(STRINGS[lang]?.[PHASE_KEY[p]] || STRINGS.en[PHASE_KEY[p]])}`);
        const own = typeof stageText === 'string' && stageText.trim() ? `\n\n<i>${escapeHtml(truncate(cleanText(stageText), 160))}</i>` : '';
        return `⚙️ <b>${escapeHtml(STRINGS[lang]?.working || STRINGS.en.working)}</b>\n\n${lines.join('\n')}${own}\n\n${progressBar(percent)}`;
    }

    /** Follows one build to its end. Resumable: everything it needs is in `slot`, `chat` and `user`. */
    async function watch(chat, slot, user) {
        const chatId = chat.telegram_id;
        const lang = slot.lang;
        let lastText = ''; let lastEdit = 0;
        const finish = () => {
            if (active.get(chatId) === slot) active.delete(chatId);
            patchChat(chat, { active_project_id: null, active_message_id: null, active_started_at: null });
        };
        while (!slot.cancelled && now() - slot.startedAt < cfg.maxWaitMs) {
            await sleep(cfg.pollMs);
            if (slot.cancelled) return;
            // selfTest: the list of what the build server tried on the new app (lib/selfTest.js); lang: this chat's language, used when the request's own cannot be told
            const prog = await safe(() => builds.progress(slot.projectId, undefined, ['ask', 'notes', 'answer', 'openQuestions', 'selfTest'], lang), null);
            if (!prog) continue;
            if (prog.status === 'failed') {
                finish();
                if (slot.messageId) await edit(chatId, slot.messageId, t(lang, 'failed')); else await send(chatId, t(lang, 'failed'));
                ev('build_failed', chat, { userId: user?.userId, projectId: slot.projectId, props: { error_code: await failureCode(slot.projectId), duration_ms: now() - slot.startedAt } });
                return;
            }
            if (prog.status === 'ready') {
                finish();
                await deliver(chat, slot, user, prog.notes, prog.selfTest);
                if (Array.isArray(prog.openQuestions) && prog.openQuestions.some((q) => q?.status === 'open')) await showOpenQuestions(chat, slot, user, prog.openQuestions);
                return;
            }
            if (prog.status === 'reply' && prog.reply) {
                finish();
                // Nothing was built, so nothing is counted against this chat's builds.
                hourly.release(chatId);
                if (!user?.linked) { anonDaily.release(chatId); anonGlobal.release('all'); }
                const words = escapeHtml(truncate(cleanText(prog.reply), 1200));
                if (slot.messageId) await edit(chatId, slot.messageId, words); else await send(chatId, words);
                ev('answer_shown', chat, { userId: user?.userId, projectId: slot.projectId, props: { duration_ms: now() - slot.startedAt } });
                return;
            }
            if (prog.status === 'question' && prog.question?.options?.length) {
                finish();
                await showQuestion(chat, slot, user, prog.question);
                return;
            }
            const text = statusText(lang, prog.phase, prog.percent, prog.stageText);
            if (text !== lastText && now() - lastEdit >= cfg.editMinMs && slot.messageId) {
                lastText = text; lastEdit = now();
                await edit(chatId, slot.messageId, text);
            }
        }
        if (slot.cancelled) return;
        finish();
        await send(chatId, t(lang, 'slowBuild'));
    }

    async function failureCode(projectId) {
        const { data } = await safe(() => db.from('projects').select('error_reason').eq('id', projectId).maybeSingle(), { data: null });
        const reason = String(data?.error_reason || '');
        if (/DISPATCH/i.test(reason)) return 'DISPATCH';
        if (/WORKER/i.test(reason)) return 'WORKER';
        if (/TIMEOUT/i.test(reason)) return 'TIMEOUT';
        return 'UNKNOWN';
    }

    // The builder's own words, already in the language of the request, so no labels are translated: changed, not checked, next.
    function notesText(notes) {
        const lines = [['\u{1F6E0}', notes?.changed], ['\u{2754}', notes?.unchecked], ['\u{27A1}\u{FE0F}', notes?.next]];
        return lines.filter(([, v]) => typeof v === 'string' && v.trim()).map(([icon, v]) => `${icon} ${escapeHtml(truncate(cleanText(v), 400))}`).join('\n\n');
    }

    // What the build server tried on the new app (lib/selfTest.js), in the payload's own language: its headings come with the sentences,
    // so the block never mixes two languages. ✅ passed, 🔧 fixed automatically, ❌ did not work, ▫️ could not be tried.
    function selfTestText(st) {
        if (!st || typeof st !== 'object') return '';
        const line = (icon, v) => `${icon} ${escapeHtml(truncate(cleanText(String(v || '')), 200))}`;
        const block = (heading, lines) => (lines.length ? `<b>${escapeHtml(cleanText(String(heading || '')))}</b>\n${lines.join('\n')}` : '');
        const list = (v) => (Array.isArray(v) ? v.slice(0, 8) : []);
        const tested = list(st.tested).map((x) => line(x?.status === 'repaired' ? '\u{1F527}' : '\u{2705}', x?.text));
        const failed = list(st.failed).map((x) => line('\u{274C}', x?.text));
        const untested = list(st.untested).map((x) => line('\u{25AB}\u{FE0F}', x));
        return [block(st.headings?.tested, tested), block(st.headings?.failed, failed), block(st.headings?.untested, untested)].filter(Boolean).join('\n\n');
    }

    async function deliver(chat, slot, user, notes, selfTest = null) {
        const chatId = chat.telegram_id;
        const lang = slot.lang;
        let row = null;
        const until = now() + cfg.previewWaitMs;
        for (;;) {
            const { data } = await safe(() => db.from('projects').select('id, title, preview_url').eq('id', slot.projectId).maybeSingle(), { data: null });
            row = data;
            if (row?.preview_url || now() >= until) break;
            await sleep(Math.min(3000, cfg.pollMs));
        }
        const title = escapeHtml(truncate(cleanText(row?.title || ''), 80));
        const buttons = [];
        const preview = /^https:\/\//.test(row?.preview_url || '') ? row.preview_url : null;
        if (preview) buttons.push([{ text: tPlain(lang, 'preview'), url: preview }]);
        buttons.push([{ text: tPlain(lang, 'openApp'), url: `${cfg.webBase}/project/${encodeURIComponent(slot.projectId)}` }]);
        if (slot.messageId) await edit(chatId, slot.messageId, `✅ <b>${escapeHtml(STRINGS[lang]?.ready || STRINGS.en.ready)}</b>`);
        // A new message (not an edit) so the person's phone actually notifies them.
        await send(chatId, `\u{1F389} <b>${escapeHtml(STRINGS[lang]?.ready || STRINGS.en.ready)}</b>${title ? `\n${title}` : ''}${preview ? `\n\n${escapeHtml(preview)}` : ''}${notesText(notes) ? `\n\n${notesText(notes)}` : ''}${selfTestText(selfTest) ? `\n\n${selfTestText(selfTest)}` : ''}`, { reply_markup: { inline_keyboard: buttons } });
        ev('build_finished', chat, { userId: user?.userId, projectId: slot.projectId, props: { duration_ms: now() - slot.startedAt, linked: !!user?.linked } });
    }

    /** After a restart or deploy: pick up builds that were being followed, so their owners still get the link. */
    async function resumeActive() {
        const since = new Date(now() - cfg.resumeWindowMs).toISOString();
        const { data } = await safe(() => db.from('telegram_chats').select('*').not('active_project_id', 'is', null).gte('active_started_at', since), { data: [] });
        let resumed = 0;
        for (const row of Array.isArray(data) ? data : []) {
            if (active.has(row.telegram_id)) continue;
            const chat = { ...row };
            chats.set(row.telegram_id, { row: chat, at: now() });
            const slot = { projectId: row.active_project_id, messageId: row.active_message_id, startedAt: Date.parse(row.active_started_at) || now(), cancelled: false, lang: LANGUAGES.includes(row.language) ? row.language : 'en' };
            active.set(row.telegram_id, slot);
            resolveUser(chat).then((user) => watch(chat, slot, user)).catch(() => {});
            resumed++;
        }
        return resumed;
    }

    return { handleUpdate, resumeActive, _state: () => ({ active: active.size, chats: chats.size, seen: seen.size }) };
}
