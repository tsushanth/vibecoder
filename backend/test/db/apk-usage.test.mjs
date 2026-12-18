// Applies the APK usage migration on a throwaway Postgres (with a minimal projects table) and checks installs on first open, one
// open per install per day, per-app hashing, downloads, ownership, the grants, re-applying, and the rollback. Skipped when no
// Postgres binaries are installed.  Run: npm run test:db
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const MIG = join(HERE, '../../supabase/migrations/20261217000200_apk_usage.sql');
const ROLLBACK = join(HERE, '../../supabase/rollback/20261217000200_apk_usage.down.sql');
const dirs = ['/opt/homebrew/opt/postgresql@17/bin', '/opt/homebrew/opt/postgresql@16/bin', '/usr/lib/postgresql/16/bin', '/usr/lib/postgresql/15/bin', ...String(process.env.PATH).split(':')];
const bin = dirs.find((d) => existsSync(join(d, 'initdb')) && existsSync(join(d, 'psql')) && existsSync(join(d, 'pg_ctl')));

const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
const NOPE = '33333333-3333-4333-8333-333333333333';
const IID = 'a'.repeat(32), IID2 = 'b'.repeat(32);

test('APK usage migration on a throwaway Postgres', { skip: bin ? false : 'no Postgres binaries installed' }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vb-mig-'));
    const port = String(55000 + Math.floor(Math.random() * 900));
    const run = (cmd, args, input) => spawnSync(join(bin, cmd), args, { encoding: 'utf8', input });
    const psql = (args) => run('psql', ['-h', dir, '-p', port, '-U', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1', 'postgres', ...args]);
    const q = (sql) => { const r = psql(['-c', sql]); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
    try {
        assert.equal(run('initdb', ['-D', join(dir, 'data'), '-A', 'trust', '-U', 'postgres']).status, 0);
        assert.equal(run('pg_ctl', ['-D', join(dir, 'data'), '-o', `-p ${port} -k ${dir} -c listen_addresses=''`, '-l', join(dir, 'log'), '-w', 'start']).status, 0);
        q(`create role service_role; create role anon; create role authenticated;
           create table public.projects (id uuid primary key, creator_id text);
           insert into public.projects values ('${P1}', 'owner1'), ('${P2}', 'owner2');`);
        const up = psql(['-f', MIG]);
        assert.equal(up.status, 0, up.stderr);
        assert.equal(psql(['-f', MIG]).status, 0, 'the file re-applies');

        const open = (p, iid) => q(`select public.vibebuild_record_apk_open('${p}', ${iid ? `'${iid}'` : 'null'})`);
        const row = (p) => q(`select installs || ',' || opens || ',' || downloads from public.vibebuild_app_apk_daily where project_id = '${p}'`);
        assert.equal(open(P1, IID), 't');
        assert.equal(open(P1, IID), 't'); // same install, same day: nothing more
        assert.equal(open(P1, IID2), 't');
        assert.equal(open(P1, 'NOT-HEX'), 'f');
        assert.equal(open(P1, null), 'f');
        assert.equal(open(NOPE, IID), 'f');
        assert.equal(open(P2, IID), 't'); // same phone id in another app
        assert.equal(row(P1), '2,2,0');
        const hashes = q(`select string_agg(install_hash, ',' order by project_id) from public.vibebuild_app_installs where install_hash in (select install_hash from public.vibebuild_app_installs group by 1)`).split(',');
        assert.equal(new Set(hashes).size, 3, 'the same install id has unrelated hashes in different apps');
        assert.ok(!hashes.includes(IID), 'the raw id is never stored');

        // the installs opened yesterday too: today each counts one open, no new install
        q(`delete from public.vibebuild_app_apk_daily; update public.vibebuild_app_installs set first_day = first_day - 1, last_day = last_day - 1`);
        open(P1, IID); open(P1, IID); open(P1, IID2);
        assert.equal(row(P1), '0,2,0');

        assert.equal(q(`select public.vibebuild_record_apk_download('${P1}')`), 't');
        assert.equal(q(`select public.vibebuild_record_apk_download('${P1}')`), 't');
        assert.equal(q(`select public.vibebuild_record_apk_download('${NOPE}')`), 'f');
        assert.equal(row(P1), '0,2,2');

        const a = JSON.parse(q(`select public.vibebuild_app_apk_usage('${P1}', 'owner1', 7)`));
        assert.deepEqual(a.totals, { installs: 0, active: 2, opens: 2, downloads: 2 });
        assert.equal(a.series.opens[0].value, 2);
        assert.equal(a.series.downloads[0].value, 2);
        assert.equal(q(`select public.vibebuild_app_apk_usage('${P1}', 'owner2', 7) is null`), 't', 'another creator gets nothing');

        assert.equal(q(`select has_function_privilege('anon', 'public.vibebuild_record_apk_open(uuid, text)', 'execute')`), 'f');
        assert.equal(q(`select has_function_privilege('authenticated', 'public.vibebuild_app_apk_usage(uuid, text, integer)', 'execute')`), 'f');
        assert.equal(q(`select has_table_privilege('anon', 'public.vibebuild_app_installs', 'select')`), 'f');
        assert.equal(q(`select has_function_privilege('service_role', 'public.vibebuild_record_apk_download(uuid)', 'execute')`), 't');

        assert.equal(psql(['-f', ROLLBACK]).status, 0);
        assert.equal(q(`select count(*) from pg_class where relname in ('vibebuild_app_apk_daily', 'vibebuild_app_installs')`), '0');
    } finally {
        run('pg_ctl', ['-D', join(dir, 'data'), '-m', 'immediate', 'stop']);
        rmSync(dir, { recursive: true, force: true });
    }
});
