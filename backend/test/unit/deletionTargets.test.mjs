import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeBuilder } from '../helpers/supabaseStub.mjs';
import { memoryHandler } from '../helpers/memoryDb.mjs';
const { resolveDeletionTargets, ownRepoName } = await import('../../lib/deletionTargets.js');
const { ownPreviewNames } = await import('../../lib/ownPreview.js');

// Which sites and repos a delete may touch. A = being deleted, B = somebody else's project.
const A = '0123abcd-0123-4abc-8def-0123456789ab';
const B = '9999abcd-0123-4abc-8def-0123456789ab';
const SAME8 = '0123abcd-ffff-4abc-8def-0123456789ab';   // starts like A for 8 characters only
const SAME12 = '0123abcd-0129-4abc-8def-0123456789ab';  // starts like A for 12 characters
const PREV = 'prev-0123abcd'; const PREVIEW = 'preview-0123abcd-012';
const url = (n) => `https://${n}.vibebuild.cc`;
const project = (id, extra = {}) => ({ id, github_repo: null, preview_url: null, published_url: null, ...extra });
const run = async (deleting, { others = [], deployments = [], rows = [], fail } = {}) => {
    const logs = [];
    const handler = memoryHandler({ projects: [...deleting, ...others], deployments: [...deployments, ...rows] }, { fail });
    const db = { from: (t) => makeBuilder(t, handler) };
    const out = await resolveDeletionTargets({ db, projects: deleting, deployments, baseDomain: 'vibebuild.cc', log: (m) => logs.push(m) });
    return { ...out, logs };
};
const keptAs = (out, name) => out.kept.find((k) => k.name === name)?.why;

test('a project owns the sites of its deployment rows, both preview names made from its id, and app-<id>', async () => {
    const out = await run([project(A, { preview_url: url(PREV), published_url: url('my-app'), github_repo: `app-${A}` })],
        { deployments: [{ project_id: A, subdomain: 'my-app' }], others: [project(B, { preview_url: url('prev-9999abcd'), github_repo: `app-${B}` })] });
    assert.deepEqual(out.sites.sort(), ['my-app', PREV, PREVIEW].sort());
    assert.deepEqual(out.repos, [`app-${A}`]);
    assert.deepEqual(out.kept, []); assert.deepEqual(out.unchecked, []); assert.deepEqual(out.logs, []);
});

test('preview names come only from a whole project id', () => {
    assert.deepEqual(ownPreviewNames(A), [PREV, PREVIEW]);
    for (const bad of ['p1', '0123abcd', `${A}x`, A.toUpperCase(), null, undefined]) { assert.deepEqual(ownPreviewNames(bad), []); assert.equal(ownRepoName(bad), null); }
});

test('must NOT delete: a preview name that another project with the same id prefix would also use', async () => {
    let out = await run([project(A)], { others: [project(SAME8)] });
    assert.deepEqual(out.sites, [PREVIEW]); assert.equal(keptAs(out, PREV), 'shared');
    out = await run([project(A)], { others: [project(SAME12)] });
    assert.deepEqual(out.sites, []); assert.equal(keptAs(out, PREV), 'shared'); assert.equal(keptAs(out, PREVIEW), 'shared');
    assert.deepEqual(out.repos, [`app-${A}`]);   // the repo carries the whole id
    out = await run([project(A), project(SAME12)]);   // both going: nothing is left that could be using them
    assert.deepEqual(out.sites.sort(), [PREV, PREVIEW].sort()); assert.deepEqual(out.kept, []);
});

test('must NOT delete: a stored preview address that is another project\'s, a random preview, or a look-alike name', async () => {
    for (const name of ['prev-9999abcd', 'preview-9999abcd-012', 'preview-00112233445566ff', `${PREV}0`, 'prev-0123abc', `${PREVIEW}-x`, 'somebody-app']) {
        const out = await run([project(A, { preview_url: url(name) })], { others: [project(B)] });
        assert.ok(!out.sites.includes(name), name); assert.equal(keptAs(out, name), 'unverified', name);
    }
    for (const outside of [`https://${PREV}.evil.example`, 'http://203.0.113.9:3457/preview/x', 'garbage']) {
        const out = await run([project(A, { preview_url: outside })]);
        assert.deepEqual(out.sites.sort(), [PREV, PREVIEW].sort()); assert.deepEqual(out.kept, []);
    }
});

