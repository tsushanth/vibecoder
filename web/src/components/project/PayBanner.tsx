'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { API_URL } from '@/lib/constants';
import { withAuth } from '@/lib/authHeader';
import { createSecretsClient } from '@/lib/secrets';
import { payBanner } from '@/lib/payKeys';

// "Payments are off" notice for an app that sells things while its Stripe secret key is not stored. Every checkout fails until
// then (the buyer sees the app's "owner still needs to add Stripe keys" message), so this sits near the top of the project page
// and sends the creator to the App keys card, which opens by itself while a key is missing.
export function PayBanner({ projectId, reloadKey }: { projectId: string; reloadKey?: string | number }) {
  const t = useTranslations('payBanner');
  const client = useMemo(() => createSecretsClient({ baseUrl: API_URL, withAuth }), []);
  const [banner, setBanner] = useState<{ tried: number | null } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      const r = await client.list(projectId);
      if (!cancelled) setBanner(r.ok ? payBanner(r.data) : null);
    };
    void run();
    const timer = setTimeout(() => void run(), 15000); // the manifest is registered shortly after a build finishes
    return () => { cancelled = true; clearTimeout(timer); };
  }, [client, projectId, reloadKey]);

  if (!banner) return null;
  return (
    <section role="status" aria-labelledby="pay-banner-title" className="mt-4 max-w-xl rounded-xl border border-warning/50 bg-warning/10 p-4">
      <h2 id="pay-banner-title" className="font-display text-base font-semibold text-warning">{t('title')}</h2>
      <p className="mt-1 text-sm text-foreground">{t('body')}</p>
      {banner.tried !== null && banner.tried > 0 && <p className="mt-2 text-sm font-semibold text-foreground">{t('tried', { count: banner.tried })}</p>}
      <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm text-muted">
        <li>{t('step1')}</li>
        <li>{t('step2')}</li>
        <li>{t('step3')}</li>
      </ol>
      <button
        type="button"
        onClick={() => document.getElementById('app-keys')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
        className="mt-3 h-10 rounded-lg bg-foreground px-4 text-sm font-medium text-background transition hover:opacity-90"
      >
        {t('action')}
      </button>
    </section>
  );
}
