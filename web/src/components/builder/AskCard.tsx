'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ANSWER_MAX_CHARS, type BuildQuestion } from '@/lib/askQuestion';
import { OPEN_ANSWER_MAX_CHARS, type OpenQuestion } from '@/lib/openQuestions';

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

/**
 * Questions that don't stop the build: shown next to the preview of a ready app. The app already uses each recommended answer;
 * tapping it keeps it, another option or the person's own words become a follow-up change.
 */
export function OpenQuestionCards({ questions, busy, onAnswer }: { questions: OpenQuestion[]; busy: boolean; onAnswer: (q: OpenQuestion, a: { option: string } | { text: string }) => void }) {
  const t = useTranslations('create.open');
  if (!questions.length) return null;
  return (
    <section aria-labelledby="open-questions-heading" className="rounded-xl border border-border bg-surface/60 p-4">
      <h3 id="open-questions-heading" className="font-semibold text-foreground">{t('heading')}</h3>
      <p className="mt-1 max-w-[65ch] text-sm text-muted">{t('intro')}</p>
      <div className="mt-3 space-y-4">
        {questions.map((q) => (
          <OpenQuestionCard key={q.id} q={q} busy={busy} onAnswer={(a) => onAnswer(q, a)} />
        ))}
      </div>
    </section>
  );
}

function OpenQuestionCard({ q, busy, onAnswer }: { q: OpenQuestion; busy: boolean; onAnswer: (a: { option: string } | { text: string }) => void }) {
  const t = useTranslations('create.open');
  const [own, setOwn] = useState(false);
  const [text, setText] = useState('');
  const open = q.status === 'open';
  const optionButton =
    'w-full rounded-lg border px-3 py-2 text-left transition hover:border-accent/70 hover:bg-surface disabled:cursor-not-allowed disabled:opacity-50';
  return (
    <div>
      <p className="font-medium text-foreground">{q.question}</p>
      {open && <p className="mt-0.5 text-xs text-muted">{t('usingNow', { value: q.usingNow })}</p>}
      {q.status === 'kept' && <p className="mt-1 text-sm text-muted">{t('kept', { value: q.usingNow })}</p>}
      {q.status === 'changing' && <p role="status" className="mt-1 text-sm text-muted">{t('changing')}</p>}
      {q.status === 'answered' && <p className="mt-1 text-sm text-muted">{t('answered')}</p>}
      {open && (
        <div className="mt-2 space-y-2">
          {q.options.map((o) => (
            <button key={o.id} type="button" disabled={busy} onClick={() => onAnswer({ option: o.id })} className={`${optionButton} ${o.recommended ? 'border-accent/60' : 'border-border'}`}>
              <span className="flex items-center gap-2 font-semibold text-foreground">
                {o.label}
                {o.recommended && <span className="rounded bg-accent/15 px-1.5 py-0.5 text-xs font-medium text-accent">{t('recommended')}</span>}
              </span>
              {o.result && <span className="mt-0.5 block text-sm text-muted">{o.result}</span>}
            </button>
          ))}
          {q.free && !own && (
            <button type="button" disabled={busy} onClick={() => setOwn(true)} aria-expanded={own} className={`${optionButton} border-border`}>
              <span className="block font-semibold text-foreground">{t('typeOwn')}</span>
            </button>
          )}
          {q.free && own && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (text.trim()) onAnswer({ text: text.trim() });
              }}
            >
              <label htmlFor={`open-own-${q.id}`} className="sr-only">{q.free}</label>
              <input
                id={`open-own-${q.id}`}
                autoFocus
                maxLength={OPEN_ANSWER_MAX_CHARS}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={q.free}
                className="w-full rounded-lg border border-border bg-surface p-2.5 text-foreground outline-none placeholder:text-subtle focus:border-accent/70"
              />
              <button type="submit" disabled={busy || !text.trim()} className="mt-2 inline-flex min-h-9 items-center rounded-lg bg-accent px-3 font-semibold text-white transition hover:bg-accent-deep disabled:cursor-not-allowed disabled:opacity-50">
                {t('send')}
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
