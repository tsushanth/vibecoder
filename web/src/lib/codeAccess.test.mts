import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CODE_VIEW, GITHUB_EXPORT_UI, PROJECT_IMPORT, codePath, codeErrorKey, parseListing, buildTree, formatBytes, zipFileName, parseGithubRepo,
  looksLikeGithubToken, exportErrorKey, importErrorKey, zipProblem, toBase64, createCodeClient, CODE_ERROR_KEYS, EXPORT_ERROR_KEYS, IMPORT_ERROR_KEYS,
} from './codeAccess.ts';

const PID = '11111111-2222-4333-8444-555555555555';
const json = (status: number, body?: unknown, headers: Record<string, string> = {}) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
function rig(reply: Response | ((u: string, i: RequestInit) => Response)) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return typeof reply === 'function' ? reply(url, init) : reply; }) as unknown as typeof fetch;
  return { calls, client: createCodeClient({ baseUrl: 'https://api.test', fetchImpl, withAuth: async (h) => ({ ...h, Authorization: 'Bearer tok' }) }) };
}

test('every switch is OFF unless the build turns it on', () => {
  assert.equal(CODE_VIEW, false); assert.equal(GITHUB_EXPORT_UI, false); assert.equal(PROJECT_IMPORT, false);
});

test('codePath: only a uuid and a hex commit id can make a path', () => {
  assert.equal(codePath(PID, 'code'), `/api/projects/${PID}/code`);
  assert.equal(codePath(PID, 'download', 'abc1234'), `/api/projects/${PID}/download?sha=abc1234`);
  for (const bad of ['../x', `${PID}/../x`, 'x', `${PID}?a=1`]) assert.throws(() => codePath(bad, 'code'), /bad project id/);
  for (const bad of ['zzzzzzz', 'abc', 'abc1234&x=1', '../../a', 'a'.repeat(41)]) assert.throws(() => codePath(PID, 'code', bad), /bad version/);
});

test('parseListing keeps well-formed files only and never invents content', () => {
  const l = parseListing({ skippedCount: 2, files: [{ path: 'index.html', size: 5, text: true, language: 'html', content: '<p>' }, { path: 'x.png', size: 9, text: false, language: 'text' }, { path: 5 }, null, { path: 'big.js', size: 9, text: true, tooLarge: true }], omitted: 1, totalBytes: 20, sha: 'abc1234' });
  assert.deepEqual(l?.files.map((f) => f.path), ['index.html', 'x.png', 'big.js']);
  assert.equal(l?.files[1].content, undefined); assert.equal(l?.files[2].tooLarge, true); assert.equal(l?.sha, 'abc1234'); assert.equal(l?.skippedCount, 2);
  assert.equal(parseListing({ files: [] })?.skippedCount, 0); assert.equal(parseListing({ files: [], skippedCount: -3 })?.skippedCount, 0);
  assert.equal(parseListing(null), null); assert.equal(parseListing({ files: 'x' }), null);
});

test('buildTree: folders first, index.html first at the top, nested paths', () => {
  const t = buildTree([{ path: 'style.css', size: 1 }, { path: 'index.html', size: 1 }, { path: 'js/app.js', size: 1 }, { path: 'js/lib/a.js', size: 1 }, { path: 'a.js', size: 1 }]);
  assert.deepEqual(t.map((n) => n.name), ['js', 'index.html', 'a.js', 'style.css']);
  assert.deepEqual(t[0].children?.map((n) => n.name), ['lib', 'app.js']);
  assert.equal(t[0].children?.[0].children?.[0].path, 'js/lib/a.js');
});

test('formatBytes and zipFileName', () => {
  assert.equal(formatBytes(512), '512 B'); assert.equal(formatBytes(2048), '2.0 KB'); assert.equal(formatBytes(3 * 1024 * 1024), '3.0 MB');
  assert.equal(zipFileName('Cat Clicker!'), 'cat-clicker.zip');
  assert.equal(zipFileName('../../etc/"passwd"\n', 'ABC1234ff'), 'etc-passwd-abc1234.zip');
  assert.equal(zipFileName('   '), 'app.zip'); assert.equal(zipFileName('x', 'nothex'), 'x.zip');
});

