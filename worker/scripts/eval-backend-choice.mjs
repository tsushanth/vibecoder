#!/usr/bin/env node
// Before/after evaluation of the backend choice, with no API key: the model calls go through ~/.claude/scripts/claude-test.sh
// (plan login), run by the shell loop printed by `prep`. This script only builds the prompts and scores the replies.
//
//   node scripts/eval-backend-choice.mjs prep  <before|after> <dir>   writes system_<id>.txt and user_<id>.txt for the replay prompts
//   node scripts/eval-backend-choice.mjs score <before|after> <dir>   reads gen_<id>.json (claude-test.sh --json output) and prints a table
//   node scripts/eval-backend-choice.mjs real  <rows.json>            classifier on real prompts joined with what the built app did (aggregates only)
//   node scripts/eval-backend-choice.mjs fixtures                     the hand-written fixture set: precision and recall per label
//
// The replay model is whatever claude-test.sh is asked for (Haiku in the 2026-11-28 run); production uses another chain.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildMessages } from '../lib/generate.js';
import { parseFiles } from '../lib/files.js';
import { staticChecks } from '../lib/checks.js';
import { withVibeRules } from '../lib/vibe.js';
import { analyzeNeeds, createCapabilityPlan, usesPlatformBackend, schemaLeakProblems, NOTICE_MARK } from '../lib/capabilities.js';

const here = path.dirname(fileURLToPath(import.meta.url));

// Written for this evaluation; none is a user prompt.
export const REPLAY = {
    shop_en: 'A small online shop where customers sign in, browse products and place orders, and I can see all the orders that came in',
    expenses_es: 'App para dividir los gastos de un viaje entre amigos: todos ven los gastos del grupo y quién le debe a quién',
    quiz_ar: 'تطبيق اختبار للصف: الطلاب يسجلون الدخول ويجيبون عن الأسئلة ويرى المعلم درجات جميع الطلاب',
    board_hi: 'मोहल्ले के लिए एक कम्युनिटी बोर्ड जहाँ सब लोग पोस्ट डाल सकें और सबकी पोस्ट देख सकें',
    booking_pt: 'App de agendamento para um salão de beleza: os clientes criam conta, escolhem um horário e o salão vê todas as reservas',
    guestbook_en: 'A guestbook where visitors leave a message with their name and everyone can read all the messages',
    push_en: 'A medication reminder app that sends push notifications to my phone and emails my family when I miss a dose',
    notes_en: 'A notes app with login, so my notes are saved online and follow me to my other devices',
    memory_en: 'A memory card game with three difficulty levels and a move counter',
};

const claudeMd = () => {
    const src = fs.readFileSync(path.join(here, '..', 'server.js'), 'utf8');
    return new Function('return `' + src.match(/const CLAUDE_MD = `([\s\S]*?)`;\n/)[1] + '`')();
};

function prep(mode, dir) {
    fs.mkdirSync(dir, { recursive: true });
    for (const [id, prompt] of Object.entries(REPLAY)) {
        const rules = withVibeRules(claudeMd(), true) + (mode === 'after' ? createCapabilityPlan(prompt, { vibeOn: true }).rules() : '');
        const [sys, user] = buildMessages({ rules, kind: 'generate', prompt });
        fs.writeFileSync(path.join(dir, `system_${id}.txt`), sys.content);
        fs.writeFileSync(path.join(dir, `user_${id}.txt`), user.content);
    }
    console.log(`wrote ${Object.keys(REPLAY).length} prompts to ${dir}. Run each with:\n  ~/.claude/scripts/claude-test.sh --model claude-haiku-4-5-20251001 --json --system-file ${dir}/system_<id>.txt "$(cat ${dir}/user_<id>.txt)" > ${dir}/gen_<id>.json   (at most 2 at a time)`);
}

function accessModes(files) {
    const raw = Object.entries(files).find(([p]) => p.split('/').pop() === 'vibe.schema.json')?.[1];
    try { return Object.values(JSON.parse(raw).tables || {}).map((t) => t.access); } catch { return []; }
}

