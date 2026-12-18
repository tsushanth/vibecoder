// Postgres side of end-user auth. Every query is scoped by app_id and uses bound parameters.
export function createAuthStore({ pool }) {
    return {
        async addLink({ tokenHash, appId, email, expiresAt }) {
            await pool.query('insert into platform.login_links (token_hash, app_id, email, expires_at) values ($1, $2, $3, $4)', [tokenHash, appId, email, new Date(expiresAt)]);
        },
        // Atomic: a link works once, only for its own app, only before it expires.
        async consumeLink({ tokenHash, appId, now }) {
            const r = await pool.query("update platform.login_links set used_at = $3 where token_hash = $1 and app_id = $2 and used_at is null and expires_at > $3 and email not like 'otp:%' returning email", [tokenHash, appId, new Date(now)]);
            return r.rows[0]?.email ?? null;
        },
        // One-time codes live in login_links beside the links, told apart by an 'otp:' prefix on email, which no real address can carry (no
        // schema change). token_hash is a keyed hash of app, address and code. A new code retires the address's earlier ones; the lock makes
        // requests for the same address take turns, so requests made at the same moment cannot leave two codes waiting.
        async addCode({ codeHash, appId, email, expiresAt }) {
            const key = `otp:${email}`;
            const client = await pool.connect();
            try {
                await client.query('begin');
                await client.query('select pg_advisory_xact_lock(hashtext($1))', [`${appId} ${key}`]);
                await client.query('update platform.login_links set used_at = now() where app_id = $1 and email = $2 and used_at is null', [appId, key]);
                await client.query(
                    `insert into platform.login_links (token_hash, app_id, email, expires_at) values ($1, $2, $3, $4)
                     on conflict (token_hash) do update set used_at = null, expires_at = excluded.expires_at, created_at = now()`,
                    [codeHash, appId, key, new Date(expiresAt)],
                );
                await client.query('commit');
                client.release();
            } catch (e) {
                await client.query('rollback').catch(() => {});
                client.release(e);
                throw e;
            }
        },
        /** The address's waiting code, as { hash, expiresAt } (expiresAt in epoch ms), or null. */
        async activeCode({ appId, email, now }) {
            const r = await pool.query('select token_hash, expires_at from platform.login_links where app_id = $1 and email = $2 and used_at is null and expires_at > $3 order by created_at desc limit 1', [appId, `otp:${email}`, new Date(now)]);
            return r.rows[0] ? { hash: r.rows[0].token_hash, expiresAt: new Date(r.rows[0].expires_at).getTime() } : null;
        },
        // Atomic: a code works once, and only if it is the waiting one the caller counted (liveHash).
        async consumeCode({ codeHash, liveHash, appId, email, now }) {
            const r = await pool.query('update platform.login_links set used_at = $5 where token_hash = $1 and token_hash = $2 and app_id = $3 and email = $4 and used_at is null and expires_at > $5 returning 1', [codeHash, liveHash, appId, `otp:${email}`, new Date(now)]);
            return r.rowCount === 1;
        },
        async burnCodes({ appId, email, now }) {
            await pool.query('update platform.login_links set used_at = $3 where app_id = $1 and email = $2 and used_at is null', [appId, `otp:${email}`, new Date(now)]);
        },
        async upsertUser({ appId, email }) {
            const r = await pool.query('insert into platform.end_users (app_id, email) values ($1, $2) on conflict (app_id, email) do update set email = excluded.email returning id', [appId, email]);
            return r.rows[0].id;
        },
        async createSession({ jti, appId, userId, expiresAt }) {
            await pool.query('insert into platform.sessions (jti, app_id, user_id, expires_at) values ($1, $2, $3, $4)', [jti, appId, userId, new Date(expiresAt)]);
        },
        async activeSession({ jti, appId, now }) {
            const r = await pool.query('select s.user_id, u.email from platform.sessions s join platform.end_users u on u.app_id = s.app_id and u.id = s.user_id where s.jti = $1 and s.app_id = $2 and s.revoked_at is null and s.expires_at > $3', [jti, appId, new Date(now)]);
            return r.rows[0] ? { userId: r.rows[0].user_id, email: r.rows[0].email } : null;
        },
        async revokeSession({ jti, appId, now }) {
            const r = await pool.query('update platform.sessions set revoked_at = $3 where jti = $1 and app_id = $2 and revoked_at is null', [jti, appId, new Date(now)]);
            return r.rowCount > 0;
        },
        async purgeExpired({ now }) {
            await pool.query('delete from platform.login_links where expires_at < $1', [new Date(now - 86_400_000)]);
            await pool.query('delete from platform.sessions where expires_at < $1', [new Date(now - 86_400_000)]);
        },
    };
}
