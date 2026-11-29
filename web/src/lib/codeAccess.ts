// Code access in the web app: a read-only code view, ZIP download, "send to GitHub" and import of a static site.
// Pure helpers and a small client for GET /api/projects/:id/code, GET /api/projects/:id/download, POST /api/projects/import,
// GET /api/github/status and POST /api/github/export. Every switch defaults OFF; the server is the gate (it answers 404 when its
// own switch is off), the switches here only hide the buttons. Error results carry a translation key, never server text.

// Read at BUILD time (NEXT_PUBLIC_* is inlined), like NEXT_PUBLIC_VIBEBUILD_ALL_FREE.
const on = (v: string | undefined) => v === '1' || v === 'true';
export const CODE_VIEW: boolean = on(process.env.NEXT_PUBLIC_CODE_VIEW);
export const GITHUB_EXPORT_UI: boolean = on(process.env.NEXT_PUBLIC_GITHUB_EXPORT_UI);
export const PROJECT_IMPORT: boolean = on(process.env.NEXT_PUBLIC_PROJECT_IMPORT);

export const MAX_IMPORT_ZIP_BYTES = 5 * 1024 * 1024;
export const MAX_IMPORT_HTML_BYTES = 1024 * 1024;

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
  sha: string | null;
  /** How many stored files could not be listed (names the view and the ZIP cannot carry). */
  skippedCount: number;
}

export const CODE_ERROR_KEYS = [
  'code.error.signIn', 'code.error.ownerOnly', 'code.error.busy', 'code.error.notFound', 'code.error.noFiles', 'code.error.versionNotFound', 'code.error.unavailable',
  'code.error.rateLimited', 'code.error.unreadable', 'code.error.network', 'code.error.unknown',
] as const;
export type CodeErrorKey = (typeof CODE_ERROR_KEYS)[number];

export function codeErrorKey(status: number, code?: unknown): CodeErrorKey {
  if (status === 401) return 'code.error.signIn';
  if (status === 403) return 'code.error.ownerOnly';
  if (code === 'busy') return 'code.error.busy';
  if (status === 404) return code === 'version_not_found' ? 'code.error.versionNotFound' : code === 'no_files' || code === 'no_history' ? 'code.error.noFiles' : 'code.error.notFound';
  if (status === 429) return 'code.error.rateLimited';
  if (status === 422) return 'code.error.unreadable';
  if (status === 502 || status === 503 || status === 504) return 'code.error.unavailable';
  return 'code.error.unknown';
}

/** Names of the files the import left out because VibeBuild keeps those names for itself (each cut to 80 characters). */
export function reservedNames(skipped: unknown): string[] {
  if (!Array.isArray(skipped)) return [];
  const out: string[] = [];
  for (const x of skipped as { path?: unknown; reason?: unknown }[]) {
    if (x && x.reason === 'reserved_file' && typeof x.path === 'string' && x.path) out.push(x.path.slice(0, 80));
  }
  return out;
}

const SHA = /^[0-9a-f]{7,40}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isSha = (s: unknown): s is string => typeof s === 'string' && SHA.test(s);

/** The path (with query) for a project's code or download. Throws on an id or commit that could change the path. */
export function codePath(projectId: string, kind: 'code' | 'download', sha?: string | null): string {
  if (!UUID.test(projectId)) throw new Error('bad project id');
  if (sha != null && !isSha(sha)) throw new Error('bad version');
  return `/api/projects/${projectId}/${kind}${sha ? `?sha=${sha}` : ''}`;
}

/** Only well-formed entries; anything else from the server is dropped, never rendered. */
export function parseListing(raw: unknown): CodeListing | null {
  const o = raw as { files?: unknown; omitted?: unknown; totalBytes?: unknown; sha?: unknown; skippedCount?: unknown } | null;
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
    files, omitted: typeof o.omitted === 'number' ? o.omitted : 0, totalBytes: typeof o.totalBytes === 'number' ? o.totalBytes : 0, sha: typeof o.sha === 'string' ? o.sha : null,
    skippedCount: typeof o.skippedCount === 'number' && o.skippedCount > 0 ? Math.floor(o.skippedCount) : 0,
  };
}

export interface TreeNode { name: string; path: string; dir: boolean; size?: number; children?: TreeNode[] }

