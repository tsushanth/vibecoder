// Runs the growth migrations, views and backfill against a real (throwaway) Postgres. Skipped unless GROWTH_PG_TEST_URL is set:
//   npm run test:db        starts and removes a local cluster (scripts/test-db.sh)
//   CI                     GROWTH_PG_TEST_URL=postgres://postgres:postgres@localhost:5432/postgres node --test test/db   (service container)
// WARNING: the tests drop and recreate the public and auth schemas of that database.
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInternalMatcher } from '../../lib/internalAccounts.js';

const URL_ = process.env.GROWTH_PG_TEST_URL;
const skip = URL_ ? false : 'GROWTH_PG_TEST_URL is not set (run: npm run test:db)';
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '../../supabase');
const M1 = path.join(root, 'migrations/20261128000300_growth_signals.sql');
const M2 = path.join(root, 'migrations/20261128000400_growth_views.sql');
const BACKFILL = path.join(root, 'backfill/20261128_growth_internal_backfill.sql');
const PREVIEW = path.join(root, 'backfill/20261128_growth_internal_preview.sql');
const ROLLBACK1 = path.join(root, 'rollback/20261128000300_growth_signals.down.sql');
const ROLLBACK2 = path.join(root, 'rollback/20261128000400_growth_views.down.sql');
const VIEWS = ['vb_growth_users', 'vb_growth_projects', 'vb_growth_user_funnel', 'vb_growth_funnel_by_segment', 'vb_growth_activation_by_lang', 'vb_growth_build_success_by_prompt_lang', 'vb_growth_retention_cohorts'];

function psql(args, input) {
    const r = spawnSync('psql', [URL_, '-X', '-q', '-A', '-t', '-F', '|', '-v', 'ON_ERROR_STOP=1', ...args], { input, encoding: 'utf8' });
    return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}
const run = (sql) => { const r = psql(['-c', sql]); assert.ok(r.ok, r.err); return r.out; };
const file = (f) => { const r = psql(['-f', f]); assert.ok(r.ok, `${path.basename(f)}: ${r.err}`); return r.out; };
const rows = (sql) => run(sql).split('\n').filter(Boolean).map((l) => l.split('|'));
const denied = (role, sql) => { const r = psql(['-c', `set role ${role}; ${sql}`]); return !r.ok && /permission denied/.test(r.err); };

const uid = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const REAL = [1, 2, 3, 4, 5, 6];       // real people
const OWN = [11, 12, 13, 14, 15];      // internal by each allowlist kind
const LOOKALIKE = [21, 22, 23];        // would be flagged only by a too-short email_contains / a missing @ strip
const EMAILS = {
    1: 'alice@corp.example', // not internal: the allowlisted domain is staff.example
    2: 'latest.news@mail.example', 3: 'dave+test@mail.example', 4: 'carol@mail.example', 5: 'erin@mail.example', 6: 'frank@mail.example',
    11: 'staff.one@mail.example', 12: 'someone@staff.example', 13: 'bot.ci-account-marker.7@mail.example', 14: 'someone@Corp.Example', 15: 'x@mail.example',
    21: 'testing@mail.example', 22: 'contest@mail.example', 23: 'tester@notstaff.example',
};

before(() => {
    if (skip) return;
    file(path.join(here, 'base-schema.sql'));
});

