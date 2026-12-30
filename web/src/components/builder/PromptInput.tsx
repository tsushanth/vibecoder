'use client';

import { useState, useEffect, useRef } from 'react';
import { useTranslations, useLocale } from 'next-intl';
import { api } from '@/lib/api';
import type { SuggestionsResponse } from '@/types/api';
import { STARTER_TEMPLATES, templatePrompt, type StarterTemplate } from '@/lib/starterTemplates';
import { buildLimitsLine, loadBuildLimits, type BuildLimits } from '@/lib/buildLimits';
import { LANGUAGE_FIRST, type ChipLocale, type LocaleChip } from '@/lib/localeChips';
import { useChipSets } from '@/lib/useChipSets';
import { tapOnce } from '@/lib/landingArm';
import type { ChipPick } from '@/lib/promptSource';
import { checkSourceFile, MODES_OFF, SOURCE_ACCEPT, sourceErrorKey, type Modes, type OutputType, type SourceDoc } from '@/lib/slides';
import { base64OfDataUrl, checkDataFile, DATA_ACCEPT, dataErrorKey, type DataFile } from '@/lib/dataDash';

const LOCALE_BCP47: Record<string, string> = {
  en: 'en-US', es: 'es-ES', fr: 'fr-FR', de: 'de-DE', ja: 'ja-JP',
  zh: 'zh-CN', 'zh-TW': 'zh-TW', 'zh-HK': 'zh-HK', ko: 'ko-KR', pt: 'pt-BR', it: 'it-IT', hi: 'hi-IN',
};

const MAX_CHARS = 2000;

// Fallback ideas when the suggestions API is unreachable. Weighted toward patterns that show up repeatedly and independently
// in real production prompts (trading/signal tracking, local service booking, drawing tools), not just generic app-category
// guesses. "Trading signal tracker" is deliberately scoped to a logging dashboard, not a broker-connected bot: that is outside
// what a generated web app can do, and promising it would just produce another failed or misleading generation.
const SAMPLE_PROMPTS = [
  { label: 'Portfolio site', prompt: 'Build a personal portfolio website with a dark theme, animated hero section, project gallery with hover effects, skills section, and a working contact form' },
  { label: 'Task manager', prompt: 'Build a Kanban-style task manager with drag and drop columns (To Do, In Progress, Done), ability to add/edit/delete tasks, priority labels, and local storage persistence' },
  { label: 'Trading signal tracker', prompt: 'Build a trading signal tracker dashboard where I can log entry/exit prices for trades, see win-rate and P&L stats, filter by symbol, and view a running watchlist, a tracking tool, not a live-execution bot' },
  { label: 'Dashboard', prompt: 'Build an analytics dashboard with sidebar navigation, chart cards showing revenue/users/orders metrics, a data table with sorting, and a dark professional theme' },
  { label: 'Service booking app', prompt: 'Build a local service booking app for home services (plumbing, cleaning, gardening) with service category cards, a calendar-based time slot picker, and a customer request form' },
  { label: 'Drawing studio', prompt: 'Build a drawing app using HTML canvas with brush size and color picker, an eraser, multiple layers, and undo/redo support' },
];

type Idea = { label: string; prompt: string };

/** Keep only well-formed ideas, so a changed API shape shows the fallback instead of empty chips. */
function cleanIdeas(list: unknown): Idea[] {
  if (!Array.isArray(list)) return [];
  return list.filter(
    (s): s is Idea => !!s && typeof s.label === 'string' && s.label.trim() !== '' && typeof s.prompt === 'string' && s.prompt.trim() !== ''
  );
}

interface PromptInputProps {
  /** `chip` is set only with the language-first flag on: the starter chip the text began as (the page works out chip / edited / typed). */
  onSubmit: (prompt: string, referenceImage?: string, chip?: ChipPick | null, extras?: ComposerExtras) => void;
  isGenerating: boolean;
  /** Text to start the composer with (a prompt carried over from the landing page, or the prompt being edited). */
  initialPrompt?: string;
  /** Base64 (no data: prefix) reference image to start with, kept when the person goes back to edit their prompt. */
  initialImage?: string;
  /** Language-first flag only: the chip behind `initialPrompt`, kept when the person goes back to edit a prompt that began as a chip. */
  initialChip?: ChipPick | null;
  autoFocus?: boolean;
  /** Which optional modes the API takes (GET /api/projects/modes). Both off: the composer is exactly as before. */
  modes?: Modes;
  /** Kept when the person goes back to edit their prompt. */
  initialOutputType?: OutputType;
  initialDoc?: SourceDoc;
  initialDataFile?: DataFile;
}

