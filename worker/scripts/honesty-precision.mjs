#!/usr/bin/env node
// Offline precision harness for the pretend-backend detectors (lib/backendhonesty.js) and the extended prompt terms (lib/capabilities.js).
// No model calls, no network, nothing is written unless --out is given. It reads data you point it at and does not ship any.
//
//   node scripts/honesty-precision.mjs --bundles <dir> --prompts <file> [--out <dir>] [--labels <file>] [--flip-labels <file>] [--sample 30] [--seed 1] [--json]
//
// --bundles  a directory with one sub-directory per project (named by the project id) holding the files of its bundle, or <id>.html files.
// --prompts  the project prompts: a JSON array of { id, prompt | initial_prompt }, a JSONL file of the same, or a text file with one prompt per line (flip analysis only).
// --out      writes the stratified samples to read by hand (ids and file names only, never content) and the prompts the extended terms flip.
// --labels   hand labels for the sample: { "<project id>": { "<finding id>": true | false, "missed": true } } where true = the finding is right,
//            false = wrong, and "missed": true on an unflagged app that should have been flagged. Precision is computed from them.
// --flip-labels  hand labels for the flipped prompts: { "<line number in flips.txt, from 1>": true | false } where true = the prompt really needs a backend.
//
// Reported:
//   per finding id, for requests that did NOT ask for accounts or shared data (the population a fix pass would act on only if the classifier
//   were wrong; today findings there are only recorded) and for requests that did: how many apps are flagged, and precision with a 95% interval;
//   the share of apps whose prompt the classifier does not read as a backend request, and the share of the benign prompts the extended
//   terms would flip, with the false-flip rate once labelled. Gates: precision >= 90% (not asked) and >= 80% (asked); false flips <= 5%.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { backendFindings, HONESTY_IDS, MAX_SCAN_CHARS } from '../lib/backendhonesty.js';
import { analyzeNeeds } from '../lib/capabilities.js';

export const GATES = { notAsked: 0.9, asked: 0.8, falseFlip: 0.05 };
const TEXT = /\.(html?|js|mjs|json)$/i;
const MAX_FILE = 2_000_000;

/** 95% Wilson interval for k of n. */
export function wilson(k, n) {
    if (!n) return { p: null, lo: null, hi: null };
    const z = 1.96, p = k / n, d = 1 + (z * z) / n;
    const c = (p + (z * z) / (2 * n)) / d, h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
    return { p, lo: Math.max(0, c - h), hi: Math.min(1, c + h) };
}

/** A small deterministic generator (mulberry32) so a sample can be reproduced. */
export function rng(seed) {
    let a = seed >>> 0;
    return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export function sample(list, n, seed = 1) {
    const r = rng(seed), a = [...list];
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a.slice(0, n);
}

/** { id: { 'index.html': text, ... } } from a directory of bundle folders or <id>.html files. Only text files under 2 MB. */
export function readBundles(dir) {
    const out = {};
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            const files = {};
            for (const rel of fs.readdirSync(full, { recursive: true })) {
                const f = path.join(full, String(rel));
                let st; try { st = fs.statSync(f); } catch { continue; }
                if (!st.isFile() || !TEXT.test(f) || st.size > MAX_FILE) continue;
                files[String(rel).split(path.sep).join('/')] = fs.readFileSync(f, 'utf8');
            }
            if (Object.keys(files).length) out[entry.name] = files;
        } else if (/\.html?$/i.test(entry.name)) out[entry.name.replace(/\.html?$/i, '')] = { 'index.html': fs.readFileSync(full, 'utf8') };
    }
    return out;
}

/** [{ id?, prompt }] from JSON, JSONL or a plain text file. */
export function readPrompts(file) {
    const text = fs.readFileSync(file, 'utf8');
    const pick = (o) => (o && typeof o === 'object' ? { id: o.id != null ? String(o.id) : undefined, prompt: String(o.prompt ?? o.initial_prompt ?? '') } : { prompt: String(o ?? '') });
    const t = text.trim();
    let rows;
    if (t.startsWith('[')) rows = JSON.parse(t).map(pick);
    else if (t.startsWith('{')) rows = t.split('\n').filter(Boolean).map((l) => pick(JSON.parse(l)));
    else rows = t.split('\n').filter((l) => l.trim()).map((l) => ({ prompt: l }));
    return rows.filter((r) => r.prompt.trim());
}

