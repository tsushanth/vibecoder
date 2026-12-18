/**
 * The real stages of a build, as the build server reports them (the stream's `stage` field, or `stage` from
 * GET /api/projects/{id}/progress). Nothing here is timed: a step moves only when the build does.
 *
 * - queued: the project exists, the build server has not started on it
 * - generating: a model is writing the app
 * - checking: automated checks are running on a draft
 * - repairing: a model call after a check (fixing what it found)
 * - working: the build is running but no stage was reported (an older server): no step is shown, only that it works
 */
export type BuildStage = 'queued' | 'generating' | 'checking' | 'repairing' | 'working';

const KNOWN: readonly BuildStage[] = ['queued', 'generating', 'checking', 'repairing'];

/** A stage from the server; anything missing or unknown is "working" (never a made-up step). */
export function readStage(raw: unknown): BuildStage {
  return typeof raw === 'string' && (KNOWN as readonly string[]).includes(raw) ? (raw as BuildStage) : 'working';
}

export type StepKey = 'queued' | 'generating' | 'checking' | 'repairing' | 'done';
export type StepState = 'done' | 'active' | 'stopped' | 'todo';
export interface Step {
  key: StepKey;
  state: StepState;
}

/**
 * The steps to show. A repair step appears only once a repair has happened; after it, a new check is shown on the repair step
 * (it is checking the fix). With no known stage there are no steps at all, whatever the outcome.
 */
export function buildSteps(stage: BuildStage, { repaired = false, outcome = 'building' }: { repaired?: boolean; outcome?: 'building' | 'ready' | 'failed' } = {}): Step[] {
  if (stage === 'working') return [];
  const keys: StepKey[] = ['queued', 'generating', 'checking', ...(repaired || stage === 'repairing' ? (['repairing'] as StepKey[]) : []), 'done'];
  let current: StepKey = stage;
  if (current === 'checking' && repaired) current = 'repairing';
  const at = keys.indexOf(current);
  // finished: the steps it went through, then done (a build that was never checked does not show a check)
  if (outcome === 'ready') return [...keys.slice(0, at + 1), 'done' as StepKey].map((key) => ({ key, state: 'done' }));
  return keys.map((key, i) => ({
    key,
    state: i < at ? 'done' : i === at ? (outcome === 'failed' ? 'stopped' : 'active') : 'todo',
  }));
}

/**
 * This app's own line for the stage it is in ("Setting up the menu and the WhatsApp order…"), written by the build server in the
 * request's language (stageText on a status event or the progress route). Only shown while that stage lasts; null when absent, so
 * the translated step names are all there is (older servers, the switch off, or the line not written yet).
 */
export function readStageText(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!/[\p{L}\p{N}]/u.test(s)) return null;
  const chars = Array.from(s);
  return chars.length <= 120 ? s : `${chars.slice(0, 119).join('')}…`;
}
