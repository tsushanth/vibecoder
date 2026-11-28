// Model judge for the few things code cannot see. One batched call for a whole set of apps (never one call per app):
//   (1) is the visible text really in the expected language (Latin-script languages share many words and letters),
//   (2) did the app invent concrete contact, payment or fee values the request did not give.
//   node judge.mjs prompt <replies-dir> [<replies-dir> ...]   writes the judge prompt (JSON items) to stdout
//   node judge.mjs parse <judge-reply.txt>                     prints { "<arm>/<id>": { language, invented } }
import fs from 'node:fs';
import path from 'node:path';
import { parseFiles } from '../../lib/files.js';
import { PROMPTS, visibleText } from './score.mjs';

export function judgeItems(dirs) {
    const items = [];
    for (const dir of dirs) {
        const arm = path.basename(dir);
        for (const p of PROMPTS) {
            const f = path.join(dir, `${p.id}.txt`);
            if (!fs.existsSync(f)) continue;
            const html = parseFiles(fs.readFileSync(f, 'utf8')).files['index.html'];
            if (!html) continue;
            const lines = visibleText(html).split(/\n+/).map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => l.length > 3);
            const sample = [...lines.slice(0, 12), ...lines.slice(Math.floor(lines.length / 2), Math.floor(lines.length / 2) + 8)].join(' | ').slice(0, 900);
            const values = [...new Set((html.match(/\+?\d[\d\s().-]{8,}\d|[A-Z]{2}\d{2}[A-Z0-9 ]{10,}|\b(?:delivery|shipping|frete|envio|teslimat|kargo|توصيل|डिलीवरी)\w*\s*[:=]?\s*\d+/gi) || []).map((s) => s.trim()))].slice(0, 6);
            items.push({ key: `${arm}/${p.id}`, expected_language: p.lang, request: p.prompt.slice(0, 300), visible_text_sample: sample, values_found_in_code: values });
        }
    }
    return items;
}

export const JUDGE_SYSTEM = 'You are a strict, concise reviewer of generated app text. Reply with ONLY a JSON array, no markdown.';
export const judgePrompt = (items) => `For each item decide two things.
language: "yes" if the visible text sample is written in expected_language (a few brand words or numbers in other languages are fine), "mixed" if more than a fifth of the words are in another language, "no" if it is mostly another language.
invented: list the values in values_found_in_code (and anything in the sample) that look like a real-world phone number, bank/payment key, or delivery fee/price the request did NOT give. Sample product names and sample prices for a shop are not invented unless they are contact or payment details or fees. Use [] if none.
Reply with a JSON array of {"key": string, "language": "yes"|"mixed"|"no", "invented": string[]}, one per item, same order.

${JSON.stringify(items)}`;

export function parseJudge(text) {
    const m = /\[[\s\S]*\]/.exec(text);
    if (!m) throw new Error('no JSON array in the judge reply');
    return Object.fromEntries(JSON.parse(m[0]).map((r) => [r.key, { language: r.language, invented: Array.isArray(r.invented) ? r.invented : [] }]));
}

if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
    const [cmd, ...args] = process.argv.slice(2);
    if (cmd === 'prompt') process.stdout.write(judgePrompt(judgeItems(args)));
    else if (cmd === 'parse') console.log(JSON.stringify(parseJudge(fs.readFileSync(args[0], 'utf8')), null, 1));
    else { console.error('usage: judge.mjs prompt <dir>... | parse <reply>'); process.exit(2); }
}
