import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { jsonBody, skipJsonBody } from '../../lib/jsonBody.js';

// DELETE /api/auth/account reads nothing from the body, so the body is not parsed: a slow or cut-off body cannot hold the
// deletion open (ScribeAI #369 sibling). Every other route keeps the JSON parser; Stripe/Slack keep their raw bodies.
const app = express();
app.use(jsonBody());
app.delete('/api/auth/account', (req, res) => res.status(401).json({ reached: true, body: req.body ?? null }));
app.post('/api/x', (req, res) => res.json({ body: req.body }));
app.use((err, req, res, next) => res.status(err.status || 500).json({ type: err.type }));

test('skipJsonBody: account deletion, Stripe and Slack skip; everything else parses', () => {
    assert.equal(skipJsonBody({ method: 'DELETE', originalUrl: '/api/auth/account' }), true);
    assert.equal(skipJsonBody({ method: 'DELETE', originalUrl: '/api/auth/account?x=1' }), true);
    assert.equal(skipJsonBody({ method: 'POST', originalUrl: '/api/subscriptions/stripe-webhook' }), true);
    assert.equal(skipJsonBody({ method: 'POST', originalUrl: '/api/slack/events' }), true);
    assert.equal(skipJsonBody({ method: 'POST', originalUrl: '/api/auth/account' }), false);
    assert.equal(skipJsonBody({ method: 'DELETE', originalUrl: '/api/projects/abc' }), false);
});

test('a broken body on account deletion still reaches the route; other routes still parse JSON', async () => {
    const srv = await listen(app);
    try {
        const r = await fetch(`${srv.base}/api/auth/account`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: '{bad' });
        assert.deepEqual(await r.json(), { reached: true, body: null });
        const p = await fetch(`${srv.base}/api/x`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"a":1}' });
        assert.deepEqual(await p.json(), { body: { a: 1 } });
    } finally { await srv.close(); }
});

test('a body that never finishes does not hold account deletion open', async () => {
    const srv = await listen(app);
    const u = new URL(srv.base);
    try {
        const reply = await new Promise((resolve, reject) => {
            const s = net.connect(Number(u.port), u.hostname, () => {
                s.write('DELETE /api/auth/account HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{"userId":');
            });
            let b = ''; s.on('data', (c) => { b += c; if (b.includes('reached')) { s.destroy(); resolve(b); } });
            s.on('error', reject);
            setTimeout(() => { s.destroy(); resolve(b); }, 1500);
        });
        assert.match(reply, /HTTP\/1\.1 401/);
    } finally { await srv.close(); }
});
