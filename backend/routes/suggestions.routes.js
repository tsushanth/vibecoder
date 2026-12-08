// Switches and records for next-step suggestion notifications (docs/next-steps-notifications.md).
//
//   GET  /api/suggestions/settings                  -> { enabled, available }          the account switch (signed in)
//   PUT  /api/suggestions/settings { enabled }      -> { success, enabled }
//   GET  /api/suggestions/projects/:id              -> { enabled, accountEnabled, available }   one project's switch (its creator)
//   PUT  /api/suggestions/projects/:id { enabled }  -> { success, enabled }
//   GET|POST /api/suggestions/unsubscribe?t=TOKEN   -> turns the account switch off. No login: the signed token is the proof.
//   GET|POST /api/suggestions/stop-project?t=TOKEN  -> turns one project's switch off. No login.
//   POST /api/suggestions/opened { t }              -> { success, recorded, ideas }  records the first tap on a notification or email button and returns the idea ids it carried (none when a switch is off). No login.
//
// Tokens: lib/nextStepToken.js (HMAC, expiry, scope). GET works as well as POST on the two stop routes because a mail program's
// one-click unsubscribe sends POST while the link in the body is opened with GET, and switching suggestions off by mistake is harmless
// (it is a switch the person can turn back on in the app). Nothing here stores or returns the words of a notification.
import express from 'express';
import { supabase as defaultClient } from '../config/database.js';
import { verifiedUserId } from '../lib/verifiedUser.js';
import { appEvents as defaultEvents, sourceFromRequest } from '../lib/appEventsInstance.js';
import { createSuggestionPrefs } from '../lib/suggestionPrefs.js';
import { verifyToken, TokenError } from '../lib/nextStepToken.js';
import { createWindowLimiter } from '../lib/rateWindow.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Plain, no script, no external files. English only: the person arrives from a mail program, not from the app.
const page = (title, line) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.25rem;color:#111827;line-height:1.5}h1{font-size:1.25rem}p{color:#4b5563}</style></head><body><h1>${esc(title)}</h1><p>${esc(line)}</p></body></html>`;

