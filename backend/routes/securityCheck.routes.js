import express from 'express';
import rateLimit from 'express-rate-limit';
import { rateLimitKey } from '../lib/clientIp.js';
import { supabase as defaultSupabase } from '../config/database.js';
import { verifiedUserId } from '../lib/verifiedUser.js';
import { checkBundle } from '../lib/securityCheck.js';
import { scanBundle, scanEnabled, SCAN_VERSION } from '../lib/securityScan.js';
import { allFreeEnabled, fairUseConfig } from '../lib/allFree.js';
import { countTodayUsage, nextUtcMidnight } from '../services/fairUse.js';

// Contract vb610 (report items 7 and 10), used by the web publish sheet and the Android app.
//
//   GET /api/projects/:id/security-check   creator only (same rule as /api/projects/:id/usage)
//     200 { findings: [{ kind: 'public_admin'|'secret_in_code'|'anyone_can_delete', file: string|null }], checked: true }
//     401 unauthorized, 404 not_found | no_files (no code at all), 403 forbidden, 409 not_ready (still building), 503 check_unavailable
//     (the bundle cannot be read, or the build server is busy)
//     From the project's current stored bundle (lib/securityCheck.js), no model call.
//     With SECURITY_SCAN_ENABLED=true (lib/securityScan.js, scan v2) each finding also has severity 'serious'|'warning', and may have
//     tables, columns, detail, and (serious only) fix: { words }, the fixed English change request a "Fix it" button sends as a normal change
//     (POST /api/projects/:id/tweak, via 'security_fix'); the body also has version: 2 and scanned: { files, tables }. New kinds:
//     page_password, anyone_can_write, open_guest_writes, payment_from_url. Clients built before v2 drop kinds they do not know and hide the
//     line when every finding is unknown, so they never show "No security findings" for a scan that found something.
//     The bundle or its vibe.schema.json unreadable: 503 check_unavailable (never a clean result).
//
//   GET /api/me/build-limits               signed-in creator
//     200 { builds: { used, limit, left, resetsAt }, changesPerProject, allFree }
//     The same count the daily build limit refuses on (services/fairUse.js: subscription_usage 'generation' rows since UTC midnight).
//     With VIBEBUILD_ALL_FREE off no daily build cap is enforced, so limit / left / changesPerProject are null.
//     503 limits_unavailable when the count cannot be read (the clients then hide the line).
const PROJECT_ID = /^[A-Za-z0-9-]{8,64}$/;

const limiter = (max) => rateLimit({ keyGenerator: rateLimitKey, windowMs: 60_000, limit: max, standardHeaders: false, legacyHeaders: false, message: { error: 'rate_limited' } });
const noStore = (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };

async function defaultLoadBundle(project) {
    const { loadBundle } = await import('./codeAccess.routes.js');
    return loadBundle(project);
}

export function createSecurityCheckRouter({ supabase = defaultSupabase, verifyUser = verifiedUserId, loadBundle = defaultLoadBundle, check = checkBundle, scan = scanBundle, scanOn = () => scanEnabled(), log = console.error, maxPerMinute = 30 } = {}) {
    const router = express.Router({ mergeParams: true });
    router.use(limiter(maxPerMinute));
    router.use(noStore);
    router.get('/', async (req, res) => {
        const uid = await verifyUser(req);
        if (!uid) return res.status(401).json({ error: 'unauthorized' });
        const id = req.params.id;
        if (!PROJECT_ID.test(id)) return res.status(404).json({ error: 'not_found' });
        const { data: project, error } = await supabase.from('projects').select('id, creator_id, github_repo, updated_at, status').eq('id', id).single();
        if (error || !project) return res.status(404).json({ error: 'not_found' });
        if (project.creator_id !== uid) return res.status(403).json({ error: 'forbidden' });
        // Still building: there is no code to check yet. The app asks from the "leave while it builds" dialog, and this used to answer
        // 503 check_unavailable, read as a server fault (29 Dec: every 503 on this route came seconds before that build was ready).
        if (project.status === 'building') return res.status(409).json({ error: 'not_ready' });
        try {
            const b = await loadBundle(project);
            if (b?.error === 404) return res.status(404).json({ error: 'no_files' }); // a project with no files (a build that never finished): nothing to check
            if (scanOn()) {
                const r = b && typeof b.bundle === 'string' ? scan(b.bundle) : null;
                if (!r) return res.status(503).json({ error: 'check_unavailable' });
                return res.json({ findings: r.findings, checked: true, version: SCAN_VERSION, scanned: { files: r.files, tables: r.tables } });
            }
            const findings = b && typeof b.bundle === 'string' ? check(b.bundle) : null;
            if (!findings) return res.status(503).json({ error: 'check_unavailable' });
            res.json({ findings, checked: true });
        } catch (e) {
            log(`[security-check] failed project=${id} code=${e?.code || 'error'}`);
            res.status(503).json({ error: 'check_unavailable' });
        }
    });
    return router;
}

export function createBuildLimitsRouter({ verifyUser = verifiedUserId, countToday = countTodayUsage, allFree = allFreeEnabled, config = fairUseConfig, now = () => new Date(), maxPerMinute = 60 } = {}) {
    const router = express.Router();
    router.use(limiter(maxPerMinute));
    router.use(noStore);
    router.get('/', async (req, res) => {
        const uid = await verifyUser(req);
        if (!uid) return res.status(401).json({ error: 'unauthorized' });
        const at = now();
        const resetsAt = nextUtcMidnight(at).toISOString().replace('.000Z', 'Z');
        const used = await countToday(uid, 'generation', at);
        if (typeof used !== 'number') return res.status(503).json({ error: 'limits_unavailable' });
        if (!allFree()) return res.json({ builds: { used, limit: null, left: null, resetsAt }, changesPerProject: null, allFree: false });
        const cfg = config();
        const limit = cfg.dailyGenerations;
        res.json({ builds: { used, limit, left: Math.max(0, limit - used), resetsAt }, changesPerProject: cfg.tweaksPerProject, allFree: true });
    });
    return router;
}
