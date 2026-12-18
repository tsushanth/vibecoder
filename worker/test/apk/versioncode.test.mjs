import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { applyVersionCode, exportVersionCode } from '../../lib/apk.js';

const LEGACY = fs.readFileSync(new URL('../../apk-template/app/build.gradle.kts', import.meta.url), 'utf8');
const CAP = fs.readFileSync(new URL('../../apk-template-capacitor/app/build.gradle.kts', import.meta.url), 'utf8');
const SERVER = fs.readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
const codeOf = (g) => Number(g.match(/^\s*versionCode\s*=\s*(\d+)/m)[1]);

test('the export versionCode only goes up and is above the old fixed codes 1 and 2', () => {
    const a = exportVersionCode(Date.UTC(2026, 11, 16, 22, 0, 0));
    const b = exportVersionCode(Date.UTC(2026, 11, 16, 22, 0, 1));
    assert.ok(a > 2 && b > a, `${a} ${b}`);
    assert.equal(exportVersionCode(Date.UTC(2020, 0, 1)), 3); // a clock before 2024 still gives a code above 2
    assert.ok(exportVersionCode(Date.UTC(2089, 0, 1)) < 2100000000);
});

test('both templates get the same build-time code, so switching shells never ships a lower versionCode', () => {
    const code = exportVersionCode(Date.UTC(2026, 11, 16));
    const legacy = applyVersionCode(LEGACY, code);
    const cap = applyVersionCode(CAP, code);
    assert.equal(codeOf(legacy), code);
    assert.equal(codeOf(cap), code);
    assert.equal(legacy.replace(String(code), '1'), LEGACY); // nothing else changes
    assert.equal(cap.replace(String(code), '2'), CAP);
    // a later legacy export installs over an earlier Capacitor export of the same app
    assert.ok(codeOf(applyVersionCode(LEGACY, exportVersionCode(Date.UTC(2026, 11, 17)))) > codeOf(cap));
});

test('applyVersionCode refuses bad input instead of building an APK with a wrong code', () => {
    assert.throws(() => applyVersionCode(LEGACY, 2), /invalid/);
    assert.throws(() => applyVersionCode(LEGACY, 1.5), /invalid/);
    assert.throws(() => applyVersionCode(LEGACY, 2100000001), /invalid/);
    assert.throws(() => applyVersionCode('android {}', 100), /single versionCode/);
    assert.throws(() => applyVersionCode('versionCode = 1\nversionCode = 2', 100), /single versionCode/);
});

test('the build route sets the code for both shells', () => {
    assert.match(SERVER, /applyVersionCode\(fs\.readFileSync\(appGradle, 'utf-8'\)[^\n]*exportVersionCode\(\)\)/);
});
