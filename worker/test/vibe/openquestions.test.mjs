// Questions that don't stop the build (lib/openquestions.js): built at once with defaults, the open questions reported after.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openQuestionRules, parseOpenQuestions, openQuestionsFor, createOpenQuestionsRecorder, openQuestionsOn } from '../../lib/openquestions.js';
import { QUESTIONS, BY_ID, MAX_OPEN, foldAnswer } from '../../lib/vendor/openQuestionsCatalog.js';
import { createBuildExtras } from '../../lib/buildextras.js';
import { detectSlots } from '../../lib/appslots.js';
import { generateApp } from '../../lib/generate.js';

const SHOP = 'a small shop page where people can order by WhatsApp';
const POLL = 'a team lunch poll where everyone can vote and see results';
const HABIT = 'a habit tracker with daily streaks that saves my data';
const ON = { SHARED_APPS_ENABLED: 'true', APP_SLOTS_ENABLED: 'true', OPEN_QUESTIONS_ENABLED: 'true' };
const withEnv = async (env, fn) => { const old = {}; for (const k of Object.keys(env)) { old[k] = process.env[k]; process.env[k] = env[k]; } try { return await fn(); } finally { for (const k of Object.keys(env)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } } };
const block = (o) => `<open_questions>\n${JSON.stringify(o)}\n</open_questions>`;
const APP = '<file path="index.html">\n<!doctype html><html><head><title>x</title></head><body><h1>Shop</h1><button onclick="go()">Order</button><script>function go(){}</script></body></html>\n</file>';

test('the worker copy of the catalogue is the backend file, byte for byte', () => {
    const here = fileURLToPath(new URL('../../lib/vendor/openQuestionsCatalog.js', import.meta.url));
    const source = fileURLToPath(new URL('../../../backend/lib/openQuestions/catalog.js', import.meta.url));
    if (!fs.existsSync(source)) return; // the build server has no backend folder
    assert.equal(fs.readFileSync(here, 'utf8'), fs.readFileSync(source, 'utf8'));
});

test('catalogue: unique ids, a buildable default, a change for every other option, English texts for all', () => {
    assert.equal(new Set(QUESTIONS.map((q) => q.id)).size, QUESTIONS.length);
    for (const q of QUESTIONS) {
        assert.match(q.id, /^[a-z]+\.[a-z_]+$/);
        const rec = q.options.find((o) => o.id === q.recommended);
        assert.ok(rec?.build, `${q.id}: the default builds something`);
        for (const o of q.options) {
            if (o.id !== q.recommended) assert.equal(typeof o.fold, 'string', `${q.id}.${o.id} folds in`);
            assert.equal(q.en.options[o.id]?.length, 2, `${q.id}.${o.id} has a label and a result`);
        }
        assert.ok(q.options.length > 1 || q.free, `${q.id}: an answer can change something`);
        assert.equal(Boolean(q.free), Boolean(q.en.free), `${q.id}: free text hint matches`);
    }
    // the kinds the real prompt mix needs
    for (const k of ['shop', 'poll', 'booking', 'tracker', 'game', 'ai', 'business', 'site']) assert.ok(QUESTIONS.some((q) => q.kind === k), k);
});

test('foldAnswer: the default keeps, another option or typed words become a change, bad answers are refused', () => {
    assert.deepEqual(foldAnswer('poll.voter_identity', { option: 'name' }), { keep: true });
    assert.match(foldAnswer('poll.voter_identity', { option: 'signin' }).prompt, /sign in with an emailed code/);
    assert.match(foldAnswer('shop.whatsapp_number', { text: 'my number is +44 7700 900123' }).prompt, /WHATSAPP_NUMBER = '447700900123'/);
    assert.deepEqual(foldAnswer('shop.whatsapp_number', { text: 'call me maybe' }), { error: 'not_usable' });
    assert.deepEqual(foldAnswer('poll.voter_identity', { text: 'whatever' }), { error: 'no_free_text' });
    assert.deepEqual(foldAnswer('nope', { option: 'x' }), { error: 'unknown_question' });
    assert.deepEqual(foldAnswer('game.scores', { option: 'x' }), { error: 'unknown_option' });
    assert.deepEqual(foldAnswer('shop.products', { text: '   ' }), { error: 'empty_answer' });
    assert.match(foldAnswer('shop.products', { text: 'Sourdough "loaves"\n and buns' }).prompt, /"Sourdough \\"loaves\\" and buns"/);
});

test('rules: every question with its default, and the block format', () => {
    const r = openQuestionRules();
    assert.match(r, /Never stop to ask/);
    for (const q of QUESTIONS) assert.ok(r.includes(`"${q.id}"`), q.id);
    assert.match(r, /<open_questions>/);
    assert.match(r, new RegExp(`at most ${MAX_OPEN}`));
});

test('parseOpenQuestions: reads the block outside files, drops unknown ids and repeats, checks the language', () => {
    assert.deepEqual(parseOpenQuestions(`${APP}\n${block({ language: 'es', ids: ['shop.products', 'nope', 'shop.products', 'app.name'] })}`), { language: 'es', ids: ['shop.products', 'app.name'] });
    assert.equal(parseOpenQuestions(`<file path="a.js">${block({ language: 'en', ids: ['shop.products'] })}</file>`), null, 'text inside a file is the app\'s own');
    assert.equal(parseOpenQuestions('no block'), null);
    assert.equal(parseOpenQuestions('<open_questions>{not json}</open_questions>'), null);
    assert.deepEqual(parseOpenQuestions(block({ language: 'english; drop table', ids: 'x' })), { language: null, ids: [] });
    assert.deepEqual(parseOpenQuestions(block({ language: 'zh-TW', ids: [] })), { language: 'zh-TW', ids: [] });
});

