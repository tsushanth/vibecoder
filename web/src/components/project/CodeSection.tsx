'use client';

import { useCallback, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { API_URL } from '@/lib/constants';
import { withAuth } from '@/lib/authHeader';
import { createCodeClient, formatBytes, zipFileName, type CodeErrorKey, type CodeListing } from '@/lib/codeAccess';

interface Props {
  projectId: string;
  projectTitle: string;
}

type Load = { state: 'idle' } | { state: 'loading' } | { state: 'ready'; listing: CodeListing } | { state: 'error'; errorKey: CodeErrorKey };

/** "Code": a read-only list of the app's files with their text, and a ZIP download. For the creator only. */
export function CodeSection({ projectId, projectTitle }: Props) {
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
    </section>
  );
}
