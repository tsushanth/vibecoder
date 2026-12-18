// HTTP mapping for the app data API: POST /<app>/db with a JSON request the query builder understands. The session is
// optional (public_read tables work for anyone); the builder decides what each access mode allows.
import { buildQuery, buildReceiptSelect } from './query.js';

export const ROW_CAP_MESSAGE = (cap) => `This app has reached its limit of ${cap} rows. Delete some rows, or ask the app owner to raise the limit.`;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * limitsFor(appId) -> { rowCap } is optional; without it no per-app cap applies. With it, inserts fail closed over the cap.
 * submitGuard (data/submit.js) guards sends to `submit` tables; without it they are refused. ip is the caller's address (its rate limit).
 */
export async function handleDb({ body, bearer, appId, auth, executor, limitsFor, submitGuard = null, ip = '' }) {
    if (!executor || !auth) return { status: 503, body: { error: 'db_unavailable' } };
    // a form that sends to a submit table asks for a signed load time when it is shown: a send must come a little later (data/submit.js)
    if (isObj(body) && body.op === 'form') {
        if (!submitGuard) return { status: 503, body: { error: 'submit_unavailable' } };
        if (Object.keys(body).some((k) => k !== 'op')) return { status: 400, body: { error: 'invalid_request' } };
        return { status: 200, body: { token: submitGuard.formToken(appId) } };
    }
    let userId = null;
    let maker = false; // the app's maker (auth/maker.js), from the verified session only
    if (bearer) {
        const s = await auth.verifySession({ appId, token: bearer });
        if (!s.ok) return { status: 401, body: { error: 'unauthorized' } };
        userId = s.user.id;
        maker = s.user.maker === true;
    }
    const cur = await executor.currentSpec(appId);
    if (!cur.spec) return { status: 404, body: { error: 'no_schema' } };
    const schemaName = await executor.ensure(appId);
    const submitTable = isObj(body) && typeof body.table === 'string' && Object.hasOwn(cur.spec.tables || {}, body.table) && cur.spec.tables[body.table]?.access === 'submit';
    if (isObj(body) && body.op === 'receipt') {
        // a visitor reads back the one row they sent, with the receipt their send returned; nothing else of the table
        if (!submitTable) return { status: 400, body: { error: 'unknown_table' } };
        if (Object.keys(body).some((k) => !['op', 'table', 'receipt'].includes(k))) return { status: 400, body: { error: 'invalid_request' } };
        const id = submitGuard?.readReceipt(appId, body.table, body.receipt);
        if (!id) return { status: 403, body: { error: 'bad_receipt' } };
        const built = buildReceiptSelect({ spec: cur.spec, schemaName, table: body.table, id });
        if (!built.ok) return { status: built.status, body: { error: built.code } };
        const run = await executor.run(appId, built);
        if (!run.ok) return { status: run.status, body: { error: run.code } };
        if (!run.rows.length) return { status: 404, body: { error: 'not_found' } };
        return { status: 200, body: { rows: run.rows.slice(0, 1) } };
    }
    if (submitTable && isObj(body) && body.op === 'insert') return sendSubmit({ body, appId, ip, cur, schemaName, executor, limitsFor, submitGuard });
    const built = buildQuery({ spec: cur.spec, schemaName, request: body, userId, maker });
    if (!built.ok) return { status: built.status, body: { error: built.code } };
    if (built.kind === 'insert') {
        const capped = await rowCapProblem({ appId, cur, executor, limitsFor, incoming: body.rows.length }); // the builder has already checked rows is a non-empty array
        if (capped) return capped;
    }
    const run = await executor.run(appId, built);
    if (!run.ok) return { status: run.status, body: { error: run.code } };
    return { status: 200, body: built.kind === 'select' ? { rows: run.rows } : { rows: run.rows, count: run.rows.length } };
}

async function rowCapProblem({ appId, cur, executor, limitsFor, incoming }) {
    if (!limitsFor) return null;
    // Cheap total across the app's (at most 20) tables. A little overshoot is possible when inserts race; the cap is a guard rail, not an accounting boundary.
    let total; let rowCap;
    try { ({ rowCap } = await limitsFor(appId)); total = await executor.totalRows(appId, Object.keys(cur.spec.tables)); } catch { return { status: 503, body: { error: 'limits_unavailable' } }; }
    if (total + incoming > rowCap) return { status: 413, body: { error: 'row_cap', message: ROW_CAP_MESSAGE(rowCap) } };
    return null;
}

// A send to a submit table: every guard in data/submit.js first, then one row with no author (a send is never tied to a sign-in), and
// back only the row's id, the time and a receipt to read it again. A filled honeypot gets the same answer and nothing is stored.
async function sendSubmit({ body, appId, ip, cur, schemaName, executor, limitsFor, submitGuard }) {
    if (!submitGuard) return { status: 503, body: { error: 'submit_unavailable' } };
    if (Object.keys(body).some((k) => !['op', 'table', 'rows', 'form'].includes(k))) return { status: 400, body: { error: 'invalid_request' } };
    if (!Array.isArray(body.rows) || body.rows.length !== 1) return { status: 400, body: { error: body.rows?.length > 1 ? 'too_many_rows' : 'bad_rows' } };
    const row = body.rows[0];
    const verdict = submitGuard.check({ appId, ip, table: body.table, row, form: body.form });
    if (verdict.fake) {
        const fake = submitGuard.fakeRow({});
        return { status: 200, body: { id: fake.id, created_at: fake.created_at, receipt: submitGuard.receiptFor(appId, body.table, fake.id), count: 1 } };
    }
    if (!verdict.ok) return { status: verdict.status, body: { error: verdict.code, ...(verdict.retryAfter ? { retryAfter: verdict.retryAfter } : {}) } };
    const clean = { ...row, name: row.name.trim(), contact: row.contact.trim() };
    const built = buildQuery({ spec: cur.spec, schemaName, request: { op: 'insert', table: body.table, rows: [clean] }, userId: null, maker: false });
    if (!built.ok) return { status: built.status, body: { error: built.code } };
    const capped = await rowCapProblem({ appId, cur, executor, limitsFor, incoming: 1 });
    if (capped) return capped;
    const run = await executor.run(appId, built);
    if (!run.ok) return { status: run.status, body: { error: run.code } };
    verdict.commit();
    const stored = run.rows[0] || {};
    return { status: 200, body: { id: stored.id, created_at: stored.created_at, receipt: submitGuard.receiptFor(appId, body.table, stored.id), count: 1 } };
}
