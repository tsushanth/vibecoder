// "Never say something happened when it did not": the rules reach new builds and edits only when the switch is on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { HONEST_RULES } from '../../lib/collab.js';
import { buildMessages } from '../../lib/generate.js';
import { scanGenerated } from '../../lib/scan.js';
import { staticChecks } from '../../lib/checks.js';
import { APP, FILE, worker } from './harness.mjs';

test('switch off: prompts are what they were', () => {
    for (const kind of ['generate', 'tweak']) {
        const a = { rules: 'RULES', kind, prompt: 'x', existing: { 'index.html': APP } };
        assert.deepEqual(buildMessages({ ...a, honest: false }), buildMessages(a));
        assert.ok(!buildMessages(a)[1].content.includes('NEVER SAY SOMETHING HAPPENED'));
    }
});

test('switch on: new builds, asking builds and edits all carry the rules last', () => {
    for (const a of [{ kind: 'generate' }, { kind: 'generate', ask: true }, { kind: 'tweak', existing: { 'index.html': APP } }, { kind: 'customize', existing: {} }]) {
        const text = buildMessages({ rules: 'RULES', prompt: 'x', honest: true, ...a })[1].content;
        assert.ok(text.endsWith(HONEST_RULES), JSON.stringify(a));
    }
});

test('the contact steps the rules suggest pass the static check and the safety scan', () => {
    const html = APP.replace('<button id="b">', '<a href="mailto:a@b.co?subject=x">e</a><a href="sms:+15551234567?body=hi">s</a><a href="tel:+15551234567">t</a><button id="b">');
    assert.deepEqual(staticChecks({ 'index.html': html }, { vibe: true }).problems, []);
    assert.equal(scanGenerated({ 'index.html': html }).ok, true);
});

test('worker: the switch is HONEST_RULES_ENABLED=true and /health reports it', async () => {
    await worker(FILE, async (w) => {
        assert.equal((await w.health()).honestRules, true);
        await w.generate({ callbackUrl: w.callbackUrl, callbackSecret: 'cb' });
        assert.equal((await w.called()).status, 'ready');
        assert.match(w.providerCalls[0].messages[1].content, /NEVER SAY SOMETHING HAPPENED/);
    }, { HONEST_RULES_ENABLED: 'true' });
    await worker(FILE, async (w) => {
        assert.equal((await w.health()).honestRules, false);
        await w.generate({ callbackUrl: w.callbackUrl, callbackSecret: 'cb' });
        await w.called();
        assert.doesNotMatch(w.providerCalls[0].messages[1].content, /NEVER SAY SOMETHING HAPPENED/);
    }, { HONEST_RULES_ENABLED: 'yes' });
});
