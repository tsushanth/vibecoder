'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { API_URL } from '@/lib/constants';
import { withAuth } from '@/lib/authHeader';
import { createSecretsClient } from '@/lib/secrets';
import { payBanner, payConnect, type PayConnectView } from '@/lib/payKeys';

// With Stripe Connect on (the server sends pay.connect), the notice is a single "Connect with Stripe" button, and once connected a
// small "Stripe connected" row with Disconnect. Without it (Connect switched off, older server), the manual steps below.
// "Payments are off" notice for an app that sells things while its Stripe secret key is not stored. Every checkout fails until
// then (the buyer sees the app's "owner still needs to add Stripe keys" message), so this sits near the top of the project page
// and sends the creator to the App keys card, which opens by itself while a key is missing.
export function PayBanner({ projectId, reloadKey }: { projectId: string; reloadKey?: string | number }) {
  const t = useTranslations('payBanner');
  const client = useMemo(() => createSecretsClient({ baseUrl: API_URL, withAuth }), []);
  const [banner, setBanner] = useState<{ tried: number | null } | null>(null);
  const [connect, setConnect] = useState<PayConnectView | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      const r = await client.list(projectId);
      if (cancelled) return;
      const c = r.ok ? payConnect(r.data) : null;
      setConnect(c);
      setBanner(r.ok && !c ? payBanner(r.data) : null);
    };
    void run();
    const timer = setTimeout(() => void run(), 15000); // the manifest is registered shortly after a build finishes
    // back from Stripe in this tab or another one: read the connection again (the server refreshes it from Stripe)
    const onFocus = () => { if (document.visibilityState === 'visible') void run(); };
    document.addEventListener('visibilitychange', onFocus);
    return () => { cancelled = true; clearTimeout(timer); document.removeEventListener('visibilitychange', onFocus); };
  }, [client, projectId, reloadKey, tick]);

  async function startConnect() {
    setBusy(true); setFailed(false);
    const r = await client.connectStart(projectId);
    if (r.ok) { window.location.assign(r.data.url); return; } // Stripe-hosted onboarding; Stripe sends the creator back to this page
    setBusy(false);
    if (r.status === 404) { setTick((n) => n + 1); return; } // Connect was switched off meanwhile: show the manual steps again
    setFailed(true);
  }

  async function disconnect() {
    if (!window.confirm(t('connect.disconnectConfirm'))) return;
    setBusy(true); setFailed(false);
    const r = await client.connectRemove(projectId);
    setBusy(false);
    if (!r.ok) setFailed(true);
    setTick((n) => n + 1);
  }

  if (connect?.state === 'connected') {
    return (
      <section role="status" className="mt-4 flex max-w-xl flex-wrap items-center gap-3 rounded-xl border border-border p-3 text-sm">
        <span className="text-foreground">{t('connect.connected')}{!connect.livemode && <span className="ml-1 text-muted">{t('connect.testMode')}</span>}</span>
        <button type="button" disabled={busy} onClick={() => void disconnect()} className="ml-auto h-8 rounded-lg border border-border px-3 text-sm text-foreground transition hover:bg-foreground/5 disabled:opacity-50">
          {t('connect.disconnect')}
        </button>
        {failed && <p role="alert" className="w-full text-sm text-danger">{t('connect.error')}</p>}
      </section>
    );
  }
  if (connect) {
    return (
      <section role="status" aria-labelledby="pay-banner-title" className="mt-4 max-w-xl rounded-xl border border-warning/50 bg-warning/10 p-4">
        <h2 id="pay-banner-title" className="font-display text-base font-semibold text-warning">{t('title')}</h2>
        <p className="mt-1 text-sm text-foreground">{connect.state === 'pending' ? t('connect.pending') : t('connect.body')}</p>
        {connect.tried !== null && connect.tried > 0 && <p className="mt-2 text-sm font-semibold text-foreground">{t('tried', { count: connect.tried })}</p>}
        <button type="button" disabled={busy} onClick={() => void startConnect()}
          className="mt-3 h-10 rounded-lg bg-[#635bff] px-4 text-sm font-medium text-white transition hover:opacity-90 disabled:opacity-50">
          {t('connect.action')}
        </button>
        {failed && <p role="alert" className="mt-2 text-sm text-danger">{t('connect.error')}</p>}
      </section>
    );
  }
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
