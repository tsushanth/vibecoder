import test from 'node:test';
import assert from 'node:assert/strict';
import { askEnabled, normalizeQuestion, askedState, answeredState, composePrompt, mayAskAgain, parseTextReply, textFallback, MAX_ANSWER_CHARS } from '../../lib/askFlow.js';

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

test('parseTextReply: only the same request with something added', () => {
    for (const s of ['make me a thing 2', 'make me a thing\n2.', 'make me a thing (2)', 'make me a thing, #2', 'make me a thing ２번']) assert.deepEqual(parseTextReply(s, state), { option: 1 }, s);
    assert.deepEqual(parseTextReply('make me a thing\nbut only a list', state), { text: 'but only a list' });
    assert.deepEqual(parseTextReply('make me a thing 4', state), { text: '4' }, 'there is no fourth option');
    for (const s of ['make me a thing', 'make me a thing ...', 'make me another thing 2', '2', `make me a thing ${'x'.repeat(MAX_ANSWER_CHARS + 1)}`]) assert.equal(parseTextReply(s, state), null, s.slice(0, 40));
});

test('textFallback numbers the options and always says how to answer', () => {
    assert.equal(textFallback(state), 'Which one?\n\n1. A: does a\n2. B\n3. C: does c\n\nAdd the number of your choice, or your own wish, to the end of your request and send it again.');
});
