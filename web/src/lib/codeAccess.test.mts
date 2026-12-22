import test from 'node:test';
import assert from 'node:assert/strict';
import { codeErrorKey, codePath, createCodeClient, formatBytes, parseListing, zipFileName } from './codeAccess.ts';

const ID = '11111111-1111-4111-8111-111111111111';

test('error keys', () => {
  assert.equal(codeErrorKey(401), 'code.error.signIn');
  assert.equal(codeErrorKey(503, 'busy'), 'code.error.busy');
  assert.equal(codeErrorKey(404, 'no_files'), 'code.error.noFiles');
  assert.equal(codeErrorKey(404), 'code.error.notFound');
  assert.equal(codeErrorKey(429), 'code.error.rateLimited');
  assert.equal(codeErrorKey(422), 'code.error.unreadable');
  assert.equal(codeErrorKey(502), 'code.error.unavailable');
  assert.equal(codeErrorKey(500), 'code.error.unknown');
});

test('paths only take a real project id', () => {
  assert.equal(codePath(ID, 'code'), `/api/projects/${ID}/code`);
  assert.equal(codePath(ID, 'download'), `/api/projects/${ID}/download`);
  assert.throws(() => codePath('../x', 'code'));
  assert.throws(() => codePath(`${ID}/../../x`, 'code'));
});

test('parseListing keeps only well-formed entries', () => {
  assert.equal(parseListing(null), null);
  assert.equal(parseListing({ files: 'x' }), null);
  const l = parseListing({ files: [{ path: 'a.js', size: 3, text: true, content: 'abc', language: 'javascript' }, { path: 5 }, null, { path: 'b.png', size: 9, text: false }], skippedCount: 2.7 });
  assert.deepEqual(l?.files.map((f) => f.path), ['a.js', 'b.png']);
  assert.equal(l?.skippedCount, 2);
  assert.equal(l?.files[1].content, undefined);
});

test('names and sizes', () => {
  assert.equal(zipFileName('Cat "Clicker"/../x!'), 'cat-clicker-x.zip');
  assert.equal(zipFileName('???'), 'app.zip');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KB');
});

test('client: list and download map answers to results, never to server text', async () => {
  const calls: string[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push(`${url} ${JSON.stringify(init.headers)}`);
    if (url.endsWith('/code')) return new Response(JSON.stringify({ files: [{ path: 'index.html', size: 1, text: true, content: '<b>' }] }), { status: 200 });
    return new Response(JSON.stringify({ error: 'secret server text', code: 'busy' }), { status: 503 });
  }) as unknown as typeof fetch;
  const c = createCodeClient({ baseUrl: 'https://api.test', withAuth: async (h) => ({ ...h, authorization: 'Bearer t' }), fetchImpl });
  const l = await c.list(ID);
  assert.equal(l.ok && l.listing.files[0].content, '<b>');
  const d = await c.download(ID);
  assert.deepEqual(d, { ok: false, errorKey: 'code.error.busy' });
  assert.match(calls[0], /Bearer t/);
  const net = createCodeClient({ baseUrl: 'x', withAuth: async (h) => h, fetchImpl: (async () => { throw new Error('down'); }) as unknown as typeof fetch });
  assert.deepEqual(await net.list(ID), { ok: false, errorKey: 'code.error.network' });
});

test('GitHub export: repository parsing, token shape and error keys', async () => {
  const { parseGithubRepo, looksLikeGithubToken, exportErrorKey, createCodeClient: mk } = await import('./codeAccess.ts');
  assert.deepEqual(parseGithubRepo('octocat/hello'), { owner: 'octocat', repo: 'hello' });
  assert.deepEqual(parseGithubRepo('https://github.com/octocat/hello.git'), { owner: 'octocat', repo: 'hello' });
  assert.deepEqual(parseGithubRepo(' https://github.com/octocat/hello/tree/main '), { owner: 'octocat', repo: 'hello' });
  for (const bad of ['', 'octocat', 'a--b/x', 'http://github.com/a/b', 'https://evil.com/a/b', 'a/..', 'a/b/c']) assert.equal(parseGithubRepo(bad), null, bad);
  assert.equal(looksLikeGithubToken('github_pat_' + 'x'.repeat(20)), true);
  assert.equal(looksLikeGithubToken('short'), false);
  assert.equal(looksLikeGithubToken('has space ' + 'x'.repeat(20)), false);
  assert.equal(exportErrorKey(401, 'Sign in again to do that.'), 'code.github.error.signIn');
  assert.equal(exportErrorKey(401, 'GitHub rejected the token'), 'code.github.error.tokenRejected');
  assert.equal(exportErrorKey(403, 'You can only change your own projects.'), 'code.github.error.forbidden');
  assert.equal(exportErrorKey(403, 'Repo not found or token lacks access'), 'code.github.error.noAccess');
  assert.equal(exportErrorKey(409, 'Repository is empty.'), 'code.github.error.emptyRepo');
  assert.equal(exportErrorKey(409, 'Could not update branch'), 'code.github.error.branchMoved');
  // The request carries the sign-in header and a JSON body; the token is not echoed back in the result.
  let seen: { url: string; init: RequestInit } | null = null;
  const fetchImpl = (async (url: string, init: RequestInit) => { seen = { url, init }; return new Response(JSON.stringify({ success: true, repoUrl: 'https://github.com/o/r', branch: 'main', fileCount: 3 }), { status: 200 }); }) as unknown as typeof fetch;
  const c = mk({ baseUrl: 'https://api.test', withAuth: async (h) => ({ ...h, Authorization: 'Bearer t' }), fetchImpl });
  const r = await c.exportToGithub({ projectId: 'p', userId: 'u', token: 'github_pat_' + 'x'.repeat(20), owner: 'o', repo: 'r' });
  assert.deepEqual(r, { ok: true, repoUrl: 'https://github.com/o/r', branch: 'main', fileCount: 3 });
  assert.equal(seen!.url, 'https://api.test/api/github/export');
  assert.equal(seen!.init.method, 'POST');
  assert.equal((seen!.init.headers as Record<string, string>).Authorization, 'Bearer t');
  assert.equal((seen!.init.headers as Record<string, string>)['Content-Type'], 'application/json');
});
