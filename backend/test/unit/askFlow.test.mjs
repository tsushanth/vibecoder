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
