// Slides on the worker (SLIDES_MODE_ENABLED=true; every route answers 404 while it is off).
//   POST /slides/pdf  { deck }  -> application/pdf, one 1280x720 page per slide, printed by the box's Chrome from the rendered page.
// New decks and changes run through the normal /generate and /tweak routes (outputType "slides" / a project holding deck.json), so
// the project, callback, git and credit paths stay the ones every build uses; this file holds only the slides-only extras.
import { normalizeDeck, renderDeckHtml } from './deck.js';
import { LAUNCH_ARGS, serveFromMemory, CHECK_ORIGIN } from '../browsercheck.js';

export const slidesEnabled = (env = process.env) => env.SLIDES_MODE_ENABLED === 'true';

/** Deck -> PDF bytes. Chrome runs offline (the same launch flags as the build check), the page is served from memory. */
export async function deckPdf(deck, { chrome = process.env.CHROME_PATH, timeoutMs = 45000, puppeteer = null } = {}) {
    const pp = puppeteer || (await import('puppeteer-core')).default;
    const browser = await pp.launch({ executablePath: chrome, headless: true, args: LAUNCH_ARGS });
    const timer = setTimeout(() => { browser.close().catch(() => {}); }, timeoutMs);
    try {
        const page = await browser.newPage();
        await page.setJavaScriptEnabled(false); // the print styles show every slide; the navigation script is not needed
        await serveFromMemory(page, { 'index.html': renderDeckHtml(deck) });
        await page.goto(`${CHECK_ORIGIN}/index.html`, { waitUntil: 'load', timeout: timeoutMs });
        return Buffer.from(await page.pdf({ width: '1280px', height: '720px', printBackground: true, preferCSSPageSize: true }));
    } finally {
        clearTimeout(timer);
        await browser.close().catch(() => {});
    }
}

export function registerSlidesRoutes(app, { authMiddleware, slot, enabled = slidesEnabled, pdf = deckPdf }) {
    app.post('/slides/pdf', authMiddleware, async (req, res) => {
        if (!enabled()) return res.status(404).json({ error: 'not found' });
        const deck = normalizeDeck(req.body?.deck);
        if (!deck) return res.status(400).json({ error: 'deck is not usable' });
        const release = slot.acquire(); // the release function, or null when every slot is taken
        if (!release) return res.status(429).json({ error: 'Worker busy. Try again in a moment.' });
        try {
            const bytes = await pdf(deck);
            res.set('Content-Type', 'application/pdf');
            res.set('Content-Length', String(bytes.length));
            res.end(bytes);
        } catch (e) {
            console.error('[slides/pdf] failed:', String(e?.message || e).slice(0, 120));
            res.status(503).json({ error: 'The PDF could not be made right now.' });
        } finally {
            release();
        }
    });
}
