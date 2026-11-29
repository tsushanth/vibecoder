'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useLocale } from 'next-intl';
import { useAuthStore } from '@/stores/authStore';
import { savePendingPrompt } from '@/lib/pendingPrompt';
import { LANGUAGE_FIRST } from '@/lib/localeChips';
import { useLandingChips } from '@/lib/useChipSets';
import { tapOnce } from '@/lib/landingArm';
import { countChipSetShown, countChipTap, savePendingLanding, type ChipPick } from '@/lib/promptSource';

// Real starter prompts, matching the labels shipped in the product's own suggestion list (backend/routes/projects.routes.js).
const CHIPS = [
  { label: 'Habit tracker', prompt: 'Build a habit tracking app where each habit grows a virtual plant based on consistency, with streak counters and a weekly view' },
  { label: 'Quiz game', prompt: 'Build an interactive quiz game with multiple choice questions, score tracking, a timer, and a results screen with a share button' },
  { label: 'Portfolio site', prompt: 'Build a personal portfolio website with a dark theme, an animated hero section, a project gallery with hover effects, and a contact form' },
  { label: 'Recipe finder', prompt: 'Build a recipe search app with ingredient-based filtering, step-by-step cooking instructions, and the ability to save favourites' },
];

/** The landing page's prompt box. The text is kept across sign-up (lib/pendingPrompt.ts) and the Create page starts the build from it. */
export function HeroComposer() {
  const [prompt, setPrompt] = useState('');
  const router = useRouter();
  const user = useAuthStore((s) => s.user);
  // Language-first flag only (off: never set, the English chips below are shown exactly as before). The chip set for this visitor's
  // language, and the chip the text began as; both go along with the prompt through sign-up.
  // Half of the visitors (by a hash of a random id kept in their browser) see their language's chips, half see the usual ones.
  const { ready, sets, arm } = useLandingChips(useLocale());
  const treated = LANGUAGE_FIRST && ready && sets.length > 0 && arm === 'chips';
  const chipRef = useRef<ChipPick | null>(null);
  const tappedOnce = useRef(tapOnce());
  const shownRef = useRef(false);
  const taRef = useRef<HTMLTextAreaElement>(null);
  // the set shown (or, for the control arm, the set that would have been) is counted once per page view: the denominator for chip taps
  useEffect(() => {
    if (!LANGUAGE_FIRST || !ready || sets.length === 0 || shownRef.current) return;
    shownRef.current = true;
    for (const set of sets) countChipSetShown(set.key, set.code, arm);
  }, [ready, sets, arm]);
  // the box grows with a long chip prompt, so the end of it (which says what language the app is in) can be read before Build
  useEffect(() => {
    const el = taRef.current;
    if (!LANGUAGE_FIRST || !el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 320)}px`;
  }, [prompt]);

  function go() {
    const q = prompt.trim();
    savePendingPrompt(q); // kept through signup or login; the Create page starts the build from it
    if (LANGUAGE_FIRST) savePendingLanding({ chip: chipRef.current, arm: sets.length > 0 ? arm : null });
    router.push(user ? '/project/new' : '/signup');
  }

  return (
    <div className="w-full max-w-xl">
      <div className="rounded-2xl border border-border bg-card p-2 focus-within:border-accent/70">
        <label htmlFor="hero-prompt" className="sr-only">Describe the app you want</label>
        <textarea
          id="hero-prompt"
          ref={taRef}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); go(); }
          }}
          rows={3}
          dir={LANGUAGE_FIRST ? 'auto' : undefined} // language-first: an Arabic prompt reads right to left
          placeholder="A pomodoro timer with a task list and a focus streak"
          className="w-full resize-none bg-transparent px-3 py-2.5 text-base text-foreground outline-none placeholder:text-muted/70"
        />
        <div className="flex justify-end px-1 pb-1">
          <button onClick={go} className="rounded-lg bg-accent px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-accent-hover">
            Build it
          </button>
        </div>
      </div>
      {!LANGUAGE_FIRST || (ready && !treated) ? (
        <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Starting points">
          {CHIPS.map((c) => (
            <button
              key={c.label}
              onClick={() => setPrompt(c.prompt)}
              className="rounded-lg border border-border px-3.5 py-2 text-sm text-muted transition hover:border-accent/60 hover:text-foreground"
            >
              {c.label}
            </button>
          ))}
        </div>
      ) : treated ? (
        // Language-first, treatment arm: one row per set, each with its own language and direction (Arabic reads right to left) and its
        // own localised group label.
        <div className="mt-3 flex flex-col gap-2">
          {sets.map((set) => (
            <div key={set.key} className="flex flex-wrap gap-2" role="group" aria-label={set.heading} lang={set.lang} dir={set.dir}>
              {set.chips.map((c) => (
                <button
                  key={c.id}
                  onClick={() => {
                    setPrompt(c.prompt);
                    chipRef.current = { id: c.id, prompt: c.prompt };
                    if (tappedOnce.current(c.id)) countChipTap(c.id, set.code);
                  }}
                  className="rounded-lg border border-border px-3.5 py-2 text-sm text-muted transition hover:border-accent/60 hover:text-foreground"
                >
                  {c.label}
                </button>
              ))}
            </div>
          ))}
        </div>
      ) : (
        // Language-first, before the browser language is known: nothing, but the same height, so the page does not jump.
        <div className="mt-3 min-h-[2.5rem]" aria-hidden />
      )}
    </div>
  );
}
