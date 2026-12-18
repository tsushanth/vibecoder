'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';
import type { DomainCheckResponse, DomainStatusResponse } from '@/types/api';
import { dnsRecordsFor, isRootDomain, isWaitingForCertificate, scheduleVerifyPoll } from '@/lib/domainPanel';

interface Props {
  projectId: string;
  userId: string;
  status: DomainStatusResponse;
  onVerify: () => void;
  isVerifying: boolean;
}

/** The records to add, the Check button, and (when the server supports it) a read-only "what we can see" check. */
export function DomainDnsPanel({ projectId, userId, status, onVerify, isVerifying }: Props) {
  const ta = useTranslations('apps.publish');
  const [check, setCheck] = useState<DomainCheckResponse | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const poll = useRef({ polls: 0 });
  const verifyRef = useRef(onVerify);
  useEffect(() => { verifyRef.current = onVerify; }, [onVerify]);

  const waitingForCertificate = isWaitingForCertificate(status);

  // The certificate usually arrives within a minute or two of the DNS being right: look again without being asked.
  // Only on the reworked flow (scheduleVerifyPoll schedules nothing otherwise).
  useEffect(
    () => scheduleVerifyPoll({ status, isVerifying, state: poll.current, verify: () => verifyRef.current() }),
    [status, isVerifying],
  );

  const guide = status.guide ?? null;
  const records = dnsRecordsFor(status);
  const isRoot = isRootDomain(status);

  async function runCheck() {
    setIsChecking(true);
    try {
      setCheck(await api.get<DomainCheckResponse>(`/api/domains/${projectId}/check?userId=${encodeURIComponent(userId)}`));
    } catch {
      setCheck(null);
    } finally {
      setIsChecking(false);
    }
  }

  if (waitingForCertificate) {
    return (
      <div className="mt-3 text-sm text-muted">
        <p>{ta('domainWaitingCert')}</p>
        <button
          onClick={onVerify}
          disabled={isVerifying}
          className="mt-3 h-10 w-full rounded-lg border border-border text-sm font-medium transition hover:bg-surface disabled:opacity-60"
        >
          {isVerifying ? ta('verifying') : ta('verify')}
        </button>
      </div>
    );
  }

  return (
    <>
      <p className="mt-3 text-sm text-muted">{isRoot ? ta('dnsRootIntro') : ta('dnsIntro')}</p>
      <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 rounded-lg bg-surface p-3 text-sm">
        {records.map((r) => (
          <div key={`${r.type}-${r.value}`} className="contents">
            <dt className="text-muted">{ta('dnsType')}</dt><dd className="font-mono">{r.type}</dd>
            <dt className="text-muted">{ta('dnsName')}</dt><dd className="break-all font-mono">{r.host}</dd>
            <dt className="text-muted">{ta('dnsValue')}</dt><dd className="break-all font-mono text-accent-hover">{r.value}</dd>
          </div>
        ))}
      </dl>
      {guide?.ownershipTxt && <p className="mt-2 text-xs text-muted">{ta('dnsOwnership')}</p>}
      {guide && (
        <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-muted">
          {guide.notes.map((n) => <li key={n}>{n}</li>)}
        </ul>
      )}
      <button
        onClick={onVerify}
        disabled={isVerifying}
        className="mt-3 h-10 w-full rounded-lg border border-border text-sm font-medium transition hover:bg-surface disabled:opacity-60"
      >
        {isVerifying ? ta('verifying') : ta('verify')}
      </button>
      {guide && (
        <button
          onClick={runCheck}
          disabled={isChecking}
          className="mt-2 h-10 w-full rounded-lg text-sm font-medium text-accent-hover transition hover:bg-surface disabled:opacity-60"
        >
          {isChecking ? ta('dnsSelfChecking') : ta('dnsSelfCheck')}
        </button>
      )}
      {check && (
        <div role="status" className="mt-2 rounded-lg bg-surface p-3 text-sm">
          <p>{check.summary}</p>
          {check.problems.map((p) => (
            <p key={p.code} className="mt-1 text-xs text-muted">{p.fix}</p>
          ))}
        </div>
      )}
    </>
  );
}
