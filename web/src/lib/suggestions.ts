// Next-step suggestion notifications: the two switches (account, one app) and the link from a notification or email.
// Server contract (docs/next-steps-notifications.md): GET/PUT /api/suggestions/settings and /api/suggestions/projects/:id, and
// POST /api/suggestions/opened { t } for the signed token in the link (?chips=1&ns=<token>), which answers with the ideas of that
// notification. This file is the logic without React so it can be tested.

import type { NextStep } from './collaborator.ts';
import { NEXT_STEP_IDS } from './nextSteps.ts';

export interface AccountSetting {
  enabled: boolean;
  /** False until the server has the setting (nothing to show or save yet). */
  available: boolean;
}

export interface ProjectSetting extends AccountSetting {
  /** The account switch: off means this app gets no suggestions whatever its own switch says. */
  accountEnabled: boolean;
}

/** Just the calls this file makes, so a test can stand in for the real client. */
export interface SuggestionApi {
  get<T>(path: string): Promise<T>;
  put<T>(path: string, body?: Record<string, unknown>): Promise<T>;
  post<T>(path: string, body?: Record<string, unknown>): Promise<T>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The account switch; null when it cannot be read (the row is then left out). */
export async function readAccountSetting(api: SuggestionApi): Promise<AccountSetting | null> {
  try {
    const r = await api.get<Partial<AccountSetting>>('/api/suggestions/settings');
    return { enabled: r.enabled !== false, available: r.available === true };
  } catch {
    return null;
  }
}

export async function readProjectSetting(api: SuggestionApi, projectId: string): Promise<ProjectSetting | null> {
  if (!UUID.test(projectId)) return null;
  try {
    const r = await api.get<Partial<ProjectSetting>>(`/api/suggestions/projects/${projectId}`);
    return { enabled: r.enabled !== false, accountEnabled: r.accountEnabled !== false, available: r.available === true };
  } catch {
    return null;
  }
}

/** Saves the account switch. Returns the saved value, or null when it was not saved (the screen keeps the old value and says so). */
export async function saveAccountSetting(api: SuggestionApi, enabled: boolean): Promise<boolean | null> {
  try {
    const r = await api.put<{ success?: boolean; enabled?: boolean }>('/api/suggestions/settings', { enabled });
    return r.success === true ? r.enabled === true : null;
  } catch {
    return null;
  }
}

export async function saveProjectSetting(api: SuggestionApi, projectId: string, enabled: boolean): Promise<boolean | null> {
  if (!UUID.test(projectId)) return null;
  try {
    const r = await api.put<{ success?: boolean; enabled?: boolean }>(`/api/suggestions/projects/${projectId}`, { enabled });
    return r.success === true ? r.enabled === true : null;
  } catch {
    return null;
  }
}

/** Ideas from the server's answer: only ids on the site's closed list, at most 3, no repeats. Anything else is dropped. */
export function ideasFromIds(raw: unknown): NextStep[] {
  if (!Array.isArray(raw)) return [];
  const known = new Set<string>(NEXT_STEP_IDS);
  const out: NextStep[] = [];
  for (const id of raw) {
    if (out.length >= 3) break;
    if (typeof id !== 'string' || !known.has(id) || out.some((s) => s.id === id)) continue;
    // The words come from the site's own messages for the id; this English is only the fallback and is never a raw id.
    const words = id.replace(/_/g, ' ');
    const text = words.charAt(0).toUpperCase() + words.slice(1);
    out.push({ id, label: text, prompt: text });
  }
  return out;
}

/** The token of a notification link (?chips=1&ns=...), or null when the address has none that looks valid. */
export function linkToken(search: string | URLSearchParams): string | null {
  const q = typeof search === 'string' ? new URLSearchParams(search) : search;
  const t = q.get('ns');
  return t && /^[A-Za-z0-9_.-]{20,1024}$/.test(t) ? t : null;
}

/**
 * Records the tap on a notification link and returns the ideas it carried (empty when the switch is off, the link is old or anything
 * fails). No sign-in needed: the signed token is the proof. Fire and forget for the caller; never throws.
 */
export async function openedFromLink(api: SuggestionApi, token: string): Promise<NextStep[]> {
  try {
    const r = await api.post<{ ideas?: unknown }>('/api/suggestions/opened', { t: token });
    return ideasFromIds(r.ideas);
  } catch {
    return [];
  }
}

/** The address without the notification link's own parameters, so a reload or a shared address does not repeat the record. */
export function withoutLinkParams(href: string): string {
  const u = new URL(href);
  for (const k of ['ns', 'chips', 'utm_source', 'utm_medium']) u.searchParams.delete(k);
  return `${u.pathname}${u.search}${u.hash}`;
}
