// Pure helpers behind DomainDnsPanel, kept out of the component so they can be tested without a browser.
import type { DomainRecord, DomainStatusResponse } from '../types/api.ts';
import { splitDomain } from './domainSuffix.mjs';

export const POLL_EVERY_MS = 10_000;
export const POLL_LIMIT = 18; // three minutes of automatic re-checks while the certificate is being issued

/**
 * True when the server runs the reworked custom-domain flow. The server sends `state` and `guide` only then, so this is the
 * same signal the rest of the panel uses. With it absent (flag off, or an older server) nothing new may happen.
 */
export function isReworkedFlow(status: DomainStatusResponse): boolean {
  return status.state !== undefined;
}

export function isWaitingForCertificate(status: DomainStatusResponse): boolean {
  return status.status === 'ssl_provisioning' || status.status === 'verified';
}

/** Automatic Verify requests are sent only on the reworked flow, and only while the certificate is being issued. */
export function shouldPollVerify(status: DomainStatusResponse): boolean {
  return isReworkedFlow(status) && isWaitingForCertificate(status);
}

export interface PollState { polls: number }

/**
 * Schedules the next automatic Verify when one is due and returns a function that cancels it. Timers are injected so the
 * "nothing is scheduled" case can be tested. Returns a no-op (and schedules nothing) when polling is not allowed.
 */
export function scheduleVerifyPoll(opts: {
  status: DomainStatusResponse;
  isVerifying: boolean;
  state: PollState;
  verify: () => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}): () => void {
  const { status, isVerifying, state, verify } = opts;
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  if (!shouldPollVerify(status)) { state.polls = 0; return () => {}; }
  if (isVerifying || state.polls >= POLL_LIMIT) return () => {};
  const handle = setTimer(() => { state.polls += 1; verify(); }, POLL_EVERY_MS);
  return () => clearTimer(handle);
}

/** Whether the records panel is shown under the domain row. Without the reworked flow it is the pending state only, as before. */
export function showsDnsPanel(status: DomainStatusResponse): boolean {
  if (!status.cnameTarget) return false;
  return isReworkedFlow(status) ? status.status !== 'active' : status.status === 'pending';
}

export type DomainLabelKey = 'domainActive' | 'domainVerified' | 'domainFailed' | 'domainPending';

export function domainStatusLabel(status: DomainStatusResponse): DomainLabelKey {
  if (status.status === 'active') return 'domainActive';
  if (status.status === 'verified') return 'domainVerified';
  if (isReworkedFlow(status)) {
    if (status.status === 'ssl_provisioning') return 'domainVerified';
    if (status.status === 'failed') return 'domainFailed';
  }
  return 'domainPending';
}

export function isRootDomain(status: DomainStatusResponse): boolean {
  return status.guide ? status.guide.kind === 'root' : splitDomain(status.domain ?? '').isApex;
}

/** The records to show: the server's guide when it sends one, otherwise built here with the same suffix rules as the server. */
export function dnsRecordsFor(status: DomainStatusResponse): DomainRecord[] {
  if (status.guide) return status.guide.ownershipTxt ? [...status.guide.recommended, status.guide.ownershipTxt] : status.guide.recommended;
  const domain = status.domain ?? '';
  const { isApex, host } = splitDomain(domain);
  if (isApex && status.apexRecords && (status.apexRecords.a.length || status.apexRecords.aaaa.length)) {
    return [
      ...status.apexRecords.a.map((value) => ({ type: 'A', host: '@', fullName: domain, value, ttl: 300 })),
      ...status.apexRecords.aaaa.map((value) => ({ type: 'AAAA', host: '@', fullName: domain, value, ttl: 300 })),
    ];
  }
  return [{ type: 'CNAME', host, fullName: domain, value: status.cnameTarget ?? '', ttl: 300 }];
}
