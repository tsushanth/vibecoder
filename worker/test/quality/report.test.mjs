// Stage events, failure reasons, the progress poster, plan and picture handling, the report: pure parts, no browser needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFlags, stageEvent, STAGES, failureReason, makeStageReporter, progressUrlFor, makeProgressPoster, normalizePlan, prepareImage, visionModelSet, assembleReport } from '../../lib/buildreport.js';
import { generateApp, buildMessages, planBlock } from '../../lib/generate.js';

const GOOD = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>t</title></head><body><button id="b">go</button><div id="out">${'x'.repeat(120)}</div><script>document.getElementById('b').onclick=()=>{document.getElementById('out').textContent='ok'}</script></body></html>`;
const BAD = GOOD.replace("onclick=()=>{", 'onclick=()=>{ (  ');
const block = (p, c) => `<file path="${p}">\n${c}\n</file>`;
const fakeLlm = (replies, seen = []) => { let i = 0; return { async chat(args) { seen.push(JSON.parse(JSON.stringify(args.messages))); const r = replies[Math.min(i++, replies.length - 1)]; if (r instanceof Error) throw r; return { text: r, costUsd: 0.01 }; } }; };

test('flags are off unless the variable is exactly "true"', () => {
    assert.deepEqual(Object.values(readFlags({})), [false, false, false, false, false]);
    assert.deepEqual(Object.values(readFlags({ BUILD_STAGES_ENABLED: 'TRUE', CHECK_STATUS_ENABLED: '1', PLAN_USED_ENABLED: 'yes', REFERENCE_IMAGE_ENABLED: ' true', REQUIREMENT_CHECKS_ENABLED: 'on' })), [false, false, false, false, false]);
    const on = readFlags({ BUILD_STAGES_ENABLED: 'true', REQUIREMENT_CHECKS_ENABLED: 'true' });
    assert.equal(on.stages, true); assert.equal(on.requirementChecks, true); assert.equal(on.planUsed, false);
});

test('stage events keep the phase names the shipped clients know', () => {
    const phases = Object.fromEntries(STAGES.map((s) => [s, stageEvent(s).phase]));
    assert.deepEqual(phases, { queued: 'generate', generating: 'generate', checking: 'validate', repairing: 'fix', ready: 'package', failed: 'failed' });
    assert.equal(stageEvent('nonsense'), null);
    assert.ok(stageEvent('checking').percent > stageEvent('generating').percent);
});

test('failure reasons are plain and stable, unknown causes become worker_error, a wording override wins', () => {
    for (const c of ['check_failed', 'scan_failed', 'provider_error', 'declined_text', 'no_files', 'budget', 'timeout']) {
        const r = failureReason(c);
        assert.equal(r.code, c); assert.ok(r.message.length > 20 && !/[<>{}]/.test(r.message));
    }
    assert.equal(failureReason('weird').code, 'worker_error');
    assert.equal(failureReason('constructor').code, 'worker_error');
    assert.equal(failureReason('scan_failed', { scan_failed: 'custom' }).message, 'custom');
});

test('the stage reporter sends nothing when off, dedupes repeats, never throws into the build, and maps generateApp events', async () => {
    const sent = [];
    const off = makeStageReporter({ enabled: false, send: (e) => sent.push(e) });
    off.onGenerate({ type: 'generating' }); off.emit('failed');
    assert.deepEqual(sent, []);
    const on = makeStageReporter({ enabled: true, send: (e) => sent.push(e.stage) });
    on.onGenerate({ type: 'generating', call: 1 }); on.onGenerate({ type: 'generating', call: 2 }); on.onGenerate({ type: 'checking' }); on.onGenerate({ type: 'repairing', problems: 2 }); on.onGenerate({ type: 'checking' });
    on.emit('failed', { reason: failureReason('timeout') });
    assert.deepEqual(sent, ['generating', 'checking', 'repairing', 'checking', 'failed']);
    const boom = makeStageReporter({ enabled: true, send: () => { throw new Error('x'); } });
    assert.doesNotThrow(() => boom.emit('generating'));
    const rej = makeStageReporter({ enabled: true, send: () => Promise.reject(new Error('x')) });
    assert.doesNotThrow(() => rej.emit('generating'));
});

test('progress URL comes from the callback URL only when it has the expected shape', () => {
    assert.equal(progressUrlFor('https://api.test/api/projects/abc/build-complete'), 'https://api.test/api/projects/abc/progress');
    assert.equal(progressUrlFor('https://api.test/other'), null);
    assert.equal(progressUrlFor(undefined), null);
});

test('the progress poster keeps order, sends the secret as a header, survives failures and does not post without a url', async () => {
    const calls = [];
    const fetchImpl = async (url, o) => { calls.push({ url, body: JSON.parse(o.body), secret: o.headers['x-worker-secret'] }); if (calls.length === 2) throw new Error('net'); return { ok: true }; };
    const p = makeProgressPoster({ url: 'https://api.test/p', secret: 's3', fetchImpl });
    p.post({ stage: 'generating' }); p.post({ stage: 'checking' }); p.post({ stage: 'repairing' });
    await p.flush();
    assert.deepEqual(calls.map((c) => c.body.stage), ['generating', 'checking', 'repairing']);
    assert.ok(calls.every((c) => c.secret === 's3'));
    const none = makeProgressPoster({ url: null, secret: 'x', fetchImpl: () => { throw new Error('must not be called'); } });
    await none.post({ stage: 'generating' }); await none.flush();
});

test('normalizePlan matches the backend rules', () => {
    assert.equal(normalizePlan(null), null);
    assert.equal(normalizePlan({ summary: 's', features: [] }), null);
    assert.deepEqual(normalizePlan({ summary: ' s ', features: ['a', 5, ' b '] }), { summary: 's', features: ['a', 'b'], style: 'Clean, modern, mobile-friendly' });
    const big = normalizePlan({ summary: 's'.repeat(999), style: 'y'.repeat(999), features: Array.from({ length: 20 }, () => 'f'.repeat(300)) });
    assert.deepEqual([big.summary.length, big.style.length, big.features.length, big.features[0].length], [400, 200, 8, 120]);
});

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]).toString('base64');
test('prepareImage accepts real picture bytes, names the reason otherwise, and caps the size', () => {
    const ok = prepareImage(PNG);
    assert.equal(ok.ok, true); assert.equal(ok.image.mime, 'image/png'); assert.match(ok.image.dataUrl, /^data:image\/png;base64,/);
    assert.equal(prepareImage(`data:image/png;base64,${PNG}`).ok, true);
    assert.deepEqual(prepareImage(Buffer.from('<svg></svg>').toString('base64')), { ok: false, reason: 'image_unreadable' });
    assert.deepEqual(prepareImage('not base64 !!'), { ok: false, reason: 'image_unreadable' });
    assert.deepEqual(prepareImage(undefined), { ok: false, reason: 'image_unreadable' });
    assert.deepEqual(prepareImage(PNG, { maxBytes: 10 }), { ok: false, reason: 'image_too_large' });
    assert.equal(prepareImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]).toString('base64')).image.mime, 'image/jpeg');
});

test('vision models: none unless the operator lists them', () => {
    assert.equal(visionModelSet({}).size, 0);
    assert.deepEqual([...visionModelSet({ DIRECT_VISION_MODELS: ' a/b , c/d ,' })], ['a/b', 'c/d']);
});

test('assembleReport keeps only what was reported, and nothing when there is nothing', () => {
    assert.equal(assembleReport({}), null);
    assert.equal(assembleReport({ runtime: { status: 'weird' } }), null);
    const r = assembleReport({ runtime: { status: 'skipped', reason: 'no_browser_configured' }, imageInfo: { provided: true, used: false, reason: 'model_without_image_input' }, planUsed: 3, requirements: [{ id: 'r1' }] });
    assert.deepEqual(r, { v: 1, check: { status: 'skipped', reason: 'no_browser_configured' }, image: { used: false, reason: 'model_without_image_input' }, plan: { used: true, items: 3 }, requirements: [{ id: 'r1' }] });
    assert.equal(assembleReport({ imageInfo: { provided: false } }), null);
    assert.equal(assembleReport({ runtime: { status: 'passed', reason: 'Bad Reason!' } }).check.reason, null);
});

// ---- generateApp: events, plan, image, runtime
test('generateApp: with no extras the request messages and the result are exactly what they were', async () => {
    const prompt = 'a todo app';
    const m = buildMessages({ rules: 'R', kind: 'generate', prompt });
    assert.equal(m[1].content, `Create a complete web application for this user request: "a todo app"\n\nRead the project rules above carefully.\n\nIMPORTANT RULES:\n- index.html is the entry point; every function fully implemented, no stubs or TODOs\n- All assets inline (SVG, CSS, canvas), no external resources\n- Wire up EVERY button, link and interactive element with working handlers\n- Complete game loops, full form validation and result display where relevant\n- Use localStorage to persist user data where it makes sense\n- A [SECRET:NAME] placeholder in the request stands for a credential the creator stored in the platform vault: never write the placeholder or any key value into the app's code\n- Make sensible assumptions and never ask the user questions; if the request is unsafe or impossible as stated (for example real-money trading or live third-party data), build the closest safe, useful, self-contained version such as a simulator and say so inside the app`);
    const r = await generateApp({ prompt, llm: fakeLlm([block('index.html', GOOD)]), models: ['m1'], rules: 'R' });
    assert.deepEqual(Object.keys(r).sort(), ['attempts', 'costUsd', 'files', 'fixes', 'model', 'ok']);
});

