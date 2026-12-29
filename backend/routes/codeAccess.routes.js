// Code view and ZIP download: a read-only look at a project's current files, and the same files as a ZIP.
//
//   GET /api/projects/:id/code      file list + text contents of the current version, as JSON
//   GET /api/projects/:id/download  the same files as a ZIP
//
// Behind CODE_VIEW_ENABLED (default OFF): with the switch off the route calls next('route') and the request is answered as it always was.
//
// Who may read: the project's creator, proved by their access token (never by an id in the request). Anyone else only when
// CODE_VIEW_PUBLIC is also on and the creator has listed the project publicly. A private project answers 401 without a valid token
// and 404 to a signed-in stranger.
//
// What is handed out: the same files as every other copy of an app. Dot folders and files (.git, .env and the like; .well-known
// excepted) and key or credential files are never included, for anyone; a leftover reference picture is not included either
// (lib/hiddenFiles.js, lib/referencePicture.js, applied to every read, before anything is parsed). Platform files (vibe.manifest.json,
// vibe.schema.json, vibe.jobs.json) are shown only to the creator. File contents travel only inside JSON and are drawn as text; the ZIP
// is re-packed (never passed through) and sent as an attachment with nosniff.
//
// Cost: the current files come from a short cache (keyed by repo and updated_at), one worker fetch per key at a time; at most
// MAX_READS_AT_ONCE reads in flight per process; a per-address and a per-person window.
import express from 'express';
import rateLimit from 'express-rate-limit';
import { supabase } from '../config/database.js';
import { WORKER_URL, WORKER_SECRET } from '../config/constants.js';
import { rateLimitKey } from '../lib/clientIp.js';
import { lookupUser } from '../lib/verifiedUser.js';
import { costGuard, sendRefusal } from '../lib/costGuard.js';
import { refuse } from '../lib/buildRefusal.js';
import { appEvents, sourceFromRequest } from '../lib/appEventsInstance.js';
import { codeAccessFlags } from '../lib/codeAccessFlags.js';
import { readZip, writeZip, isHiddenName, ZipError, STORED_LIMITS } from '../lib/zipKit.js';
import { withoutHiddenFiles } from '../lib/hiddenFiles.js';
import { withoutReferencePicture } from '../lib/referencePicture.js';
import { bundleCache } from '../lib/bundleCache.js';
import { createWindowLimiter } from '../lib/rateWindow.js';

const router = express.Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_INLINE_FILE = 512 * 1024;       // a text file longer than this is listed but not sent
const MAX_INLINE_TOTAL = 3 * 1024 * 1024; // all inline text in one answer
export const MAX_READS_AT_ONCE = 2;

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

// Platform files: the same rule the publish step applies (deploy-server/publishFilter.js).
const PLATFORM_FILE = /(^|\/)vibe\.(?:manifest|schema|jobs)\.json$/i;
/** Platform files are for the creator only. */
export const visibleFiles = (files, isOwner) => (isOwner ? files : files.filter((f) => !PLATFORM_FILE.test(f.path)));

const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'app';
const noStore = (res) => { res.set('Cache-Control', 'private, no-store'); res.set('X-Content-Type-Options', 'nosniff'); };

async function workerBundle(repo) {
    const r = await fetch(`${WORKER_URL}/bundle/${encodeURIComponent(repo)}`, { headers: { 'x-worker-secret': WORKER_SECRET }, signal: AbortSignal.timeout(30000) });
    let body = null; try { body = await r.json(); } catch { /* not JSON */ }
    return { status: r.status, ok: r.ok, body };
}

// One worker fetch per key at a time: callers that arrive while it runs share its answer.
const inflight = new Map();
function singleFlight(key, fn) {
    if (inflight.has(key)) return inflight.get(key);
    const p = fn().finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
}

