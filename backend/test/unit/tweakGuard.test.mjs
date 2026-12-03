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

test('a kept result is not handed out once the project changed some other way', async () => {
    const g = createTweakGuard();
    g.claim('p', 'a').run.finish({ n: 'a' }, false);
    g.claim('p', 'b').run.finish({ n: 'b' }, true);
    assert.ok(g.claim('p', 'a').run, 'another change succeeded since');
    const g2 = createTweakGuard();
    g2.claim('p', 'a').run.finish({}, false);
    g2.claim('other', 'a').run.finish({ n: 1 }, false);
    g2.changed('p');
    assert.ok(g2.claim('p', 'a').run, 'a version was restored');
    assert.ok(g2.claim('other', 'a').earlier, 'another project keeps its own');
});

test('a change still building when the project changes answers who waits on it, and is not kept', async () => {
    const g = createTweakGuard();
    const a = g.claim('p', 'a').run;
    const waiting = g.claim('p', 'a').earlier;
    g.changed('p');
    a.finish({ n: 'a' }, false);
    assert.deepEqual(await waiting, { n: 'a' });
    assert.equal(g.size(), 0);
});

test('a change that fails or is refused leaves an earlier kept result in place', async () => {
    const g = createTweakGuard();
    g.claim('p', 'a').run.finish({ n: 'a' }, false);
    g.claim('p', 'b').run.close();
    assert.deepEqual(await g.claim('p', 'a').earlier, { n: 'a' });
});
