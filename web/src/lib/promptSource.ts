// Chip versus typed: what the build request says about where the first words of a prompt came from. Only used when the language-first
// flag is on (lib/localeChips.ts LANGUAGE_FIRST); with it off every function here returns nothing and no field is sent.
//
//   chip         the prompt is exactly the chip's text
//   edited-chip  a chip was tapped and the text was then changed, but most of the chip's words are still there
//   typed        no chip, or the chip's text was replaced by something else
//
// The backend keeps only these three words, a chip id from its own list, and a language label it works out itself. No prompt text.

import { LANGUAGE_FIRST } from './localeChips.ts';

export type PromptSource = 'chip' | 'typed' | 'edited-chip';

/** The chip a prompt was started from: its id and its exact text (as it was put in the composer). */
export interface ChipPick {
  id: string;
  prompt: string;
}

/** Share of the chip's distinct words that must still be in the final text for it to count as an edited chip rather than a new prompt. */
export const EDITED_CHIP_MIN_OVERLAP = 0.5;

const words = (s: string): string[] => (s.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []);

/** How the final text relates to the chip that was tapped. */
export function classifyPrompt(prompt: string, chip: ChipPick | null | undefined): PromptSource {
  if (!chip) return 'typed';
  const text = prompt.trim();
  if (text === chip.prompt.trim()) return 'chip';
  const mine = new Set(words(text));
  const theirs = [...new Set(words(chip.prompt))];
  if (theirs.length === 0) return 'typed';
  const kept = theirs.filter((w) => mine.has(w)).length;
  return kept / theirs.length >= EDITED_CHIP_MIN_OVERLAP ? 'edited-chip' : 'typed';
}

export type LandingArm = 'chips' | 'control';
const ARMS: readonly string[] = ['chips', 'control'];

/** The extra fields of a build request: `{}` with the flag off (the request is exactly what it was). `arm`: the landing-page arm, when the build began there. */
export function promptSourceFields(prompt: string, chip: ChipPick | null | undefined, enabled: boolean = LANGUAGE_FIRST, arm?: LandingArm | null): { promptSource?: PromptSource; chipId?: string; landingArm?: LandingArm } {
  if (!enabled) return {};
  const promptSource = classifyPrompt(prompt, chip);
  const out: { promptSource?: PromptSource; chipId?: string; landingArm?: LandingArm } = promptSource === 'typed' || !chip ? { promptSource } : { promptSource, chipId: chip.id };
  if (arm && ARMS.includes(arm)) out.landingArm = arm;
  return out;
}

// ---- the landing page to Create hop -----------------------------------------------------------------------------------------------
// The landing prompt is kept across sign-up (lib/pendingPrompt.ts). The chip it came from, and the landing arm the visitor was in, are kept
// beside it the same way, so a build that starts after sign-up still knows both. Same rules: both stores, 24 hours, every access guarded.

export const PENDING_CHIP_KEY = 'vb_pending_chip';
export const PENDING_CHIP_TTL_MS = 24 * 60 * 60 * 1000;
type KV = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export interface ChipStores { session?: KV | null; local?: KV | null }
export interface PendingLanding { chip: ChipPick | null; arm: LandingArm | null }

function browserStores(): ChipStores {
  const pick = (get: () => Storage): KV | null => {
    try { return get(); } catch { return null; }
  };
  return { session: pick(() => window.sessionStorage), local: pick(() => window.localStorage) };
}

/** Remember the chip and arm behind the landing prompt. Nothing to remember clears the record. */
export function savePendingLanding(landing: PendingLanding, stores: ChipStores = browserStores(), now = Date.now()): void {
  const { chip, arm } = landing;
  if (!chip && !arm) { clearPendingChip(stores); return; }
  const value = JSON.stringify({ t: now, ...(chip ? { id: chip.id, p: chip.prompt.slice(0, 2000) } : {}), ...(arm ? { arm } : {}) });
  try { stores.session?.setItem(PENDING_CHIP_KEY, value); } catch { /* blocked or full */ }
  try { stores.local?.setItem(PENDING_CHIP_KEY, value); } catch { /* blocked or full */ }
}

/** Remember the chip behind the landing prompt (null clears it). */
export function savePendingChip(chip: ChipPick | null, stores: ChipStores = browserStores(), now = Date.now()): void {
  savePendingLanding({ chip, arm: null }, stores, now);
}

export function clearPendingChip(stores: ChipStores = browserStores()): void {
  try { stores.session?.removeItem(PENDING_CHIP_KEY); } catch { /* blocked */ }
  try { stores.local?.removeItem(PENDING_CHIP_KEY); } catch { /* blocked */ }
}

/** The remembered chip and arm, removed so they are used once; both null when there is none, it is malformed, or it is older than 24 hours. */
export function takePendingLanding(stores: ChipStores = browserStores(), now = Date.now()): PendingLanding {
  const none: PendingLanding = { chip: null, arm: null };
  let raw: string | null = null;
  try { raw = stores.session?.getItem(PENDING_CHIP_KEY) ?? null; } catch { /* blocked */ }
  if (!raw) { try { raw = stores.local?.getItem(PENDING_CHIP_KEY) ?? null; } catch { /* blocked */ } }
  clearPendingChip(stores);
  if (!raw) return none;
  try {
    const v = JSON.parse(raw) as { t?: unknown; id?: unknown; p?: unknown; arm?: unknown };
    if (!v || typeof v !== 'object' || typeof v.t !== 'number') return none;
    if (now - v.t > PENDING_CHIP_TTL_MS || v.t > now + 60_000) return none;
    const chip = typeof v.id === 'string' && typeof v.p === 'string' ? { id: v.id, prompt: v.p } : null;
    const arm = typeof v.arm === 'string' && ARMS.includes(v.arm) ? (v.arm as LandingArm) : null;
    return { chip, arm };
  } catch {
    return none;
  }
}

/** The remembered chip only (see takePendingLanding). */
export function takePendingChip(stores: ChipStores = browserStores(), now = Date.now()): ChipPick | null {
  return takePendingLanding(stores, now).chip;
}

// ---- counting a tap ---------------------------------------------------------------------------------------------------------------
type Counter = (name: string, options?: { props?: Record<string, string> }) => void;

/** Gaugemint custom event for a chip tap, for visitors who are not signed in yet (the landing page). Only the chip id and language code. */
export const CHIP_TAP_COUNTER_EVENT = 'Chip Tap';
export function countChipTap(chipId: string, lang: string, counter?: Counter | null): boolean {
  try {
    const send = counter !== undefined ? counter : (typeof window !== 'undefined' ? (window as unknown as { plausible?: Counter }).plausible : undefined);
    if (typeof send !== 'function') return false;
    send(CHIP_TAP_COUNTER_EVENT, { props: { chip_id: chipId, lang } });
    return true;
  } catch {
    return false;
  }
}

/** Gaugemint custom event: a chip set was shown (once per page view), with the arm. The denominator for `Chip Tap`. */
export const CHIP_SET_SHOWN_COUNTER_EVENT = 'Chip Set Shown';
export function countChipSetShown(set: string, lang: string, arm: LandingArm, counter?: Counter | null): boolean {
  try {
    const send = counter !== undefined ? counter : (typeof window !== 'undefined' ? (window as unknown as { plausible?: Counter }).plausible : undefined);
    if (typeof send !== 'function') return false;
    send(CHIP_SET_SHOWN_COUNTER_EVENT, { props: { chip_set: set, lang, arm } });
    return true;
  } catch {
    return false;
  }
}
