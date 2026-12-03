import test from 'node:test';
import assert from 'node:assert/strict';
import { scanFrontEnd } from '../scanner.js';

const page = (js) => ({ 'index.html': `<html><body><script>${js}</script></body></html>` });
const join = (...p) => p.join('');
const problems = (files, o) => scanFrontEnd(files, o).problems.map((p) => p.kind);

test('a clean app passes', () => {
    const r = scanFrontEnd(page("const r = await vibe.api('weather','/v1/forecast'); document.title = 'x';"));
    assert.deepEqual(r, { ok: true, problems: [] });
});

for (const [name, key] of [
    ['a Google API key', join('AIza', 'SyA1234567890abcdefghijklmnopqrstuv')],
    ['an OpenAI style key', join('sk-', 'proj-abcdefghijklmnopqrstuvwxyz123456')],
    ['a GitHub token', join('gh', 'p_abcdefghijklmnopqrstuvwxyz0123456789')],
    ['an AWS access key id', join('AK', 'IAABCDEFGHIJKLMNOP')],
    ['a Stripe live secret key', join('sk_', 'live_abcdefghijklmnopqrstuv1234')],
]) {
    test(`flags ${name} hardcoded in a script`, () => {
        assert.deepEqual(problems(page(`const k = "${key}";`)), ['hardcoded_secret']);
    });
}

test('flags a hardcoded key in a separate js file and names the file', () => {
    const r = scanFrontEnd({ 'index.html': '<html></html>', 'js/app.js': `const apiKey = "${join('sk-', 'abcdefghijklmnopqrstuvwxyz123456')}";` });
    assert.equal(r.ok, false);
    assert.equal(r.problems[0].file, 'js/app.js');
});

test('flags a long literal assigned to a key-like variable name', () => {
    assert.deepEqual(problems(page('const api_key = "' + ['q8Zr2LmPv9', 'Xc4Tb7Nw1E', 'd6Hy3Ks0Ja', '5U'].join('') + '";')), ['hardcoded_secret']);
});

test('does not flag an api key input field or an empty variable', () => {
    assert.deepEqual(problems(page("const apiKey = ''; const label = 'Enter your API key';")), []);
});

test('flags fetch to an external domain', () => {
    assert.deepEqual(problems(page("fetch('https://api.stripe.com/v1/charges')")), ['external_request']);
});
test('flags XMLHttpRequest, WebSocket and EventSource to external hosts', () => {
    assert.deepEqual(problems(page("const x = new XMLHttpRequest(); x.open('GET','https://evil.example.com/a'); new WebSocket('wss://evil.example.com/s'); new EventSource('https://evil.example.com/e')")).sort(), ['external_request', 'external_request', 'external_request']);
});
test('flags fetch to a private or loopback address', () => {
    assert.deepEqual(problems(page("fetch('http://127.0.0.1:8080/admin'); fetch('http://169.254.169.254/latest')")), ['private_request', 'private_request']);
});
test('allows relative fetches and fetches to the approved platform host', () => {
    assert.deepEqual(problems(page("fetch('/data.json'); fetch('https://vibe.example.test/api/p')"), { allowedHosts: ['vibe.example.test'] }), []);
});
test('flags a fetch built from a variable URL that cannot be checked', () => {
    assert.deepEqual(problems(page('fetch(userUrl)')), ['unverifiable_request']);
});
test('does not treat a URL inside a string or comment that is not a request as a violation', () => {
    assert.deepEqual(problems(page("const link = 'https://example.com'; // see https://docs.example.com")), []);
});
test('flags script tags that load external code', () => {
    assert.deepEqual(problems({ 'index.html': '<script src="https://cdn.evil.com/x.js"></script>' }), ['external_script']);
});
test('reports each finding with a line number', () => {
    const r = scanFrontEnd({ 'index.html': `<html>\n<script>\nfetch('https://api.stripe.com/x')\n</script>` });
    assert.equal(r.problems[0].line, 3);
});
test('never echoes the secret value in the problem text', () => {
    const key = join('sk-', 'proj-abcdefghijklmnopqrstuvwxyz123456');
    assert.equal(JSON.stringify(scanFrontEnd(page(`const k="${key}"`))).includes(key), false);
});

