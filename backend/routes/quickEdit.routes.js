// Quick edit: point-and-click editing without AI (owner yes 2026-12-29). QUICK_EDIT_ENABLED=true turns it on; while it is off the route
// steps aside (the path answers as it did before) and GET /api/projects/modes says quickEdit false, so clients keep sending every
// visual edit as an AI change (#582).
//   POST /api/projects/:id/quick-edit  { element: { tag, text }, set: { text?, color?, background?, fontSize? } }
//     -> { success, commitSha, bundle, bundleSize, previewUrl }            the edit is saved, committed and the preview redeployed
//     -> 409 { code: 'not_editable' }   the element is not plain HTML text found once: the client offers the AI change instead
// Owner only. No model is called and nothing is booked against the person's changes.
import express from 'express';
import rateLimit from 'express-rate-limit';
import { WORKER_URL, WORKER_SECRET, DEPLOY_SERVER_URL } from '../config/constants.js';
import { supabase } from '../config/database.js';
import { rateLimitKey } from '../lib/clientIp.js';
import { deployServerHeaders } from '../lib/deployServerAuth.js';
import { heldByAnotherProject } from '../lib/appName.js';
import { appEvents, sourceFromRequest } from '../lib/appEventsInstance.js';
import { authorizeRead } from './codeAccess.routes.js';

export const quickEditEnabled = (env = process.env) => env.QUICK_EDIT_ENABLED === 'true';
// Before the switch goes on: the account ids listed in QUICK_EDIT_TEST_USERS (comma separated) may use the route, for the phone test.
// /modes still says false for everyone, so only a debug client that forces the mode on reaches it.
export const quickEditTestUsers = (env = process.env) => String(env.QUICK_EDIT_TEST_USERS || '').split(',').map((s) => s.trim()).filter(Boolean);
export const QUICK_EDIT_MESSAGES = Object.freeze({
    not_editable: "This part is made by the app's code, so it can't be edited directly. Send it as a change instead? It counts as a change.",
    save_failed: 'Could not save this edit. Please try again.',
});

const router = express.Router();
const gate = (req, res, next) => (quickEditEnabled() || quickEditTestUsers().length ? next() : next('route'));
const limiter = rateLimit({ windowMs: 60_000, max: 30, standardHeaders: true, legacyHeaders: false, keyGenerator: rateLimitKey, message: { error: 'Too many edits. Try again in a minute.', code: 'rate_limited' } });
const PARTS = [['text', 'text'], ['color', 'colour'], ['background', 'background'], ['fontSize', 'size']];
const partsOf = (set) => PARTS.filter(([k]) => set && set[k] !== undefined).map(([, n]) => n).join(',') || undefined;

/** The project's preview and published subdomains (same reading as the revert route). */
export function subdomainsOf(proj) {
    const out = [];
    for (const u of [proj?.preview_url, proj?.published_url]) {
        if (typeof u !== 'string' || !u) continue;
        const sub = u.replace(/^https?:\/\//, '').split('.')[0];
        if (sub && !out.includes(sub)) out.push(sub);
    }
    return out;
}

/** Replaces one page of a deployed site (deploy-server POST /deploy-file); false when that is not possible, so the caller deploys the whole bundle. */
async function deployPage(sub, file, page, fetchImpl) {
    if (!file || typeof page !== 'string' || !page) return false;
    try {
        const r = await fetchImpl(`${DEPLOY_SERVER_URL}/deploy-file`, { method: 'POST', headers: deployServerHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ subdomain: sub, path: file, data: page }), signal: AbortSignal.timeout(15000) });
        return r.ok;
    } catch { return false; }
}
async function deployBundle(sub, bundle, fetchImpl, tag) {
    const dr = await fetchImpl(`${DEPLOY_SERVER_URL}/deploy`, { method: 'POST', headers: deployServerHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ subdomain: sub, bundle }), signal: AbortSignal.timeout(30000) });
    if (!dr.ok) console.error(`[${tag}] Redeploy ${sub} returned ${dr.status}`);
    return dr.ok;
}

/**
 * Saves a quick edit's bundle and puts the changed page live. The preview address is updated before this returns (the client reloads
 * it next); the published address follows in the background. Only one HTML page changed, so the connector manifest is unchanged and
 * only that page is sent; if the deploy server cannot take a single page, the whole bundle is deployed as before.
 * Returns { proj, background } (background: the promise of the published update, for tests).
 */