/** The base64 ZIP of the project's current files (cache, then the worker, then the stored copy). */
export async function loadBundle(project) {
    if (project.github_repo) {
        const hit = bundleCache.get(project.github_repo, project.updated_at);
        if (hit) return { bundle: hit };
        const fetched = await singleFlight(`c:${project.github_repo}@${project.updated_at}`, async () => {
            try {
                const r = await workerBundle(project.github_repo);
                if (r.ok && typeof r.body?.bundle === 'string') { bundleCache.set(project.github_repo, project.updated_at, r.body.bundle); return { bundle: r.body.bundle }; }
                if (r.status === 429 || (r.status === 503 && r.body?.code === 'busy')) return { error: 503, code: 'busy' };
            } catch { /* fall back to the stored copy */ }
            return null;
        });
        if (fetched) return fetched;
    }
    // The stored copy is read only now, when it is needed (the project lookup above does not carry it).
    const { data } = await supabase.from('projects').select('bundle').eq('id', project.id).single();
    if (typeof data?.bundle === 'string' && data.bundle) return { bundle: data.bundle };
    return { error: 404, code: 'no_files' };
}

// In flight in this process: reading the zip and packing it are synchronous and the zip can be large, so only a couple at a time.
let readsNow = 0;
export const _readsNow = () => readsNow;
async function withReadSlot(res, fn) {
    if (readsNow >= MAX_READS_AT_ONCE) { res.set('Retry-After', '5'); res.status(503).json({ error: 'Code is busy right now. Try again in a few seconds.', code: 'busy' }); return; }
    readsNow += 1;
    try { await fn(); } finally { readsNow -= 1; }
}

let userWindow = createWindowLimiter({ windowMs: 60_000, max: 30 });
export const _resetUserWindow = () => { userWindow = createWindowLimiter({ windowMs: 60_000, max: 30 }); }; // tests only

/** Loads the project and decides who may read it. Sends the refusal itself and returns null, or returns { project, isOwner, userId }. */
export async function authorizeRead(req, res) {
    const gate = costGuard.precheckIp('read', { req });
    if (!gate.ok) { sendRefusal(res, gate, { refuse }); return null; }
    const { id } = req.params;
    if (!UUID.test(id)) { res.status(404).json({ error: 'Project not found', code: 'not_found' }); return null; }
    // Without the bundle column: that is read only after the decision, and only when the stored copy is needed.
    const { data: project, error } = await supabase.from('projects').select('id, title, creator_id, is_public, github_repo, updated_at').eq('id', id).single();
    if (error?.code === 'PGRST116' || (!error && !project)) { res.status(404).json({ error: 'Project not found', code: 'not_found' }); return null; }
    if (error) { res.status(500).json({ error: 'Could not load the project', code: 'server_error' }); return null; }
    const who = await lookupUser(req);
    if (who.state === 'unavailable') { res.set('Retry-After', '5'); res.status(503).json({ error: 'We could not check your sign-in just now. Please try again in a moment.', code: 'auth_unavailable' }); return null; }
    const isOwner = who.state === 'ok' && who.user.id === project.creator_id;
    const listedAndAllowed = project.is_public === true && codeAccessFlags().publicRead;
    if (!isOwner && !listedAndAllowed) {
        if (who.state === 'ok') res.status(404).json({ error: 'Project not found', code: 'not_found' });
        else res.status(401).json({ error: 'Sign in again to do that.', code: 'auth_required' });
        return null;
    }
    if (who.state === 'ok' && !userWindow.hit(who.user.id)) { res.set('Retry-After', '60'); res.status(429).json({ error: 'Too many requests. Try again in a minute.', code: 'rate_limited' }); return null; }
    return { project, isOwner, userId: who.state === 'ok' ? who.user.id : undefined };
}

// First in every chain, before any rate limiter: with the flag off the route does not exist (the request moves on as if it were never here).
const gate = (req, res, next) => (codeAccessFlags().codeView ? next() : next('route'));

