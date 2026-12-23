import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pictureNeed, wantsPictures, AI_IMAGE_MUST_RULE, withAiImageTurn, INLINE_LINE, aiImagesConfig, aiImagesFor, aiImagesOn, createImageLedger, addAiImages, imageRefs, readManifest, refused, imagePrompt, requestImage, shrinkImage, withAiImageRules, placeholderFor, CEILING, EST_USD } from '../lib/aiimages.js';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9]);
const cfg = (over = {}) => ({ ...aiImagesConfig({ AI_IMAGES_ENABLED: 'true' }), ...over });
const okFetch = (calls, { cost = 0.009, status = 200 } = {}) => async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    if (status !== 200) return { ok: false, status, text: async () => '{"error":{}}' };
    return { ok: true, status: 200, text: async () => JSON.stringify({ data: [{ b64_json: JPEG.toString('base64'), media_type: 'image/jpeg' }], usage: { cost } }) };
};
const shrink = (b) => Buffer.concat([Buffer.from('small:'), b.subarray(0, 4)]);
const app = (names, manifest) => ({
    'index.html': `<html><body>${names.map((n) => `<img src="images/${n}.jpg" alt="${n}">`).join('')}</body></html>`,
    ...(manifest && { 'images.json': JSON.stringify(manifest) }),
});

test('off unless AI_IMAGES_ENABLED is exactly "true"; settings can only lower the ceilings', () => {
    assert.equal(aiImagesOn({}), false);
    assert.equal(aiImagesOn({ AI_IMAGES_ENABLED: '1' }), false);
    assert.equal(aiImagesOn({ AI_IMAGES_ENABLED: 'true' }), true);
    const hi = aiImagesConfig({ AI_IMAGES_ENABLED: 'true', AI_IMAGES_DAILY_USD: '50', AI_IMAGES_PER_BUILD: '10', AI_IMAGES_PER_USER_DAY: '100' });
    assert.equal(hi.dailyUsd, CEILING.dailyUsd);
    assert.equal(hi.perBuild, 3);
    assert.equal(hi.perUserDay, 6);
    const lo = aiImagesConfig({ AI_IMAGES_DAILY_USD: '0.25', AI_IMAGES_PER_BUILD: '1' });
    assert.equal(lo.dailyUsd, 0.25);
    assert.equal(lo.perBuild, 1);
    assert.equal(withAiImageRules('R', false), 'R');
    assert.match(withAiImageRules('R', true), /images\.json/);
});

test('refs and manifest are read leniently', () => {
    const files = { 'index.html': '<img src="images/hero.jpg"><div style="background:url(images/shop-1.jpg)">', 'app.js': "const p=[{img:'images/mug.jpg'},{img:'images/hero.jpg'}]", 'x.png': 'images/no.jpg' };
    assert.deepEqual(imageRefs(files), ['hero', 'shop-1', 'mug']);
    assert.deepEqual(readManifest({ 'images.json': 'not json' }), {});
    const m = readManifest({ 'images.json': JSON.stringify({ hero: 'a sunny cafe', 'images/mug.jpg': { shows: 'a white mug', shape: 'square' }, 'Bad Name': 'x', empty: '' , odd: { shows: 'y', shape: 'round' } }) });
    assert.deepEqual(m, { hero: { shows: 'a sunny cafe', shape: 'wide' }, mug: { shows: 'a white mug', shape: 'square' }, odd: { shows: 'y', shape: 'wide' } });
});

test('refusal list catches people, minors, sex, violence, brands; ordinary scenes pass', () => {
    for (const bad of ['portrait of a famous actor', 'two kids playing', 'a naked figure', 'a man holding a gun', 'Nike shoes on a shelf', 'a selfie of me']) assert.equal(refused(bad), true, bad);
    for (const ok of ['a bowl of apples on a wooden table', 'a cozy bakery counter with croissants', 'a skilled barista pouring latte art', 'a mountain lake at sunrise']) assert.equal(refused(ok), false, ok);
    assert.match(imagePrompt('a cozy cafe.'), /^a cozy cafe\. .*No text/);
});

