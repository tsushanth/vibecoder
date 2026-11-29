'use client';

import { useSyncExternalStore } from 'react';
import { LANGUAGE_FIRST, chipSetsFor, type ChipLocale } from './localeChips.ts';
import { landingArm } from './landingArm.ts';
import type { LandingArm } from './promptSource.ts';

const subscribe = () => () => {};
// The browser language list as one string, so the snapshot is stable between renders. '' on the server and during hydration: nothing is
// decided until the page is in the browser, so the server and client markup match and nobody sees one set swapped for another.
const languagesSnapshot = () => `|${(typeof navigator !== 'undefined' ? navigator.languages ?? [] : []).join(',')}`;
const serverSnapshot = () => '';

export interface ChipSets {
  /** False on the server and during hydration, and always with the flag off. */
  ready: boolean;
  sets: ChipLocale[];
}

/** The language chip sets for this visitor (see chipSetsFor). */
export function useChipSets(siteLocale: string): ChipSets {
  const key = useSyncExternalStore(subscribe, languagesSnapshot, serverSnapshot);
  if (!LANGUAGE_FIRST || !key) return { ready: false, sets: [] };
  return { ready: true, sets: chipSetsFor(siteLocale, key.slice(1).split(',').filter(Boolean)) };
}

// With the flag off nothing is read or kept: landingArm() would create and store a random id in every visitor's localStorage.
const armSnapshot = (): LandingArm | '' => (LANGUAGE_FIRST ? landingArm() : '');
const armServer = (): LandingArm | '' => '';

/** The sets plus the visitor's landing-page arm (`chips` sees the sets, `control` sees the usual chips). */
export function useLandingChips(siteLocale: string): ChipSets & { arm: LandingArm } {
  const base = useChipSets(siteLocale);
  const arm = useSyncExternalStore(subscribe, armSnapshot, armServer);
  return { ...base, ready: base.ready && arm !== '', arm: arm === '' ? 'control' : arm };
}
