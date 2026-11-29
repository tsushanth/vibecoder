// Runs the return mail claim function (supabase/migrations/20261129000000_return_mail.sql) on a real PostgreSQL, with real concurrent
// callers: the frequency cap under a race, the cap on a retry, hashed suppression, the 24 hour expiry of an unsettled claim, privileges.
// The lock is proven load-bearing: the same migration text with the advisory lock removed lets two emails through the same race.
//
// Where it runs: against the database in DATABASE_URL_TEST when that is set (it only creates and drops two throwaway schemas, and needs
// psql), else on a throwaway local cluster when Postgres binaries are installed. Skipped (not failed) when neither exists.
// Run: npm run test:db
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const MIG = readFileSync(join(HERE, '../../supabase/migrations/20261129000000_return_mail.sql'), 'utf8');
const LOCK = "perform pg_advisory_xact_lock(hashtext('vb-return-mail:' || p_user));";
const SLEEP = "perform pg_sleep(case when p_user like 'race%' then 1.5 else 0 end);";
const dirs = ['/opt/homebrew/opt/postgresql@17/bin', '/opt/homebrew/opt/postgresql@16/bin', '/usr/lib/postgresql/16/bin', '/usr/lib/postgresql/15/bin', ...String(process.env.PATH).split(':')];
const bin = dirs.find((d) => existsSync(join(d, 'initdb')) && existsSync(join(d, 'psql')) && existsSync(join(d, 'pg_ctl')));
const psqlOnly = dirs.find((d) => existsSync(join(d, 'psql')));
const url = process.env.DATABASE_URL_TEST;
const skip = url ? (psqlOnly ? false : 'DATABASE_URL_TEST is set but psql is not installed') : (bin ? false : 'no DATABASE_URL_TEST and no local Postgres binaries');

// The same file, in its own schema; a sleep after the lock (or in its place), only for the race users, makes the race deterministic
// instead of lucky: whoever is not serialised by the lock has plenty of time to read the same state.
const variant = (schema, withLock) => {
    assert.ok(MIG.includes(LOCK), 'the migration still has the advisory lock line this test looks for');
    return MIG.replaceAll('public.', `${schema}.`).replace(LOCK, withLock ? `${LOCK} ${SLEEP}` : SLEEP);
};
const H = (c) => `'{${c}}'`;