test('a build with descriptions gets real pictures, images.json is removed, cost is counted', async () => {
    const calls = [];
    const ledger = createImageLedger({ config: cfg() });
    const { files, report } = await addAiImages(app(['hero', 'mug'], { hero: 'a sunny cafe', mug: { shows: 'a white mug', shape: 'square' } }), { config: cfg(), ledger, userId: 'u1', apiKey: 'k', fetchImpl: okFetch(calls), shrink });
    assert.equal(files['images.json'], undefined);
    assert.ok(Buffer.isBuffer(files['images/hero.jpg']) && files['images/hero.jpg'].toString().startsWith('small:'));
    assert.equal(report.generated, 2);
    assert.equal(report.placeholders, 0);
    assert.equal(report.costUsd, 0.018);
    assert.equal(calls.length, 2);
    assert.ok(calls.every((c) => c.url.endsWith('/images')));
    assert.equal(calls.find((c) => /mug/.test(c.body.prompt)).body.aspect_ratio, '1:1');
    // only the description is sent: no request, no files
    assert.ok(calls.every((c) => !/<img|index\.html/.test(c.body.prompt)));
    const s = ledger.summary();
    assert.equal(s.generated, 2);
    assert.equal(s.spentUsd, 0.018);
});

test('at most 3 per build; the rest and undescribed refs get placeholders', async () => {
    const calls = [];
    const names = ['a', 'b', 'c', 'd', 'e'];
    const manifest = Object.fromEntries(names.slice(0, 4).map((n) => [n, `a picture of a lake ${n}`]));
    const ledger = createImageLedger({ config: cfg() });
    const { files, report } = await addAiImages(app(names, manifest), { config: cfg(), ledger, userId: 'u', apiKey: 'k', fetchImpl: okFetch(calls), shrink });
    assert.equal(calls.length, 3);
    assert.equal(report.generated, 3);
    assert.equal(report.capped, 1);
    assert.equal(report.placeholders, 2);
    for (const n of names) assert.ok(Buffer.isBuffer(files[`images/${n}.jpg`]), n);
});

test('daily money cap across users: reservations count, calls stop, placeholders fill in', async () => {
    const config = cfg({ dailyUsd: EST_USD * 2 + 0.001 });
    const ledger = createImageLedger({ config });
    const calls = [];
    const r1 = await addAiImages(app(['a', 'b', 'c'], { a: 'a lake', b: 'a hill', c: 'a field' }), { config, ledger, userId: 'u1', apiKey: 'k', fetchImpl: okFetch(calls, { cost: 0.012 }), shrink });
    assert.equal(calls.length, 2);
    assert.equal(r1.report.capped, 1);
    assert.match(r1.report.causes, /daily_cap/);
    const r2 = await addAiImages(app(['x'], { x: 'a tree' }), { config, ledger, userId: 'u2', apiKey: 'k', fetchImpl: okFetch(calls), shrink });
    assert.equal(calls.length, 2);
    assert.equal(r2.report.placeholders, 1);
    assert.equal(ledger.room('u3').ok, false);
    assert.ok(ledger.summary().capHits >= 2);
});

test('per-user cap: 6 a day, other users unaffected', async () => {
    const config = cfg();
    const ledger = createImageLedger({ config });
    const calls = [];
    const m = { a: 'a lake', b: 'a hill', c: 'a field' };
    await addAiImages(app(['a', 'b', 'c'], m), { config, ledger, userId: 'same', apiKey: 'k', fetchImpl: okFetch(calls), shrink });
    await addAiImages(app(['a', 'b', 'c'], m), { config, ledger, userId: 'same', apiKey: 'k', fetchImpl: okFetch(calls), shrink });
    assert.equal(ledger.room('same').reason, 'user_cap');
    const third = await addAiImages(app(['a'], m), { config, ledger, userId: 'same', apiKey: 'k', fetchImpl: okFetch(calls), shrink });
    assert.equal(third.report.generated, 0);
    assert.equal(third.report.placeholders, 1);
    assert.equal(ledger.room('other').ok, true);
    assert.equal(calls.length, 6);
});

