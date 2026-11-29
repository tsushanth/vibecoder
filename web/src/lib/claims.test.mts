// Claims linter: public text must not say things the product does not do.
//
// The rules below are claims that were removed because they were not true (see web/claims-allowlist.json for the few places that may
// still contain a match, each with a reason). The scan covers the web app source (pages, components, English and translated message files),
// web/public (llms.txt and the rest), the English Android strings and the repository README. A new match fails this test; fix the text, or, when the match is
// true or unreachable, add an allowlist entry with a reason. An allowlist entry that no longer matches anything also fails, so the list
// cannot fill up with leftovers.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const WEB = new URL('../../', import.meta.url).pathname; // web/
const REPO = join(WEB, '..');

type Rule = { id: string; why: string; re: RegExp };

export const RULES: Rule[] = [
  { id: 'five-phase-pipeline', why: 'There is one model call, automatic checks and at most one repair call; there is no 5-phase pipeline.', re: /\b(?:5|five)[- ](?:phase|step|stage)|multi-phase|multi-pass|five distinct phases/i },
  { id: 'ai-pipeline', why: 'Do not describe the build as a "pipeline" (it implies the phases above).', re: /\bAI[- ](?:powered )?pipeline\b|\bpipeline\b.{0,40}\b(?:validat|polish|verif)/i },
  { id: 'thousands', why: 'The public Explore list holds dozens of apps, not thousands.', re: /\b(?:thousands|millions) of (?:apps|creators|users|projects|builders|developers)\b|built thousands|\bthousands of creators/i },
  { id: 'ios-app', why: 'There is no iOS app.', re: /\biOS\b|\bApp Store\b|\biPhone app\b|\bnative apps?\b/ },
  { id: 'github', why: 'GitHub import and export exist only on the server; no client offers them.', re: /\b(?:export|push|sync|connect|import)\w*\s+(?:it |your (?:app|project|code) )?(?:to|from|with)\s+GitHub\b|\bGitHub\s+(?:export|import|sync|integration)\b/i },
  { id: 'read-source', why: 'There is no code view; users cannot read or edit the code in any client.', re: /\b(?:read|view|see|inspect|browse)(?:ing)?\s+(?:the |your |its |generated |AI-generated )+(?:source|code)\b|\bread source\b|\bsource code\b/i },
  { id: 'priority', why: 'Nothing in the build path prioritises anyone.', re: /\bpriority (?:queue|generation|access|builds?|support)\b|skip the queue|front of the queue|\bpriority builds?\b|\bpriorit\w+ (?:queue|generation)\b/i },
  { id: 'price', why: 'VibeBuild is free for now; price strings are only allowed behind the all-free switch.', re: /\$\d+(?:\.\d\d)?\s*(?:\/|a |per )?\s*(?:month|mo|year|yr)\b|\$9\.99/i },
  { id: 'unlimited', why: 'Fair-use caps apply (30 builds a day, 50 tweaks a project).', re: /\bunlimited (?:generations|builds|apps|projects|tweaks|usage)\b/i },
  { id: 'production-ready', why: 'Output is checked for crashes only; it is not a production guarantee.', re: /\bproduction[- ](?:ready|quality|grade)\b/i },
  { id: 'sync', why: 'Projects belong to the account; there is no device sync feature to promise.', re: /\bsync(?:s|ed)? across (?:all )?(?:your )?devices\b/i },
];

type Hit = { rule: string; file: string; line: number; text: string };
type Allow = { rule: string; file: string; match?: string; reason: string };

const SCAN_ROOTS: { dir: string; exts: RegExp; skip?: RegExp; shallow?: boolean }[] = [
  { dir: join(WEB, 'src'), exts: /\.(?:tsx?|json)$/, skip: /\.test\.mts$|\.test\.ts$/ },
  { dir: join(WEB, 'public'), exts: /\.(?:txt|md|webmanifest|xml)$/ },
  { dir: join(REPO, 'android/app/src/main/res/values'), exts: /^strings\.xml$/ },
  { dir: REPO, exts: /^README\.md$/, shallow: true },
];

function walk(dir: string, exts: RegExp, skip: RegExp | undefined, out: string[], shallow = false) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.next') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (!shallow) walk(p, exts, skip, out); }
    else if (exts.test(name) && !(skip && skip.test(name))) out.push(p);
  }
}

