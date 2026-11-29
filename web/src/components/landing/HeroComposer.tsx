'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { useLocale } from 'next-intl';
import { useAuthStore } from '@/stores/authStore';
import { savePendingPrompt } from '@/lib/pendingPrompt';
import { LANGUAGE_FIRST } from '@/lib/localeChips';
import { useChipLocale } from '@/lib/useChipLocale';
import { countChipTap, savePendingChip, type ChipPick } from '@/lib/promptSource';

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
  const chipSet = useChipLocale(useLocale());
  const chipRef = useRef<ChipPick | null>(null);

  const chips: Array<{ id?: string; label: string; prompt: string }> = LANGUAGE_FIRST && chipSet ? chipSet.chips : CHIPS;

  function go() {
    const q = prompt.trim();
    savePendingPrompt(q); // kept through signup or login; the Create page starts the build from it
    if (LANGUAGE_FIRST) savePendingChip(chipRef.current);
    router.push(user ? '/project/new' : '/signup');
  }

  return (
    <div className="w-full max-w-xl">
      <div className="rounded-2xl border border-border bg-card p-2 focus-within:border-accent/70">
        <label htmlFor="hero-prompt" className="sr-only">Describe the app you want</label>
        <textarea
          id="hero-prompt"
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
      <div
        className="mt-3 flex flex-wrap gap-2"
        role="group"
        aria-label="Starting points"
        // Language-first: the row takes the chip set's own language and direction (Arabic reads right to left)
        {...(LANGUAGE_FIRST && chipSet ? { lang: chipSet.lang, dir: chipSet.dir } : {})}
      >
        {chips.map((c) => (
          <button
            key={c.id ?? c.label}
            onClick={() => {
              setPrompt(c.prompt);
              if (LANGUAGE_FIRST && chipSet && c.id) {
                chipRef.current = { id: c.id, prompt: c.prompt };
                countChipTap(c.id, chipSet.code);
              }
            }}
            className="rounded-lg border border-border px-3.5 py-2 text-sm text-muted transition hover:border-accent/60 hover:text-foreground"
          >
            {c.label}
          </button>
        ))}
      </div>
    </div>
  );
}
