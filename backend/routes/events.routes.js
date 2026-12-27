// The one-question "what were you hoping to make" prompt shown once after a person's first ready build (web).
//
//   GET  /api/events/first-build-survey?projectId=...   -> { eligible: boolean }
//   POST /api/events/first-build-survey { choice }       -> { success: true, recorded: boolean }
//   POST /api/events/promo { action, surface, lang }     -> { success: true }   (app promotion of the chat channels, see below)
//   POST /api/events/chip { chipId, lang } | { shown, lang } -> { success: true }   (a starter chip was tapped / a chip set was shown; only with LANGUAGE_FIRST_ENABLED=true, else 404)
//   POST /api/events/push-open { kind }                  -> { success: true }   (an app notification was tapped)
//   POST /api/events/export-opened                      -> { success: true }   (the app opened an APK export download link; no content)
//   POST /api/events/preview-error                       -> { success: true }   (the maker was shown an error from the preview; no text)
//   POST /api/events/screen { screen, appVersion?, failKind?, action? } -> { success: true }   (Android: Apps / Browse / Account tab opened, an app opened
//                                                         from Browse, the live preview loaded or failed, an Account action finished or a deletion failed)
//   POST /api/events/next-step { action, via?, category?, slot?, idea?, count? } -> { success: true }   (the next-step card after a first build: publish/tweak prompt shown or tapped)
//
// Identity is the verified access token only. The answer is one of a fixed list of choices (lib/appEvents.js SURVEY_CHOICES),
// stored as the usage event first_build_survey with props.choice. There is no free text. A person is asked once: eligibility
// is false once any answer (including "dismissed") exists, and the database refuses a second row (unique index).
import express from 'express';
import { supabase as defaultClient } from '../config/database.js';
import { verifiedUserId } from '../lib/verifiedUser.js';
import { appEvents as defaultEvents, sourceFromRequest } from '../lib/appEventsInstance.js';
import { SURVEY_CHOICES, PROMO_SURFACES, PUSH_KINDS, NEXT_STEP_ACTIONS, NEXT_STEP_VIA, SCREEN_EVENTS, ACCOUNT_ACTIONS } from '../lib/appEvents.js';
import { createWindowLimiter } from '../lib/rateWindow.js';
import { chipEvent, languageFirstOn } from '../lib/promptTags.js';