test('migrations apply twice, de-duplicate milestone rows first, and create the once-only index', { skip }, () => {
    // The backend deployed before the migration: two first_project rows for one person, as a deleted-then-recreated project makes.
    run(`insert into public.app_events (user_id, event, created_at) values
         ('dupe', 'first_project', now() - interval '2 days'), ('dupe', 'first_project', now() - interval '1 day'),
         ('dupe', 'first_build_success', now() - interval '3 days'), ('dupe', 'first_build_success', now()),
         ('dupe', 'second_project', now()), ('other', 'first_project', now()), (null, 'first_project', now()), (null, 'first_project', now()),
         ('dupe', 'login', now()), ('dupe', 'login', now())`);
    file(M1); file(M1); file(M2); file(M2);
    assert.deepEqual(rows(`select event, count(*) from public.app_events where user_id = 'dupe' group by 1 order by 1`), [['first_build_success', '1'], ['first_project', '1'], ['login', '2'], ['second_project', '1']]);
    assert.equal(run(`select count(*) from public.app_events where user_id is null`), '2', 'rows without a person are left alone');
    assert.equal(run(`select count(*) from public.app_events where user_id = 'dupe' and event = 'first_project' and created_at < now() - interval '36 hours'`), '1', 'the earliest row is the one kept');
    const def = run(`select indexdef from pg_indexes where schemaname = 'public' and indexname = 'app_events_milestone_once'`);
    assert.match(def, /UNIQUE/);
    for (const e of ['first_project', 'second_project', 'first_build_success']) assert.ok(def.includes(`'${e}'`), `${e} is covered by the unique index`);
    const r = psql(['-c', `insert into public.app_events (user_id, event) values ('other', 'first_project')`]);
    assert.ok(!r.ok && /duplicate key/.test(r.err), 'a second milestone is refused');
    assert.equal(psql(['-c', `insert into public.app_events (user_id, event) values ('other', 'login'), ('other', 'login')`]).ok, true, 'other events may repeat');
    for (const [t, c] of [['users', 'locale'], ['users', 'ui_language'], ['users', 'country'], ['users', 'is_internal'], ['projects', 'locale'], ['projects', 'country'], ['projects', 'prompt_lang'], ['projects', 'prompt_script'], ['projects', 'growth_origin']]) {
        assert.equal(run(`select count(*) from information_schema.columns where table_schema = 'public' and table_name = '${t}' and column_name = '${c}'`), '1', `${t}.${c}`);
    }
});

test('the growth columns reject malformed values; the allowlist rejects short email_contains values', { skip }, () => {
    run(`insert into public.users (user_id) values ('chk')`);
    for (const bad of ["locale = 'english'", "country = 'USA'", "country = 'us'", "ui_language = 'x y'"]) assert.equal(psql(['-c', `update public.users set ${bad} where user_id = 'chk'`]).ok, false, bad);
    for (const good of ["locale = 'pt-BR'", "locale = 'zh-Hant-TW'", "country = 'BR'", "ui_language = 'zh-TW'"]) assert.equal(psql(['-c', `update public.users set ${good} where user_id = 'chk'`]).ok, true, good);
    for (const bad of ["'email_contains', 'test'", "'email_contains', '@abcde'", "'bogus', 'abcdefg'"]) assert.equal(psql(['-c', `insert into public.vibebuild_internal_accounts (kind, value) values (${bad})`]).ok, false, bad);
    assert.equal(psql(['-c', `insert into public.projects (creator_id, prompt_lang) values ('chk', 'hi-Latn'), ('chk', 'und'), ('chk', 'es')`]).ok, true);
    assert.equal(psql(['-c', `insert into public.projects (creator_id, prompt_lang) values ('chk', 'Spanish')`]).ok, false);
    run(`delete from public.users where user_id = 'chk'`);
});

test('growth_origin accepts generate / save / fork only, and the milestone filter counts ready generated projects only', { skip }, () => {
    run(`insert into public.users (user_id) values ('ms')`);
    assert.equal(psql(['-c', `insert into public.projects (creator_id, growth_origin) values ('ms', 'import')`]).ok, false);
    run(`insert into public.projects (creator_id, status, growth_origin, created_at) values
         ('ms', 'ready',    'generate', now() - interval '9 days'),   -- counts
         ('ms', 'ready',    null,       now() - interval '8 days'),   -- an older, unmarked row: counts
         ('ms', 'failed',   'generate', now() - interval '7 days'),   -- failed: does not
         ('ms', 'building', 'generate', now() - interval '6 days'),   -- still building: does not
         ('ms', 'ready',    'fork',     now() - interval '5 days'),   -- fork: does not
         ('ms', 'ready',    'save',     now() - interval '4 days')    -- saved or imported bundle: does not`);
    // the same predicate lib/growth.js readyMilestones sends through PostgREST
    assert.deepEqual(rows(`select growth_origin is null, extract(day from now() - created_at)::int from public.projects
        where creator_id = 'ms' and status = 'ready' and (growth_origin is null or growth_origin = 'generate') order by created_at`), [['f', '9'], ['t', '8']]);
    run(`delete from public.users where user_id = 'ms'`);
});

