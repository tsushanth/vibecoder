// GET /api/projects/:id/analytics?days=7|30 -> visitor analytics for one published app, for its creator only.
//   { success, since (first day with a page view, or null), days, from, to, totals: { pageviews, visitors, returning, signups },
//     series: { <metric>: [{ day, value }] }, events: [{ name, count }],
//     apk?: { totals: { installs, active, opens, downloads }, series: { installs, opens, downloads } } }  (exported Android app)
// Written by the deploy server's page beacon (deploy-server/visits.js) and read through the RPC vibebuild_app_analytics, which
// also checks ownership. Metrics are generic (name -> daily series) so goal-based features (docs/AUTOPILOT.md) can read them.
// Nothing here identifies a visitor: counts and event names only. Days are UTC. Identity is the verified access token only.
import express from 'express';
import { supabase as defaultClient } from '../config/database.js';
import { verifiedUserId } from '../lib/verifiedUser.js';
import { reportFailure } from '../lib/failureReporter.js';

export const METRICS = ['pageviews', 'visitors', 'returning', 'signups'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ALLOWED_DAYS = new Set([7, 30, 90]);
const EVENT = /^[a-z0-9_-]{1,40}$/;

const count = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);
const series = (rows) => (Array.isArray(rows) ? rows : []).filter((r) => DAY.test(String(r?.day))).map((r) => ({ day: String(r.day), value: count(r.value) }));

/** Shapes the RPC's JSON into the response body (exported for tests). */
export function shapeAnalytics(raw, days) {
    const totals = {}; const out = {};
    for (const m of METRICS) { totals[m] = count(raw?.totals?.[m]); out[m] = series(raw?.series?.[m]); }
    const events = (Array.isArray(raw?.events) ? raw.events : []).filter((e) => EVENT.test(String(e?.name))).slice(0, 10).map((e) => ({ name: e.name, count: count(e.count) }));
    return { success: true, since: DAY.test(String(raw?.since)) ? String(raw.since) : null, days, from: String(raw?.from || ''), to: String(raw?.to || ''), totals, series: out, events };
}

export const APK_METRICS = ['installs', 'active', 'opens', 'downloads'];
const APK_SERIES = ['installs', 'opens', 'downloads'];

/** The exported-app block: { totals: { installs, active, opens, downloads }, series: { installs, opens, downloads } }, or null. */
export function shapeApk(raw) {
    if (!raw || typeof raw !== 'object' || !raw.totals) return null;
    const totals = {}; const out = {};
    for (const m of APK_METRICS) totals[m] = count(raw.totals[m]);
    for (const m of APK_SERIES) out[m] = series(raw.series?.[m]);
    return { totals, series: out };
}

export function createAppAnalyticsRouter({ verifyUser = verifiedUserId, client = defaultClient, report = reportFailure } = {}) {
    const router = express.Router({ mergeParams: true });
    router.get('/', async (req, res) => {
        res.set('Cache-Control', 'private, no-store');
        try {
            const userId = await verifyUser(req);
            if (!userId) return res.status(401).json({ error: 'Sign in again.' });
            const id = String(req.params.id || '');
            if (!UUID.test(id)) return res.status(404).json({ error: 'not_found' });
            const days = ALLOWED_DAYS.has(Number(req.query.days)) ? Number(req.query.days) : 7;
            // The APK numbers (installs, opens, downloads) come from their own RPC; when it fails the answer just has no "apk" block.
            const [{ data, error }, apkAnswer] = await Promise.all([
                client.rpc('vibebuild_app_analytics', { p_project: id, p_user: userId, p_days: days }),
                Promise.resolve(client.rpc('vibebuild_app_apk_usage', { p_project: id, p_user: userId, p_days: days })).catch((e) => ({ error: e })),
            ]);
            if (apkAnswer?.error) report('analytics:apk', new Error('apk usage could not be read'), { code: String(apkAnswer.error.code || apkAnswer.error.name || 'none').slice(0, 20) });
            if (error) {
                report('analytics:read', new Error('app visitor analytics could not be read'), { code: String(error.code || 'none').slice(0, 20) });
                return res.status(503).json({ error: 'Visitor numbers are not available right now.' });
            }
            // null: not this creator's project (or no such project). Same answer for both, so ids cannot be probed.
            if (!data) return res.status(404).json({ error: 'not_found' });
            const body = shapeAnalytics(data, days);
            const apk = apkAnswer?.error ? null : shapeApk(apkAnswer?.data);
            res.json(apk ? { ...body, apk } : body);
        } catch (e) {
            report('analytics:read', new Error('app visitor analytics could not be read'), { error_name: String(e?.name || 'none') });
            res.status(503).json({ error: 'Visitor numbers are not available right now.' });
        }
    });
    return router;
}
