// The Slack and Google Chat apps share this core: build an app from a message, follow it, post the live link as a card, apply
// "change X" replies in the app's thread as tweaks, make a private copy with the Remix button, and link a chat identity to a
// VibeBuild account with the same one-time codes the Telegram bot uses.
//
// The platform adapters (slack.js, gchat.js) turn incoming requests into calls here and render the neutral views this file
// produces (text, buttons, an app card). Builds, tweaks and copies go through the API's own routes over loopback
// (lib/telegram/pipeline.js), so every limit, prompt guard and cost check of the apps applies unchanged. Message text is passed to
// those routes and never stored here or in the chat tables. All words come from lib/telegram/strings.js.
import { createWindowLimiter } from '../rateWindow.js';
import { promptLengthBucket } from '../appEvents.js';
import { cleanText, truncate, progressBar } from '../telegram/format.js';
import { STRINGS, LANGUAGES } from '../telegram/strings.js';
import { isNotAnAppDescription } from '../telegram/notAnApp.js';

export const PHASES = Object.freeze(['generate', 'validate', 'fix', 'polish', 'verify', 'package']);
const PHASE_KEY = { generate: 'generate', validate: 'validate', fix: 'fix', polish: 'polish', verify: 'verify', package: 'pkg' };
const HEX_CODE = /^[A-Fa-f0-9]{6}$/;
const MAX_PROMPT = 2000;
const DAY = 24 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Slack and Google Chat show no question buttons here, so builds are asked without the 'ask' capability (they build directly).
export const CAPABILITIES = Object.freeze(['notes', 'answer']);

export const DEFAULT_CONFIG = Object.freeze({
    webBase: 'https://vibebuild.cc',
    pollMs: 5000,
    editMinMs: 3000,
    maxWaitMs: 12 * 60 * 1000,
    previewWaitMs: 45_000,
    msgPerMin: 20,
    buildsPerHour: 8,            // per chat identity (the server's own per-user limits apply on top)
    tweaksPerHour: 20,
    anonBuildsPerDay: 3,         // per UNLINKED identity; linking lifts this to the server's fair-use cap
    anonBuildsGlobalPerDay: 20,  // circuit breaker for unlinked builds on this platform
    maxActiveBuilds: 12,
    resumeWindowMs: 15 * 60 * 1000,
});

/** A string with {placeholders} filled, NOT escaped: the adapter escapes for its own format. English when missing. */
export function tx(lang, key, vars = {}) {
    const raw = (STRINGS[lang] || STRINGS.en)[key] ?? STRINGS.en[key] ?? key;
    return raw.replace(/\{(\w+)\}/g, (m, name) => (name in vars ? String(vars[name]) : m));
}

/**
 * @param {object} deps
 * @param {'slack'|'gchat'} deps.channel
 * @param {{ post: Function, update: Function, threadKey: Function, inThread: Function }} deps.messenger
 * @param {ReturnType<import('./store.js').createChatStore>} deps.store
 * @param {ReturnType<import('../telegramLink.js').createLinkService>|null} deps.link
 * @param {{ start: Function, progress: Function, tweak: Function, fork: Function }} deps.builds
 * @param {{ emit: Function }} deps.events
 */
