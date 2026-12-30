'use client';

import { useRef, useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useAuthStore } from '@/stores/authStore';
import { useCreatorVisits } from '@/lib/useCreatorVisits';
import { ownerHref } from '@/lib/visits';
import { OwnerAppLink } from '@/components/project/OwnerAppLink';
import { useGenerationStore } from '@/stores/generationStore';
import { useProjectStore } from '@/stores/projectStore';
import { PromptInput, type ComposerExtras } from '@/components/builder/PromptInput';
import { DeckActions } from '@/components/builder/DeckActions';
import { DashActions } from '@/components/builder/DashActions';
import { dashErrorKey, dataErrorKey, type DataFile } from '@/lib/dataDash';
import { useModes } from '@/lib/useModes';
import { slidesErrorKey, sourceErrorKey, type OutputType, type SourceDoc } from '@/lib/slides';
import { GenerationProgress } from '@/components/builder/GenerationProgress';
import { NotifyWhenDone } from '@/components/builder/NotifyWhenDone';
import { FirstBuildSurvey } from '@/components/builder/FirstBuildSurvey';
import { PreviewPane } from '@/components/builder/PreviewPane';
import { shortError, type PreviewError } from '@/lib/previewErrors';
import { PublishDialog } from '@/components/builder/PublishDialog';
import { VersionsPopover } from '@/components/builder/VersionsPopover';
import { streamSSE } from '@/lib/sse';
import { extractBundle, buildFileTree, createPreviewHtml } from '@/lib/zip';
import { api, ApiError } from '@/lib/api';
import { planSaveAfterBuild } from '@/lib/buildSave';
import type { SaveProjectResponse, VersionsResponse, RevertResponse } from '@/types/api';
import { ALL_FREE, effectiveTier } from '@/lib/pricing';
import { takePendingPrompt } from '@/lib/pendingPrompt';
import { takePendingScreenshot } from '@/lib/pendingScreenshot';
import { buildPrompt } from '@/lib/screenshotImage';
import { shouldAskForPlan } from '@/lib/planPolicy';
import { browserRequestLocale } from '@/lib/analytics';
import { AskCard, OpenQuestionCards, type Answer } from '@/components/builder/AskCard';
import { OPEN_QUESTION_CAPABILITIES, answerPlan, parseOpenQuestions, withStatus, type OpenQuestion } from '@/lib/openQuestions';
import { ASK_CAPABILITIES, followBuild, parseQuestion, type BuildQuestion, type ProgressAnswer } from '@/lib/askQuestion';
import { COLLAB_CAPABILITIES, SELF_TEST_CAPABILITY, changedApp, readNextSteps, readNotes, readReply, readSelfTest, readSummary, versionAfter, type BuildNotes, type NextStep, type SelfTestList } from '@/lib/collaborator';
import { BuildNotesView } from '@/components/builder/BuildNotesView';
import { NextStepChips } from '@/components/builder/NextStepChips';
import { clearChange, keepChange } from '@/lib/pendingChange';
import { trackFailure } from '@/lib/posthog';
import { LANGUAGE_FIRST } from '@/lib/localeChips';
import { PlanEditor } from '@/components/plan/PlanEditor';
import { samePlan } from '@/lib/planEdit';
import { promptSourceFields, takePendingLanding, type ChipPick, type LandingArm } from '@/lib/promptSource';

type Stage = 'idle' | 'planning' | 'planReady' | 'building' | 'answered' | 'question' | 'ready' | 'failed';

interface BuildPlan {
  summary: string;
  features: string[];
  style: string;
  /** The API's signature for this outline (POST /plan planToken): sent back with Build so the builder gets the outline the person confirmed. */
  token?: string;
  /** The person changed the outline: sent as their own words (approvedPlan + planEdited), checked by the API like the request. */
  edited?: boolean;
}

interface TweakTurn {
  id: string;
  text: string;
  /** null while running, true when applied, false when it failed */
  done: boolean | null;
  error?: string;
  /** The build server could not take it: shown as the translated "at capacity" message. */
  busy?: boolean;
  /** It was a question, answered in words; nothing changed. */
  reply?: string;
  /** What the builder said about the change. */
  notes?: BuildNotes | null;
  /** Ideas for the next change, when the server sent them. */
  nextSteps?: NextStep[];
  summary?: string;
}

/** The ideas that came with a finished build. `key` names this set so "shown" is counted once. */
interface BuildFollowUp {
  key: string;
  nextSteps: NextStep[];
  summary?: string;
}

/** A message that was answered in words, kept above the follow-up. */
interface Exchange {
  prompt: string;
  image?: string;
  reply: string;
}

const PLAN_TIMEOUT_MS = 10_000;
const DESKTOP_QUERY = '(min-width: 1024px)';

function subscribeDesktop(cb: () => void) {
  const mq = window.matchMedia(DESKTOP_QUERY);
  mq.addEventListener('change', cb);
  return () => mq.removeEventListener('change', cb);
}
const getDesktop = () => window.matchMedia(DESKTOP_QUERY).matches;
const getDesktopServer = () => false;

/** A free-tier limit from the backend (usage check 403/402, or a stream refusal whose text names the limit). */
function isPlanLimit(err: unknown): boolean {
  // While everything is free there is no plan to upgrade to: a fair-use 429 is shown as an ordinary message.
  if (ALL_FREE) return false;
  if (err instanceof ApiError) {
    const d = err.data || {};
    if (d.upgrade === true || err.status === 402) return true;
    return err.status === 403 && ('limit' in d || 'requiresTier' in d || 'currentTier' in d);
  }
  if (err instanceof Error) {
    const m = err.message;
    return /limited to|upgrade/i.test(m) && !/rate limit/i.test(m);
  }
  return false;
}

/** Accepts the plan endpoint's shape and drops anything malformed, so a bad response just skips the plan step. */
function normalizePlan(raw: unknown): BuildPlan | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const summary = typeof r.summary === 'string' ? r.summary.trim() : '';
  const features = Array.isArray(r.features) ? r.features.filter((f): f is string => typeof f === 'string' && f.trim() !== '') : [];
  const style = typeof r.style === 'string' ? r.style.trim() : '';
  if (!summary && features.length === 0) return null;
  return { summary, features, style };
}

