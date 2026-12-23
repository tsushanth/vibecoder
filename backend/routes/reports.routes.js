// Reports of AI-made content: anyone who sees an app (their own build, another person's on Browse, a shared preview) can flag it.
// Google Play's AI-Generated Content policy asks generative-AI apps for this; VibeBuild makes code, apps and pictures.
//
//   POST /api/reports { projectId, reason, note?, surface?, platform? } -> 201 { success: true, received: true }
//                                                                          200 { success: true, received: true, duplicate: true }
//
// reason is one of REPORT_REASONS; note is optional free text (stored for review, cut to NOTE_MAX characters, never sent in the
// alert). Signed in or not: the reporter is the verified token's user, or nobody. Stored in public.vibebuild_content_reports
// (service role only, RLS without policies). Each stored report alerts the owner through the failure reporter (deduped, emailed),
// with the project id and reason only.
//
// Limits (per process, lib/rateWindow.js): a signed-in person 10 an hour, an address without sign-in 5 an hour, any address 20 an
// hour, and 300 an hour in all. A signed-in person reports a project once (unique index); the second answer says it was received.
import express from 'express';
import { supabase as defaultClient } from '../config/database.js';
import { verifiedUserId } from '../lib/verifiedUser.js';
import { clientIp } from '../lib/clientIp.js';
import { createWindowLimiter } from '../lib/rateWindow.js';
import { reportFailure } from '../lib/failureReporter.js';

export const REPORT_REASONS = Object.freeze(['offensive', 'sexual', 'violent', 'illegal', 'impersonation', 'other']);
export const REPORT_SURFACES = Object.freeze(['preview', 'project', 'browse', 'browse_preview', 'web_preview', 'web_browse', 'other']);
const PLATFORMS = new Set(['android', 'ios', 'web']);
export const NOTE_MAX = 1000;
const HOUR = 60 * 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The note as stored: control characters (except new lines) out, trimmed, at most NOTE_MAX characters; empty is null. */
export function cleanNote(raw) {
    if (typeof raw !== 'string') return null;
    // eslint-disable-next-line no-control-regex
    const t = raw.replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, ' ').trim();
    return t ? [...t].slice(0, NOTE_MAX).join('') : null;
}

function platformOf(req) {
    const p = String(req.body?.platform || req.headers['x-platform'] || '').toLowerCase();
    return PLATFORMS.has(p) ? p : 'other';
}

export function createReportsRouter({ verifyUser = verifiedUserId, client = defaultClient, report = reportFailure, ipOf = clientIp, now = () => Date.now() } = {}) {
    const router = express.Router();
    const perUser = createWindowLimiter({ windowMs: HOUR, max: 10, now });
    const perIp = createWindowLimiter({ windowMs: HOUR, max: 20, now });
    const total = createWindowLimiter({ windowMs: HOUR, max: 300, now });

    router.post('/', async (req, res) => {
        try {
            const projectId = typeof req.body?.projectId === 'string' ? req.body.projectId.trim() : '';
            if (!UUID.test(projectId)) return res.status(400).json({ error: 'Unknown app.' });
            const reason = req.body?.reason;
            if (typeof reason !== 'string' || !REPORT_REASONS.includes(reason)) return res.status(400).json({ error: 'Choose a reason.' });
            const surface = REPORT_SURFACES.includes(req.body?.surface) ? req.body.surface : 'other';
            const note = cleanNote(req.body?.note);
            const platform = platformOf(req);

            const userId = await verifyUser(req).catch(() => null);
            const reporterId = userId && UUID.test(String(userId)) ? String(userId) : null;
            const ip = ipOf(req) || 'unknown';
            const admitted = reporterId
                ? perUser.hit(`u:${reporterId}`) && perIp.hit(`ip:${ip}`)
                : perIp.hit(`anon:${ip}`, 5) && perIp.hit(`ip:${ip}`);
            if (!admitted || !total.hit('all')) {
                res.set('Retry-After', '3600');
                return res.status(429).json({ error: 'Too many reports. Try again later.' });
            }

            const { error } = await client.from('vibebuild_content_reports').insert({ project_id: projectId, reporter_id: reporterId, reason, note, surface, platform });
            if (error) {
                if (error.code === '23505') return res.json({ success: true, received: true, duplicate: true });
                if (error.code === '23503') return res.status(404).json({ error: 'That app is no longer there.' });
                report('content_report:store', new Error('a content report could not be stored'), { code: String(error.code || 'none').slice(0, 20) });
                return res.status(503).json({ error: 'Could not send the report right now. Try again.' });
            }
            // The owner's alert: ids and the reason only, never the note (it is user text; read it in the table).
            report('content_report', new Error(`Content report (${reason}) on project ${projectId}`), {
                project_id: projectId, reason, surface, platform, signed_in: String(!!reporterId), has_note: String(!!note),
            });
            res.status(201).json({ success: true, received: true });
        } catch (e) {
            report('content_report:store', new Error('a content report could not be stored'), { error_name: String(e?.name || 'none') });
            res.status(503).json({ error: 'Could not send the report right now. Try again.' });
        }
    });
    return router;
}

export default createReportsRouter();