test('provider failure tries the next model; a refusal (400) does not; never throws', async () => {
    const ledger = createImageLedger({ config: cfg() });
    let n = 0;
    const flaky = async (url, init) => { n += 1; return n === 1 ? { ok: false, status: 502, text: async () => '' } : okFetch([])(url, init); };
    const a = await addAiImages(app(['a'], { a: 'a lake' }), { config: cfg(), ledger, userId: 'u', apiKey: 'k', fetchImpl: flaky, shrink });
    assert.equal(a.report.generated, 1);
    assert.equal(n, 2);
    const calls = [];
    const b = await addAiImages(app(['a'], { a: 'a lake' }), { config: cfg(), ledger, userId: 'u2', apiKey: 'k', fetchImpl: okFetch(calls, { status: 400 }), shrink });
    assert.equal(calls.length, 1);
    assert.equal(b.report.failed, 1);
    assert.equal(b.report.placeholders, 1);
    const boom = async () => { throw new Error('network down'); };
    const c = await addAiImages(app(['a'], { a: 'a lake' }), { config: cfg(), ledger, userId: 'u3', apiKey: 'k', fetchImpl: boom, shrink });
    assert.equal(c.report.failed, 1);
    assert.ok(Buffer.isBuffer(c.files['images/a.jpg']));
});

test('refused descriptions are never sent', async () => {
    const calls = [];
    const ledger = createImageLedger({ config: cfg() });
    const r = await addAiImages(app(['a'], { a: 'a famous singer on stage' }), { config: cfg(), ledger, userId: 'u', apiKey: 'k', fetchImpl: okFetch(calls), shrink });
    assert.equal(calls.length, 0);
    assert.equal(r.report.refused, 1);
    assert.equal(r.report.placeholders, 1);
});

test('off, no key, or no refs: no calls; refs still resolve to placeholders; an app without refs is untouched', async () => {
    const calls = [];
    const off = await addAiImages(app(['a'], { a: 'a lake' }), { config: cfg({ enabled: false }), ledger: createImageLedger({ config: cfg() }), apiKey: 'k', fetchImpl: okFetch(calls), shrink });
    assert.equal(calls.length, 0);
    assert.ok(Buffer.isBuffer(off.files['images/a.jpg']));
    assert.equal(off.report.causes, 'off');
    const nokey = await addAiImages(app(['a'], { a: 'a lake' }), { config: cfg(), ledger: createImageLedger({ config: cfg() }), apiKey: '', fetchImpl: okFetch(calls), shrink });
    assert.equal(calls.length, 0);
    assert.equal(nokey.report.causes, 'no_key');
    const plain = { 'index.html': '<p>hi</p>' };
    const none = await addAiImages(plain, { config: cfg(), ledger: createImageLedger({ config: cfg() }), apiKey: 'k', fetchImpl: okFetch(calls), shrink });
    assert.deepEqual(none.files, plain);
    assert.equal(none.report, null);
});

test('a shrink failure is a failure with a placeholder, and its cost is still booked', async () => {
    const ledger = createImageLedger({ config: cfg() });
    const r = await addAiImages(app(['a'], { a: 'a lake' }), { config: cfg({ models: ['m1'] }), ledger, userId: 'u', apiKey: 'k', fetchImpl: okFetch([]), shrink: () => null });
    assert.equal(r.report.failed, 1);
    assert.equal(r.report.placeholders, 1);
    assert.equal(ledger.summary().spentUsd, 0.009);
});

test('the ledger survives a restart within the day and resets the next day', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiimg-'));
    const file = path.join(dir, 'ledger.json');
    let t = Date.parse('2026-12-22T10:00:00Z');
    const config = cfg();
    const a = createImageLedger({ file, config, now: () => t });
    const { token } = a.reserve('u');
    a.settle(token, { ok: true, costUsd: 0.5 });
    const b = createImageLedger({ file, config, now: () => t });
    assert.equal(b.summary().spentUsd, 0.5);
    assert.equal(b.summary().generated, 1);
    assert.equal(JSON.stringify(JSON.parse(fs.readFileSync(file, 'utf8'))).includes('"u"'), false); // user ids are hashed
    t = Date.parse('2026-12-23T00:00:01Z');
    assert.equal(b.summary().spentUsd, 0);
    fs.rmSync(dir, { recursive: true, force: true });
});

