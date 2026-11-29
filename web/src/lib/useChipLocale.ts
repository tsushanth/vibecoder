'use client';

import { useSyncExternalStore } from 'react';
import { LANGUAGE_FIRST, chipLocaleFor, type ChipLocale } from './localeChips.ts';

const subscribe = () => () => {};
// The browser language list as one string, so the snapshot is stable between renders; '' on the server and for the first render
// (the chips appear once the page has hydrated, so the server and client markup match).
const snapshot = () => `|${(typeof navigator !== 'undefined' ? navigator.languages ?? [] : []).join(',')}`;
const serverSnapshot = () => '';

/** The language-first chip set for this visitor, or null: flag off, not hydrated yet, or a language with no set. */
export function useChipLocale(siteLocale: string): ChipLocale | null {
  const key = useSyncExternalStore(subscribe, snapshot, serverSnapshot);
  if (!LANGUAGE_FIRST || !key) return null;
  return chipLocaleFor(siteLocale, key.slice(1).split(',').filter(Boolean));
}
