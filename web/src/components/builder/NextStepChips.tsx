'use client';

import { useEffect, useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';
import type { NextStep } from '@/lib/collaborator';
import { chipText, claimShown, shownEvent, tapNextStep, type NextStepEvent } from '@/lib/nextSteps';

/** Fire and forget: a refusal, a missing endpoint or no network changes nothing. */
function report(event: NextStepEvent) {
  try {
    api.post('/api/events/next-step', { ...event }).catch(() => {});
  } catch {
    /* ignore */
  }
}

/**
 * "What next?": up to three ideas under the notes of the latest finished build or change. A tap sends the idea as the next change
 * through `onPick` (the change box's own submit) and removes the set. `setKey` names this set so "shown" is counted once.
 * The words are the site's own sentence for the idea in the visitor's language when there is one, else the server's English.
 */
export function NextStepChips({ setKey, steps, disabled, onPick }: { setKey: string; steps: NextStep[]; disabled: boolean; onPick: (text: string, via: string) => void }) {
  const t = useTranslations('create.nextSteps');
  const headingId = useId();
  const [used, setUsed] = useState(false);
  const count = steps.length;

  useEffect(() => {
    if (count > 0 && claimShown(setKey)) report(shownEvent(count));
  }, [setKey, count]);

  if (used || count === 0) return null;
  const localized = (id: string) => (t.has(`ideas.${id}`) ? t(`ideas.${id}`) : undefined);

  return (
    <div role="group" aria-labelledby={headingId} className="mt-3 space-y-2">
      <p id={headingId} className="text-xs font-semibold text-muted">
        {t('title')}
      </p>
      <div className="flex flex-wrap gap-2">
        {steps.map((step, slot) => (
          <button
            key={step.id}
            type="button"
            disabled={disabled}
            dir="auto"
            onClick={() => {
              if (tapNextStep({ step, slot, localized, send: onPick, report, disabled })) setUsed(true);
            }}
            className="max-w-full break-words rounded-xl border border-border bg-surface px-3 py-2 text-start text-sm text-foreground transition hover:border-accent/70 hover:bg-surface-hover disabled:opacity-50 disabled:hover:border-border disabled:hover:bg-surface"
          >
            {chipText(step, localized).shown}
          </button>
        ))}
      </div>
    </div>
  );
}