/** What the harness reports, as data. `bundles`: { id: files }, `prompts`: [{ id?, prompt }]. */
export function analyze({ bundles = {}, prompts = [], labels = {}, flipLabels = {}, sampleSize = 30, seed = 1 } = {}) {
    const promptById = new Map(prompts.filter((p) => p.id !== undefined).map((p) => [p.id, p.prompt]));
    const ids = Object.values(HONESTY_IDS);
    const strata = { asked: { apps: 0, flagged: Object.fromEntries(ids.map((i) => [i, []])), unflagged: [] }, notAsked: { apps: 0, flagged: Object.fromEntries(ids.map((i) => [i, []])), unflagged: [] }, unknown: { apps: 0 } };
    let skipped = 0;
    for (const [id, files] of Object.entries(bundles)) {
        const prompt = promptById.get(id);
        if (prompt === undefined) { strata.unknown.apps++; continue; }
        const total = Object.values(files).reduce((n, c) => n + (typeof c === 'string' ? c.length : 0), 0);
        if (total > MAX_SCAN_CHARS) skipped++;
        const asked = analyzeNeeds(prompt).backend;
        const st = asked ? strata.asked : strata.notAsked;
        st.apps++;
        const found = backendFindings(files, { enabled: true });
        for (const f of found) st.flagged[f.id].push({ id, file: f.file });
        if (!found.length) st.unflagged.push({ id });
    }
    const report = { bundles: Object.keys(bundles).length, skippedTooLarge: skipped, noPrompt: strata.unknown.apps, findings: {}, unflaggedMiss: {}, classifier: {}, flips: {}, samples: {} };
    const gateOf = (stratum) => GATES[stratum];
    for (const stratum of ['notAsked', 'asked']) {
        const st = strata[stratum];
        for (const fid of ids) {
            const flagged = st.flagged[fid];
            const picked = sample(flagged, sampleSize, seed);
            const judged = picked.map((x) => labels[x.id]?.[fid]).filter((v) => typeof v === 'boolean');
            const right = judged.filter(Boolean).length;
            const w = wilson(right, judged.length);
            report.findings[`${fid}|${stratum}`] = { apps: st.apps, flagged: flagged.length, shareFlagged: st.apps ? flagged.length / st.apps : null, sampled: picked.length, labelled: judged.length, precision: w.p, lo: w.lo, hi: w.hi, gate: gateOf(stratum), passes: judged.length ? w.lo >= gateOf(stratum) : null };
            report.samples[`${fid}|${stratum}`] = picked;
        }
        const un = sample(st.unflagged, sampleSize, seed + 1);
        const labelled = un.filter((x) => labels[x.id] && 'missed' in labels[x.id]);
        const missed = labelled.filter((x) => labels[x.id].missed === true).length;
        report.unflaggedMiss[stratum] = { unflagged: st.unflagged.length, sampled: un.length, labelled: labelled.length, missed, ...wilson(missed, labelled.length) };
        report.samples[`unflagged|${stratum}`] = un;
    }
    report.classifier = { notAsked: strata.notAsked.apps, asked: strata.asked.apps, shareAsked: (strata.asked.apps + strata.notAsked.apps) ? strata.asked.apps / (strata.asked.apps + strata.notAsked.apps) : null };

    // prompts the extended terms would flip (base: no backend; extended: backend)
    const flips = [];
    let base = 0;
    for (const { prompt } of prompts) {
        if (analyzeNeeds(prompt).backend) continue;
        base++;
        if (analyzeNeeds(prompt, { extended: true }).backend) flips.push(prompt);
    }
    const judgedFlips = flips.map((_, i) => flipLabels[String(i + 1)]).filter((v) => typeof v === 'boolean');
    const falseFlips = judgedFlips.filter((v) => v === false).length;
    const fw = wilson(falseFlips, judgedFlips.length);
    report.flips = { benignPrompts: base, flipped: flips.length, shareFlipped: base ? flips.length / base : null, labelled: judgedFlips.length, falseFlips, falseFlipRate: fw.p, lo: fw.lo, hi: fw.hi, gate: GATES.falseFlip, passes: judgedFlips.length ? fw.hi <= GATES.falseFlip : null };
    report.flippedPrompts = flips;
    return report;
}

