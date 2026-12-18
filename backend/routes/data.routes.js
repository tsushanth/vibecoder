import express from 'express';
import rateLimit from 'express-rate-limit';
import { rateLimitKey } from '../lib/clientIp.js';
import { supabase as defaultSupabase } from '../config/database.js';
import { verifiedUserId } from '../lib/verifiedUser.js';
import { ownPreviewNames } from '../lib/ownPreview.js';
import { appEvents as defaultEvents } from '../lib/appEventsInstance.js';
import { sourceFromRequest } from '../lib/appEvents.js';
import { toCsv, toJsonRows } from '../lib/dataExport.js';

// What a published app collected, for its maker, in the VibeBuild dashboard only:
//   GET    /api/projects/:id/data                                   tables, access levels and row counts
//   GET    /api/projects/:id/data/:table?page=0                     one page (50) of rows of a table whose rows other people can already see
//   GET    /api/projects/:id/data/:table/export?format=csv|json     the rows as a download (capped)
//   DELETE /api/projects/:id/data/:table/rows/:rowId                remove one row (moderation)
//   DELETE /api/projects/:id/data/:table/people/:rowId              remove everything the person behind that row of an inbox table has in the app
// `?app=published|preview` picks which of the project's two separate databases (default published).
// Identity comes ONLY from the caller's verified Supabase access token and must be the project's creator (same rule as the usage and
// secrets routes); a userId anywhere in the request is ignored. The proxy's admin token stays on the server. Behind DATA_VIEW=on: while it
// is off every route answers 404. Answers are never cached and carry no end-user email except an inbox table's submitter address
// (the person was told the app's maker can read it). Reads and exports are logged as counts only.
const PROJECT_ID = /^[A-Za-z0-9-]{8,64}$/;
const TABLE = /^[a-z][a-z0-9_]{0,40}$/;
const ROW_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const PAGE_SIZE = 50;
const MAX_PAGE = 1999;
export const EXPORT_MAX_ROWS = 2000;
export const EXPORT_MAX_CHARS = 2_000_000;
const EXPORT_CHUNK = 100;
const SUBDOMAIN = /^[a-z0-9][a-z0-9-]{1,60}[a-z0-9]$/;

export const dataViewOn = (env = process.env) => env.DATA_VIEW === 'on';

const STATUS_FOR = { not_viewable: 403, unknown_table: 404, not_found: 404, bad_value: 400, too_large: 413 };

