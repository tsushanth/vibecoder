'use client';

import { useTranslations } from 'next-intl';
import type { BuildNotes, SelfTestList } from '@/lib/collaborator';

/**
 * What the builder said after a build or a change: what it did, what nobody has checked, a next step. The words come from the
 * server in the language of the request; only the headings are the site's. `isChange`: the notes are about a change.
 * `selfTest`: what the build server tried on a new app (lib/collaborator.ts). With it, the builder's own "not checked" words are
 * shown as what to try yourself, so the page never says both "checked" and "nobody has tried it".
 */
export function BuildNotesView({ notes, isChange, selfTest }: { notes: BuildNotes | null; isChange: boolean; selfTest?: SelfTestList | null }) {
  const t = useTranslations('create.notes');
  return (
    <div className="space-y-2.5">
      {notes?.unchanged ? (
        <p className="font-medium text-foreground">{t('unchanged')}</p>
      ) : (
        <NoteLine heading={isChange ? t('changed') : t('built')} words={notes?.changed} />
      )}
      {selfTest && <SelfTestView list={selfTest} />}
      <NoteLine heading={selfTest ? t('tryYourself') : t('unchecked')} words={notes?.unchecked} />
      <NoteLine heading={t('next')} words={notes?.next} />
    </div>
  );
}

const MARK: Record<string, string> = { passed: '✓', repaired: '✓', failed: '✗', not_repaired: '✗' };

function SelfTestView({ list }: { list: SelfTestList }) {
  const t = useTranslations('create.notes');
  return (
    <div className="space-y-2.5" lang={list.lang} data-testid="self-test">
      <SelfTestBlock heading={t('tested')} lines={list.tested.map((x) => ({ mark: MARK[x.status], label: t(x.status === 'repaired' ? 'repaired' : 'passed'), text: x.text, tone: 'text-emerald-600' }))} />
      <SelfTestBlock heading={t('failed')} lines={list.failed.map((x) => ({ mark: MARK[x.status], label: t('notWorking'), text: x.text, tone: 'text-red-600' }))} />
      <SelfTestBlock heading={t('untested')} lines={list.untested.map((text) => ({ mark: '–', label: t('untested'), text, tone: 'text-muted' }))} />
      {list.machine && <p className="text-xs text-muted">{t('machine')}</p>}
    </div>
  );
}

function SelfTestBlock({ heading, lines }: { heading: string; lines: { mark: string; label: string; text: string; tone: string }[] }) {
  if (!lines.length) return null;
  return (
    <div>
      <p className="text-xs font-semibold text-muted">{heading}</p>
      <ul className="max-w-[65ch] space-y-1 text-sm text-foreground">
        {lines.map((l, i) => (
          <li key={i} className="flex gap-2">
            <span aria-hidden className={`shrink-0 font-semibold ${l.tone}`}>{l.mark}</span>
            <span className="sr-only">{l.label}: </span>
            {/* dir="auto": the sentences are in the language of the request, which may read right to left */}
            <span dir="auto" className="break-words">{l.text}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function NoteLine({ heading, words }: { heading: string; words?: string }) {
  if (!words) return null;
  return (
    <div>
      <p className="text-xs font-semibold text-muted">{heading}</p>
      {/* dir="auto": the words are in the language of the request, which may read right to left */}
      <p dir="auto" className="max-w-[65ch] break-words text-sm text-foreground">{words}</p>
    </div>
  );
}