test('generateApp: onEvent reports what happened in order, including a repair; a throwing listener changes nothing', async () => {
    const ev = [];
    const llm = fakeLlm([block('index.html', BAD), block('index.html', GOOD)]);
    const r = await generateApp({ prompt: 'x', llm, models: ['m1'], rules: 'R', onEvent: (e) => ev.push(e.type) });
    assert.equal(r.ok, true); assert.equal(r.fixes, 1);
    assert.deepEqual(ev, ['generating', 'checking', 'repairing', 'checking']);
    const r2 = await generateApp({ prompt: 'x', llm: fakeLlm([block('index.html', GOOD)]), models: ['m1'], rules: 'R', onEvent: () => { throw new Error('listener bug'); } });
    assert.equal(r2.ok, true);
});

test('generateApp: falling to the next model reports generating again', async () => {
    const ev = [];
    const llm = fakeLlm([new Error('boom'), block('index.html', GOOD)]);
    const r = await generateApp({ prompt: 'x', llm, models: ['m1', 'm2'], rules: 'R', onEvent: (e) => ev.push(`${e.type}:${e.model}`) });
    assert.equal(r.model, 'm2');
    assert.deepEqual(ev, ['generating:m1', 'generating:m2', 'checking:m2']);
});

test('generateApp: the reviewed plan is added to a new-app request only', async () => {
    const plan = { summary: 'A timer', features: ['start button', 'saves laps'], style: 'dark' };
    assert.match(planBlock(plan), /- start button\n- saves laps/);
    assert.equal(planBlock(null), ''); assert.equal(planBlock({ summary: 's', features: [], style: '' }), '');
    const seen = [];
    await generateApp({ prompt: 'timer', llm: fakeLlm([block('index.html', GOOD)], seen), models: ['m1'], rules: 'R', plan });
    assert.match(seen[0][1].content, /reviewed this plan/);
    assert.match(seen[0][1].content, /instead of faking it/);
    const seen2 = [];
    await generateApp({ prompt: 'timer', kind: 'tweak', existing: { 'index.html': GOOD }, llm: fakeLlm([block('index.html', GOOD)], seen2), models: ['m1'], rules: 'R', plan });
    assert.doesNotMatch(seen2[0][1].content, /reviewed this plan/);
});

