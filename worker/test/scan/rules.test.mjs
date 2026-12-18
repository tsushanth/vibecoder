// The build rules and the safety scan must agree: following the rules may never produce a draft the scan refuses, which costs a
// repair call. The rules once REQUIRED every game to post its score to an outside leaderboard.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { scanGenerated, allowedHostsFor } from '../../lib/scan.js';
import { checkExternalDeps } from '../../validators.js';
import { withVibeRules } from '../../lib/vibe.js';
import { withHooksRules } from '../../lib/packhooks.js';
import { FORMAT, BUILD_RULES, generateApp } from '../../lib/generate.js';

const server = readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
const BASE = server.match(/^const CLAUDE_MD = `((?:\\[\s\S]|[^`\\])*)`;$/m)[1].replace(/\\([`\\$])/g, '$1');
const ALL = `${withHooksRules(withVibeRules(BASE, true, { verify: true }), true)}${FORMAT}\n${BUILD_RULES}`;
const PID = 'abcdef12-3456-7890-abcd-ef1234567890';

test('the base rules ask for no request to anywhere and name no outside address', () => {
    assert.match(BASE, /## Scores \(REQUIRED for games\)/);
    assert.doesNotMatch(BASE, /https?:\/\/|\bfetch\s*\(|XMLHttpRequest|WebSocket/);
    assert.doesNotMatch(ALL, /puzzleverseai|leaderboard fetch|submitScoreAndShowLeaderboard|params\.get\('user(Id|Name)'\)/i);
});

const game = (end) => `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Tap Race</title></head><body><button id="tap">Tap</button><button id="again">Play Again</button><div id="out">${'x'.repeat(120)}</div><script>var n=0;document.getElementById('again').onclick=function(){n=0};document.getElementById('tap').onclick=function(){if(++n===10){${end}}}</script></body></html>`;
const BY_THE_RULES = game("var best=JSON.parse(localStorage.getItem('best')||'[]');best.push(n);localStorage.setItem('best',JSON.stringify(best));document.getElementById('out').textContent='Best on this device: '+Math.max.apply(null,best)");
const OUTSIDE_BOARD = game("fetch('https://puzzleverseai.com/api/leaderboard/custom/x',{method:'POST',body:JSON.stringify({score:n})})");

async function build(...drafts) {
    let calls = 0;
    const llm = { chat: async () => ({ text: `<file path="index.html">\n${drafts[Math.min(calls++, drafts.length - 1)]}\n</file>`, costUsd: 0 }) };
    const r = await generateApp({ prompt: 'a tapping game', llm, models: ['m'], rules: BASE, scan: (files) => scanGenerated(files, { allowedHosts: allowedHostsFor(PID) }) });
    return { r, calls };
}

test('a game that keeps its scores on the device, as the rules say, needs no repair call', async () => {
    const { r, calls } = await build(BY_THE_RULES);
    assert.equal(r.ok, true); assert.equal(calls, 1); assert.equal(r.fixes, 0);
});

test('a game that posts to an outside leaderboard is still sent back for repair', async () => {
    const { r, calls } = await build(OUTSIDE_BOARD, BY_THE_RULES);
    assert.equal(r.ok, true); assert.equal(calls, 2); assert.equal(r.fixes, 1);
});

test('the scan and the static check still refuse the outside leaderboard the rules used to require', () => {
    const files = { 'index.html': "<script>const gameId='x';fetch('https://puzzleverseai.com/api/leaderboard/custom/' + gameId, { method: 'POST', body: JSON.stringify({ userName, score }) })</script>" };
    assert.deepEqual(scanGenerated(files, { allowedHosts: allowedHostsFor(PID) }).findings.map((f) => f.kind), ['external_request']);
    assert.equal(checkExternalDeps(files).length, 1);
});
