// Applies the FIRST version of the spend-budget migration (test/fixtures), then the current file, on a throwaway Postgres, and checks the
// upgrade: the by_pool column and the pool-aware functions exist, the old day row survives, the old signatures are gone, a pool cap works,
// anon cannot call the functions, and the file re-applies. Skipped when no Postgres binaries are installed.  Run: npm run test:db
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const MIG = join(HERE, '../../supabase/migrations/20261128000200_vibebuild_spend_budget.sql');
const ROLLBACK = join(HERE, '../../supabase/rollback/20261128000200_vibebuild_spend_budget.down.sql');
const FIRST = join(HERE, '../fixtures/20261128000200_spend_budget.first_version.sql');
const dirs = ['/opt/homebrew/opt/postgresql@17/bin', '/opt/homebrew/opt/postgresql@16/bin', '/usr/lib/postgresql/16/bin', '/usr/lib/postgresql/15/bin', ...String(process.env.PATH).split(':')];
const bin = dirs.find((d) => existsSync(join(d, 'initdb')) && existsSync(join(d, 'psql')) && existsSync(join(d, 'pg_ctl')));

test('migration upgrade from the first version, on a throwaway Postgres', { skip: bin ? false : 'no Postgres binaries installed' }, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'vb-mig-'));
    const port = String(55000 + Math.floor(Math.random() * 900));
    const run = (cmd, args, input) => spawnSync(join(bin, cmd), args, { encoding: 'utf8', input });
    const psql = (args, input) => run('psql', ['-h', dir, '-p', port, '-U', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1', 'postgres', ...args], input);
    try {
        assert.equal(run('initdb', ['-D', join(dir, 'data'), '-A', 'trust', '-U', 'postgres']).status, 0);
        assert.equal(run('pg_ctl', ['-D', join(dir, 'data'), '-o', `-p ${port} -k ${dir} -c listen_addresses=''`, '-l', join(dir, 'log'), '-w', 'start']).status, 0);
        assert.equal(psql(['-c', 'create role service_role; create role anon; create role authenticated;']).status, 0);
        const first = psql(['-f', FIRST]);
        assert.equal(first.status, 0, first.stderr);
        // a day row written by the first version (no pool history)
        assert.equal(psql(['-c', "select (public.vibebuild_spend_book('2026-11-28', 100000, 1000000, 'generate'))->>'ok'"]).stdout.trim(), 'true');
        const up = psql(['-f', MIG]);
        assert.equal(up.status, 0, `the current file must apply on top of the first version: ${up.stderr}`);
        assert.equal(psql(['-c', "select count(*) from information_schema.columns where table_name='vibebuild_spend_daily' and column_name='by_pool'"]).stdout.trim(), '1');
        assert.equal(psql(['-c', "select count(*) from pg_proc where proname = 'vibebuild_spend_book'"]).stdout.trim(), '1', 'the old signature is gone');
        assert.equal(psql(['-c', "select count(*) from pg_proc where proname = 'vibebuild_spend_release'"]).stdout.trim(), '1');
        const got = JSON.parse(psql(['-c', "select public.vibebuild_spend_get('2026-11-28')"]).stdout);
        assert.equal(got.booked, 100000); assert.deepEqual(got.by_pool, {});
        const book = (pool, cap) => JSON.parse(psql(['-c', `select public.vibebuild_spend_book('2026-11-28', 100000, 1000000, 'generate', '${pool}', ${cap})`]).stdout);
        assert.equal(book('bot', 100000).ok, true);
        assert.deepEqual([book('bot', 100000).ok, book('bot', 100000).reason], [false, 'pool_cap']);
        // holds and the sweep (a stand-in projects table: only id, status and error_reason matter)
        assert.equal(psql(['-c', "create table public.projects (id uuid primary key, status text, error_reason text)"]).status, 0);
        const ids = { building: '00000000-0000-0000-0000-000000000001', ready: '00000000-0000-0000-0000-000000000002', dispatch: '00000000-0000-0000-0000-000000000003', worker: '00000000-0000-0000-0000-000000000004', once: '00000000-0000-0000-0000-000000000005' };
        psql(['-c', `insert into public.projects values ('${ids.building}','building',null),('${ids.ready}','ready',null),('${ids.dispatch}','failed','DISPATCH_ERROR: x'),('${ids.worker}','failed','WORKER_ERROR: x'),('${ids.once}','building',null)`]);
        const booked = () => JSON.parse(psql(['-c', "select public.vibebuild_spend_get('2026-11-28')"]).stdout).booked;
        const before = booked();
        for (const id of Object.values(ids)) {
            assert.equal(JSON.parse(psql(['-c', `select public.vibebuild_spend_book('2026-11-28', 10000, 100000000, 'generate', 'new', 100000000)`]).stdout).ok, true);
            assert.equal(psql(['-c', `select public.vibebuild_spend_hold('${id}', '2026-11-28', 10000, 'generate', 'new')`]).status, 0);
        }
        assert.equal(booked(), before + 50000);
        assert.equal(psql(['-c', `select public.vibebuild_spend_release_hold('${ids.once}')`]).stdout.trim(), 't');
        assert.equal(psql(['-c', `select public.vibebuild_spend_release_hold('${ids.once}')`]).stdout.trim(), 'f', 'a hold is released exactly once');
        assert.equal(booked(), before + 40000);
        assert.deepEqual(JSON.parse(psql(['-c', 'select public.vibebuild_spend_sweep(15)']).stdout), { released: 0, settled: 0 }, 'young holds are left alone');
        psql(['-c', "update public.vibebuild_spend_holds set created_at = now() - interval '30 minutes'"]);
        assert.deepEqual(JSON.parse(psql(['-c', 'select public.vibebuild_spend_sweep(15)']).stdout), { released: 2, settled: 2 });   // building + DISPATCH_ERROR released; ready + WORKER_ERROR spent
        assert.equal(booked(), before + 20000);
        assert.equal(psql(['-c', 'select count(*) from public.vibebuild_spend_holds']).stdout.trim(), '0');
        assert.equal(psql(['-c', "set role anon; select public.vibebuild_spend_sweep(1)"]).status === 0, false);
        assert.equal(psql(['-c', "set role anon; select public.vibebuild_spend_book('2026-11-28', 1, 1, 'generate')"]).status === 0, false);
        assert.equal(psql(['-f', MIG]).status, 0, 're-applies');
        assert.equal(psql(['-f', ROLLBACK]).status, 0);
        assert.equal(psql(['-c', "select count(*) from pg_proc where proname like 'vibebuild_spend%'"]).stdout.trim(), '0');
        assert.equal(psql(['-c', "select count(*) from information_schema.tables where table_name like 'vibebuild_spend%'"]).stdout.trim(), '0');
    } finally {
        run('pg_ctl', ['-D', join(dir, 'data'), '-m', 'immediate', 'stop']);
        rmSync(dir, { recursive: true, force: true });
    }
});
