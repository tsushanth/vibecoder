// Slides exports (SLIDES_MODE_ENABLED; while it is off every route here steps aside, so the path answers as it did before).
//   GET /api/projects/modes              -> { slides, sourceDoc, quickEdit, dataDash, aabExport }: which optional modes the server takes right now (always answers; no sign-in).
//                                           Clients show the Slides picker / Attach a document only while these are true.
//   GET /api/projects/:id/slides         -> { success, isDeck, slides, title }       (owner, or anyone for a listed app with public code read)
//   GET /api/projects/:id/slides.pptx    -> the deck as an editable PowerPoint file  (owner only)
//   GET /api/projects/:id/slides.pdf     -> the deck as a PDF, one page per slide     (owner only; printed by the build worker)
import express from 'express';
import rateLimit from 'express-rate-limit';
import { WORKER_URL, WORKER_SECRET } from '../config/constants.js';
import { rateLimitKey } from '../lib/clientIp.js';
import { authorizeRead, loadBundle } from './codeAccess.routes.js';
import { slidesEnabled, deckFromBundle, deckToPptx, pptxName } from '../lib/slides.js';
import { sourceDocEnabled } from '../lib/sourceDoc.js';
import { quickEditEnabled } from './quickEdit.routes.js';
import { dataDashEnabled } from '../lib/dataDash.js';
import { aabExportEnabled } from '../lib/aabExport.js';
import { appEvents, sourceFromRequest } from '../lib/appEventsInstance.js';

const router = express.Router();
const gate = (req, res, next) => (slidesEnabled() ? next() : next('route'));
const exportLimiter = rateLimit({ windowMs: 60_000, max: 10, standardHeaders: true, legacyHeaders: false, keyGenerator: rateLimitKey, message: { error: 'Too many exports. Try again in a minute.', code: 'rate_limited' } });
const noStore = (res) => { res.set('Cache-Control', 'private, no-store'); res.set('X-Content-Type-Options', 'nosniff'); };
const FAIL = { not_a_deck: [404, 'This project is not a slide deck'], unreadable_bundle: [422, 'The stored slides could not be read'], no_files: [404, 'No slides for this version'], busy: [503, 'Busy right now. Try again in a few seconds.'] };

router.get('/modes', (req, res) => {
    res.set('Cache-Control', 'public, max-age=60');
    res.json({ slides: slidesEnabled(), sourceDoc: sourceDocEnabled(), quickEdit: quickEditEnabled(), dataDash: dataDashEnabled(), aabExport: aabExportEnabled() });
});

async function loadDeck(req, res, { ownerOnly }) {
    const auth = await authorizeRead(req, res);
    if (!auth) return null;
    if (ownerOnly && !auth.isOwner) { res.status(404).json({ error: 'Project not found', code: 'not_found' }); return null; }
    const b = await loadBundle(auth.project);
    const r = b.error ? { code: b.code } : deckFromBundle(b.bundle);
    if (!r.deck) {
        const [status, error] = FAIL[r.code] || [500, 'The slides could not be read'];
        if (r.code === 'busy') res.set('Retry-After', '5');
        res.status(status).json({ error, code: r.code });
        return null;
    }
    return { auth, deck: r.deck };
}

router.get('/:id/slides', gate, exportLimiter, async (req, res) => {
    try {
        noStore(res);
        const auth = await authorizeRead(req, res);
        if (!auth) return;
        const b = await loadBundle(auth.project);
        const r = b.error ? { code: b.code } : deckFromBundle(b.bundle);
        if (b.error && b.code === 'busy') { res.set('Retry-After', '5'); return res.status(503).json({ error: FAIL.busy[1], code: 'busy' }); }
        res.json({ success: true, isDeck: !!r.deck, ...(r.deck && { slides: r.deck.slides.length, title: r.deck.title }) });
    } catch (err) {
        console.error('[slides] info failed:', err?.name === 'TimeoutError' ? 'timeout' : 'failed');
        if (!res.headersSent) res.status(500).json({ error: 'The slides could not be read', code: 'server_error' });
    }
});

router.get('/:id/slides.pptx', gate, exportLimiter, async (req, res) => {
    try {
        noStore(res);
        const got = await loadDeck(req, res, { ownerOnly: true });
        if (!got) return;
        const bytes = await deckToPptx(got.deck);
        res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
        res.set('Content-Disposition', `attachment; filename="${pptxName(got.deck.title)}.pptx"`);
        res.set('Content-Length', String(bytes.length));
        appEvents.emit('slides_exported', { userId: got.auth.userId, props: { format: 'pptx', count: got.deck.slides.length, source: sourceFromRequest(req) } });
        res.end(bytes);
    } catch (err) {
        console.error('[slides] pptx failed:', String(err?.message || err).slice(0, 100));
        if (!res.headersSent) res.status(500).json({ error: 'The PowerPoint file could not be made', code: 'server_error' });
    }
});

router.get('/:id/slides.pdf', gate, exportLimiter, async (req, res) => {
    try {
        noStore(res);
        const got = await loadDeck(req, res, { ownerOnly: true });
        if (!got) return;
        const r = await fetch(`${WORKER_URL}/slides/pdf`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'x-worker-secret': WORKER_SECRET },
            body: JSON.stringify({ deck: got.deck }), signal: AbortSignal.timeout(60000),
        });
        if (!r.ok || !String(r.headers.get('content-type') || '').includes('application/pdf')) {
            if (r.status === 429) res.set('Retry-After', '10');
            return res.status(r.status === 429 ? 503 : 502).json({ error: 'The PDF could not be made right now. Please try again.', code: r.status === 429 ? 'busy' : 'pdf_failed' });
        }
        const bytes = Buffer.from(await r.arrayBuffer());
        res.set('Content-Type', 'application/pdf');
        res.set('Content-Disposition', `attachment; filename="${pptxName(got.deck.title)}.pdf"`);
        res.set('Content-Length', String(bytes.length));
        appEvents.emit('slides_exported', { userId: got.auth.userId, props: { format: 'pdf', count: got.deck.slides.length, source: sourceFromRequest(req) } });
        res.end(bytes);
    } catch (err) {
        console.error('[slides] pdf failed:', err?.name === 'TimeoutError' ? 'timeout' : String(err?.message || err).slice(0, 100));
        if (!res.headersSent) res.status(502).json({ error: 'The PDF could not be made right now. Please try again.', code: 'pdf_failed' });
    }
});

export default router;
