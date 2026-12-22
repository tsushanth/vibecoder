// Code view and ZIP download in the web app: pure helpers and a small client for GET /api/projects/:id/code and
// GET /api/projects/:id/download. The switch defaults OFF; the server is the gate (it answers 404 when its own switch is off), the
// switch here only hides the buttons. Error results carry a translation key, never server text.

// Read at BUILD time (NEXT_PUBLIC_* is inlined), like NEXT_PUBLIC_VIBEBUILD_ALL_FREE.
const on = (v: string | undefined) => v === '1' || v === 'true';
export const CODE_VIEW: boolean = on(process.env.NEXT_PUBLIC_CODE_VIEW);
/** "Send to GitHub" under the code view. The API route itself requires the creator's own sign-in token. */
export const GITHUB_EXPORT_UI: boolean = on(process.env.NEXT_PUBLIC_GITHUB_EXPORT_UI);

export interface CodeFile {
  path: string;
  size: number;
  text: boolean;
  language: string;
  content?: string;
  tooLarge?: boolean;
}
export interface CodeListing {
  files: CodeFile[];
  omitted: number;
  totalBytes: number;
  /** How many stored files could not be listed (names the view and the ZIP cannot carry). */
  skippedCount: number;
}

export const CODE_ERROR_KEYS = [
  'code.error.signIn', 'code.error.notFound', 'code.error.noFiles', 'code.error.busy', 'code.error.unavailable',
  'code.error.rateLimited', 'code.error.unreadable', 'code.error.network', 'code.error.unknown',
] as const;
export type CodeErrorKey = (typeof CODE_ERROR_KEYS)[number];

