'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { api } from '@/lib/api';
import { USAGE_METER_ON, meterLines, parseUsage, type UsageNumbers } from '@/lib/limits';

interface Props {
  /** Add this project's tweaks left. */
  projectId?: string | null;
  /** Change this to read the numbers again (for example after a build or a tweak). */
  refreshKey?: string | number;
  className?: string;
}

// A small, plain line under the prompt box: builds left today, when they come back, and tweaks left on this project. The numbers are the
// server's own fair-use counters (GET /api/usage). Hidden unless the flag is on, and hidden whenever the server cannot say (404 while the
// backend flag is off, a failed lookup, a changed shape): it never shows a guess or a zero it does not know.
export function UsageMeter({ projectId, refreshKey, className }: Props) {
  const t = useTranslations();
  const locale = useLocale();
  const [usage, setUsage] = useState<UsageNumbers | null>(null);

  useEffect(() => {
    if (!USAGE_METER_ON) return;
    let live = true;
    const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
    api
      .get<unknown>(`/api/usage${qs}`)
      .then((raw) => { if (live) setUsage(parseUsage(raw)); })
      .catch(() => { if (live) setUsage(null); });
    return () => { live = false; };
  }, [projectId, refreshKey]);

  if (!USAGE_METER_ON || !usage) return null;
  const lines = meterLines(usage, t, locale);
  const parts = [lines.builds, lines.reset, lines.tweaks].filter((p): p is string => !!p);
  if (!parts.length) return null;
  return <p className={`text-xs text-subtle ${className ?? ''}`}>{parts.join(' ')}</p>;
}
