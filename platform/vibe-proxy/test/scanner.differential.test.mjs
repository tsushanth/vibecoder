// The linear-time scanner must never be MORE permissive than the scanner it replaced (test/fixtures/mainScanner.js, a verbatim copy of
// the previous version): wherever the old one blocks a publish, the new one must block too. Files are generated from a fixed seed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { scanFrontEnd as next } from '../scanner.js';
import { scanFrontEnd as main } from './fixtures/mainScanner.js';

// A small deterministic generator (mulberry32).
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const R = rng(20261129);
const pick = (a) => a[Math.floor(R() * a.length)];
const int = (lo, hi) => lo + Math.floor(R() * (hi - lo + 1));
const sp = (n) => ' '.repeat(n);
const ws = (n) => { const c = [' ', '\t', '\n', '\r\n', ' ', ' ']; let s = ''; for (let i = 0; i < n; i++) s += c[i % c.length]; return s; };
const HOSTS = ['evil.example.com', 'api.stripe.com', 'vibe.example.test', '127.0.0.1', '10.1.2.3', 'localhost', '[::1]', 'cdn.example.org'];
const J = (...p) => p.join('');
const KEYS = [J('AIza', 'SyA1234567890abcdefghijklmnopqrstuv'), J('sk-', 'proj-abcdefghijklmnopqrstuvwxyz123456'), J('gh', 'p_abcdefghijklmnopqrstuvwxyz0123456789'), J('AK', 'IAABCDEFGHIJKLMNOP'), J('sk_', 'live_abcdefghijklmnopqrstuv1234'), J('xox', 'b-1234567890-abcdef'), J('sb_', 'secret_abcdefghijklmnopqrstuv'), J('AQ.', 'Ab1234567890abcdefghijklmnopqrstuv'),
    J('eyJ', 'hbGciOiJIUzI1NiJ9.eyJ', 'zdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop'), J('x-eyJ', 'hbGciOiJIUzI1NiJ9.eyJ', 'zdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop')];
const LONG = 'q8Zr2LmPv9Xc4Tb7Nw1Ed6Hy3Ks0Ja5U';

// ---- shapes: [name, builder(), paddedBeyondTheNewBounds]
const q = () => pick(['"', "'", '`']);
const shapes = [
    ['plain benign', () => 'const a = 1; document.title = "x"; fetch("/data.json");', false],
    ['allowed host', () => 'fetch("https://vibe.example.test/api/p");', false],
    ['fetch literal', () => { const Q = q(); return `fetch${sp(int(0, 5))}(${sp(int(0, 5))}${Q}https://${pick(HOSTS)}/x${Q})`; }, false],
    ['fetch variable', () => `fetch${sp(int(0, 3))}(url)`, false],
    ['new WebSocket', () => `new${sp(int(1, 4))}WebSocket${sp(int(0, 3))}("wss://${pick(HOSTS)}/s")`, false],
    ['new EventSource', () => `new ${pick(['WebSocket', 'EventSource'])}("https://${pick(HOSTS)}/e")`, false],
    ['xhr open', () => `x.open${sp(int(0, 3))}("GET",${sp(int(0, 3))}"https://${pick(HOSTS)}/a")`, false],
    ['script src', () => `<script src="https://${pick(HOSTS)}/a.js"></script>`, false],
    ['script src attrs', () => `<script type="module" async defer src='//${pick(HOSTS)}/a.js' crossorigin></script>`, false],
    ['secret', () => `const k = "${pick(KEYS)}";`, false],
    ['keyword assignment', () => `const ${pick(['apiKey', 'api_key', 'secret', 'token', 'password', 'authHeader'])}${pick(['', '"', "'"])}${sp(int(0, 5))}${pick([':', '='])}${sp(int(0, 5))}"${LONG}";`, false],
    ['keyword short value', () => 'const apiKey = "short"; const label = "Enter your API key";', false],
    ['multi-line mix', () => `const a=1;\nfetch("https://${pick(HOSTS)}/x");\nconst token = '${LONG}';\n`, false],
    // ---- padded beyond the bounds of the rewrite (each of these is blocked by the old scanner)
    ['PAD fetch', () => `fetch${ws(int(201, 400))}("https://${pick(HOSTS)}/x")`, true],
    ['PAD fetch after paren', () => `fetch(${ws(int(201, 400))}"https://${pick(HOSTS)}/x")`, true],
    ['PAD fetch variable', () => `fetch${sp(int(201, 400))}(url)`, true],
    ['PAD new WebSocket', () => `new WebSocket${sp(int(201, 400))}("wss://${pick(HOSTS)}/s")`, true],
    ['PAD new EventSource', () => `new EventSource${ws(int(201, 400))}("https://${pick(HOSTS)}/e")`, true],
    ['PAD new + spaces', () => `new${sp(int(51, 200))}WebSocket("wss://${pick(HOSTS)}/s")`, true],
    ['PAD .open', () => `x.open${sp(int(201, 400))}("GET","https://${pick(HOSTS)}/a")`, true],
    ['PAD .open after paren', () => `x.open(${sp(int(201, 400))}"GET","https://${pick(HOSTS)}/a")`, true],
    ['PAD .open before url', () => `x.open("GET",${sp(int(201, 400))}"https://${pick(HOSTS)}/a")`, true],
    ['PAD .open around method', () => `x.open("GET"${sp(int(201, 400))},"https://${pick(HOSTS)}/a")`, true],
    ['PAD fetch before url', () => `fetch(${sp(int(201, 300))}'https://${pick(HOSTS)}/x')`, true],
    ['PAD key before =', () => `const apiKey${sp(int(21, 80))}= "${LONG}";`, true],
    ['PAD key after =', () => `const ${pick(['apiKey', 'secret', 'token'])} =${sp(int(21, 80))}"${LONG}";`, true],
    ['PAD key before quote', () => `const password"${sp(int(21, 80))}: "${LONG}";`, true],
    ['PAD key colon', () => `{ "secret"${sp(int(21, 60))}:${sp(int(21, 60))}"${LONG}" }`, true],
    ['PAD script attrs', () => `<script ${'data-x="1" '.repeat(int(400, 700))}src="https://${pick(HOSTS)}/a.js"></script>`, true],
    ['PAD script ws', () => `<script${ws(int(4001, 5000))}src="//${pick(HOSTS)}/a.js"></script>`, true],
    ['PAD script src ws before =', () => `<script src${sp(int(51, 200))}="https://${pick(HOSTS)}/a.js"></script>`, true],
    ['PAD script src ws after =', () => `<script src=${sp(int(51, 200))}"https://${pick(HOSTS)}/a.js"></script>`, true],
    ['PAD long literal', () => `fetch("https://${pick(HOSTS)}/${'a'.repeat(int(2000, 6000))}")`, true],
    ['PAD long relative literal', () => `fetch("/${'a'.repeat(int(2000, 6000))}")`, true],
    ['PAD after two tags', () => `<script async <script ${'x '.repeat(2500)}src="https://${pick(HOSTS)}/a.js">`, true],
];
const FILLER = ['', '\n', '<html><body>\n', 'const x = {a: 1, b: [1,2,3]};\n', '/* comment */\n', '<p>hello</p>\n', `const t = ${JSON.stringify(LONG)};\n`];
function makeFile(forced) {
    const parts = []; const n = int(1, 4);
    if (forced) parts.push(forced());
    for (let i = 0; i < n; i++) { parts.push(pick(FILLER)); const [, b] = pick(shapes); parts.push(b()); }
    parts.push(pick(FILLER));
    let body = parts.join(pick(['\n', ' ', ';\n']));
    return pick([true, false]) ? `<html><body><script>${body}</script></body></html>` : body;
}
const corpus = [];
for (const [name, build, padded] of shapes) for (let i = 0; i < (padded ? 12 : 6); i++) corpus.push({ name, padded, file: i % 2 ? 'app.js' : 'index.html', text: makeFile(build) });
for (let i = 0; i < 60; i++) corpus.push({ name: 'random mix', padded: false, file: pick(['index.html', 'a.js', 'b.mjs', 'c.htm']), text: makeFile(null) });
const SETTINGS = [{ allowedHosts: [] }, { allowedHosts: ['vibe.example.test'] }, { allowedHosts: ['evil.example.com', 'cdn.example.org', 'vibe.example.test'] }];

