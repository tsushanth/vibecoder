import type { BuildNotes } from '@/lib/collaborator';

export interface SSEStatusEvent {
  type: 'status';
  /** The real stage (queued, generating, checking, repairing) from a build server that reports it; absent from older ones. */
  stage?: string;
  /** This app's own line for the stage, in the request's language (server switch PROGRESS_TEXT_ENABLED); absent otherwise. */
  stageText?: string;
  phase: string;
  message: string;
  detail: string;
  progressPercent: number;
  progressEndPct: number;
  phaseDurationSeconds?: number;
  estimatedSecondsRemaining?: number;
}

/** Sent right after the backend creates the project row for this build. */
export interface SSEQueuedEvent {
  type: 'queued';
  projectId: string;
}

export interface SSEResultEvent {
  type: 'result';
  success: boolean;
  /** The project row the backend already saved this build to. Absent from older backends. */
  projectId?: string | null;
  generationId?: string;
  bundle: string;
  bundleSize: number;
  files?: SSEProjectFile[];
  generationTime?: string;
  quality?: {
    criticalIssues: number;
    warnings: number;
    phasesCompleted: number;
  };
  commitSha?: string;
  tier?: string;
  used?: number;
  limit?: number;
  remaining?: number;
  unlimited?: boolean;
  /** What the builder said about it. Only sent to a client that asked for notes. */
  notes?: BuildNotes;
  /** Up to three ideas for the next change (read with readNextSteps) and a one-line summary. Only sent to a client that asked. */
  nextSteps?: unknown;
  /** Questions the build answered with a recommended default (shown after the build; parse with parseOpenQuestions). */
  openQuestions?: unknown;
  /** What the build server tried on a new app (read with readSelfTest). Only sent to a client that listed "selfTest". */
  selfTest?: unknown;
  summary?: unknown;
  /** 'slides' when the build made a slide deck (Slides mode). */
  outputType?: string;
}

/** A greeting or a question answered in words: nothing was built or changed. Only sent to a client that asked for answers. */
export interface SSEReplyEvent {
  type: 'reply';
  success?: boolean;
  reply: string;
}

export interface SSEErrorEvent {
  type: 'error';
  error: string;
  quotaExhausted?: boolean;
  resetTime?: string;
  systemBusy?: boolean;
}

export interface SSEProjectFile {
  name: string;
  path: string;
  size: number;
  type: string;
}

/** The build came back as a question instead of an app (lib/askQuestion.ts). */
export interface SSEQuestionEvent {
  type: 'question';
  projectId: string;
  question: unknown;
}

export type SSEEvent = SSEQueuedEvent | SSEStatusEvent | SSEResultEvent | SSEReplyEvent | SSEErrorEvent | SSEQuestionEvent;
