'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { colourChange, elementLabel, textChange, toHex, type PickedElement } from '@/lib/visualEdit';
import { applySet, inverseSet, parseSize, quickEditBody, sizeChange, stepSize, MAX_SIZE, MIN_SIZE, type QuickEditBody, type QuickEditOutcome, type QuickSet, type QuickValues } from '@/lib/quickEdit';

/** Quick edit copy (English awaiting the owner's approval, 2026-12-29): all of it lives in this one group of the parity messages. */
const QUICK_NS = 'parity.visual.quickEdit';

type QuickStatus = { kind: 'idle' | 'saving' | 'saved' | 'failed' } | { kind: 'not_editable'; words: string };

/**
 * The picked element: change its text or colour (sent as a change scoped to it), or clear the pick. With `onQuickEdit` (the server
 * turned quick edit on) text, colours and text size are saved straight away instead, with Undo; without it the card is as before.
 */
export function VisualEditCard({ el, disabled, onSend, onClear, onQuickEdit }: { el: PickedElement; disabled?: boolean; onSend: (words: string) => void; onClear: () => void; onQuickEdit?: (body: QuickEditBody) => Promise<QuickEditOutcome> }) {
  const t = useTranslations('parity.visual');
  const tq = useTranslations(QUICK_NS);
  const quick = !!onQuickEdit;
  const [text, setText] = useState(el.text);
  const [fg, setFg] = useState(toHex(el.color, '#111111'));
  const [bg, setBg] = useState(toHex(el.bg, '#ffffff'));
  // quick edit only: the element's values as last saved, the size being chosen, the last save's undo and what happened
  const [cur, setCur] = useState<QuickValues>(() => ({ text: el.text, color: toHex(el.color, '#111111'), background: toHex(el.bg, '#ffffff'), fontSize: parseSize(el.size) }));
  const [size, setSize] = useState<number | null>(cur.fontSize);
  const [undo, setUndo] = useState<QuickSet | null>(null);
  const [status, setStatus] = useState<QuickStatus>({ kind: 'idle' });
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (savedTimer.current) clearTimeout(savedTimer.current); }, []);
  const busy = !!disabled || status.kind === 'saving';

  /** The same edit as words for the AI path ("Send as a change"). */
  function asChange(set: QuickSet): string {
    const now = { ...el, text: cur.text };
    if (set.text !== undefined) return textChange(now, set.text);
    if (set.color !== undefined) return colourChange(now, 'text', set.color);
    if (set.background !== undefined) return colourChange(now, 'background', set.background);
    return sizeChange(now, set.fontSize ?? MIN_SIZE);
  }

  async function save(set: QuickSet, isUndo = false) {
    if (!onQuickEdit) return;
    const body = quickEditBody(el, cur.text, set);
    if (!body) return;
    if (savedTimer.current) clearTimeout(savedTimer.current);
    setStatus({ kind: 'saving' });
    const outcome = await onQuickEdit(body);
    if (outcome.kind === 'saved' || outcome.kind === 'unchanged') {
      const next = applySet(cur, body.set);
      setCur(next);
      setText(next.text);
      setFg(next.color);
      setBg(next.background);
      setSize(next.fontSize);
      if (isUndo) setUndo(null);
      else if (outcome.kind === 'saved') setUndo(inverseSet(cur, body.set));
      setStatus({ kind: 'saved' });
      savedTimer.current = setTimeout(() => setStatus((s) => (s.kind === 'saved' ? { kind: 'idle' } : s)), 2500);
    } else if (outcome.kind === 'not_editable') {
      setStatus({ kind: 'not_editable', words: asChange(body.set) });
    } else {
      setStatus({ kind: 'failed' });
    }
  }

  const btn = 'inline-flex h-9 items-center rounded-lg border border-border px-3 text-sm font-medium text-foreground transition hover:bg-surface disabled:opacity-50';
  const baseText = quick ? cur.text : el.text;
  return (
    <div className="shrink-0 space-y-2 border-b border-border px-3 py-3">
      <div className="flex items-center justify-between gap-2">
        <p className="min-w-0 truncate text-sm text-foreground">
          <span className="text-muted">{t('selected')} </span>
          <span dir="auto" className="font-mono text-xs">{elementLabel(el)}</span>
        </p>
        <button type="button" onClick={onClear} className="shrink-0 text-sm font-medium text-accent-hover hover:underline">{t('clear')}</button>
      </div>
      {el.text && (
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (!text.trim() || text.trim() === baseText) return; if (quick) void save({ text }); else onSend(textChange(el, text)); }}>
          <label className="sr-only" htmlFor="ve-text">{t('textLabel')}</label>
          <input id="ve-text" dir="auto" value={text} maxLength={300} onChange={(e) => setText(e.target.value)} className="h-9 min-w-0 flex-1 rounded-lg border border-border bg-surface px-3 text-sm text-foreground outline-none focus:border-accent" />
          <button type="submit" disabled={(quick ? busy : disabled) || !text.trim() || text.trim() === baseText} className={btn}>{t('changeText')}</button>
        </form>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-sm text-muted">{t('textColour')}
          <input type="color" value={fg} onChange={(e) => setFg(e.target.value)} className="h-8 w-10 cursor-pointer rounded border border-border bg-transparent" />
        </label>
        <button type="button" disabled={quick ? busy : disabled} onClick={() => (quick ? void save({ color: fg }) : onSend(colourChange(el, 'text', fg)))} className={btn}>{t('apply')}</button>
        <label className="flex items-center gap-1.5 text-sm text-muted">{t('background')}
          <input type="color" value={bg} onChange={(e) => setBg(e.target.value)} className="h-8 w-10 cursor-pointer rounded border border-border bg-transparent" />
        </label>
        <button type="button" disabled={quick ? busy : disabled} onClick={() => (quick ? void save({ background: bg }) : onSend(colourChange(el, 'background', bg)))} className={btn}>{t('apply')}</button>
      </div>
      {quick && size !== null && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-muted">{tq('textSize')}</span>
          <button type="button" aria-label={tq('smaller')} title={tq('smaller')} disabled={busy || size <= MIN_SIZE} onClick={() => setSize((s) => (s === null ? s : stepSize(s, -1)))} className={btn}>A-</button>
          <span className="min-w-[3.5rem] text-center text-sm tabular-nums text-foreground" aria-live="polite">{size}px</span>
          <button type="button" aria-label={tq('larger')} title={tq('larger')} disabled={busy || size >= MAX_SIZE} onClick={() => setSize((s) => (s === null ? s : stepSize(s, 1)))} className={btn}>A+</button>
          <button type="button" disabled={busy || size === cur.fontSize} onClick={() => void save({ fontSize: size })} className={btn}>{t('apply')}</button>
        </div>
      )}
      {quick && (
        <div aria-live="polite" className="space-y-2">
          {(status.kind === 'saved' || (undo && status.kind !== 'not_editable')) && (
            <div className="flex items-center gap-3">
              {status.kind === 'saved' && <span className="text-sm font-medium text-foreground">{tq('saved')}</span>}
              {undo && <button type="button" disabled={busy} onClick={() => void save(undo, true)} className={btn}>{tq('undo')}</button>}
            </div>
          )}
          {status.kind === 'not_editable' && (
            <div className="space-y-2">
              <p className="text-sm text-foreground">{tq('notEditable')}</p>
              <button type="button" disabled={!!disabled} onClick={() => onSend(status.words)} className={btn}>{tq('sendAsChange')}</button>
            </div>
          )}
          {status.kind === 'failed' && <p className="text-sm text-danger">{tq('saveFailed')}</p>}
        </div>
      )}
      <p className="text-xs text-muted">{quick ? tq('hint') : t('hint')}</p>
    </div>
  );
}