test('the corpus has at least 300 generated files including every padding shape', () => {
    assert.ok(corpus.length >= 300, String(corpus.length));
    for (const [name] of shapes) assert.ok(corpus.some((c) => c.name === name), name);
});

test('differential: the publish verdict (ok) is never true where the previous scanner says false', () => {
    let compared = 0, stricter = 0, blockedByMain = 0;
    const loosened = [];
    for (const c of corpus) for (const o of SETTINGS) {
        const files = { [c.file]: c.text, 'index.html': '<html></html>' };
        const a = main(files, o), b = next(files, o);
        compared += 1;
        if (!a.ok) blockedByMain += 1;
        if (!a.ok && b.ok) loosened.push(`${c.name} (${c.file}, hosts ${o.allowedHosts.length})`);
        if (a.ok && !b.ok) stricter += 1;
    }
    assert.ok(compared >= 900, String(compared));
    assert.ok(blockedByMain > 400, `the corpus must contain many blocked files: ${blockedByMain}`);
    assert.deepEqual([...new Set(loosened)], [], `${loosened.length} files pass now that the previous scanner blocked`);
    assert.equal(stricter, 0, 'where the previous scanner passes, this one passes too (an identical verdict)');
});

test('differential: padded inputs are blocked exactly as before, file by file', () => {
    let n = 0;
    for (const c of corpus.filter((x) => x.padded)) for (const o of SETTINGS) {
        const files = { [c.file]: c.text };
        const a = main(files, o), b = next(files, o);
        assert.equal(b.ok, a.ok, `${c.name} (${o.allowedHosts.length} hosts)`);
        if (!a.ok) { n += 1; assert.ok(b.problems.length > 0); assert.deepEqual([...new Set(b.problems.map((p) => p.kind))].sort(), [...new Set(a.problems.map((p) => p.kind))].sort(), c.name); }
    }
    assert.ok(n > 100, String(n));
});

test('differential: every padding shape on its own gets the same verdict as before (blocked wherever the previous scanner blocks)', () => {
    for (const [name, build] of shapes.filter((s) => s[2])) {
        let blocked = 0;
        for (let i = 0; i < 6; i++) { const t = build(); const a = main({ 'a.js': t }), b = next({ 'a.js': t }); assert.equal(b.ok, a.ok, name); if (!a.ok) blocked += 1; }
        if (!/relative/.test(name)) assert.ok(blocked > 0, `${name}: the previous scanner blocks at least one sample`);   // a relative URL is allowed by both
    }
});