/** Slides or dashboard mode, the attached document and the spreadsheet; only set while the API has the mode on. */
export interface ComposerExtras {
  outputType: OutputType;
  sourceDoc?: SourceDoc;
  dataFile?: DataFile;
}

const QUESTION_STARTERS = [
  'what', 'who', 'how', 'why', 'where', 'when', 'can you', 'could you',
  'is it', 'are there', 'does', 'do you', 'will it',
];
const APP_SIGNAL_WORDS = [
  'build', 'app', 'website', 'web app', 'page', 'dashboard', 'tool', 'tracker',
  'game', 'form', 'site', 'calculator', 'manager', 'store', 'shop', 'booking',
  'wallet', 'bot', 'signal', 'chat app', 'quiz', 'landing',
];

/** Heuristic only, used to gently nudge and never to block submission. A meaningful share of real prompts are general
 * chat/image questions rather than app descriptions (confirmed from production data), so this catches the common shapes of
 * that without being a hard gate. */
function looksOffTopic(prompt: string): boolean {
  const t = prompt.trim().toLowerCase();
  if (t.length === 0) return false;
  const wordCount = t.split(/\s+/).length;
  const endsWithQuestion = t.endsWith('?');
  const startsWithQuestionWord = QUESTION_STARTERS.some((q) => t.startsWith(q));
  const hasAppSignal = APP_SIGNAL_WORDS.some((w) => t.includes(w));
  if (hasAppSignal) return false;
  if (endsWithQuestion || startsWithQuestionWord) return true;
  if (wordCount <= 3) return true;
  return false;
}

