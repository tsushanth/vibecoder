import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The funnel query in the docs cannot run here (no Postgres), so this only checks that it keeps the two properties a review found missing:
// "first build" is the person's first new build EVER (the DISTINCT ON runs over every new build, and the flag-on tag is checked afterwards,
// not inside the DISTINCT ON), and Telegram, SMS and API callers are excluded. It is a guard against someone editing the SQL back, not a test of the SQL.
const doc = readFileSync(fileURLToPath(new URL('../../../docs/language-first-chips.md', import.meta.url)), 'utf8');
const sql = doc.match(/```sql\n([\s\S]*?)```/)?.[1] ?? '';

test('the funnel query takes the first new build ever, then keeps it only if it carries the flag-on tags', () => {
    assert.ok(sql.length > 500, 'found the sql block');
    const firstEver = sql.match(/first_ever as \(([\s\S]*?)\),\s*first_build/)?.[1] ?? '';
    assert.match(firstEver, /distinct on \(user_id\)/);
    assert.match(firstEver, /build_kind' = 'new'/);
    assert.doesNotMatch(firstEver, /prompt_lang/, 'the flag-on filter must not run inside the DISTINCT ON (that would take the first flag-on build)');
    const firstBuild = sql.match(/first_build as \(([\s\S]*?)\)\s*select/)?.[1] ?? '';
    assert.match(firstBuild, /props \? 'prompt_lang'/);
});

test('the funnel query excludes chat and API callers and accounts older than the events', () => {
    assert.match(sql, /props->>'source' in \('web', 'android'\)/);
    assert.doesNotMatch(sql, /telegram|'sms'|'api'/);
    assert.match(sql, /join users u on u\.user_id = f\.user_id and u\.created_at >= :flag_on_at/);
    assert.match(sql, /group by 1, 2, 3, 4/);
});

test('the docs say success is a working published app, not just a published one, and use Wilson intervals', () => {
    assert.match(doc, /published AND the app does what the chip says/);
    assert.match(doc, /Wilson 95% intervals/);
    assert.doesNotMatch(doc, /plus or minus 5 points/i);
    assert.match(doc, /0\.9 to 23\.6/);
});

test('the docs call the randomised comparison landing placement, not "chips versus no chips", and own up to the layout shift', () => {
    assert.doesNotMatch(doc, /chips versus no chips/i, 'the control arm still gets the chips on the Create page');
    assert.match(doc, /landing placement/i);
    assert.match(doc, /Create page one step later/);
    assert.match(doc, /Known limit: the layout still shifts/);
    assert.match(doc, /44 px/);
    assert.match(doc, /136 px/);
});

test('the docs do not claim the rule of three is within a tenth of a point at small n (it is 15.0 against 13.9 at n = 20)', () => {
    assert.doesNotMatch(doc, /within a tenth of a point\)/);
    assert.match(doc, /15\.0% at n = 20/);
    assert.match(doc, /6\.0% at n = 50/);
    // the numbers themselves
    const exact = (n) => (1 - 0.05 ** (1 / n)) * 100;
    assert.equal(exact(20).toFixed(1), '13.9');
    assert.equal(exact(50).toFixed(1), '5.8');
    assert.ok(Math.abs(300 / 100 - exact(100)) < 0.1 && Math.abs(300 / 200 - exact(200)) < 0.1);
});