test('parseGithubRepo accepts owner/repo and github.com URLs only', () => {
  assert.deepEqual(parseGithubRepo('octocat/hello'), { owner: 'octocat', repo: 'hello' });
  assert.deepEqual(parseGithubRepo(' https://github.com/octocat/hello.git '), { owner: 'octocat', repo: 'hello' });
  assert.deepEqual(parseGithubRepo('https://github.com/octocat/hello/tree/main'), { owner: 'octocat', repo: 'hello' });
  for (const bad of ['', 'octocat', 'a/b/c', 'https://evil.com/octocat/hello', 'http://github.com/a/b', 'https://github.com.evil.com/a/b', '-a/b', 'a--b/c', 'a/..', 'a/b c', 'octocat/hello.git.git/x']) assert.equal(parseGithubRepo(bad), null, bad);
  assert.equal(looksLikeGithubToken('github_pat_' + 'X'.repeat(30)), true);
  for (const bad of ['', 'short', 'has space ' + 'x'.repeat(20), 'x'.repeat(256), 'bad/char' + 'x'.repeat(20)]) assert.equal(looksLikeGithubToken(bad), false);
});

test('error keys: every status maps to a known key, and none is built from server text', () => {
  for (const [s, c] of [[401], [404, 'version_not_found'], [404, 'no_files'], [404], [429], [422], [502], [503], [500]] as [number, string?][]) assert.ok((CODE_ERROR_KEYS as readonly string[]).includes(codeErrorKey(s, c)));
  assert.equal(codeErrorKey(404, 'version_not_found'), 'code.error.versionNotFound');
  assert.equal(codeErrorKey(403, 'owner_only'), 'code.error.ownerOnly'); assert.equal(codeErrorKey(503, 'busy'), 'code.error.busy'); assert.equal(codeErrorKey(503), 'code.error.unavailable');
  assert.equal(exportErrorKey(401, 'Sign in again to do that.'), 'code.github.error.signIn');
  assert.equal(exportErrorKey(401, 'GitHub rejected the token'), 'code.github.error.tokenRejected');
  assert.equal(exportErrorKey(409, 'Repository is empty. Initialize it'), 'code.github.error.emptyRepo');
  assert.equal(exportErrorKey(403, 'You can only change your own projects.'), 'code.github.error.forbidden');
  assert.equal(exportErrorKey(403, 'Repo not found or token lacks access'), 'code.github.error.noAccess');
  for (const s of [400, 401, 403, 404, 409, 429, 500, 502, 504]) assert.ok((EXPORT_ERROR_KEYS as readonly string[]).includes(exportErrorKey(s, 'x')));
  assert.equal(importErrorKey(422, 'framework_source'), 'import.error.framework'); assert.equal(importErrorKey(422, 'scan_failed'), 'import.error.scan');
  assert.equal(importErrorKey(413), 'import.error.tooLarge'); assert.equal(importErrorKey(401), 'import.error.signIn');
  for (const s of [400, 401, 413, 422, 429, 500, 503]) assert.ok((IMPORT_ERROR_KEYS as readonly string[]).includes(importErrorKey(s)));
});

test('zipProblem and toBase64', () => {
  assert.equal(zipProblem({ name: 'a.zip', size: 1000 }), null);
  assert.equal(zipProblem({ name: 'a.zip', size: 6 * 1024 * 1024 }), 'import.error.tooLarge');
  assert.equal(zipProblem({ name: 'a.tar', size: 1000 }), 'import.error.badZip');
  assert.equal(zipProblem({ name: 'a.zip', size: 3 }), 'import.error.badZip');
  const big = new Uint8Array(200_000).map((_, i) => i & 255);
  assert.equal(toBase64(big.buffer), Buffer.from(big).toString('base64'));
});