test('generateApp: a picture goes only to models listed as vision-capable, and the result says whether it was used', async () => {
    const image = { dataUrl: 'data:image/png;base64,AAAA' };
    const seen = [];
    const llm = fakeLlm([new Error('first model down'), block('index.html', GOOD)], seen);
    const r = await generateApp({ prompt: 'x', llm, models: ['text-only', 'sees'], rules: 'R', image, visionModels: new Set(['sees']) });
    assert.equal(r.imageUsed, true);
    assert.equal(typeof seen[0][1].content, 'string');                        // the text-only model got plain text
    assert.equal(seen[1][1].content[1].image_url.url, image.dataUrl);        // the vision model got the picture
    const seen2 = [];
    const r2 = await generateApp({ prompt: 'x', llm: fakeLlm([block('index.html', GOOD)], seen2), models: ['text-only'], rules: 'R', image, visionModels: new Set(['sees']) });
    assert.equal(r2.imageUsed, false); assert.equal(typeof seen2[0][1].content, 'string');
    const r3 = await generateApp({ prompt: 'x', llm: fakeLlm([block('index.html', GOOD)]), models: ['m1'], rules: 'R' });
    assert.equal('imageUsed' in r3, false);
});

test('generateApp: the check result is passed through as `runtime` on success', async () => {
    const check = async () => ({ ok: true, hasApp: true, problems: [], runtime: { status: 'skipped', reason: 'timeout' } });
    const r = await generateApp({ prompt: 'x', llm: fakeLlm([block('index.html', GOOD)]), models: ['m1'], rules: 'R', check });
    assert.deepEqual(r.runtime, { status: 'skipped', reason: 'timeout' });
});
