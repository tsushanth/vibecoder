import test from 'node:test';
import assert from 'node:assert/strict';
import { askEnabled, mayAsk, normalizeQuestion, askedState, answeredState, composePrompt, mayAskAgain } from '../../lib/askFlow.js';

const q = normalizeQuestion({ question: 'Which one?', options: [{ label: 'A', result: 'does a' }, { label: 'B', result: '' }, { label: 'C', result: 'does c' }] });
const state = askedState(null, 'make me a thing', q);

test('the switch is off unless exactly "true"', () => {
    for (const v of [undefined, '', '1', 'TRUE', 'yes']) assert.equal(askEnabled({ ASK_THEN_BUILD_ENABLED: v }), false);
    assert.equal(askEnabled({ ASK_THEN_BUILD_ENABLED: 'true' }), true);
});

test('normalizeQuestion bounds model text and refuses unusable shapes', () => {
    for (const raw of [null, {}, { question: 'x', options: [] }, { question: '', options: [{ label: 'a' }, { label: 'b' }] }, { question: 'x', options: [{ label: 'a' }, { label: '  ' }] }]) assert.equal(normalizeQuestion(raw), null);
    const long = normalizeQuestion({ question: `see https://x.test/p\nnow ${'😀'.repeat(400)}`, options: Array.from({ length: 9 }, (_, i) => ({ label: `o${i}`, result: 'r'.repeat(999) })) });
    assert.equal(long.options.length, 4); assert.equal(long.options[0].result.length, 240);
    assert.equal(Array.from(long.question).length, 300); assert.ok(!/https|\n/.test(long.question)); assert.ok(long.question.isWellFormed());
});

test('composePrompt keeps the original words and adds each answer', () => {
    assert.equal(composePrompt(state), 'make me a thing');
    const one = answeredState(state, { option: 0 });
    assert.match(composePrompt(one), /^make me a thing\n\n.*\nYou asked: Which one\?\nThe person chose: A \(does a\)$/s);
    const two = answeredState(askedState(one, 'ignored', q), { text: 'something blue' });
    assert.equal(two.base, 'make me a thing'); assert.equal(two.round, 2);
    assert.match(composePrompt(two), /The person chose: A[\s\S]*in their own words: something blue/);
});

test('mayAskAgain: never after a chosen option; after typed answers until the third question', () => {
    assert.equal(mayAskAgain(null), true);
    assert.equal(mayAskAgain(answeredState(state, { option: 2 })), false);
    assert.equal(mayAskAgain(answeredState(state, { text: 'x' })), true);
    assert.equal(mayAskAgain({ ...answeredState(state, { text: 'x' }), round: 3 }), false);
});

test('mayAsk needs the switch and a client that says it can show a question', () => {
    const on = { ASK_THEN_BUILD_ENABLED: 'true' };
    assert.equal(mayAsk({ body: { capabilities: ['ask'] } }, on), true);
    assert.equal(mayAsk({ query: { ask: '1' }, body: {} }, on), true);
    for (const req of [{ body: {}, headers: { 'x-platform': 'android' } }, { body: { capabilities: 'ask' } }, { body: { source: 'telegram' } }]) assert.equal(mayAsk(req, on), false);
    assert.equal(mayAsk({ body: { capabilities: ['ask'] } }, {}), false);
});

test('staleQuestionAction: wait under 30 minutes or when unreadable, close when a later build exists, else build', async () => {
    const { staleQuestionAction, AUTO_ANSWER_AFTER_MS, autoAnswerEnabled } = await import('../../lib/askFlow.js');
    const now = Date.parse('2026-12-25T12:00:00Z');
    const state = (minsAgo) => ({ base: 'x', options: [{ label: 'A' }, { label: 'B' }], round: 1, askedAt: new Date(now - minsAgo * 60_000).toISOString() });
    assert.equal(AUTO_ANSWER_AFTER_MS, 30 * 60_000);
    assert.equal(staleQuestionAction(state(29), { newer: false, now }), 'wait');
    assert.equal(staleQuestionAction(state(31), { newer: false, now }), 'build');
    assert.equal(staleQuestionAction(state(31), { newer: true, now }), 'close');
    assert.equal(staleQuestionAction(null, { now }), 'wait');
    assert.equal(staleQuestionAction({ ...state(31), options: [] }, { now }), 'wait');
    assert.equal(staleQuestionAction({ ...state(31), askedAt: 'nope' }, { now }), 'wait');
    assert.equal(autoAnswerEnabled({ ASK_THEN_BUILD_ENABLED: 'true' }), true);
    assert.equal(autoAnswerEnabled({ ASK_THEN_BUILD_ENABLED: 'true', QUESTION_AUTO_ANSWER: 'OFF' }), false);
    assert.equal(autoAnswerEnabled({}), false);
});

test('autoChoice / changedState: only a fresh, unchanged auto answer; the switch replaces it', async () => {
    const { autoChoice, changedState, autoNoticeText } = await import('../../lib/askFlow.js');
    const base = { base: 'x', question: 'Q?', options: [{ label: 'A', result: 'a' }, { label: 'B', result: 'b' }], round: 1, answers: [{ question: 'Q?', label: 'A', result: 'a' }], autoAnsweredAt: 't' };
    assert.equal(autoChoice(base), null, 'backlog: not fresh');
    const fresh = { ...base, autoFresh: true };
    assert.deepEqual(autoChoice(fresh), { question: 'Q?', options: base.options, round: 1, chosen: 0, label: 'A', notice: autoNoticeText('A') });
    assert.equal(autoNoticeText('A'), "You didn't answer, so we built the first option: A. Tap to change it.");
    const changed = changedState(fresh, { option: 1 });
    assert.deepEqual(changed.answers, [{ question: 'Q?', label: 'B', result: 'b' }]);
    assert.equal(autoChoice(changed), null);
});

test('restoredAfterFailedChange: only a change, back to the automatic answer', async () => {
    const { changedState, restoredAfterFailedChange, autoChoice } = await import('../../lib/askFlow.js');
    const fresh = { base: 'x', question: 'Q?', options: [{ label: 'A', result: 'a' }, { label: 'B', result: 'b' }], round: 1, answers: [{ question: 'Q?', label: 'A', result: 'a' }], autoAnsweredAt: 't', autoFresh: true };
    assert.equal(restoredAfterFailedChange(fresh), null);
    assert.equal(restoredAfterFailedChange(null), null);
    const back = restoredAfterFailedChange(changedState(fresh, { option: 1 }));
    assert.deepEqual(back.answers, fresh.answers); assert.ok(back.changeFailedAt);
    assert.equal(autoChoice(back).label, 'A', 'can be changed again');
});