export function createSuggestionsRouter({ verifyUser = verifiedUserId, client = defaultClient, events = defaultEvents, prefs = createSuggestionPrefs({ client }), now = () => Date.now(), env = process.env } = {}) {
    const router = express.Router();
    const limit = createWindowLimiter({ windowMs: 60_000, max: 60, now });
    const swapped = (req, userId, scope, enabled, via) => events.emit('next_step_switch', { userId, props: { scope, enabled, switch_via: via, source: sourceFromRequest(req) } });
    const parseEnabled = (req) => (typeof req.body?.enabled === 'boolean' ? req.body.enabled : undefined);

    router.get('/settings', async (req, res) => {
        const userId = await verifyUser(req).catch(() => null);
        if (!userId) return res.status(401).json({ error: 'Sign in again.' });
        res.set('Cache-Control', 'no-store');
        const s = await prefs.getAccount(userId);
        if (s.failed) return res.status(503).json({ error: 'Could not read this right now.' });
        res.json({ enabled: s.enabled, available: s.available });
    });

    router.put('/settings', async (req, res) => {
        const userId = await verifyUser(req).catch(() => null);
        if (!userId) return res.status(401).json({ error: 'Sign in again.' });
        const enabled = parseEnabled(req);
        if (enabled === undefined) return res.status(400).json({ error: 'enabled must be true or false.' });
        if (!limit.hit(`set:${userId}`)) return res.status(429).json({ error: 'Too many changes. Try again in a minute.' });
        const r = await prefs.setAccount(userId, enabled);
        if (r === 'ok') { swapped(req, userId, 'account', enabled, 'app'); return res.json({ success: true, enabled }); }
        if (r === 'unavailable') return res.status(503).json({ error: 'This setting is not available yet.' });
        if (r === 'no_account') return res.status(409).json({ error: 'No account to change yet.' });
        res.status(500).json({ error: 'Could not save that right now.' });
    });

    router.get('/projects/:id', async (req, res) => {
        const userId = await verifyUser(req).catch(() => null);
        if (!userId) return res.status(401).json({ error: 'Sign in again.' });
        if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'Not found.' });
        res.set('Cache-Control', 'no-store');
        const s = await prefs.getProject(userId, req.params.id);
        if (!s.found) return res.status(404).json({ error: 'Not found.' });
        res.json({ enabled: s.enabled, accountEnabled: s.accountEnabled, available: s.available });
    });

    router.put('/projects/:id', async (req, res) => {
        const userId = await verifyUser(req).catch(() => null);
        if (!userId) return res.status(401).json({ error: 'Sign in again.' });
        if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'Not found.' });
        const enabled = parseEnabled(req);
        if (enabled === undefined) return res.status(400).json({ error: 'enabled must be true or false.' });
        if (!limit.hit(`set:${userId}`)) return res.status(429).json({ error: 'Too many changes. Try again in a minute.' });
        const r = await prefs.setProject(userId, req.params.id, enabled);
        if (r === 'ok') { swapped(req, userId, 'project', enabled, 'app'); return res.json({ success: true, enabled }); }
        if (r === 'not_found') return res.status(404).json({ error: 'Not found.' });
        if (r === 'unavailable') return res.status(503).json({ error: 'This setting is not available yet.' });
        res.status(500).json({ error: 'Could not save that right now.' });
    });

    // One handler for both stop links. `scope` decides what the token must say; a token for the other scope is refused.
    const stop = (scope) => async (req, res) => {
        const ip = String(req.ip || '');
        if (!limit.hit(`tok:${ip}`)) return res.status(429).type('html').send(page('Too many requests', 'Please try again in a minute.'));
        let t;
        try { t = verifyToken(String(req.query.t || ''), { scope, now: now(), env }); } catch (e) {
            if (e instanceof TokenError && e.code === 'no_secret') return res.status(503).type('html').send(page('Not available', 'This link cannot be used right now. Please try again later.'));
            if (e instanceof TokenError && e.code === 'expired') return res.status(410).type('html').send(page('This link has expired', 'Open VibeBuild and turn suggestions off in Settings.'));
            return res.status(400).type('html').send(page('This link does not work', 'It may have been cut short. Open VibeBuild and turn suggestions off in Settings.'));
        }
        const r = scope === 'all' ? await prefs.setAccount(t.userId, false) : await prefs.setProject(t.userId, t.projectId, false);
        if (r === 'ok') {
            swapped(req, t.userId, scope === 'all' ? 'account' : 'project', false, req.query.via === 'push' ? 'push_action' : 'email_link');
            return res.type('html').send(scope === 'all'
                ? page('Suggestions are off', 'You will not get next-step suggestions for any of your apps. You can turn them back on in the VibeBuild settings.')
                : page('Suggestions are off for this app', 'You will not get next-step suggestions for this app. You can turn them back on from its menu in VibeBuild.'));
        }
        if (r === 'not_found' || r === 'no_account') return res.status(404).type('html').send(page('Nothing to change', 'We could not find that account or app.'));
        res.status(500).type('html').send(page('Something went wrong', 'Please try again in a few minutes.'));
    };
    router.get('/unsubscribe', stop('all'));
    router.post('/unsubscribe', stop('all'));
    router.get('/stop-project', stop('proj'));
    router.post('/stop-project', stop('proj'));

    router.post('/opened', async (req, res) => {
        try {
            if (!limit.hit(`tok:${String(req.ip || '')}`)) return res.status(429).json({ error: 'Too many requests.' });
            let t;
            try { t = verifyToken(String(req.body?.t || ''), { scope: 'open', now: now(), env }); } catch (e) {
                return res.status(e instanceof TokenError && e.code === 'no_secret' ? 503 : 400).json({ error: 'Invalid link.' });
            }
            const first = await client.from('next_step_notifications').update({ opened_at: new Date(now()).toISOString() })
                .eq('id', t.notificationId).eq('user_id', t.userId).is('opened_at', null).select('channel, idea_ids, project_id');
            if (first.error) return res.status(503).json({ error: 'Could not save that right now.' });
            let row = first.data?.[0];
            const recorded = !!row;
            if (recorded) events.emit('next_step_notification_opened', { userId: t.userId, props: { channel: row.channel, source: sourceFromRequest(req) } });
            // A later visit to the same link (a reload, a second device) still gets the ideas, but is not counted again.
            if (!row) row = (await client.from('next_step_notifications').select('channel, idea_ids, project_id').eq('id', t.notificationId).eq('user_id', t.userId).maybeSingle()).data || undefined;
            // The ideas the notification carried, for the page it opens. Empty when either switch has since been turned off.
            const ideas = row && row.project_id === t.projectId && await prefs.allowed(t.userId, t.projectId) ? (Array.isArray(row.idea_ids) ? row.idea_ids.filter((i) => typeof i === 'string' && /^[a-z][a-z_]{1,31}$/.test(i)).slice(0, 3) : []) : [];
            res.json({ success: true, recorded, ideas });
        } catch {
            res.status(500).json({ error: 'Could not save that right now.' });
        }
    });

    return router;
}

export default createSuggestionsRouter();
