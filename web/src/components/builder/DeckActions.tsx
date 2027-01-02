'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { API_URL } from '@/lib/constants';
import { withAuth } from '@/lib/authHeader';
import { api } from '@/lib/api';
import { appSiteUrl } from '@/lib/previewSource';
import { downloadErrorKey, downloadName } from '@/lib/slides';
import type { ProjectSiteResponse } from '@/types/api';

const btn = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-border px-4 font-medium text-foreground transition hover:bg-surface disabled:cursor-not-allowed disabled:opacity-50';
const btnPrimary = 'inline-flex min-h-10 items-center justify-center rounded-lg bg-accent px-4 font-semibold text-white transition hover:bg-accent-deep disabled:cursor-not-allowed disabled:opacity-50';

type Format = 'pptx' | 'pdf';

/**
 * A slide deck's actions, for its owner: Present (the deck's live page: keyboard navigation, notes and full screen are on the
 * page itself), Download PowerPoint and Download PDF (GET /api/projects/:id/slides.pptx|pdf, saved as a file).
 * `onPresentFallback` runs when the deck has no live address yet (the in-app preview is shown instead).
 */
export function DeckActions({ projectId, publishedUrl, onPresentFallback, disabled, className = '' }: {
  projectId: string | null;
  publishedUrl?: string | null;
  onPresentFallback?: () => void;
  disabled?: boolean;
  className?: string;
}) {
  const t = useTranslations('slides');
  const [busy, setBusy] = useState<Format | 'present' | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function present() {
    if (!projectId) return;
    setError(null);
    const direct = publishedUrl && /^https:\/\//.test(publishedUrl) ? publishedUrl : null;
    if (direct) { window.open(direct, '_blank', 'noopener'); return; }
    // opened now, inside the tap, so the browser does not block it; pointed at the deck once its address is known
    const win = window.open('about:blank', '_blank');
    setBusy('present');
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
      onPresentFallback?.();
    }
  }

  async function download(format: Format) {
    if (!projectId || busy) return;
    setBusy(format);
    setError(null);
    try {
      const res = await fetch(`${API_URL}/api/projects/${encodeURIComponent(projectId)}/slides.${format}`, { headers: await withAuth({}) });
      if (!res.ok) {
        const body = await res.json().catch(() => ({} as Record<string, unknown>));
        setError(t(downloadErrorKey(format, res.status, body?.code).replace(/^slides\./, '')));
        return;
      }
      const blob = await res.blob();
      const href = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = href;
      a.download = downloadName(res.headers.get('content-disposition'), format);
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(href), 10_000);
    } catch {
      setError(t(format === 'pdf' ? 'errors.pdf' : 'errors.build'));
    } finally {
      setBusy(null);
    }
  }

  const spinner = <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden />;
  const off = disabled || !projectId;

  return (
    <div className={className}>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => void present()} disabled={off || busy === 'present'} className={btnPrimary}>
          {t('present')}
        </button>
        <button type="button" onClick={() => void download('pptx')} disabled={off || !!busy} className={btn}>
          {busy === 'pptx' && spinner}
          <span>{t('downloadPptx')}</span>
        </button>
        <button type="button" onClick={() => void download('pdf')} disabled={off || !!busy} className={btn}>
          {busy === 'pdf' && spinner}
          <span>{t('downloadPdf')}</span>
        </button>
      </div>
      {error && <p className="mt-2 text-sm text-danger" role="alert">{error}</p>}
    </div>
  );
}
