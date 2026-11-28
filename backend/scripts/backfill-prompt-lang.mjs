// One-shot backfill: tags existing projects with the language and script of their prompt (projects.prompt_lang / prompt_script),
// using the same local detector the API uses (lib/promptLanguage.js), so old and new rows agree. No model or API call, and the
// prompt text is read in memory only: it is never printed, logged or written anywhere. Output is counts per language and script.
//
// Run from the backend/ directory, after the growth migration (20261128000000_growth_signals.sql) is applied:
//   node scripts/backfill-prompt-lang.mjs                 # dry run: counts only, writes nothing
//   node scripts/backfill-prompt-lang.mjs --apply         # write the tags
//   node scripts/backfill-prompt-lang.mjs --apply --limit 500
//
// Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the environment (the service role: projects is not readable with the anon key).
// Idempotent and additive: only rows where prompt_lang IS NULL are touched, and only the two tag columns are written.
// Rollback: update public.projects set prompt_lang = null, prompt_script = null;
import 'dotenv/config';
import { createClient } from '@supabase/supabase-js';
import { promptTags } from '../lib/promptLanguage.js';

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const limitFlag = args.indexOf('--limit');
const LIMIT = limitFlag >= 0 ? parseInt(args[limitFlag + 1], 10) : Infinity;
const PAGE = 200;

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) { console.error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required'); process.exit(1); }
const db = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });

const byLang = new Map();
const byScript = new Map();
let seen = 0, written = 0, failed = 0;
const bump = (m, k) => m.set(k, (m.get(k) || 0) + 1);

// Page by id so a run that is stopped and restarted continues where untagged rows remain.
let lastId = '00000000-0000-0000-0000-000000000000';
while (seen < LIMIT) {
    const { data, error } = await db.from('projects').select('id, initial_prompt').is('prompt_lang', null).gt('id', lastId).order('id').limit(Math.min(PAGE, LIMIT - seen));
    if (error) { console.error(`read failed code=${error.code || 'none'} (is the migration applied?)`); process.exit(1); }
    if (!data?.length) break;
    for (const row of data) {
        lastId = row.id; seen++;
        const tags = promptTags(row.initial_prompt);
        bump(byLang, tags.prompt_lang); bump(byScript, tags.prompt_script);
        if (!APPLY) continue;
        const { error: e } = await db.from('projects').update(tags).eq('id', row.id).is('prompt_lang', null);
        if (e) failed++; else written++;
    }
}
const table = (m) => Object.fromEntries([...m.entries()].sort((a, b) => b[1] - a[1]));
console.log(JSON.stringify({ mode: APPLY ? 'apply' : 'dry-run', projects_seen: seen, written, failed, by_lang: table(byLang), by_script: table(byScript) }, null, 2));
