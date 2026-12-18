// App-specific progress lines (lib/progressText.js): one small model call per build, in parallel, never in the build's way.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanLine, parseLines, progressMessages, requestWords, createProgressText, createStageReporter, progressTextOn } from '../lib/progressText.js';
import { stageStatus, createStageTracker } from '../lib/buildStage.js';

const LINES = { generating: 'Setting up the menu, the cart and the WhatsApp order…', checking: 'Opening the shop in a test browser to check it…', repairing: 'Fixing what the check found in the shop…' };
const reply = (o) => JSON.stringify(o);
const fakeLlm = (text, { delayMs = 0, fail = false, cost = 0.0002 } = {}) => {
    const calls = [];
    return {
        calls,
        async chat(args) {
            calls.push(args);
            if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
            if (fail) throw new Error('provider down');
            return { text, costUsd: cost, usage: {} };
        },
    };
};

test('switch: on only when exactly "true"', () => {
    assert.equal(progressTextOn({ PROGRESS_TEXT_ENABLED: 'true' }), true);
    for (const v of [undefined, '', 'TRUE', '1', 'yes']) assert.equal(progressTextOn({ PROGRESS_TEXT_ENABLED: v }), false);
});

test('cleanLine: one short plain line, no links, markup or control characters', () => {
    assert.equal(cleanLine('  Setting up\n the menu  '), 'Setting up the menu');
    assert.equal(cleanLine('See https://evil.example/x now'), 'See now');
    assert.equal(cleanLine('<b>Bold</b> **menu** `code`'), 'Bold menu code');
    assert.equal(cleanLine('"Quoted line"'), 'Quoted line');
    assert.equal(cleanLine(''), null);
    assert.equal(cleanLine('   '), null);
    assert.equal(cleanLine(42), null);
    assert.equal(cleanLine('…'), null, 'punctuation only is not a line');
    const long = cleanLine('word '.repeat(60));
    assert.ok(Array.from(long).length <= 90 && long.endsWith('…'));
    // never cut inside a code point
    const emoji = cleanLine('a🍰'.repeat(80));
    assert.ok(!/[\uD800-\uDBFF]$/.test(emoji.slice(0, -1)));
});

test('parseLines: reads the JSON (also inside a code fence or with words around it); needs the generating line', () => {
    assert.deepEqual(parseLines(reply(LINES)), LINES);
    assert.deepEqual(parseLines('Here:\n```json\n' + reply(LINES) + '\n```'), LINES);
    assert.deepEqual(parseLines(reply({ generating: 'Building the board' })), { generating: 'Building the board' });
    assert.equal(parseLines(reply({ checking: 'x' })), null);
    assert.equal(parseLines('not json'), null);
    assert.equal(parseLines(null), null);
    assert.equal(parseLines(reply({ generating: 'Visit https://x.y' })).generating, 'Visit', 'cleaned like any line');
});

test('requestWords: the person\'s own words; the answers block of an ask round is dropped, secrets scrubbed, length bounded', () => {
    assert.equal(requestWords('a shop\nBefore building, the person was asked and answered.\nThe person chose: Use a sample number'), 'a shop');
    assert.ok(!requestWords(`my key ${'sk-' + 'ant-api03-'}abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH please`).includes('abcdefghijklmnop'));
    assert.ok(requestWords('x'.repeat(5000)).length <= 1500);
});

test('progressMessages: asks for the request\'s language and honest lines per real stage', () => {
    const m = progressMessages('una tienda de pasteles', { change: false });
    assert.equal(m.length, 2);
    assert.match(m[0].content, /same language as the request/i);
    assert.match(m[0].content, /generating/);
    assert.match(m[0].content, /checking/);
    assert.match(m[0].content, /repairing/);
    assert.match(m[0].content, /Never claim/i);
    assert.match(m[1].content, /una tienda de pasteles/);
    assert.match(progressMessages('make the header blue', { change: true })[0].content, /change to an existing app/i);
});

test('createProgressText: one call, cheap settings, lines by stage once ready; reports cost and time', async () => {
    const llm = fakeLlm(reply(LINES));
    let ready = 0;
    const pt = createProgressText({ llm, models: ['m/cheap', 'm/other'], words: 'a small shop page where people can order by WhatsApp', onReady: () => { ready += 1; } });
    assert.equal(pt.lineFor('generating'), null, 'nothing before the reply');
    await pt.done;
    assert.equal(ready, 1);
    assert.equal(llm.calls.length, 1);
    const c = llm.calls[0];
    assert.equal(c.model, 'm/cheap');
    assert.equal(c.maxAttempts, 1);
    assert.equal(c.breaker, false, 'a failure here never opens the build model\'s breaker');
    assert.ok(c.maxTokens <= 600);
    assert.ok(c.timeoutMs <= 15000);
    assert.equal(pt.lineFor('generating'), LINES.generating);
    assert.equal(pt.lineFor('checking'), LINES.checking);
    assert.equal(pt.lineFor('repairing'), LINES.repairing);
    assert.equal(pt.lineFor('queued'), null);
    const r = pt.record();
    assert.equal(r.ok, true);
    assert.equal(r.costUsd, 0.0002);
    assert.ok(Number.isFinite(r.ms));
});