test('openQuestionsFor: the WhatsApp and poll floor, at most three, never a question the request answered', () => {
    const shop = detectSlots(SHOP);
    assert.deepEqual(openQuestionsFor({ language: 'en', ids: ['shop.products', 'app.name', 'shop.whatsapp_number'] }, shop).ids, ['shop.whatsapp_number', 'shop.products', 'app.name']);
    assert.deepEqual(openQuestionsFor(null, shop), { language: 'en', ids: ['shop.whatsapp_number'] }, 'the floor holds without a block');
    const given = detectSlots('a bakery page, orders by WhatsApp to +34 600 123 456');
    assert.deepEqual(openQuestionsFor({ language: 'en', ids: ['shop.whatsapp_number', 'shop.products'] }, given).ids, ['shop.products'], 'the number was given');
    const poll = detectSlots(POLL, { group: { identity: 'name' } });
    assert.deepEqual(openQuestionsFor({ language: 'en', ids: ['poll.choices'] }, poll).ids, ['poll.voter_identity', 'poll.choices']);
    const said = detectSlots('a team poll where people just type a name to vote', { group: { identity: 'name' } });
    assert.deepEqual(openQuestionsFor({ language: 'en', ids: ['poll.voter_identity', 'poll.choices'] }, said).ids, ['poll.choices']);
    assert.equal(openQuestionsFor({ language: 'en', ids: ['game.scores', 'game.difficulty', 'app.name', 'ai.focus'] }, null).ids.length, MAX_OPEN);
    const board = detectSlots('a trivia game with a leaderboard for everyone', { group: { identity: 'name' } });
    assert.deepEqual(openQuestionsFor({ language: 'en', ids: ['game.scores', 'game.difficulty'] }, board).ids, ['poll.voter_identity', 'game.difficulty'], 'a shared leaderboard already answers "should high scores be shared?"');
    assert.equal(openQuestionsFor({ language: null, ids: [] }, detectSlots('магазин с заказом через WhatsApp')).language, 'ru', 'the request\'s script when the model gave none');
});

test('extras, switch off or a client that cannot show cards: today\'s blocking question, no open-question rules', () => withEnv({ ...ON, OPEN_QUESTIONS_ENABLED: 'false' }, async () => {
    const off = createBuildExtras({ words: SHOP, ask: true, open: true, vibeOn: true, backendOn: true });
    assert.ok(off.question, 'the switch is off: blocking as before');
    assert.equal(off.rules('R').includes('OPEN QUESTIONS'), false);
    assert.equal(off.openQuestions(), null);
    await withEnv({ OPEN_QUESTIONS_ENABLED: 'true' }, () => {
        const old = createBuildExtras({ words: SHOP, ask: true, open: false, vibeOn: true, backendOn: true });
        assert.ok(old.question, 'an old client keeps the blocking question');
        assert.equal(old.openQuestions(), null);
    });
}));

test('extras, open mode: nothing asked before, the sample default built and labelled, the questions reported', () => withEnv(ON, async () => {
    const x = createBuildExtras({ words: SHOP, ask: true, open: true, vibeOn: true, backendOn: true });
    assert.equal(x.question, null, 'the build starts at once');
    const rules = x.rules('R');
    assert.match(rules, /OPEN QUESTIONS/);
    assert.match(rules, /const WHATSAPP_IS_SAMPLE = true/, 'the sample number default');
    assert.equal(x.finish({ 'index.html': '<body></body>' })['index.html'].includes('vibe-sample-notice'), true, 'the maker-only reminder');
    const llm = x.wrapLlm({ calls: 0, async chat() { this.calls += 1; return { text: `${APP}\n${block({ language: 'en', ids: ['shop.products', 'app.name'] })}`, costUsd: 0 }; } });
    const r = await generateApp({ prompt: SHOP, llm, models: ['m'], rules: rules, check: async () => ({ ok: true }) });
    assert.equal(r.ok, true);
    assert.deepEqual(x.openQuestions(), { language: 'en', ids: ['shop.whatsapp_number', 'shop.products', 'app.name'] });
    assert.deepEqual(x.record().openQuestions, ['shop.whatsapp_number', 'shop.products', 'app.name']);
    // a change is never in open mode
    assert.equal(createBuildExtras({ kind: 'tweak', words: SHOP, open: true }).openQuestions(), null);
}));

test('the poll in open mode: built with typed names at once, the identity question reported', () => withEnv(ON, () => {
    const x = createBuildExtras({ words: POLL, ask: true, open: true, vibeOn: true, backendOn: true });
    assert.equal(x.question, null);
    assert.deepEqual(x.planOptions, { shared: true, identity: 'name' });
    assert.deepEqual(x.openQuestions().ids, ['poll.voter_identity']);
}));

test('the habit tracker: nothing deterministic; the model\'s own choice stands', () => withEnv(ON, async () => {
    const x = createBuildExtras({ words: HABIT, open: true, vibeOn: true, backendOn: true });
    assert.equal(x.openQuestions().ids.length, 0);
    const rec = createOpenQuestionsRecorder();
    const llm = rec.wrapLlm({ chat: async () => ({ text: block({ language: 'en', ids: ['tracker.storage'] }) }), isOpen: () => false });
    await llm.chat({});
    assert.equal(llm.isOpen('x'), false, 'other methods pass through');
    assert.deepEqual(rec.parsed, { language: 'en', ids: ['tracker.storage'] });
    assert.ok(BY_ID['tracker.storage']);
    assert.equal(openQuestionsOn({ OPEN_QUESTIONS_ENABLED: 'yes' }), false);
}));
