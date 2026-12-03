// Claims linter: public text must not say things the product does not do.
//
// The rules below are claims that were removed because they were not true (web/claims-allowlist.json lists the few places that may
// still contain a match, each with a reason). The scan covers the web app source (pages, components, every language's message files),
// web/public, the Android strings of every language, the repository README, docs, and the Telegram, SMS and deploy-server text.
//
// How matching works: each file is normalised first (Unicode compatibility forms, so non-breaking spaces, non-breaking hyphens and
// full-width digits count as their plain forms; HTML entities for spaces; string joins like "a " + "b"; every run of whitespace,
// including line breaks inside wrapped JSX, becomes one space), then searched case-insensitively. A match is skipped when the same
// sentence negates it ("There is no iOS app") or is about another product (Bolt, Lovable and so on), because those are honest statements.
//
// A new match fails this test: fix the text, or, when the match is true or unreachable, add an allowlist entry with a reason. Allowlist
// entries name one exact file (no wildcards) and should carry a `match` substring. An entry that matches nothing any more also fails.
//
// Where it runs: `cd web && npm test` (the glob in package.json picks this file up), or `node --test web/src/lib/claims.test.mts` from the
// repository root. The Node 20 base image of web/Dockerfile cannot run .mts tests, and the repository has no CI, so this is a development-time
// check only: run it before pushing.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const WEB = new URL('../../', import.meta.url).pathname; // web/
const REPO = join(WEB, '..');

type Rule = { id: string; why: string; re: RegExp; keepNegated?: boolean };

const R = (id: string, why: string, re: RegExp, keepNegated = false): Rule => ({ id, why, re, keepNegated });