test('createProgressText: a failed, empty or unreadable reply leaves no lines and never throws', async () => {
    for (const llm of [fakeLlm('', { fail: true }), fakeLlm('nonsense'), null]) {
        let ready = 0;
        const pt = createProgressText({ llm, models: ['m'], words: 'a game', onReady: () => { ready += 1; } });
        await pt.done;
        assert.equal(pt.lineFor('generating'), null);
        assert.equal(ready, 0);
        assert.equal(pt.record().ok, false);
    }
    const none = createProgressText({ llm: fakeLlm(reply(LINES)), models: [], words: 'a game' });
    await none.done;
    assert.equal(none.lineFor('generating'), null, 'no model: no call');
});

test('createProgressText: a reply after the build is over is dropped (stop)', async () => {
    const llm = fakeLlm(reply(LINES), { delayMs: 30 });
    let ready = 0;
    const pt = createProgressText({ llm, models: ['m'], words: 'a game', onReady: () => { ready += 1; } });
    pt.stop();
    await pt.done;
    assert.equal(ready, 0);
    assert.equal(pt.lineFor('generating'), null);
});

test('stageStatus: the line goes in message, detail and stageText; without one the old event is unchanged', () => {
    const plain = stageStatus('generating');
    assert.equal(plain.stageText, undefined);
    assert.equal(plain.message, 'Writing your app');
    const s = stageStatus('generating', { text: LINES.generating });
    assert.equal(s.stageText, LINES.generating);
    assert.equal(s.message, LINES.generating);
    assert.equal(s.detail, LINES.generating);
    assert.equal(s.phase, 'generate', 'old clients still read the phase');
});

test('tracker.refresh: same stage reported again with a newer seq; nothing before the first stage', () => {
    const seen = [];
    const t = createStageTracker((stage, seq) => seen.push([stage, seq]));
    t.refresh();
    assert.deepEqual(seen, []);
    t.generating();
    t.refresh();
    assert.deepEqual(seen, [['generating', 1], ['generating', 2]]);
});

test('createStageReporter: generic first, then the app line on the same stage; later stages carry their line; posts text to the API', async () => {
    const sse = [];
    const posts = [];
    const fetchImpl = async (url, init) => { posts.push(JSON.parse(init.body)); return { ok: true }; };
    const llm = fakeLlm(reply(LINES), { delayMs: 10 });
    const stages = createStageReporter({ enabled: true, llm, models: ['m'], words: 'a shop', sse: (ev) => sse.push(ev), progressUrl: 'https://api/x/progress', secret: 's', fetchImpl, log: () => {} });
    stages.generating();
    assert.equal(sse[0].stageText, undefined, 'the line is not there yet: the generic text');
    await stages.text.done;
    assert.equal(sse[1].stage, 'generating');
    assert.equal(sse[1].stageText, LINES.generating);
    const check = stages.wrapCheck(async () => ({ ok: true }));
    await check();
    assert.equal(sse[2].stage, 'checking');
    assert.equal(sse[2].stageText, LINES.checking);
    await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(posts.map((p) => [p.stage, p.seq, p.text ?? null]), [['generating', 1, null], ['generating', 2, LINES.generating], ['checking', 3, LINES.checking]]);
    stages.stop();
});

test('createStageReporter: switched off it makes no call and sends exactly the old events', async () => {
    const sse = [];
    const llm = fakeLlm(reply(LINES));
    const stages = createStageReporter({ enabled: false, llm, models: ['m'], words: 'a shop', sse: (ev) => sse.push(ev), log: () => {} });
    stages.generating();
    await stages.text.done;
    assert.equal(llm.calls.length, 0);
    assert.deepEqual(sse, [stageStatus('generating')]);
});

test('createStageReporter: a change keeps "Making your change" as its generic text', async () => {
    const sse = [];
    const stages = createStageReporter({ enabled: true, change: true, llm: fakeLlm('', { fail: true }), models: ['m'], words: 'make it blue', sse: (ev) => sse.push(ev), log: () => {} });
    stages.generating();
    await stages.text.done;
    assert.equal(sse.length, 1);
    assert.equal(sse[0].message, 'Making your change');
});