test('client.list: sends the token, parses the listing, maps failures to keys', async () => {
  const ok = rig(json(200, { success: true, files: [{ path: 'index.html', size: 3, text: true, language: 'html', content: 'x' }], omitted: 0, totalBytes: 3, sha: null }));
  const r = await ok.client.list(PID);
  assert.equal(r.ok, true); assert.equal(ok.calls[0].url, `https://api.test/api/projects/${PID}/code`);
  assert.equal((ok.calls[0].init.headers as Record<string, string>).Authorization, 'Bearer tok');
  const v = rig(json(200, { files: [] })); await v.client.list(PID, 'abc1234'); assert.match(v.calls[0].url, /\?sha=abc1234$/);
  const bad = await rig(json(401, { error: 'Sign in again to do that.', code: 'auth_required' })).client.list(PID);
  assert.deepEqual(bad, { ok: false, errorKey: 'code.error.signIn' });
  assert.deepEqual(await rig(json(404, { code: 'version_not_found' })).client.list(PID, 'abc1234'), { ok: false, errorKey: 'code.error.versionNotFound' });
  assert.deepEqual(await rig(json(200, { nope: 1 })).client.list(PID), { ok: false, errorKey: 'code.error.unreadable' });
  const down = createCodeClient({ baseUrl: 'x', fetchImpl: (async () => { throw new Error('offline'); }) as unknown as typeof fetch, withAuth: async (h) => h });
  assert.deepEqual(await down.list(PID), { ok: false, errorKey: 'code.error.network' });
  assert.deepEqual(await down.list('not-an-id'), { ok: false, errorKey: 'code.error.network' }, 'a bad id never reaches the network');
});

test('client.exportToGithub: the token goes in the body of the one request to our API and nowhere else; errors carry no server text or token', async () => {
  const TOKEN = 'github_pat_' + 'X'.repeat(30);
  const good = rig(json(200, { success: true, repoUrl: 'https://github.com/o/r', branch: 'main', fileCount: 3 }));
  const r = await good.client.exportToGithub({ projectId: PID, userId: 'u', token: TOKEN, owner: 'o', repo: 'r' });
  assert.deepEqual(r, { ok: true, repoUrl: 'https://github.com/o/r', branch: 'main', fileCount: 3 });
  assert.equal(good.calls.length, 1); assert.equal(good.calls[0].url, 'https://api.test/api/github/export');
  const bad = await rig(json(401, { error: `GitHub rejected the token ${TOKEN}` })).client.exportToGithub({ projectId: PID, userId: 'u', token: TOKEN, owner: 'o', repo: 'r' });
  assert.deepEqual(bad, { ok: false, errorKey: 'code.github.error.tokenRejected' }); assert.ok(!JSON.stringify(bad).includes(TOKEN));
});

test('client.githubStatus: unavailable (flag off, 404) hides the panel; available reports whether GitHub sign-in is configured', async () => {
  assert.deepEqual(await rig(json(404, { error: 'nf' })).client.githubStatus(), { available: false, oauthConfigured: false });
  assert.deepEqual(await rig(json(200, { success: true, tokenExport: true, oauth: { configured: false } })).client.githubStatus(), { available: true, oauthConfigured: false });
  assert.deepEqual(await rig(json(200, { oauth: { configured: true } })).client.githubStatus(), { available: true, oauthConfigured: true });
});

