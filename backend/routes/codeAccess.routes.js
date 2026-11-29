// Code access: a read-only view of a project's files, a ZIP download, and import of a static site. Everything here is behind flags that
// default OFF (lib/codeAccessFlags.js); when a flag is off the route calls next() and the request is answered as it always was.
//
//   GET  /api/projects/:id/code[?sha=]      file list + text contents of the current (or one saved) version
//   GET  /api/projects/:id/download[?sha=]  the same files as a ZIP
//   POST /api/projects/import               create a project from a static-site ZIP (base64) or pasted HTML
//
// Who may read code: the project's creator (proved by their access token, never by an id in the request), and anyone for a project the
// creator listed publicly (those can already be remixed, which copies the code). A private project answers 401 without a valid token
// and 404 to a signed-in stranger. File contents are only ever sent inside JSON (never served as a page), so a stored file can not be
// sniffed into HTML on our origin; the ZIP is an attachment with nosniff.
import express from 'express';
import rateLimit from 'express-rate-limit';
import { supabase } from '../config/database.js';
import { WORKER_URL, WORKER_SECRET, FREE_TWEAKS_DEFAULT } from '../config/constants.js';
import { rateLimitKey } from '../lib/clientIp.js';
import { lookupUser } from '../lib/verifiedUser.js';
import { denyUnlessActor } from '../lib/actAs.js';
import { costGuard, sendRefusal, isEstablished } from '../lib/costGuard.js';
import { codeAccessFlags } from '../lib/codeAccessFlags.js';
import { readZip, writeZip, ZipError, STORED_LIMITS } from '../lib/zipKit.js';
import { prepareImport, MAX_PASTE_BYTES } from '../lib/importProject.js';

const router = express.Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA = /^[0-9a-f]{7,40}$/i;
const MAX_INLINE_FILE = 512 * 1024;       // a text file longer than this is listed but not sent
const MAX_INLINE_TOTAL = 3 * 1024 * 1024; // all inline text in one answer
const MAX_ZIP_B64 = Math.ceil((5 * 1024 * 1024 * 4) / 3) + 8;

const TEXT_EXT = new Set(['html', 'htm', 'css', 'js', 'mjs', 'cjs', 'json', 'svg', 'txt', 'md', 'xml', 'webmanifest', 'map', 'ts', 'tsx', 'jsx', 'yml', 'yaml', 'toml', 'csv']);
const LANG = { html: 'html', htm: 'html', svg: 'html', xml: 'html', css: 'css', js: 'javascript', mjs: 'javascript', cjs: 'javascript', json: 'json', webmanifest: 'json', md: 'markdown', ts: 'javascript', tsx: 'javascript', jsx: 'javascript' };
const extOf = (p) => { const b = p.split('/').pop(); const i = b.lastIndexOf('.'); return i > 0 ? b.slice(i + 1).toLowerCase() : ''; };

/** Pure: stored files -> the list the web shows. Text is sent inline within the caps; everything else is listed by name and size. */
export function describeFiles(files) {
    const sorted = [...files].sort((a, b) => (a.path === 'index.html' ? -1 : b.path === 'index.html' ? 1 : a.path.localeCompare(b.path)));
    let inline = 0, omitted = 0, totalBytes = 0;
    const list = sorted.map((f) => {
        totalBytes += f.data.length;
        const ext = extOf(f.path);
        const text = TEXT_EXT.has(ext) && !f.data.subarray(0, 8192).includes(0);
        const entry = { path: f.path, size: f.data.length, text, language: LANG[ext] || 'text' };
        if (!text) return entry;
        if (f.data.length > MAX_INLINE_FILE || inline + f.data.length > MAX_INLINE_TOTAL) { entry.tooLarge = true; omitted += 1; return entry; }
        inline += f.data.length;
        entry.content = f.data.toString('utf8');
        return entry;
    });
    return { files: list, omitted, totalBytes };
}

