// Postgres side of vibe.verify (tables from migration 010_verify.sql). Every query is scoped and uses bound parameters.
// No address, business name, IP address or page text is ever stored: addresses appear only as a keyed hash (address.js).
export function createVerifyStore({ pool }) {
    return {
        /** { declared, unlocked, overrides } or null when the project has no row yet (that means locked). */
        async getSettings(appId) {
            const r = await pool.query('select declared, unlocked, overrides from platform.verify_app_settings where app_id = $1', [appId]);
            return r.rows[0] ? { declared: r.rows[0].declared === true, unlocked: r.rows[0].unlocked === true, overrides: r.rows[0].overrides && typeof r.rows[0].overrides === 'object' ? r.rows[0].overrides : {} } : null;
        },
        /** Upserts; false when the app does not exist. Only the fields given are changed. */
        async setSettings(appId, { unlocked, declared, overrides }) {
            const r = await pool.query(
                `insert into platform.verify_app_settings (app_id, declared, unlocked, overrides)
                 select app_id, coalesce($4::boolean, false), coalesce($2::boolean, false), coalesce($3::jsonb, '{}'::jsonb) from platform.apps where app_id = $1
                 on conflict (app_id) do update set unlocked = coalesce($2::boolean, platform.verify_app_settings.unlocked), declared = coalesce($4::boolean, platform.verify_app_settings.declared), overrides = coalesce($3::jsonb, platform.verify_app_settings.overrides), updated_at = now()
                 returning app_id`,
                [appId, typeof unlocked === 'boolean' ? unlocked : null, overrides && typeof overrides === 'object' ? JSON.stringify(overrides) : null, typeof declared === 'boolean' ? declared : null],
            );
            return r.rowCount > 0;
        },
        async recordLedger({ appId, day, kind, outcome, billableUnits, estCostMicros, verifierCalls, searchCalls, addressHash }) {
            await pool.query(
                'insert into platform.verify_ledger (app_id, day, kind, outcome, billable_units, est_cost_micros, verifier_calls, search_calls, address_hash) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
                [appId, day, kind, outcome, billableUnits, estCostMicros, verifierCalls, searchCalls, addressHash ?? null],
            );
        },
        async isSuppressed(addressHash) {
            if (!addressHash) return false;
            return (await pool.query('select 1 from platform.verify_suppressions where address_hash = $1', [addressHash])).rowCount > 0;
        },
        async suppress({ addressHash, reason, appId }) {
            if (!addressHash) return;
            await pool.query('insert into platform.verify_suppressions (address_hash, reason, source_app_id) values ($1, $2, $3) on conflict (address_hash) do nothing', [addressHash, reason, appId ?? null]);
        },
        /** An address one project reported: it changes that project's answers only. */
        async suppressForApp({ appId, addressHash, reason }) {
            if (!addressHash) return;
            await pool.query('insert into platform.verify_app_suppressions (app_id, address_hash, reason) values ($1, $2, $3) on conflict (app_id, address_hash) do nothing', [appId, addressHash, reason]);
        },
        async isSuppressedForApp({ appId, addressHash }) {
            if (!addressHash) return false;
            return (await pool.query('select 1 from platform.verify_app_suppressions where app_id = $1 and address_hash = $2', [appId, addressHash])).rowCount > 0;
        },
        /** Retention: address hashes leave the ledger after 90 days (the counts stay), project suppressions expire after 180. Returns the row counts. */
        async purge({ today }) {
            const ledgerCut = new Date(Date.parse(`${today}T00:00:00Z`) - 90 * 86_400_000).toISOString().slice(0, 10);
            const a = await pool.query('update platform.verify_ledger set address_hash = null where address_hash is not null and day < $1', [ledgerCut]);
            const b = await pool.query("delete from platform.verify_app_suppressions where created_at < $1::date - interval '180 days'", [today]);
            return { ledgerHashesCleared: a.rowCount, projectSuppressionsDeleted: b.rowCount };
        },
        /** The address the signed-in end user registered with in this app (the only address they may report), or null. */
        async endUserEmail({ appId, userId }) {
            const r = await pool.query('select email from platform.end_users where app_id = $1 and id = $2', [appId, userId]);
            return r.rows[0]?.email ?? null;
        },
        /** Rollup for the usage screen and the later billing job: per kind and outcome, for one app and a day range. */
        async ledgerSummary(appId, { fromDay, toDay }) {
            const r = await pool.query(
                'select kind, outcome, count(*)::int as calls, coalesce(sum(billable_units), 0)::int as billable_units, coalesce(sum(est_cost_micros), 0)::bigint as est_cost_micros from platform.verify_ledger where app_id = $1 and day between $2 and $3 group by kind, outcome order by kind, outcome',
                [appId, fromDay, toDay],
            );
            return r.rows.map((x) => ({ kind: x.kind, outcome: x.outcome, calls: x.calls, billableUnits: x.billable_units, estCostMicros: Number(x.est_cost_micros) }));
        },
    };
}
