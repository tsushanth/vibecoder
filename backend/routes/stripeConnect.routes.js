import express from 'express';
import rateLimit from 'express-rate-limit';
import { rateLimitKey } from '../lib/clientIp.js';
import { supabase as defaultSupabase } from '../config/database.js';
import { verifiedUserId } from '../lib/verifiedUser.js';
import { appSubdomains } from '../lib/appSubdomains.js';

// "Connect with Stripe" for a creator's app (services/stripeConnect.js). Off unless STRIPE_CONNECT_ENABLED=true: every route then
// answers 404 connect_disabled and the clients keep the manual-key notice.
//   POST   /api/projects/:id/stripe-connect/start   body {"client":"web"|"android"} -> { url } (Stripe-hosted onboarding)
//   DELETE /api/projects/:id/stripe-connect         VibeBuild stops using the account
//   GET    /api/stripe-connect/return/:id?client=&step=return|refresh   where Stripe sends the creator back (no state change)
// Identity comes only from the verified Supabase token; the caller must own the project.
const PROJECT_ID = /^[A-Za-z0-9-]{8,64}$/;
const STRIPE_CODES = new Set(['StripeConnectionError', 'StripeAPIError', 'StripeRateLimitError', 'StripeAuthenticationError', 'StripePermissionError', 'StripeInvalidRequestError']);

export function createStripeConnectRouter({ connect, enabled, supabase = defaultSupabase, verifyUser = verifiedUserId, selfUrl = process.env.SELF_URL || 'https://vibecoder-api.fly.dev', baseDomain = process.env.BASE_DOMAIN || 'vibebuild.cc', log = console.error, maxPerMinute = 20 }) {
    const router = express.Router({ mergeParams: true });
    router.use(rateLimit({ keyGenerator: rateLimitKey, windowMs: 60_000, limit: maxPerMinute, standardHeaders: false, legacyHeaders: false, message: { error: 'rate_limited' } }));
    router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
    router.use((req, res, next) => (enabled && connect ? next() : res.status(404).json({ error: 'connect_disabled' })));
    router.use(async (req, res, next) => {
        const uid = await verifyUser(req);
        if (!uid) return res.status(401).json({ error: 'unauthorized' });
        const id = req.params.id;
        if (!PROJECT_ID.test(id)) return res.status(404).json({ error: 'not_found' });
        const { data: project, error } = await supabase.from('projects').select('id, creator_id, preview_url, published_url').eq('id', id).single();
        if (error || !project) return res.status(404).json({ error: 'not_found' });
        if (project.creator_id !== uid) return res.status(403).json({ error: 'forbidden' });
        req.projectId = id;
        req.appSubdomains = appSubdomains(project, baseDomain);
        next();
    });
    router.use(express.json({ limit: '2kb' }));

    const fail = (res, op, id, e) => {
        const stripeSide = STRIPE_CODES.has(e?.type) || e?.code === 'stripe_bad_response';
        log(`[stripe-connect] ${op} failed project=${id} type=${e?.type || e?.code || 'error'}`);
        return res.status(502).json({ error: stripeSide ? 'stripe_unavailable' : 'secret_store_unavailable' });
    };

    router.post('/start', async (req, res) => {
        const client = req.body?.client === 'android' ? 'android' : 'web';
        const back = (step) => `${String(selfUrl).replace(/\/+$/, '')}/api/stripe-connect/return/${encodeURIComponent(req.projectId)}?client=${client}&step=${step}`;
        try {
            res.json(await connect.start(req.projectId, req.appSubdomains, { returnUrl: back('return'), refreshUrl: back('refresh') }));
        } catch (e) { fail(res, 'start', req.projectId, e); }
    });

    router.delete('/', async (req, res) => {
        try { await connect.disconnect(req.projectId, req.appSubdomains); res.status(204).end(); } catch (e) { fail(res, 'disconnect', req.projectId, e); }
    });

    router.use((err, req, res, next) => {
        if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'request_too_large' });
        if (err?.type === 'entity.parse.failed' || err instanceof SyntaxError) return res.status(400).json({ error: 'bad_json' });
        next(err);
    });
    return router;
}

// Where Stripe sends the creator back after (or instead of finishing) onboarding. It changes nothing: the web project page and the
// Android screen re-read the connection, which refreshes it from Stripe. Fixed destinations only, so it cannot be an open redirect.
export function createStripeConnectReturnRouter({ webAppUrl = process.env.WEB_APP_URL || 'https://vibebuild.cc' } = {}) {
    const router = express.Router();
    router.get('/:id', (req, res) => {
        const id = req.params.id;
        if (!PROJECT_ID.test(id)) return res.status(404).type('text/plain').send('Not found');
        const step = req.query.step === 'refresh' ? 'refresh' : 'return';
        res.set('Cache-Control', 'no-store');
        if (req.query.client !== 'android') return res.redirect(302, `${String(webAppUrl).replace(/\/+$/, '')}/project/${encodeURIComponent(id)}?stripe=${step}`);
        const msg = step === 'refresh' ? 'This Stripe link has expired. Go back to the VibeBuild app and tap Connect with Stripe again.' : 'You can go back to the VibeBuild app now.';
        res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
        res.type('html').send(`<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>VibeBuild</title><style>body{font-family:system-ui,sans-serif;max-width:28rem;margin:4rem auto;padding:0 1rem;text-align:center;color:#111}</style></head><body><h1>Stripe</h1><p>${msg}</p></body></html>`);
    });
    return router;
}
