import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { applyLocaleRules, SECTIONS, REPLACEMENTS } from '../../lib/localeRules.js';
import { leaderboardAdvisories } from '../../lib/leaderboard.js';
import { withVibeRules } from '../../lib/vibe.js';

// the real base rules, read from the worker source so a rewording there breaks this test instead of silently disabling the change
const src = fs.readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
const CLAUDE_MD = /const CLAUDE_MD = `([\s\S]*?)`;\n/.exec(src)[1].replace(/\\`/g, '`');

test('the base rules still have the required third-party leaderboard this change replaces', () => {
    assert.match(CLAUDE_MD, /## Leaderboard Integration \(REQUIRED for games\)/);
    assert.match(CLAUDE_MD, /puzzleverseai\.com/);
});

test('off: the base rules are untouched', () => {
    assert.equal(applyLocaleRules(CLAUDE_MD, false), CLAUDE_MD);
});

test('on: no required leaderboard, no third-party host, no userName/userId, local scores instead', () => {
    const out = applyLocaleRules(CLAUDE_MD, true);
    assert.doesNotMatch(out, /REQUIRED for games\)\nWhen the game ends/);
    assert.doesNotMatch(out, /submitScoreAndShowLeaderboard/);
    assert.doesNotMatch(out, /params\.get\('userName'\)/);
    assert.doesNotMatch(out, /except the leaderboard fetch/);
    assert.match(out, /Scores stay on the device/);
    assert.match(out, /opt-in|unchecked/i);
    assert.match(out, /Win Condition/); // the section before it is kept
});

test('every replacement matches the base rules (a replacement that finds nothing is a silent no-op)', () => {
    for (const r of REPLACEMENTS) assert.match(CLAUDE_MD, r.find, r.name);
});

test('a third-party leaderboard call the request did not ask for is flagged', () => {
    const page = `<script>const userName = new URLSearchParams(location.search).get('userName'); fetch('https://puzzleverseai.com/api/leaderboard/custom/x',{method:'POST',body:JSON.stringify({userName})})</script>`;
    const out = leaderboardAdvisories({ 'index.html': page }, { prompt: 'Buat aplikasi kuis untuk latihan ujian' });
    assert.equal(out.length >= 1, true);
    assert.match(out.join(' '), /leaderboard/i);
});

test('asking for a leaderboard (in any of a few languages) makes the call the creator\'s choice, not a default', () => {
    const page = `<script>fetch('https://puzzleverseai.com/api/leaderboard/custom/x')</script><input type="checkbox" id="shareOnline">`;
    for (const p of ['quiz with an online leaderboard', 'quiz con tabla de clasificación global', 'اختبار مع لوحة المتصدرين', 'लीडरबोर्ड वाला क्विज़', 'çevrimiçi sıralama tablosu olan quiz']) {
        assert.deepEqual(leaderboardAdvisories({ 'index.html': page }, { prompt: p }), [], p);
    }
});

test('local scoring and apps without leaderboard calls are fine', () => {
    assert.deepEqual(leaderboardAdvisories({ 'index.html': '<script>localStorage.setItem("best", 3)</script>' }, { prompt: 'quiz' }), []);
});

test('a leaderboard that is asked for but not behind an unchecked box is flagged', () => {
    const page = `<script>fetch('https://puzzleverseai.com/api/leaderboard/custom/x')</script>`;
    assert.match(leaderboardAdvisories({ 'index.html': page }, { prompt: 'quiz with a global leaderboard' }).join(' '), /checkbox|opt-in|consent/i);
});

test('rules that follow the leaderboard section (the platform SDK rules) survive the replacement', () => {
    const before = withVibeRules(CLAUDE_MD, true);
    const after = applyLocaleRules(before, true);
    assert.ok(before.length > CLAUDE_MD.length + 5000, 'the SDK rules are part of the input');
    const tail = before.slice(CLAUDE_MD.length);
    assert.ok(after.includes(tail.trim().slice(0, 400)), 'SDK rules start is intact');
    assert.ok(after.includes(tail.trim().slice(-400)), 'SDK rules end is intact');
    assert.ok(after.length > before.length - 2500, `rules lost ${before.length - after.length} chars`);
});