const pct = (v) => (v == null ? '-' : `${(v * 100).toFixed(1)}%`);
export function format(report) {
    const L = [];
    L.push(`bundles ${report.bundles} (no prompt: ${report.noPrompt}, over the scan size cap: ${report.skippedTooLarge}); apps asking for accounts or shared data: ${report.classifier.asked}, not asking: ${report.classifier.notAsked} (${pct(report.classifier.shareAsked)} ask)`);
    L.push('');
    L.push('finding | stratum | apps | flagged | share | sampled | labelled | precision (95% interval) | gate | passes');
    for (const [k, v] of Object.entries(report.findings)) {
        const [id, stratum] = k.split('|');
        L.push(`${id} | ${stratum} | ${v.apps} | ${v.flagged} | ${pct(v.shareFlagged)} | ${v.sampled} | ${v.labelled} | ${v.labelled ? `${pct(v.precision)} (${pct(v.lo)} to ${pct(v.hi)})` : 'not labelled'} | ${pct(v.gate)} | ${v.passes === null ? '-' : v.passes ? 'yes' : 'NO'}`);
    }
    L.push('');
    for (const [stratum, v] of Object.entries(report.unflaggedMiss)) L.push(`unflagged ${stratum}: ${v.unflagged} apps, sampled ${v.sampled}, labelled ${v.labelled}, missed ${v.missed}${v.labelled ? ` (${pct(v.p)}, ${pct(v.lo)} to ${pct(v.hi)})` : ''}`);
    const f = report.flips;
    L.push('');
    L.push(`extended prompt terms: ${f.flipped} of ${f.benignPrompts} prompts without a backend request flip (${pct(f.shareFlipped)}); labelled ${f.labelled}, false flips ${f.falseFlips}${f.labelled ? ` (${pct(f.falseFlipRate)}, ${pct(f.lo)} to ${pct(f.hi)}; gate <= ${pct(f.gate)}: ${f.passes ? 'yes' : 'NO'})` : ''}`);
    return L.join('\n');
}

function writeOut(dir, report) {
    fs.mkdirSync(dir, { recursive: true });
    for (const [k, v] of Object.entries(report.samples)) fs.writeFileSync(path.join(dir, `sample_${k.replace(/[^a-z0-9_.]+/gi, '_')}.json`), JSON.stringify(v, null, 1));
    fs.writeFileSync(path.join(dir, 'flips.txt'), report.flippedPrompts.join('\n') + '\n');
}

function main(argv) {
    const args = {};
    for (let i = 0; i < argv.length; i++) { const a = argv[i]; if (a === '--json') args.json = true; else if (a.startsWith('--')) args[a.slice(2)] = argv[++i]; }
    if (!args.bundles || !args.prompts) { console.error('usage: honesty-precision.mjs --bundles <dir> --prompts <file> [--out <dir>] [--labels <file>] [--flip-labels <file>] [--sample 30] [--seed 1] [--json]'); process.exit(2); }
    const report = analyze({
        bundles: readBundles(args.bundles), prompts: readPrompts(args.prompts),
        labels: args.labels ? JSON.parse(fs.readFileSync(args.labels, 'utf8')) : {}, flipLabels: args['flip-labels'] ? JSON.parse(fs.readFileSync(args['flip-labels'], 'utf8')) : {},
        sampleSize: Number(args.sample || 30), seed: Number(args.seed || 1),
    });
    if (args.out) writeOut(args.out, report);
    console.log(args.json ? JSON.stringify({ ...report, samples: undefined, flippedPrompts: undefined }, null, 1) : format(report));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
