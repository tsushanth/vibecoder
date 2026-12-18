import test from 'node:test';
import assert from 'node:assert/strict';
import { C } from '../fixtures/promptCorpus.mjs';
import { detectPromptLanguage } from '../../lib/promptLanguage.js';

// Romanised Hindi/Urdu cannot be told apart in Latin letters: 'hi-Latn' is right for both. Bengali is 'bn-Latn'. 'und-Latn' (South
// Asian, unsure which) is an honest abstention. An English or Indonesian verdict for these is a wrong answer.
function verdict(expected, category, got) {
    if (got === expected) return 'correct';
    if (category === 'roman') {
        if (got === 'und' || got === 'und-Latn') return 'abstain';
        if ((expected === 'bn' && got === 'bn-Latn') || (expected !== 'bn' && got === 'hi-Latn')) return 'correct';
        return 'wrong';
    }
    return got === 'und' ? 'abstain' : 'wrong';
}

const scored = C.filter(([exp]) => exp !== 'und').map(([exp, cat, text]) => ({ exp, cat, text, got: detectPromptLanguage(text).lang }))
    .map((r) => ({ ...r, v: verdict(r.exp, r.cat, r.got) }));

test('corpus: at most 3% wrong, at least 85% right, and nothing wrong in the romanised slice', () => {
    const wrong = scored.filter((r) => r.v === 'wrong');
    const right = scored.filter((r) => r.v === 'correct');
    assert.ok(scored.length >= 160);
    assert.ok(wrong.length / scored.length <= 0.03, `wrong ${wrong.length}/${scored.length}: ${wrong.map((r) => `${r.exp}->${r.got} ${r.cat}`).join('; ')}`);
    assert.ok(right.length / scored.length >= 0.85, `right ${right.length}/${scored.length}`);
    assert.deepEqual(scored.filter((r) => r.cat === 'roman' && r.v === 'wrong'), []);
});

test('corpus: the reviewer\'s named failures are fixed', () => {
    const d = (t) => detectPromptLanguage(t);
    assert.equal(d('mujhe ek expense tracker app banao').lang, 'hi-Latn');
    assert.equal(d('bacchon ke liye maths quiz game banao').lang, 'hi-Latn');
    assert.ok(['hi-Latn', 'und-Latn', 'und'].includes(d('ek simple calculator banao').lang));
    assert.ok(['bn-Latn', 'und-Latn', 'und'].includes(d('ekta calculator app banao').lang));
    assert.equal(d('ایپ بناؤ').lang, 'ur');
    assert.equal(d('موسم کی ایپ').lang, 'ur');
    assert.equal(d('मुझे एक expense tracker app बनाओ जिसमें charts हों').lang, 'hi');
    assert.equal(d('मुझे एक expense tracker app बनाओ जिसमें charts हों').script, 'devanagari');
    assert.equal(d('SELECT * FROM users WHERE id = 1').lang, 'und');
    assert.notEqual(d('家計簿作成').lang, 'zh');
    assert.equal(d('计算器').lang, 'zh');
});

test('corpus: nothing that is not language gets a language', () => {
    for (const [exp, , text] of C.filter(([exp]) => exp === 'und')) assert.equal(detectPromptLanguage(text).lang, 'und', JSON.stringify(text));
});

test('loanwords alone never decide: "calculator app", "snake game", "todo app", "weather app", "budget tracker" stay undetermined', () => {
    for (const t of ['calculator app', 'snake game', 'todo app', 'weather app', 'budget tracker', 'quiz game', 'website planner list']) assert.equal(detectPromptLanguage(t).lang, 'und', t);
});

test('speed: a 300-character prompt is read in well under a millisecond, and hostile 200 KB inputs stay linear', () => {
    const base = 'I run a small gym and need an app where members can book classes, see the timetable. '.repeat(5).slice(0, 300);
    let t = process.hrtime.bigint();
    for (let i = 0; i < 500; i++) detectPromptLanguage(base);
    assert.ok(Number(process.hrtime.bigint() - t) / 1e6 / 500 < 1, 'under 1 ms per prompt');
    for (const s of ['😀'.repeat(100_000), '汉'.repeat(100_000), '!'.repeat(200_000), 'a'.repeat(200_000), 'ab '.repeat(70_000), 'é'.repeat(100_000), ';  '.repeat(70_000), 'SELECT '.repeat(30_000)]) {
        t = process.hrtime.bigint();
        detectPromptLanguage(s);
        assert.ok(Number(process.hrtime.bigint() - t) / 1e6 < 50, 'one large input under 50 ms');
    }
});
