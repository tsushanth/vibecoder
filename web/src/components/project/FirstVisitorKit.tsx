'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { firstThisSession } from '@/lib/clientEvents';
import { track } from '@/lib/track';
import { kitState, visitsBucket, whatsappShareUrl, type KitVisits } from '@/lib/visitorKit';

const btn = 'flex h-10 items-center gap-2 rounded-lg border border-border px-4 text-[15px] font-medium transition hover:bg-surface';

/**
 * Shown to the creator on their own published app, only when NEXT_PUBLIC_FIRST_VISITOR_KIT=1: the address with a copy button, a
 * WhatsApp link with no recipient, and the visit count (an empty state while it is zero). A missing count is never drawn as zero.
 */
export function FirstVisitorKit({ projectId, liveUrl, visits }: { projectId: string; liveUrl: string; visits: KitVisits }) {
  const t = useTranslations('apps.kit');
  const ta = useTranslations('apps');
  const [copied, setCopied] = useState(false);
  const state = kitState(visits);

  useEffect(() => {
    if (state === 'unknown' || !visits) return;
    if (firstThisSession(`vb_kit_shown:${projectId}`)) track('visitor_kit_shown', { projectId, visitsBucket: visitsBucket(visits.total) });
  }, [projectId, state, visits]);

  async function copy() {
    track('share_clicked', { projectId, method: 'link', surface: 'visitor_kit' });
    try {
      await navigator.clipboard.writeText(liveUrl);
      track('link_copied', { projectId, surface: 'visitor_kit' });
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      /* clipboard blocked: the address is on screen to copy by hand */
    }
  }

  return (
    <section aria-label={t('title')} className="mt-4 max-w-xl rounded-xl border border-border p-4">
      <h2 className="text-sm font-semibold">{t('title')}</h2>
      {visits && (
        <div className="mt-2">
          <p className="font-medium text-foreground">{t('visitsCount', { count: visits.total })}</p>
          {state === 'empty' ? (
            <p className="mt-0.5 text-sm text-muted">{t('emptyBody')}</p>
          ) : (
            <p className="mt-0.5 text-sm text-muted">{t('visitsDetail', { today: visits.today, week: visits.last7Days })}</p>
          )}
        </div>
      )}
      <p className="mt-3 break-all rounded-lg bg-surface px-3 py-2 text-sm">{liveUrl}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={() => void copy()} className={btn}>
          {copied ? t('linkCopied') : t('copyLink')}
        </button>
        <a
          href={whatsappShareUrl(ta('shareText', { url: liveUrl }))}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => track('share_clicked', { projectId, method: 'whatsapp', surface: 'visitor_kit' })}
          className={btn}
        >
          {t('whatsapp')}
        </a>
      </div>
    </section>
  );
}
