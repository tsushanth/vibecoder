'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';
import { appSiteUrl, pollSiteUrl, usesPlatform, withStorageShim } from '@/lib/previewSource';
import { PREVIEW_HELLO, reportingUrl, shortError, withErrorReporter, type PreviewError } from '@/lib/previewErrors';
import { usePreviewErrors } from '@/lib/usePreviewErrors';
import type { ProjectSiteResponse } from '@/types/api';
import { useProjectStore } from '@/stores/projectStore';
import { useVisualEditStore } from '@/stores/visualEditStore';
import { PICK_START, PICK_STOP, readPickMessage } from '@/lib/visualEdit';
import { useUIStore } from '@/stores/uiStore';
import { cn } from '@/lib/utils';
import { ReportDialog, FlagIcon } from '@/components/project/ReportDialog';

type Device = 'desktop' | 'tablet' | 'mobile';

const DEVICES: { id: Device; labelKey: string; icon: ReactNode }[] = [
  {
    id: 'desktop',
    labelKey: 'create.preview.desktop',
    icon: <path strokeLinecap="round" strokeLinejoin="round" d="M4 5h16a1 1 0 011 1v9a1 1 0 01-1 1H4a1 1 0 01-1-1V6a1 1 0 011-1zm4 15h8m-4-4v4" />,
  },
  {
    id: 'tablet',
    labelKey: 'create.preview.tablet',
    icon: <path strokeLinecap="round" strokeLinejoin="round" d="M7 3h10a2 2 0 012 2v14a2 2 0 01-2 2H7a2 2 0 01-2-2V5a2 2 0 012-2zm4 15h2" />,
  },
  {
    id: 'mobile',
    labelKey: 'create.preview.phone',
    icon: <path strokeLinecap="round" strokeLinejoin="round" d="M9 3h6a2 2 0 012 2v14a2 2 0 01-2 2H9a2 2 0 01-2-2V5a2 2 0 012-2zm2 15h2" />,
  },
];

interface PreviewPaneProps {
  /** Shows a close button in the toolbar (the phone sheet and the closable desktop panel use it). */
  onClose?: () => void;
  /** Extra controls placed before the device switch (for example the versions menu). */
  actions?: ReactNode;
  /** The saved project, for its owner: lets an app that uses the platform SDK be shown from its own preview site. */
  projectId?: string | null;
  publishedUrl?: string | null;
  /** For the app's owner: errors the app throws in this frame are shown under it with "Fix this". Without it nothing is captured. */
  onFixErrors?: (errors: PreviewError[]) => void;
  /** A change is running or the app is not saved yet. */
  fixDisabled?: boolean;
  /** Shows "Select" (visual edit): the picked element goes to the ChatPanel beside this pane. Needs onFixErrors (the reporter). */
  visualEdit?: boolean;
  /** Shows Report (flag) for this project: anyone can report what VibeBuild made (Play's AI-generated content policy). */
  reportProjectId?: string | null;
}

/** The project's own site, asked for again whenever the shown build changes. */
function useProjectSite(projectId: string | null, build: string | null) {
  const [site, setSite] = useState<{ projectId: string; url: string } | null>(null);
  useEffect(() => {
    if (!projectId) return;
    return pollSiteUrl(
      () => api.get<ProjectSiteResponse>(`/api/projects/${projectId}/preview-url`),
      (url) => setSite({ projectId, url })
    );
  }, [projectId, build]);
  return site && site.projectId === projectId ? site.url : null;
}

function inlineDocument(html: string, capture: boolean) {
  const shimmed = withStorageShim(html);
  return capture && typeof window !== 'undefined' ? withErrorReporter(shimmed, window.location.origin) : shimmed;
}