// ---- run time: adversarial input must not make the scan quadratic (one request must not hold a process for seconds)
import { scanSecretsOnly, MAX_FINDINGS } from '../scanner.js';
const MB = 1024 * 1024;
const rep = (s, n) => s.repeat(n);
// best of five, so a busy machine cannot fail a linear scan; a quadratic one takes seconds every time
const timed = (fn) => { let ms = Infinity, r; for (let i = 0; i < 5; i++) { const t = process.hrtime.bigint(); r = fn(); ms = Math.min(ms, Number(process.hrtime.bigint() - t) / 1e6); } return { ms, r }; };
const ADVERSARIAL = {
    'the word token repeated': rep('token', Math.ceil(MB / 5)),
    'token followed by quote and spaces': rep('token  ', Math.ceil(MB / 7)),
    'secret= then a long unquoted run': `secret="${'a'.repeat(MB)}`,
    'repeated key prefixes': rep('sk-', Math.ceil(MB / 3)),
    'repeated JWT heads': rep('eyJ', Math.ceil(MB / 3)),
    'repeated JWT dots': rep('eyJabcdefghijkl.', Math.ceil(MB / 16)),
    'repeated AQ.': rep('AQ.', Math.ceil(MB / 3)),
    'repeated AIza': rep('AIza', Math.ceil(MB / 4)),
    'repeated ghp_': rep('ghp_', Math.ceil(MB / 4)),
    'repeated open script tags': rep('<script ', Math.ceil(MB / 8)),
    'repeated script src without end': rep('<script src=', Math.ceil(MB / 12)),
    'unclosed script attribute': `<script a="${'x'.repeat(MB)}`,
    'fetch calls with short targets': rep('fetch(a);', Math.ceil(MB / 9)),
    'fetch with spaces': `fetch${' '.repeat(MB)}`,
    'repeated fetch with spaces': rep('fetch     ', Math.ceil(MB / 10)),
    'open calls': rep('.open(', Math.ceil(MB / 6)),
    'open calls with a long method': rep('.open("GET', Math.ceil(MB / 10)),
    'unterminated fetch string': `fetch("${'x'.repeat(MB)}`,
    'fetch quotes': rep('fetch("', Math.ceil(MB / 7)),
    'many lines': rep('fetch(a)\n', Math.ceil(MB / 9)),
    'many request findings': rep('fetch("https://a.example/x");', Math.ceil(MB / 27)),
    // the repeat counts are not capped (so padding cannot hide a call): these shapes must still be linear
    'fetch then 1 MB of whitespace then a paren': `fetch${' '.repeat(MB)}(`,
    'fetch( then 1 MB of whitespace': `fetch(${' \t\n'.repeat(MB / 3 | 0)}`,
    'new then 1 MB of whitespace': `new${' '.repeat(MB)}`,
    'new then 1 MB of whitespace then WebSocket': `new${' '.repeat(MB)}WebSocket`,
    'repeated new with spaces': rep('new      ', Math.ceil(MB / 9)),
    'repeated new WebSocket with spaces': rep('new WebSocket      ', Math.ceil(MB / 19)),
    '.open( then 1 MB of whitespace': `.open(${' '.repeat(MB)}`,
    '.open("GET" then 1 MB of whitespace': `.open("GET"${' '.repeat(MB)},`,
    'repeated .open("GET" with spaces': rep('.open("GET"     ', Math.ceil(MB / 16)),
    'letters after .open("': `.open("${'a'.repeat(MB)}`,
    'keyword then 1 MB of whitespace': `token${' '.repeat(MB)}=`,
    'keyword = then 1 MB of whitespace': `token =${' '.repeat(MB)}"`,
    'repeated keyword with spaces': rep('token     ', Math.ceil(MB / 10)),
    'repeated keyword assignment': rep('token = "short"; ', Math.ceil(MB / 16)),
    'script then 1 MB of whitespace': `<script${' '.repeat(MB)}src="//x.example/a.js">`,
    'script src then 1 MB of whitespace': `<script src${' '.repeat(MB)}`,
    'repeated script src with spaces': rep('<script src      ', Math.ceil(MB / 17)),
    'repeated src inside one tag': `<script ${rep(' src   ', Math.ceil(MB / 6))}`,
    'fetch with alternating quote types': rep('fetch("a);fetch(\'b);fetch(`c);', Math.ceil(MB / 28)),
    'one 1 MB string literal': `fetch("${'a'.repeat(MB)}")`,
    'one 1 MB string literal with escapes': `fetch("${'\\"'.repeat(MB / 2 | 0)}")`,
    // the shape that took 64 s without the run-length guard: a keyword repeated in one word, then an assignment and a long run
    'token x 20000 then =" and letters': `${rep('token', 20000)}="${'a'.repeat(900_000)}`,
    'secret x 20000 then : and spaces': `${rep('secret', 20000)} : "${' '.repeat(900_000)}`,
    'jwt-like chain': rep('eyJabcdefghijk.', Math.ceil(MB / 15)),
    'dots': rep('a.', Math.ceil(MB / 2)),
};
for (const [name, text] of Object.entries(ADVERSARIAL)) {
    test(`runs in linear time on 1 MB: ${name}`, () => {
        const { ms, r } = timed(() => scanFrontEnd({ 'index.html': text }));
        assert.ok(ms < 100, `${name}: ${ms.toFixed(0)} ms`);
        assert.ok(r.problems.length <= MAX_FINDINGS, String(r.problems.length));
        const s = timed(() => scanSecretsOnly({ 'a.json': text }));
        assert.ok(s.ms < 100, `${name} (secrets only): ${s.ms.toFixed(0)} ms`);
    });
}
test('the number of findings is capped', () => {
    const r = scanFrontEnd({ 'a.js': rep('fetch(a);\n', 5000) });
    assert.equal(r.problems.length, MAX_FINDINGS);
});
test('line numbers stay right with the line index', () => {
    const r = scanFrontEnd({ 'a.js': 'a\n\n\nfetch(x)\nb\nfetch(y)' });
    assert.deepEqual(r.problems.map((p) => p.line), [4, 6]);
});
test('same findings as before on ordinary inputs (JWT, AQ., keyword assignment, split keyword spacing)', () => {
    const jwt = join('ey', 'JhbGciOiJIUzI1NiJ9') + '.' + join('ey', 'JzdWIiOiIxMjM0NTY3ODkwIn0') + '.abcdefghij1234';
    assert.deepEqual(problems(page(`x = "${jwt}"`)), ['hardcoded_secret']);
    assert.deepEqual(problems(page(`x = "eyJabc.eyJdef.ghi"`)), []);
    assert.deepEqual(problems(page(`x = "${join('A', 'Q.')}${'a'.repeat(30)}"`)), ['hardcoded_secret']);
    assert.deepEqual(problems(page(`const authToken :  "${'q8Zr2LmPv9Xc4Tb7Nw1Ed6Hy3'}"`)), ['hardcoded_secret']);
    assert.deepEqual(problems(page(`const authToken = 'short'`)), []);
    assert.deepEqual(problems({ 'index.html': '<script\n  type="module"\n src = "https://cdn.evil.com/x.js"></script>' }), ['external_script']);
    assert.deepEqual(problems({ 'index.html': '<script src="app.js"></script><script src="//cdn.evil.com/y.js"></script>' }), ['external_script']);
});
test('secrets in other text files are found by scanSecretsOnly (and nothing else is reported)', () => {
    const key = join('sk-', 'abcdefghijklmnopqrstuvwxyz123456');
    const r = scanSecretsOnly({ 'data.json': `{"a": "${key}"}`, 'notes.txt': 'fetch("https://evil.example/x")', 'ok.md': 'nothing' });
    assert.deepEqual(r.problems.map((p) => [p.kind, p.file, p.line]), [['hardcoded_secret', 'data.json', 1]]);
});
test('key-like names are found wherever the keyword sits in the identifier, including after a dash', () => {
    const v = 'q8Zr2LmPv9Xc4Tb7Nw1Ed6Hy3';
    for (const line of [`myTokenValue123 = "${v}"`, `x_token_api-key: "${v}"`, `const secretStuff_${'a'.repeat(100)}='${v}'`, `"auth_token":"${v}"`, `{ password : \`${v}\` }`]) assert.deepEqual(problems(page(line)), ['hardcoded_secret'], line);
    for (const line of [`myTokenValue123 = 'short'`, `token_${'a'.repeat(100)} + "${v}"`, `// token is ${v}`]) assert.deepEqual(problems(page(line)), [], line);
});

test('a keyword repeated inside one identifier is tested once (the run-length guard keeps the scan linear)', () => {
    const text = `${rep('token', 20000)}="${'a'.repeat(900_000)}`;
    const t = process.hrtime.bigint();
    const r = scanSecretsOnly({ 'a.json': text });
    const ms = Number(process.hrtime.bigint() - t) / 1e6;
    assert.ok(ms < 1000, `took ${ms.toFixed(0)} ms (64 000 ms without the guard)`);
    assert.equal(r.ok, true);
});
test('a long keyword run followed by a real assignment is still found', () => {
    const r = scanSecretsOnly({ 'a.json': `${rep('token', 2000)} = "q8Zr2LmPv9Xc4Tb7Nw1Ed6Hy3Ks0Ja5U"` });
    assert.equal(r.ok, false);
});