export function codeErrorKey(status: number, code?: unknown): CodeErrorKey {
  if (status === 401) return 'code.error.signIn';
  if (code === 'busy') return 'code.error.busy';
  if (status === 404) return code === 'no_files' ? 'code.error.noFiles' : 'code.error.notFound';
  if (status === 429) return 'code.error.rateLimited';
  if (status === 422) return 'code.error.unreadable';
  if (status === 502 || status === 503 || status === 504) return 'code.error.unavailable';
  return 'code.error.unknown';
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The path for a project's code or download. Throws on an id that could change the path. */
export function codePath(projectId: string, kind: 'code' | 'download'): string {
  if (!UUID.test(projectId)) throw new Error('bad project id');
  return `/api/projects/${projectId}/${kind}`;
}

/** Only well-formed entries; anything else from the server is dropped, never rendered. */
export function parseListing(raw: unknown): CodeListing | null {
  const o = raw as { files?: unknown; omitted?: unknown; totalBytes?: unknown; skippedCount?: unknown } | null;
  if (!o || !Array.isArray(o.files)) return null;
  const files: CodeFile[] = [];
  for (const f of o.files as Record<string, unknown>[]) {
    if (!f || typeof f.path !== 'string' || typeof f.size !== 'number' || typeof f.text !== 'boolean') continue;
    files.push({
      path: f.path, size: f.size, text: f.text, language: typeof f.language === 'string' ? f.language : 'text',
      ...(typeof f.content === 'string' ? { content: f.content } : {}), ...(f.tooLarge === true ? { tooLarge: true } : {}),
    });
  }
  return {
    files, omitted: typeof o.omitted === 'number' ? o.omitted : 0, totalBytes: typeof o.totalBytes === 'number' ? o.totalBytes : 0,
    skippedCount: typeof o.skippedCount === 'number' && o.skippedCount > 0 ? Math.floor(o.skippedCount) : 0,
  };
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** A download name that cannot carry a path or a quote, whatever the title holds. */
export function zipFileName(title: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'app';
  return `${slug}.zip`;
}

type WithAuth = (h: Record<string, string>) => Promise<Record<string, string>>;
export interface CodeClientDeps { baseUrl: string; withAuth: WithAuth; fetchImpl?: typeof fetch }
const jsonOrNull = async (r: Response): Promise<Record<string, unknown> | null> => { try { return (await r.json()) as Record<string, unknown>; } catch { return null; } };

export function createCodeClient({ baseUrl, withAuth, fetchImpl = fetch }: CodeClientDeps) {
  const call = async (path: string, init?: { method: string; body: string }) =>
    fetchImpl(`${baseUrl}${path}`, init ? { method: init.method, body: init.body, headers: await withAuth({ 'Content-Type': 'application/json' }) } : { headers: await withAuth({}) });
  return {
    async list(projectId: string): Promise<{ ok: true; listing: CodeListing } | { ok: false; errorKey: CodeErrorKey }> {
      try {
        const r = await call(codePath(projectId, 'code'));
        const body = await jsonOrNull(r);
        if (!r.ok) return { ok: false, errorKey: codeErrorKey(r.status, body?.code) };
        const listing = parseListing(body);
        return listing ? { ok: true, listing } : { ok: false, errorKey: 'code.error.unreadable' };
      } catch { return { ok: false, errorKey: 'code.error.network' }; }
    },
    async download(projectId: string): Promise<{ ok: true; blob: Blob; omitted: number } | { ok: false; errorKey: CodeErrorKey }> {
      try {
        const r = await call(codePath(projectId, 'download'));
        if (!r.ok) return { ok: false, errorKey: codeErrorKey(r.status, (await jsonOrNull(r))?.code) };
        const omitted = Number(r.headers.get('x-omitted-files') ?? 0);
        return { ok: true, blob: await r.blob(), omitted: Number.isFinite(omitted) && omitted > 0 ? Math.floor(omitted) : 0 };
      } catch { return { ok: false, errorKey: 'code.error.network' }; }
    },
    /** The token goes to our API once, in the body, and is never kept by this client. */
    async exportToGithub(a: { projectId: string; userId: string; token: string; owner: string; repo: string; branch?: string }):
      Promise<{ ok: true; repoUrl: string; branch: string; fileCount: number } | { ok: false; errorKey: ExportErrorKey }> {
      try {
        const r = await call('/api/github/export', { method: 'POST', body: JSON.stringify(a) });
        const b = await jsonOrNull(r);
        if (!r.ok) return { ok: false, errorKey: exportErrorKey(r.status, b?.error) };
        return { ok: true, repoUrl: String(b?.repoUrl ?? ''), branch: String(b?.branch ?? ''), fileCount: Number(b?.fileCount ?? 0) };
      } catch { return { ok: false, errorKey: 'code.github.error.unavailable' }; }
    },
  };
}

// ---- GitHub export (a fine-grained token for one repo, used once and never stored)

/** "owner/repo" or https://github.com/owner/repo(.git) -> { owner, repo } or null. */
export function parseGithubRepo(input: string): { owner: string; repo: string } | null {
  const s = input.trim();
  let owner: string | undefined, repo: string | undefined;
  const url = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s?#]+?)(?:\.git)?(?:[/?#].*)?$/i.exec(s);
  if (url) [, owner, repo] = url;
  else { const m = /^([^/\s]+)\/([^/\s]+)$/.exec(s); if (m) [, owner, repo] = m; }
  if (!owner || !repo) return null;
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner) || owner.includes('--') || owner.endsWith('-')) return null;
  repo = repo.replace(/\.git$/i, '');
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(repo) || repo === '.' || repo === '..') return null;
  return { owner, repo };
}
export const looksLikeGithubToken = (t: string) => t.length >= 20 && t.length <= 255 && /^[A-Za-z0-9_-]+$/.test(t);

export const EXPORT_ERROR_KEYS = [
  'code.github.error.signIn', 'code.github.error.forbidden', 'code.github.error.tokenRejected', 'code.github.error.noAccess',
  'code.github.error.emptyRepo', 'code.github.error.branchMoved', 'code.github.error.rateLimited', 'code.github.error.unavailable', 'code.github.error.unknown',
] as const;
export type ExportErrorKey = (typeof EXPORT_ERROR_KEYS)[number];

/** The server's 401 is ambiguous (our sign-in vs GitHub refusing the token); `error` text tells them apart, but only to pick a key. */
export function exportErrorKey(status: number, serverError?: unknown): ExportErrorKey {
  const msg = typeof serverError === 'string' ? serverError : '';
  if (status === 401) return /github/i.test(msg) ? 'code.github.error.tokenRejected' : 'code.github.error.signIn';
  if (status === 403) return /only change your own|Not authorized/i.test(msg) ? 'code.github.error.forbidden' : 'code.github.error.noAccess';
  if (status === 404) return 'code.github.error.noAccess';
  if (status === 409) return /empty/i.test(msg) ? 'code.github.error.emptyRepo' : 'code.github.error.branchMoved';
  if (status === 429) return 'code.github.error.rateLimited';
  if (status === 502 || status === 503 || status === 504) return 'code.github.error.unavailable';
  return 'code.github.error.unknown';
}
