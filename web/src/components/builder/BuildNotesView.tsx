'use client';

import { useTranslations } from 'next-intl';
import type { BuildNotes } from '@/lib/collaborator';

/**
 * What the builder said after a build or a change: what it did, what nobody has checked, a next step. The words come from the
 * server in the language of the request; only the headings are the site's. `isChange`: the notes are about a change.
 */
export function BuildNotesView({ notes, isChange }: { notes: BuildNotes; isChange: boolean }) {
  const t = useTranslations('create.notes');
  return (
    <div className="space-y-2.5">
      {notes.unchanged ? (
        <p className="font-medium text-foreground">{t('unchanged')}</p>
      ) : (
        <NoteLine heading={isChange ? t('changed') : t('built')} words={notes.changed} />
      )}
      <NoteLine heading={t('unchecked')} words={notes.unchecked} />
      <NoteLine heading={t('next')} words={notes.next} />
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