// Chat-channel promotion events from the app: one of impression | tap | dismiss on one of the closed list of surfaces (banner,
// create_card, post_build, account_row). The person must be signed in (verified token): anonymous traffic is refused, not stored.
// Stored as app_events promo_impression / promo_tap / promo_dismiss with only { surface, lang, source }. Fire and forget: the answer
// does not wait for the database, and a refused or failed event is never an error the app has to handle.
const PROMO_ACTIONS = Object.freeze({ impression: 'promo_impression', tap: 'promo_tap', dismiss: 'promo_dismiss' });
const APP_PROMO_SURFACES = new Set(PROMO_SURFACES.filter((s) => !s.startsWith('web_'))); // the web surfaces are counted by the website's visit counter, not here
const PROMO_PER_MINUTE = 30;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createEventsRouter({ verifyUser = verifiedUserId, client = defaultClient, events = defaultEvents, now = () => Date.now() } = {}) {
    const router = express.Router();
    const promoLimit = createWindowLimiter({ windowMs: 60_000, max: PROMO_PER_MINUTE, now });

    router.get('/first-build-survey', async (req, res) => {
        try {
            const userId = await verifyUser(req);
            if (!userId) return res.status(401).json({ error: 'Sign in again.' });
            const projectId = typeof req.query.projectId === 'string' ? req.query.projectId : '';
            if (!UUID.test(projectId)) return res.json({ eligible: false });

            // Already answered or dismissed. A lookup error (e.g. the table is not there yet) means "do not ask": an answer could not be stored.
            const answered = await client.from('app_events').select('id', { count: 'exact', head: true }).eq('user_id', userId).eq('event', 'first_build_survey');
            if (answered.error || (answered.count ?? 0) > 0) return res.json({ eligible: false });

            // The build must be this person's own, and they must have no other ready build (this is their first one).
            const own = await client.from('projects').select('id').eq('id', projectId).eq('creator_id', userId).maybeSingle();
            if (own.error || !own.data) return res.json({ eligible: false });
            const others = await client.from('projects').select('id').eq('creator_id', userId).eq('status', 'ready').neq('id', projectId).limit(1);
            if (others.error || (others.data || []).length > 0) return res.json({ eligible: false });

            res.json({ eligible: true });
        } catch {
            res.json({ eligible: false });
        }
    });

    router.post('/first-build-survey', async (req, res) => {
        try {
            const userId = await verifyUser(req);
            if (!userId) return res.status(401).json({ error: 'Sign in again.' });
            const choice = req.body?.choice;
            if (typeof choice !== 'string' || !SURVEY_CHOICES.includes(choice)) return res.status(400).json({ error: 'Unknown choice.' });
            const r = await events.record('first_build_survey', { userId, props: { choice, source: sourceFromRequest(req) } });
            if (r.ok) return res.json({ success: true, recorded: true });
            if (r.reason === 'duplicate') return res.json({ success: true, recorded: false });
            return res.status(503).json({ error: 'Could not save that right now.' });
        } catch {
            res.status(500).json({ error: 'Could not save that right now.' });
        }
    });

    router.post('/push-open', async (req, res) => {
        const userId = await verifyUser(req).catch(() => null);
        if (!userId) return res.status(401).json({ error: 'Sign in again.' });
        const kind = req.body?.kind;
        if (typeof kind !== 'string' || !PUSH_KINDS.includes(kind)) return res.status(400).json({ error: 'Unknown kind.' });
        if (promoLimit.hit(`open:${userId}`)) events.emit('push_opened', { userId, props: { push_kind: kind, source: sourceFromRequest(req) } });
        res.json({ success: true });
    });

    // The maker was shown an error their app threw in the preview. Only the fact and the client are recorded, never the error.
    router.post('/preview-error', async (req, res) => {
        const userId = await verifyUser(req).catch(() => null);
        if (!userId) return res.status(401).json({ error: 'Sign in again.' });
        if (promoLimit.hit(`error:${userId}`)) events.emit('preview_error_shown', { userId, props: { source: sourceFromRequest(req) } });
        res.json({ success: true });
    });

    // The next-step card (publish it, then tweak it) and the next-day reminder. Closed list of actions; the props go through the same validators
    // as every other event, so a free-text value is dropped. Signed-in only. Fire and forget, like promo.
    router.post('/next-step', async (req, res) => {
        try {
            const userId = await verifyUser(req);
            if (!userId) return res.status(401).json({ error: 'Sign in again.' });
            const event = typeof req.body?.action === 'string' && Object.hasOwn(NEXT_STEP_ACTIONS, req.body.action) ? NEXT_STEP_ACTIONS[req.body.action] : undefined;
            if (!event) return res.status(400).json({ error: 'Unknown event.' });
            const via = typeof req.body?.via === 'string' && NEXT_STEP_VIA.includes(req.body.via) ? req.body.via : 'next_step';
            if (!promoLimit.hit(`next:${userId}`)) return res.status(429).json({ error: 'Too many events.' });
            events.emit(event, { userId, props: { via, category: req.body?.category, slot: req.body?.slot, idea: req.body?.idea, count: Number.isInteger(req.body?.count) && req.body.count <= 3 ? req.body.count : undefined, source: sourceFromRequest(req) } });
            res.json({ success: true });
        } catch {
            res.status(500).json({ error: 'Could not save that right now.' });
        }
    });

    router.post('/chip', async (req, res, next) => {
        try {
            if (!languageFirstOn()) return next(); // flag off: the route does not exist
            const userId = await verifyUser(req);
            if (!userId) return res.status(401).json({ error: 'Sign in again.' });
            const row = chipEvent({ body: req.body, source: sourceFromRequest(req) });
            if (!row) return res.status(400).json({ error: 'Unknown chip.' });
            if (!promoLimit.hit(`chip:${userId}`)) return res.status(429).json({ error: 'Too many events.' });
            events.emit(row.event, { userId, props: row.props });
            res.json({ success: true });
        } catch {
            res.status(500).json({ error: 'Could not save that right now.' });
        }
    });

    // Android screens: which tab was opened (apps, browse, account) or an app opened from Browse (browse_app). Closed list, signed-in
    // only, names only: props.source and the app's version. Fire and forget, like push-open.
    router.post('/screen', async (req, res) => {
        const userId = await verifyUser(req).catch(() => null);
        if (!userId) return res.status(401).json({ error: 'Sign in again.' });
        const screen = req.body?.screen;
        const event = typeof screen === 'string' && Object.hasOwn(SCREEN_EVENTS, screen) ? SCREEN_EVENTS[screen] : undefined;
        if (!event) return res.status(400).json({ error: 'Unknown screen.' });
        // fail_kind and account_action go through their closed-list validators (lib/appEvents.js): any other value is dropped.
        const extra = event === 'preview_load_failed' ? { fail_kind: req.body?.failKind } : event === 'account_action_done' ? { account_action: req.body?.action } : {};
        if (event === 'account_action_done' && !ACCOUNT_ACTIONS.includes(req.body?.action)) return res.status(400).json({ error: 'Unknown action.' });
        if (promoLimit.hit(`screen:${userId}`)) events.emit(event, { userId, props: { source: sourceFromRequest(req), app_version: req.body?.appVersion, ...extra } });
        res.json({ success: true });
    });

    // The Android app opened an export download link in the browser. Only the fact and the client are recorded. Signed-in only.
    router.post('/export-opened', async (req, res) => {
        const userId = await verifyUser(req).catch(() => null);
        if (!userId) return res.status(401).json({ error: 'Sign in again.' });
        if (promoLimit.hit(`export:${userId}`)) events.emit('export_opened', { userId, props: { source: sourceFromRequest(req) } });
        res.json({ success: true });
    });

    router.post('/promo', async (req, res) => {
        try {
            const userId = await verifyUser(req);
            if (!userId) return res.status(401).json({ error: 'Sign in again.' });
            const event = typeof req.body?.action === 'string' ? PROMO_ACTIONS[req.body.action] : undefined;
            const surface = req.body?.surface;
            if (!event || typeof surface !== 'string' || !APP_PROMO_SURFACES.has(surface)) return res.status(400).json({ error: 'Unknown promotion event.' });
            if (!promoLimit.hit(userId)) return res.status(429).json({ error: 'Too many events.' });
            events.emit(event, { userId, props: { surface, lang: req.body?.lang, source: sourceFromRequest(req) } });
            res.json({ success: true });
        } catch {
            res.status(500).json({ error: 'Could not save that right now.' });
        }
    });

    return router;
}

export default createEventsRouter();