export const RULES: Rule[] = [
  R('five-phase-pipeline', 'There is one generation pass, automatic checks and a repair pass; there is no 5-phase pipeline.',
    /\b(?:5|five)[- ](?:phase|step|stage)s?\b|multi-phase|multi-pass|five distinct phases|\b5 (?:phases|stages)\b/i),
  R('ai-pipeline', 'Do not describe the build as a "pipeline" (it implies the phases above).',
    /\bAI[- ](?:powered )?pipeline\b|\bpipeline\b.{0,40}\b(?:validat|polish|verif)/i),
  R('thousands', 'The public Explore list holds dozens of apps, not hundreds or thousands.',
    /\b(?:thousands|hundreds|millions) of (?:apps|creators|users|projects|builders|developers|people)\b|\b(?:built|created) (?:thousands|hundreds)\b|\b(?:1000s|100s)\b of (?:apps|users)|\b\d{1,3}(?:,\d{3})+\+? (?:apps|users|creators)\b/i),
  R('user-built-examples', 'Do not present examples as apps real users built, or users as power users, unless that is checked.',
    /\b(?:real|real-world) (?:apps?|examples?)\b.{0,40}\bbuilt by\b|\bpower users?\b|\bbuilt by (?:VibeBuild )?users\b.{0,30}\b(?:showcase|in under)/i),
  R('ios-app', 'There is no iOS app.', /\bios\b|\bApp Store\b|\biPhone app\b|\bnative apps?\b/i),
  R('github', 'GitHub import and export exist only on the server; no client offers them.',
    /\b(?:export|push|sync|connect|import)\w*\s+(?:it |your (?:app|project|code) )?(?:to|from|with)\s+GitHub\b|\bGitHub\s+(?:export|import|sync|integration)\b/i),
  R('read-source', 'There is no code view; users cannot read or edit the code in any client.',
    /\b(?:read|view|see|inspect|browse)(?:ing)?\s+(?:the |your |its |generated |AI-generated )+(?:source|code)\b|\bread source\b|\bsource code\b/i),
  R('priority', 'Nothing in the build path prioritises anyone.',
    /\bpriority (?:queue|generation|access|builds?|support)\b|skip the queue|front of the queue|\bpriorit\w+ (?:queue|generation)\b/i),
  R('price', 'VibeBuild is free for now; price strings are only allowed behind the all-free switch.',
    /\$\d+(?:\.\d\d)?\s*(?:\/|a |per )?\s*(?:month|mo|year|yr)\b|\$9\.99/i, true),
  R('unlimited', 'Fair-use caps apply (30 builds a day, 50 tweaks a project).',
    /\bunlimited (?:\w+ ){0,2}(?:generations|builds|apps|projects|tweaks|usage|changes|edits)\b/i),
  R('production-ready', 'Output is checked for crashes only; it is not a production guarantee.',
    /\bproduction[- ](?:ready|quality|grade)\b|\benterprise[- ]grade\b/i),
  R('sync', 'Projects belong to the account; there is no device sync feature to promise.',
    /\bsync(?:s|ed)? across (?:all )?(?:your )?devices\b/i),
  // The same claims in the other UI languages (the message files and the Android strings of each language).
  R('thousands-i18n', 'Thousands of apps/creators, in another language.',
    /\bTausende\b|\bmiles de (?:apps|aplicaciones|creadores|usuarios)\b|\bdes milliers d['’]\w+|\bmigliaia di\b|\bmilhares de\b|数千|數千|成千上万|수천|हज़ारों|हजारों/i),
  R('five-phase-i18n', 'A 5-phase pipeline, in another language.',
    /\b5[- ]Phasen\b|\bfünf Phasen\b|\b(?:5|cinco) fases\b|\b(?:5|cinq) phases\b|\b(?:5|cinque) fasi\b|5段階|5つのフェーズ|5フェーズ|5단계|[5五]阶段|[5五]個階段|五階段|[5५] चरण|पाँच चरण/i),
  R('priority-i18n', 'A priority queue, in another language.',
    /bevorzugte Warteschlange|Prioritäts-?(?:warteschlange|zugang)|\bcola prioritaria\b|\bfile prioritaire\b|\bpassent en priorité\b|\bcoda prioritaria\b|\bfila prioritária\b|優先キュー|우선 대기열|优先队列|優先排隊|優先隊列|優先佇列|प्राथमिकता कतार/i),
];

const COMPETITORS = /\b(?:Bolt|Lovable|Replit|FlutterFlow|Cursor|Base44|Bubble|Softr|Adalo|Thunkable|Glide|Wix|Webflow)\b/;
const NEGATION = /\b(?:no|not|never|without|nor|cannot)\b|n['’]t\b/i;

type Hit = { rule: string; file: string; line: number; text: string };
type Allow = { rule: string; file: string; match?: string; reason: string };

/** The text with equivalent spellings folded together, and for each position its offset in the original. */
export function normalise(text: string): { norm: string; at: number[] } {
  const blank = (m: string) => ' '.repeat(m.length);
  const src = text
    .replace(/&nbsp;|&#160;|&#xa0;|&ensp;|&emsp;|&thinsp;/gi, blank)
    .replace(/["'`]\s*\+\s*["'`]/g, blank)           // "a " + "b"
    .replace(/\{\s*(['"])\s*\1\s*\}/g, blank);       // JSX {' '}
  let norm = '';
  const at: number[] = [];
  for (let i = 0; i < src.length; i++) {
    let c = src[i].normalize('NFKC');
    c = c.replace(/\s/g, ' ').replace(/[‐-―−­]/g, '-');
    for (const ch of c) {
      if (ch === ' ' && (norm.endsWith(' ') || norm === '')) continue;
      norm += ch; at.push(i);
    }
  }
  return { norm, at };
}

const sentenceBounds = (norm: string, idx: number, len: number): [number, number] => {
  const before = norm.slice(Math.max(0, idx - 160), idx);
  const cut = Math.max(before.lastIndexOf('. '), before.lastIndexOf('! '), before.lastIndexOf('? '), before.lastIndexOf('.” '));
  const start = cut >= 0 ? idx - before.length + cut + 2 : Math.max(0, idx - 160);
  const after = norm.slice(idx + len, idx + len + 160);
  const m = after.search(/[.!?](?: |$)/);
  const end = m >= 0 ? idx + len + m : idx + len + after.length;
  return [start, end];
};

export function scanText(file: string, text: string, rules: Rule[] = RULES): Hit[] {
  const { norm, at } = normalise(text);
  const lines = text.split('\n');
  const lineStart: number[] = []; let o = 0;
  for (const l of lines) { lineStart.push(o); o += l.length + 1; }
  const hits: Hit[] = [];
  for (const r of rules) {
    const re = new RegExp(r.re.source, r.re.flags.includes('g') ? r.re.flags : r.re.flags + 'g');
    for (const m of norm.matchAll(re)) {
      const idx = m.index ?? 0;
      const [s, e] = sentenceBounds(norm, idx, m[0].length);
      if (!r.keepNegated && NEGATION.test(norm.slice(s, idx))) continue; // "There is no iOS app": an honest statement
      if (COMPETITORS.test(norm.slice(s, e))) continue;                    // about another product, not a VibeBuild claim
      const orig = at[idx] ?? 0;
      let li = 0; while (li + 1 < lineStart.length && lineStart[li + 1] <= orig) li++;
      hits.push({ rule: r.id, file, line: li + 1, text: lines[li].trim() });
    }
  }
  return hits;
}

// Dormant Pro upsell text (shown only when Monetization.ALL_FREE is false) exists in every Android language. The English file is scanned for
// everything and its few matches are allowlisted; the translated files are scanned for everything except those dormant-text rules.
const ANDROID_TRANSLATED_SKIP = new Set(['priority', 'priority-i18n', 'unlimited', 'price']);

const SCAN_ROOTS: { dir: string; exts: RegExp; shallow?: boolean }[] = [
  { dir: join(WEB, 'src'), exts: /\.(?:tsx?|json)$/ },
  { dir: join(WEB, 'public'), exts: /\.(?:txt|md|webmanifest|xml)$/ },
  { dir: join(REPO, 'android/app/src/main/res'), exts: /^strings\.xml$/ },
  { dir: REPO, exts: /^README\.md$/, shallow: true },
  { dir: join(REPO, 'docs'), exts: /\.md$/ },
  { dir: join(REPO, 'backend/lib/telegram'), exts: /\.js$/ },
  { dir: join(REPO, 'sms-bot'), exts: /\.js$/ },
  { dir: join(REPO, 'deploy-server'), exts: /\.js$/, shallow: true },
];
const SKIP = /\.test\.[mc]?[jt]sx?$|[\\/]test[\\/]|[\\/]superpowers[\\/]|[\\/]node_modules[\\/]|[\\/]\.next[\\/]/;

function walk(dir: string, exts: RegExp, shallow: boolean, out: string[]) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (SKIP.test(p)) continue;
    if (statSync(p).isDirectory()) { if (!shallow) walk(p, exts, shallow, out); }
    else if (exts.test(name)) out.push(p);
  }
}

function scanTree(): Hit[] {
  const files: string[] = [];
  for (const r of SCAN_ROOTS) walk(r.dir, r.exts, !!r.shallow, files);
  const hits: Hit[] = [];
  for (const f of files) {
    const rel = relative(REPO, f).split(sep).join('/');
    const translatedAndroid = /^android\/.*\/values-[^/]+\/strings\.xml$/.test(rel);
    const rules = translatedAndroid ? RULES.filter((r) => !ANDROID_TRANSLATED_SKIP.has(r.id)) : RULES;
    hits.push(...scanText(rel, readFileSync(f, 'utf8'), rules));
  }
  return hits;
}

function loadAllow(): Allow[] {
  return (JSON.parse(readFileSync(join(WEB, 'claims-allowlist.json'), 'utf8')) as { allow: Allow[] }).allow;
}

const covers = (a: Allow, h: Hit) => a.rule === h.rule && a.file === h.file && (!a.match || h.text.includes(a.match));

test('the rules catch the claims that were removed', () => {
  const bad: Record<string, string[]> = {
    'five-phase-pipeline': ['VibeBuild uses a 5-phase pipeline', 'our multi-phase AI pipeline', 'goes through five distinct phases', 'a 5‑phase pipeline', 'a 5–phase pipeline', 'a ５-phase pipeline'],
    'ai-pipeline': ['AI-Powered Pipeline', 'Our AI pipeline builds, validates, and polishes your app.'],
    thousands: ['showcases thousands of apps built by users', 'Join thousands of creators', 'Join thousands\n   of creators', 'thousands of apps', 'thousands  of  apps', 'hundreds of apps', '10,000 apps', 'Hundreds of Users', 'built hundreds'],
    'user-built-examples': ['five real apps built by VibeBuild users that showcase it', 'tips from power users'],
    'ios-app': ['native apps on iOS and Android', 'Native apps for everyone', 'Now available on Web, iOS & Android', 'download on the App Store', 'available on ios', 'IOS support', 'the app store'],
    github: ['export to GitHub or an Android APK', 'GitHub export is on the way'],
    'read-source': ['read source', 'see the generated code next to the preview'],
    priority: ['Pro gets a priority queue', 'Priority generation queue', 'go to the front of the queue'],
    price: ['Pro ($9.99 a month)', '$9.99/mo'],
    unlimited: ['Unlimited generations and tweaks', 'unlimited AI generations'],
    'production-ready': ['you get a production-ready application', 'Enterprise-grade apps'],
    sync: ['Your projects sync across all devices.'],
    'thousands-i18n': ['Tausende von Apps', 'miles de apps', 'des milliers d’apps', '数千个应用', '수천 개의 앱', 'migliaia di app', 'milhares de apps'],
    'five-phase-i18n': ['5-Phasen-Pipeline', 'cinco fases', 'pipeline en 5 phases', '5段階のパイプライン', '5단계 파이프라인', '5阶段流程'],
    'priority-i18n': ['Bevorzugte Warteschlange', 'Cola prioritaria', 'File prioritaire', '優先キュー', '优先队列'],
  };
  for (const r of RULES) {
    const samples = bad[r.id];
    assert.ok(samples && samples.length > 0, `no sample for rule ${r.id}`);
    for (const s of samples) assert.ok(scanText('x', s, [r]).length >= 1, `${r.id} should flag: ${JSON.stringify(s)}`);
  }
});

test('a claim wrapped across lines or joined from strings is still found, on the line where it starts', () => {
  const jsx = '<p>\n  Join thousands of\n  creators building apps\n</p>';
  const h = scanText('x', jsx);
  assert.equal(h.length, 1); assert.equal(h[0].rule, 'thousands'); assert.equal(h[0].line, 2);
  assert.equal(scanText('x', "const a = 'Available on ' + 'iOS and Android';").length, 1);
  assert.equal(scanText('x', "<p>native{' '}\napps</p>").length, 1);
});

test('the rules leave the corrected wording, honest negations and other products alone', () => {
  const ok = [
    'VibeBuild works in your browser at vibebuild.cc and as an Android app on Google Play.',
    'An AI model writes the whole app in one generation pass, then VibeBuild checks the result and adds a repair pass.',
    'VibeBuild does not have a code editor. You change your app by describing the change in the chat.',
    'Fair-use limits (currently 30 builds a day and 50 changes per project) give everyone a turn.',
    'Priority labels and local storage persistence',
    'Export Android app',
    'Browse apps that people described in plain words and VibeBuild built.',
    'There is no iOS app.',
    'VibeBuild is not available on iOS.',
    'It is not a 5-phase pipeline.',
    'There is no GitHub export.',
    'Bolt offers unlimited builds on some plans and Replit has an iOS app.',
    'Lovable can sync with GitHub and costs $25/month.',
    'Replit builds native apps.',
    'There is no published iOS client.',
  ];
  for (const s of ok) assert.deepEqual(scanText('x', s), [], s);
});

test('a negation in one sentence does not excuse a claim in the next', () => {
  assert.equal(scanText('x', 'There is no editor. VibeBuild runs on iOS.').length, 1);
});

test('every banned claim in the scanned files is either gone or allowlisted with a reason', () => {
  const allow = loadAllow();
  for (const a of allow) {
    assert.ok(RULES.some((r) => r.id === a.rule), `allowlist names an unknown rule: ${a.rule}`);
    assert.ok(typeof a.reason === 'string' && a.reason.trim().length >= 25, `allowlist entry needs a real reason: ${a.rule} ${a.file}`);
    assert.ok(!a.file.includes('*'), `allowlist entries name one exact file, no wildcards: ${a.file}`);
    assert.ok(existsSync(join(REPO, a.file)), `allowlist names a file that does not exist: ${a.file}`);
  }
  const loose = scanTree().filter((h) => !allow.some((a) => covers(a, h)));
  assert.deepEqual(
    loose.map((h) => `${h.file}:${h.line} [${h.rule}] ${h.text.slice(0, 160)}`),
    [],
    'Banned claim found. Fix the text (see RULES for why), or add a reason in web/claims-allowlist.json if it is true or unreachable.',
  );
});

test('no allowlist entry is stale', () => {
  const hits = scanTree();
  const stale = loadAllow().filter((a) => !hits.some((h) => covers(a, h))).map((a) => `${a.rule} ${a.file}${a.match ? ` "${a.match}"` : ''}`);
  assert.deepEqual(stale, [], 'These allowlist entries match nothing any more: delete them.');
});

test('every allowlist entry names a substring of the line it covers (nothing silences a whole file)', () => {
  const broad = loadAllow().filter((a) => !a.match || a.match.trim().length < 3).map((a) => `${a.rule} ${a.file}`);
  assert.deepEqual(broad, [], 'Give every allowlist entry a `match` substring of the line it allows.');
});
