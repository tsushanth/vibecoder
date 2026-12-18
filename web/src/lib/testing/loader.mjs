// A tiny module loader for rendering the real React components in a plain node test (no Next, no browser):
//   - .ts / .tsx files are transpiled with the TypeScript compiler (react-jsx);
//   - the "@/" alias points at src/ (or at VB_SRC_ROOT, used to render the previous version of a component for a golden file);
//   - the three modules that need a browser, a router or a login (api, auth store, next/navigation) are replaced by stubs.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import ts from 'typescript';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = process.env.VB_SRC_ROOT ? path.resolve(process.env.VB_SRC_ROOT) : path.resolve(HERE, '..', '..');
const STUBS = {
  '@/lib/api': path.join(HERE, 'stubs', 'api.ts'),
  '@/stores/authStore': path.join(HERE, 'stubs', 'authStore.ts'),
  'next/navigation': path.join(HERE, 'stubs', 'navigation.ts'),
};
const EXTS = ['.ts', '.tsx', '/index.ts', '/index.tsx'];
const found = (base) => (existsSync(base) && /\.tsx?$/.test(base) ? base : EXTS.map((e) => base + e).find((f) => existsSync(f)));

export async function resolve(specifier, context, next) {
  if (Object.hasOwn(STUBS, specifier)) return { url: pathToFileURL(STUBS[specifier]).href, shortCircuit: true };
  if (specifier.startsWith('@/')) {
    const f = found(path.join(SRC, specifier.slice(2)));
    if (f) return { url: pathToFileURL(f).href, shortCircuit: true };
  }
  if (specifier.startsWith('.') && context.parentURL?.startsWith('file:') && !/\.[cm]?[jt]sx?$|\.json$/.test(specifier)) {
    const f = found(path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier));
    if (f) return { url: pathToFileURL(f).href, shortCircuit: true };
  }
  return next(specifier, context);
}

export async function load(url, context, next) {
  if (url.startsWith('file:') && /\.tsx?$/.test(url) && !url.includes('/node_modules/')) {
    const out = ts.transpileModule(readFileSync(fileURLToPath(url), 'utf8'), {
      fileName: fileURLToPath(url),
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    });
    return { format: 'module', source: out.outputText, shortCircuit: true };
  }
  return next(url, context);
}