export function scanText(file: string, text: string, rules: Rule[] = RULES): Hit[] {
  const hits: Hit[] = [];
  text.split('\n').forEach((line, i) => {
    for (const r of rules) if (r.re.test(line)) hits.push({ rule: r.id, file, line: i + 1, text: line.trim() });
  });
  return hits;
}

function scanTree(): Hit[] {
  const files: string[] = [];
  for (const r of SCAN_ROOTS) walk(r.dir, r.exts, r.skip, files, r.shallow);
  const hits: Hit[] = [];
  for (const f of files) hits.push(...scanText(relative(REPO, f).split(sep).join('/'), readFileSync(f, 'utf8')));
  return hits;
}

function loadAllow(): Allow[] {
  const raw = JSON.parse(readFileSync(join(WEB, 'claims-allowlist.json'), 'utf8')) as { allow: Allow[] };
  return raw.allow;
}

function globToRe(glob: string): RegExp {
  return new RegExp('^' + glob.replace(/[.+^${}()|\\[\]]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*') + '$');
}

const covers = (a: Allow, h: Hit) => a.rule === h.rule && globToRe(a.file).test(h.file) && (!a.match || h.text.includes(a.match));

test('the rules catch the claims that were removed', () => {
  const bad: Record<string, string[]> = {
    'five-phase-pipeline': ['VibeBuild uses a 5-phase pipeline', 'our multi-phase AI pipeline', 'goes through five distinct phases'],
    'ai-pipeline': ['AI-Powered Pipeline', 'Our AI pipeline builds, validates, and polishes your app.'],
    thousands: ['showcases thousands of apps built by users', 'Join thousands of creators'],
    'ios-app': ['native apps on iOS and Android', 'Now available on Web, iOS & Android', 'download on the App Store'],
    github: ['export to GitHub or an Android APK', 'GitHub export is on the way'],
    'read-source': ['read source', 'see the generated code next to the preview'],
    priority: ['Pro gets a priority queue', 'Priority generation queue', 'go to the front of the queue'],
    price: ['Pro ($9.99 a month)', '$9.99/mo'],
    unlimited: ['Unlimited generations and tweaks'],
    'production-ready': ['you get a production-ready application'],
    sync: ['Your projects sync across all devices.'],
  };
  for (const r of RULES) {
    const samples = bad[r.id];
    assert.ok(samples && samples.length > 0, `no sample for rule ${r.id}`);
    for (const s of samples) assert.ok(scanText('x', s, [r]).length === 1, `${r.id} should flag: ${s}`);
  }
});

test('the rules leave the corrected wording alone', () => {
  const ok = [
    'VibeBuild works in your browser at vibebuild.cc and as an Android app on Google Play.',
    'An AI model writes the whole app, then VibeBuild checks the result and makes one repair attempt.',
    'VibeBuild does not have a code editor. You change your app by describing the change in the chat.',
    'Fair-use limits (currently 30 builds a day and 50 changes per project) give everyone a turn.',
    'Priority labels and local storage persistence',
    'Export Android app',
    'Browse apps that people described in plain words and VibeBuild built.',
  ];
  for (const s of ok) assert.deepEqual(scanText('x', s), [], s);
});

test('every banned claim in the web source, public files and English Android strings is either gone or allowlisted with a reason', () => {
  const allow = loadAllow();
  for (const a of allow) {
    assert.ok(RULES.some((r) => r.id === a.rule), `allowlist names an unknown rule: ${a.rule}`);
    assert.ok(typeof a.reason === 'string' && a.reason.trim().length >= 15, `allowlist entry needs a reason: ${a.rule} ${a.file}`);
  }
  const hits = scanTree();
  const loose = hits.filter((h) => !allow.some((a) => covers(a, h)));
  assert.deepEqual(
    loose.map((h) => `${h.file}:${h.line} [${h.rule}] ${h.text.slice(0, 160)}`),
    [],
    'Banned claim found. Fix the text (see RULES for why), or add a reason in web/claims-allowlist.json if it is true or unreachable.',
  );
});

test('no allowlist entry is stale', () => {
  const allow = loadAllow();
  const hits = scanTree();
  const stale = allow.filter((a) => !hits.some((h) => covers(a, h))).map((a) => `${a.rule} ${a.file}${a.match ? ` "${a.match}"` : ''}`);
  assert.deepEqual(stale, [], 'These allowlist entries match nothing any more: delete them.');
});