test('a timeout books the estimate (it may have been charged); an HTTP error books nothing', async () => {
    const slow = (url, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
    const t = await requestImage({ apiKey: 'k', model: 'm', prompt: 'p', timeoutMs: 20, fetchImpl: slow });
    assert.equal(t.cause, 'timeout');
    assert.equal(t.charged, true);
    const e = await requestImage({ apiKey: 'k', model: 'm', prompt: 'p', fetchImpl: okFetch([], { status: 500 }) });
    assert.equal(e.charged, false);
});

test('shrink: uses ImageMagick output when valid, else keeps a small JPEG stripped, else null', () => {
    const out = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(200)]);
    assert.equal(shrinkImage(JPEG, { run: () => ({ status: 0, stdout: out }) }), out);
    const kept = shrinkImage(JPEG, { run: () => { throw new Error('no convert'); } });
    assert.ok(kept && kept[0] === 0xff && kept[1] === 0xd8);
    assert.equal(shrinkImage(Buffer.from('not an image'), { run: () => ({ status: 1 }) }), null);
});

test('placeholders exist and are chosen by name', () => {
    const p = placeholderFor('hero');
    assert.ok(Buffer.isBuffer(p) && p[0] === 0xff && p[1] === 0xd8);
    assert.equal(placeholderFor('hero'), p);
    assert.equal(placeholderFor('x', []), null);
});

test('test accounts get pictures while the switch is off; nobody else does', () => {
    const off = aiImagesConfig({ AI_IMAGES_TEST_USERS: 'u-test, u-two' });
    assert.equal(aiImagesFor(off, 'u-test'), true);
    assert.equal(aiImagesFor(off, 'u-two'), true);
    assert.equal(aiImagesFor(off, 'someone'), false);
    assert.equal(aiImagesFor(off, null), false);
    assert.equal(aiImagesFor(aiImagesConfig({ AI_IMAGES_ENABLED: 'true' }), 'anyone'), true);
});

test('the build request turn: inline-assets line relaxed when alone, rule appended to a backend plan turn, nothing when off', async () => {
    const { BUILD_RULES } = await import('../lib/generate.js');
    assert.ok(BUILD_RULES.includes(INLINE_LINE), 'the line still exists in BUILD_RULES');
    assert.equal(withAiImageTurn(null, false), null);
    const plan = { replace: ['a', 'b'], rule: 'R' };
    assert.equal(withAiImageTurn(plan, false), plan);
    const alone = withAiImageTurn(null, true);
    assert.equal(alone.replace[0], INLINE_LINE);
    assert.match(alone.replace[1], /images\/<name>\.jpg/);
    const both = withAiImageTurn(plan, true);
    assert.deepEqual(both.replace, ['a', 'b']);
    assert.match(both.rule, /^R\n- Pictures:/);
});

test('requests that call for pictures get the plain rule; others the soft one; the base rule is told images/ is local', () => {
    for (const w of ['A bakery website with photos of our breads', 'landing page for my yoga studio', 'Una tienda de flores', 'a portfolio for a photographer']) assert.equal(wantsPictures(w), true, w);
    for (const w of ['a tip calculator', 'a habit tracker with streaks', 'snake game']) assert.equal(wantsPictures(w), false, w);
    assert.equal(withAiImageTurn(null, true, 'a bakery with photos').rule, AI_IMAGE_MUST_RULE);
    assert.notEqual(withAiImageTurn(null, true, 'a tip calculator').rule, AI_IMAGE_MUST_RULE);
    const r = withAiImageRules('- No external dependencies: no CDNs, no external APIs, no external fonts/images', true);
    assert.match(r, /images\/ are local files and allowed/);
});

test('the ledger is written in place when a temporary file cannot be created next to it; summary says whether it was saved', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiimg-'));
    const file = path.join(dir, 'ledger.json');
    fs.writeFileSync(file, '{}');
    fs.mkdirSync(`${file}.tmp`); // a directory where the temporary file would go: writing it fails
    const config = cfg();
    const a = createImageLedger({ file, config });
    a.count('builds');
    assert.equal(a.summary().saved, true);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).builds, 1);
    const b = createImageLedger({ file: path.join(dir, 'missing', 'x.json'), config });
    b.count('builds');
    assert.equal(b.summary().saved, false);
    assert.equal(b.summary().builds, 1);
    fs.rmSync(dir, { recursive: true, force: true });
});

