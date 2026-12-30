// Dashboards from a spreadsheet (DATA_DASH_ENABLED; while it is off every route here steps aside, so the path answers as it did before).
//   GET  /api/projects/:id/dashboard  -> { success, isDashboard, title?, rows?, columns?, charts?, dataName? }   (owner only)
//   POST /api/projects/:id/data  { dataFile: { name, data (base64) } }
//        -> { success, commitSha, bundle, bundleSize, rows, charts, dropped, previewUrl? }   (owner only)
//        The new file replaces data.json; the dashboard's spec stays and the page is re-rendered from it (no model call, nothing is
//        counted against the person's builds or changes). 409 columns_changed when no chart fits the new columns.
import express from 'express';
import rateLimit from 'express-rate-limit';
import { WORKER_URL, WORKER_SECRET } from '../config/constants.js';
import { rateLimitKey } from '../lib/clientIp.js';
import { readZip, ZipError, STORED_LIMITS } from '../lib/zipKit.js';
import { dataDashEnabled, parseDataFile, DATA_DASH_MESSAGES, rowsBucket } from '../lib/dataDash.js';
import { appEvents, sourceFromRequest } from '../lib/appEventsInstance.js';
import { authorizeRead, loadBundle } from './codeAccess.routes.js';
import { saveAndRedeploy } from './quickEdit.routes.js';

const router = express.Router();
const gate = (req, res, next) => (dataDashEnabled() ? next() : next('route'));
const limiter = rateLimit({ windowMs: 60_000, max: 10, standardHeaders: true, legacyHeaders: false, keyGenerator: rateLimitKey, message: { error: 'Too many requests. Try again in a minute.', code: 'rate_limited' } });
const noStore = (res) => { res.set('Cache-Control', 'private, no-store'); res.set('X-Content-Type-Options', 'nosniff'); };

/** The dashboard in a base64 project bundle: { spec, data } | { code: 'not_a_dashboard' | 'unreadable_bundle' }. */
export function dashboardFromBundle(bundleBase64) {
    let read;
    try { read = readZip(Buffer.from(String(bundleBase64 || ''), 'base64'), { limits: STORED_LIMITS, onUnsafePath: 'skip' }); }
    catch (err) { if (err instanceof ZipError) return { code: 'unreadable_bundle' }; throw err; }
    const f = (p) => read.files.find((x) => x.path === p);
    const specFile = f('dashboard.json'), dataFile = f('data.json');
    if (!specFile || !dataFile) return { code: 'not_a_dashboard' };
    try {
        const spec = JSON.parse(specFile.data.toString('utf8'));
        const data = JSON.parse(dataFile.data.toString('utf8'));
        if (!spec || !Array.isArray(spec.charts) || !data || !Array.isArray(data.columns) || !Array.isArray(data.rows)) return { code: 'not_a_dashboard' };
        return { spec, data };
    } catch { return { code: 'not_a_dashboard' }; }
}

/** True when the bundle holds a dashboard (dashboard.json and data.json); false for anything else, an unreadable bundle included. */
export function isDashboardBundle(bundleBase64) {
    try { return !!dashboardFromBundle(bundleBase64).spec; } catch { return false; }
}

router.get('/:id/dashboard', gate, limiter, async (req, res) => {
    try {
        noStore(res);
        const auth = await authorizeRead(req, res);
        if (!auth) return;
        if (!auth.isOwner) return res.status(404).json({ error: 'Project not found', code: 'not_found' });
        const b = await loadBundle(auth.project);
        if (b.error && b.code === 'busy') { res.set('Retry-After', '5'); return res.status(503).json({ error: 'Busy right now. Try again in a few seconds.', code: 'busy' }); }
        const r = b.error ? { code: b.code } : dashboardFromBundle(b.bundle);
        if (!r.spec) return res.json({ success: true, isDashboard: false });
        res.json({ success: true, isDashboard: true, title: String(r.spec.title || ''), rows: r.data.rows.length, columns: r.data.columns.length, charts: r.spec.charts.length, dataName: String(r.data.name || '') });
    } catch (err) {
        console.error('[data-dash] info failed:', err?.name === 'TimeoutError' ? 'timeout' : 'failed');
        if (!res.headersSent) res.status(500).json({ error: 'The dashboard could not be read', code: 'server_error' });
    }
});

router.post('/:id/data', gate, limiter, async (req, res) => {
    let userId, rows = 0;
    const record = (dash_result, extra = {}) => appEvents.emit('data_dash', { userId, props: { dash_action: 'refresh', dash_result, rows_bucket: rowsBucket(rows), ...extra, source: sourceFromRequest(req) } });
    const refuse = (status, code) => res.status(status).json({ error: DATA_DASH_MESSAGES[code] || DATA_DASH_MESSAGES.save_failed, code });
    try {
        noStore(res);
        const auth = await authorizeRead(req, res);
        if (!auth) return;
        if (!auth.isOwner) return res.status(404).json({ error: 'Project not found', code: 'not_found' });
        userId = auth.userId;
        if (!auth.project.github_repo) return refuse(409, 'not_a_dashboard');
        const parsed = parseDataFile(req.body?.dataFile);
        if (!parsed.ok) { record(parsed.code); return refuse(parsed.code === 'data_too_large' ? 413 : 400, parsed.code); }
        rows = parsed.rows;
        const wr = await fetch(`${WORKER_URL}/data-dash/refresh`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'x-worker-secret': WORKER_SECRET },
            body: JSON.stringify({ projectId: auth.project.id, repoName: auth.project.github_repo, data: parsed.data }),
            signal: AbortSignal.timeout(60000),
        });
        const body = await wr.json().catch(() => ({}));
        if (wr.status === 409 && (body.code === 'columns_changed' || body.code === 'not_a_dashboard')) { record(body.code); return refuse(409, body.code); }
        if (wr.status === 429) { res.set('Retry-After', '10'); return res.status(503).json({ error: DATA_DASH_MESSAGES.save_failed, code: 'busy' }); }
        if (!wr.ok || !body.success || typeof body.bundle !== 'string') { record('failed'); return refuse(502, 'save_failed'); }
        const { proj } = await saveAndRedeploy({ id: auth.project.id, bundle: body.bundle, commitSha: body.commitSha, tag: 'data-dash' });
        record('ok', { chart_count: Number.isInteger(body.charts) ? body.charts : undefined });
        res.json({ success: true, commitSha: body.commitSha, bundle: body.bundle, bundleSize: body.bundleSize, rows, charts: body.charts, dropped: body.dropped, ...(proj?.preview_url && { previewUrl: proj.preview_url }) });
    } catch (err) {
        console.error('[data-dash] refresh failed:', err?.name === 'TimeoutError' ? 'timeout' : String(err?.message || err).slice(0, 100));
        if (userId) record('failed');
        if (!res.headersSent) refuse(502, 'save_failed');
    }
});

export default router;
