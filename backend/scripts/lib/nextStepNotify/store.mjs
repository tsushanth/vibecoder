// Database access for the notification job, through the service-role client. Reads are paged and batched; writes exist only for the send
// path and refuse to run on a store opened read-only (the dry run).
const BATCH = 100;
const PAGE = 1000;
const MISSING_COLUMN = (e) => !!e && (e.code === '42703' || e.code === 'PGRST204' || /column .*(does not exist|schema cache)/i.test(String(e.message || '')));
const MISSING_TABLE = (e) => !!e && (e.code === '42P01' || e.code === 'PGRST205' || /(does not exist|schema cache)/i.test(String(e.message || '')));
const chunks = (list) => Array.from({ length: Math.ceil(list.length / BATCH) }, (_, i) => list.slice(i * BATCH, (i + 1) * BATCH));

export function supabaseStore(client, { readOnly = true } = {}) {
    const must = ({ data, error }, what) => { if (error) throw Object.assign(new Error(`${what} failed`), { code: error.code }); return data; };
    const guard = () => { if (readOnly) throw new Error('store is read-only'); };
    let hasKind = false; // set by schema(); without the column every row is a next-step notice

    async function paged(build) {
        const out = [];
        for (let from = 0; ; from += PAGE) {
            const { data, error } = await build().range(from, from + PAGE - 1);
            if (error?.code === 'PGRST103') return { data: out, error: null }; // past the last row: no more rows
            if (error) return { data: null, error };
            out.push(...data);
            if (data.length < PAGE) return { data: out, error: null };
        }
    }
    async function inBatches(ids, run) {
        const out = [];
        for (const batch of chunks(ids)) { const rows = await run(batch); out.push(...rows); }
        return out;
    }

    return {
        readOnly,
        /** Which parts of migration 20261208000000 exist. */
        async schema() {
            const a = await client.from('users').select('suggestion_notifications_enabled').limit(1);
            const b = await client.from('projects').select('suggestions_enabled').limit(1);
            const c = await client.from('next_step_notifications').select('id').limit(1);
            const k = await client.from('next_step_notifications').select('kind').limit(1); // migration 20261217000000 (weekly summary)
            for (const r of [a, b, c, k]) if (r.error && !MISSING_COLUMN(r.error) && !MISSING_TABLE(r.error)) throw new Error('schema check failed');
            hasKind = !k.error;
            return { userColumn: !a.error, projectColumn: !b.error, logTable: !c.error, kindColumn: !k.error };
        },

        async projects({ sinceIso }) {
            const cols = (withSwitch) => `id, creator_id, title, created_at, updated_at${withSwitch ? ', suggestions_enabled' : ''}`;
            const run = (withSwitch) => paged(() => client.from('projects').select(cols(withSwitch)).eq('status', 'ready').gte('updated_at', sinceIso).not('bundle', 'is', null).order('updated_at', { ascending: false }));
            let r = await run(true);
            if (r.error && MISSING_COLUMN(r.error)) r = await run(false); // before the migration every project counts as on
            return must(r, 'projects');
        },

        async users(ids) {
            const run = async (withSwitch) => inBatches(ids, async (batch) => must(await client.from('users')
                .select(`user_id, email, fcm_token, platform${withSwitch ? ', suggestion_notifications_enabled' : ''}`).in('user_id', batch), 'users'));
            let rows;
            try { rows = await run(true); } catch (e) { if (e.code !== '42703' && e.code !== 'PGRST204') throw e; rows = await run(false); }
            return new Map(rows.map((u) => [u.user_id, u]));
        },

        async apns(ids) {
            const rows = await inBatches(ids, async (batch) => must(await client.from('push_tokens').select('user_id, apns_token').in('user_id', batch), 'push_tokens'));
            return new Map(rows.map((r) => [r.user_id, r.apns_token]));
        },

        /** user -> { enabled, version } from the newest push_token_registered event in the last 180 days. */
        async pushReg(ids) {
            const since = new Date(Date.now() - 180 * 86_400_000).toISOString();
            const out = new Map();
            for (const batch of chunks(ids)) {
                const rows = must(await paged(() => client.from('app_events').select('user_id, props, created_at').eq('event', 'push_token_registered').in('user_id', batch).gte('created_at', since).order('created_at', { ascending: false })), 'push events');
                for (const r of rows) if (!out.has(r.user_id)) out.set(r.user_id, { enabled: r.props?.notifications_enabled, version: r.props?.app_version });
            }
            return out;
        },

        /** user -> { lang, tz }: the newest UI language (props.lang) and time zone (props.tz, IANA) any event reported in the last 90 days. */
        async prefs(ids) {
            const since = new Date(Date.now() - 90 * 86_400_000).toISOString();
            const out = new Map();
            for (const batch of chunks(ids)) {
                for (const key of ['lang', 'tz']) {
                    const { data, error } = await paged(() => client.from('app_events').select('user_id, props, created_at').in('user_id', batch).not(`props->>${key}`, 'is', null).gte('created_at', since).order('created_at', { ascending: false }));
                    if (error) continue; // language and zone are optional: English and the usual-hours window
                    for (const r of data) { const e = out.get(r.user_id) || {}; if (e[key] === undefined && typeof r.props?.[key] === 'string') { e[key] = r.props[key]; out.set(r.user_id, e); } }
                }
            }
            return out;
        },

        async activeSince(ids, iso) {
            const out = new Set();
            for (const batch of chunks(ids)) {
                const rows = must(await paged(() => client.from('app_events').select('user_id').in('event', ['app_open', 'login', 'build_started', 'tweak_started', 'tweak_submitted']).in('user_id', batch).gte('created_at', iso).order('created_at')), 'activity');
                for (const r of rows) out.add(r.user_id);
            }
            return out;
        },

        async log(ids, sinceIso) {
            const out = [];
            for (const batch of chunks(ids)) {
                const { data, error } = await paged(() => client.from('next_step_notifications').select(`id, user_id, project_id, idea_ids, channel, status, created_at, sent_at, opened_at${hasKind ? ', kind' : ''}`).in('user_id', batch).gte('created_at', sinceIso).order('created_at'));
                if (error) { if (MISSING_TABLE(error)) return []; throw new Error('log read failed'); } // before the migration there is no history
                out.push(...data);
            }
            return out;
        },

        /** Notices pending or sent since `iso`. `kind` counts one message type only (needs the kind column; without it, next_step = all). */
        async countSince(iso, kind) {
            if (kind && !hasKind) return kind === 'next_step' ? this.countSince(iso) : 0;
            let q = client.from('next_step_notifications').select('id', { count: 'exact', head: true }).in('status', ['pending', 'sent']).gte('created_at', iso);
            if (kind) q = q.eq('kind', kind);
            const { count, error } = await q;
            if (error) throw new Error('count failed');
            return count ?? 0;
        },

        // ---- weekly visitor summary (weeklyVisitors.mjs) ----
        /** Visit rows (project, UTC day, count) from `sinceDay` on. */
        async visitRows({ sinceDay }) {
            return must(await paged(() => client.from('vibebuild_app_visits').select('project_id, day, visits').gte('day', sinceDay).order('day')), 'visits');
        },
        /** id -> { id, creator_id, title, suggestions_enabled } for the visited projects. */
        async visitProjects(ids) {
            const run = async (withSwitch) => inBatches(ids, async (batch) => must(await client.from('projects')
                .select(`id, creator_id, title${withSwitch ? ', suggestions_enabled' : ''}`).in('id', batch), 'projects'));
            let rows;
            try { rows = await run(true); } catch (e) { if (e.code !== '42703' && e.code !== 'PGRST204') throw e; rows = await run(false); }
            return new Map(rows.map((p) => [p.id, p]));
        },
        /** user -> created_at of their projects (for the usual-building-hour check). */
        async projectsCreated(ids) {
            const out = new Map();
            const rows = await inBatches(ids, async (batch) => must(await paged(() => client.from('projects').select('creator_id, created_at').in('creator_id', batch).order('created_at', { ascending: false })), 'projects'));
            for (const r of rows) { if (!out.has(r.creator_id)) out.set(r.creator_id, []); out.get(r.creator_id).push(r.created_at); }
            return out;
        },

        // ---- Autopilot notices (autopilot.mjs) ----
        /** Open, not yet notified proposals made since `sinceIso`, with the app's name. [] before migration 20261218000000. */
        async autopilotPending({ sinceIso }) {
            const { data, error } = await client.from('vibebuild_autopilot_proposals').select('id, project_id, user_id, change_text, reason, lang, created_at')
                .eq('status', 'proposed').is('notified_at', null).gte('created_at', sinceIso).order('created_at').limit(500);
            if (error) { if (MISSING_TABLE(error)) return []; throw new Error('autopilot read failed'); }
            if (!data.length) return [];
            const titles = new Map((await inBatches([...new Set(data.map((r) => r.project_id))], async (batch) => must(await client.from('projects').select('id, title').in('id', batch), 'projects'))).map((p) => [p.id, p.title]));
            return data.map((r) => ({ ...r, title: titles.get(r.project_id) || '' }));
        },
        async markAutopilotNotified(id, at) { guard(); await client.from('vibebuild_autopilot_proposals').update({ notified_at: at }).eq('id', id).is('notified_at', null); },

        async bundle(projectId) {
            const { data, error } = await client.from('projects').select('bundle, initial_prompt').eq('id', projectId).maybeSingle();
            return error ? null : data;
        },

        async insertLog(row) {
            guard();
            const { data, error } = await client.from('next_step_notifications').insert(row).select('id').single();
            if (error) return error.code === '23505' ? { duplicate: true } : { error: error.code || 'error' };
            return { id: data.id };
        },
        async updateLog(id, patch) { guard(); const { error } = await client.from('next_step_notifications').update(patch).eq('id', id); return !error; },
        async clearFcmToken(userId, token) { guard(); await client.from('users').update({ fcm_token: null }).eq('user_id', userId).eq('fcm_token', token); },
    };
}
