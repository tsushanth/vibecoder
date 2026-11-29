'use client';

import { useEffect, useRef } from 'react';

interface Props {
  content: string;
  language: string;
  /** Names the file for assistive technology. */
  label: string;
}

// A read-only CodeMirror view. The text is handed to CodeMirror as a document and drawn as text nodes (never as HTML), so a file that
// contains markup or script is shown as characters and nothing in it runs. The editor is not editable (no caret, no typing), and it is
// loaded on first use, so the editor code is not part of the page until someone opens a file.
export default function CodeViewer({ content, language, label }: Props) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let view: { destroy: () => void } | null = null;
    let cancelled = false;
    (async () => {
      const [{ EditorView, basicSetup }, { EditorState }, { oneDark }, lang] = await Promise.all([
        import('codemirror'),
        import('@codemirror/state'),
        import('@codemirror/theme-one-dark'),
        languageSupport(language),
      ]);
      if (cancelled || !host.current) return;
      view = new EditorView({
        parent: host.current,
        state: EditorState.create({
          doc: content,
          extensions: [
            basicSetup,
            oneDark,
            EditorState.readOnly.of(true),
            EditorView.editable.of(false),
            EditorView.contentAttributes.of({ 'aria-label': label, 'aria-readonly': 'true', tabindex: '0' }),
            EditorView.theme({ '&': { height: '100%', fontSize: '13px' }, '.cm-scroller': { overflow: 'auto', fontFamily: 'var(--font-mono)' } }),
            ...(lang ? [lang] : []),
          ],
        }),
      });
    })();
    return () => { cancelled = true; view?.destroy(); };
  }, [content, language, label]);

  return <div ref={host} className="h-full min-h-0 overflow-hidden rounded-lg border border-border" />;
}

async function languageSupport(language: string) {
  try {
    if (language === 'html') return (await import('@codemirror/lang-html')).html();
    if (language === 'css') return (await import('@codemirror/lang-css')).css();
    if (language === 'javascript') return (await import('@codemirror/lang-javascript')).javascript();
    if (language === 'json') return (await import('@codemirror/lang-javascript')).javascript(); // JSON is valid JavaScript for colouring
  } catch { /* plain text is fine */ }
  return null;
}
