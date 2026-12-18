// Autopilot card (GET/PUT /api/projects/:id/autopilot, docs/AUTOPILOT.md). Pure helpers so node can test them: parsing the server's
// answer defensively and deciding which result line the card shows. The server never claims an effect below 20 visitors a week.

export const GOALS = ['visitors', 'signups', 'returning'] as const;
export type Goal = (typeof GOALS)[number];
export const STATUSES = ['proposed', 'making', 'made', 'skipped', 'expired', 'failed', 'reverted', 'measured'] as const;
export type ProposalStatus = (typeof STATUSES)[number];
export type Verdict = 'too_few' | 'early' | 'clear';

export type Proposal = {
  id: string;
  goal: Goal;
  status: ProposalStatus;
  changeText: string;
  reason: string;
  risk: 'copy' | 'layout' | 'feature';
  createdAt: string;
  madeAt: string | null;
  revertedAt: string | null;
  expiresAt: string | null;
  measureOn: string | null;
  before: number | null;
  beforeVisitors: number | null;
  after: number | null;
  afterVisitors: number | null;
  verdict: Verdict | null;
  changePercent: number | null;
  manualChange: boolean;
  canUndo: boolean;
  errorCode: string | null;
};

export type AutopilotStatus =
  | { available: false }
  | {
      available: true;
      enabled: boolean;
      goal: Goal;
      goals: Goal[];
      published: boolean;
      needsPro: boolean;
      now: Record<Goal, number>;
      current: Proposal | null;
      history: Proposal[];
    };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v: unknown, max = 600) => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const day = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v : null);
const isGoal = (v: unknown): v is Goal => typeof v === 'string' && (GOALS as readonly string[]).includes(v);

export function parseProposal(raw: unknown): Proposal | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !UUID.test(r.id) || !isGoal(r.goal)) return null;
  if (typeof r.status !== 'string' || !(STATUSES as readonly string[]).includes(r.status)) return null;
  const changeText = str(r.change_text); const reason = str(r.reason, 400);
  if (!changeText || !reason) return null;
  const verdict = r.verdict === 'too_few' || r.verdict === 'early' || r.verdict === 'clear' ? r.verdict : null;
  return {
    id: r.id, goal: r.goal, status: r.status as ProposalStatus, changeText, reason,
    risk: r.risk === 'copy' || r.risk === 'layout' ? r.risk : 'feature',
    createdAt: str(r.created_at, 40), madeAt: day(r.made_at), revertedAt: day(r.reverted_at), expiresAt: day(r.expires_at), measureOn: day(r.measure_on),
    before: num(r.before_value), beforeVisitors: num(r.before_visitors), after: num(r.after_value), afterVisitors: num(r.after_visitors),
    verdict, changePercent: verdict && verdict !== 'too_few' ? num(r.change_percent) : null,
    manualChange: r.manual_change === true, canUndo: r.can_undo === true, errorCode: typeof r.error_code === 'string' ? r.error_code.slice(0, 40) : null,
  };
}

export function parseAutopilotStatus(raw: unknown): AutopilotStatus | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r.available !== true) return r.available === false ? { available: false } : null;
  const goals = Array.isArray(r.goals) ? r.goals.filter(isGoal) : ['visitors', 'returning'] as Goal[];
  const n = (r.now && typeof r.now === 'object' ? r.now : {}) as Record<string, unknown>;
  return {
    available: true,
    enabled: r.enabled === true,
    goal: isGoal(r.goal) ? r.goal : 'visitors',
    goals: goals.length ? goals : ['visitors'],
    published: r.published === true,
    needsPro: r.needs_pro === true,
    now: { visitors: num(n.visitors) ?? 0, signups: num(n.signups) ?? 0, returning: num(n.returning) ?? 0 },
    current: parseProposal(r.current),
    history: Array.isArray(r.history) ? r.history.map(parseProposal).filter((p): p is Proposal => p !== null).slice(0, 8) : [],
  };
}

/**
 * Which result line a measured proposal shows, as a message key under autopilot.result.* plus its values.
 * Never a percentage with too few visitors; the label comes from the server's verdict.
 */
export function resultLine(p: Proposal): { key: 'tooFew' | 'early' | 'clear' | 'pending' | 'none'; values: Record<string, number | string> } {
  if (p.status === 'made' && p.measureOn) return { key: 'pending', values: { date: p.measureOn } };
  if (!p.verdict || p.before === null || p.after === null) return { key: 'none', values: {} };
  const values: Record<string, number | string> = { before: p.before, after: p.after };
  if (p.verdict === 'too_few') return { key: 'tooFew', values };
  values.percent = p.changePercent === null ? '' : `${p.changePercent > 0 ? '+' : ''}${p.changePercent}%`;
  return { key: p.verdict, values };
}

/** The card polls while a change is being made. */
export const shouldPoll = (s: AutopilotStatus | null) => !!s && s.available && s.current?.status === 'making';

/** Error codes from the server the card has its own words for. */
export const KNOWN_ERRORS = ['not_published', 'no_sign_in', 'needs_pro', 'later_changes', 'expired', 'not_open', 'cannot_undo', 'revert_failed'] as const;
export function errorKey(code: unknown): string {
  return typeof code === 'string' && (KNOWN_ERRORS as readonly string[]).includes(code) ? code : 'generic';
}
