'use client';

import { useCallback, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { API_URL } from '@/lib/constants';
import { withAuth } from '@/lib/authHeader';
import {
  createCodeClient, formatBytes, zipFileName, GITHUB_EXPORT_UI, looksLikeGithubToken, parseGithubRepo,
  type CodeErrorKey, type CodeListing,
} from '@/lib/codeAccess';

interface Props {
  projectId: string;
  projectTitle: string;
  /** The signed-in creator's id; the export route checks it against their sign-in token. */
  userId?: string;
}

type Load = { state: 'idle' } | { state: 'loading' } | { state: 'ready'; listing: CodeListing } | { state: 'error'; errorKey: CodeErrorKey };

/** "Code": a read-only list of the app's files with their text, and a ZIP download. For the creator only. */
export function CodeSection({ projectId, projectTitle, userId }: Props) {
  const t = useTranslations();
  const client = useMemo(() => createCodeClient({ baseUrl: API_URL, withAuth }), []);
  const [load, setLoad] = useState<Load>({ state: 'idle' });
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const read = useCallback(async () => {
    setLoad({ state: 'loading' });
    const r = await client.list(projectId);
    if (!r.ok) { setLoad({ state: 'error', errorKey: r.errorKey }); return; }
    setLoad({ state: 'ready', listing: r.listing });
    setSelected((cur) => cur ?? r.listing.files.find((f) => f.content !== undefined)?.path ?? null);
  }, [client, projectId]);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && load.state !== 'ready' && load.state !== 'loading') void read();
  };

  const download = async () => {
    setBusy(true); setNote(null);
    const r = await client.download(projectId);
    setBusy(false);
    if (!r.ok) { setNote({ kind: 'error', text: t(r.errorKey) }); return; }
    const url = URL.createObjectURL(r.blob);
    const a = document.createElement('a');
    a.href = url; a.download = zipFileName(projectTitle);
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    setNote({ kind: 'ok', text: r.omitted > 0 ? t('code.downloadedOmitted', { count: r.omitted }) : t('code.downloaded') });
  };

  const listing = load.state === 'ready' ? load.listing : null;
  const file = listing?.files.find((f) => f.path === selected) ?? null;

  return (
    <section className="border-t border-border py-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold">{t('code.title')}</h2>
          <p className="mt-1 text-sm text-muted">{t('code.hint')}</p>
        </div>
        <div className="flex gap-2">
          <button onClick={toggle} aria-expanded={open} className="h-10 rounded-lg border border-border px-4 text-sm font-medium transition hover:bg-surface">
            {open ? t('code.hide') : t('code.show')}
          </button>
          <button onClick={() => void download()} disabled={busy} className="h-10 rounded-lg border border-border px-4 text-sm font-medium transition hover:bg-surface disabled:opacity-60">
            {busy ? t('code.downloading') : t('code.download')}
          </button>
        </div>
      </div>
      <div aria-live="polite" className="mt-2 text-sm empty:hidden">
        {note && <p className={note.kind === 'ok' ? 'text-success' : 'text-danger'}>{note.text}</p>}
      </div>

      {open && (
        <div className="mt-4">
          {load.state === 'loading' && <p className="text-muted">{t('code.loading')}</p>}
          {load.state === 'error' && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-warning">{t(load.errorKey)}</p>
              {load.errorKey !== 'code.error.signIn' && (
                <button onClick={() => void read()} className="h-10 shrink-0 rounded-lg border border-border px-4 text-sm font-medium transition hover:bg-surface">{t('code.retry')}</button>
              )}
            </div>
          )}
          {listing && (
            <div className="grid gap-3 md:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
              <ul aria-label={t('code.files')} className="max-h-96 overflow-auto rounded-lg border border-border bg-card text-sm">
                {listing.files.map((f) => (
                  <li key={f.path}>
                    <button
                      onClick={() => setSelected(f.path)}
                      aria-current={f.path === selected ? 'true' : undefined}
                      className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition hover:bg-surface ${f.path === selected ? 'bg-surface font-medium' : ''}`}
                    >
                      <span className="min-w-0 break-all">{f.path}</span>
                      <span className="shrink-0 text-xs text-muted">{formatBytes(f.size)}</span>
                    </button>
                  </li>
                ))}
              </ul>
              <div className="min-w-0">
                {file && file.content !== undefined ? (
                  // Drawn as text only (a React text node inside <pre>): a file holding markup or script is shown as characters.
                  <pre tabIndex={0} aria-label={t('code.fileLabel', { name: file.path })} className="max-h-96 overflow-auto rounded-lg border border-border bg-card p-3 font-mono text-xs leading-relaxed">{file.content}</pre>
                ) : (
                  <p className="rounded-lg border border-border bg-card p-3 text-sm text-muted">
                    {file ? (file.tooLarge ? t('code.tooLarge') : t('code.notText')) : t('code.pickFile')}
                  </p>
                )}
              </div>
            </div>
          )}
          {listing && listing.skippedCount > 0 && <p className="mt-2 text-sm text-muted">{t('code.skipped', { count: listing.skippedCount })}</p>}
        </div>
      )}
      {GITHUB_EXPORT_UI && userId && <GithubExport projectId={projectId} userId={userId} client={client} />}
    </section>
  );
}

/** Send the current version to a repository the creator owns. The token is typed here, sent once to our API, and cleared; it is never kept. */
function GithubExport({ projectId, userId, client }: { projectId: string; userId: string; client: ReturnType<typeof createCodeClient> }) {
  const t = useTranslations();
  const [repo, setRepo] = useState('');
  const [token, setToken] = useState('');
  const [branch, setBranch] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ kind: 'ok'; text: string; url: string } | { kind: 'error'; text: string } | null>(null);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseGithubRepo(repo);
    if (!parsed) { setResult({ kind: 'error', text: t('code.github.badRepo') }); return; }
    if (!looksLikeGithubToken(token.trim())) { setResult({ kind: 'error', text: t('code.github.badToken') }); return; }
    setBusy(true); setResult(null);
    const r = await client.exportToGithub({ projectId, userId, token: token.trim(), owner: parsed.owner, repo: parsed.repo, ...(branch.trim() ? { branch: branch.trim() } : {}) });
    setBusy(false);
    setToken(''); // never kept after a send, whatever the outcome
    if (!r.ok) { setResult({ kind: 'error', text: t(r.errorKey) }); return; }
    setResult({ kind: 'ok', url: r.repoUrl, text: t('code.github.sent', { count: r.fileCount, branch: r.branch }) });
  };

  const input = 'h-10 rounded-lg border border-border bg-card px-3 text-sm text-foreground';
  return (
    <form onSubmit={(e) => void send(e)} className="mt-6 rounded-lg border border-border p-4">
      <h3 className="font-display text-base font-semibold">{t('code.github.title')}</h3>
      <p className="mt-1 max-w-[66ch] text-sm text-muted">{t('code.github.intro')}</p>
      <div className="mt-3 grid gap-3 md:grid-cols-3">
        <label className="grid gap-1 text-sm text-muted">{t('code.github.repoLabel')}
          <input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder={t('code.github.repoPlaceholder')} className={input} autoCapitalize="none" spellCheck={false} />
        </label>
        <label className="grid gap-1 text-sm text-muted">{t('code.github.tokenLabel')}
          <input value={token} onChange={(e) => setToken(e.target.value)} type="password" name="github-token" autoComplete="off" className={input} autoCapitalize="none" spellCheck={false} />
        </label>
        <label className="grid gap-1 text-sm text-muted">{t('code.github.branchLabel')}
          <input value={branch} onChange={(e) => setBranch(e.target.value)} placeholder={t('code.github.branchPlaceholder')} className={input} autoCapitalize="none" spellCheck={false} />
        </label>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button type="submit" disabled={busy} className="h-10 rounded-lg border border-border px-4 text-sm font-medium transition hover:bg-surface disabled:opacity-60">
          {busy ? t('code.github.sending') : t('code.github.send')}
        </button>
        <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener noreferrer" className="text-sm text-accent-hover hover:underline">{t('code.github.tokenHelp')}</a>
      </div>
      <div aria-live="polite" className="mt-2 text-sm empty:hidden">
        {result && (
          <p className={result.kind === 'ok' ? 'text-success' : 'text-danger'}>
            {result.text}{' '}
            {result.kind === 'ok' && /^https:\/\/github\.com\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(result.url) && (
              <a href={result.url} target="_blank" rel="noopener noreferrer" className="text-accent-hover underline">{t('code.github.open')}</a>
            )}
          </p>
        )}
      </div>
    </form>
  );
}
