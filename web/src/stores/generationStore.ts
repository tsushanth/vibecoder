import { create } from 'zustand';
import { readStage, readStageText, type BuildStage } from '@/lib/buildStage';

interface GenerationState {
  isGenerating: boolean;
  /** The build's real stage (lib/buildStage.ts); "working" until the server names one. */
  stage: BuildStage;
  /** A repair has happened in this build (the repair step stays visible). */
  repaired: boolean;
  /** This app's own line for the current stage, in the request's language (lib/buildStage.ts readStageText); null: none yet. */
  stageText: string | null;
  phase: string;
  message: string;
  detail: string;
  progressPercent: number;
  progressEndPct: number;
  phaseDurationSeconds: number;
  estimatedSecondsRemaining: number | null;
  error: string | null;
  systemBusy: boolean;
  bundle: string | null;
  bundleSize: number;
  generationTime: string | null;
  generationId: string | null;

  startGeneration: () => void;
  /** The project exists and waits for the build server. */
  setQueued: () => void;
  updateProgress: (data: {
    stage?: string;
    stageText?: string;
    phase: string;
    message: string;
    detail: string;
    progressPercent: number;
    progressEndPct: number;
    phaseDurationSeconds?: number;
    estimatedSecondsRemaining?: number;
  }) => void;
  setResult: (data: {
    bundle: string;
    bundleSize: number;
    generationTime?: string;
    generationId?: string;
  }) => void;
  setError: (error: string, systemBusy?: boolean) => void;
  stopGeneration: () => void;
  reset: () => void;
}

const initialState = {
  isGenerating: false,
  stage: 'working' as BuildStage,
  repaired: false,
  stageText: null as string | null,
  phase: '',
  message: '',
  detail: '',
  progressPercent: 0,
  progressEndPct: 0,
  phaseDurationSeconds: 0,
  estimatedSecondsRemaining: null as number | null,
  error: null as string | null,
  systemBusy: false,
  bundle: null as string | null,
  bundleSize: 0,
  generationTime: null as string | null,
  generationId: null as string | null,
};

export const useGenerationStore = create<GenerationState>((set) => ({
  ...initialState,

  startGeneration: () =>
    set({
      ...initialState,
      isGenerating: true,
    }),

  setQueued: () => set({ stage: 'queued' }),

  updateProgress: (data) =>
    set((s) => {
      const stage = readStage(data.stage);
      return {
      stage,
      repaired: s.repaired || stage === 'repairing',
      // a line belongs to the stage it came with: a new stage without one goes back to the step names
      stageText: readStageText(data.stageText),
      phase: data.phase,
      message: data.message,
      detail: data.detail,
      progressPercent: data.progressPercent,
      progressEndPct: data.progressEndPct,
      phaseDurationSeconds: data.phaseDurationSeconds ?? 0,
      estimatedSecondsRemaining: data.estimatedSecondsRemaining ?? null,
      };
    }),

  setResult: (data) =>
    set({
      isGenerating: false,
      bundle: data.bundle,
      bundleSize: data.bundleSize,
      generationTime: data.generationTime ?? null,
      generationId: data.generationId ?? null,
      progressPercent: 100,
    }),

  setError: (error, systemBusy = false) =>
    set({
      isGenerating: false,
      error,
      systemBusy,
    }),

  stopGeneration: () => set({ isGenerating: false }),

  reset: () => set(initialState),
}));
