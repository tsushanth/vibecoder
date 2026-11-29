// Accuracy and confusion of detectPromptLang on the hand-written set (test/fixtures/promptLangSet.mjs). Run directly to print the report.
import { SET, OTHERS } from '../fixtures/promptLangSet.mjs';
import { detectPromptLang } from '../../lib/promptLang.js';

export function measure() {
    const all = { ...SET, ...OTHERS };
    const rows = {};
    let right = 0, total = 0;
    for (const [lang, prompts] of Object.entries(all)) {
        const got = {};
        for (const p of prompts) { const g = detectPromptLang(p); got[g] = (got[g] || 0) + 1; }
        rows[lang] = { n: prompts.length, correct: got[lang] || 0, got };
        right += got[lang] || 0; total += prompts.length;
    }
    return { rows, right, total };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
    const { rows, right, total } = measure();
    for (const [lang, r] of Object.entries(rows)) {
        const wrong = Object.entries(r.got).filter(([k]) => k !== lang).map(([k, v]) => `${k} ${v}`).join(', ');
        console.log(`${lang.padEnd(8)} ${String(r.correct).padStart(2)}/${r.n}  ${wrong ? `-> ${wrong}` : ''}`);
    }
    console.log(`overall ${right}/${total}`);
}
