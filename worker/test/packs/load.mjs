// Loads assets/hooks.js the way a browser would (a plain script that sets window.hooks), inside a vm context.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

export const HOOKS_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'assets', 'hooks.js');
export const hooksSource = () => fs.readFileSync(HOOKS_PATH, 'utf8');
export const PAY_PATH = path.join(path.dirname(HOOKS_PATH), 'hooks-pay.js');

/** A tiny fake of the parts of the DOM the hooks touch. Elements record what was done to them. */
export function fakeDocument() {
    const make = (tag) => ({
        tag, children: [], style: {}, attrs: {}, text: '', listeners: {}, value: '',
        setAttribute(k, v) { this.attrs[k] = String(v); },
        appendChild(c) { this.children.push(c); c.parent = this; return c; },
        remove() { if (this.parent) this.parent.children = this.parent.children.filter((x) => x !== this); },
        addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
        select() { this.selected = true; },
        scrollIntoView(o) { this.scrolled = o || true; },
        focus() { this.focused = true; },
        get parentNode() { return this.parent || null; },
        get nextSibling() { const i = this.parent ? this.parent.children.indexOf(this) : -1; return i >= 0 ? this.parent.children[i + 1] || null : null; },
        insertBefore(node, ref) { const i = ref ? this.children.indexOf(ref) : -1; if (i < 0) this.children.push(node); else this.children.splice(i, 0, node); node.parent = this; return node; },
        set innerHTML(v) { this.usedInnerHTML = true; },
        get textContent() { return this.text; },
        set textContent(v) { this.text = String(v); },
    });
    const doc = { body: make('body'), createElement: make, execCommand: () => true, all(el = doc.body) { return [el, ...el.children.flatMap((c) => doc.all(c))]; } };
    return doc;
}

/** extra: extra globals; PACK_CONFIG: the config object to expose as window.PACK_CONFIG. */
export function loadHooks({ PACK_CONFIG, pay = false, window: win = {}, ...globals } = {}) {
    const calls = { open: [], assign: [], clip: [] };
    const document = globals.document || fakeDocument();
    const window = {
        open: (...a) => { calls.open.push(a); return {}; },
        location: { assign: (u) => calls.assign.push(u), href: 'https://shop.vibebuild.cc/' },
        ...win,
    };
    if (PACK_CONFIG !== undefined) window.PACK_CONFIG = PACK_CONFIG;
    const navigator = globals.navigator || { clipboard: { writeText: (t) => { calls.clip.push(t); return Promise.resolve(); } } };
    const sandbox = { window, document, navigator, URL, Intl, console, setTimeout, Date, Math, ...globals };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(hooksSource(), sandbox, { filename: 'hooks.js' });
    if (pay) vm.runInContext(fs.readFileSync(PAY_PATH, 'utf8'), sandbox, { filename: 'hooks-pay.js' }); // unused, not wired: only the pay tests load it
    return { hooks: window.hooks, window, document, calls, sandbox };
}

/** Objects made inside the vm context have another realm's prototypes; compare them as plain data. */
export const plain = (x) => JSON.parse(JSON.stringify(x));
