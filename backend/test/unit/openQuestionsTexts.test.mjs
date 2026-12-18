import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { TEXT_LANGUAGES, questionTexts, textLanguage } from '../../lib/openQuestions/index.js';
import { QUESTIONS } from '../../lib/openQuestions/catalog.js';

const dir = new URL('../../lib/openQuestions/texts/', import.meta.url);

test('every shipped language has a complete, marked translation of every question', () => {
    for (const lang of TEXT_LANGUAGES.filter((l) => l !== 'en')) {
        const t = JSON.parse(fs.readFileSync(new URL(`${lang}.json`, dir), 'utf8'));
        assert.match(t._note, /Machine-translated/, `${lang} is marked as a machine translation`);
        for (const q of QUESTIONS) {
            const tq = t[q.id];
            assert.ok(tq && typeof tq.question === 'string' && tq.question.trim(), `${lang} ${q.id} question`);
            for (const o of q.options) assert.ok(Array.isArray(tq.options?.[o.id]) && tq.options[o.id].length === 2 && tq.options[o.id].every((s) => typeof s === 'string' && s.trim()), `${lang} ${q.id}.${o.id}`);
            if (q.free) assert.ok(typeof tq.free === 'string' && tq.free.trim(), `${lang} ${q.id} free`);
            assert.doesNotMatch(JSON.stringify(tq), /[<>]/, `${lang} ${q.id} has no markup`);
        }
        assert.ok(JSON.stringify(t['shop.whatsapp_number']).includes('+1 202 555 0123'), `${lang} keeps the sample number`);
    }
    assert.equal(fs.readdirSync(dir).length, TEXT_LANGUAGES.length - 1, 'no stray text files');
});

test('client language tags map onto the shipped texts', () => {
    assert.equal(textLanguage('pt-BR'), 'pt');
    assert.equal(textLanguage('in'), 'id');
    assert.equal(textLanguage('iw'), 'he');
    assert.equal(textLanguage('zh-Hant'), 'zh-TW');
    assert.equal(textLanguage('b+zh+Hant'), 'zh-TW');
    assert.equal(textLanguage('zh-HK'), 'zh-HK');
    assert.notEqual(questionTexts('poll.voter_identity', 'ja').question, questionTexts('poll.voter_identity', 'en').question);
});