const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'app';

const noStore = (res) => { res.set('Cache-Control', 'private, no-store'); res.set('X-Content-Type-Options', 'nosniff'); };

async function workerJson(path, timeoutMs) {
    const r = await fetch(`${WORKER_URL}${path}`, { headers: { 'x-worker-secret': WORKER_SECRET }, signal: AbortSignal.timeout(timeoutMs) });
    let body = null; try { body = await r.json(); } catch { /* not JSON */ }
    return { status: r.status, ok: r.ok, body };
}

/** The base64 ZIP of the project's current files (repo first, stored copy second) or of one saved version. */
async function loadBundle(project, sha) {
    if (sha) {
        if (!project.github_repo) return { error: 404, code: 'no_history' };
        let r;
        try { r = await workerJson(`/bundle-at/${encodeURIComponent(project.github_repo)}/${sha}`, 60000); }
        catch { return { error: 502, code: 'unavailable' }; }
        if (r.ok && typeof r.body?.bundle === 'string') return { bundle: r.body.bundle };
        if (r.status === 404 && r.body?.code === 'commit_not_found') return { error: 404, code: 'version_not_found' };
        return { error: 502, code: 'unavailable' };
    }
    if (project.github_repo) {
        try {
            const r = await workerJson(`/bundle/${encodeURIComponent(project.github_repo)}`, 30000);
            if (r.ok && typeof r.body?.bundle === 'string') return { bundle: r.body.bundle };
        } catch { /* fall back to the stored copy */ }
    }
    if (typeof project.bundle === 'string' && project.bundle) return { bundle: project.bundle };
    return { error: 404, code: 'no_files' };
}

/** Loads the project and decides who may read it. Sends the refusal itself and returns null, or returns the project. */
async function authorizeRead(req, res) {
    const gate = costGuard.precheckIp('read', { req });
    if (!gate.ok) { sendRefusal(res, gate); return null; }
    const { id } = req.params;
    if (!UUID.test(id)) { res.status(404).json({ error: 'Project not found', code: 'not_found' }); return null; }
    const sha = req.query.sha;
    if (sha !== undefined && (typeof sha !== 'string' || !SHA.test(sha))) { res.status(400).json({ error: 'sha must be a commit id', code: 'bad_sha' }); return null; }
    const { data: project, error } = await supabase.from('projects').select('id, title, creator_id, is_public, github_repo, bundle').eq('id', id).single();
    if (error?.code === 'PGRST116' || (!error && !project)) { res.status(404).json({ error: 'Project not found', code: 'not_found' }); return null; }
    if (error) { res.status(500).json({ error: 'Could not load the project', code: 'server_error' }); return null; }
    const who = await lookupUser(req);
    if (who.state === 'unavailable') { res.set('Retry-After', '5'); res.status(503).json({ error: 'We could not check your sign-in just now. Please try again in a moment.', code: 'auth_unavailable' }); return null; }
    const isOwner = who.state === 'ok' && who.user.id === project.creator_id;
    if (!isOwner && project.is_public !== true) {
        if (who.state === 'ok') res.status(404).json({ error: 'Project not found', code: 'not_found' });
        else res.status(401).json({ error: 'Sign in again to do that.', code: 'auth_required' });
        return null;
    }
    return { project, isOwner };
}

// First in every chain, before any rate limiter: with the flag off the route does not exist (the request moves on as if it were never here).
const gate = (flag) => (req, res, next) => (codeAccessFlags()[flag] ? next() : next('route'));

