// App-specific progress lines from the build server (worker lib/progressText.js): kept with the stage they describe.
import './../helpers/env.mjs';
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { stubSupabase } from '../helpers/supabaseStub.mjs';
import { cleanStageText, progressTextOn } from '../../lib/progressText.js';
const { supabase } = await import('../../config/database.js');
stubSupabase(supabase, () => ({ data: [], error: null }));
const { _internals: I } = await import('../../routes/projects.routes.js');

const LINE = 'Setting up the menu, the cart and the WhatsApp order…';
let saved;
beforeEach(() => { I.buildProgress.clear(); saved = process.env.PROGRESS_TEXT_ENABLED; process.env.PROGRESS_TEXT_ENABLED = 'true'; });
afterEach(() => { if (saved === undefined) delete process.env.PROGRESS_TEXT_ENABLED; else process.env.PROGRESS_TEXT_ENABLED = saved; });

test('switch: on only when exactly "true"', () => {
    assert.equal(progressTextOn({ PROGRESS_TEXT_ENABLED: 'true' }), true);
    for (const v of [undefined, '', 'TRUE', '1']) assert.equal(progressTextOn({ PROGRESS_TEXT_ENABLED: v }), false);
});

test('cleanStageText: one plain line, bounded; anything else is null', () => {
    assert.equal(cleanStageText(LINE), LINE);
    assert.equal(cleanStageText(' a\nb '), 'a b');
    assert.equal(cleanStageText('go to https://evil.example now'), 'go to now');
    assert.equal(cleanStageText('<script>x</script>menu'), 'xmenu');
    assert.equal(cleanStageText(''), null);
    assert.equal(cleanStageText({}), null);
    assert.equal(cleanStageText('...'), null);
    assert.ok(Array.from(cleanStageText('ж'.repeat(400))).length <= 120);
});

test('the worker\'s line is kept with its stage: shown as detail and stageText while that stage lasts', () => {
    I.progressStart('p');
    I.progressRecord('p', { stage: 'generating', seq: 1 });
    let p = I.buildProgressPayload({ status: 'building', createdAt: null, entry: I.buildProgress.get('p') });
    assert.equal(p.stageText, undefined, 'generic until the line arrives');
    assert.equal(p.detail, 'Writing your app');
    I.progressRecord('p', { stage: 'generating', seq: 2, text: LINE });
    p = I.buildProgressPayload({ status: 'building', createdAt: null, entry: I.buildProgress.get('p') });
    assert.equal(p.stage, 'generating');
    assert.equal(p.stageText, LINE);
    assert.equal(p.detail, LINE);
    assert.equal(p.events.at(-1).message, LINE);
    // the next stage without a line falls back to its generic text, never to the old stage's line
    I.progressRecord('p', { stage: 'checking', seq: 3 });
    p = I.buildProgressPayload({ status: 'building', createdAt: null, entry: I.buildProgress.get('p') });
    assert.equal(p.stageText, undefined);
    assert.equal(p.detail, 'Checking that your app works');
    I.progressRecord('p', { stage: 'checking', seq: 4, text: 'Opening the shop in a test browser to check it…' });
    p = I.buildProgressPayload({ status: 'building', createdAt: null, entry: I.buildProgress.get('p') });
    assert.equal(p.stageText, 'Opening the shop in a test browser to check it…');
});

test('a line that arrives late (older seq) is dropped like any late update', () => {
    I.progressStart('p');
    I.progressRecord('p', { stage: 'checking', seq: 3 });
    I.progressRecord('p', { stage: 'generating', seq: 2, text: LINE });
    const p = I.buildProgressPayload({ status: 'building', createdAt: null, entry: I.buildProgress.get('p') });
    assert.equal(p.stage, 'checking');
    assert.equal(p.stageText, undefined);
});

test('switched off: the line is ignored, the progress is exactly as before', () => {
    process.env.PROGRESS_TEXT_ENABLED = 'false';
    I.progressStart('p');
    I.progressRecord('p', { stage: 'generating', seq: 1, text: LINE });
    const p = I.buildProgressPayload({ status: 'building', createdAt: null, entry: I.buildProgress.get('p') });
    assert.equal(p.stageText, undefined);
    assert.equal(p.detail, 'Writing your app');
});

test('done and failed builds carry no stage line', () => {
    I.progressStart('p');
    I.progressRecord('p', { stage: 'generating', seq: 1, text: LINE });
    for (const status of ['ready', 'failed']) {
        const p = I.buildProgressPayload({ status, createdAt: null, entry: I.buildProgress.get('p') });
        assert.equal(p.stageText, undefined);
    }
});

test('a line without a real stage is not kept', () => {
    I.progressStart('p');
    I.progressRecord('p', { phase: 'package', seq: 1, text: LINE });
    const p = I.buildProgressPayload({ status: 'building', createdAt: null, entry: I.buildProgress.get('p') });
    assert.equal(p.stageText, undefined);
});

test('SSE status event: the line goes to the client when on, never when off', () => {
    const ev = { type: 'status', stage: 'generating', phase: 'generate', message: LINE, detail: LINE, stageText: LINE };
    assert.equal(I.streamStatus(ev).stageText, LINE);
    process.env.PROGRESS_TEXT_ENABLED = 'false';
    const off = I.streamStatus(ev);
    assert.equal(off.stageText, undefined);
    assert.equal(off.message, LINE, 'message and detail are forwarded as they always were');
});
