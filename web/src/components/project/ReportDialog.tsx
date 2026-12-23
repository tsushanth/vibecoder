'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/utils';

// Report an app made with VibeBuild (Google Play's AI-generated content policy asks for this in the app; the website matches it).
// POST /api/reports with the project id, one reason and an optional note. Works signed in or not.
export const REPORT_REASONS = ['offensive', 'sexual', 'violent', 'illegal', 'impersonation', 'other'] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];
export type ReportSurface = 'web_preview' | 'web_browse';
const NOTE_MAX = 1000;

type Phase = 'idle' | 'sending' | 'sent' | 'failed' | 'limited';

export function ReportDialog({ projectId, surface, onClose }: { projectId: string; surface: ReportSurface; onClose: () => void }) {
  const t = useTranslations('report');
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [note, setNote] = useState('');
  const [phase, setPhase] = useState<Phase>('idle');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function send() {
    if (!reason || phase === 'sending') return;
    setPhase('sending');
    try {
      await api.post('/api/reports', { projectId, reason, note: note.trim() || undefined, surface, platform: 'web' });
      setPhase('sent');
    } catch (e) {
      setPhase(e instanceof ApiError && e.status === 429 ? 'limited' : 'failed');
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="report-title"
      className="fixed inset-0 z-[70] flex items-center justify-center bg-background/80 p-4"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="w-[min(28rem,100%)] rounded-xl border border-border bg-card p-5 shadow-2xl">
        <h2 id="report-title" className="font-display text-lg font-semibold">{t('title')}</h2>
        {phase === 'sent' ? (
          <>
            <p role="status" className="mt-3 text-sm text-muted">{t('sent')}</p>
            <div className="mt-5 flex justify-end">
              <button type="button" onClick={onClose} className="h-10 rounded-lg bg-accent px-4 text-sm font-medium text-white transition hover:bg-accent-hover">{t('done')}</button>
            </div>
          </>
        ) : (
          <>
            <p className="mt-1 text-sm text-muted">{t('message')}</p>
            <div role="radiogroup" aria-label={t('reasonLabel')} className="mt-4 flex flex-wrap gap-2">
              {REPORT_REASONS.map((r) => (
                <button
                  key={r}
                  type="button"
                  role="radio"
                  aria-checked={reason === r}
                  onClick={() => setReason(r)}
                  className={cn(
                    'h-9 rounded-full border px-3 text-sm transition',
                    reason === r ? 'border-accent bg-accent/15 text-foreground' : 'border-border text-muted hover:bg-surface hover:text-foreground'
                  )}
                >
                  {t(`reason.${r}`)}
                </button>
              ))}
            </div>
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value.slice(0, NOTE_MAX))}
              placeholder={t('noteHint')}
              aria-label={t('noteHint')}
              rows={3}
              className="mt-4 w-full resize-none rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground placeholder:text-subtle focus:border-accent focus:outline-none"
            />
            {phase === 'failed' && <p role="alert" className="mt-2 text-sm text-warning">{t('failed')}</p>}
            {phase === 'limited' && <p role="alert" className="mt-2 text-sm text-warning">{t('limited')}</p>}
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={onClose} className="h-10 rounded-lg px-4 text-sm text-muted transition hover:bg-surface">{t('cancel')}</button>
              <button
                type="button"
                onClick={send}
                disabled={!reason || phase === 'sending'}
                className="h-10 rounded-lg bg-accent px-4 text-sm font-medium text-white transition hover:bg-accent-hover disabled:opacity-50"
              >
                {t('send')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** The flag icon used by the Report buttons. */
export function FlagIcon({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" strokeWidth={1.75} viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M4 21V4m0 0h11l-1.5 4L15 12H4" />
    </svg>
  );
}