const downloadLimiter = rateLimit({ keyGenerator: rateLimitKey, windowMs: 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many downloads. Try again in a minute.' } });

router.get('/:id/code', gate('codeView'), async (req, res) => {
    try {
        const auth = await authorizeRead(req, res); if (!auth) return;
        const sha = req.query.sha ? String(req.query.sha).toLowerCase() : null;
        noStore(res);
        const b = await loadBundle(auth.project, sha);
        if (b.error) return res.status(b.error).json({ error: b.error === 404 ? 'No files to show for this version' : 'Code is not available right now', code: b.code });
        let files;
        try { files = readZip(Buffer.from(b.bundle, 'base64'), { limits: STORED_LIMITS, onUnsafePath: 'skip' }).files; }
        catch (err) { if (err instanceof ZipError) return res.status(422).json({ error: 'The stored files could not be read', code: 'unreadable_bundle' }); throw err; }
        res.json({ success: true, projectId: auth.project.id, sha, canDownload: true, ...describeFiles(files) });
    } catch (err) {
        console.error('[code] Error:', err?.name === 'TimeoutError' ? 'timeout' : 'failed');
        res.status(500).json({ error: 'Failed to load the code', code: 'server_error' });
    }
});

router.get('/:id/download', gate('codeView'), downloadLimiter, async (req, res) => {
    try {
        const auth = await authorizeRead(req, res); if (!auth) return;
        const sha = req.query.sha ? String(req.query.sha).toLowerCase() : null;
        noStore(res);
        const b = await loadBundle(auth.project, sha);
        if (b.error) return res.status(b.error).json({ error: b.error === 404 ? 'No files to download for this version' : 'Download is not available right now', code: b.code });
        let files;
        try { files = readZip(Buffer.from(b.bundle, 'base64'), { limits: STORED_LIMITS, onUnsafePath: 'skip' }).files; }
        catch (err) { if (err instanceof ZipError) return res.status(422).json({ error: 'The stored files could not be read', code: 'unreadable_bundle' }); throw err; }
        if (files.length === 0) return res.status(404).json({ error: 'No files to download for this version', code: 'no_files' });
        // Re-packed, not passed through: the download contains only validated paths and plain 0644 files whatever the stored bundle held.
        const zip = writeZip(files);
        const name = `${slug(auth.project.title)}${sha ? `-${sha.slice(0, 7)}` : ''}.zip`;
        res.set('Content-Type', 'application/zip');
        res.set('Content-Disposition', `attachment; filename="${name}"`);
        res.set('Content-Length', String(zip.length));
        res.end(zip);
    } catch (err) {
        console.error('[download] Error:', err?.name === 'TimeoutError' ? 'timeout' : 'failed');
        res.status(500).json({ error: 'Failed to build the download', code: 'server_error' });
    }
});

// ---------------------------------------------------------------------------
// POST /api/projects/import  { creatorId, creatorName?, title?, zip?: <base64>, html?: <string> }
// ---------------------------------------------------------------------------
const importLimiter = rateLimit({ keyGenerator: rateLimitKey, windowMs: 60 * 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many imports. Try again later.' } });

// The same per-address, per-person and daily-budget windows a save goes through (cost kind 'save'): an import writes a repo through the
// build box exactly as a save does. `release()` gives the booking back; call it only when the work was refused before it started.
async function bookImport(req, res) {
    const who = /^Bearer\s+\S/i.test(String(req.headers.authorization || '')) ? await lookupUser(req) : { state: 'none' };
    const provedId = who.state === 'ok' ? who.user.id : null;
    const established = Boolean(who.state === 'ok' && isEstablished(who.user));
    const gate = costGuard.precheckIp('save', { req });
    if (!gate.ok) { sendRefusal(res, gate); return null; }
    const userPhase = costGuard.precheckUser('save', { req, userId: provedId, established, hold: gate.hold });
    if (!userPhase.ok) { sendRefusal(res, userPhase); return null; }
    const spend = await costGuard.book('save', { established, req });
    if (!spend.ok) { userPhase.release(); sendRefusal(res, spend); return null; }
    return { release: async () => { userPhase.release(); await spend.release(); }, attach: (id) => spend.attach(id) };
}

router.post('/import', gate('projectImport'), importLimiter, async (req, res) => {
    try {
        const { creatorId, creatorName, title, zip, html } = req.body || {};
        if (typeof creatorId !== 'string' || !creatorId) return res.status(400).json({ error: 'creatorId is required', code: 'bad_request' });
        const hasZip = typeof zip === 'string' && zip.length > 0, hasHtml = typeof html === 'string' && html.length > 0;
        if (hasZip === hasHtml) return res.status(400).json({ error: 'Send either a ZIP or pasted HTML', code: 'bad_request' });
        if (hasZip && zip.length > MAX_ZIP_B64) return res.status(413).json({ error: 'The ZIP is larger than 5 MB.', code: 'zip_too_large' });
        if (hasZip && !/^[A-Za-z0-9+/=\r\n]+$/.test(zip)) return res.status(400).json({ error: 'The ZIP must be base64', code: 'bad_request' });
        if (hasHtml && Buffer.byteLength(html, 'utf8') > MAX_PASTE_BYTES) return res.status(413).json({ error: 'Pasted HTML is larger than 1 MB.', code: 'html_too_large' });

        // Only the signed-in account itself, never an anonymous or made-up id: an import creates a stored project.
        if (await denyUnlessActor(req, res, creatorId, { strict: true })) return;
        const cost = await bookImport(req, res); if (!cost) return;

        // Pure and bounded; nothing is executed. A refusal here costs nothing, so the booking is returned.
        let prepared;
        try { prepared = prepareImport(hasZip ? { zip: Buffer.from(zip, 'base64'), title } : { html, title }); }
        catch { await cost.release(); return res.status(422).json({ error: 'The file could not be read', code: 'invalid_zip' }); }
        if (!prepared.ok) {
            await cost.release();
            return res.status(prepared.status).json({ error: prepared.message, code: prepared.code, ...(prepared.findings ? { findings: prepared.findings } : {}), ...(prepared.skipped ? { skipped: prepared.skipped } : {}) });
        }

        const projectId = crypto.randomUUID();
        let githubRepo = null;
        try {
            const initResponse = await fetch(`${WORKER_URL}/init-repo`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-worker-secret': WORKER_SECRET },
                body: JSON.stringify({ projectId, bundle: prepared.bundle.toString('base64') }),
                signal: AbortSignal.timeout(120000),
            });
            if (initResponse.ok) githubRepo = (await initResponse.json()).repoName || null;
        } catch { /* reported below */ }
        // Unlike a save, an import with nowhere to keep the files is an error, not a project with no code.
        if (!githubRepo) { await cost.release(); return res.status(502).json({ error: 'Import is not available right now. Please try again later.', code: 'unavailable' }); }

        const safeName = typeof creatorName === 'string' ? creatorName.replace(/[\0-\x1f\x7f]/g, ' ').trim().slice(0, 80) : '';
        const { error: dbError } = await supabase.from('projects').insert({
            id: projectId,
            title: prepared.title,
            description: 'Imported project',
            creator_id: creatorId,
            creator_name: safeName || 'Anonymous',
            project_type: 'web_app',
            initial_prompt: null,
            github_repo: githubRepo,
            is_public: false,   // never listed on Explore by an import
            play_count: 0, fork_count: 0,
            free_tweaks_remaining: FREE_TWEAKS_DEFAULT,
        });
        if (dbError) { console.error('[import] Could not save the project row'); return res.status(500).json({ error: 'Failed to save the imported project', code: 'server_error' }); }
        cost.attach?.(projectId);
        console.log(`[import] project=${projectId} files=${prepared.files.length} skipped=${prepared.skipped.length}`);
        res.json({ success: true, projectId, githubRepo, fileCount: prepared.files.length, skipped: prepared.skipped, warnings: prepared.warnings });
    } catch (err) {
        console.error('[import] Error:', err?.name === 'TimeoutError' ? 'timeout' : 'failed');
        res.status(500).json({ error: 'Import failed', code: 'server_error' });
    }
});

export default router;
