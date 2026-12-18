'use client';

import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { AppVisits } from '@/lib/visits';
import { qrSvgPath, shareableUrl, telegramShareUrl, whatsappShareUrl } from '@/lib/shareKit';

interface Props {
  /** The app's public address. The creator's signed open link must never be passed here. */
  url: string;
  visits?: AppVisits;
  /** YYYY-MM-DD the visit counter started (GET /api/visits countingSince). */
  countingSince?: string | null;
  /** Hide the link row where the surface already shows the address with its own copy button (the publish dialog). */
  withLink?: boolean;
}

const btn = 'flex h-10 flex-1 items-center justify-center gap-1.5 rounded-lg border border-border px-3 text-sm font-medium transition hover:bg-surface';

/** First-visitor kit: the share link with a copy button, a QR code, the visit counter and WhatsApp / Telegram share buttons. */
export function ShareKit({ url, visits, countingSince, withLink = true }: Props) {
  const t = useTranslations('share');
  const ta = useTranslations('apps');
  const locale = useLocale();
  const [copied, setCopied] = useState(false);
  const link = shareableUrl(url);
  const qr = useMemo(() => (link ? qrSvgPath(link) : null), [link]);
  if (!link || !qr) return null;

  async function copy() {
    try {
      await navigator.clipboard.writeText(link!);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // clipboard blocked: the address stays selectable in the field
    }
  }

  const since = countingSince
    ? new Date(`${countingSince}T00:00:00Z`).toLocaleDateString(locale, { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' })
    : null;

  return (
    <section aria-label={t('title')} className="rounded-xl border border-border bg-card p-4">
      <h3 className="font-display text-base font-semibold text-foreground">{t('title')}</h3>
      <p className="mt-0.5 text-sm text-muted">{t('hint')}</p>

      {withLink && (
        <div className="mt-3 flex gap-2">
          <input
            readOnly
            value={link}
            aria-label={t('link')}
            onFocus={(e) => e.currentTarget.select()}
            className="h-10 min-w-0 flex-1 rounded-lg border border-border bg-background px-3 text-sm text-foreground"
          />
          <button onClick={() => void copy()} className="h-10 shrink-0 rounded-lg border border-border px-4 text-sm font-medium transition hover:bg-surface">
            {copied ? ta('publish.copied') : ta('publish.copy')}
          </button>
        </div>
      )}

      <div className="mt-4 flex flex-col items-center gap-4 sm:flex-row sm:items-start">
        {/* dark on white in every theme: phone cameras read light codes on dark backgrounds badly */}
        <svg
          role="img"
          aria-label={t('qrAlt', { url: link })}
          viewBox={`0 0 ${qr.size} ${qr.size}`}
          shapeRendering="crispEdges"
          className="h-36 w-36 shrink-0 rounded-md"
        >
          <rect width={qr.size} height={qr.size} fill="#ffffff" />
          <path d={qr.path} fill="#000000" />
        </svg>
        <div className="min-w-0 flex-1 text-center sm:text-left">
          <p className="text-sm text-muted">{t('qrHint')}</p>
          <div className="mt-3 flex gap-2">
            <a href={whatsappShareUrl(ta('shareText', { url: link }))} target="_blank" rel="noopener noreferrer" className={btn}>
              {t('whatsapp')}
            </a>
            <a href={telegramShareUrl(link, t('message'))} target="_blank" rel="noopener noreferrer" className={btn}>
              {t('telegram')}
            </a>
          </div>
          {visits && (
            <div className="mt-3">
              <p className="text-sm font-medium text-foreground">
                {visits.total === 0 ? t('noVisits') : ta('visits.summary', { today: visits.today, week: visits.last7Days, total: visits.total })}
              </p>
              {since && <p className="mt-0.5 text-xs text-subtle">{ta('visits.hint', { date: since })}</p>}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
