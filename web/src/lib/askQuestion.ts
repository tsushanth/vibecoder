/** "Ask, then build": the question a build can come back with, and following the build after the person answers. */

export interface AskOption {
  label: string;
  result: string;
}

export interface BuildQuestion {
  question: string;
  options: AskOption[];
  round: number;
}

/** Tells the API this client can show a question (body `capabilities`, and `ask=1` on reads). */
export const ASK_CAPABILITIES = ['ask'];
export const ANSWER_MAX_CHARS = 1000;

/** A usable question from an event or a progress answer, else null. */
export function parseQuestion(raw: unknown): BuildQuestion | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const question = typeof r.question === 'string' ? r.question.trim() : '';
  const options = (Array.isArray(r.options) ? r.options : [])
    .map((o) => ({ label: typeof o?.label === 'string' ? o.label.trim() : '', result: typeof o?.result === 'string' ? o.result.trim() : '' }))
    .filter((o) => o.label)
    .slice(0, 4);
  if (!question || options.length < 2) return null;
  return { question, options, round: typeof r.round === 'number' ? r.round : 1 };
}

export interface ProgressAnswer {
  status?: string;
  /** The real stage and this app's own line for it (lib/buildStage.ts). */
  stage?: string;
  stageText?: string;
  detail?: string;
  percent?: number;
  phase?: string;
  error?: string;
  question?: unknown;
}

export type BuildEnd = { kind: 'ready' } | { kind: 'question'; question: BuildQuestion } | { kind: 'failed'; error?: string } | { kind: 'stopped' } | { kind: 'timeout' };

/**
 * Polls a build until it is ready, asks again or fails. A read that fails is tried again; `stopped` means the person left.
 */
export async function followBuild({ read, onProgress, stopped, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)), pollMs = 2000, maxPolls = 360 }: {
  read: () => Promise<ProgressAnswer>;
  onProgress?: (p: ProgressAnswer) => void;
  stopped: () => boolean;
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
  maxPolls?: number;
}): Promise<BuildEnd> {
  for (let i = 0; i < maxPolls; i++) {
    await sleep(pollMs);
    if (stopped()) return { kind: 'stopped' };
    let p: ProgressAnswer;
    try {
      p = await read();
    } catch {
      continue;
    }
    if (stopped()) return { kind: 'stopped' };
    if (p.status === 'ready') return { kind: 'ready' };
    if (p.status === 'failed') return { kind: 'failed', error: p.error };
    const question = p.status === 'question' ? parseQuestion(p.question) : null;
    if (question) return { kind: 'question', question };
    onProgress?.(p);
  }
  return { kind: 'timeout' };
}
