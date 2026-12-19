// Autopilot (docs/AUTOPILOT.md, lib/autopilot.js). Creator routes, mounted at /api/projects/:id/autopilot, identity from the verified
// access token only:
//   GET    /  [?surface=android|web]           -> { available:false } | { available, enabled, goal, goals, published, needs_pro, pro_gate, paused,
//                                                 grandfathered_until (always null), needs_pro_reason, credits (null while the gate is off:
//                                                 { plan, left, grant, spent, resets_at, cost: { idea, change, undo }, pro_grant }), now, current, history }
//   402 { code: 'needs_pro' | 'no_credits', reason: 'credits', cost, left, resets_at } from PUT (switching on) and approve when the Pro gate is on (AUTOPILOT_PRO_GATE; lib/autopilot.js)
//   PUT    /            { enabled, goal, lang } -> the saved setting
//   POST   /proposals/:pid/approve              -> 202 { proposal }   (the change runs in the background; poll GET)
//   POST   /proposals/:pid/skip                 -> { proposal }
//   POST   /proposals/:pid/undo  { confirm }    -> { proposal } | 409 { code: 'later_changes' } when later changes would be undone too
// Owner's log, mounted at /api/admin/autopilot, with the shared worker key in x-admin-secret (like /api/admin/cleanup-stuck-builds):
//   GET    /                                   -> totals, cost per run, results and every proposal (ids cut to 8 characters)
//   POST   /propose      { projectId, force }   -> runs this week's proposal for one app now (tests and the first real cycle)
//   POST   /approve      { proposalId, wait }   -> approves as the app's creator, through the same path as the card
//   POST   /undo         { proposalId, confirm }
//   POST   /sweep                              -> one sweep now
import express from 'express';
import { verifiedUserId } from '../lib/verifiedUser.js';
import { isWorkerKey } from '../lib/workerKey.js';
import { reportFailure } from '../lib/failureReporter.js';
import { AutopilotError, MISSING, publicProposal } from '../lib/autopilot.js';

function fail(res, e, report, where) {
    if (e instanceof AutopilotError) return res.status(e.status).json({ error: e.code, code: e.code, ...(e.laterChanges && { laterChanges: true }), ...(e.current && { status: e.current }), ...(e.reason && { reason: e.reason }), ...(e.cost != null && { cost: e.cost, left: e.left, resets_at: e.resetsAt }) });
    if (MISSING(e)) return res.status(503).json({ error: 'not_available', code: 'not_available' });
    report(`autopilot:${where}`, new Error('autopilot request failed'), { code: String(e?.code || e?.name || 'none').slice(0, 20) });
    return res.status(500).json({ error: 'server_error', code: 'server_error' });
}

