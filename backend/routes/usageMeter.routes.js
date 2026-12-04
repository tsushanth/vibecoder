import express from 'express';
import rateLimit from 'express-rate-limit';
import { rateLimitKey } from '../lib/clientIp.js';
import { lookupUser } from '../lib/verifiedUser.js';
import { usageMeterEnabled } from '../lib/usageMeterFlag.js';
import { allFreeEnabled } from '../lib/allFree.js';
import { readUsageMeter } from '../services/usageMeter.js';

// GET /api/usage[?projectId=<id>]   the signed-in person's own fair-use numbers: builds used / left today, when the day's count resets,
// and (with projectId) tweaks used / left on that project. Read-only.
//
//  - Behind VIBEBUILD_USAGE_METER (default off: 404, as if the route did not exist) and only while VIBEBUILD_ALL_FREE is on, because the
//    numbers describe the fair-use caps, which are the only caps then.
//  - Identity comes ONLY from the caller's verified access token (same rule as the other creator routes). A userId in the query or body is
//    ignored. Chat-channel visitors who have no account token get nothing (401): their limits are per chat and not a per-person count.
//  - The counts are the ones the limits use (services/usageMeter.js reads services/fairUse.js); nothing is stored or estimated here.
//  - The answer has numbers and times only: no user id, no project id.
const PROJECT_ID = /^[A-Za-z0-9-]{8,64}$/;

export function createUsageMeterRouter({
    lookup = lookupUser, meter = readUsageMeter, enabled = usageMeterEnabled, allFree = allFreeEnabled,
    maxPerMinute = 60, now = () => new Date(), log = console.error,
} = {}) {
    const router = express.Router();
    router.use(rateLimit({ keyGenerator: rateLimitKey, windowMs: 60_000, limit: maxPerMinute, standardHeaders: false, legacyHeaders: false, message: { error: 'rate_limited' } }));
    router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

    router.get('/', async (req, res) => {
        if (!enabled() || !allFree()) return res.status(404).json({ error: 'not_found' });
        const who = await lookup(req);
        if (who.state === 'unavailable') return res.status(503).json({ error: 'auth_unavailable' });
        if (who.state !== 'ok') return res.status(401).json({ error: 'unauthorized' });
        const raw = req.query.projectId;
        if (raw !== undefined && !(typeof raw === 'string' && PROJECT_ID.test(raw))) return res.status(400).json({ error: 'invalid_project' });
        try {
            const at = now();
            const numbers = await meter(who.user.id, raw ?? null, at);
            res.json({ ok: true, now: at.toISOString(), ...numbers });
        } catch (e) {
            log(`[usage-meter] read failed: ${e?.code || 'error'}`);
            res.status(503).json({ error: 'usage_unavailable' });
        }
    });

    return router;
}