test('return mail claim function, on a real Postgres with concurrent callers', { skip }, async () => {
    let dir = null, port = null;
    const tool = (cmd) => join(url ? psqlOnly : bin, cmd);
    const conn = () => (url ? [url] : ['-h', dir, '-p', port, '-U', 'postgres', 'postgres']);
    const base = ['-At', '-q', '-v', 'ON_ERROR_STOP=1'];
    const psql = (args, input) => spawnSync(tool('psql'), [...base, ...conn(), ...args], { encoding: 'utf8', input });
    const psqlAsync = (sql) => new Promise((resolve) => { const p = spawn(tool('psql'), [...base, ...conn(), '-c', sql]); let out = ''; p.stdout.on('data', (d) => { out += d; }); p.on('close', () => resolve(out.trim())); });
    const q = (sql) => { const r = psql(['-c', sql]); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
    try {
        if (!url) {
            dir = mkdtempSync(join(tmpdir(), 'vb-claim-'));
            port = String(55900 + Math.floor(Math.random() * 90));
            const run = (cmd, args) => spawnSync(join(bin, cmd), args, { encoding: 'utf8' });
            assert.equal(run('initdb', ['-D', join(dir, 'data'), '-A', 'trust', '-U', 'postgres']).status, 0);
            assert.equal(run('pg_ctl', ['-D', join(dir, 'data'), '-o', `-p ${port} -k ${dir} -c listen_addresses=''`, '-l', join(dir, 'log'), '-w', 'start']).status, 0);
        }
        q("do $$ begin create role anon; exception when duplicate_object then null; end $$; do $$ begin create role authenticated; exception when duplicate_object then null; end $$; do $$ begin create role service_role; exception when duplicate_object then null; end $$;");
        for (const s of ['vbt_lock', 'vbt_nolock']) { q(`drop schema if exists ${s} cascade; create schema ${s}`); }
        const a = psql(['-f', '-'], variant('vbt_lock', true)); assert.equal(a.status, 0, a.stderr);
        const b = psql(['-f', '-'], variant('vbt_nolock', false)); assert.equal(b.status, 0, b.stderr);
        const again = psql(['-f', '-'], variant('vbt_lock', true)); assert.equal(again.status, 0, 'the migration re-applies');
        const claim = (s, user, campaign, hashes = '', { project = 'null', visits = 'null', days = 14, cap = 1 } = {}) =>
            `select (${s}.vibebuild_claim_return_mail('${user}', '${campaign}', ${hashes ? H(hashes) : 'null'}::text[], ${project}, ${visits}, ${days}, ${cap})).result`;

        // 1. the race: one person, two campaigns at the same moment, cap 1 per 14 days
        for (const [schema, expected] of [['vbt_lock', 1], ['vbt_nolock', 2]]) {
            const out = await Promise.all([psqlAsync(claim(schema, 'race1', 'lapsed_edit')), psqlAsync(claim(schema, 'race1', 'lapsed_visits'))]);
            assert.equal(out.filter((x) => x === 'claimed').length, expected, `${schema}: ${out.join(',')}`);
        }
        // the same campaign twice at once is one claim either way (unique key)
        const same = await Promise.all([psqlAsync(claim('vbt_lock', 'race2', 'lapsed_edit')), psqlAsync(claim('vbt_lock', 'race2', 'lapsed_edit'))]);
        assert.equal(same.filter((x) => x === 'claimed').length, 1);

        // 2. a retry is held to the cap too: campaign A failed, campaign B was sent, then A is claimed again
        q("insert into vbt_lock.return_mail_sends (user_id, campaign, status, created_at) values ('r21','lapsed_edit','failed', now() - interval '1 hour'), ('r21','lapsed_visits','sent', now() - interval '30 minutes')");
        assert.equal(q(claim('vbt_lock', 'r21', 'lapsed_edit')), 'frequency_cap');
        assert.equal(q(claim('vbt_lock', 'r21', 'lapsed_edit', '', { cap: 2 })), 'claimed', 'with room under the cap the retry is allowed');
        assert.equal(q("select status from vbt_lock.return_mail_sends where user_id='r21' and campaign='lapsed_edit'"), 'pending');

        // 3. a retry gets the stored values; a failed email older than 20 hours is never taken back
        q("select vbt_lock.vibebuild_claim_return_mail('r3','lapsed_visits', null, '0a1b2c3d-1111-2222-3333-444455556661', 7, 14, 1)");
        q("update vbt_lock.return_mail_sends set status='failed' where user_id='r3'");
        assert.equal(q("select visits || '/' || project_id from vbt_lock.vibebuild_claim_return_mail('r3','lapsed_visits', null, null, 99, 14, 1)"), '7/0a1b2c3d-1111-2222-3333-444455556661');
        q("update vbt_lock.return_mail_sends set status='failed', created_at = now() - interval '21 hours' where user_id='r3'");
        assert.equal(q(claim('vbt_lock', 'r3', 'lapsed_visits')), 'already_sent');

        // 4. suppression by person, or by the address hash under any of the keys offered
        q("insert into vbt_lock.return_mail_suppressions (user_id, email_hash, hash_key_id, reason) values (null, 'oldkeyhash', 'k1', 'bounced'), ('r4user', null, null, 'unsubscribed')");
        assert.equal(q(claim('vbt_lock', 'r4a', 'lapsed_edit', 'newkeyhash,oldkeyhash')), 'suppressed');
        assert.equal(q(claim('vbt_lock', 'r4b', 'lapsed_edit', 'newkeyhash')), 'claimed');
        assert.equal(q(claim('vbt_lock', 'r4user', 'lapsed_edit')), 'suppressed');
        assert.equal(psql(['-c', "insert into vbt_lock.return_mail_suppressions (user_id, reason) values (null, 'bounced')"]).status === 0, false, 'a row with neither a person nor an address hash is refused');

        // 5. a claim nobody settled for 24 hours is closed as unknown: never resent, still counts toward the cap
        q("insert into vbt_lock.return_mail_sends (user_id, campaign, status, created_at) values ('r5','lapsed_edit','pending', now() - interval '25 hours')");
        assert.equal(q(claim('vbt_lock', 'r5', 'lapsed_edit')), 'already_sent');
        assert.equal(q("select status from vbt_lock.return_mail_sends where user_id='r5'"), 'unknown');
        assert.equal(q(claim('vbt_lock', 'r5', 'lapsed_visits')), 'frequency_cap');

        // 6. privileges: the function is for the service role only
        assert.equal(q("select has_function_privilege('anon','vbt_lock.vibebuild_claim_return_mail(text,text,text[],uuid,integer,integer,integer)','execute') or has_function_privilege('authenticated','vbt_lock.vibebuild_claim_return_mail(text,text,text[],uuid,integer,integer,integer)','execute')"), 'f');
        assert.equal(q("select has_function_privilege('service_role','vbt_lock.vibebuild_claim_return_mail(text,text,text[],uuid,integer,integer,integer)','execute')"), 't');
        assert.equal(q("select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='vbt_lock' and c.relname like 'return_mail_%' and c.relkind='r' and not c.relrowsecurity"), '0', 'row level security is on for both tables');
    } finally {
        if (url) { psql(['-c', 'drop schema if exists vbt_lock cascade; drop schema if exists vbt_nolock cascade']); }
        else if (dir) { spawnSync(join(bin, 'pg_ctl'), ['-D', join(dir, 'data'), '-m', 'immediate', 'stop']); rmSync(dir, { recursive: true, force: true }); }
    }
});