export default function NewProjectPage() {
  const t = useTranslations();
  const { user, subscription } = useAuthStore();
  const router = useRouter();
  const isDesktop = useSyncExternalStore(subscribeDesktop, getDesktop, getDesktopServer);
  const { isGenerating, detail: genDetail, message: genMessage, startGeneration, updateProgress, setResult, setError, stopGeneration, reset } = useGenerationStore();
  const { setExtractedFiles, setBundle, setPreviewHtml, previewHtml, versions, activeVersionSha, isReverting } = useProjectStore();

  const abortRef = useRef<AbortController | null>(null);
  const runRef = useRef(0); // bumps on every new build, cancel or reset so late events from an old run are ignored
  const threadEndRef = useRef<HTMLDivElement>(null);
  const tweakInputRef = useRef<HTMLTextAreaElement>(null);

  const [stage, setStage] = useState<Stage>('idle');
  const [draft, setDraft] = useState<{ prompt: string; image?: string; chip?: ChipPick | null; focus: boolean; key: number; outputType?: OutputType; doc?: SourceDoc; dataFile?: DataFile }>({ prompt: '', focus: false, key: 0 });
  // Slides mode and the attached document (both only while the API has them on): what the current request builds and starts from.
  const modes = useModes();
  const outputRef = useRef<OutputType>('app');
  const docRef = useRef<SourceDoc | undefined>(undefined);
  /** The current request is a slide deck (its outline and its result read as slides). */
  const [deck, setDeck] = useState(false);
  // Dashboard mode (only while the API has it on): the spreadsheet the current request builds from, and whether the result is one.
  const dataRef = useRef<DataFile | undefined>(undefined);
  const [dash, setDash] = useState(false);
  // Language-first flag only: the starter chip the current prompt began as (null when typed). Read when a build starts.
  const chipRef = useRef<ChipPick | null>(null);
  // Language-first flag only: the landing-page arm, for the build that began on the landing page
  const armRef = useRef<LandingArm | null>(null);
  const [chatPrompt, setChatPrompt] = useState('');
  const [chatImage, setChatImage] = useState<string | undefined>();
  const [plan, setPlan] = useState<BuildPlan | null>(null);
  const [editingPlan, setEditingPlan] = useState(false);
  const [buildStartedAt, setBuildStartedAt] = useState<number | null>(null);
  const [buildFinishedAt, setBuildFinishedAt] = useState<number | null>(null);
  const [buildLog, setBuildLog] = useState<string[]>([]);
  const [failure, setFailure] = useState<{ message: string; busy: boolean } | null>(null);
  const [tweaks, setTweaks] = useState<TweakTurn[]>([]);
  /** Choices the build made with a recommended default; answering one differently is a follow-up change. */
  const [openQs, setOpenQs] = useState<OpenQuestion[]>([]);
  const [tweakText, setTweakText] = useState('');
  const [isTweaking, setIsTweaking] = useState(false);
  const [savedProjectId, setSavedProjectId] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<'up' | 'down' | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [reply, setReply] = useState<string | null>(null);
  const [earlier, setEarlier] = useState<Exchange[]>([]);
  const [replyText, setReplyText] = useState('');
  const [buildNotes, setBuildNotes] = useState<BuildNotes | null>(null);
  // What the build server tried on the new app (only when the API sent it; see SELF_TEST_CAPABILITY).
  const [selfTest, setSelfTest] = useState<SelfTestList | null>(null);
  const [buildFollowUp, setBuildFollowUp] = useState<BuildFollowUp | null>(null);
  const [showPublish, setShowPublish] = useState(false);
  const [publishedUrl, setPublishedUrl] = useState<string | null>(null);
  const [asked, setAsked] = useState<{ projectId: string; question: BuildQuestion } | null>(null);
  const [answering, setAnswering] = useState(false);
  const [answerError, setAnswerError] = useState<string | null>(null);
  const visits = useCreatorVisits(publishedUrl ? user?.id : null, publishedUrl ?? '');

  // A prompt typed on the landing page before sign-up: the person already pressed "Build it" there, so the build starts as soon as
  // they arrive (no second Build press, no plan step). The prompt shows in the thread with a Cancel button, and Cancel puts the
  // text back in the composer to edit. The same fair-use cap and cost alert apply: this goes through the normal build request.
  const landingStartRef = useRef(false);
  useEffect(() => {
    if (!user || landingStartRef.current) return;
    const pending = takePendingPrompt();
    if (!pending) return;
    landingStartRef.current = true;
    const landing = LANGUAGE_FIRST ? takePendingLanding() : { chip: null, arm: null };
    startFlow(pending, undefined, { auto: true, chip: landing.chip, arm: landing.arm });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  // Opened from the Apps list for a build that is waiting for an answer (?answer=<project id>).
  const resumedRef = useRef(false);
  useEffect(() => {
    if (!user || resumedRef.current) return;
    const id = new URLSearchParams(window.location.search).get('answer');
    if (!id) return;
    resumedRef.current = true;
    const run = ++runRef.current;
    void (async () => {
      try {
        const [progress, detail] = await Promise.all([
          readProgress(id, user.id),
          api.get<{ project?: { initialPrompt?: string | null } }>(`/api/projects/${encodeURIComponent(id)}`),
        ]);
        const question = parseQuestion(progress.question);
        if (run !== runRef.current || !question) return;
        setChatPrompt(detail.project?.initialPrompt || '');
        showQuestion(id, question);
      } catch (err) {
        console.error('Could not open the question:', err);
      }
    })();
  }, [user]);

  // A picture added on /from-screenshot (before or after sign-up): the build starts from it as the reference picture, through the
  // same startFlow and the same /api/projects/generate request as a picture attached in the composer. The person already pressed
  // the build button there, after reading the consent text, so there is no second press and no plan step.
  const screenshotStartRef = useRef(false);
  useEffect(() => {
    if (!user || screenshotStartRef.current || landingStartRef.current) return;
    screenshotStartRef.current = true;
    void takePendingScreenshot().then((pending) => {
      if (!pending || landingStartRef.current) return;
      landingStartRef.current = true;
      startFlow(buildPrompt(pending.note), pending.image, { auto: true, entry: 'screenshot' });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  // Leaving the page stops a running build stream.
  useEffect(() => () => {
    abortRef.current?.abort();
    runRef.current++; // also stops following an answered build
  }, []);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [stage, plan, buildLog.length, tweaks, savedProjectId, saveError, reply, buildNotes, selfTest]);

  useEffect(() => {
    if (!previewOpen || isDesktop) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setPreviewOpen(false);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [previewOpen, isDesktop]);

  function goToUpgrade() {
    router.push('/upgrade');
  }

  async function sendFeedback(rating: 'up' | 'down') {
    if (!savedProjectId || !user) return;
    setFeedback(rating);
    try {
      await api.post(`/api/projects/${savedProjectId}/feedback`, { userId: user.id, rating });
    } catch {}
  }

  /** Back to the empty composer, keeping what the person typed so they can change it. */
  function backToComposer(prompt: string, image?: string) {
    runRef.current++;
    abortRef.current?.abort();
    reset();
    setStage('idle');
    setPlan(null); setEditingPlan(false);
    setFailure(null);
    setAsked(null);
    setDraft((d) => ({ prompt, image, chip: chipRef.current, focus: true, key: d.key + 1, outputType: outputRef.current, doc: docRef.current, dataFile: dataRef.current }));
  }

  function showQuestion(projectId: string, question: BuildQuestion) {
    setAsked({ projectId, question });
    setAnswering(false);
    setAnswerError(null);
    setStage('question');
  }

  function failWith(message: string) {
    setError(message);
    setFailure({ message, busy: false });
    setBuildFinishedAt(Date.now());
    setStage('failed');
  }

  /** A finished build's bundle on screen: preview opened on desktop. */
  /** A dashboard's new data (Replace data): the preview shows the new bundle; nothing else on the page changes. */
  async function refreshPreview(bundle: string) {
    try {
      const files = await extractBundle(bundle);
      setExtractedFiles(files, buildFileTree(files));
      setBundle(bundle);
      setPreviewHtml(createPreviewHtml(files));
    } catch {
      setBundle(bundle);
    }
  }

  async function showBundle(bundle: string, isCurrent: () => boolean) {
    try {
      const files = await extractBundle(bundle);
      const tree = buildFileTree(files);
      setExtractedFiles(files, tree);
      setBundle(bundle);
      setPreviewHtml(createPreviewHtml(files));
    } catch (extractErr) {
      console.error('Bundle extraction failed:', extractErr);
      // Still set the bundle so the ready state shows
      setBundle(bundle);
    }
    if (!isCurrent()) return;
    setBuildFinishedAt(Date.now());
    setStage('ready');
    // Desktop has room for the preview beside the thread, so open it; on phones the person opens the sheet.
    if (getDesktop()) setPreviewOpen(true);
  }

  /** The person answered: build it in the same project and follow that build. */
  async function answerQuestion(answer: Answer) {
    if (!user || !asked || answering) return;
    const { projectId, question } = asked;
    const run = ++runRef.current;
    const isCurrent = () => run === runRef.current;
    setAnswering(true);
    setAnswerError(null);
    try {
      await api.post(`/api/projects/${encodeURIComponent(projectId)}/answer`, { userId: user.id, ...answer, round: question.round, referenceImage: chatImage, capabilities: ASK_CAPABILITIES });
    } catch (err) {
      if (!isCurrent()) return;
      setAnswering(false);
      setAnswerError(err instanceof Error ? err.message : t('create.build.failedGeneric'));
      return;
    }
    if (!isCurrent()) return;
    setAsked(null);
    setSavedProjectId(null);
    setFailure(null);
    setBuildLog([]);
    setBuildStartedAt(Date.now());
    setBuildFinishedAt(null);
    setStage('building');
    startGeneration();
    const end = await followBuild({
      read: () => readProgress(projectId, user.id),
      stopped: () => !isCurrent(),
      onProgress: (p) => updateProgress({ stage: p.stage, stageText: p.stageText, phase: p.phase || 'generate', message: p.detail || '', detail: p.detail || '', progressPercent: p.percent || 0, progressEndPct: 95 }),
    });
    if (end.kind === 'stopped') return;
    if (end.kind === 'question') {
      stopGeneration();
      showQuestion(projectId, end.question);
      return;
    }
    if (end.kind !== 'ready') {
      stopGeneration();
      failWith((end.kind === 'failed' && end.error) || t('create.build.failedGeneric'));
      return;
    }
    try {
      const detail = await api.get<{ project?: { bundle?: string | null } }>(`/api/projects/${encodeURIComponent(projectId)}`);
      if (!isCurrent()) return;
      setSavedProjectId(projectId);
      const bundle = detail.project?.bundle;
      if (bundle) {
        setResult({ bundle, bundleSize: bundle.length });
        await showBundle(bundle, isCurrent);
      } else {
        setBuildFinishedAt(Date.now());
        setStage('ready');
      }
    } catch (err) {
      if (isCurrent()) failWith(err instanceof Error ? err.message : t('create.build.failedGeneric'));
    } finally {
      if (isCurrent()) stopGeneration();
    }
  }

  const beginBuild = useCallback(
    async (prompt: string, referenceImage?: string, opts?: { auto?: boolean; entry?: 'screenshot'; plan?: BuildPlan | null }) => {
      if (!user) return;
      const run = ++runRef.current;

      // Flip to the progress view immediately, before the usage-check round trip, so Build gives instant feedback.
      setStage('building');
      setSavedProjectId(null);
      setSaveError(null);
      setFailure(null);
      setAsked(null);
      setFeedback(null);
      setReply(null);
      setBuildNotes(null);
      setSelfTest(null);
      setBuildFollowUp(null);
      setOpenQs([]);
      setBuildLog([]);
      setBuildStartedAt(Date.now());
      setBuildFinishedAt(null);
      startGeneration();

      // Check usage limits before kicking off the (more expensive) generation. A free-tier limit goes to the Upgrade screen.
      try {
        // All-free: the build request itself enforces the fair-use limit (HTTP 429 with a friendly message); no separate pre-check.
        if (!ALL_FREE) await api.post('/api/subscriptions/usage', { userId: user.id, actionType: 'generation' });
      } catch (err) {
        if (run !== runRef.current) return;
        if (isPlanLimit(err)) {
          stopGeneration();
          backToComposer(prompt, referenceImage);
          goToUpgrade();
          return;
        }
      }
      if (run !== runRef.current) return;

      abortRef.current = new AbortController();

      try {
        const stream = streamSSE(
          '/api/projects/generate',
          {
            prompt,
            userId: user.id,
            userName: user.user_metadata?.full_name || user.email?.split('@')[0],
            framework: 'react',
            referenceImage,
            // What this page can show besides an app: a question before building, an answer in words, notes about the build,
            // and questions answered after the build (the app is built at once with the recommended default).
            capabilities: [...ASK_CAPABILITIES, ...OPEN_QUESTION_CAPABILITIES, ...COLLAB_CAPABILITIES, SELF_TEST_CAPABILITY],
            // Optional language fields (browser language, site language); an older backend ignores them.
            ...browserRequestLocale(),
            // Language-first flag only: chip / edited-chip / typed and the chip id. Nothing is added with the flag off.
            ...promptSourceFields(prompt, chipRef.current, LANGUAGE_FIRST, armRef.current),
            // Funnel marker for the server log: set when the build started without the person pressing Build (landing prompt).
            ...(opts?.auto ? { autoStart: true, entry: opts.entry ?? 'landing_prompt' } : {}),
            // The outline the person confirmed, exactly as the API signed it; the API ignores it without a matching signature.
            ...(opts?.plan?.edited
              ? { approvedPlan: { summary: opts.plan.summary, features: opts.plan.features, style: opts.plan.style }, planEdited: true }
              : opts?.plan?.token
                ? { plan: { summary: opts.plan.summary, features: opts.plan.features, style: opts.plan.style }, planToken: opts.plan.token }
                : {}),
            // Slides mode and the attached document: only sent when picked (the API steps aside for both while they are off).
            ...(outputRef.current === 'slides' && { outputType: 'slides' }),
            ...(docRef.current && { sourceDoc: docRef.current }),
            // Dashboard mode: the spreadsheet, parsed by the API (only sent when picked; the API ignores it while the mode is off)
            ...(outputRef.current === 'dashboard' && dataRef.current && { outputType: 'dashboard', dataFile: dataRef.current }),
            // The backend defaults to an async queued+poll flow (the mobile app's model); this client only understands the
            // held-open SSE stream, which the backend still proxies when asked. Without this, generate silently returns to
            // idle after a single "queued" event with no progress and no error.
            stream: true,
          },
          abortRef.current.signal
        );

        // The backend creates the project row when the build is queued and fills it in when the build finishes.
        let queuedProjectId: string | null = null;
        let answered = false;

        for await (const event of stream) {
          if (run !== runRef.current) return;
          if (event.type === 'queued') {
            queuedProjectId = event.projectId || null;
            useGenerationStore.getState().setQueued();
          } else if (event.type === 'status') {
            updateProgress({
              stage: event.stage,
              stageText: event.stageText,
              phase: event.phase,
              message: event.message,
              detail: event.detail,
              progressPercent: event.progressPercent,
              progressEndPct: event.progressEndPct,
              phaseDurationSeconds: event.phaseDurationSeconds,
              estimatedSecondsRemaining: event.estimatedSecondsRemaining,
            });
            const line = (event.message || '').trim();
            if (line) setBuildLog((log) => (log[log.length - 1] === line ? log : [...log, line].slice(-8)));
          } else if (event.type === 'question') {
            const question = parseQuestion(event.question);
            if (!question) continue;
            showQuestion(event.projectId, question);
            return; // the finally below ends the progress state
          } else if (event.type === 'reply') {
            // Answered in words: nothing was built, nothing was counted, and the server keeps no project for it.
            const words = readReply(event.reply);
            if (!words) continue;
            answered = true;
            stopGeneration();
            setReply(words);
            setStage('answered');
          } else if (event.type === 'result' && event.success) {
            if (event.outputType === 'slides') setDeck(true);
            if (event.outputType === 'dashboard') setDash(true);
            setResult({
              bundle: event.bundle,
              bundleSize: event.bundleSize,
              generationTime: event.generationTime,
              generationId: event.generationId,
            });
            setBuildNotes(readNotes(event.notes));
            setSelfTest(readSelfTest(event.selfTest));
            const nextSteps = readNextSteps(event.nextSteps);
            setBuildFollowUp(nextSteps.length ? { key: `build-${run}-${Date.now()}`, nextSteps, summary: readSummary(event.summary) } : null);
            setOpenQs(parseOpenQuestions(event.openQuestions));

            await showBundle(event.bundle, () => run === runRef.current);
            if (run !== runRef.current) return;

            // The backend already saved this build to its own project row (reported on the stream), so use that row and do
            // not POST /save, which always inserts a second one. Only an older backend or a failed placeholder insert
            // sends no id; then save from here so the app still lands in Apps and can be tweaked and published.
            const savePlan = planSaveAfterBuild({ resultProjectId: event.projectId, queuedProjectId });
            if (savePlan.kind === 'server') {
              setSavedProjectId(savePlan.projectId);
            } else {
              const title = prompt.length > 60 ? prompt.substring(0, 60).trim() + '...' : prompt;
              try {
                const saveData = await api.post<SaveProjectResponse>('/api/projects/save', {
                  title,
                  description: prompt,
                  bundle: event.bundle,
                  creatorId: user.id,
                  creatorName: user.user_metadata?.full_name || user.email?.split('@')[0] || 'Anonymous',
                  initialPrompt: prompt,
                  ...browserRequestLocale(),
                });
                if (run === runRef.current) setSavedProjectId(saveData.projectId);
              } catch (err) {
                console.error('Save failed:', err);
                if (run === runRef.current) setSaveError(err instanceof Error ? err.message : t('create.ready.saveFailedGeneric'));
              }
            }
          } else if (event.type === 'error') {
            setError(event.error, event.systemBusy);
            setFailure({ message: event.error, busy: !!event.systemBusy });
            trackFailure('build', event.systemBusy ? 'worker_busy' : 'error');
            setBuildFinishedAt(Date.now());
            setStage('failed');
          }
        }
        // The stream ended without a result or an error: say so instead of spinning forever.
        if (!answered && run === runRef.current && useGenerationStore.getState().bundle === null && !useGenerationStore.getState().error) {
          setFailure({ message: t('create.build.endedEarly'), busy: false });
          trackFailure('build', 'ended_early');
          setBuildFinishedAt(Date.now());
          setStage('failed');
        }
      } catch (err) {
        if ((err as Error).name === 'AbortError' || run !== runRef.current) return;
        if (isPlanLimit(err)) {
          backToComposer(prompt, referenceImage);
          goToUpgrade();
          return;
        }
        const errCode = (err as { code?: unknown })?.code, errStatus = (err as { status?: unknown })?.status;
        const docKey = dataErrorKey(errCode) ?? sourceErrorKey(errCode)
          ?? (errStatus === 413 && dataRef.current ? 'dataDash.file.errors.tooLarge' : errStatus === 413 && docRef.current ? 'slides.doc.errors.tooLarge' : null);
        const message = docKey ? t(docKey) : err instanceof Error ? err.message : t('create.build.failedGeneric');
        setError(message);
        setFailure({ message, busy: false });
        trackFailure('build', 'error');
        setBuildFinishedAt(Date.now());
        setStage('failed');
      } finally {
        if (run === runRef.current) stopGeneration();
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [user, startGeneration, updateProgress, setResult, setError, stopGeneration, setExtractedFiles, setBundle, setPreviewHtml, t]
  );

  /** Send: show the prompt in the thread, ask for a short plan, and fall back to building directly if planning is unavailable. */
  function handleSubmit(prompt: string, referenceImage?: string, chip?: ChipPick | null, extras?: ComposerExtras) {
    setEarlier([]);
    return startFlow(prompt, referenceImage, { auto: false, chip, extras });
  }

  /** The next message after an answer in words: the exchange stays on screen and the new message starts its own build. */
  function handleReply() {
    const text = replyText.trim();
    if (!text || !reply) return;
    setEarlier((list) => [...list, { prompt: chatPrompt, image: chatImage, reply }]);
    setReplyText('');
    void startFlow(text, chatImage, { auto: false, extras: { outputType: outputRef.current, sourceDoc: docRef.current, dataFile: dataRef.current } }); // a picture attached to the first message goes with the follow-up, and is shown there
  }

  /** `auto`: the prompt came from the landing page, so build straight away. Otherwise a short prompt without an image also skips the plan step. */
  async function startFlow(prompt: string, referenceImage: string | undefined, { auto, entry, chip, arm, extras }: { auto: boolean; entry?: 'screenshot'; chip?: ChipPick | null; arm?: LandingArm | null; extras?: ComposerExtras }) {
    if (!user) return;
    const run = ++runRef.current;
    outputRef.current = extras?.outputType === 'slides' ? 'slides' : extras?.outputType === 'dashboard' && extras.dataFile ? 'dashboard' : 'app';
    docRef.current = extras?.sourceDoc;
    dataRef.current = outputRef.current === 'dashboard' ? extras?.dataFile : undefined;
    const slides = outputRef.current === 'slides';
    const dashboard = outputRef.current === 'dashboard';
    setDeck(slides);
    setDash(dashboard);
    chipRef.current = LANGUAGE_FIRST ? chip ?? null : null;
    armRef.current = LANGUAGE_FIRST ? arm ?? null : null;
    useProjectStore.getState().reset();
    reset();
    setChatPrompt(prompt);
    setChatImage(referenceImage);
    setPlan(null); setEditingPlan(false);
    setAsked(null);
    setReply(null);
    setBuildNotes(null);
    setSelfTest(null);
    setBuildFollowUp(null);
    setOpenQs([]);
    setTweaks([]);
    setPublishedUrl(null);
    setPreviewOpen(false);

    // a deck always gets its slide outline first; a dashboard never gets an app outline (its charts come from the data)
    if (dashboard || (!slides && (auto || !shouldAskForPlan(prompt, !!referenceImage)))) {
      void beginBuild(prompt, referenceImage, { auto, entry });
      return;
    }
    setStage('planning');

    let nextPlan: BuildPlan | null = null;
    try {
      const res = await Promise.race([
        api.post<{ success?: boolean; plan?: unknown; planToken?: unknown }>('/api/projects/plan', { prompt, userId: user.id, ...(slides && { outputType: 'slides' }) }),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), PLAN_TIMEOUT_MS)),
      ]);
      nextPlan = res ? normalizePlan(res.plan) : null;
      if (nextPlan && res && typeof res.planToken === 'string') nextPlan.token = res.planToken;
    } catch {
      nextPlan = null; // planning is optional
    }
    if (run !== runRef.current) return;
    if (nextPlan) {
      setPlan(nextPlan);
      setStage('planReady');
    } else {
      beginBuild(prompt, referenceImage);
    }
  }

  function handleCancel() {
    backToComposer(chatPrompt, chatImage);
  }

  function handleNewApp() {
    runRef.current++;
    abortRef.current?.abort();
    reset();
    useProjectStore.getState().reset();
    setStage('idle');
    setChatPrompt('');
    setChatImage(undefined);
    setPlan(null); setEditingPlan(false);
    setFailure(null);
    setAsked(null);
    setTweaks([]);
    setTweakText('');
    setIsTweaking(false);
    setSavedProjectId(null);
    setSaveError(null);
    setFeedback(null);
    setPreviewOpen(false);
    setPublishedUrl(null);
    setBuildLog([]);
    setReply(null);
    setReplyText('');
    setEarlier([]);
    setBuildNotes(null);
    setSelfTest(null);
    setBuildFollowUp(null);
    setOpenQs([]);
    chipRef.current = null;
    armRef.current = null;
    outputRef.current = 'app';
    docRef.current = undefined;
    dataRef.current = undefined;
    setDeck(false);
    setDash(false);
    setDraft((d) => ({ prompt: '', focus: true, key: d.key + 1 }));
  }

  const refreshVersions = useCallback((projectId: string) => {
    api
      .get<VersionsResponse>(`/api/projects/${projectId}/versions?limit=50`)
      .then((v) => useProjectStore.getState().setVersions(v.versions))
      .catch(() => {});
  }, []);

  /** The change typed in the box, or "Fix this" on errors the preview reported, or a next-step chip (`chip`: its words and how they got here). */
  async function handleTweak(errors?: PreviewError[], chip?: { text: string; via: string }, open?: { questionId: string; option?: string; text?: string; label: string }) {
    const desc = open ? open.label : errors ? t('create.preview.error.request', { error: shortError(errors[0]) }) : chip ? chip.text.trim() : tweakText.trim();
    if (!desc || !user || !savedProjectId || isTweaking) return;
    const projectId = savedProjectId;
    const run = runRef.current;
    const turnId = `t-${Date.now()}`;
    if (!errors && !chip && !open) setTweakText(''); // a fix, a chip or an answer leaves what is being typed alone
    if (open) setOpenQs((list) => withStatus(list, open.questionId, 'changing'));
    setTweaks((list) => [...list, { id: turnId, text: desc, done: null }]);
    setIsTweaking(true);
    startGeneration();
    keepChange(projectId, desc); // until its end is seen: a reload during it is followed up on the app's page
    abortRef.current = new AbortController();

    const finish = (done: boolean, extra: Partial<TweakTurn> = {}) => {
      clearChange(projectId);
      setTweaks((list) => list.map((turn) => (turn.id === turnId ? { ...turn, ...extra, done } : turn)));
      // An answer that did not get in is open again (the server re-opens it too).
      if (open && !done) setOpenQs((list) => withStatus(list, open.questionId, 'open'));
    };

    try {
      const stream = streamSSE(
        `/api/projects/${projectId}/tweak`,
        {
          userId: user.id,
          tweakDescription: desc,
          capabilities: COLLAB_CAPABILITIES,
          ...(errors && { runtimeErrors: errors }),
          ...(chip && { via: chip.via }),
          // The server writes the change from the question's own rule; it is not counted as a change.
          ...(open && { via: 'open_question', openAnswer: { questionId: open.questionId, ...(open.option ? { option: open.option } : { text: open.text }) } }),
        },
        abortRef.current.signal
      );
      for await (const event of stream) {
        if (run !== runRef.current) return;
        if (event.type === 'status') {
          updateProgress({
            stage: event.stage,
            stageText: event.stageText,
            phase: event.phase,
            message: event.message,
            detail: event.detail,
            progressPercent: event.progressPercent,
            progressEndPct: event.progressEndPct,
            phaseDurationSeconds: event.phaseDurationSeconds,
            estimatedSecondsRemaining: event.estimatedSecondsRemaining,
          });
        } else if (event.type === 'result' && event.success) {
          setResult({ bundle: event.bundle, bundleSize: event.bundleSize, generationTime: event.generationTime });
          try {
            const files = await extractBundle(event.bundle);
            setExtractedFiles(files, buildFileTree(files));
            setBundle(event.bundle);
            setPreviewHtml(createPreviewHtml(files));
          } catch (extractErr) {
            console.error('Bundle extraction failed:', extractErr);
            setBundle(event.bundle);
          }
          if (event.commitSha) useProjectStore.getState().setActiveVersion(event.commitSha);
          refreshVersions(projectId);
          finish(true, { notes: readNotes(event.notes), nextSteps: readNextSteps(event.nextSteps), summary: readSummary(event.summary) });
          if (Array.isArray(event.openQuestions)) setOpenQs(parseOpenQuestions(event.openQuestions));
          else if (open) setOpenQs((list) => withStatus(list, open.questionId, 'answered'));
        } else if (event.type === 'reply') {
          // A question about the app: answered in words, nothing changed.
          const words = readReply(event.reply);
          if (words) finish(true, { reply: words });
        } else if (event.type === 'error') {
          setError(event.error, event.systemBusy);
          trackFailure('tweak', event.systemBusy ? 'worker_busy' : 'error');
          finish(false, { error: event.error, busy: !!event.systemBusy });
        }
      }
    } catch (err) {
      if ((err as Error).name === 'AbortError' || run !== runRef.current) return;
      if (isPlanLimit(err)) {
        // Drop the turn and keep the text, then go to the Upgrade screen.
        clearChange(projectId);
        setTweaks((list) => list.filter((turn) => turn.id !== turnId));
        if (!errors && !chip && !open) setTweakText(desc);
        goToUpgrade();
        return;
      }
      const message = err instanceof Error ? err.message : t('create.tweak.failedGeneric');
      setError(message);
      // a dropped connection (TypeError) may be a change still building: it stays remembered
      if (err instanceof TypeError) setTweaks((list) => list.map((turn) => (turn.id === turnId ? { ...turn, done: false, error: message } : turn)));
      else { trackFailure('tweak', 'error'); finish(false, { error: message }); }
    } finally {
      if (run === runRef.current) {
        stopGeneration();
        setIsTweaking(false);
        // A turn still marked as running here means the stream closed without a result.
        setTweaks((list) => list.map((turn) => (turn.id === turnId && turn.done === null ? { ...turn, done: false } : turn)));
        if (open) setOpenQs((list) => list.map((q) => (q.id === open.questionId && q.status === 'changing' ? { ...q, status: 'open' } : q)));
      }
    }
  }

  /** An answer to an open question: the recommended one keeps the app as it is; another one is a follow-up change. */
  async function answerOpen(q: OpenQuestion, a: { option: string } | { text: string }) {
    if (!user || !savedProjectId || isTweaking) return;
    const plan = answerPlan(q, a);
    if (!plan) return;
    if ('change' in plan) return handleTweak(undefined, undefined, plan.change);
    setOpenQs((list) => withStatus(list, q.id, 'kept'));
    try {
      const res = await api.post<{ questions?: unknown }>(`/api/projects/${encodeURIComponent(savedProjectId)}/open-questions/${encodeURIComponent(q.id)}/keep`, { userId: user.id });
      if (Array.isArray(res?.questions)) setOpenQs(parseOpenQuestions(res.questions));
    } catch {
      setOpenQs((list) => withStatus(list, q.id, 'open'));
      setError(t('create.open.failed'));
    }
  }

  const handleLoadVersion = useCallback(
    async (sha: string) => {
      if (!user || !savedProjectId) return;
      const store = useProjectStore.getState();
      store.setReverting(true);
      try {
        const result = await api.post<RevertResponse>(`/api/projects/${savedProjectId}/revert/${sha}`, { userId: user.id });
        const files = await extractBundle(result.bundle);
        store.setExtractedFiles(files, buildFileTree(files));
        store.setBundle(result.bundle);
        store.setPreviewHtml(createPreviewHtml(files));
        store.setActiveVersion(sha);
      } catch (err) {
        console.error('Failed to load version:', err);
      } finally {
        useProjectStore.getState().setReverting(false);
      }
    },
    [user, savedProjectId]
  );

  /** The build server's English line for a deck, in the page's language; any other message as it came. */
  function shownError(message: string) {
    const key = slidesErrorKey(message) ?? dashErrorKey(message);
    return key ? t(key) : message;
  }

  function focusTweak() {
    tweakInputRef.current?.focus();
  }

  // ---------- empty state ----------
  if (stage === 'idle') {
    return (
      <div className="min-h-full px-4 py-10 sm:px-8 sm:py-16 lg:py-[12vh]">
        <div className="mx-auto w-full max-w-[720px]">
          <PromptInput
            key={draft.key}
            onSubmit={handleSubmit}
            isGenerating={isGenerating}
            initialPrompt={draft.prompt}
            initialImage={draft.image}
            initialChip={draft.chip}
            autoFocus={draft.focus}
            modes={modes}
            initialOutputType={draft.outputType}
            initialDoc={draft.doc}
            initialDataFile={draft.dataFile}
          />
        </div>
      </div>
    );
  }

  // ---------- thread ----------
  const hasPreview = !!previewHtml;
  const showPanel = isDesktop && previewOpen && hasPreview;
  const showSheet = !isDesktop && previewOpen && hasPreview;
  const canAct = !!savedProjectId;
  const fixErrors = (errors: PreviewError[]) => {
    if (!isDesktop) setPreviewOpen(false); // back to the conversation, where the fix runs
    handleTweak(errors);
  };
  const fixDisabled = !canAct || isTweaking || isReverting;
  const sendChip = (text: string, via: string) => handleTweak(undefined, { text, via });
  const versionsMenu =
    versions.length > 0 ? (
      <VersionsPopover
        versions={versions}
        activeVersionSha={activeVersionSha}
        isReverting={isReverting}
        disabled={isTweaking}
        onLoad={handleLoadVersion}
        projectId={savedProjectId ?? undefined}
      />
    ) : null;

  return (
    <div className="flex h-full min-h-0">
      <section
        className={`flex min-h-0 min-w-0 flex-col ${showPanel ? 'w-[420px] shrink-0 border-r border-border xl:w-[480px]' : 'flex-1'}`}
        aria-label={t('create.thread.label')}
      >
        <div className="min-h-0 flex-1 overflow-auto">
          <div className="mx-auto w-full max-w-[680px] space-y-6 px-4 py-6 sm:px-6">
            {earlier.map((x, i) => (
              <div key={i} className="space-y-6">
                <UserMessage text={x.prompt} image={x.image} />
                <AssistantTurn>
                  <Reply text={x.reply} />
                </AssistantTurn>
              </div>
            ))}

            <UserMessage text={chatPrompt} image={chatImage} />

            {stage === 'planning' && (
              <AssistantTurn>
                <WorkingLine text={t('create.plan.thinking')} />
                {/* the "just build" path: no waiting for the plan (beginBuild starts a new run, so a late plan is ignored) */}
                <button type="button" onClick={() => void beginBuild(chatPrompt, chatImage)} className={`${quietButton} mt-2`}>
                  {t('parity.plan.justBuild')}
                </button>
              </AssistantTurn>
            )}

            {plan && (
              <AssistantTurn>
                <p className="font-medium text-foreground">{deck ? t('slides.outlineTitle') : t('create.plan.title')}</p>
                {!editingPlan && plan.summary && <p className="mt-1.5 max-w-[65ch] text-foreground">{plan.summary}</p>}
                {!editingPlan && plan.features.length > 0 && (
                  <ul className="mt-3 space-y-1.5">
                    {plan.features.map((f, i) => (
                      <li key={i} className="flex gap-2.5 text-foreground">
                        <span className="mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full bg-accent-hover" aria-hidden />
                        <span>{f}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {!editingPlan && plan.style && <p className="mt-3 text-sm text-muted">{t('create.plan.style', { style: plan.style })}</p>}
                {stage === 'planReady' && editingPlan && (
                  <PlanEditor
                    plan={plan}
                    onCancel={() => setEditingPlan(false)}
                    onBuild={(p) => {
                      setEditingPlan(false);
                      const changed = !samePlan(p, plan);
                      const next: BuildPlan = changed ? { ...p, edited: true } : plan;
                      setPlan(next);
                      void beginBuild(chatPrompt, chatImage, { plan: next });
                    }}
                  />
                )}
                {stage === 'planReady' && !editingPlan && (
                  <div className="mt-4 flex flex-wrap gap-2">
                    <button type="button" onClick={() => beginBuild(chatPrompt, chatImage, { plan })} className={primaryButton}>
                      {deck ? t('slides.build') : t('create.plan.build')}
                    </button>
                    <button type="button" onClick={() => setEditingPlan(true)} className={secondaryButton}>
                      {t('parity.plan.editPlan')}
                    </button>
                    <button type="button" onClick={() => backToComposer(chatPrompt, chatImage)} className={secondaryButton}>
                      {t('create.plan.edit')}
                    </button>
                  </div>
                )}
              </AssistantTurn>
            )}

            {stage === 'question' && asked && (
              <AssistantTurn>
                <AskCard key={`${asked.projectId}-${asked.question.round}`} question={asked.question} busy={answering} error={answerError} onAnswer={answerQuestion} />
                <div className="mt-4 flex flex-wrap gap-2">
                  <button type="button" onClick={() => backToComposer(chatPrompt, chatImage)} className={quietButton}>
                    {t('create.plan.edit')}
                  </button>
                  <button type="button" onClick={handleNewApp} className={quietButton}>
                    {t('create.ready.newApp')}
                  </button>
                </div>
              </AssistantTurn>
            )}

            {(stage === 'building' || stage === 'ready' || stage === 'failed') && (
              <AssistantTurn>
                <GenerationProgress
                  stage={stage === 'building' ? 'building' : stage === 'ready' ? 'ready' : 'failed'}
                  startedAt={buildStartedAt}
                  finishedAt={buildFinishedAt}
                />
                <NotifyWhenDone stage={stage === 'building' ? 'building' : stage === 'ready' ? 'ready' : 'failed'} />
              </AssistantTurn>
            )}

            {stage === 'answered' && reply && (
              <AssistantTurn>
                <div aria-live="polite">
                  <Reply text={reply} />
                </div>
                <button type="button" onClick={handleNewApp} className={`${quietButton} -ml-2.5 mt-2`}>
                  {t('create.build.newApp')}
                </button>
              </AssistantTurn>
            )}

            {stage === 'failed' && failure && (
              <AssistantTurn>
                {failure.busy ? (
                  <>
                    <p className="font-medium text-foreground">{t('create.build.busyTitle')}</p>
                    <p className="mt-1 max-w-[65ch] text-muted">{ALL_FREE ? t('create.build.busyBodyFree') : t('create.build.busyBody')}</p>
                    <div className="mt-4 flex flex-wrap gap-2">
                      <button type="button" onClick={() => beginBuild(chatPrompt, chatImage, { plan })} className={primaryButton}>
                        {t('create.build.tryAgain')}
                      </button>
                      {!ALL_FREE && (
                        <button type="button" onClick={goToUpgrade} className={secondaryButton}>
                          {t('create.build.seePro')}
                        </button>
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    <p className="max-w-[65ch] text-danger">{shownError(failure.message)}</p>
                    <div className="mt-4 flex flex-wrap gap-2">
                      <button type="button" onClick={() => backToComposer(chatPrompt, chatImage)} className={primaryButton}>
                        {t('create.build.editRetry')}
                      </button>
                      <button type="button" onClick={handleNewApp} className={secondaryButton}>
                        {t('create.build.newApp')}
                      </button>
                    </div>
                  </>
                )}
              </AssistantTurn>
            )}

            {stage === 'ready' && (
              <>
                <div className="rounded-xl border border-border bg-card p-4 sm:p-5">
                  <div className="flex items-center gap-2">
                    <span className="h-2 w-2 rounded-full bg-success" aria-hidden />
                    <p className="font-display text-xl font-semibold text-foreground">{deck ? t('slides.ready.title') : dash ? t('create.build.stage.done') : t('create.ready.title')}</p>
                  </div>
                  <p className="mt-1.5 text-muted">
                    {saveError
                      ? t('create.ready.saveFailed', { error: saveError })
                      : savedProjectId
                        ? hasPreview
                          ? t('create.ready.saved')
                          : t('create.ready.savedNoPreview')
                        : t('create.ready.saving')}
                  </p>
                  {publishedUrl && (
                    <p className="mt-2 text-sm">
                      <span className="text-success">{t('create.ready.published')}</span>{' '}
                      <OwnerAppLink url={publishedUrl} openUrl={ownerHref(publishedUrl, savedProjectId ? visits.apps[savedProjectId] : undefined)} className="break-all text-accent-hover underline-offset-2 hover:underline">
                        {publishedUrl.replace(/^https?:\/\//, '')}
                      </OwnerAppLink>
                    </p>
                  )}

                  {dash && (
                    <DashActions
                      className="mt-4"
                      projectId={savedProjectId}
                      publishedUrl={publishedUrl}
                      onOpenFallback={() => setPreviewOpen(true)}
                      onReplaced={(bundle) => void refreshPreview(bundle)}
                      disabled={isTweaking}
                    />
                  )}

                  {deck && (
                    <DeckActions
                      className="mt-4"
                      projectId={savedProjectId}
                      publishedUrl={publishedUrl}
                      onPresentFallback={() => setPreviewOpen(true)}
                      disabled={isTweaking}
                    />
                  )}

                  {hasPreview && !showPanel ? (
                    <>
                      <button type="button" onClick={() => setPreviewOpen(true)} className={`${primaryButton} mt-4 w-full`}>
                        {t('create.ready.openPreview')}
                      </button>
                      <div className="mt-2 grid grid-cols-2 gap-2">
                        <button type="button" onClick={() => setShowPublish(true)} disabled={!canAct} className={secondaryButton}>
                          {publishedUrl ? t('create.ready.managePublish') : t('create.ready.publish')}
                        </button>
                        <button type="button" onClick={focusTweak} disabled={!canAct} className={secondaryButton}>
                          {t('create.ready.tweak')}
                        </button>
                      </div>
                    </>
                  ) : (
                    // The preview is already beside the thread (or there is none), so Publish leads.
                    <div className="mt-4 grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setShowPublish(true)}
                        disabled={!canAct}
                        className={publishedUrl ? secondaryButton : primaryButton}
                      >
                        {publishedUrl ? t('create.ready.managePublish') : t('create.ready.publish')}
                      </button>
                      <button type="button" onClick={focusTweak} disabled={!canAct} className={secondaryButton}>
                        {t('create.ready.tweak')}
                      </button>
                    </div>
                  )}

                  <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border pt-3">
                    {savedProjectId ? (
                      <div className="flex items-center gap-1">
                        <span className="mr-1 text-sm text-muted">
                          {feedback ? t('create.feedback.thanks') : t('create.feedback.question')}
                        </span>
                        <FeedbackButton
                          active={feedback === 'up'}
                          label={t('create.feedback.good')}
                          onClick={() => sendFeedback('up')}
                          path="M14 9V5a3 3 0 00-3-3l-4 9v11h11.28a2 2 0 002-1.7l1.38-9a2 2 0 00-2-2.3H14z"
                        />
                        <FeedbackButton
                          active={feedback === 'down'}
                          label={t('create.feedback.bad')}
                          onClick={() => sendFeedback('down')}
                          path="M10 15v4a3 3 0 003 3l4-9V2H5.72a2 2 0 00-2 1.7l-1.38 9a2 2 0 002 2.3H10z"
                        />
                      </div>
                    ) : (
                      <span />
                    )}
                    <div className="flex items-center gap-1">
                      {savedProjectId && (
                        <button type="button" onClick={() => router.push(`/project/${savedProjectId}`)} className={quietButton}>
                          {t('create.ready.openApp')}
                        </button>
                      )}
                      {/* a deck or dashboard is not an app: deck wording, or the neutral "Create", instead of "Start a new app" */}
                      <button type="button" onClick={handleNewApp} className={quietButton}>
                        {deck ? t('slides.ready.newDeck') : dash ? t('nav.create') : t('create.ready.newApp')}
                      </button>
                    </div>
                  </div>
                </div>

                {/* What the builder says about this build: what it does, what nobody has checked, a next step. */}
                {(buildNotes || selfTest || (buildFollowUp && tweaks.length === 0)) && (
                  <AssistantTurn>
                    {(buildNotes || selfTest) && <BuildNotesView notes={buildNotes} isChange={false} selfTest={selfTest} />}
                    {/* only the newest set is offered: the first one goes once a change has been asked for */}
                    {buildFollowUp && tweaks.length === 0 && (
                      <NextStepChips setKey={buildFollowUp.key} steps={buildFollowUp.nextSteps} disabled={!canAct || isTweaking || isReverting} onPick={sendChip} />
                    )}
                  </AssistantTurn>
                )}

                {openQs.length > 0 && (
                  <AssistantTurn>
                    <OpenQuestionCards questions={openQs} busy={!canAct || isTweaking || isReverting} onAnswer={answerOpen} />
                  </AssistantTurn>
                )}

                <FirstBuildSurvey projectId={savedProjectId} />

                {tweaks.map((turn, i) => (
                  <div key={turn.id} className="space-y-6">
                    <UserMessage text={turn.text} />
                    <AssistantTurn>
                      {turn.reply ? (
                        <Reply text={turn.reply} />
                      ) : turn.done === null ? (
                        <WorkingLine text={genDetail || genMessage || t('create.tweak.working')} />
                      ) : turn.done ? (
                        <div className="space-y-3">
                          {/* a change that left every file as it was says so in its notes instead of "applied" */}
                          {changedApp(turn) && (
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                              <p className="text-success">
                                {i === tweaks.length - 1 ? t('create.tweak.done') : t('create.tweak.doneVersion', { version: versionAfter(tweaks, i) })}
                              </p>
                              {i === tweaks.length - 1 && hasPreview && !showPanel && (
                                <button type="button" onClick={() => setPreviewOpen(true)} className={quietButton}>
                                  {t('create.tweak.openPreview')}
                                </button>
                              )}
                            </div>
                          )}
                          {turn.notes && <BuildNotesView notes={turn.notes} isChange />}
                          {i === tweaks.length - 1 && turn.nextSteps && turn.nextSteps.length > 0 && (
                            <NextStepChips setKey={`turn-${turn.id}`} steps={turn.nextSteps} disabled={!canAct || isTweaking || isReverting} onPick={sendChip} />
                          )}
                        </div>
                      ) : turn.busy ? (
                        <>
                          <p className="font-medium text-foreground">{t('create.build.busyTitle')}</p>
                          <p className="mt-1 max-w-[65ch] text-muted">{ALL_FREE ? t('create.build.busyBodyFree') : t('create.build.busyBody')}</p>
                        </>
                      ) : (
                        <p className="max-w-[65ch] text-danger">
                          {turn.error ? (slidesErrorKey(turn.error) ?? dashErrorKey(turn.error) ? t((slidesErrorKey(turn.error) ?? dashErrorKey(turn.error))!) : t('create.tweak.failed', { error: turn.error })) : t('create.tweak.failedGeneric')}
                        </p>
                      )}
                    </AssistantTurn>
                  </div>
                ))}
              </>
            )}
            <div ref={threadEndRef} />
          </div>
        </div>

        {(stage === 'planning' || stage === 'building') && (
          <div className="flex shrink-0 justify-center border-t border-border px-4 py-3">
            <button type="button" onClick={handleCancel} className={secondaryButton}>
              {t('create.build.cancel')}
            </button>
          </div>
        )}

        {stage === 'answered' && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleReply();
            }}
            className="shrink-0 border-t border-border px-4 py-3 sm:px-6"
          >
            <div className="mx-auto flex w-full max-w-[680px] items-end gap-2 rounded-xl border border-border bg-surface p-1.5 pl-3 transition focus-within:border-accent/70">
              <label htmlFor="create-reply" className="sr-only">
                {t('create.answer.hint')}
              </label>
              <textarea
                id="create-reply"
                value={replyText}
                onChange={(e) => setReplyText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    handleReply();
                  }
                }}
                rows={1}
                maxLength={2000}
                placeholder={t('create.answer.hint')}
                className="max-h-32 min-h-10 flex-1 resize-none bg-transparent py-2 text-foreground outline-none placeholder:text-subtle"
              />
              <button
                type="submit"
                disabled={!replyText.trim()}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-accent text-white transition hover:bg-accent-deep disabled:bg-card disabled:text-subtle"
                aria-label={t('common.send')}
                title={t('common.send')}
              >
                <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 19V5m0 0l-7 7m7-7l7 7" />
                </svg>
              </button>
            </div>
          </form>
        )}

        {stage === 'ready' && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleTweak();
            }}
            className="shrink-0 border-t border-border px-4 py-3 sm:px-6"
          >
            <div className="mx-auto flex w-full max-w-[680px] items-end gap-2 rounded-xl border border-border bg-surface p-1.5 pl-3 transition focus-within:border-accent/70">
              <label htmlFor="create-tweak" className="sr-only">
                {t('create.tweak.placeholder')}
              </label>
              <textarea
                id="create-tweak"
                ref={tweakInputRef}
                value={tweakText}
                onChange={(e) => setTweakText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    handleTweak();
                  }
                }}
                rows={1}
                maxLength={2000}
                placeholder={canAct ? t('create.tweak.placeholder') : t('create.tweak.waitForSave')}
                disabled={!canAct || isTweaking || isReverting}
                className="max-h-32 min-h-10 flex-1 resize-none bg-transparent py-2 text-foreground outline-none placeholder:text-subtle disabled:opacity-60"
              />
              <button
                type="submit"
                disabled={!canAct || isTweaking || isReverting || !tweakText.trim()}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-accent text-white transition hover:bg-accent-deep disabled:bg-card disabled:text-subtle"
                aria-label={t('create.tweak.send')}
                title={t('create.tweak.send')}
              >
                {isTweaking ? (
                  <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden />
                ) : (
                  <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 19V5m0 0l-7 7m7-7l7 7" />
                  </svg>
                )}
              </button>
            </div>
          </form>
        )}
      </section>

      {showPanel && (
        <aside className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label={t('create.preview.title')}>
          <PreviewPane onClose={() => setPreviewOpen(false)} actions={versionsMenu} projectId={savedProjectId} reportProjectId={savedProjectId} publishedUrl={publishedUrl} onFixErrors={fixErrors} fixDisabled={fixDisabled} />
        </aside>
      )}

      {showSheet && (
        <div className="fixed inset-0 z-[60] flex flex-col bg-background" role="dialog" aria-modal="true" aria-label={t('create.preview.title')}>
          <PreviewPane onClose={() => setPreviewOpen(false)} actions={versionsMenu} projectId={savedProjectId} reportProjectId={savedProjectId} publishedUrl={publishedUrl} onFixErrors={fixErrors} fixDisabled={fixDisabled} />
        </div>
      )}

      {showPublish && user && savedProjectId && (
        <PublishDialog
          projectId={savedProjectId}
          userId={user.id}
          subscriptionTier={effectiveTier(subscription?.tier)}
          onClose={() => setShowPublish(false)}
          onPublished={(url) => setPublishedUrl(url || null)}
          onSecurityFix={isTweaking ? undefined : (words) => { void handleTweak(undefined, { text: words, via: 'security_fix' }); }}
        />
      )}
    </div>
  );
}

const readProgress = (projectId: string, userId: string) =>
  api.get<ProgressAnswer>(`/api/projects/${encodeURIComponent(projectId)}/progress?ask=1&userId=${encodeURIComponent(userId)}`);

const primaryButton =
  'inline-flex min-h-10 items-center justify-center rounded-lg bg-accent px-4 font-semibold text-white transition hover:bg-accent-deep disabled:cursor-not-allowed disabled:opacity-50';
const secondaryButton =
  'inline-flex min-h-10 items-center justify-center rounded-lg border border-border px-4 font-medium text-foreground transition hover:bg-surface disabled:cursor-not-allowed disabled:opacity-50';
const quietButton =
  'inline-flex min-h-10 items-center rounded-lg px-2.5 text-sm font-medium text-accent-hover transition hover:bg-surface';

/** An answer in words, in the language of the message. */
function Reply({ text }: { text: string }) {
  return (
    <p dir="auto" className="max-w-[65ch] whitespace-pre-wrap break-words text-foreground">
      {text}
    </p>
  );
}

function UserMessage({ text, image }: { text: string; image?: string }) {
  return (
    <div className="flex flex-col items-end gap-2">
      {image && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={`data:image/png;base64,${image}`} alt="" className="h-24 w-auto max-w-[60%] rounded-xl border border-border object-cover" />
      )}
      <p className="w-fit max-w-[85%] whitespace-pre-wrap break-words rounded-xl rounded-tr-sm bg-surface px-4 py-2.5 text-foreground">
        {text}
      </p>
    </div>
  );
}

function AssistantTurn({ children }: { children: ReactNode }) {
  return (
    <div className="flex gap-3">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/favicon-32x32.png" alt="" className="mt-0.5 h-7 w-7 shrink-0 rounded-full" />
      <div className="min-w-0 flex-1 pt-0.5">{children}</div>
    </div>
  );
}

function WorkingLine({ text }: { text: string }) {
  return (
    <p className="flex items-center gap-2.5 text-foreground" aria-live="polite">
      <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-accent border-t-transparent" aria-hidden />
      {text}
    </p>
  );
}

function FeedbackButton({ active, label, onClick, path }: { active: boolean; label: string; onClick: () => void; path: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      aria-label={label}
      title={label}
      className={`flex h-10 w-10 items-center justify-center rounded-lg transition ${active ? 'bg-accent/15 text-accent-hover' : 'text-muted hover:bg-surface hover:text-foreground'}`}
    >
      <svg className="h-4 w-4" fill={active ? 'currentColor' : 'none'} stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d={path} />
      </svg>
    </button>
  );
}
