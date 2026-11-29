import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRobots, MAX_RULES, MAX_RULE_LENGTH, MAX_PATH_LENGTH, matchRobotsPattern } from '../robots.js';

const fast = (fn, ms = 200) => { const t0 = performance.now(); const r = fn(); assert.ok(performance.now() - t0 < ms, `took ${performance.now() - t0} ms`); return r; };

test('M-1: a pattern with many wildcards against a long path returns at once (no regex backtracking)', () => {
    const r = parseRobots('User-agent: *\nDisallow: /*a*a*a*a*a*a*a*a*b');
    assert.equal(fast(() => r.allowed(`/${'a'.repeat(60)}contact`)), true);
    assert.equal(fast(() => r.allowed(`/${'a'.repeat(2000)}`)), true);
    assert.equal(fast(() => r.allowed(`/${'a'.repeat(60)}b`)), false);
    const nasty = parseRobots(`User-agent: *\nDisallow: /${'*a'.repeat(250)}b$`);
    assert.equal(fast(() => nasty.allowed(`/${'a'.repeat(2000)}`)), true);
});

test('M-1: caps on rules, rule length and path length', () => {
    const many = parseRobots(`User-agent: *\n${Array.from({ length: MAX_RULES + 500 }, (_, i) => `Disallow: /r${i}x`).join('\n')}`);
    assert.equal(many.allowed("/r0x"), false); assert.equal(many.allowed(`/r${MAX_RULES + 10}x`), true, 'rules past the cap are ignored');
    const long = parseRobots(`User-agent: *\nDisallow: /${'x'.repeat(MAX_RULE_LENGTH + 10)}`);
    assert.equal(long.allowed(`/${'x'.repeat(MAX_RULE_LENGTH + 10)}`), true, 'a rule longer than the cap is ignored');
    const all = parseRobots('User-agent: *\nDisallow: /');
    assert.equal(all.allowed(`/${'a'.repeat(MAX_PATH_LENGTH + 1)}`), false, 'a path longer than the cap is never fetched');
});

test('matcher semantics: prefix by default, * matches anything, $ anchors the end, greedy leftmost is correct', () => {
    const m = matchRobotsPattern;
    assert.equal(m('/a', '/abc'), true); assert.equal(m('/a$', '/abc'), false); assert.equal(m('/a$', '/a'), true);
    assert.equal(m('/*.pdf$', '/x/y.pdf'), true); assert.equal(m('/*.pdf$', '/x/y.pdf?z'), false);
    assert.equal(m('/a*b*c', '/aXbYc'), true); assert.equal(m('/a*b*c', '/aXcYb'), false);
    assert.equal(m('/a*a$', '/aa'), true); assert.equal(m('/a*a$', '/a'), false); assert.equal(m('/*a$', '/ba'), true);
    assert.equal(m('/*', '/'), true); assert.equal(m('/', '/x'), true); assert.equal(m('*', ''), true);
    assert.equal(m('/ab*ab$', '/abab'), true); assert.equal(m('/ab*ab$', '/ab'), false);
});

test('S-5 survivor: an Allow and a Disallow of the same length: Allow wins the tie', () => {
    assert.equal(parseRobots('User-agent: *\nDisallow: /page\nAllow: /page').allowed('/page'), true);
    assert.equal(parseRobots('User-agent: *\nAllow: /page\nDisallow: /page').allowed('/page'), true);
    assert.equal(parseRobots('User-agent: *\nDisallow: /pages\nAllow: /page').allowed('/pages'), false, 'the longer rule wins');
});

test('S-7: CR-only and CRLF line endings are read; the product token matches with a version suffix; other groups are ignored', () => {
    assert.equal(parseRobots('User-agent: *\rDisallow: /private\r').allowed('/private/x'), false);
    assert.equal(parseRobots('User-agent: *\r\nDisallow: /private\r\n').allowed('/private/x'), false);
    assert.equal(parseRobots('User-agent: VibeBuildVerify/1.0\nDisallow: /').allowed('/x'), false);
    assert.equal(parseRobots('User-agent: vibebuildverify\nDisallow: /\nUser-agent: *\nAllow: /').allowed('/x'), false, 'our own group wins over *');
    assert.equal(parseRobots('User-agent: vibebuildverifyx\nDisallow: /').allowed('/x'), true, 'a longer name is a different bot');
    assert.equal(parseRobots('User-agent: vibe\nDisallow: /').allowed('/x'), true);
});
