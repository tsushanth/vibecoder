'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { API_URL } from '@/lib/constants';
import { withAuth } from '@/lib/authHeader';
import { extractBundle, createPreviewHtml } from '@/lib/zip';
import { withStorageShim } from '@/lib/previewSource';
import { fetchVersionBundle, type VersionPreviewErrorKey } from '@/lib/versionPreview';

type Load = { state: 'loading' } | { state: 'ready'; html: string } | { state: 'error'; key: VersionPreviewErrorKey | 'parity.versions.error.empty' };

/** An older version shown in a frame with no origin (scripts only), with one tap to restore it. Nothing changes until Restore. */
export function VersionPreviewDialog({ projectId, sha, label, restoring, onRestore, onClose }: {
  projectId: string; sha: string; label: string; restoring: boolean; onRestore: () => void; onClose: () => void;
}) {
  const t = useTranslations();
  const [load, setLoad] = useState<Load>({ state: 'loading' });

  useEffect(() => {
    let live = true;
    void (async () => {
      const r = await fetchVersionBundle({ baseUrl: API_URL, withAuth }, projectId, sha);
      if (!live) return;
      if (!r.ok) { setLoad({ state: 'error', key: r.errorKey }); return; }
      try {
        const html = createPreviewHtml(await extractBundle(r.bundle));
        if (live) setLoad(html ? { state: 'ready', html: withStorageShim(html) } : { state: 'error', key: 'parity.versions.error.empty' });
      } catch {
        if (live) setLoad({ state: 'error', key: 'parity.versions.error.empty' });
      }
    })();
    return () => { live = false; };
  }, [projectId, sha]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div role="dialog" aria-modal="true" aria-label={t('parity.versions.previewTitle', { label })} className="fixed inset-0 z-[60] flex items-center justify-center bg-background/80 p-4">
      <div className="flex h-[min(44rem,90vh)] w-[min(28rem,100%)] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xl">
        <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
          <div className="min-w-0">
            <p className="truncate font-medium">{t('parity.versions.previewTitle', { label })}</p>
            <p className="text-xs text-muted">{t('parity.versions.previewHint')}</p>
          </div>
          <button type="button" onClick={onClose} className="h-10 shrink-0 rounded-lg px-3 text-sm text-muted transition hover:bg-surface">{t('parity.versions.close')}</button>
        </div>
        <div className="min-h-0 flex-1 bg-white">
          {load.state === 'loading' && <p className="p-4 text-sm text-muted">{t('parity.versions.loading')}</p>}
          {load.state === 'error' && <p role="alert" className="p-4 text-sm text-warning">{t(load.key)}</p>}
          {load.state === 'ready' && (
            <iframe srcDoc={load.html} sandbox="allow-scripts" title={t('parity.versions.previewTitle', { label })} className="h-full w-full border-0" />
          )}
        </div>
        <div className="flex justify-end gap-2 border-t border-border px-4 py-3">
          <button type="button" onClick={onRestore} disabled={restoring} className="h-10 rounded-lg bg-accent px-4 text-sm font-medium text-white transition hover:bg-accent-hover disabled:opacity-60">
            {restoring ? t('parity.versions.restoring') : t('parity.versions.restore')}
          </button>
        </div>
      </div>
    </div>
  );
}