test('picture need: landing pages, stores, recipe/travel/portfolio must; reference-photo games and utilities do not', () => {
    for (const w of [
        'Build a SaaS landing page with animated hero, feature cards, pricing table, testimonial carousel',
        'An online store for handmade candles', 'A recipe app with my favourite Italian dishes', 'A travel guide to Lisbon',
        'A portfolio site for an interior designer', 'A website for my yoga studio', 'A bakery website with photos of our breads',
        'Build a SaaS landing page for a team scheduling tool with an animated hero, feature cards, a pricing table and customer testimonials',
        'A landing page for my pomodoro timer app', 'An online store for budget planners',
    ]) assert.equal(pictureNeed(w), 'must', w);
    for (const w of [
        'From uploaded reference image, use the image as the ideal Board game, called African draughts',
        'A unit converter for cooking measurements', 'A tip calculator', 'A habit tracker with streaks',
        'Build a plant care app with a plant library, watering schedule reminders, growth photo journal',
        'Use the attached screenshot as the layout for a pomodoro timer',
    ]) assert.equal(pictureNeed(w), 'soft', w);
    assert.equal(withAiImageTurn(null, true, 'A SaaS landing page with a hero').rule, AI_IMAGE_MUST_RULE);
    assert.match(AI_IMAGE_MUST_RULE, /REQUIRED/);
});

test('a picture shown but not described is made from its alt text and nearby heading, within the 3-per-build cap', async () => {
    const { inferDescription } = await import('../lib/aiimages.js');
    const html = '<section><h2>Built for <em>teams</em></h2><img src="images/hero.jpg" alt="Team planning"><h3>Plan together</h3><div><img class="x" alt="Colleagues sharing a schedule on a laptop" src="images/feature-team.jpg"></div><img src="images/logo.jpg" alt="Logo"></section>';
    assert.deepEqual(inferDescription({ 'index.html': html }, 'feature-team'), { shows: 'Colleagues sharing a schedule on a laptop, for a section titled "Plan together"', shape: 'wide', inferred: true });
    assert.equal(inferDescription({ 'index.html': html }, 'logo'), null); // one-word alt
    assert.equal(inferDescription({ 'app.js': "img.src='images/x.jpg'" }, 'x'), null);

    // 2 described + 1 inferred = 3 calls; the description sent is the alt text
    const calls = [];
    const files = { 'index.html': html.replace('alt="Logo"', 'alt=""'), 'images.json': JSON.stringify({ hero: 'a team around a table', logo: 'a simple abstract mark' }) };
    const ledger = createImageLedger({ config: cfg() });
    const r = await addAiImages(files, { config: cfg(), ledger, userId: 'u', apiKey: 'k', fetchImpl: okFetch(calls), shrink });
    assert.equal(calls.length, 3);
    assert.equal(r.report.inferred, 1);
    assert.equal(r.report.generated, 3);
    assert.ok(calls.some((c) => /^Colleagues sharing a schedule/.test(c.body.prompt)));
    for (const n of ['hero', 'feature-team', 'logo']) assert.ok(Buffer.isBuffer(r.files[`images/${n}.jpg`]));

    // 3 described already: the undescribed one keeps its placeholder and no 4th call is made
    const calls2 = [];
    const full = { 'index.html': `${html}<img src="images/a.jpg" alt="x y"><img src="images/b.jpg" alt="x y">`, 'images.json': JSON.stringify({ hero: 'a lake', a: 'a hill', b: 'a field' }) };
    const r2 = await addAiImages(full, { config: cfg(), ledger: createImageLedger({ config: cfg() }), userId: 'u2', apiKey: 'k', fetchImpl: okFetch(calls2), shrink });
    assert.equal(calls2.length, 3);
    assert.equal(r2.report.inferred, undefined);
    assert.ok(Buffer.isBuffer(r2.files['images/feature-team.jpg']) && r2.files['images/feature-team.jpg'].length < 10000); // placeholder

    // an inferred description still passes the refusal list
    const calls3 = [];
    const bad = { 'index.html': '<img src="images/p.jpg" alt="A famous actor smiling">' };
    const r3 = await addAiImages(bad, { config: cfg(), ledger: createImageLedger({ config: cfg() }), userId: 'u3', apiKey: 'k', fetchImpl: okFetch(calls3), shrink });
    assert.equal(calls3.length, 0);
    assert.equal(r3.report.refused, 1);
});
