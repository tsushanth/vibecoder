// Dashboards on the worker (DATA_DASH_ENABLED=true; every route here answers 404 while it is off).
//   POST /data-dash/refresh  { projectId, repoName, data }  -> { success, commitSha, bundle, bundleSize, files, charts, dropped }
//     A new file for the same dashboard: data.json is replaced and the page re-rendered from the stored spec (no model call).
//     409 not_a_dashboard: the project holds no dashboard.json.  409 columns_changed: no chart of the spec fits the new columns.
// New dashboards and changes run through the normal /generate and /tweak routes (outputType "dashboard" / a project holding
// dashboard.json), so the project, callback, git and credit paths stay the ones every build uses.
import fs from 'node:fs';
import path from 'node:path';
import { normalizeData, normalizeSpec, dashFiles, SPEC_FILE } from './dash.js';
import { isSafeId, isSafeRepoName } from '../gitSafe.js';

export const dataDashEnabled = (env = process.env) => env.DATA_DASH_ENABLED === 'true';

/** Replaces a checked-out dashboard's data: -> { ok:true, files, spec, dropped } | { ok:false, code }. Pure apart from reading the spec file. */
export function refreshDash(projectDir, rawData) {
    const d = normalizeData(rawData);
    if (!d.ok) return { ok: false, code: d.code };
    let raw;
    try { raw = JSON.parse(fs.readFileSync(path.join(projectDir, SPEC_FILE), 'utf8')); } catch { return { ok: false, code: 'not_a_dashboard' }; }
    const got = normalizeSpec(raw, d.data.columns);
    if (!got) return { ok: false, code: 'columns_changed' };
    return { ok: true, files: dashFiles(got.spec, d.data), spec: got.spec, dropped: got.dropped };
}

/**
 * deps: { authMiddleware, enabled, checkout(repoName, dir), writeFiles(dir, files), commit(dir, message) -> sha|null,
 *         zip(dir) -> { base64, sizeBytes }, list(dir), projectsDir, cleanup(dir) }
 */
export function registerDashRoutes(app, deps) {
    const { authMiddleware, enabled = dataDashEnabled } = deps;
    let running = 0;
    app.post('/data-dash/refresh', authMiddleware, async (req, res) => {
        if (!enabled()) return res.status(404).json({ error: 'not found' });
        const { projectId, repoName, data } = req.body || {};
        if (!isSafeRepoName(repoName) || (projectId != null && !isSafeId(projectId))) return res.status(400).json({ error: 'invalid id', code: 'bad_request' });
        const pre = normalizeData(data);
        if (!pre.ok) return res.status(400).json({ error: pre.code, code: pre.code });
        if (running >= 2) return res.status(429).json({ error: 'Worker busy.', code: 'busy' });
        running++;
        const t0 = Date.now();
        const requestId = `dash-${String(projectId || 'x').substring(0, 8)}-${t0}`;
        const projectDir = path.join(deps.projectsDir, requestId);
        try {
            fs.mkdirSync(projectDir, { recursive: true });
            deps.checkout(repoName, projectDir);
            const r = refreshDash(projectDir, data);
            if (!r.ok) {
                console.log(`[${requestId}] Data refresh refused: ${r.code}`);
                return res.status(409).json({ error: r.code, code: r.code });
            }
            deps.writeFiles(projectDir, r.files);
            const commitSha = deps.commit(projectDir, `Data: ${pre.data.name}`.slice(0, 200));
            if (!commitSha) return res.status(503).json({ error: 'Could not save the data', code: 'save_failed' });
            const zip = await deps.zip(projectDir);
            console.log(`[${requestId}] Data refreshed: ${pre.data.rows.length} rows, ${r.spec.charts.length} charts (${r.dropped} dropped) in ${Date.now() - t0} ms`);
            res.json({ success: true, commitSha, bundle: zip.base64, bundleSize: zip.sizeBytes, files: deps.list(projectDir), charts: r.spec.charts.length, dropped: r.dropped });
        } catch (err) {
            console.error(`[${requestId}] Data refresh failed:`, String(err?.message || err).slice(0, 160));
            if (!res.headersSent) res.status(500).json({ error: 'Could not save the data', code: 'save_failed' });
        } finally {
            running--;
            setTimeout(() => deps.cleanup(projectDir), 120000).unref?.();
        }
    });
}
