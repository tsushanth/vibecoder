// Admin handler for GET /admin/apps/:app/data (tables and row counts), GET /admin/apps/:app/data/:table?offset&limit&cut (one page of
// rows) and DELETE /admin/apps/:app/data/:table?id=<uuid> (remove one row). Called only by the VibeBuild backend, after it has checked
// that the caller is the app's maker; proxy-app/admin.js has already checked the bearer token. Reads go through the query builder
// (data/query.js buildAdminQuery): bound values, one statement, the executor's statement timeout, rows only for tables whose rows other
// people can already see, no user ids. { appId, name, method, query } in, { status, body } out. Nothing is logged here.
import { buildAdminQuery, ADMIN_CUTS, VIEWABLE_ACCESS, PEOPLE_ACCESS } from './query.js';

const json = (status, body) => ({ status, body });
const MAX_RESPONSE_CHARS = 6_000_000;
const NAME = /^[a-z][a-z0-9_]{0,40}$/;
const INT = /^\d{1,7}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createDataAdmin({ appStore, executor, people }) {
    return async function handleData({ appId, name, method, query }) {
        if (!executor) return json(503, { error: 'data_unavailable' });
        if (!(await appStore.get(appId))) return json(404, { error: 'unknown_app' });
        const cur = await executor.peekSpec(appId); // never provisions
        if (!cur.spec) return json(404, { error: 'no_schema' });
        const schemaName = await executor.ensure(appId); // the database exists (peekSpec found a spec), so this only looks it up
        const run = async (request) => {
            const built = buildAdminQuery({ spec: cur.spec, schemaName, request });
            if (!built.ok) return { fail: json(built.status, { error: built.code }) };
            const out = await executor.run(appId, built);
            if (!out.ok) return { fail: json(out.status, { error: out.code }) };
            return { built, rows: out.rows };
        };

        // Everything one person has in this app, found through one of their rows in an inbox table: their rows in every table, their stored
        // files and their account. The row they were found by goes last, so a repeat after a failure finds them again.
        async function erasePerson({ method: m, query: q }) {
            if (m !== 'DELETE') return json(405, { error: 'method_not_allowed' });
            if (!people) return json(503, { error: 'data_unavailable' });
            const table = q?.get('table'); const id = q?.get('id');
            if (typeof table !== 'string' || !NAME.test(table)) return json(400, { error: 'unknown_table' });
            if (typeof id !== 'string' || !UUID.test(id)) return json(400, { error: 'bad_value' });
            const who = await run({ op: 'person_of_row', table, id });
            if (who.fail) return who.fail;
            const userId = who.rows[0]?.user_id;
            if (!userId) return json(404, { error: 'not_found' });
            let removed = 0;
            for (const t of Object.keys(cur.spec.tables).sort((a, b) => (a === table) - (b === table))) {
                const r = await run({ op: 'erase_person', table: t, userId });
                if (r.fail) return r.fail;
                removed += r.rows.length;
            }
            const gone = await people.erase(appId, userId);
            if (!gone.ok) return json(503, { error: gone.code || 'files_not_removed' });
            return json(200, { rows: removed, files: gone.files });
        }

        if (name === undefined) {
            if (method !== 'GET') return json(405, { error: 'method_not_allowed' });
            const r = await run({ op: 'counts' });
            if (r.fail) return r.fail;
            const counts = r.rows[0] || {};
            const tables = Object.entries(cur.spec.tables).map(([t, def]) => ({
                name: t, access: def.access, rows: Number(counts[t] ?? 0), viewable: VIEWABLE_ACCESS.includes(def.access), ...(PEOPLE_ACCESS.includes(def.access) ? { people: true } : {}),
                columns: [{ name: 'id', type: 'uuid' }, { name: 'created_at', type: 'timestamp' }, ...Object.entries(def.columns).map(([c, cd]) => ({ name: c, type: cd.type }))],
            }));
            return json(200, { version: cur.version, tables });
        }
        if (name === '_person') return erasePerson({ method, query });
        if (!NAME.test(name)) return json(404, { error: 'unknown_table' });

        if (method === 'GET') {
            const num = (key, def) => { const v = query?.get(key); return v === null || v === undefined ? def : INT.test(v) ? Number(v) : NaN; };
            const limit = num('limit', 50); const offset = num('offset', 0); const cut = num('cut', ADMIN_CUTS[0]);
            if (!Number.isInteger(limit) || limit < 1 || limit > 200) return json(400, { error: 'bad_limit' });
            if (!Number.isInteger(offset)) return json(400, { error: 'bad_offset' });
            const r = await run({ op: 'page', table: name, limit: limit + 1, offset, cut });
            if (r.fail) return r.fail;
            const hasMore = r.rows.length > limit;
            let rows = hasMore ? r.rows.slice(0, limit) : r.rows;
            if (r.built.people) { // an inbox table: the person's sign-in address instead of their internal id (they were told their maker reads it)
                if (!people) return json(503, { error: 'data_unavailable' });
                const ids = [...new Set(rows.map((x) => x.user_id).filter(Boolean))];
                const emails = ids.length ? await people.emailsFor(appId, ids) : new Map();
                rows = rows.map(({ user_id: uid, ...rest }) => ({ ...rest, submitter: (uid && emails.get(uid)) || null }));
            }
            const body = { columns: r.built.columns, rows, hasMore };
            if (JSON.stringify(body).length > MAX_RESPONSE_CHARS) return json(413, { error: 'too_large' });
            return json(200, body);
        }
        if (method === 'DELETE') {
            const id = query?.get('id');
            if (typeof id !== 'string' || !UUID.test(id)) return json(400, { error: 'bad_value' });
            const r = await run({ op: 'delete', table: name, id });
            if (r.fail) return r.fail;
            return r.rows.length ? json(200, { deleted: r.rows.length }) : json(404, { error: 'not_found' });
        }
        return json(405, { error: 'method_not_allowed' });
    };
}