export function PromptInput({ onSubmit, isGenerating, initialPrompt, initialImage, initialChip, autoFocus, modes = MODES_OFF, initialOutputType, initialDoc, initialDataFile }: PromptInputProps) {
  const [prompt, setPrompt] = useState(initialPrompt ?? '');
  const [outputType, setOutputType] = useState<OutputType>(initialOutputType ?? 'app');
  const [sourceDoc, setSourceDoc] = useState<SourceDoc | undefined>(initialDoc);
  const [docError, setDocError] = useState<string | null>(null);
  const docRef = useRef<HTMLInputElement>(null);
  const [dataFile, setDataFile] = useState<DataFile | undefined>(initialDataFile);
  const [dataError, setDataError] = useState<string | null>(null);
  const dataRef = useRef<HTMLInputElement>(null);
  // a mode the server turned off since is not sent
  const slides = modes.slides && outputType === 'slides';
  const dash = !!modes.dataDash && outputType === 'dashboard';
  const doc = modes.sourceDoc && !dash ? sourceDoc : undefined;
  // the output picker: App and Slides as before, Dashboard after them while that mode is on
  const kinds: OutputType[] = ['app', ...(modes.slides ? (['slides'] as const) : []), ...(modes.dataDash ? (['dashboard'] as const) : [])];
  const [apiSuggestions, setApiSuggestions] = useState<Idea[]>([]);
  const [referenceImage, setReferenceImage] = useState<string | undefined>(initialImage);
  // Language-first (flag off: never set, never rendered). The chip set for this visitor's language and the chip the text began as.
  const chipRef = useRef<ChipPick | null>(LANGUAGE_FIRST ? initialChip ?? null : null);
  const [isListening, setIsListening] = useState(false);
  const [isLoadingSuggestions, setIsLoadingSuggestions] = useState(false);
  const [hasVoiceSupport, setHasVoiceSupport] = useState(false);
  // "29 of 30 builds left today": hidden while loading and on any error.
  const [limits, setLimits] = useState<BuildLimits | null>(null);
  const recognitionRef = useRef<SpeechRecognition | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const t = useTranslations();
  const locale = useLocale();
  const { sets: chipSets } = useChipSets(locale);
  // one tap report per chip per page view, and the sets shown reported once
  const tappedOnce = useRef(tapOnce());
  const shownRef = useRef(false);

  useEffect(() => {
    api
      .get<SuggestionsResponse>('/api/projects/suggestions?count=6')
      .then((data) => setApiSuggestions(cleanIdeas(data.suggestions)))
      .catch(() => {});
    void loadBuildLimits((path) => api.get<unknown>(path)).then(setLimits);
    setHasVoiceSupport(!!(window.SpeechRecognition || window.webkitSpeechRecognition));
  }, []);

  // Focus with the caret at the end, so a carried-over or edited prompt can be continued straight away.
  useEffect(() => {
    if (!autoFocus || !textareaRef.current) return;
    const el = textareaRef.current;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [autoFocus]);

  useEffect(() => () => recognitionRef.current?.stop(), []);

  // Language-first: which chip sets were shown (the denominator for taps), once per page view.
  useEffect(() => {
    if (!LANGUAGE_FIRST || chipSets.length === 0 || shownRef.current) return;
    shownRef.current = true;
    for (const set of chipSets) api.post('/api/events/chip', { shown: set.key, lang: set.code }).catch(() => {});
  }, [chipSets]);

  const suggestions = apiSuggestions.length > 0 ? apiSuggestions : SAMPLE_PROMPTS;
  const canBuild = prompt.trim().length > 0 && !isGenerating;

  async function handleSuggestNewIdeas() {
    setIsLoadingSuggestions(true);
    try {
      const data = await api.post<{ suggestions: Idea[] }>('/api/projects/suggest-ideas', {});
      const ideas = cleanIdeas(data.suggestions);
      if (ideas.length > 0) setApiSuggestions(ideas);
    } catch {
      // Fallback: reshuffle from the existing pool
      try {
        const data = await api.get<SuggestionsResponse>('/api/projects/suggestions?count=6');
        const ideas = cleanIdeas(data.suggestions);
        if (ideas.length > 0) setApiSuggestions(ideas);
      } catch {}
    } finally {
      setIsLoadingSuggestions(false);
    }
  }

  function submit() {
    if (!canBuild) return;
    // a dashboard is built from a spreadsheet: without one, say so instead of doing nothing
    if (dash && !dataFile) { setDataError(t('dataDash.file.errors.missing')); return; }
    recognitionRef.current?.stop();
    const extras: ComposerExtras | undefined = dash && dataFile
      ? { outputType: 'dashboard', dataFile }
      : slides || doc ? { outputType: slides ? 'slides' : 'app', ...(doc && { sourceDoc: doc }) } : undefined;
    if (LANGUAGE_FIRST) onSubmit(prompt.trim(), referenceImage, chipRef.current, extras);
    else if (extras) onSubmit(prompt.trim(), referenceImage, undefined, extras);
    else onSubmit(prompt.trim(), referenceImage);
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    submit();
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      submit();
    }
  }

  function handleImageUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = () => {
      const base64 = (reader.result as string).split(',')[1];
      setReferenceImage(base64);
    };
    reader.readAsDataURL(file);
  }

  /** A document for the build: only its text is used (by the API); checked here for type and size first. */
  function handleDocUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const bad = checkSourceFile(file.name, file.size);
    if (bad) {
      setDocError(t(sourceErrorKey(bad) ?? 'slides.doc.errors.unreadable'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const data = String(reader.result || '').split(',')[1];
      if (!data) { setDocError(t('slides.doc.errors.unreadable')); return; }
      setDocError(null);
      setSourceDoc({ name: file.name, data });
    };
    reader.onerror = () => setDocError(t('slides.doc.errors.unreadable'));
    reader.readAsDataURL(file);
  }

  /** A spreadsheet for a dashboard: parsed by the API; checked here for type and size first. */
  function handleDataUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const bad = checkDataFile(file.name, file.size);
    if (bad) {
      setDataError(t(dataErrorKey(bad) ?? 'dataDash.file.errors.unreadable'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const data = base64OfDataUrl(reader.result);
      if (!data) { setDataError(t('dataDash.file.errors.unreadable')); return; }
      setDataError(null);
      setDataFile({ name: file.name, data });
    };
    reader.onerror = () => setDataError(t('dataDash.file.errors.unreadable'));
    reader.readAsDataURL(file);
  }

  function toggleVoiceInput() {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) return;

    if (isListening && recognitionRef.current) {
      recognitionRef.current.stop();
      setIsListening(false);
      return;
    }

    const recognition = new SpeechRecognition();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = LOCALE_BCP47[locale] || 'en-US';
    recognitionRef.current = recognition;

    recognition.onresult = (event: SpeechRecognitionEvent) => {
      let transcript = '';
      for (let i = 0; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript;
      }
      setPrompt(transcript.slice(0, MAX_CHARS));
    };

    recognition.onerror = () => setIsListening(false);
    recognition.onend = () => setIsListening(false);

    recognition.start();
    setIsListening(true);
  }

  /** Language-first: remember which chip the text began as and count the tap (signed-in person; fire and forget, never blocks the tap). */
  function noteChip(id: string, text: string, code: string) {
    chipRef.current = { id, prompt: text };
    // generic chips share one id, so they are told apart by their text: a second tap on the same chip in this page view is not reported again
    const key = id === 'suggested' || id === 'template' ? `${id}:${text}` : id;
    if (tappedOnce.current(key)) api.post('/api/events/chip', { chipId: id, lang: code }).catch(() => {});
  }

  function pickIdea(idea: Idea) {
    const text = idea.prompt.slice(0, MAX_CHARS);
    setPrompt(text);
    if (LANGUAGE_FIRST) noteChip('suggested', text, chipSets[0]?.code ?? locale);
    textareaRef.current?.focus();
  }

  function pickTemplate(template: StarterTemplate) {
    const text = templatePrompt(template);
    setPrompt(text);
    if (LANGUAGE_FIRST) noteChip('template', text, chipSets[0]?.code ?? locale);
    textareaRef.current?.focus();
  }

  function pickLocaleChip(set: ChipLocale, chip: LocaleChip) {
    const text = chip.prompt.slice(0, MAX_CHARS);
    setPrompt(text);
    noteChip(chip.id, text, set.code);
    textareaRef.current?.focus();
  }

  const iconButton =
    'flex h-10 w-10 items-center justify-center rounded-lg text-muted transition hover:bg-surface hover:text-foreground';

  return (
    <div className="w-full">
      <h1 className="font-display text-[32px] font-bold leading-[1.1] text-foreground sm:text-[44px]">
        {t('create.hero.title')}
      </h1>
      <p className="mt-3 max-w-[60ch] text-muted">{t('create.hero.help')}</p>

      <form onSubmit={handleSubmit} className="mt-8">
        {(modes.slides || modes.dataDash) && (
          <div className="mb-3 inline-flex rounded-lg border border-border bg-surface p-1" role="group">
            {kinds.map((kind) => (
              <button
                key={kind}
                type="button"
                onClick={() => setOutputType(kind)}
                aria-pressed={outputType === kind}
                disabled={isGenerating}
                className={`min-h-9 rounded-md px-4 text-sm font-medium transition ${outputType === kind ? 'bg-accent text-white' : 'text-muted hover:text-foreground'}`}
              >
                {kind === 'dashboard' ? t('dataDash.picker.dashboard') : t(`slides.picker.${kind}`)}
              </button>
            ))}
          </div>
        )}

        {/* The composer is the one big thing on this screen: input, attachments and Build live in one surface. */}
        <div className="rounded-2xl border border-border bg-card transition focus-within:border-accent focus-within:ring-4 focus-within:ring-accent/10">
          <label htmlFor="create-prompt" className="sr-only">
            {t('create.hero.title')}
          </label>
          <textarea
            id="create-prompt"
            ref={textareaRef}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={dash ? t('dataDash.hint') : slides ? t('slides.hint') : t('create.composer.placeholder')}
            maxLength={MAX_CHARS}
            rows={5}
            className="block min-h-[148px] w-full resize-none bg-transparent px-5 pt-5 pb-2 text-[17px] leading-relaxed text-foreground outline-none placeholder:text-subtle sm:min-h-[168px]"
            // the composer's own border and ring show focus; the global outline (unlayered, so it beats utilities) would box the text
            style={{ outline: 'none' }}
            // Language-first: each line follows the direction of its own first letters (an Arabic prompt reads right to left)
            dir={LANGUAGE_FIRST ? 'auto' : undefined}
            disabled={isGenerating}
          />

          {referenceImage && (
            <div className="mx-5 mb-2 flex items-center gap-3 rounded-lg bg-surface p-2 pr-1">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                // browsers sniff the real image type, so a generic image subtype is fine for jpeg/webp/gif too
                src={`data:image/png;base64,${referenceImage}`}
                alt={t('create.composer.imageAttached')}
                className="h-12 w-12 rounded-md object-cover"
              />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-foreground">{t('create.composer.imageAttached')}</p>
                <p className="text-sm text-muted">{t('create.composer.imageHint')}</p>
              </div>
              <button
                type="button"
                onClick={() => setReferenceImage(undefined)}
                className={iconButton}
                aria-label={t('create.composer.removeImage')}
                title={t('create.composer.removeImage')}
              >
                <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 px-3 pb-3">
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className={iconButton}
                aria-label={t('create.composer.attach')}
                title={t('create.composer.attach')}
                disabled={isGenerating}
              >
                <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                </svg>
              </button>
              <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={handleImageUpload} />

              {hasVoiceSupport && (
                <button
                  type="button"
                  onClick={toggleVoiceInput}
                  className={isListening ? `${iconButton} bg-danger/15 text-danger hover:bg-danger/20 hover:text-danger` : iconButton}
                  aria-pressed={isListening}
                  aria-label={isListening ? t('create.composer.stopVoice') : t('create.composer.voice')}
                  title={isListening ? t('create.composer.stopVoice') : t('create.composer.voice')}
                  disabled={isGenerating}
                >
                  <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75} d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" />
                  </svg>
                </button>
              )}

              {prompt.length > MAX_CHARS * 0.8 && (
                <span className="ml-2 text-sm text-muted">{t('create.composer.count', { count: prompt.length, max: MAX_CHARS })}</span>
              )}
            </div>

            <button
              type="submit"
              disabled={!canBuild}
              className="inline-flex h-11 items-center gap-2 rounded-lg bg-accent px-5 font-semibold text-white transition hover:bg-accent-deep disabled:cursor-not-allowed disabled:bg-surface disabled:text-subtle"
            >
              {t('create.composer.build')}
            </button>
          </div>
        </div>

        {dash && (
          <div className="mt-3">
            {dataFile ? (
              <div className="flex items-center gap-3 rounded-lg border border-border bg-surface p-2 pl-3 pr-1">
                <svg className="h-5 w-5 shrink-0 text-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75} d="M3 10h18M3 14h18M10 4v16M5 4h14a2 2 0 012 2v12a2 2 0 01-2 2H5a2 2 0 01-2-2V6a2 2 0 012-2z" />
                </svg>
                <p className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{dataFile.name}</p>
                <button
                  type="button"
                  onClick={() => { setDataFile(undefined); setDataError(null); }}
                  className={iconButton}
                  aria-label={`${t('common.remove')}: ${dataFile.name}`}
                  title={t('common.remove')}
                  disabled={isGenerating}
                >
                  <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => dataRef.current?.click()}
                disabled={isGenerating}
                className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-border px-3.5 text-sm font-medium text-foreground transition hover:bg-surface disabled:opacity-60"
              >
                <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75} d="M3 10h18M3 14h18M10 4v16M5 4h14a2 2 0 012 2v12a2 2 0 01-2 2H5a2 2 0 01-2-2V6a2 2 0 012-2z" />
                </svg>
                {t('dataDash.file.attach')}
              </button>
            )}
            <input ref={dataRef} type="file" accept={DATA_ACCEPT} className="hidden" onChange={handleDataUpload} />
            <p className="mt-1.5 text-sm text-muted">{t('dataDash.file.hint')}</p>
            {dataError && <p className="mt-1.5 text-sm text-danger" role="alert">{dataError}</p>}
          </div>
        )}

        {modes.sourceDoc && !dash && (
          <div className="mt-3">
            {doc ? (
              <div className="flex items-center gap-3 rounded-lg border border-border bg-surface p-2 pl-3 pr-1">
                <svg className="h-5 w-5 shrink-0 text-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                </svg>
                <p className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{doc.name}</p>
                <button
                  type="button"
                  onClick={() => { setSourceDoc(undefined); setDocError(null); }}
                  className={iconButton}
                  aria-label={`${t('common.remove')}: ${doc.name}`}
                  title={t('common.remove')}
                  disabled={isGenerating}
                >
                  <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => docRef.current?.click()}
                disabled={isGenerating}
                className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-border px-3.5 text-sm font-medium text-foreground transition hover:bg-surface disabled:opacity-60"
              >
                <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75} d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13" />
                </svg>
                {t('slides.doc.attach')}
              </button>
            )}
            <input ref={docRef} type="file" accept={SOURCE_ACCEPT} className="hidden" onChange={handleDocUpload} />
            <p className="mt-1.5 text-sm text-muted">{t('slides.doc.hint')}</p>
            {docError && <p className="mt-1.5 text-sm text-danger" role="alert">{docError}</p>}
          </div>
        )}

        {!isGenerating && !slides && !dash && looksOffTopic(prompt) && (
          <p className="mt-3 text-sm text-warning">{t('create.composer.offTopic')}</p>
        )}

        {!isGenerating && limits && (() => {
          const line = buildLimitsLine(limits);
          return <p className="mt-2 text-sm text-muted">{t(`create.composer.${line.key}`, line.values)}</p>;
        })()}
      </form>

      {LANGUAGE_FIRST && !isGenerating && chipSets.map((set) => (
        // Language-first starter chips, one section per set. Each carries its own language and direction, so Arabic chips read right to
        // left on an otherwise left-to-right page. No tooltip: the whole prompt as a description is noise for screen readers.
        <section key={set.key} className="mt-8" aria-labelledby={`create-locale-chips-${set.key}`} lang={set.lang} dir={set.dir} data-testid="locale-chips">
          <h2 id={`create-locale-chips-${set.key}`} className="text-sm font-medium text-muted">{set.heading}</h2>
          <div className="mt-2 flex flex-wrap gap-2">
            {set.chips.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => pickLocaleChip(set, c)}
                className="min-h-10 rounded-lg border border-accent/40 bg-surface px-3.5 py-2 text-sm text-foreground transition hover:border-accent"
              >
                {c.label}
              </button>
            ))}
          </div>
        </section>
      ))}

      {!isGenerating && (
        <section className="mt-8" aria-labelledby="create-templates-title">
          <h2 id="create-templates-title" className="text-sm font-medium text-muted">{t('create.templates.title')}</h2>
          {/* Template names and descriptions are English only; the prompt they fill in is what gets built. */}
          <ul className="-mx-1 mt-2 flex snap-x gap-2.5 overflow-x-auto px-1 pb-2">
            {STARTER_TEMPLATES.map((tpl) => (
              <li key={tpl.slug} className="shrink-0 snap-start">
                <button
                  type="button"
                  onClick={() => pickTemplate(tpl)}
                  aria-label={t('create.templates.use', { title: tpl.title })}
                  className="flex h-[116px] w-[220px] flex-col justify-between rounded-xl border border-border bg-surface p-3 text-left transition hover:border-accent/50"
                >
                  <span className="flex items-center gap-1.5 text-xs text-muted">
                    <span>{tpl.difficulty}</span>
                    <span aria-hidden>·</span>
                    <span className="truncate">{tpl.category}</span>
                  </span>
                  <span>
                    <span className="block truncate text-sm font-semibold text-foreground">{tpl.title}</span>
                    <span className="mt-0.5 line-clamp-2 block text-xs text-muted">{tpl.description}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {!isGenerating && (
        <div className="mt-8">
          <div className="flex items-baseline justify-between gap-4">
            <h2 className="text-sm font-medium text-muted">{t('create.ideas.title')}</h2>
            <button
              type="button"
              onClick={handleSuggestNewIdeas}
              disabled={isLoadingSuggestions}
              className="inline-flex min-h-10 items-center gap-2 rounded-lg px-2 text-sm font-medium text-accent-hover transition hover:bg-surface disabled:opacity-60"
            >
              {isLoadingSuggestions && (
                <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-accent-hover border-t-transparent" aria-hidden />
              )}
              {isLoadingSuggestions ? t('create.ideas.loading') : t('create.ideas.more')}
            </button>
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            {suggestions.map((s, i) => (
              <button
                key={`${s.label}-${i}`}
                type="button"
                onClick={() => pickIdea(s)}
                // with the flag on the whole prompt is not repeated as a tooltip (it was read out as the button's description)
                title={LANGUAGE_FIRST ? undefined : s.prompt}
                className="min-h-10 rounded-lg border border-border bg-surface px-3.5 py-2 text-sm text-foreground transition hover:border-accent/50"
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
