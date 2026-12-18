// Exported Android app usage (see lib/apkUsage.js):
//   POST /api/apk/open             body "p=<project id>&i=<install id>" (text) -> 204 always. Anonymous: no sign-in, no CORS answer
//                                   needed (the app sends a no-cors request and never reads the reply).
//   GET  /api/apk/download/:token  -> 302 to a fresh short-lived storage link for the creator's exported APK, counted once per link.
// Limits (same as the published-page beacon): at most 300 opens per address per app per day, held as keyed digests in memory
// with a key that is random per process and replaced daily. No address, user agent or install id is stored or logged.
import express from 'express';
import { createHmac, randomBytes } from 'node:crypto';
import { supabase as defaultClient, supabaseAdmin } from '../config/database.js';
import { requireSecret } from '../lib/requireSecret.js';
import { reportFailure } from '../lib/failureReporter.js';
import { readDownloadToken } from '../lib/apkUsage.js';
import { EXPORT_BUCKET } from '../lib/apkExport.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const IID = /^[0-9a-f]{32}$/;
const DAY_MS = 86_400_000;
export const OPENS_PER_ADDRESS_PER_DAY = 300;
const REDIRECT_SECONDS = 60;
const BOT_UA = /bot|crawl|spider|headless|curl\/|wget|python|httpclient|okhttp|axios|node-fetch|go-http|java\//i;

/** { projectId, installId } from the text body, or null. */
export function parseOpen(body) {
    if (typeof body !== 'string' || body.length > 200) return null;
    const q = new URLSearchParams(body);
    const p = String(q.get('p') || '').toLowerCase(), i = String(q.get('i') || '');
    return UUID.test(p) && IID.test(i) ? { projectId: p, installId: i } : null;
}

export function createApkUsageRouter({
    client = defaultClient,
    storage = () => (supabaseAdmin || defaultClient).storage,
    secret = () => requireSecret('INTERNAL_SECRET'),
    report = reportFailure,
    now = () => Date.now(),
    maxKeys = 50_000,
} = {}) {
    const router = express.Router();
    let key = randomBytes(32); let keyDay = Math.floor(now() / DAY_MS);
    const perAddress = new Map();
    const counted = new Map(); // download token mac -> expiry: a link fetched twice counts once (per process)
    const rollDay = () => { const d = Math.floor(now() / DAY_MS); if (d !== keyDay) { keyDay = d; key = randomBytes(32); perAddress.clear(); } };
    const keep = (map, k, v) => { map.delete(k); map.set(k, v); while (map.size > maxKeys) map.delete(map.keys().next().value); };

    router.post('/open', express.text({ type: () => true, limit: '1kb' }), (req, res) => {
        res.set('Cache-Control', 'no-store');
        res.status(204).end();
        try {
            const ping = parseOpen(req.body);
            const ua = String(req.headers['user-agent'] || '');
            if (!ping || !ua || BOT_UA.test(ua)) return;
            rollDay();
            const from = createHmac('sha256', key).update(`${req.ip}\n${ping.projectId}`).digest('base64');
            const n = perAddress.get(from) || 0;
            if (n >= OPENS_PER_ADDRESS_PER_DAY) return;
            keep(perAddress, from, n + 1);
            Promise.resolve(client.rpc('vibebuild_record_apk_open', { p_project: ping.projectId, p_iid: ping.installId }))
                .then((r) => { if (r?.error) report('apk:open', new Error('apk open could not be recorded'), { code: String(r.error.code || 'none').slice(0, 20) }); },
                    (e) => report('apk:open', new Error('apk open could not be recorded'), { error_name: String(e?.name || 'none') }));
        } catch (e) {
            report('apk:open', new Error('apk open could not be recorded'), { error_name: String(e?.name || 'none') });
        }
    });

    router.get('/download/:token', async (req, res) => {
        res.set('Cache-Control', 'no-store');
        let t;
        try { t = readDownloadToken(secret(), req.params.token, now()); } catch { t = null; }
        if (!t) return res.status(410).type('text').send('This download link has expired. Export the app again.');
        try {
            const { data, error } = await storage().from(EXPORT_BUCKET).createSignedUrl(t.path, REDIRECT_SECONDS, { download: t.fileName });
            if (error || !data?.signedUrl) return res.status(410).type('text').send('This download link has expired. Export the app again.');
            const id = req.params.token.slice(-32);
            for (const [k, exp] of counted) if (exp * 1000 < now()) counted.delete(k);
            if (!counted.has(id)) {
                keep(counted, id, t.expiresAtSec);
                recordDownload(client, t.projectId, report);
            }
            return res.redirect(302, data.signedUrl);
        } catch {
            return res.status(503).type('text').send('The download is not available right now. Try again.');
        }
    });

    return router;
}

/** Counts one APK file handed out. Never throws, never waits. */
export function recordDownload(client, projectId, report = reportFailure) {
    try {
        Promise.resolve(client.rpc('vibebuild_record_apk_download', { p_project: projectId }))
            .then((r) => { if (r?.error) report('apk:download', new Error('apk download could not be recorded'), { code: String(r.error.code || 'none').slice(0, 20) }); },
                (e) => report('apk:download', new Error('apk download could not be recorded'), { error_name: String(e?.name || 'none') }));
    } catch { /* counting never breaks an export */ }
}

export default createApkUsageRouter;
