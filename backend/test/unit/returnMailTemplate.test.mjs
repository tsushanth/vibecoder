import test from 'node:test';
import assert from 'node:assert/strict';
import { renderReturnMail, templateFingerprint, templateIsPlaceholder, POSTAL_ADDRESS, TEMPLATES } from '../../lib/returnMailTemplate.js';

const links = { open: 'https://api.test/api/return-mail/c/TOKEN', unsubscribe: 'https://api.test/api/return-mail/unsubscribe?t=TOK' };
const base = { campaign: 'lapsed_visits', visits: 7, links };

test('both campaigns render a subject, text and html with the open link and the unsubscribe link; ASCII only', () => {
    for (const campaign of ['lapsed_visits', 'lapsed_edit']) {
        const m = renderReturnMail({ ...base, campaign });
        assert.ok(m.subject && m.text && m.html, campaign);
        for (const part of [m.subject, m.text, m.html]) assert.match(part, /^[\x20-\x7e\n\r\t]*$/, `${campaign} has non-ASCII`);
        assert.ok(m.text.includes(links.open) && m.text.includes(links.unsubscribe), campaign);
        assert.ok(m.html.includes(`href="${links.open}"`) && m.html.includes(`href="${links.unsubscribe}"`), campaign);
        assert.ok(m.text.includes(POSTAL_ADDRESS) && m.html.includes(POSTAL_ADDRESS.replace(/&/g, '&amp;')));
    }
});

test('the visits message shows the number and refuses to render without a positive one', () => {
    assert.match(renderReturnMail(base).text, /\b7 visits\b/);
    assert.match(renderReturnMail({ ...base, visits: 1 }).text, /\b1 visit\b(?!s)/);
    for (const v of [0, -1, NaN, undefined, '7', 1.5]) assert.throws(() => renderReturnMail({ ...base, visits: v }), /visits/, String(v));
    assert.doesNotThrow(() => renderReturnMail({ ...base, campaign: 'lapsed_edit', visits: undefined }));
});

test('nothing the user typed can reach the message: no app name, and hostile link values are refused', () => {
    assert.throws(() => renderReturnMail({ ...base, links: { open: 'javascript:alert(1)', unsubscribe: links.unsubscribe } }), /link/);
    assert.throws(() => renderReturnMail({ ...base, links: { open: links.open, unsubscribe: 'http://plain.test/x' } }), /link/);
    assert.throws(() => renderReturnMail({ ...base, links: { open: 'https://x.test/"><script>', unsubscribe: links.unsubscribe } }), /link/);
    assert.throws(() => renderReturnMail({ ...base, campaign: 'something_else' }), /campaign/);
    assert.equal(/<script/i.test(renderReturnMail(base).html), false);
});

test('the wording is a placeholder the owner must approve: marked, and the fingerprint changes with any text change', () => {
    assert.equal(templateIsPlaceholder(), true);
    assert.match(renderReturnMail(base).subject, /^\[PLACEHOLDER\]/);
    const f = templateFingerprint();
    assert.match(f, /^[0-9a-f]{64}$/);
    assert.equal(templateFingerprint(), f, 'stable');
    assert.notEqual(templateFingerprint({ ...TEMPLATES, lapsed_edit: { ...TEMPLATES.lapsed_edit, subject: 'x' } }), f, 'a different subject is a different fingerprint');
    assert.equal(templateIsPlaceholder({ lapsed_visits: { subject: 'Hello', lines: ['a'], cta: 'b' } }), false);
});

test('the preview script renders both samples to a folder, with no network, and says the wording is a placeholder', async () => {
    const { execFileSync } = await import('node:child_process');
    const { mkdtempSync, readdirSync, readFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'rm-preview-'));
    const out = execFileSync(process.execPath, [new URL('../../scripts/return-mail.mjs', import.meta.url).pathname, 'preview', dir], { encoding: 'utf8', env: { PATH: process.env.PATH } });
    assert.deepEqual(readdirSync(dir).sort(), ['lapsed_edit.html', 'lapsed_edit.txt', 'lapsed_visits.html', 'lapsed_visits.txt']);
    assert.match(out, new RegExp(`Template fingerprint: ${templateFingerprint()}`));
    assert.match(out, /PLACEHOLDER/);
    assert.match(readFileSync(join(dir, 'lapsed_visits.txt'), 'utf8'), /^Subject: \[PLACEHOLDER\]/);
});

const approvedBase = { subject: 'Hello', lines: ['Your app has {visits} on its page.'], cta: 'Open' };
const mark = (patch) => ({ lapsed_visits: { ...approvedBase, ...patch }, lapsed_edit: { ...approvedBase, lines: ['You can change your app.'] } });

test('the placeholder check sees every spelling of the marker: spaces, non-breaking and zero-width characters, fullwidth brackets, case, a split across lines, the cta, and lookalike letters', () => {
    assert.equal(templateIsPlaceholder(mark({})), false);
    const spellings = [
        { subject: '[PLACEHOLDER] x' }, { subject: '[ PLACEHOLDER] x' }, { subject: '[ PLACEHOLDER] x' }, { subject: '[PLACE​HOLDER] x' },
        { subject: '［PLACEHOLDER］ x' }, { subject: 'place holder' }, { subject: 'Place-Holder' }, { subject: '[plaСeholder]' }, { subject: '[PLАCEHOLDER]' },
        { lines: ['[PLACE', 'HOLDER]', 'x {visits}'] }, { lines: ['ok {visits}', 'Placeholder text'] }, { cta: '[PLACEHOLDER] Open' }, { cta: 'P L A C E H O L D E R' },
    ];
    for (const patch of spellings) assert.equal(templateIsPlaceholder(mark(patch)), true, JSON.stringify(patch));
});

test('rendering refuses any non-ASCII character in the wording, so lookalike letters cannot be approved by accident', () => {
    for (const patch of [{ subject: 'Hello — there' }, { lines: ['café {visits}'] }, { cta: 'Open now' }]) {
        assert.throws(() => renderReturnMail({ ...base, templates: mark(patch) }), /ASCII/, JSON.stringify(patch));
    }
});