function seed() {
    run(`truncate public.users cascade; truncate auth.users; truncate public.app_events; truncate public.vibebuild_internal_accounts`);
    for (const n of [...REAL, ...OWN, ...LOOKALIKE]) {
        run(`insert into auth.users (id, email) values ('${uid(n)}', '${EMAILS[n]}');
             insert into public.users (user_id, email, created_at, platform) values ('${uid(n)}', null, now() - interval '20 days', 'android')`);
    }
    run(`update public.users set user_id = 'tg_555000' where user_id = '${uid(15)}'`); // a Telegram-style id, allowlisted by id
    run(`insert into public.vibebuild_internal_accounts (kind, value) values
         ('email', 'Staff.One@mail.example'), ('email_domain', '@staff.example'), ('email_domain', 'corp.example'),
         ('email_contains', 'ci-account-marker'), ('user_id', 'tg_555000')`);
}

test('backfill and live matcher flag exactly the same accounts; a leading @ and short substrings behave the same in both', { skip }, async () => {
    seed();
    // The preview lists who WOULD be flagged, before anything changes.
    const previewLines = file(PREVIEW).split('\n').filter((l) => l.split('|').length === 3 && l.split('|')[1].includes('@'));
    assert.equal(run(`select count(*) from public.users where is_internal`), '0', 'the preview changes nothing');
    const previewed = previewLines.map((l) => l.split('|')[1]).sort();
    file(BACKFILL); file(BACKFILL);
    const sqlFlagged = rows(`select user_id from public.users where is_internal order by 1`).map((r) => r[0]).sort();

    const tableRows = rows(`select kind, value from public.vibebuild_internal_accounts`).map(([kind, value]) => ({ kind, value }));
    const matcher = createInternalMatcher({ env: {}, getClient: () => ({ from: () => ({ select: () => ({ limit: async () => ({ data: tableRows, error: null }) }) }) }) });
    const jsFlagged = [];
    for (const [user_id, email] of rows(`select u.user_id, lower(coalesce(a.email, '')) from public.users u left join auth.users a on a.id::text = u.user_id order by 1`)) {
        if (await matcher.isInternal({ userId: user_id, email })) jsFlagged.push(user_id);
    }
    assert.deepEqual(sqlFlagged, jsFlagged.sort(), 'SQL backfill and JS matcher agree');
    // 11 exact email, 12 and 14 by domain (with and without a leading @ in the stored value, any case), 13 by a 17-character
    // substring, tg_555000 by id, 1 by the corp.example domain row.
    assert.deepEqual(sqlFlagged, [uid(1), uid(11), uid(12), uid(13), uid(14), 'tg_555000'].sort());
    for (const n of [2, 3, 4, 5, 6, 21, 22, 23]) assert.ok(!sqlFlagged.includes(uid(n)), `${EMAILS[n]} is a real person`);
    assert.equal(previewed.length, 5, 'the preview shows the five accounts that have an address (the Telegram id has none)');
    assert.ok(!previewed.some((e) => /latest\.news|dave\+test|testing@|contest@|tester@/.test(e)), 'and none of the look-alikes');
});

