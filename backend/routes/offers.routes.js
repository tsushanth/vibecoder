// The win-back offer for Autopilot's Pro (lib/winbackOffer.js). Identity from the verified access token only.
//
//   GET  /api/offers/winback          -> { success, eligible, offerTag: 'winback14', arm: 'offer'|'holdout', reason }
//   POST /api/offers/winback/events   { event: offer_shown|offer_clicked|offer_accepted|offer_dismissed|purchase_failed, props? } -> 204
//
// The app shows Google Play's offer tagged offerTag only when eligible is true. While the Autopilot Pro gate is off the answer is
// always eligible: false (reason 'gate_off').
import express from 'express';
import { verifiedUserId } from '../lib/verifiedUser.js';
import { CLIENT_EVENTS } from '../lib/winbackOffer.js';

const HOUR_MS = 3_600_000;
const PER_HOUR = 60;

export function createOffersRouter({ winback, verifyUser = verifiedUserId, now = () => Date.now() } = {}) {
    const router = express.Router();
    router.use(express.json({ limit: '4kb' }));
    const hits = new Map(); // key -> { n, until }: a small per-account hourly limit, in memory
    const take = (key) => {
        const t = now(); const h = hits.get(key);
        if (!h || h.until <= t) { if (hits.size > 10_000) hits.clear(); hits.set(key, { n: 1, until: t + HOUR_MS }); return true; }
        if (h.n >= PER_HOUR) return false;
        h.n += 1; return true;
    };
    const who = async (req, res) => {
        const userId = await verifyUser(req).catch(() => null);
        if (!userId) { res.status(401).json({ success: false, error: 'Sign in again.', code: 'auth_required' }); return null; }
        return userId;
    };

    router.get('/winback', async (req, res) => {
        res.set('Cache-Control', 'private, no-store');
        const u = await who(req, res); if (!u) return;
        if (!take(`get:${u}`)) return res.status(429).json({ success: false, error: 'Too many requests. Try again later.' });
        res.json({ success: true, ...(await winback.eligibility(u)) });
    });

    router.post('/winback/events', async (req, res) => {
        const u = await who(req, res); if (!u) return;
        const { event, props } = req.body || {};
        if (typeof event !== 'string' || !CLIENT_EVENTS.includes(event)) return res.status(400).json({ success: false, error: 'Unknown event' });
        if (take(`event:${u}`)) {
            const meta = props && typeof props === 'object' && !Array.isArray(props) && JSON.stringify(props).length <= 2000 ? props : {};
            await winback.recordClientEvent(u, event, meta);
        }
        res.status(204).end();
    });
    return router;
}
