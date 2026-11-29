'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { API_URL } from '@/lib/constants';
import { withAuth } from '@/lib/authHeader';
import {
  GITHUB_EXPORT_UI,
  buildTree,
  createCodeClient,
  formatBytes,
  looksLikeGithubToken,
  parseGithubRepo,
  zipFileName,
  type CodeErrorKey,
  type CodeFile,
  type CodeListing,
  type ExportErrorKey,
  type TreeNode,
} from '@/lib/codeAccess';
import type { ProjectVersion } from '@/types/api';

// Loaded only when a file is opened. ssr: false because it needs the browser.
const CodeViewer = dynamic(() => import('./CodeViewer'), { ssr: false, loading: () => <div className="h-full rounded-lg border border-border bg-card" /> });

interface Props {
  projectId: string;
  projectTitle: string;
  versions: ProjectVersion[];
  isOwner: boolean;
  userId: string | null;
}

type Load = { state: 'idle' } | { state: 'loading' } | { state: 'ready'; listing: CodeListing } | { state: 'error'; errorKey: CodeErrorKey };

/** "Code": a read-only file tree and viewer, ZIP download of the current or an earlier version, and (for the creator) send to GitHub. */
export function CodeSection({ projectId, projectTitle, versions, isOwner, userId }: Props) {
  const t = useTranslations();
  const client = useMemo(() => createCodeClient({ baseUrl: API_URL, withAuth }), []);
  const [open, setOpen] = useState(false);
  const [sha, setSha] = useState<string>(''); // '' = the current version
  const [load, setLoad] = useState<Load>({ state: 'idle' });
  const [selected, setSelected] = useState<string | null>(null);
  const [note, setNote] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const read = useCallback(async (version: string) => {
    setLoad({ state: 'loading' });
    const r = await client.list(projectId, version || null);
    if (!r.ok) { setLoad({ state: 'error', errorKey: r.errorKey }); return; }
    setLoad({ state: 'ready', listing: r.listing });
    setSelected((prev) => (prev && r.listing.files.some((f) => f.path === prev) ? prev : (r.listing.files.find((f) => f.text && f.content !== undefined)?.path ?? null)));
  }, [client, projectId]);

  // Files are read when the panel is opened or the version is changed (from the handlers, not from an effect).
  function toggle() {
    const next = !open;
    setOpen(next);
    if (next && load.state === 'idle') void read(sha);
  }
  function pickVersion(v: string) {
    setSha(v); setNote(null);
    void read(v);
  }

  async function download() {
    if (busy) return;
    setBusy(true); setNote(null);
    const r = await client.download(projectId, sha || null);
    setBusy(false);
    if (!r.ok) { setNote({ kind: 'error', text: t(r.errorKey) }); return; }
    if (r.omitted > 0) setNote({ kind: 'error', text: t('code.zipOmitted', { count: r.omitted }) });
    try {
      const url = URL.createObjectURL(r.blob);
      const a = document.createElement('a');
      a.href = url; a.download = zipFileName(projectTitle, sha || null);
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch { setNote({ kind: 'error', text: t('code.downloadFailed') }); }
  }

  const file = load.state === 'ready' ? load.listing.files.find((f) => f.path === selected) ?? null : null;
  const btn = 'flex h-10 items-center rounded-lg border border-border px-3.5 text-[15px] font-medium text-foreground transition hover:bg-surface disabled:opacity-60';

  return (
    <section className="border-t border-border py-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-display text-lg font-semibold">{t('code.title')}</h2>
          <p className="mt-1 max-w-[62ch] text-sm text-muted">{t('code.hint')}</p>
        </div>
        <button onClick={toggle} aria-expanded={open} className={btn}>{open ? t('code.hide') : t('code.view')}</button>
      </div>

      {open && (
        <div className="mt-4">
          <div className="flex flex-wrap items-center gap-2">
            {isOwner && versions.length > 1 && (
              <label className="flex items-center gap-2 text-sm text-muted">
                <span>{t('code.version')}</span>
                <select
                  value={sha}
                  onChange={(e) => pickVersion(e.target.value)}
                  className="h-10 max-w-[16rem] rounded-lg border border-border bg-surface px-2 text-sm text-foreground"
                >
                  <option value="">{t('code.currentVersion')}</option>
                  {versions.map((v, i) => (
                    <option key={v.sha} value={v.sha}>
                      {t('code.versionOption', { number: versions.length - i, message: v.message.replace(/^Tweak:\s*/i, '').slice(0, 40) })}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button onClick={() => void download()} disabled={busy} className={btn}>{busy ? t('code.downloading') : t('code.download')}</button>
            {load.state === 'ready' && <span className="text-sm text-subtle">{t('code.summary', { count: load.listing.files.length, size: formatBytes(load.listing.totalBytes) })}</span>}
          </div>

          <div aria-live="polite" className="mt-2 text-sm empty:hidden">
            {note && <p className={note.kind === 'ok' ? 'text-success' : 'text-danger'}>{note.text}</p>}
          </div>

          {load.state === 'loading' && <p className="mt-3 text-muted">{t('code.loading')}</p>}
          {load.state === 'error' && (
            <div role="alert" className="mt-3 flex flex-wrap items-center gap-3">
              <p className="text-warning">{t(load.errorKey)}</p>
              <button onClick={() => void read(sha)} className={btn}>{t('code.retry')}</button>
            </div>
          )}
          {load.state === 'ready' && load.listing.files.length === 0 && <p className="mt-3 text-muted">{t('code.empty')}</p>}
          {load.state === 'ready' && load.listing.files.length > 0 && (
            <>
              {load.listing.omitted > 0 && <p className="mt-2 text-sm text-muted">{t('code.omitted', { count: load.listing.omitted })}</p>}
              {load.listing.skippedCount > 0 && <p className="mt-2 text-sm text-warning">{t('code.skippedNote', { count: load.listing.skippedCount })}</p>}
              {/* Phones: the file list on top, the viewer below. Wide screens: side by side. */}
              <div className="mt-3 grid gap-3 md:grid-cols-[240px_minmax(0,1fr)]">
                <nav aria-label={t('code.filesLabel')} className="max-h-56 overflow-auto rounded-lg border border-border bg-card p-1.5 md:max-h-[28rem]">
                  <Tree nodes={buildTree(load.listing.files)} files={load.listing.files} selected={selected} onSelect={setSelected} depth={0} />
                </nav>
                <div className="min-w-0">
                  {file ? <FileView key={file.path} file={file} /> : <p className="text-muted">{t('code.selectFile')}</p>}
                </div>
              </div>
            </>
          )}

          {GITHUB_EXPORT_UI && isOwner && userId && <GithubExport projectId={projectId} userId={userId} />}
        </div>
      )}
    </section>
  );
}

function Tree({ nodes, files, selected, onSelect, depth }: { nodes: TreeNode[]; files: CodeFile[]; selected: string | null; onSelect: (p: string) => void; depth: number }) {
  return (
    <ul role={depth === 0 ? 'tree' : 'group'} className="text-sm">
      {nodes.map((n) => {
        const f = n.dir ? null : files.find((x) => x.path === n.path);
        return (
          <li key={n.path} role="treeitem" aria-selected={!n.dir && selected === n.path} aria-expanded={n.dir ? true : undefined}>
            {n.dir ? (
              <>
                <div className="truncate px-2 py-1.5 text-subtle" style={{ paddingLeft: 8 + depth * 14 }}>{n.name}/</div>
                <Tree nodes={n.children ?? []} files={files} selected={selected} onSelect={onSelect} depth={depth + 1} />
              </>
            ) : (
              <button
                onClick={() => onSelect(n.path)}
                className={`flex min-h-10 w-full items-center justify-between gap-2 rounded-md px-2 text-left transition hover:bg-surface ${selected === n.path ? 'bg-surface text-foreground' : 'text-muted'}`}
                style={{ paddingLeft: 8 + depth * 14 }}
              >
                {/* file names are drawn as text by React: a name that looks like markup stays text */}
                <span className="truncate">{n.name}</span>
                <span className="shrink-0 text-xs text-subtle">{f && !f.text ? '' : formatBytes(n.size ?? 0)}</span>
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function FileView({ file }: { file: CodeFile }) {
  const t = useTranslations('code');
  const [copied, setCopied] = useState<'ok' | 'fail' | null>(null);

  async function copy() {
    if (file.content === undefined) return;
    try { await navigator.clipboard.writeText(file.content); setCopied('ok'); } catch { setCopied('fail'); }
    setTimeout(() => setCopied(null), 2500);
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 truncate text-sm font-medium" title={file.path}>{file.path}</p>
        <div className="flex items-center gap-2">
          <span className="rounded-md bg-surface px-2 py-0.5 text-xs text-muted">{t('readOnly')}</span>
          {file.content !== undefined && (
            <button onClick={() => void copy()} className="flex h-9 items-center rounded-lg border border-border px-3 text-sm font-medium transition hover:bg-surface">
              {copied === 'ok' ? t('copied') : t('copy')}
            </button>
          )}
        </div>
      </div>
      {copied === 'fail' && <p role="status" className="text-sm text-warning">{t('copyFailed')}</p>}
      {file.content !== undefined ? (
        <div className="h-[22rem] md:h-[28rem]"><CodeViewer content={file.content} language={file.language} label={file.path} /></div>
      ) : (
        <p className="rounded-lg border border-border bg-card p-4 text-sm text-muted">{file.tooLarge ? t('tooLarge') : t('notText')}</p>
      )}
    </div>
  );
}

/** Send the current version to a repository the creator owns. The token is typed here, sent once to our API, and cleared; it is never kept. */
function GithubExport({ projectId, userId }: { projectId: string; userId: string }) {
  const t = useTranslations();
  const client = useMemo(() => createCodeClient({ baseUrl: API_URL, withAuth }), []);
  const [status, setStatus] = useState<{ available: boolean; oauthConfigured: boolean } | null>(null);
  const [repo, setRepo] = useState('');
  const [token, setToken] = useState('');
  const [branch, setBranch] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ kind: 'ok'; url: string; text: string } | { kind: 'error'; text: string } | null>(null);

  useEffect(() => { let on = true; void client.githubStatus().then((s) => { if (on) setStatus(s); }); return () => { on = false; }; }, [client]);
  if (!status || !status.available) return null;

  async function send() {
    if (busy) return;
    const parsed = parseGithubRepo(repo);
    if (!parsed) { setResult({ kind: 'error', text: t('code.github.badRepo') }); return; }
    if (!looksLikeGithubToken(token.trim())) { setResult({ kind: 'error', text: t('code.github.badToken') }); return; }
    setBusy(true); setResult(null);
    const r = await client.exportToGithub({ projectId, userId, token: token.trim(), owner: parsed.owner, repo: parsed.repo, ...(branch.trim() ? { branch: branch.trim() } : {}) });
    setBusy(false);
    setToken(''); // never kept after a send, whatever the outcome
    if (!r.ok) { setResult({ kind: 'error', text: t(r.errorKey satisfies ExportErrorKey) }); return; }
    setResult({ kind: 'ok', url: r.repoUrl, text: t('code.github.sent', { count: r.fileCount, branch: r.branch }) });
  }

  const input = 'h-11 w-full rounded-lg border border-border bg-surface px-3 text-[15px] text-foreground';
  return (
    <div className="mt-6 border-t border-border pt-5">
      <h3 className="font-display text-base font-semibold">{t('code.github.title')}</h3>
      <p className="mt-1 max-w-[66ch] text-sm text-muted">{t('code.github.intro')}</p>
      <form onSubmit={(e) => { e.preventDefault(); void send(); }} autoComplete="off" className="mt-3 grid max-w-md gap-3">
        <label className="grid gap-1 text-sm text-muted">{t('code.github.repoLabel')}
          <input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder={t('code.github.repoPlaceholder')} className={input} autoCapitalize="none" spellCheck={false} />
        </label>
        <label className="grid gap-1 text-sm text-muted">{t('code.github.tokenLabel')}
          <input value={token} onChange={(e) => setToken(e.target.value)} type="password" name="github-token" autoComplete="off" className={input} autoCapitalize="none" spellCheck={false} />
        </label>
        <label className="grid gap-1 text-sm text-muted">{t('code.github.branchLabel')}
          <input value={branch} onChange={(e) => setBranch(e.target.value)} placeholder={t('code.github.branchPlaceholder')} className={input} autoCapitalize="none" spellCheck={false} />
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" disabled={busy} className="flex h-10 items-center rounded-lg bg-accent px-4 text-[15px] font-semibold text-white transition hover:bg-accent-hover disabled:opacity-60">
            {busy ? t('code.github.sending') : t('code.github.send')}
          </button>
          <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener noreferrer" className="text-sm text-accent-hover hover:underline">{t('code.github.tokenHelp')}</a>
        </div>
      </form>
      {!status.oauthConfigured && (
        <div className="mt-3 flex flex-wrap items-center gap-3 text-sm text-subtle">
          <button type="button" disabled aria-disabled="true" className="h-10 cursor-not-allowed rounded-lg border border-border px-3 opacity-60">{t('code.github.connect')}</button>
          <span>{t('code.github.notConfigured')}</span>
        </div>
      )}
      <div aria-live="polite" className="mt-3 text-sm empty:hidden">
        {result?.kind === 'error' && <p className="text-danger">{result.text}</p>}
        {result?.kind === 'ok' && (
          <p className="text-success">
            {result.text}{' '}
            {/^https:\/\/github\.com\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(result.url) && (
              <a href={result.url} target="_blank" rel="noopener noreferrer" className="text-accent-hover underline">{t('code.github.open')}</a>
            )}
          </p>
        )}
      </div>
    </div>
  );
}