test('every view leaves out internal accounts, and the segment labels are honest', { skip }, () => {
    // flagged by the previous test; build activity for real and internal people alike
    const real = uid(2), real2 = uid(3), noProj = uid(4), own = uid(11);
    run(`insert into public.projects (creator_id, created_at, status, prompt_lang, prompt_script) values
         ('${real}',  now() - interval '19 days', 'ready',  'es',   'latin'),
         ('${real}',  now() - interval '15 days', 'failed', 'es',   'latin'),
         ('${real2}', now() - interval '19 days', 'ready',  null,   null),
         ('${own}',   now() - interval '19 days', 'ready',  'zz',   'latin'),
         ('${own}',   now() - interval '18 days', 'failed', 'zz',   'latin'),
         ('tg_555000', now() - interval '19 days', 'ready', 'ar',   'arabic')`);
    run(`insert into public.app_events (user_id, event, created_at) values ('${real}', 'app_open', now() - interval '10 days'), ('${own}', 'app_open', now() - interval '10 days')`);
    run(`update public.users set locale = 'es-MX', country = 'MX' where user_id in ('${real}', '${own}')`);
    const realCount = Number(run(`select count(*) from public.users where not is_internal`));
    const internalIds = rows(`select user_id from public.users where is_internal`).map((r) => r[0]);
    assert.ok(internalIds.length === 6 && realCount === 8);

    for (const v of ['vb_growth_users', 'vb_growth_projects']) {
        const col = v === 'vb_growth_users' ? 'user_id' : 'creator_id';
        assert.equal(run(`select count(*) from public.${v} where ${col} in (${internalIds.map((i) => `'${i}'`).join(',')})`), '0', v);
    }
    assert.equal(run(`select count(*) from public.vb_growth_users`), String(realCount));
    assert.equal(run(`select count(*) from public.vb_growth_user_funnel`), String(realCount));
    assert.equal(run(`select count(*) from public.vb_growth_user_funnel where user_id in (${internalIds.map((i) => `'${i}'`).join(',')})`), '0');
    // every dimension's signups add up to the real people only
    for (const d of ['country', 'locale', 'locale_lang', 'locale_region', 'ui_lang', 'prompt_lang', 'prompt_script', 'platform']) {
        assert.equal(run(`select sum(signups) from public.vb_growth_funnel_by_segment where dimension = '${d}'`), String(realCount), d);
    }
    assert.equal(run(`select count(*) from public.vb_growth_funnel_by_segment where segment = 'zz' or segment = 'ar'`), '0', 'internal accounts languages never show up');
    assert.deepEqual(rows(`select ready, failed from public.vb_growth_build_success_by_prompt_lang where prompt_lang = 'es'`), [['1', '1']]);
    assert.equal(run(`select count(*) from public.vb_growth_build_success_by_prompt_lang where prompt_lang in ('zz', 'ar')`), '0');
    assert.equal(run(`select sum(cohort_size) from public.vb_growth_retention_cohorts where basis = 'all'`), String(realCount));
    assert.equal(run(`select sum(signups) from public.vb_growth_activation_by_lang where dimension = 'country'`), String(realCount));
    // labels: a person with a project and no tag is 'unknown'; a person with no project is 'no_project'
    assert.deepEqual(rows(`select segment, signups from public.vb_growth_funnel_by_segment where dimension = 'prompt_lang' order by segment`), [['es', '1'], ['no_project', '6'], ['unknown', '1']]);
    assert.deepEqual(rows(`select segment, signups from public.vb_growth_funnel_by_segment where dimension = 'prompt_script' and segment in ('unknown', 'no_project') order by segment`), [['no_project', '6'], ['unknown', '1']]);
    assert.equal(run(`select count(*) from public.vb_growth_retention_cohorts where basis = 'prompt_lang' and lang = 'unknown'`) > '0', true);
    assert.ok(noProj);
});

test('migration 400 refuses a server older than PostgreSQL 15 with a clear message, and runs on this one', { skip }, () => {
    const text = readFileSync(M2, 'utf8');
    assert.match(text, /server_version_num[^;]*< ?150000/, 'the guard checks for 15');
    // Run the same file with the threshold raised above this server's version: it must stop with the explanation, before any view is touched.
    const r = psql(['-c', `select 1`]);
    assert.ok(r.ok);
    const tooNew = text.replaceAll('150000', '9990000');
    const out = psql(['-f', '-'], tooNew);
    assert.equal(out.ok, false);
    assert.match(out.err, /PostgreSQL 15 or newer/);
    assert.match(out.err, /select version\(\)/);
    assert.ok(!/syntax error|does not exist|unrecognized parameter/i.test(out.err), 'a clear message, not a cryptic one');
    assert.match(run(`select current_setting('server_version_num')::int >= 150000`), /^t$/);
});

test('every view is security_invoker, and the browser roles cannot read any view or the allowlist', { skip }, () => {
    for (const v of VIEWS) {
        assert.match(run(`select reloptions::text from pg_class where relname = '${v}' and relnamespace = 'public'::regnamespace`), /security_invoker=true/, v);
        for (const role of ['anon', 'authenticated']) assert.ok(denied(role, `select 1 from public.${v} limit 1`), `${role} must not read ${v}`);
    }
    for (const role of ['anon', 'authenticated']) {
        assert.ok(denied(role, 'select 1 from public.vibebuild_internal_accounts limit 1'), `${role} must not read the allowlist`);
    }
    assert.equal(psql(['-c', 'set role service_role; select 1 from public.vb_growth_users limit 1']).ok, true, 'the service role still reads the views');
});

test('the rollbacks run in order, and the migrations can be applied again afterwards', { skip }, () => {
    file(ROLLBACK2); file(ROLLBACK1); file(ROLLBACK2); file(ROLLBACK1);
    assert.equal(run(`select count(*) from pg_class where relname like 'vb_growth_%'`), '0');
    assert.equal(run(`select count(*) from information_schema.columns where table_schema = 'public' and column_name in ('is_internal', 'prompt_lang', 'ui_language')`), '0');
    file(M1); file(M2);
    assert.equal(run(`select count(*) from pg_class where relname like 'vb_growth_%'`), '7');
});
