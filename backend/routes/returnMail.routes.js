// Public routes of the one-way return emails (services/returnMail.js):
//
//   GET  /api/return-mail/unsubscribe?t=<token>   a confirmation page with one button (a mail scanner that opens the link changes nothing)
//   POST /api/return-mail/unsubscribe?t=<token>   the unsubscribe itself: the button, and the one-click request mail apps send (RFC 8058)
//   GET  /api/return-mail/c/<token>               a tracked link: a passive "tracked_link_clicked" event, then a redirect into the app
//   POST /api/return-mail/webhook                 the mail provider's bounce and complaint reports (signature checked on the raw body)
//
// Every route answers as if it did not exist (falls through to the normal 404) until RETURN_MAIL_SECRET is set; the webhook also needs
// RETURN_MAIL_WEBHOOK_SECRET. Identity is always the signed token: nothing here reads a client-supplied user id.
import express from 'express';
import { createHash } from 'node:crypto';
import { verifyUnsubscribe, verifySvixSignature } from '../lib/returnMailToken.js';
import { routesEnabled, readConfig } from '../services/returnMail.js';
import { createWindowLimiter } from '../lib/rateWindow.js';
import { returnMail } from '../services/returnMailInstance.js';

const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title></head>` +
    `<body style="font-family:Arial,Helvetica,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;line-height:1.5"><h1 style="font-size:1.25rem">${title}</h1>${body}</body></html>`;
const noStore = (res) => { res.set('Cache-Control', 'no-store'); res.set('Referrer-Policy', 'no-referrer'); };
const TOKEN_IN_QUERY = /^[A-Za-z0-9_.-]{1,400}$/;

export function createReturnMailRouter({ service, env = process.env, now = () => Date.now() } = {}) {
    const router = express.Router();
    const limit = createWindowLimiter({ windowMs: 60_000, max: 120, now });
    const on = (req, res, next) => {
        if (!routesEnabled(env)) return next('router');
        if (!limit.hit(req.ip || 'unknown')) return res.status(429).type('text/plain').send('Too many requests.');
        next();
    };

    const tokenFrom = (req) => (typeof req.query.t === 'string' && TOKEN_IN_QUERY.test(req.query.t) ? req.query.t : '');

    router.get('/unsubscribe', on, (req, res) => {
        noStore(res);
        const t = tokenFrom(req);
        const v = verifyUnsubscribe(env.RETURN_MAIL_SECRET, t);
        if (!v.ok) return res.status(400).type('html').send(page('This link is not valid', '<p>The unsubscribe link could not be read. It may have been cut off in your email app.</p>'));
        res.type('html').send(page('Unsubscribe from VibeBuild updates', `<p>Press the button to stop these update emails.</p><form method="post" action="/api/return-mail/unsubscribe?t=${t}"><button type="submit" style="font-size:1rem;padding:.6rem 1rem">Unsubscribe</button></form>`));
    });

    router.post('/unsubscribe', on, async (req, res) => {
        noStore(res);
        const v = verifyUnsubscribe(env.RETURN_MAIL_SECRET, tokenFrom(req));
        if (!v.ok) return res.status(400).type('html').send(page('This link is not valid', '<p>The unsubscribe link could not be read.</p>'));
        let r = { ok: false };
        try { r = await service.unsubscribe(v.userId); } catch { /* answered below */ }
        if (!r.ok) return res.status(503).type('html').send(page('Not saved', '<p>We could not save that just now. Please try the link again in a few minutes.</p>'));
        res.type('html').send(page('You are unsubscribed', '<p>You will not get these update emails any more.</p>'));
    });

    router.get('/c/:token', on, (req, res) => {
        noStore(res);
        let r = { ok: false };
        try { r = service.click(req.params.token, { userAgent: req.method === 'HEAD' ? '' : String(req.headers['user-agent'] || '') }); } catch { /* the person still lands in the app */ }
        res.redirect(302, r.ok ? r.location : `${readConfig(env).webBase}/`);
    });

    router.post('/webhook', (req, res, next) => {
        if (!routesEnabled(env) || !env.RETURN_MAIL_WEBHOOK_SECRET) return next('router');
        next();
    }, express.raw({ type: () => true, limit: '256kb' }), async (req, res) => {
        const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (!verifySvixSignature({ secret: env.RETURN_MAIL_WEBHOOK_SECRET, headers: req.headers, rawBody: raw, nowMs: now() })) return res.status(401).json({ error: 'bad signature' });
        let evt;
        try { evt = JSON.parse(raw.toString('utf8')); } catch { return res.status(400).json({ error: 'bad body' }); }
        try { await service.handleProviderEvent(evt); } catch { /* acknowledged anyway: the provider would only retry the same event */ }
        res.json({ received: true });
    });

    return router;
}

export default createReturnMailRouter({ service: returnMail });
