'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';
import { readProjectSetting, saveProjectSetting, type ProjectSetting } from '@/lib/suggestions';
import { SuggestionSwitch } from '@/components/project/SuggestionSwitch';

/**
 * The owner's switch for one app: notifications with ideas for what to add next, and the ideas under its builds. Left out until the
 * server reports the setting as available, so nothing shows that cannot be saved.
 */
export function SuggestionsPanel({ projectId }: { projectId: string }) {
  const t = useTranslations('apps.suggestions');
  const [setting, setSetting] = useState<ProjectSetting | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    readProjectSetting(api, projectId).then((s) => alive && setSetting(s));
    return () => {
      alive = false;
    };
  }, [projectId]);

  if (!setting?.available) return null;

  async function change(next: boolean) {
    setBusy(true);
    setFailed(false);
    const saved = await saveProjectSetting(api, projectId, next);
    if (saved === null) setFailed(true);
    else setSetting((s) => (s ? { ...s, enabled: saved } : s));
    setBusy(false);
  }

  return (
    <section className="border-t border-border py-4" aria-labelledby="suggestions-heading">
      <h2 id="suggestions-heading" className="sr-only">{t('title')}</h2>
      <SuggestionSwitch
        label={t('title')}
        detail={t('detail')}
        checked={setting.enabled && setting.accountEnabled}
        busy={busy}
        disabled={!setting.accountEnabled}
        error={failed ? t('error') : null}
        onChange={change}
      />
      {!setting.accountEnabled && (
        <p className="px-1 text-[13px] text-muted">
          {t('offInSettings')}{' '}
          <Link href="/settings" className="text-accent-hover underline">{t('openSettings')}</Link>
        </p>
      )}
    </section>
  );
}
