import test from 'node:test';
import assert from 'node:assert/strict';
import { createTweakGuard, REPLAY_MS } from '../../lib/tweakGuard.js';

test('an undelivered result is kept for the same words on the same project, then forgotten', async () => {
    let t = 1000;
    const g = createTweakGuard({ now: () => t });
    g.claim('p', 'dark mode').run.finish({ n: 1 }, false);
    assert.deepEqual(await g.claim('p', '  dark mode ').earlier, { n: 1 });
    assert.ok(g.claim('other', 'dark mode').run);
    assert.ok(g.claim('p', 'light mode').run);
    t += REPLAY_MS;
    assert.ok(g.claim('p', 'dark mode').run, 'expired');
});

test('a delivered result, a failure or a refusal leaves nothing behind', async () => {
    const g = createTweakGuard();
    g.claim('p', 'a').run.finish({}, true);
    const b = g.claim('p', 'b').run;
    const waiting = g.claim('p', 'b').earlier;
    b.close();
    assert.equal(await waiting, null);
    assert.equal(g.size(), 0);
    const c = g.claim('p', 'c').run;
    c.finish({ n: 2 }, false); c.close(); // close after a result changes nothing
    assert.deepEqual(await g.claim('p', 'c').earlier, { n: 2 });
    g.delivered('p', 'c');
    assert.equal(g.size(), 0);
});

test('the store is bounded, and a running change is never pushed out', () => {
    const g = createTweakGuard({ maxEntries: 3 });
    const running = g.claim('p', 'running').run;
    for (let i = 0; i < 10; i++) g.claim('p', `w${i}`).run.finish({}, false);
    g.claim('p', 'last');
    assert.ok(g.size() <= 5);
    assert.ok(g.claim('p', 'running').earlier);
    running.close();
});
