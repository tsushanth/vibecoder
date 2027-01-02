'use client';

import { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { api, ApiError } from '@/lib/api';
import { appSiteUrl } from '@/lib/previewSource';
import { base64OfDataUrl, checkDataFile, DATA_ACCEPT, dataErrorKey } from '@/lib/dataDash';
import type { ProjectSiteResponse } from '@/types/api';

const btn = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-border px-4 font-medium text-foreground transition hover:bg-surface disabled:cursor-not-allowed disabled:opacity-50';
const btnPrimary = 'inline-flex min-h-10 items-center justify-center rounded-lg bg-accent px-4 font-semibold text-white transition hover:bg-accent-deep disabled:cursor-not-allowed disabled:opacity-50';

interface ReplaceResponse { success?: boolean; bundle?: string; previewUrl?: string; rows?: number }

/**
 * A dashboard's actions, for its owner: Open dashboard (its live page; "Save as PDF" is on the page itself) and Replace data
 * (POST /api/projects/:id/data with a new spreadsheet: the charts stay and recompute from the new rows, no AI change is used).
 * `onReplaced` gets the new bundle so the page can show it; `onOpenFallback` runs when there is no live address yet.
 */
export function DashActions({ projectId, publishedUrl, onOpenFallback, onReplaced, disabled, className = '' }: {
  projectId: string | null;
  publishedUrl?: string | null;
  onOpenFallback?: () => void;
  onReplaced?: (bundle: string) => void;
  disabled?: boolean;
  className?: string;
}) {
  const t = useTranslations('dataDash');
  const [busy, setBusy] = useState<'open' | 'replace' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // message keys come as "dataDash.x.y"; this component's translator is already under dataDash
  const tr = (key: string) => t(key.replace(/^dataDash\./, ''));

  async function open() {
    if (!projectId) return;
    setError(null);
    const direct = publishedUrl && /^https:\/\//.test(publishedUrl) ? publishedUrl : null;
    if (direct) { window.open(direct, '_blank', 'noopener'); return; }
    // opened now, inside the tap, so the browser does not block it; pointed at the dashboard once its address is known
    const win = window.open('about:blank', '_blank');
    setBusy('open');
    let url: string | null = null;
    try {
      const r = await api.get<ProjectSiteResponse>(`/api/projects/${encodeURIComponent(projectId)}/preview-url`);
      url = appSiteUrl(r.publishedUrl) ?? appSiteUrl(r.previewUrl);
    } catch {
      url = null;
    } finally {
      setBusy(null);
    }
    if (url && win) {
      win.opener = null;
      win.location.href = url;
    } else {
      win?.close();
      onOpenFallback?.();
    }
  }

  function pick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !projectId) return;
    setDone(null);
    const bad = checkDataFile(file.name, file.size);
    if (bad) { setError(tr(dataErrorKey(bad) ?? 'dataDash.file.errors.unreadable')); return; }
    const reader = new FileReader();
    reader.onerror = () => setError(tr('dataDash.file.errors.unreadable'));
    reader.onload = async () => {
      const data = base64OfDataUrl(reader.result);
      if (!data) { setError(tr('dataDash.file.errors.unreadable')); return; }
      setBusy('replace');
      setError(null);
      try {
        const r = await api.post<ReplaceResponse>(`/api/projects/${encodeURIComponent(projectId)}/data`, { dataFile: { name: file.name, data } });
        if (!r?.success || typeof r.bundle !== 'string') { setError(tr('dataDash.errors.save')); return; }
        setDone(t('replaced', { name: file.name }));
        onReplaced?.(r.bundle);
      } catch (err) {
        const code = err instanceof ApiError ? err.data?.code : (err as { code?: unknown })?.code;
        const status = (err as { status?: unknown })?.status;
        setError(tr(dataErrorKey(code) ?? (status === 413 ? 'dataDash.file.errors.tooLarge' : 'dataDash.errors.save')));
      } finally {
        setBusy(null);
      }
    };
    reader.readAsDataURL(file);
  }

  const spinner = <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden />;
  const off = disabled || !projectId;

  return (
    <div className={className}>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => void open()} disabled={off || busy === 'open'} className={btnPrimary}>
          {t('open')}
        </button>
        <button type="button" onClick={() => fileRef.current?.click()} disabled={off || !!busy} className={btn}>
          {busy === 'replace' && spinner}
          <span>{t('replace')}</span>
        </button>
        <input ref={fileRef} type="file" accept={DATA_ACCEPT} className="hidden" onChange={pick} />
      </div>
      {done && <p className="mt-2 text-sm text-success" role="status">{done}</p>}
      {error && <p className="mt-2 text-sm text-danger" role="alert">{error}</p>}
    </div>
  );
}