export function createChatCore({ channel, messenger, store, link, builds, events, config = {}, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = console }) {
    const cfg = { ...DEFAULT_CONFIG, ...config };
    const active = new Map(); // actorKey -> slot
    const msgs = createWindowLimiter({ windowMs: 60_000, max: cfg.msgPerMin, now });
    const hourly = createWindowLimiter({ windowMs: 60 * 60 * 1000, max: cfg.buildsPerHour, now });
    const tweakHourly = createWindowLimiter({ windowMs: 60 * 60 * 1000, max: cfg.tweaksPerHour, now });
    const anonDaily = createWindowLimiter({ windowMs: DAY, max: cfg.anonBuildsPerDay, now });
    const anonGlobal = createWindowLimiter({ windowMs: DAY, max: cfg.anonBuildsGlobalPerDay, maxKeys: 1, now });

    const safe = async (fn, fallback = null) => { try { return await fn(); } catch (e) { log.warn?.(`[chatapps:${channel}] ${e?.name || 'error'}: ${String(e?.message || '').slice(0, 120)}`); return fallback; } };
    const post = (conv, view, opts) => safe(() => messenger.post(conv, view, opts));
    const update = (ref, view) => (ref ? safe(() => messenger.update(ref, view)) : null);
    const say = (conv, actor, key, vars) => post(conv, { text: tx(actor.lang, key, vars) }, { private: true });
    const ev = (event, actor, extra = {}) => { try { events.emit(event, { channel, chatId: actor.key, language: actor.lang, ...extra }); } catch { /* metrics only */ } };
    const langOf = (l) => (LANGUAGES.includes(l) ? l : 'en');

    /** The account this identity builds as: its linked VibeBuild account, else its own anonymous id. */
    async function resolveUser(actor) {
        const userId = await safe(() => store.linkedUser(actor.key), null);
        return userId ? { userId, displayName: actor.displayName || 'Builder', linked: true } : { userId: actor.anonId, displayName: actor.displayName || 'Builder', linked: false };
    }
    const ensureUser = (user) => (user.linked ? true : safe(() => store.ensureUser(user.userId, user.displayName), false));

    // ---------------------------------------------------------------- entry points
    /**
     * Text addressed to the app: a slash command's argument, a mention (without the mention) or a direct message.
     * @param {{ actor: {key:string, anonId:string, displayName?:string, lang:string}, conv: any, text: string, viaCommand?: boolean, isDirect?: boolean }} a
     */
    async function handleText({ actor, conv, text, viaCommand = false, isDirect = false }) {
        try {
            actor = { ...actor, lang: langOf(actor.lang) };
            if (!msgs.hit(actor.key)) { ev('rate_limited', actor, { props: { cap: 'chat_flood' } }); return; }
            const clean = cleanText(text);
            const [first, ...rest] = clean.split(/\s+/);
            const word = (first || '').toLowerCase();
            ev('update_received', actor, { props: { command: !clean || word === 'help' ? 'help' : word === 'link' ? 'link' : 'text' } });

            if (!clean || word === 'help') { ev('help', actor); return post(conv, { text: tx(actor.lang, 'chatHelp') }, { private: true }); }
            if (word === 'link') return rest.length ? doLink(actor, conv, rest[0]) : linkIntro(actor, conv);
            if ((isDirect || viaCommand) && HEX_CODE.test(clean)) return doLink(actor, conv, clean);

            // A message in an app's thread changes that app (only its owner's own copy); a new idea builds a new app.
            if (!viaCommand) {
                const where = await safe(() => store.threadApp(messenger.threadKey(conv), actor.key), { own: null, any: false });
                let target = where.own;
                if (!target && isDirect && messenger.dmKey?.(conv)) target = (await safe(() => store.threadApp(messenger.dmKey(conv), actor.key), { own: null })).own;
                if (target) return startTweak(actor, conv, target, clean);
                if (where.any) { ev('tweak_failed', actor, { props: { error_code: 'NOT_OWNER' } }); return say(conv, actor, 'tweakNotOwner'); }
            }
            if (isNotAnAppDescription(clean)) { ev('help', actor, { props: { command: 'text' } }); return post(conv, { text: tx(actor.lang, 'chatHelp') }, { private: true }); }
            return startBuild(actor, conv, clean);
        } catch (e) {
            log.warn?.(`[chatapps:${channel}] handler failed: ${e?.name || 'error'}`);
            ev('bot_error', actor, { props: { error_code: 'HANDLER' } });
        }
    }

    /** The Remix button on an app card: a private copy of that app for whoever tapped it. */
    async function handleRemix({ actor, conv, projectId }) {
        try {
            actor = { ...actor, lang: langOf(actor.lang) };
            if (!msgs.hit(actor.key)) { ev('rate_limited', actor, { props: { cap: 'chat_flood' } }); return; }
            ev('update_received', actor, { props: { command: 'callback' } });
            if (!UUID.test(String(projectId || ''))) return;
            const user = await resolveUser(actor);
            const original = await safe(() => store.project(projectId), null);
            if (!original) { ev('remix_failed', actor, { userId: user.userId, props: { error_code: 'REJECTED' } }); return say(conv, actor, 'failed'); }
            if (original.creator_id === user.userId) return say(conv, actor, 'remixOwn');
            if (!(await ensureUser(user))) return say(conv, actor, 'failed');
            const r = await safe(() => builds.fork({ projectId, userId: user.userId, userName: truncate(user.displayName, 80) }), { ok: false, status: 500 });
            if (!r?.ok) {
                const status = Number(r?.status) || 500;
                ev('remix_failed', actor, { userId: user.userId, projectId, props: { error_code: status === 429 ? 'LIMIT' : status === 400 || status === 403 ? 'REJECTED' : 'DISPATCH' } });
                return say(conv, actor, status === 429 || status === 403 ? 'limit' : 'failed');
            }
            await safe(() => store.mapThread(messenger.threadKey(conv), actor.key, r.projectId));
            if (messenger.dmKey?.(conv)) await safe(() => store.mapThread(messenger.dmKey(conv), actor.key, r.projectId));
            ev('remix_done', actor, { userId: user.userId, projectId: r.projectId, props: { linked: user.linked } });
            return post(conv, { text: tx(actor.lang, 'remixDone'), buttons: [{ label: tx(actor.lang, 'openApp'), url: appUrl(r.projectId) }] }, { private: true });
        } catch (e) {
            log.warn?.(`[chatapps:${channel}] remix failed: ${e?.name || 'error'}`);
            ev('bot_error', actor, { props: { error_code: 'HANDLER' } });
        }
    }

    // ---------------------------------------------------------------- linking
    async function linkIntro(actor, conv) {
        const user = await resolveUser(actor);
        if (user.linked) return say(conv, actor, 'alreadyLinked', { name: user.displayName });
        ev('link_started', actor);
        // The /connect page only needs a non-empty id to show the code; the chat identity never goes into the address.
        return post(conv, { text: tx(actor.lang, 'chatLinkIntro'), buttons: [{ label: tx(actor.lang, 'linkButton'), url: `${cfg.webBase}/connect?tg_id=${channel}` }] }, { private: true });
    }

    async function doLink(actor, conv, code) {
        if (!link || !HEX_CODE.test(code)) { ev('link_failed', actor, { props: { error_code: 'REJECTED' } }); return say(conv, actor, 'chatLinkBad'); }
        const r = link.redeem({ code, key: `${channel}:${actor.key}` });
        if (!r.ok) {
            ev('link_failed', actor, { props: { error_code: r.status === 429 ? 'LIMIT' : 'REJECTED' } });
            return say(conv, actor, r.status === 429 ? 'slow' : 'chatLinkBad');
        }
        await safe(() => store.bindIdentity(actor.key, r.userId));
        await safe(() => store.moveProjects(actor.anonId, r.userId));
        ev('link_done', actor, { userId: r.userId });
        return say(conv, actor, 'linkOk', { name: actor.displayName || 'Builder' });
    }

    // ---------------------------------------------------------------- builds
    async function startBuild(actor, conv, prompt) {
        const lang = actor.lang;
        if (prompt.length > MAX_PROMPT) return say(conv, actor, 'tooLong');
        if (active.has(actor.key)) { ev('rate_limited', actor, { props: { cap: 'active_build' } }); return say(conv, actor, 'chatBusy'); }
        if (hourly.count(actor.key) >= cfg.buildsPerHour) { ev('rate_limited', actor, { props: { cap: 'hourly_chat' } }); return say(conv, actor, 'limit'); }
        const user = await resolveUser(actor);
        if (!user.linked) {
            if (anonDaily.count(actor.key) >= cfg.anonBuildsPerDay) { ev('rate_limited', actor, { userId: user.userId, props: { cap: 'anon_daily' } }); return say(conv, actor, 'chatAnonCap'); }
            if (anonGlobal.count('all') >= cfg.anonBuildsGlobalPerDay) { ev('rate_limited', actor, { userId: user.userId, props: { cap: 'anon_global_daily' } }); return say(conv, actor, 'limit'); }
        }
        if (active.size >= cfg.maxActiveBuilds) { ev('rate_limited', actor, { userId: user.userId, props: { cap: 'global_active' } }); return say(conv, actor, 'capacity'); }

        const slot = { kind: 'build', projectId: null, ref: null, startedAt: now(), cancelled: false, lang };
        active.set(actor.key, slot); // reserved before any await: a second message cannot start a second build
        const ref = await post(conv, { text: tx(lang, 'confirm', { prompt: truncate(prompt.replace(/\s+/g, ' '), 200) }) });
        if (!ref) { active.delete(actor.key); await say(conv, actor, 'needInvite'); return; }
        slot.ref = ref;
        const tconv = messenger.inThread(conv, ref);

        const fail = async (key, code, extra = {}) => { active.delete(actor.key); await update(ref, { text: tx(lang, key) }); ev('build_failed', actor, { userId: user.userId, props: { error_code: code, prompt_length_bucket: promptLengthBucket(prompt.length), ...extra } }); };
        if (!(await ensureUser(user))) return fail('failed', 'DISPATCH');
        const r = await safe(() => builds.start({ prompt, userId: user.userId, userName: truncate(user.displayName, 80), lang, source: channel, capabilities: CAPABILITIES }), { ok: false, status: 500 });
        if (!r?.ok || !r.projectId) {
            const status = Number(r?.status) || 500;
            if (status === 429) ev('rate_limited', actor, { userId: user.userId, props: { cap: 'server_429' } });
            return status === 429 ? fail(r?.systemBusy ? 'capacity' : 'limit', r?.systemBusy ? 'BUSY' : 'LIMIT') : status === 400 ? fail('rejected', 'REJECTED') : fail('failed', 'DISPATCH');
        }
        slot.projectId = r.projectId;
        hourly.hit(actor.key);
        if (!user.linked) { anonDaily.hit(actor.key); anonGlobal.hit('all'); }
        safe(() => store.saveActive({ actorKey: actor.key, projectId: r.projectId, conv: tconv, ref, lang, userId: user.userId, startedAt: slot.startedAt }));
        ev('build_queued', actor, { userId: user.userId, projectId: r.projectId, props: { prompt_length_bucket: promptLengthBucket(prompt.length), linked: user.linked } });
        watch(actor, tconv, slot, user).catch(() => {});
    }

    function statusText(lang, phase, percent) {
        const idx = Math.max(0, PHASES.indexOf(phase));
        const lines = PHASES.map((p, i) => `${i < idx ? '✅' : i === idx ? '▶️' : '▫️'} ${tx(lang, PHASE_KEY[p])}`);
        return `⚙️ ${tx(lang, 'working')}\n\n${lines.join('\n')}\n\n${progressBar(percent)}`;
    }

    /** Follows one build to its end. Resumable: everything it needs is in the arguments. */
    async function watch(actor, tconv, slot, user) {
        const lang = slot.lang;
        let lastText = ''; let lastEdit = 0;
        const finish = () => { if (active.get(actor.key) === slot) active.delete(actor.key); safe(() => store.clearActive(actor.key)); };
        while (!slot.cancelled && now() - slot.startedAt < cfg.maxWaitMs) {
            await sleep(cfg.pollMs);
            const prog = await safe(() => builds.progress(slot.projectId, user.userId, CAPABILITIES), null);
            if (!prog) continue;
            if (prog.status === 'failed') {
                finish();
                await update(slot.ref, { text: tx(lang, 'failed') });
                ev('build_failed', actor, { userId: user.userId, projectId: slot.projectId, props: { duration_ms: now() - slot.startedAt, error_code: 'WORKER' } });
                return;
            }
            if (prog.status === 'ready') { finish(); await deliver(actor, tconv, slot, user, prog.notes, 'build'); return; }
            if ((prog.status === 'reply' && prog.reply) || prog.status === 'question') {
                finish();
                hourly.release(actor.key); // nothing was built
                if (!user.linked) { anonDaily.release(actor.key); anonGlobal.release('all'); }
                const words = prog.status === 'reply' ? prog.reply : [prog.question?.question, ...(prog.question?.options || []).map((o, i) => `${i + 1}. ${o.label}`)].filter(Boolean).join('\n');
                await update(slot.ref, { text: truncate(cleanText(words), 1500) });
                ev('answer_shown', actor, { userId: user.userId, projectId: slot.projectId, props: { duration_ms: now() - slot.startedAt } });
                return;
            }
            const text = statusText(lang, prog.phase, prog.percent);
            if (text !== lastText && now() - lastEdit >= cfg.editMinMs) { lastText = text; lastEdit = now(); await update(slot.ref, { text }); }
        }
        if (slot.cancelled) return;
        finish();
        await update(slot.ref, { text: tx(lang, 'slowBuild').replace(/\/apps\b/g, `${cfg.webBase}/dashboard`) });
    }

    const appUrl = (projectId) => `${cfg.webBase}/project/${encodeURIComponent(projectId)}`;
    const notesText = (notes) => [notes?.changed, notes?.next].filter((v) => typeof v === 'string' && v.trim()).map((v) => truncate(cleanText(v), 400)).join('\n\n');

    /** The app card: title, live link, preview picture when there is one, and the three buttons. Posted as a new message so people are notified. */
    async function deliver(actor, tconv, slot, user, notes, kind) {
        const lang = slot.lang;
        let row = null;
        const until = now() + cfg.previewWaitMs;
        for (;;) {
            row = await safe(() => store.project(slot.projectId), null);
            if (row?.preview_url || now() >= until || kind === 'tweak') break;
            await sleep(Math.min(3000, cfg.pollMs));
        }
        const preview = /^https:\/\//.test(row?.preview_url || '') ? row.preview_url : null;
        const image = /^https:\/\//.test(row?.thumbnail_url || '') ? row.thumbnail_url : null;
        const headline = tx(lang, kind === 'tweak' ? 'tweakDone' : 'ready');
        await update(slot.ref, { text: `✅ ${headline}` });
        const buttons = [];
        if (preview) buttons.push({ label: tx(lang, 'preview'), url: preview });
        buttons.push({ label: tx(lang, 'openApp'), url: appUrl(slot.projectId) });
        buttons.push({ label: tx(lang, 'remix'), action: 'remix', value: slot.projectId });
        await post(tconv, { card: { headline: `🎉 ${headline}`, title: truncate(cleanText(row?.title || ''), 80), previewUrl: preview, imageUrl: image, notes: notesText(notes), hint: tx(lang, 'replyToChange'), buttons } }, { broadcast: kind === 'build' });
        await safe(() => store.mapThread(messenger.threadKey(tconv), actor.key, slot.projectId));
        if (messenger.dmKey?.(tconv)) await safe(() => store.mapThread(messenger.dmKey(tconv), actor.key, slot.projectId));
        ev(kind === 'tweak' ? 'tweak_finished' : 'build_finished', actor, { userId: user.userId, projectId: slot.projectId, props: { duration_ms: now() - slot.startedAt, linked: !!user.linked } });
    }

    // ---------------------------------------------------------------- tweaks
    async function startTweak(actor, conv, projectId, text) {
        const lang = actor.lang;
        if (text.length > MAX_PROMPT) return say(conv, actor, 'tooLong');
        if (active.has(actor.key)) { ev('rate_limited', actor, { props: { cap: 'active_build' } }); return say(conv, actor, 'chatBusy'); }
        if (!tweakHourly.hit(actor.key)) { ev('rate_limited', actor, { props: { cap: 'hourly_tweak' } }); return say(conv, actor, 'limit'); }
        const user = await resolveUser(actor);
        const slot = { kind: 'tweak', projectId, ref: null, startedAt: now(), cancelled: false, lang };
        active.set(actor.key, slot);
        try {
            slot.ref = await post(conv, { text: tx(lang, 'tweakConfirm', { prompt: truncate(text.replace(/\s+/g, ' '), 200) }) });
            if (!slot.ref) { tweakHourly.release(actor.key); await say(conv, actor, 'needInvite'); return; }
            ev('tweak_queued', actor, { userId: user.userId, projectId, props: { prompt_length_bucket: promptLengthBucket(text.length), linked: user.linked } });
            const r = await safe(() => builds.tweak({ projectId, userId: user.userId, text }), { ok: false, status: 500 });
            if (r?.ok && typeof r.reply === 'string') {
                await update(slot.ref, { text: truncate(cleanText(r.reply), 1500) });
                ev('answer_shown', actor, { userId: user.userId, projectId, props: { duration_ms: now() - slot.startedAt } });
                return;
            }
            if (!r?.ok) {
                const status = Number(r?.status) || 500;
                const [key, code] = status === 403 ? ['tweakNotOwner', 'NOT_OWNER'] : status === 429 ? [r?.systemBusy ? 'capacity' : 'limit', r?.systemBusy ? 'BUSY' : 'LIMIT'] : status === 400 ? ['rejected', 'REJECTED'] : status === 504 ? ['slowBuild', 'TIMEOUT'] : ['failed', 'DISPATCH'];
                await update(slot.ref, { text: tx(lang, key).replace(/\/apps\b/g, `${cfg.webBase}/dashboard`) });
                ev('tweak_failed', actor, { userId: user.userId, projectId, props: { error_code: code, duration_ms: now() - slot.startedAt } });
                return;
            }
            await deliver(actor, messenger.inThread(conv, slot.ref), slot, user, r.notes, 'tweak');
        } finally {
            if (active.get(actor.key) === slot) active.delete(actor.key);
        }
    }

    // ---------------------------------------------------------------- restarts
    /** After a deploy or restart: pick up builds that were being followed, so their owners still get the card. */
    async function resumeActive() {
        const rows = await safe(() => store.listActive(cfg.resumeWindowMs), []);
        let resumed = 0;
        for (const r of rows || []) {
            if (!r?.actorKey || active.has(r.actorKey) || !r.projectId || !r.ref || !r.conv) continue;
            const actor = { key: r.actorKey, lang: langOf(r.lang) };
            const slot = { kind: 'build', projectId: r.projectId, ref: r.ref, startedAt: r.startedAt, cancelled: false, lang: actor.lang };
            active.set(r.actorKey, slot);
            const user = { userId: r.userId, linked: !String(r.userId || '').startsWith(`${channel}_`) };
            watch(actor, r.conv, slot, user).catch(() => {});
            resumed++;
        }
        return resumed;
    }

    return { handleText, handleRemix, resumeActive, _state: () => ({ active: active.size }) };
}
