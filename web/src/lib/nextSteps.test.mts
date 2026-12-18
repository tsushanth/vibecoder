import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NEXT_STEP_IDS, NEXT_STEP_VIA, chipText, claimShown, shownEvent, tapNextStep, tappedEvent, type NextStepEvent } from './nextSteps.ts';
import { SUPPORTED_LOCALES } from '../i18n/locales.ts';

const server = { id: 'dark_mode', label: 'Add a dark mode', prompt: 'Add a dark mode with a switch that remembers my choice' };
const german = (id: string) => (id === 'dark_mode' ? ' Füge einen Dunkelmodus hinzu ' : undefined);
const none = () => undefined;

test('a chip shows and sends the site\'s sentence when there is one in the visitor\'s language', () => {
  assert.deepEqual(chipText(server, german), { shown: 'Füge einen Dunkelmodus hinzu', send: 'Füge einen Dunkelmodus hinzu' });
});

test('without a sentence for the id (unknown id, or none in the language) the server\'s label is shown and its prompt is sent', () => {
  assert.deepEqual(chipText(server, none), { shown: server.label, send: server.prompt });
  const unknown = { id: 'something_new', label: 'Do a new thing', prompt: 'Do a new thing in full' };
  assert.deepEqual(chipText(unknown, german), { shown: 'Do a new thing', send: 'Do a new thing in full' });
  assert.deepEqual(chipText(server, () => '   '), { shown: server.label, send: server.prompt });
});

test('an id that is not a plain key is never looked up, and a raw id is never shown', () => {
  const asked: string[] = [];
  const odd = { id: 'ideas.__proto__', label: 'Label', prompt: 'Prompt' };
  const out = chipText(odd, (id) => (asked.push(id), 'x'));
  assert.deepEqual(asked, []);
  assert.deepEqual(out, { shown: 'Label', send: 'Prompt' });
});

function tapWith(over: Partial<Parameters<typeof tapNextStep>[0]> = {}) {
  const sent: Array<[string, string]> = [];
  const events: NextStepEvent[] = [];
  const result = tapNextStep({ step: server, slot: 1, localized: none, send: (t, v) => sent.push([t, v]), report: (e) => events.push(e), disabled: false, ...over });
  return { result, sent, events };
}

test('a tap sends the prompt through the change box\'s submit with via next_step_chip, and reports the slot and the idea', () => {
  const { result, sent, events } = tapWith();
  assert.equal(result, true);
  assert.deepEqual(sent, [[server.prompt, 'next_step_chip']]);
  assert.deepEqual(events, [{ action: 'suggest_tapped', via: 'next_step_chip', slot: 1, idea: 'dark_mode' }]);
});

test('a tap in a language the site has words for sends those words', () => {
  const { sent } = tapWith({ localized: german });
  assert.deepEqual(sent, [['Füge einen Dunkelmodus hinzu', NEXT_STEP_VIA]]);
});

test('while a change is running a tap does nothing', () => {
  const { result, sent, events } = tapWith({ disabled: true });
  assert.equal(result, false);
  assert.deepEqual(sent, []);
  assert.deepEqual(events, []);
});

test('a failing report never stops the change from being sent', () => {
  const sent: string[] = [];
  tapNextStep({ step: server, slot: 0, localized: none, send: (t) => sent.push(t), report: () => { throw new Error('offline'); }, disabled: false });
  assert.deepEqual(sent, [server.prompt]);
});

test('analytics bodies: shown carries the count, tapped carries slot and idea, both say via next_step_chip', () => {
  assert.deepEqual(shownEvent(3), { action: 'suggest_shown', via: 'next_step_chip', count: 3 });
  assert.deepEqual(tappedEvent(2, 'chart'), { action: 'suggest_tapped', via: 'next_step_chip', slot: 2, idea: 'chart' });
});

test('"shown" is claimed once per set however often the chips render, and again for another set', () => {
  assert.equal(claimShown('build-1'), true);
  assert.equal(claimShown('build-1'), false);
  assert.equal(claimShown('build-1'), false);
  assert.equal(claimShown('turn-t-5'), true);
});

const part = (l: string) => JSON.parse(readFileSync(new URL(`../i18n/messages/parts/create.${l}.json`, import.meta.url), 'utf8')).create.nextSteps;

for (const l of SUPPORTED_LOCALES) {
  test(`${l}: has the "What next?" heading and a sentence for each of the ${NEXT_STEP_IDS.length} ideas`, () => {
    const mine = part(l);
    assert.ok(typeof mine.title === 'string' && mine.title.trim());
    assert.deepEqual(Object.keys(mine.ideas), [...NEXT_STEP_IDS]);
    for (const v of Object.values(mine.ideas)) assert.ok(typeof v === 'string' && (v as string).trim().length > 0);
  });
}

test('English holds the contract\'s sentences', () => {
  const en = part('en');
  assert.equal(en.title, 'What next?');
  assert.equal(en.ideas.dark_mode, 'Add a dark mode with a switch that remembers my choice');
  assert.equal(en.ideas.quiz_more, 'Add more questions and a final score screen');
  assert.equal(NEXT_STEP_IDS.length, 25);
});

test('the chips component asks for keys that exist, and the pages offer them only for the newest set', () => {
  const chips = readFileSync(new URL('../components/builder/NextStepChips.tsx', import.meta.url), 'utf8');
  assert.match(chips, /t\('title'\)/);
  assert.match(chips, /ideas\.\$\{id\}/);
  const page = readFileSync(new URL('../app/(app)/project/new/page.tsx', import.meta.url), 'utf8');
  // the first build's set is hidden once any change was asked for; a turn's set only while it is the last turn
  assert.match(page, /buildFollowUp && tweaks\.length === 0/);
  assert.match(page, /i === tweaks\.length - 1 && turn\.nextSteps/);
  // the chip goes through the change box's own submit and says how it got there
  assert.match(page, /\.\.\.\(chip && \{ via: chip\.via \}\)/);
});
