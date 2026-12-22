'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { colourChange, elementLabel, textChange, toHex, type PickedElement } from '@/lib/visualEdit';

/** The picked element: change its text or colour (sent as a change scoped to it), or clear the pick. */
export function VisualEditCard({ el, disabled, onSend, onClear }: { el: PickedElement; disabled?: boolean; onSend: (words: string) => void; onClear: () => void }) {
  const t = useTranslations('parity.visual');
  const [text, setText] = useState(el.text);
  const [fg, setFg] = useState(toHex(el.color, '#111111'));
  const [bg, setBg] = useState(toHex(el.bg, '#ffffff'));
  const btn = 'inline-flex h-9 items-center rounded-lg border border-border px-3 text-sm font-medium text-foreground transition hover:bg-surface disabled:opacity-50';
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
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim() && text.trim() !== el.text) onSend(textChange(el, text)); }}>
          <label className="sr-only" htmlFor="ve-text">{t('textLabel')}</label>
          <input id="ve-text" dir="auto" value={text} maxLength={300} onChange={(e) => setText(e.target.value)} className="h-9 min-w-0 flex-1 rounded-lg border border-border bg-surface px-3 text-sm text-foreground outline-none focus:border-accent" />
          <button type="submit" disabled={disabled || !text.trim() || text.trim() === el.text} className={btn}>{t('changeText')}</button>
        </form>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-sm text-muted">{t('textColour')}
          <input type="color" value={fg} onChange={(e) => setFg(e.target.value)} className="h-8 w-10 cursor-pointer rounded border border-border bg-transparent" />
        </label>
        <button type="button" disabled={disabled} onClick={() => onSend(colourChange(el, 'text', fg))} className={btn}>{t('apply')}</button>
        <label className="flex items-center gap-1.5 text-sm text-muted">{t('background')}
          <input type="color" value={bg} onChange={(e) => setBg(e.target.value)} className="h-8 w-10 cursor-pointer rounded border border-border bg-transparent" />
        </label>
        <button type="button" disabled={disabled} onClick={() => onSend(colourChange(el, 'background', bg))} className={btn}>{t('apply')}</button>
      </div>
      <p className="text-xs text-muted">{t('hint')}</p>
    </div>
  );
}