export function createDataRouter({ supabase = defaultSupabase, verifyUser = verifiedUserId, proxyAdmin, events = defaultEvents, log = console.error, maxPerMinute = 60, enabled = dataViewOn } = {}) {
    const router = express.Router({ mergeParams: true });
    router.use((req, res, next) => { res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); next(); });
    router.use((req, res, next) => (enabled() ? next() : res.status(404).json({ error: 'not_found' })));
    router.use(rateLimit({ keyGenerator: rateLimitKey, windowMs: 60_000, limit: maxPerMinute, standardHeaders: false, legacyHeaders: false, message: { error: 'rate_limited' } }));
    const exportLimit = rateLimit({ keyGenerator: rateLimitKey, windowMs: 60_000, limit: 6, standardHeaders: false, legacyHeaders: false, message: { error: 'rate_limited' } });
    const deleteLimit = rateLimit({ keyGenerator: rateLimitKey, windowMs: 60_000, limit: 30, standardHeaders: false, legacyHeaders: false, message: { error: 'rate_limited' } });

    // The creator's project and which proxy app the request is about. The published name comes from the project's own active deployment
    // row, and the preview name must be one of the two made from the project's id: a stored address alone is never enough.
    async function context(req, res) {
        const uid = await verifyUser(req);
        if (!uid) { res.status(401).json({ error: 'unauthorized' }); return null; }
        if (!proxyAdmin?.configured) { res.status(503).json({ error: 'data_unavailable' }); return null; }
        const id = req.params.id;
        if (!PROJECT_ID.test(id)) { res.status(404).json({ error: 'not_found' }); return null; }
        const { data: project, error } = await supabase.from('projects').select('id, creator_id, preview_url').eq('id', id).single();
        if (error || !project) { res.status(404).json({ error: 'not_found' }); return null; }
        if (project.creator_id !== uid) { res.status(403).json({ error: 'forbidden' }); return null; }
        const available = {};
        const { data: deployed } = await supabase.from('deployments').select('subdomain, status').eq('project_id', id).eq('user_id', uid);
        const live = (deployed || []).find((d) => d.status === 'active' && SUBDOMAIN.test(String(d.subdomain)));
        if (live) available.published = live.subdomain;
        const previewLabel = /^https:\/\/([a-z0-9-]+)\./.exec(String(project.preview_url || ''))?.[1];
        if (previewLabel && ownPreviewNames(id).includes(previewLabel)) available.preview = previewLabel;
        const want = req.query.app;
        if (want !== undefined && want !== 'published' && want !== 'preview') { res.status(400).json({ error: 'invalid_app' }); return null; }
        const target = want || (available.published ? 'published' : 'preview');
        return { uid, project, available, target, app: available[target] || null, source: sourceFromRequest(req) };
    }
    const fail = (res, e, what) => {
        const code = typeof e?.code === 'string' ? e.code : 'error';
        if (STATUS_FOR[code]) return res.status(STATUS_FOR[code]).json({ error: code });
        log(`[data] ${what} failed code=${code}`);
        return res.status(502).json({ error: 'data_unavailable' });
    };
    const emit = (name, ctx, props) => { try { events?.emit?.(name, { userId: ctx.uid, props: { source: ctx.source, ...props } }); } catch { /* measurement never fails a request */ } };

    router.get('/', async (req, res) => {
        const ctx = await context(req, res); if (!ctx) return;
        const base = { target: ctx.target, available: Object.keys(ctx.available) };
        if (!ctx.app) return res.json({ ...base, tables: [] });
        try {
            const out = await proxyAdmin.getData(ctx.app);
            const tables = (out?.tables || []).map((t) => ({ name: t.name, access: t.access, rows: t.rows, viewable: !!t.viewable, ...(t.people ? { people: true } : {}), columns: t.columns }));
            // ?peek=1 asks only whether there is anything to show (the Android card decides whether to appear); it is not the panel being opened
            if (req.query.peek !== '1') emit('data_panel_opened', ctx, tables.length ? { count: tables.length } : {});
            res.json({ ...base, tables });
        } catch (e) {
            if (e?.code === 'unknown_app' || e?.code === 'no_schema') return res.json({ ...base, tables: [] }); // nothing collected yet
            fail(res, e, 'overview');
        }
    });

    router.get('/:table', async (req, res) => {
        const ctx = await context(req, res); if (!ctx) return;
        const { table } = req.params;
        if (!TABLE.test(table)) return res.status(404).json({ error: 'unknown_table' });
        const raw = req.query.page;
        const page = raw === undefined ? 0 : typeof raw === 'string' && /^\d{1,4}$/.test(raw) ? Number(raw) : NaN;
        if (!Number.isInteger(page) || page > MAX_PAGE) return res.status(400).json({ error: 'invalid_page' });
        if (!ctx.app) return res.status(404).json({ error: 'not_found' });
        try {
            const out = await proxyAdmin.getDataPage(ctx.app, table, { offset: page * PAGE_SIZE, limit: PAGE_SIZE });
            res.json({ page, pageSize: PAGE_SIZE, columns: out.columns, rows: out.rows, hasMore: !!out.hasMore });
        } catch (e) { fail(res, e, 'rows'); }
    });

    router.get('/:table/export', exportLimit, async (req, res) => {
        const ctx = await context(req, res); if (!ctx) return;
        const { table } = req.params;
        if (!TABLE.test(table)) return res.status(404).json({ error: 'unknown_table' });
        const format = req.query.format === undefined ? 'csv' : req.query.format;
        if (format !== 'csv' && format !== 'json') return res.status(400).json({ error: 'invalid_format' });
        if (!ctx.app) return res.status(404).json({ error: 'not_found' });
        try {
            let columns = []; const rows = []; let chars = 0; let truncated = false;
            for (let offset = 0; rows.length < EXPORT_MAX_ROWS; offset += EXPORT_CHUNK) {
                let out;
                try { out = await proxyAdmin.getDataPage(ctx.app, table, { offset, limit: Math.min(EXPORT_CHUNK, EXPORT_MAX_ROWS - rows.length), cut: 20000 }); } catch (e) { if (e?.code === 'too_large' && rows.length) { truncated = true; break; } throw e; }
                columns = out.columns;
                for (const r of out.rows) {
                    chars += JSON.stringify(r).length;
                    if (chars > EXPORT_MAX_CHARS) { truncated = true; break; }
                    rows.push(r);
                }
                if (truncated) break;
                if (!out.hasMore) break;
                if (rows.length >= EXPORT_MAX_ROWS) { truncated = true; break; }
            }
            const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
            const body = format === 'csv' ? toCsv(columns, rows) : JSON.stringify({ table, columns: columns.map((c) => c.name), rows: toJsonRows(columns, rows) }, null, 2);
            res.set({
                'Content-Type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
                'Content-Disposition': `attachment; filename="${table}-${day}.${format}"`,
                'Access-Control-Expose-Headers': 'Content-Disposition, X-Export-Rows, X-Export-Truncated',
                'X-Export-Rows': String(rows.length), ...(truncated ? { 'X-Export-Truncated': '1' } : {}),
            });
            emit('data_export', ctx, { format, ...(rows.length ? { count: rows.length } : {}) });
            log(`[data] export project=${ctx.project.id} rows=${rows.length} format=${format}${truncated ? ' truncated' : ''}`);
            res.send(body);
        } catch (e) { fail(res, e, 'export'); }
    });

    router.delete('/:table/rows/:rowId', deleteLimit, async (req, res) => {
        const ctx = await context(req, res); if (!ctx) return;
        const { table, rowId } = req.params;
        if (!TABLE.test(table)) return res.status(404).json({ error: 'unknown_table' });
        if (!ROW_ID.test(rowId)) return res.status(400).json({ error: 'bad_value' });
        if (!ctx.app) return res.status(404).json({ error: 'not_found' });
        try {
            await proxyAdmin.deleteDataRow(ctx.app, table, rowId);
            emit('data_row_deleted', ctx, { count: 1 });
            res.json({ deleted: 1 });
        } catch (e) { fail(res, e, 'delete'); }
    });

    router.delete('/:table/people/:rowId', deleteLimit, async (req, res) => {
        const ctx = await context(req, res); if (!ctx) return;
        const { table, rowId } = req.params;
        if (!TABLE.test(table)) return res.status(404).json({ error: 'unknown_table' });
        if (!ROW_ID.test(rowId)) return res.status(400).json({ error: 'bad_value' });
        if (!ctx.app) return res.status(404).json({ error: 'not_found' });
        try {
            const out = await proxyAdmin.deleteDataPerson(ctx.app, table, rowId);
            emit('data_row_deleted', ctx, { count: Math.max(1, Number(out?.rows) || 1) });
            res.json({ rows: out?.rows ?? 0, files: out?.files ?? 0 });
        } catch (e) { fail(res, e, 'delete person'); }
    });

    return router;
}
