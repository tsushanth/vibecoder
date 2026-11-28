import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { applyLocaleRules, localeRulesEnabled, readPercent, SECTIONS } from '../../lib/localeRules.js';

const BASE = '# Base rules\n\n## Rules\n- one\n';

test('the percentage decides, per project, and the same project always lands in the same group', () => {
    assert.equal(localeRulesEnabled({ percent: 0, key: 'abc' }), false);
    assert.equal(localeRulesEnabled({ percent: 100, key: 'abc' }), true);
    for (const k of ['a', 'b', 'c', '0b2c6f9e-1111-4222-8333-444455556666']) {
        const first = localeRulesEnabled({ percent: 37, key: k });
        for (let i = 0; i < 5; i++) assert.equal(localeRulesEnabled({ percent: 37, key: k }), first);
    }
    // roughly the requested share over many projects
    let on = 0;
    for (let i = 0; i < 2000; i++) if (localeRulesEnabled({ percent: 25, key: `p-${i}` })) on++;
    assert.ok(on > 380 && on < 620, `got ${on}`);
});

test('junk percentages mean off, never on', () => {
    for (const p of [undefined, null, '', 'abc', -5, NaN, '0']) assert.equal(localeRulesEnabled({ percent: p, key: 'x' }), false, String(p));
    assert.equal(localeRulesEnabled({ percent: 250, key: 'x' }), true);
});

test('without a key the random source decides', () => {
    assert.equal(localeRulesEnabled({ percent: 50, rand: () => 0.1 }), true);
    assert.equal(localeRulesEnabled({ percent: 50, rand: () => 0.9 }), false);
});

test('off: the rules text is returned unchanged', () => {
    assert.equal(applyLocaleRules(BASE, false), BASE);
});

test('on: every section is appended once, after the base rules', () => {
    const out = applyLocaleRules(BASE, true);
    assert.ok(out.startsWith(BASE));
    for (const [name, text] of Object.entries(SECTIONS)) {
        if (typeof text !== 'string') continue;
        assert.equal(out.split(text).length - 1, 1, name);
    }
});

test('a percentage file overrides the environment and can switch the feature off without a restart', () => {
    const dir = fs.mkdtempSync('/tmp/lr-');
    const f = `${dir}/pct`;
    assert.equal(readPercent({ env: '30', file: f }), 30);          // no file: env
    fs.writeFileSync(f, '0\n');
    assert.equal(readPercent({ env: '30', file: f }), 0);           // file wins
    fs.writeFileSync(f, '  75 ');
    assert.equal(readPercent({ env: '30', file: f }), 75);
    fs.writeFileSync(f, 'garbage');
    assert.equal(readPercent({ env: '30', file: f }), 0);           // unreadable content: safest value
    assert.equal(readPercent({ env: undefined, file: `${dir}/missing` }), 0);
    fs.rmSync(dir, { recursive: true, force: true });
});
