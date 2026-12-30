// Shared by the render tests: renders a real component to static markup inside the real next-intl provider with the English messages.
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

register('./loader.mjs', import.meta.url);

const dir = fileURLToPath(new URL('../../i18n/messages/', import.meta.url));
const read = (f: string) => JSON.parse(readFileSync(dir + f, 'utf8')) as Record<string, unknown>;
const merge = (a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> => {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' ? merge(out[k] as Record<string, unknown>, v as Record<string, unknown>) : v;
  return out;
};
export const messages = ['landing', 'auth', 'create', 'apps', 'account', 'slides', 'parity', 'dataDash'].reduce((m, part) => merge(m, read(`parts/${part}.en.json`)), read('en.json'));

export async function render(importPath: string, exportName: string, props: Record<string, unknown> = {}, locale = 'en'): Promise<string> {
  const React = (await import('react')).default;
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { NextIntlClientProvider } = await import('next-intl');
  const mod = (await import(importPath)) as Record<string, React.ComponentType<Record<string, unknown>>>;
  const Component = mod[exportName];
  return renderToStaticMarkup(React.createElement(NextIntlClientProvider as unknown as React.ComponentType<Record<string, unknown>>, { locale, messages, timeZone: 'UTC', onError: () => {} }, React.createElement(Component, props)));
}