export function PreviewPane({ onClose, actions, projectId, publishedUrl, onFixErrors, fixDisabled, visualEdit = false, reportProjectId }: PreviewPaneProps = {}) {
  const t = useTranslations();
  const [reporting, setReporting] = useState(false);
  const { previewHtml, extractedFiles } = useProjectStore();
  const { previewDevice, setPreviewDevice } = useUIStore();
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    setRefreshKey((k) => k + 1);
  }, [previewHtml]);

  const platformApp = usesPlatform(extractedFiles);
  const published = platformApp ? appSiteUrl(publishedUrl) : null;
  const projectSite = useProjectSite(platformApp && !published ? projectId ?? null : null, previewHtml);
  const siteUrl = published ?? (platformApp ? projectSite : null);
  const capture = !!onFixErrors;
  const frameKey = `${refreshKey}:${siteUrl ?? ''}`;
  const { errors, dismiss } = usePreviewErrors(iframeRef, frameKey, capture, projectId ?? null);

  const toolButton = 'flex h-10 w-10 items-center justify-center rounded-lg transition';

  // Visual edit (owner only, needs the reporter in the frame): ask the frame to pick the next tapped element.
  const { picking, picked, setPicking, setPicked, frameChanged } = useVisualEditStore();
  // a new page in the frame (a change landed, a reload) or leaving the pane: the pick is stale (a saved quick edit keeps it once)
  useEffect(() => () => frameChanged(), [frameKey, frameChanged]);
  const frameOrigin = siteUrl ? new URL(siteUrl).origin : '*';
  useEffect(() => {
    if (!capture) return;
    // the highlight stays on a picked element; asking again or clearing the pick takes it away
    if (picking) iframeRef.current?.contentWindow?.postMessage(PICK_START, frameOrigin);
    else if (!picked) iframeRef.current?.contentWindow?.postMessage(PICK_STOP, frameOrigin);
  }, [picking, picked, capture, frameOrigin, frameKey]);
  useEffect(() => {
    if (!capture) return;
    const onMessage = (e: MessageEvent) => {
      if (!iframeRef.current || e.source !== iframeRef.current.contentWindow) return;
      const el = readPickMessage(e.data);
      if (el) setPicked(el);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [capture, setPicked]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-card">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-2 py-1.5 sm:px-3">
        <div className="flex min-w-0 items-center gap-1">
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className={`${toolButton} text-muted hover:bg-surface hover:text-foreground`}
              aria-label={t('create.preview.close')}
              title={t('create.preview.close')}
            >
              <svg className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" aria-hidden>
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          )}
          <span className="truncate pl-1 text-sm font-medium text-foreground">{t('create.preview.title')}</span>
        </div>
        <div className="flex items-center gap-1">
          {actions}
          {capture && visualEdit && previewHtml && (
            <button
              type="button"
              onClick={() => setPicking(!picking)}
              aria-pressed={picking}
              className={cn('flex h-10 items-center gap-1.5 rounded-lg px-2.5 text-sm font-medium transition', picking ? 'bg-accent text-white' : 'text-muted hover:bg-surface hover:text-foreground')}
              title={t('parity.visual.selectHint')}
            >
              <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" aria-hidden>
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 4l7 17 2.5-7.5L21 11 4 4z" />
              </svg>
              <span className="hidden sm:inline">{picking ? t('parity.visual.tapElement') : t('parity.visual.select')}</span>
            </button>
          )}
          <div className="hidden items-center gap-0.5 rounded-lg bg-surface p-0.5 sm:flex" role="group" aria-label={t('create.preview.device')}>
            {DEVICES.map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => setPreviewDevice(d.id)}
                aria-pressed={previewDevice === d.id}
                aria-label={t(d.labelKey)}
                title={t(d.labelKey)}
                className={cn(
                  'flex h-9 w-9 items-center justify-center rounded-md transition',
                  previewDevice === d.id ? 'bg-card text-foreground' : 'text-muted hover:text-foreground'
                )}
              >
                <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.75} viewBox="0 0 24 24" aria-hidden>
                  {d.icon}
                </svg>
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setRefreshKey((k) => k + 1)}
            className={`${toolButton} text-muted hover:bg-surface hover:text-foreground`}
            aria-label={t('create.preview.reload')}
            title={t('create.preview.reload')}
          >
            <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" aria-hidden>
              <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
          </button>
          {reportProjectId && (
            <button
              type="button"
              onClick={() => setReporting(true)}
              className={`${toolButton} text-muted hover:bg-surface hover:text-foreground`}
              aria-label={t('report.action')}
              title={t('report.action')}
            >
              <FlagIcon />
            </button>
          )}
        </div>
      </div>

      <div className="flex min-h-0 flex-1 items-start justify-center overflow-auto bg-background p-0 sm:p-4">
        {previewHtml ? (
          <div
            className={cn(
              // the app's own canvas: generated apps assume a white page unless they set a background
              'h-full max-w-full overflow-hidden bg-white',
              previewDevice === 'mobile'
                ? 'sm:max-h-[844px] sm:rounded-[28px] sm:border-[6px] sm:border-surface'
                : previewDevice === 'tablet'
                  ? 'sm:rounded-xl sm:border sm:border-border'
                  : 'sm:rounded-lg sm:border sm:border-border'
            )}
            style={{
              width: previewDevice === 'desktop' ? '100%' : previewDevice === 'tablet' ? '768px' : '390px',
            }}
          >
            <iframe
              key={frameKey}
              ref={iframeRef}
              {...(siteUrl
                ? // the app's own site, a different origin from the builder: it keeps that origin so storage and the SDK work
                  { src: capture ? reportingUrl(siteUrl) : siteUrl, sandbox: 'allow-scripts allow-same-origin allow-forms' }
                : // inline copy with no origin: scripts only
                  { srcDoc: inlineDocument(previewHtml, capture), sandbox: 'allow-scripts' })}
              onLoad={() => {
                // the reporter in the frame keeps what it saw until it is greeted; the inline copy has no origin to name
                if (capture) iframeRef.current?.contentWindow?.postMessage(PREVIEW_HELLO, siteUrl ? new URL(siteUrl).origin : '*');
                if (capture && picking) iframeRef.current?.contentWindow?.postMessage(PICK_START, siteUrl ? new URL(siteUrl).origin : '*');
              }}
              className="h-full w-full border-0"
              title={t('create.preview.title')}
            />
          </div>
        ) : (
          <div className="flex h-full items-center justify-center px-6 text-center text-muted">
            <p>{t('create.preview.empty')}</p>
          </div>
        )}
      </div>

      {onFixErrors && previewHtml && errors.length > 0 && (
        // under the app, not over it: the bar never hides the app's own controls
        <div role="status" className="flex shrink-0 items-center gap-2 border-t border-border bg-surface py-2 pl-3 pr-2">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-foreground">{t('create.preview.error.title')}</p>
            <p className="truncate font-mono text-xs text-muted" title={errors.map((e) => e.message).join('\n')}>
              {errors.length > 1 && `${t('create.preview.error.count', { count: errors.length })} · `}
              {shortError(errors[0])}
            </p>
          </div>
          <button
            type="button"
            disabled={fixDisabled}
            onClick={() => {
              dismiss();
              onFixErrors(errors);
            }}
            className="h-9 shrink-0 rounded-lg bg-accent px-3 text-sm font-semibold text-white transition hover:bg-accent-deep disabled:opacity-50"
          >
            {t('create.preview.error.fix')}
          </button>
          <button
            type="button"
            onClick={dismiss}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted transition hover:bg-card hover:text-foreground"
            aria-label={t('create.preview.error.dismiss')}
            title={t('create.preview.error.dismiss')}
          >
            <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" aria-hidden>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      )}
      {reporting && reportProjectId && <ReportDialog projectId={reportProjectId} surface="web_preview" onClose={() => setReporting(false)} />}
    </div>
  );
}
