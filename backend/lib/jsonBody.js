import express from 'express';

// The global JSON body parser, minus the routes that must not have it:
// - Stripe and Slack sign the raw body, so their routes read and verify it themselves.
// - DELETE /api/auth/account reads nothing from the body (the caller is the user in the access token). Parsing it only let a
//   slow or cut-off body hold the deletion open until the client gave up (ScribeAI #369: 12 Android deletions ended 180 s later
//   as 400 "request aborted"). The apps still send {userId}; it is ignored, as it always was for authority.
export function skipJsonBody(req) {
    const url = req.originalUrl || req.url || '';
    if (url === '/api/subscriptions/stripe-webhook' || url.startsWith('/api/slack/')) return true;
    const path = url.split('?')[0];
    return req.method === 'DELETE' && path === '/api/auth/account';
}

export function jsonBody({ limit = '50mb' } = {}) {
    const parse = express.json({ limit });
    return (req, res, next) => (skipJsonBody(req) ? next() : parse(req, res, next));
}
