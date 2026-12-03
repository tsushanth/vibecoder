'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ANSWER_MAX_CHARS, type BuildQuestion } from '@/lib/askQuestion';

export type Answer = { option: number } | { text: string };

/** The question a build came back with: one button per option, and "something else" for the person's own words. */
export function AskCard({ question, busy, error, onAnswer }: { question: BuildQuestion; busy: boolean; error: string | null; onAnswer: (a: Answer) => void }) {
  const t = useTranslations('create.ask');
  const [own, setOwn] = useState(false);
  const [text, setText] = useState('');
  const optionButton =
    'w-full rounded-lg border border-border px-4 py-3 text-left transition hover:border-accent/70 hover:bg-surface disabled:cursor-not-allowed disabled:opacity-50';

  return (
    <div>
      <p className="max-w-[65ch] font-medium text-foreground">{question.question}</p>
      <div className="mt-3 space-y-2">
        {question.options.map((o, i) => (
          <button key={i} type="button" disabled={busy} onClick={() => onAnswer({ option: i })} className={optionButton}>
            <span className="block font-semibold text-foreground">{o.label}</span>
            {o.result && <span className="mt-0.5 block text-sm text-muted">{o.result}</span>}
          </button>
        ))}
        <button type="button" disabled={busy} onClick={() => setOwn(true)} aria-expanded={own} className={optionButton}>
          <span className="block font-semibold text-foreground">{t('somethingElse')}</span>
        </button>
      </div>
      {own && (
        <form
          className="mt-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) onAnswer({ text: text.trim() });
          }}
        >
          <label htmlFor="ask-own" className="sr-only">{t('ownHint')}</label>
          <textarea
            id="ask-own"
            autoFocus
            rows={2}
            maxLength={ANSWER_MAX_CHARS}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t('ownHint')}
            className="w-full resize-none rounded-lg border border-border bg-surface p-3 text-foreground outline-none placeholder:text-subtle focus:border-accent/70"
          />
          <button type="submit" disabled={busy || !text.trim()} className="mt-2 inline-flex min-h-10 items-center rounded-lg bg-accent px-4 font-semibold text-white transition hover:bg-accent-deep disabled:cursor-not-allowed disabled:opacity-50">
            {t('send')}
          </button>
        </form>
      )}
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
    </div>
  );
}