test('must NOT delete: a published address with no deployment row behind it is not proof', async () => {
    const out = await run([project(A, { published_url: url('wanted-name') })]);
    assert.ok(!out.sites.includes('wanted-name')); assert.equal(keptAs(out, 'wanted-name'), 'unverified');
});

test('must NOT delete: a site another project still points at (shared with a remix or by an older publish)', async () => {
    for (const pointer of [{ published_url: url('my-app') }, { preview_url: url('my-app') }, { published_url: `${url('my-app')}/` }]) {
        const out = await run([project(A)], { deployments: [{ project_id: A, subdomain: 'my-app' }], others: [project(B, pointer)] });
        assert.ok(!out.sites.includes('my-app'), JSON.stringify(pointer)); assert.equal(keptAs(out, 'my-app'), 'shared');
        assert.ok(out.sites.includes(PREV));
    }
    const out = await run([project(A)], { others: [project(B, { preview_url: url(PREV) })] });
    assert.ok(!out.sites.includes(PREV)); assert.equal(keptAs(out, PREV), 'shared');
});

test('must NOT delete: a preview name that another project holds a deployment row for', async () => {
    const out = await run([project(A)], { rows: [{ project_id: B, subdomain: PREV }], others: [project(B)] });
    assert.deepEqual(out.sites, [PREVIEW]); assert.equal(keptAs(out, PREV), 'shared');
});

test('must NOT delete: a deployment row of this project that names another project\'s preview', async () => {
    const out = await run([project(A)], { deployments: [{ project_id: A, subdomain: 'prev-9999abcd' }], others: [project(B)] });
    assert.ok(!out.sites.includes('prev-9999abcd')); assert.equal(keptAs(out, 'prev-9999abcd'), 'shared');
});

test('must NOT delete: a repo name taken from stored data that is not app-<this id>', async () => {
    for (const stored of [`app-${B}`, `app-${A}-backup`, `app-${A.slice(0, 8)}`, 'app-aaaaaaaa', 'some-org/repo', '../app', 'vibecoder']) {
        const out = await run([project(A, { github_repo: stored })], { others: [project(B, { github_repo: `app-${B}` })] });
        assert.deepEqual(out.repos, [`app-${A}`], stored); assert.equal(keptAs(out, stored), 'unverified', stored);
    }
});

test('must NOT delete: a repo another project also records (a copy that shares it)', async () => {
    const out = await run([project(A, { github_repo: `app-${A}` })], { others: [project(B, { github_repo: `app-${A}` })] });
    assert.deepEqual(out.repos, []); assert.equal(keptAs(out, `app-${A}`), 'shared');
});

test('what two projects share is removed once both are being deleted', async () => {
    const out = await run([project(A, { github_repo: `app-${A}` }), project(B, { github_repo: `app-${A}`, published_url: url('my-app') })], { deployments: [{ project_id: A, subdomain: 'my-app' }] });
    assert.ok(out.sites.includes('my-app')); assert.deepEqual(out.repos.sort(), [`app-${A}`, `app-${B}`].sort());
});

test('a large account is looked up in batches and a claim on any one of its names is still found', async () => {
    const many = Array.from({ length: 150 }, (_, i) => project(`${(i + 16).toString(16).padStart(8, '0')}-0123-4abc-8def-0123456789ab`));
    const out = await run(many, { others: [project(`${(100 + 16).toString(16).padStart(8, '0')}-ffff-4abc-8def-0123456789ab`)] });
    assert.equal(out.repos.length, 150); assert.equal(out.sites.length, 299); assert.equal(keptAs(out, 'prev-00000074'), 'shared');
});

test('when ownership cannot be checked, nothing of that kind is removed, it is said so, and the logs carry no names', async () => {
    let out = await run([project(A)], { fail: (q) => (q.table === 'deployments' ? { code: '57014' } : null) });
    assert.deepEqual(out.sites, []); assert.deepEqual(out.repos, [`app-${A}`]); assert.deepEqual(out.unchecked, ['sites']);
    out = await run([project(A, { github_repo: 'other/repo' })], { fail: () => ({ code: 'down' }) });
    assert.deepEqual([out.sites, out.repos, out.unchecked], [[], [], ['sites', 'repos']]);
    for (const m of out.logs) assert.ok(![A, PREV, 'other/repo'].some((v) => m.includes(v)), m);
});
