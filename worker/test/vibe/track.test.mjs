// Usage-event rules (window.vibeTrack, beacon from PR #403): always taught unless switched off, and calls must be guarded.
import test from 'node:test';
import assert from 'node:assert/strict';
import { VIBE_RULES, VIBE_TRACK_RULES, withVibeRules, trackProblems, vibeProblems } from '../../lib/vibe.js';

test('the usage-event section is added with and without the proxy, after everything else, and can be switched off', () => {
    assert.equal(withVibeRules('R', false, { track: true }), `R${VIBE_TRACK_RULES}`);
    assert.equal(withVibeRules('R', true, { track: true }), `R\n${VIBE_RULES}${VIBE_TRACK_RULES}`);
    assert.equal(withVibeRules('R', false, { track: false }), 'R');
    assert.equal(VIBE_RULES.includes('vibeTrack'), false, 'the main rules do not move');
});

test('the section teaches guarded calls, sign-ups and key actions, and no personal data', () => {
    for (const must of ['if (window.vibeTrack) vibeTrack(', '"sign_up"', '"sign_in"', '"start_checkout"', '"purchase_done"', 'SUCCEEDED', 'never on page load', 'no email', 'keep the vibeTrack calls']) assert.ok(VIBE_TRACK_RULES.includes(must), must);
});

test('guarded calls pass; unguarded calls and own definitions are sent back', () => {
    const ok = ['if (window.vibeTrack) vibeTrack("add_item")', 'window.vibeTrack && window.vibeTrack("x")', 'window.vibeTrack?.("x")', 'if (window.vibeTrack) {\n  // a comment\n  vibeTrack("save_note");\n}', 'const x = 1;'];
    for (const c of ok) assert.deepEqual(trackProblems({ 'app.js': c }), [], c);
    assert.match(trackProblems({ 'app.js': 'save().then(() => vibeTrack("save_note"))' })[0], /without a guard \(1 place/);
    assert.match(trackProblems({ 'index.html': '<script>function vibeTrack(n){}</script>' })[0], /do not define vibeTrack/);
    assert.match(trackProblems({ 'app.js': 'window.vibeTrack = () => {}' })[0], /do not define vibeTrack/);
    assert.deepEqual(trackProblems({ 'notes.md': 'vibeTrack("x")' }), [], 'only code files are read');
});

test('vibeProblems reports tracking problems with the proxy on or off', () => {
    const files = { 'index.html': '<button>x</button>', 'app.js': 'vibeTrack("x")' };
    assert.ok(vibeProblems(files, { enabled: false }).some((p) => /without a guard/.test(p)));
    assert.ok(vibeProblems(files, { enabled: true }).some((p) => /without a guard/.test(p)));
    assert.deepEqual(vibeProblems({ 'index.html': '<p>hi</p>' }, { enabled: true }), []);
});