export function createAutopilotRouter({ autopilot, verifyUser = verifiedUserId, report = reportFailure, now = () => Date.now() } = {}) {
    const router = express.Router({ mergeParams: true });
    router.use(express.json({ limit: '8kb' }));
    const who = async (req, res) => {
        const userId = await verifyUser(req);
        if (!userId) { res.status(401).json({ error: 'Sign in again.', code: 'auth_required' }); return null; }
        return userId;
    };
    router.get('/', async (req, res) => {
        res.set('Cache-Control', 'private, no-store');
        try { const u = await who(req, res); if (!u) return; res.json(await autopilot.status(req.params.id, u, { surface: typeof req.query.surface === 'string' ? req.query.surface.slice(0, 16) : 'card' })); } catch (e) { fail(res, e, report, 'status'); }
    });
    router.put('/', async (req, res) => {
        try {
            const u = await who(req, res); if (!u) return;
            const b = req.body || {};
            const s = await autopilot.configure(req.params.id, u, { enabled: typeof b.enabled === 'boolean' ? b.enabled : undefined, goal: typeof b.goal === 'string' ? b.goal : undefined, lang: typeof b.lang === 'string' ? b.lang.slice(0, 16) : undefined, surface: typeof b.surface === 'string' ? b.surface.slice(0, 16) : 'card' });
            res.json({ success: true, enabled: s.enabled, goal: s.goal });
        } catch (e) { fail(res, e, report, 'configure'); }
    });
    router.post('/proposals/:pid/approve', async (req, res) => {
        try { const u = await who(req, res); if (!u) return; const p = await autopilot.approve(req.params.id, req.params.pid, u); res.status(202).json({ success: true, proposal: publicProposal(p, now()) }); }
        catch (e) { fail(res, e, report, 'approve'); }
    });
    router.post('/proposals/:pid/skip', async (req, res) => {
        try { const u = await who(req, res); if (!u) return; const p = await autopilot.skip(req.params.id, req.params.pid, u); res.json({ success: true, proposal: publicProposal(p, now()) }); }
        catch (e) { fail(res, e, report, 'skip'); }
    });
    router.post('/proposals/:pid/undo', async (req, res) => {
        try { const u = await who(req, res); if (!u) return; const p = await autopilot.undo(req.params.id, req.params.pid, u, { confirm: req.body?.confirm === true }); res.json({ success: true, proposal: publicProposal(p, now()) }); }
        catch (e) { fail(res, e, report, 'undo'); }
    });
    return router;
}

export function createAutopilotAdminRouter({ autopilot, store, key = () => process.env.WORKER_SECRET, report = reportFailure } = {}) {
    const router = express.Router();
    router.use(express.json({ limit: '8kb' }));
    router.use((req, res, next) => (isWorkerKey(req.headers['x-admin-secret'], key()) ? next() : res.status(401).json({ error: 'Unauthorized' })));
    router.get('/', async (req, res) => {
        res.set('Cache-Control', 'no-store');
        try { res.json(await autopilot.adminLog({ limit: Math.min(500, Math.max(1, Number(req.query.limit) || 200)) })); } catch (e) { fail(res, e, report, 'admin_log'); }
    });
    router.post('/propose', async (req, res) => {
        try { res.json(await autopilot.propose(String(req.body?.projectId || ''), { force: req.body?.force === true })); } catch (e) { fail(res, e, report, 'admin_propose'); }
    });
    router.post('/approve', async (req, res) => {
        try {
            const p = await store.proposal(String(req.body?.proposalId || ''));
            if (!p) return res.status(404).json({ error: 'not_found' });
            res.json({ proposal: await autopilot.approve(p.project_id, p.id, p.user_id, { wait: req.body?.wait === true }) });
        } catch (e) { fail(res, e, report, 'admin_approve'); }
    });
    router.post('/undo', async (req, res) => {
        try {
            const p = await store.proposal(String(req.body?.proposalId || ''));
            if (!p) return res.status(404).json({ error: 'not_found' });
            res.json({ proposal: await autopilot.undo(p.project_id, p.id, p.user_id, { confirm: req.body?.confirm === true }) });
        } catch (e) { fail(res, e, report, 'admin_undo'); }
    });
    router.post('/sweep', async (req, res) => {
        try { res.json(await autopilot.sweep()); } catch (e) { fail(res, e, report, 'admin_sweep'); }
    });
    return router;
}

/**
 * GET /api/me/autopilot-credits: the account's Autopilot credits ({ credits: null } while Autopilot or its Pro gate is off).
 * The app reads it on open to show the one-time "Autopilot credits" notice and the balance.
 */
export function createAutopilotCreditsRouter({ autopilot, verifyUser = verifiedUserId, report = reportFailure } = {}) {
    const router = express.Router();
    router.get('/', async (req, res) => {
        res.set('Cache-Control', 'private, no-store');
        try {
            const userId = await verifyUser(req);
            if (!userId) return res.status(401).json({ error: 'Sign in again.', code: 'auth_required' });
            res.json({ credits: await autopilot.account(userId) });
        } catch (e) { fail(res, e, report, 'account'); }
    });
    return router;
}
