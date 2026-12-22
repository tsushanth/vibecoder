'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { API_URL } from '@/lib/constants';
import { withAuth } from '@/lib/authHeader';
import { createKnowledgeClient, KNOWLEDGE_MAX, type KnowledgeErrorKey } from '@/lib/knowledge';

/** "Instructions for every change": the maker writes them once; the API sends them with each change. Creator only. */
export function KnowledgeSection({ projectId, userId }: { projectId: string; userId: string }) {
  const t = useTranslations();
  const client = useMemo(() => createKnowledgeClient({ baseUrl: API_URL, withAuth }), []);
  const [hidden, setHidden] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ kind: 'ok' | 'error'; key: KnowledgeErrorKey | 'parity.knowledge.saved' } | null>(null);

  useEffect(() => {
    let live = true;
    void client.read(projectId, userId).then((r) => {
      if (!live) return;
      if (r.ok) { setSaved(r.knowledge); setDraft(r.knowledge); } else if (r.hidden) setHidden(true); else setNote({ kind: 'error', key: r.errorKey });
    });
    return () => { live = false; };
  }, [client, projectId, userId]);

  if (hidden) return null;
  const changed = saved !== null && draft.trim() !== saved;

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setNote(null);
    const r = await client.save(projectId, userId, draft);
    setBusy(false);
    if (!r.ok) { setNote({ kind: 'error', key: r.errorKey }); return; }
    setSaved(r.knowledge); setDraft(r.knowledge);
    setNote({ kind: 'ok', key: 'parity.knowledge.saved' });
  };

  return (
    <section className="border-t border-border py-6">
      <h2 className="font-display text-lg font-semibold">{t('parity.knowledge.title')}</h2>
      <p className="mt-1 text-sm text-muted">{t('parity.knowledge.hint')}</p>
      <form onSubmit={save} className="mt-3">
        <label htmlFor="vb-knowledge" className="sr-only">{t('parity.knowledge.title')}</label>
        <textarea
          id="vb-knowledge"
          value={draft}
          onChange={(e) => { setDraft(e.target.value); setNote(null); }}
          maxLength={KNOWLEDGE_MAX}
          rows={4}
          disabled={saved === null}
          placeholder={t('parity.knowledge.placeholder')}
          className="w-full rounded-lg border border-border bg-card p-3 text-sm"
        />
        <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs text-muted">{t('parity.knowledge.count', { count: draft.length, max: KNOWLEDGE_MAX })}</span>
          <button type="submit" disabled={busy || !changed} className="h-10 rounded-lg border border-border px-4 text-sm font-medium transition hover:bg-surface disabled:opacity-60">
            {busy ? t('parity.knowledge.saving') : t('parity.knowledge.save')}
          </button>
        </div>
        <div aria-live="polite" className="mt-2 text-sm empty:hidden">
          {note && <p className={note.kind === 'ok' ? 'text-success' : 'text-danger'}>{t(note.key)}</p>}
        </div>
      </form>
    </section>
  );
}