/** Folders first, then files, each alphabetical; index.html is first among the top-level files. */
export function buildTree(files: { path: string; size: number }[]): TreeNode[] {
  const root: TreeNode[] = [];
  for (const f of files) {
    const parts = f.path.split('/');
    let level = root;
    parts.forEach((name, i) => {
      const path = parts.slice(0, i + 1).join('/');
      if (i === parts.length - 1) { level.push({ name, path, dir: false, size: f.size }); return; }
      let d = level.find((n) => n.dir && n.name === name);
      if (!d) { d = { name, path, dir: true, children: [] }; level.push(d); }
      level = d.children!;
    });
  }
  const sort = (nodes: TreeNode[], top: boolean) => {
    nodes.sort((a, b) => (a.dir !== b.dir ? (a.dir ? -1 : 1) : top && a.name === 'index.html' ? -1 : top && b.name === 'index.html' ? 1 : a.name.localeCompare(b.name)));
    for (const n of nodes) if (n.children) sort(n.children, false);
  };
  sort(root, true);
  return root;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** A download name that cannot carry a path or a quote, whatever the title holds. */
export function zipFileName(title: string, sha?: string | null): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'app';
  return `${slug}${sha && isSha(sha) ? `-${sha.slice(0, 7).toLowerCase()}` : ''}.zip`;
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

// ---- import

export const IMPORT_ERROR_KEYS = [
  'import.error.signIn', 'import.error.tooLarge', 'import.error.badZip', 'import.error.noIndex', 'import.error.framework',
  'import.error.scan', 'import.error.rateLimited', 'import.error.unavailable', 'import.error.network', 'import.error.unknown',
] as const;
export type ImportErrorKey = (typeof IMPORT_ERROR_KEYS)[number];

export function importErrorKey(status: number, code?: unknown): ImportErrorKey {
  if (status === 401 || status === 403) return 'import.error.signIn';
  if (code === 'framework_source') return 'import.error.framework';
  if (code === 'no_index_html') return 'import.error.noIndex';
  if (code === 'scan_failed') return 'import.error.scan';
  if (status === 413) return 'import.error.tooLarge';
  if (status === 429) return 'import.error.rateLimited';
  if (status === 400 || status === 422) return 'import.error.badZip';
  if (status === 502 || status === 503 || status === 504) return 'import.error.unavailable';
  return 'import.error.unknown';
}

export function zipProblem(file: { size: number; name: string }): 'import.error.tooLarge' | 'import.error.badZip' | null {
  if (file.size > MAX_IMPORT_ZIP_BYTES) return 'import.error.tooLarge';
  if (!/\.zip$/i.test(file.name) || file.size < 22) return 'import.error.badZip';
  return null;
}

/** An ArrayBuffer as base64, in chunks (a 5 MB file must not blow the argument limit of String.fromCharCode). */
export function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// ---- client

type WithAuth = (h: Record<string, string>) => Promise<Record<string, string>>;
export interface CodeClientDeps { baseUrl: string; withAuth: WithAuth; fetchImpl?: typeof fetch }
const jsonOrNull = async (r: Response): Promise<Record<string, unknown> | null> => { try { return (await r.json()) as Record<string, unknown>; } catch { return null; } };

export function createCodeClient({ baseUrl, withAuth, fetchImpl = fetch }: CodeClientDeps) {
  const call = async (path: string, init: RequestInit = {}) => fetchImpl(`${baseUrl}${path}`, { ...init, headers: await withAuth({ ...(init.body ? { 'Content-Type': 'application/json' } : {}) }) });
  return {
    async list(projectId: string, sha?: string | null): Promise<{ ok: true; listing: CodeListing } | { ok: false; errorKey: CodeErrorKey }> {
      try {
        const r = await call(codePath(projectId, 'code', sha));
        const body = await jsonOrNull(r);
        if (!r.ok) return { ok: false, errorKey: codeErrorKey(r.status, body?.code) };
        const listing = parseListing(body);
        return listing ? { ok: true, listing } : { ok: false, errorKey: 'code.error.unreadable' };
      } catch { return { ok: false, errorKey: 'code.error.network' }; }
    },
    async download(projectId: string, sha?: string | null): Promise<{ ok: true; blob: Blob; omitted: number } | { ok: false; errorKey: CodeErrorKey }> {
      try {
        const r = await call(codePath(projectId, 'download', sha));
        if (!r.ok) return { ok: false, errorKey: codeErrorKey(r.status, (await jsonOrNull(r))?.code) };
        const omitted = Number(r.headers.get('x-omitted-files') ?? 0);
        return { ok: true, blob: await r.blob(), omitted: Number.isFinite(omitted) && omitted > 0 ? Math.floor(omitted) : 0 };
      } catch { return { ok: false, errorKey: 'code.error.network' }; }
    },
    async githubStatus(): Promise<{ available: boolean; oauthConfigured: boolean }> {
      try {
        const r = await call('/api/github/status');
        const b = await jsonOrNull(r);
        if (!r.ok || !b) return { available: false, oauthConfigured: false };
        return { available: true, oauthConfigured: (b.oauth as { configured?: unknown } | undefined)?.configured === true };
      } catch { return { available: false, oauthConfigured: false }; }
    },
    async exportToGithub(a: { projectId: string; userId: string; token: string; owner: string; repo: string; branch?: string }):
      Promise<{ ok: true; repoUrl: string; branch: string; fileCount: number } | { ok: false; errorKey: ExportErrorKey }> {
      try {
        const r = await call('/api/github/export', { method: 'POST', body: JSON.stringify(a) });
        const b = await jsonOrNull(r);
        if (!r.ok) return { ok: false, errorKey: exportErrorKey(r.status, b?.error) };
        return { ok: true, repoUrl: String(b?.repoUrl ?? ''), branch: String(b?.branch ?? ''), fileCount: Number(b?.fileCount ?? 0) };
      } catch { return { ok: false, errorKey: 'code.github.error.unavailable' }; }
    },
    async importProject(a: { creatorId: string; creatorName?: string; title?: string; zip?: string; html?: string }):
      Promise<{ ok: true; projectId: string; fileCount: number; skipped: number; reserved: string[]; warnings: string[] } | { ok: false; errorKey: ImportErrorKey; findings?: { kind: string; file: string; line: number }[] }> {
      try {
        const r = await call('/api/projects/import', { method: 'POST', body: JSON.stringify(a) });
        const b = await jsonOrNull(r);
        if (!r.ok) return { ok: false, errorKey: importErrorKey(r.status, b?.code), ...(Array.isArray(b?.findings) ? { findings: b.findings as { kind: string; file: string; line: number }[] } : {}) };
        return { ok: true, projectId: String(b?.projectId ?? ''), fileCount: Number(b?.fileCount ?? 0), skipped: Array.isArray(b?.skipped) ? b.skipped.length : 0, reserved: reservedNames(b?.skipped), warnings: Array.isArray(b?.warnings) ? (b.warnings as unknown[]).filter((w): w is string => typeof w === 'string') : [] };
      } catch { return { ok: false, errorKey: 'import.error.network' }; }
    },
  };
}