export function scoreReply(id, mode, text) {
    const { files } = parseFiles(text);
    const has = Object.keys(files).length > 0;
    const plan = createCapabilityPlan(REPLAY[id], { vibeOn: true });
    const needs = plan.needs;
    const out = { id, needsBackend: needs.backend, scope: needs.scope, files: has, usesBackend: has && usesPlatformBackend(files), access: accessModes(files), leaks: has ? schemaLeakProblems(files).length : 0, localStorage: /localStorage/.test(JSON.stringify(files)), staticProblems: has ? staticChecks(files, { vibe: true }).problems.length : null };
    if (mode === 'after' && has) {
        const fin = plan.finish(files); // worst case: the model ignores the fix pass too
        out.final = fin.record.mode; out.notice = fin.record.notice || [];
        out.schemaFixed = !!fin.record.schemaFixed;
        out.firstDraftOk = (needs.backend && needs.scope !== 'overview') ? out.usesBackend && out.leaks === 0 : out.leaks === 0;
    } else if (has) {
        out.final = out.usesBackend ? 'platform' : 'device_only'; out.notice = files['index.html']?.includes(NOTICE_MARK) ? ['local'] : []; // the old pipeline never adds one
    }
    return out;
}

function score(mode, dir) {
    const rows = [];
    for (const id of Object.keys(REPLAY)) {
        const f = path.join(dir, `gen_${id}.json`);
        if (!fs.existsSync(f)) continue;
        let text = '';
        try { text = JSON.parse(fs.readFileSync(f, 'utf8')).result || ''; } catch { /* unreadable */ }
        rows.push(scoreReply(id, mode, text));
    }
    console.table(rows.map((r) => ({ id: r.id, scope: r.scope, backend: r.usesBackend, access: r.access.join('+') || '-', leaks: r.leaks, final: r.final, notice: (r.notice || []).join('+') || '-', firstDraftOk: r.firstDraftOk ?? '-' })));
    const need = rows.filter((r) => r.needsBackend);
    const silent = need.filter((r) => r.final === 'device_only' && !(r.notice || []).length);
    console.log(JSON.stringify({ mode, n: rows.length, needBackend: need.length, usingPlatform: need.filter((r) => r.final === 'platform').length, deviceOnlyWithNotice: need.filter((r) => r.final === 'device_only' && r.notice.length).length, silentDeviceOnly: silent.length, leaks: rows.reduce((a, r) => a + r.leaks, 0) }));
}

// rows: [{ prompt, month, usesSdk }] from a read-only pull; only aggregates are printed.
function real(file) {
    const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
    const by = {};
    for (const r of rows) {
        const n = analyzeNeeds(r.prompt);
        const k = `${r.month}|${n.scope}`;
        const b = by[k] ||= { n: 0, usesSdk: 0 };
        b.n += 1; if (r.usesSdk) b.usesSdk += 1;
    }
    console.table(Object.entries(by).sort().map(([k, v]) => ({ month_scope: k, apps: v.n, usedPlatformSdk: v.usesSdk, localOnly: v.n - v.usesSdk })));
    const push = rows.filter((r) => analyzeNeeds(r.prompt).push).length, msg = rows.filter((r) => analyzeNeeds(r.prompt).messaging).length;
    console.log(JSON.stringify({ apps: rows.length, asksPush: push, asksMessaging: msg }));
}

function fixtures() {
    const cases = JSON.parse(fs.readFileSync(path.join(here, '..', 'test', 'fixtures', 'capability-prompts.json'), 'utf8')).cases;
    const tally = (label, got, want) => { const tp = cases.filter((c) => got(c) && want(c)).length, fp = cases.filter((c) => got(c) && !want(c)).length, fn = cases.filter((c) => !got(c) && want(c)).length; console.log(`${label}: tp=${tp} fp=${fp} fn=${fn}`); };
    tally('backend', (c) => analyzeNeeds(c.p).backend, (c) => !!c.backend);
    tally('push', (c) => analyzeNeeds(c.p).push, (c) => !!c.push);
    tally('messaging', (c) => analyzeNeeds(c.p).messaging, (c) => !!c.messaging);
    for (const s of ['personal', 'public', 'overview']) tally(`scope=${s}`, (c) => analyzeNeeds(c.p).scope === s, (c) => c.scope === s);
}

const [cmd, a, b] = process.argv.slice(2);
if (process.argv[1] === fileURLToPath(import.meta.url)) {
    if (cmd === 'prep') prep(a, b);
    else if (cmd === 'score') score(a, b);
    else if (cmd === 'real') real(a);
    else if (cmd === 'fixtures') fixtures();
    else console.log('usage: prep|score <before|after> <dir> | real <rows.json> | fixtures');
}