export async function saveAndRedeploy({ id, bundle, commitSha, file = null, page = null, db = supabase, fetchImpl = fetch, tag = 'quick-edit' }) {
    const { error } = await db.from('projects').update({ bundle, published_commit: commitSha, updated_at: new Date().toISOString() }).eq('id', id);
    if (error) throw new Error('bundle_save_failed');
    const { data: proj } = await db.from('projects').select('preview_url, published_url').eq('id', id).single();
    const put = async (sub) => {
        try {
            if (await heldByAnotherProject(db, sub, id)) { console.warn(`[${tag}] Redeploy skipped for ${id}: the stored address is held by another project`); return; }
            if (!(await deployPage(sub, file, page, fetchImpl))) await deployBundle(sub, bundle, fetchImpl, tag);
        } catch (e) {
            console.error(`[${tag}] Redeploy ${sub} failed: ${e.message}`);
        }
    };
    const subs = subdomainsOf(proj);
    if (subs[0]) await put(subs[0]);
    const background = Promise.all(subs.slice(1).map(put));
    return { proj, background };
}

router.post('/:id/quick-edit', gate, limiter, async (req, res) => {
    const t0 = Date.now();
    const set = req.body?.set;
    const element = req.body?.element;
    let userId;
    const record = (edit_result) => appEvents.emit('quick_edit', { userId, props: { edit_result, edit_parts: partsOf(set), duration_ms: Date.now() - t0, source: sourceFromRequest(req) } });
    try {
        res.set('Cache-Control', 'private, no-store');
        const auth = await authorizeRead(req, res);
        if (!auth) return;
        if (!quickEditEnabled() && !quickEditTestUsers().includes(auth.userId)) return res.status(404).json({ error: 'Not found', code: 'not_found' });
        if (!auth.isOwner) return res.status(404).json({ error: 'Project not found', code: 'not_found' });
        userId = auth.userId;
        if (!element || typeof element !== 'object' || typeof element.tag !== 'string' || typeof element.text !== 'string' || !set || typeof set !== 'object') {
            return res.status(400).json({ error: 'element and set are required', code: 'bad_request' });
        }
        if (!auth.project.github_repo) return res.status(409).json({ error: QUICK_EDIT_MESSAGES.not_editable, code: 'not_editable' });

        const tStart = Date.now();
        const wr = await fetch(`${WORKER_URL}/quick-edit`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-worker-secret': WORKER_SECRET },
            body: JSON.stringify({ projectId: auth.project.id, repoName: auth.project.github_repo, element: { tag: element.tag.slice(0, 20), text: element.text.slice(0, 300) }, set }),
            signal: AbortSignal.timeout(45000),
        });
        const body = await wr.json().catch(() => ({}));
        if (wr.status === 409 || body.code === 'not_editable') { record('not_editable'); return res.status(409).json({ error: QUICK_EDIT_MESSAGES.not_editable, code: 'not_editable' }); }
        if (wr.status === 400) return res.status(400).json({ error: 'That edit is not valid', code: 'bad_request' });
        if (wr.status === 429) { res.set('Retry-After', '5'); return res.status(503).json({ error: QUICK_EDIT_MESSAGES.save_failed, code: 'busy' }); }
        if (!wr.ok || !body.success) { record('failed'); return res.status(502).json({ error: QUICK_EDIT_MESSAGES.save_failed, code: 'save_failed' }); }
        if (body.unchanged) { record('unchanged'); return res.json({ success: true, unchanged: true }); }

        const tWorker = Date.now();
        const { proj } = await saveAndRedeploy({ id: auth.project.id, bundle: body.bundle, commitSha: body.commitSha, file: body.file, page: body.page });
        record('ok');
        console.log(`[quick-edit] ${auth.project.id.slice(0, 8)} saved in ${Date.now() - t0} ms (worker ${tWorker - tStart} ms, save+preview ${Date.now() - tWorker} ms)`);
        res.json({ success: true, commitSha: body.commitSha, bundle: body.bundle, bundleSize: body.bundleSize, ...(proj?.preview_url && { previewUrl: proj.preview_url }) });
    } catch (err) {
        console.error('[quick-edit] failed:', err?.name === 'TimeoutError' ? 'timeout' : err?.message);
        if (userId) record('failed');
        if (!res.headersSent) res.status(502).json({ error: QUICK_EDIT_MESSAGES.save_failed, code: 'save_failed' });
    }
});

export default router;