const limiter = (max, message) => rateLimit({ keyGenerator: rateLimitKey, windowMs: 60 * 1000, max, standardHeaders: true, legacyHeaders: false, message: { error: message } });
const codeLimiter = limiter(30, 'Too many requests. Try again in a minute.');
const downloadLimiter = limiter(20, 'Too many downloads. Try again in a minute.');

/** The files a reader may see. The hidden-file and reference-picture rules run on the stored bundle BEFORE it is parsed. */
async function readFiles(auth) {
    const b = await loadBundle(auth.project);
    if (b.error) return { error: b.error, code: b.code };
    const clean = withoutHiddenFiles(withoutReferencePicture(b.bundle));
    if (!clean) return { error: 422, code: 'unreadable_bundle' };
    let read;
    try { read = readZip(Buffer.from(clean, 'base64'), { limits: STORED_LIMITS, onUnsafePath: 'skip' }); }
    catch (err) { if (err instanceof ZipError) return { error: 422, code: 'unreadable_bundle' }; throw err; }
    // Checked again on the parsed names: a second guard, so this route never depends on one filter alone.
    return { files: visibleFiles(read.files.filter((f) => !isHiddenName(f.path)), auth.isOwner), skipped: read.skipped.filter((s) => !isHiddenName(s.path)) };
}
const failText = (code, what) => (code === 'no_files' ? `No files to ${what} for this version` : code === 'busy' ? 'Code is busy right now. Try again in a few seconds.' : code === 'unreadable_bundle' ? 'The stored files could not be read' : 'Code is not available right now');

router.get('/:id/code', gate, codeLimiter, async (req, res) => {
    try {
        const auth = await authorizeRead(req, res); if (!auth) return;
        noStore(res);
        await withReadSlot(res, async () => {
            const r = await readFiles(auth);
            if (r.error) { if (r.code === 'busy') res.set('Retry-After', '5'); return res.status(r.error).json({ error: failText(r.code, 'show'), code: r.code }); }
            appEvents.emit('code_viewed', { userId: auth.userId, props: { source: sourceFromRequest(req) } });
            res.json({ success: true, projectId: auth.project.id, canDownload: true, ...describeFiles(r.files), skipped: r.skipped.slice(0, 20), skippedCount: r.skipped.length });
        });
    } catch (err) {
        console.error('[code] Error:', err?.name === 'TimeoutError' ? 'timeout' : 'failed');
        if (!res.headersSent) res.status(500).json({ error: 'Failed to load the code', code: 'server_error' });
    }
});

router.get('/:id/download', gate, downloadLimiter, async (req, res) => {
    try {
        const auth = await authorizeRead(req, res); if (!auth) return;
        noStore(res);
        await withReadSlot(res, async () => {
            const r = await readFiles(auth);
            if (r.error) { if (r.code === 'busy') res.set('Retry-After', '5'); return res.status(r.error).json({ error: failText(r.code, 'download'), code: r.code }); }
            if (r.files.length === 0) return res.status(404).json({ error: 'No files to download for this version', code: 'no_files' });
            // Re-packed, not passed through: the download contains only validated paths and plain 0644 files whatever the stored bundle held.
            const zip = writeZip(r.files);
            res.set('Content-Type', 'application/zip');
            res.set('Content-Disposition', `attachment; filename="${slug(auth.project.title)}.zip"`);
            res.set('Content-Length', String(zip.length));
            // Files whose names the ZIP cannot carry are left out; say how many, so nobody takes it for a complete export.
            res.set('X-Omitted-Files', String(r.skipped.length));
            res.set('Access-Control-Expose-Headers', 'X-Omitted-Files');
            appEvents.emit('zip_downloaded', { userId: auth.userId, props: { source: sourceFromRequest(req) } });
            res.end(zip);
        });
    } catch (err) {
        console.error('[download] Error:', err?.name === 'TimeoutError' ? 'timeout' : 'failed');
        if (!res.headersSent) res.status(500).json({ error: 'Failed to build the download', code: 'server_error' });
    }
});

export default router;
