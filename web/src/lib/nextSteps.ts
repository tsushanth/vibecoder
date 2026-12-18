// Next-step suggestions: up to three tappable ideas under the notes of a finished build or change. Server contract: the API sends
// `nextSteps` ({ id, label, prompt }, English) only to a client that listed "nextSteps" in its capabilities. Tapping one sends it as the
// next change, exactly like typing it in the change box, with `via: "next_step_chip"`. This file is the logic without React so it can
// be tested: which words a chip shows and sends, the tap, and the two analytics events (POST /api/events/next-step).

import type { NextStep } from './collaborator.ts';

export const NEXT_STEP_VIA = 'next_step_chip';

/** The ids the site has words for (messages create.nextSteps.ideas.<id>). The server's list is closed; anything else uses the server's English. */
export const NEXT_STEP_IDS = [
  'dark_mode', 'save_here', 'export_csv', 'chart', 'search', 'edit_delete', 'categories', 'stats', 'goal', 'sound', 'best_score', 'levels',
  'touch_controls', 'pause', 'share', 'mobile', 'animations', 'print', 'undo', 'settings', 'contact', 'faq', 'colors', 'reset', 'quiz_more',
] as const;

/** Looks an id up in the site's messages for the visitor's language; undefined when there is none. */
export type Localized = (id: string) => string | undefined;

/** What a chip shows and what a tap sends: the site's sentence for the id in the visitor's language for both, else the server's label and prompt. */
export function chipText(step: NextStep, localized: Localized): { shown: string; send: string } {
  const own = /^[a-z0-9_]+$/.test(step.id) ? localized(step.id)?.trim() : undefined;
  return own ? { shown: own, send: own } : { shown: step.label, send: step.prompt };
}

export type NextStepEvent =
  | { action: 'suggest_shown'; via: typeof NEXT_STEP_VIA; count: number }
  | { action: 'suggest_tapped'; via: typeof NEXT_STEP_VIA; slot: number; idea: string };

export const shownEvent = (count: number): NextStepEvent => ({ action: 'suggest_shown', via: NEXT_STEP_VIA, count });
export const tappedEvent = (slot: number, idea: string): NextStepEvent => ({ action: 'suggest_tapped', via: NEXT_STEP_VIA, slot, idea });

const shownSets = new Set<string>();

/** True the first time a set of chips (a build or a change turn) is claimed, so "shown" is counted once however often it re-renders or remounts. */
export function claimShown(setKey: string): boolean {
  if (shownSets.has(setKey)) return false;
  shownSets.add(setKey);
  return true;
}

export interface TapDeps {
  step: NextStep;
  /** Position of the chip, 0 to 2. */
  slot: number;
  localized: Localized;
  /** The change box's own submit, with the words and how they got there. It enforces the limits and shows the errors. */
  send: (text: string, via: string) => void;
  /** Fire and forget. */
  report: (event: NextStepEvent) => void;
  disabled: boolean;
}

/** A tap: false (and nothing sent) while a change is running. */
export function tapNextStep({ step, slot, localized, send, report, disabled }: TapDeps): boolean {
  if (disabled) return false;
  const { send: text } = chipText(step, localized);
  try {
    report(tappedEvent(slot, step.id));
  } catch {
    /* analytics never gets in the way of the change */
  }
  send(text, NEXT_STEP_VIA);
  return true;
}
