'use client';

import { useState, useRef, useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { useProjectStore } from '@/stores/projectStore';
import { useGenerationStore } from '@/stores/generationStore';
import { BuildNotesView } from '@/components/builder/BuildNotesView';
import { NextStepChips } from '@/components/builder/NextStepChips';
import { ChangePlanCard } from '@/components/plan/ChangePlanCard';
import { VisualEditCard } from '@/components/plan/VisualEditCard';
import { useVisualEditStore } from '@/stores/visualEditStore';
import { scopedChange } from '@/lib/visualEdit';
import type { QuickEditBody, QuickEditOutcome } from '@/lib/quickEdit';
import { api } from '@/lib/api';
import { changeWithPlan, normalizeChangePlan, shouldPlanChange, type ChangePlan } from '@/lib/planEdit';
import { TWEAK_PICTURE_UI, base64Of, pictureProblem, type PictureErrorKey } from '@/lib/tweakPicture';

/** Heading of the approved steps inside the change words (read by the builder, not shown to the person). */
const STEPS_HEADING = 'Steps the maker approved for this change:';

interface ChatPanelProps {
  /** `via` is 'visual_edit' for a change scoped to a picked element (counted as such), else left out. */
  onTweak: (description: string, via?: string, picture?: string) => void;
  /** A next-step chip was tapped: the words to send as the change and how they got there. Chips only show when this is given. */
  onNextStep?: (text: string, via: string) => void;
  // Version load is handled by VersionsPopover in the toolbar now, but we
  // keep the callback in the props so parent wiring doesn't have to change.
  onLoadVersion: (sha: string) => void;
  disabled?: boolean;
  /** Words to put back in the box: an earlier change that did not go through. */
  draft?: string;
  /** With both, a long change shows its plan first (POST /:id/change-plan); any failure makes the change directly. */
  projectId?: string;
  userId?: string;
  /** Given only while the server turns quick edit on (GET /api/projects/modes): the visual edit card saves edits directly. */
  onQuickEdit?: (body: QuickEditBody) => Promise<QuickEditOutcome>;
}

/** The longest change the server takes (POST /api/projects/:id/tweak answers 400 above it). */
const MAX_CHARS = 2000;

export function ChatPanel({ onTweak, onNextStep, disabled, draft, projectId, userId, onQuickEdit }: ChatPanelProps) {
  const t = useTranslations();
  const [input, setInput] = useState('');
  const [seenDraft, setSeenDraft] = useState<string | undefined>();
  const [planning, setPlanning] = useState<string | null>(null);
  const [changePlan, setChangePlan] = useState<{ words: string; plan: ChangePlan } | null>(null);
  const { picked, clear: clearPick } = useVisualEditStore();
  // a picture for the next typed change (base64, no data: prefix); sent once with it, never kept
  const [picture, setPicture] = useState<string | null>(null);
  const [pictureError, setPictureError] = useState<PictureErrorKey | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const canAttach = TWEAK_PICTURE_UI && !!projectId && !disabled;
  function choosePicture(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const problem = pictureProblem(file);
    setPictureError(problem);
    if (problem) return;
    const reader = new FileReader();
    reader.onload = () => { const b = base64Of(reader.result); if (b) setPicture(b); else setPictureError('parity.picture.error.type'); };
    reader.readAsDataURL(file);
  }
  if (draft !== seenDraft) {
    setSeenDraft(draft);
    if (draft && !input) setInput(draft);
  }
  const { chatMessages, isReverting } = useProjectStore();
  const { isGenerating, stage, stageText } = useGenerationStore();
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // The change's real stage, as the build server reports it (lib/buildStage.ts); with none, only that it is working.
  const STAGE_LABELS: Partial<Record<string, string>> = {
    generating: t('create.build.stage.changing'),
    checking: t('create.build.stage.checking'),
    repairing: t('create.build.stage.repairing'),
  };

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chatMessages, isGenerating]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!input.trim() || isGenerating || disabled || planning || changePlan) return;
    const words = input.trim();
    setInput('');
    // a change for the picked element only: no plan step, the element is named in the words
    if (picked) { clearPick(); const pic = picture ?? undefined; setPicture(null); onTweak(scopedChange(words, picked), 'visual_edit', pic); return; }
    // a change with a picture goes straight to the builder (the plan step does not see pictures)
    if (picture) { const pic = picture; setPicture(null); onTweak(words, undefined, pic); return; }
    if (!projectId || !userId || !shouldPlanChange(words)) { onTweak(words); return; }
    setPlanning(words);
    let plan: ChangePlan | null = null;
    try {
      const r = await api.post<{ plan?: unknown }>(`/api/projects/${projectId}/change-plan`, { userId, tweakDescription: words });
      plan = normalizeChangePlan(r.plan);
    } catch { plan = null; } // planning is optional: off, refused or failed = make the change directly
    setPlanning(null);
    if (plan) setChangePlan({ words, plan }); else onTweak(words);
  }

  return (
    <div className="flex h-full flex-col border-t border-border bg-card">
      {/* Input sits at the TOP of the chat panel so "Describe a change" is immediately visible rather than buried below
          message history. shrink-0 so it can't be clipped. */}
      <form onSubmit={(e) => void handleSubmit(e)} className="flex shrink-0 gap-2 border-b border-border bg-card p-3">
        <label htmlFor="chat-tweak" className="sr-only">
          {t('chat.placeholder')}
        </label>
        <input
          id="chat-tweak"
          type="text"
          value={input}
          maxLength={MAX_CHARS}
          aria-describedby="chat-tweak-count"
          onChange={(e) => setInput(e.target.value)}
          placeholder={disabled ? t('chat.readOnlyPlaceholder') : picked ? t('parity.visual.placeholder') : t('chat.placeholder')}
          disabled={isGenerating || disabled || isReverting}
          className="h-10 min-w-0 flex-1 rounded-lg border border-border bg-surface px-3 text-foreground outline-none transition placeholder:text-subtle focus:border-accent disabled:opacity-50"
        />
        {canAttach && (
          <>
            <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="hidden" onChange={choosePicture} />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              disabled={isGenerating || isReverting}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-border text-muted transition hover:bg-surface hover:text-foreground disabled:opacity-50"
              aria-label={t('parity.picture.attach')}
              title={t('parity.picture.attach')}
            >
              <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.6-4.6a2 2 0 012.8 0L16 16m-2-2l1.6-1.6a2 2 0 012.8 0L20 14M14 8h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
            </button>
          </>
        )}
        <button
          type="submit"
          disabled={!input.trim() || isGenerating || disabled || isReverting}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-accent text-white transition hover:bg-accent-deep disabled:bg-surface disabled:text-subtle"
          aria-label={t('common.send')}
          title={t('common.send')}
        >
          <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 19V5m0 0l-7 7m7-7l7 7" />
          </svg>
        </button>
      </form>
      {/* Text over the limit is cut by the box, so say how much fits before and when that happens. */}
      <p id="chat-tweak-count" aria-live="polite" className={input.length > MAX_CHARS * 0.8 ? 'shrink-0 px-3 py-1 text-sm text-muted' : 'sr-only'}>
        {input.length > MAX_CHARS * 0.8 ? t('create.composer.count', { count: input.length, max: MAX_CHARS }) : ''}
      </p>

      {(picture || pictureError) && (
        <div className="flex shrink-0 items-center gap-3 border-b border-border px-3 py-2" aria-live="polite">
          {picture && (
            <>
              {/* eslint-disable-next-line @next/next/no-img-element -- a local preview of the chosen file, never uploaded anywhere else */}
              <img src={`data:image/png;base64,${picture}`} alt={t('parity.picture.attached')} className="h-10 w-10 rounded object-cover" />
              <p className="min-w-0 flex-1 text-sm text-muted">{t('parity.picture.hint')}</p>
              <button type="button" onClick={() => setPicture(null)} className="h-10 shrink-0 rounded-lg px-3 text-sm text-muted transition hover:bg-surface">{t('parity.picture.remove')}</button>
            </>
          )}
          {!picture && pictureError && <p className="text-sm text-danger">{t(pictureError)}</p>}
        </div>
      )}
      {picked && !changePlan && (
        <VisualEditCard
          key={`${picked.path}|${picked.text}`}
          el={picked}
          disabled={isGenerating || !!disabled || isReverting}
          onSend={(w) => { clearPick(); onTweak(w, 'visual_edit'); }}
          onClear={clearPick}
          onQuickEdit={onQuickEdit}
        />
      )}
      {planning && (
        <div className="shrink-0 border-b border-border px-3 py-2.5" aria-live="polite">
          <div className="flex items-center gap-2 text-sm">
            <span className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-accent border-t-transparent" aria-hidden />
            <span className="font-medium text-foreground">{t('parity.changePlan.thinking')}</span>
          </div>
        </div>
      )}
      {changePlan && (
        <ChangePlanCard
          summary={changePlan.plan.summary}
          steps={changePlan.plan.steps}
          onGo={(steps) => { const w = changePlan.words; setChangePlan(null); onTweak(changeWithPlan(w, steps, STEPS_HEADING)); }}
          onDirect={() => { const w = changePlan.words; setChangePlan(null); onTweak(w); }}
          onCancel={() => { setInput(changePlan.words); setChangePlan(null); }}
        />
      )}

      {/* Pinned generation status: sits between the input and the history while a tweak is in flight, so the person always
          sees what is happening without scrolling. */}
      {isGenerating && (
        <div className="shrink-0 border-b border-border px-3 py-2.5" aria-live="polite">
          <div className="flex items-center gap-2 text-sm">
            <span className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-accent border-t-transparent" aria-hidden />
            <span className="font-medium text-foreground">{stageText || STAGE_LABELS[stage] || t('generation.working')}</span>
          </div>
        </div>
      )}

      <div className="min-h-0 flex-1 space-y-2.5 overflow-auto px-4 py-3">
        {chatMessages.length === 0 && !isGenerating && (
          <p className="py-4 text-center text-sm text-muted">{t('chat.emptyHint')}</p>
        )}
        {chatMessages.map((msg, index) => {
          // Version-bearing assistant messages live in the Versions menu; skip them here to keep the chat on the conversation.
          if (msg.role === 'assistant' && msg.versionSha) {
            return null;
          }

          if (msg.notes || msg.nextSteps) {
            // only the newest set is offered: anything asked or answered after it takes it away
            const offerNext = !!onNextStep && !!msg.nextSteps?.length && index === chatMessages.length - 1;
            return (
              <div key={msg.id} className="max-w-[85%]">
                {msg.notes && <BuildNotesView notes={msg.notes} isChange />}
                {offerNext && msg.nextSteps && (
                  <NextStepChips setKey={msg.id} steps={msg.nextSteps} disabled={isGenerating || !!disabled || isReverting} onPick={onNextStep} />
                )}
              </div>
            );
          }

          if (msg.role === 'assistant' && (msg.kind === 'error' || (!msg.kind && msg.content.startsWith('Error:')))) {
            return (
              <p key={msg.id} className="max-w-[85%] text-sm text-danger">
                {msg.content}
              </p>
            );
          }

          if (msg.role === 'assistant') {
            return (
              <p key={msg.id} dir="auto" className="max-w-[85%] whitespace-pre-wrap break-words text-sm text-foreground">
                {msg.content}
              </p>
            );
          }

          return (
            <div
              key={msg.id}
              className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap break-words rounded-xl rounded-tr-sm bg-surface px-3 py-2 text-sm text-foreground"
            >
              {msg.content}
            </div>
          );
        })}
        <div ref={messagesEndRef} />
      </div>
    </div>
  );
}
