'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useGenerationStore } from '@/stores/generationStore';
import { buildSteps, type StepKey } from '@/lib/buildStage';

const STEP_KEYS: Record<StepKey, string> = {
  queued: 'create.build.stage.queued',
  generating: 'create.build.stage.generating',
  checking: 'create.build.stage.checking',
  repairing: 'create.build.stage.repairing',
  done: 'create.build.stage.done',
};

function formatElapsed(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

interface GenerationProgressProps {
  /** Where the build is: running, finished, or stopped with an error. */
  stage?: 'building' | 'ready' | 'failed';
  startedAt?: number | null;
  finishedAt?: number | null;
}

/**
 * The build's real steps, from the stage the build server reports (lib/buildStage.ts). No step is ever advanced by a timer: with no
 * reported stage it only says that it is working.
 */
export function GenerationProgress({ stage = 'building', startedAt = null, finishedAt = null }: GenerationProgressProps) {
  const t = useTranslations();
  const { stage: buildStage, repaired, stageText } = useGenerationStore();
  const building = stage === 'building';
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!building) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [building]);

  const steps = buildSteps(buildStage, { repaired, outcome: stage });
  const elapsed = startedAt ? ((finishedAt ?? now) - startedAt) / 1000 : 0;
  const title =
    stage === 'ready' ? t('create.build.complete') : stage === 'failed' ? t('create.build.failed') : t('create.build.building');
  // checking the fix of a repair is shown on the repair step; say what it is doing
  const recheck = building && repaired && buildStage === 'checking';

  // Once the app is built the steps are noise: keep one line with the time it took.
  if (stage === 'ready') {
    return (
      <div className="flex items-center justify-between gap-3">
        <p className="flex items-center gap-2 font-medium text-foreground">
          <span className="flex h-[19px] w-[19px] shrink-0 items-center justify-center rounded-full bg-success/15 text-success" aria-hidden>
            <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
            </svg>
          </span>
          {title}
        </p>
        {startedAt && <span className="text-sm tabular-nums text-muted">{formatElapsed(elapsed)}</span>}
      </div>
    );
  }

  return (
    <div aria-live="polite">
      <div className="flex items-baseline justify-between gap-3">
        <p className="font-medium text-foreground">{title}</p>
        {startedAt && <span className="text-sm tabular-nums text-muted">{formatElapsed(elapsed)}</span>}
      </div>

      {steps.length > 0 && (
        <ol className="mt-3 space-y-0">
          {steps.map(({ key, state }, i) => {
            const done = state === 'done';
            const active = state === 'active';
            return (
              <li key={key} className="relative flex items-center gap-3 py-1.5">
                {i < steps.length - 1 && (
                  <span
                    className={`absolute left-[9px] top-[26px] h-[calc(100%-16px)] w-px ${done ? 'bg-success/50' : 'bg-border'}`}
                    aria-hidden
                  />
                )}
                {done ? (
                  <span className="flex h-[19px] w-[19px] shrink-0 items-center justify-center rounded-full bg-success/15 text-success">
                    <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3} aria-hidden>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                    </svg>
                  </span>
                ) : active ? (
                  <span className="h-[19px] w-[19px] shrink-0 animate-spin rounded-full border-2 border-accent border-t-transparent" aria-hidden />
                ) : state === 'stopped' ? (
                  <span className="flex h-[19px] w-[19px] shrink-0 items-center justify-center rounded-full bg-danger/15 text-danger" aria-hidden>
                    <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </span>
                ) : (
                  <span className="h-[19px] w-[19px] shrink-0 rounded-full border-2 border-border" aria-hidden />
                )}
                <span className={done || active ? (active ? 'font-medium text-foreground' : 'text-foreground') : 'text-muted'}>
                  {t(STEP_KEYS[key])}
                </span>
              </li>
            );
          })}
        </ol>
      )}

      {building && steps.length === 0 && (
        <p className="mt-3 flex items-center gap-3 text-sm text-foreground">
          <span className="h-[19px] w-[19px] shrink-0 animate-spin rounded-full border-2 border-accent border-t-transparent" aria-hidden />
          {t('create.build.working')}
        </p>
      )}

      {/* this app's own words for the step it is on (in the request's language); the step names above stay the record */}
      {building && stageText && !recheck && <p className="mt-2 text-sm text-muted">{stageText}</p>}
      {recheck && <p className="mt-2 text-sm text-muted">{t('create.build.stage.recheck')}</p>}
    </div>
  );
}
