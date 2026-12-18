// Applies the visitor analytics migration on a throwaway Postgres (with minimal projects, deployments and platform.end_users
// tables) and checks page views, unique and returning visitors, the per-app hashing, the event cap, ownership, the grants,
// re-applying, and the rollback. Skipped when no Postgres binaries are installed.  Run: npm run test:db
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const MIG = join(HERE, '../../supabase/migrations/20261216000000_app_visitor_analytics.sql');
const ROLLBACK = join(HERE, '../../supabase/rollback/20261216000000_app_visitor_analytics.down.sql');
const DEFINER = join(HERE, '../../supabase/migrations/20261217000300_app_analytics_definer.sql');
const dirs = ['/opt/homebrew/opt/postgresql@17/bin', '/opt/homebrew/opt/postgresql@16/bin', '/usr/lib/postgresql/16/bin', '/usr/lib/postgresql/15/bin', ...String(process.env.PATH).split(':')];
const bin = dirs.find((d) => existsSync(join(d, 'initdb')) && existsSync(join(d, 'psql')) && existsSync(join(d, 'pg_ctl')));

const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
const VID = 'a'.repeat(32), VID2 = 'b'.repeat(32);

test('visitor analytics migration on a throwaway Postgres', { skip: bin ? false : 'no Postgres binaries installed' }, async () => {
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
           create table public.deployments (project_id uuid, subdomain varchar, status varchar, deployed_at timestamptz default now());
           create schema platform; create table platform.end_users (app_id text, id uuid default gen_random_uuid(), email text, created_at timestamptz default now());
           insert into public.projects values ('${P1}', 'owner1'), ('${P2}', 'owner2');
           insert into public.deployments (project_id, subdomain, status) values ('${P1}', 'app-one', 'active'), ('${P2}', 'app-two', 'active');
           insert into platform.end_users (app_id) values ('app-one'), ('app-one'), ('app-two');`);
        const up = psql(['-f', MIG]);
        assert.equal(up.status, 0, up.stderr);
        assert.equal(psql(['-f', MIG]).status, 0, 'the file re-applies');

        const view = (sub, vid) => q(`select public.vibebuild_record_app_view('${sub}', ${vid ? `'${vid}'` : 'null'})`);
        assert.equal(view('app-one', VID), 't');
        assert.equal(view('app-one', VID), 't'); // same visitor, same day: a page view, not a new visitor
        assert.equal(view('app-one', null), 't'); // old cached page without an id: a page view only
        assert.equal(view('app-one', 'NOT-HEX'), 't');
        assert.equal(view('nope', VID), 'f');
        assert.equal(view('app-two', VID), 't'); // same browser in another app
        assert.equal(q(`select pageviews || ',' || visitors || ',' || returning_visitors from public.vibebuild_app_traffic_daily where project_id = '${P1}'`), '4,1,0');
        const hashes = q(`select string_agg(visitor_hash, ',' order by project_id) from public.vibebuild_app_visitors`).split(',');
        assert.equal(hashes.length, 2);
        assert.notEqual(hashes[0], hashes[1], 'the same browser has unrelated hashes in different apps');
        assert.ok(!hashes.includes(VID), 'the raw id is never stored');

        // the visitor came yesterday too: today's first view counts as returning
        q(`delete from public.vibebuild_app_traffic_daily; update public.vibebuild_app_visitors set first_day = first_day - 1, last_day = last_day - 1`);
        view('app-one', VID); view('app-one', VID2); view('app-one', VID);
        assert.equal(q(`select pageviews || ',' || visitors || ',' || returning_visitors from public.vibebuild_app_traffic_daily where project_id = '${P1}'`), '3,2,1');

        const ev = (name) => q(`select public.vibebuild_record_app_event('app-one', '${name}')`);
        assert.equal(ev('signup_click'), 't'); assert.equal(ev('signup_click'), 't'); assert.equal(ev('share'), 't');
        assert.equal(ev('Bad Name'), 'f');
        for (let i = 0; i < 48; i++) ev(`e${i}`);
        assert.equal(ev('one_too_many'), 'f', 'at most 50 names per app per day');
        assert.equal(ev('share'), 't', 'a known name still counts past the cap');

        const a = JSON.parse(q(`select public.vibebuild_app_analytics('${P1}', 'owner1', 7)`));
        assert.deepEqual(a.totals, { pageviews: 3, visitors: 2, returning: 1, signups: 2 });
        assert.equal(a.series.visitors[0].value, 2);
        assert.equal(a.series.signups[0].value, 2);
        assert.deepEqual(a.events[0], { name: 'share', count: 2 });
        assert.equal(a.events.length, 10);
        assert.equal(q(`select public.vibebuild_app_analytics('${P1}', 'owner2', 7) is null`), 't', 'another creator gets nothing');

        assert.equal(q(`select has_function_privilege('anon', 'public.vibebuild_app_analytics(uuid, text, integer)', 'execute')`), 'f');
        assert.equal(q(`select has_function_privilege('authenticated', 'public.vibebuild_record_app_view(text, text)', 'execute')`), 'f');
        assert.equal(q(`select has_table_privilege('anon', 'public.vibebuild_app_visitors', 'select')`), 'f');
        assert.equal(q(`select has_function_privilege('service_role', 'public.vibebuild_record_app_event(text, text)', 'execute')`), 't');

        // Production calls it as service_role, which has no USAGE on schema platform (42501 before 20261217000300).
        q(`grant usage on schema public to service_role; grant select on all tables in schema public to service_role`);
        const asService = () => psql(['-c', `set role service_role; select (public.vibebuild_app_analytics('${P1}', 'owner1', 7)->'totals'->>'signups')`]);
        assert.notEqual(asService().status, 0, 'without the definer fix service_role cannot read platform');
        assert.equal(psql(['-f', DEFINER]).status, 0);
        const fixed = asService(); assert.equal(fixed.status, 0, fixed.stderr); assert.equal(fixed.stdout.trim().split('\n').pop(), '2');

        assert.equal(psql(['-f', ROLLBACK]).status, 0);
        assert.equal(q(`select count(*) from pg_class where relname like 'vibebuild_app_%'`), '0');
    } finally {
        run('pg_ctl', ['-D', join(dir, 'data'), '-m', 'immediate', 'stop']);
        rmSync(dir, { recursive: true, force: true });
    }
});