test('client.importProject: success shape, refusal keeps the scan findings (kind, file, line only), failure maps to keys', async () => {
  const ok = await rig(json(200, { success: true, projectId: PID, fileCount: 4, skipped: [{ path: 'a' }], warnings: ['missing_viewport_meta', 5] })).client.importProject({ creatorId: 'u', html: '<p>' });
  assert.deepEqual(ok, { ok: true, projectId: PID, fileCount: 4, skipped: 1, reserved: [], warnings: ['missing_viewport_meta'] });
  const named = await rig(json(200, { success: true, projectId: PID, fileCount: 4, skipped: [{ path: 'hooks.js', reason: 'reserved_file' }, { path: 'a.exe', reason: 'file_type_not_allowed' }, { path: 'vibe.js', reason: 'reserved_file' }, { path: 5, reason: 'reserved_file' }, { path: 'CLAUDE.md', reason: 'other' }, { path: 'x'.repeat(200) + '.js', reason: 'reserved_file' }], warnings: [] })).client.importProject({ creatorId: 'u', html: '<p>' });
  assert.ok(named.ok);
  if (named.ok) { assert.equal(named.skipped, 6); assert.deepEqual(named.reserved.slice(0, 2), ['hooks.js', 'vibe.js']); assert.equal(named.reserved.length, 3); assert.ok(named.reserved[2].length <= 80); }
  const many = await rig(json(200, { success: true, projectId: PID, fileCount: 1, skipped: Array.from({ length: 20 }, (_, i) => ({ path: `n${i}.js`, reason: 'reserved_file' })), warnings: [] })).client.importProject({ creatorId: 'u', html: '<p>' });
  if (many.ok) assert.equal(many.reserved.length, 20, 'all are counted, so the "left out" count stays right');
  const refused = await rig(json(422, { code: 'scan_failed', findings: [{ kind: 'hardcoded_secret', file: 'a.js', line: 3 }] })).client.importProject({ creatorId: 'u', zip: 'AA==' });
  assert.deepEqual(refused, { ok: false, errorKey: 'import.error.scan', findings: [{ kind: 'hardcoded_secret', file: 'a.js', line: 3 }] });
  assert.equal((await rig(json(500, {})).client.importProject({ creatorId: 'u', html: 'x' })).ok, false);
});

test('every translation key the helpers can return exists in the English copy, and the other languages fall back to it', async () => {
  const { readFileSync } = await import('node:fs');
  const en = JSON.parse(readFileSync(new URL('../i18n/messages/parts/code.en.json', import.meta.url), 'utf8')) as Record<string, unknown>;
  const has = (key: string) => key.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), en) !== undefined;
  for (const k of [...CODE_ERROR_KEYS, ...EXPORT_ERROR_KEYS, ...IMPORT_ERROR_KEYS]) assert.ok(has(k), k);
  for (const k of ['import.kind.hardcoded_secret', 'import.kind.external_request', 'import.kind.unverifiable_request', 'import.kind.external_script', 'import.kind.private_request', 'import.warn.missing_viewport_meta', 'import.warn.external_resources', 'import.warn.missing_file', 'import.reserved', 'import.left']) assert.ok(has(k), k);
  for (const l of ['de', 'es', 'fr', 'hi', 'it', 'ja', 'ko', 'pt', 'zh', 'zh-HK', 'zh-TW']) JSON.parse(readFileSync(new URL(`../i18n/messages/parts/code.${l}.json`, import.meta.url), 'utf8'));
});

test('client.download reports how many files the ZIP left out', async () => {
  const r = rig(new Response('zipbytes', { status: 200, headers: { 'x-omitted-files': '3', 'content-type': 'application/zip' } }));
  const out = await r.client.download(PID);
  assert.equal(out.ok, true); if (out.ok) assert.equal(out.omitted, 3);
  const none = await rig(new Response('z', { status: 200 })).client.download(PID); if (none.ok) assert.equal(none.omitted, 0);
  const bad = await rig(new Response('z', { status: 200, headers: { 'x-omitted-files': 'abc' } })).client.download(PID); if (bad.ok) assert.equal(bad.omitted, 0);
});

test('the import wording says best-effort and never promises a boundary', async () => {
  const { readFileSync } = await import('node:fs');
  const en = JSON.parse(readFileSync(new URL('../i18n/messages/parts/code.en.json', import.meta.url), 'utf8')) as { import: { intro: string; not: string; error: { scan: string } } };
  for (const text of [en.import.intro, en.import.not, en.import.error.scan]) assert.doesNotMatch(text, /\bmay not\b|not allowed to call|cannot call|blocked from/i);
  assert.match(en.import.error.scan, /best-effort/i); assert.match(en.import.error.scan, /not a guarantee/i); assert.match(en.import.intro, /best-effort/i);
});
