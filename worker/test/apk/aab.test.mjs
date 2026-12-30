// Google Play export helpers (lib/aab.js). Keys are generated at test time in a temp folder and removed after; none is committed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import {
    defaultPackageName, packageNameProblem, randomPassword, dnFor, parseSha256, colonHex, buildReadme, zipFiles, applyTargetSdk,
    applyPackageName, manifestPermissionText, generateUploadKey, useCreatorKey, inspectKey, KeyInvalidError, UPLOAD_ALIAS, PLAY_TARGET_SDK,
} from '../../lib/aab.js';
import { checkPermissions } from '../../scripts/check-apk-permissions.mjs';

const PID = '0f8e2b6c-1234-4abc-9def-001122334455';
const SERVER = fs.readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
const CAP_GRADLE = fs.readFileSync(new URL('../../apk-template-capacitor/app/build.gradle.kts', import.meta.url), 'utf8');
const hasKeytool = (() => { try { execFileSync('keytool', ['-help'], { stdio: 'ignore' }); return true; } catch { return false; } })();

test('default package: com.vibebuild.app.a + the first 20 letters/digits of the project id, as the APK export uses', () => {
    assert.equal(defaultPackageName(PID), 'com.vibebuild.app.a0f8e2b6c12344abc9def');
    assert.equal(packageNameProblem(defaultPackageName(PID), PID), null);
});

test('package rules: Java package syntax, lowercase, 2+ segments, at most 100 characters', () => {
    for (const ok of ['com.acme.todo', 'io.github.jane_doe.app2', 'de.x', 'com.a1.b_c']) assert.equal(packageNameProblem(ok, PID), null, ok);
    const bad = ['', 'todo', 'Com.acme.app', 'com.Acme.app', 'com..app', '.com.app', 'com.app.', 'com.1app.x', 'com._app', 'com.acme-co.app',
        'com.new.app', 'com.acme.class', 'com.true.x', 'com.acme.app ', 'com.acme/app', 'com.ä.app', `com.${'a'.repeat(97)}`, null, 42, ['com.a.b']];
    for (const b of bad) assert.equal(packageNameProblem(b, PID), 'package_format', JSON.stringify(b));
    assert.equal(packageNameProblem(`com.${'a'.repeat(96)}`, PID), null); // exactly 100
});

test('com.vibebuild.* is ours: only this project\'s own default is allowed; com.example is refused (Google Play rejects it)', () => {
    assert.equal(packageNameProblem('com.vibebuild.app.aother', PID), 'package_reserved');
    assert.equal(packageNameProblem('com.vibebuild.myapp', PID), 'package_reserved');
    assert.equal(packageNameProblem('com.vibebuild', PID), 'package_reserved');
    assert.equal(packageNameProblem(defaultPackageName('another-project'), PID), 'package_reserved');
    assert.equal(packageNameProblem('com.vibebuildx.app', PID), null);
    assert.equal(packageNameProblem('com.example.app', PID), 'package_example');
});

test('passwords: 24 letters and digits, different every time', () => {
    const a = randomPassword(), b = randomPassword();
    assert.match(a, /^[A-Za-z0-9]{24}$/);
    assert.notEqual(a, b);
});

test('certificate name: the app name without characters that would need DN escaping', () => {
    assert.equal(dnFor('Bean Counter'), 'CN=Bean Counter');
    assert.equal(dnFor('A, B=C; "D" <E>'), 'CN=A BC D E');
    assert.equal(dnFor('!!!'), 'CN=App');
});

test('fingerprints parse from keytool text and print in Play Console form', () => {
    const hex = 'ab'.repeat(32);
    assert.equal(parseSha256(`Certificate fingerprints:\n\t SHA1: 00\n\t SHA256: ${colonHex(hex)}\n`), hex);
    assert.equal(colonHex('0a1b'), '0A:1B');
    assert.equal(parseSha256('nothing'), null);
});

test('template edits: target and compile SDK set to Play\'s level, package placeholder replaced; drifted templates throw', () => {
    assert.ok(PLAY_TARGET_SDK >= 36, 'Google Play requires API 36 for new apps and updates since 31 Aug 2026');
    const g = applyTargetSdk(applyPackageName(CAP_GRADLE, 'com.acme.todo'), 36);
    assert.match(g, /^\s*compileSdk = 36$/m);
    assert.match(g, /^\s*targetSdk = 36$/m);
    assert.match(g, /applicationId = "com\.acme\.todo"/);
    assert.throws(() => applyTargetSdk('android {}', 36), /compileSdk/);
    assert.throws(() => applyPackageName('android {}', 'com.a.b'), /placeholder/);
    assert.throws(() => applyTargetSdk(CAP_GRADLE, 33), /invalid/);
});

test('merged-manifest permissions feed the same allow-list rule as the APK check', () => {
    const xml = `<manifest><uses-permission android:name="android.permission.INTERNET" /><uses-permission android:name="android.permission.VIBRATE"/>
        <uses-permission android:name="android.permission.READ_MEDIA_IMAGES" tools:node="remove" />
        <permission android:name="com.acme.todo.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION" android:protectionLevel="signature" /></manifest>`;
    assert.equal(checkPermissions(manifestPermissionText(xml, 'com.acme.todo'), { camera: false, location: false }).ok, true);
    const extra = xml.replace('</manifest>', '<uses-permission android:name="android.permission.READ_CONTACTS" /></manifest>');
    assert.deepEqual(checkPermissions(manifestPermissionText(extra, 'com.acme.todo'), { camera: false, location: false }).violations, ['unexpected permission: android.permission.READ_CONTACTS']);
});

const readmeArgs = { appName: 'Bean Counter', packageName: 'com.acme.beans', versionCode: 94600000, sha256: 'cd'.repeat(32), targetSdk: 36, alias: 'upload', password: randomPassword() }; // made at test time

test('README, first export: alias, password, fingerprint, package, versionCode, Play App Signing steps and the reset path', () => {
    const r = buildReadme({ ...readmeArgs, firstExport: true });
    for (const s of ['Package name: com.acme.beans', 'Version code: 94600000', 'Target SDK: 36', `Upload key certificate SHA-256: ${colonHex('cd'.repeat(32))}`,
        'Key alias: upload', `Password (keystore and key): ${readmeArgs.password}`, 'upload-key.jks', 'keep "Play App Signing" on', 'Request upload key reset',
        'VibeBuild does not keep'])
        assert.ok(r.includes(s), s);
});

test('README, update: the same facts minus every secret and without the key file', () => {
    const r = buildReadme({ ...readmeArgs, firstExport: false });
    assert.ok(r.includes('Package name: com.acme.beans'));
    assert.ok(r.includes('Request upload key reset'));
    assert.ok(!r.includes(readmeArgs.password));
    assert.ok(!/Key alias:|Password|upload-key\.jks {2}/.test(r));
});

test('zip: entries come back out byte for byte', () => {
    const files = [{ name: 'app-release.aab', data: Buffer.from('PK fake bundle') }, { name: 'README.txt', data: Buffer.from('hello') }];
    const z = zipFiles(files);
    assert.equal(z.readUInt32LE(0), 0x04034b50);
    let off = 0;
    for (const f of files) {
        const nameLen = z.readUInt16LE(off + 26), size = z.readUInt32LE(off + 18);
        assert.equal(z.subarray(off + 30, off + 30 + nameLen).toString(), f.name);
        const data = zlib.inflateRawSync(z.subarray(off + 30 + nameLen, off + 30 + nameLen + size));
        assert.deepEqual(data, f.data);
        off += 30 + nameLen + size;
    }
});

test('route: shares the APK slot, uses the Capacitor template, passes the key by environment only and wipes the temp folder', () => {
    const route = SERVER.slice(SERVER.indexOf("app.post('/build-aab'"), SERVER.indexOf('// Start', SERVER.indexOf("app.post('/build-aab'")));
    assert.match(route, /activeApkBuilds >= 1/);
    assert.match(route, /activeApkBuilds\+\+/);
    assert.match(route, /activeApkBuilds--/);
    assert.match(route, /APK_TEMPLATE_DIR_CAPACITOR/);
    assert.doesNotMatch(route, /APK_TEMPLATE_DIR\b(?!_)/);
    assert.match(route, /fs\.mkdtempSync/);
    assert.match(route, /finally \{[\s\S]*fs\.rmSync\(root, \{ recursive: true, force: true \}\)/);
    assert.match(route, /execSync\('\.\/gradlew --no-daemon --no-build-cache bundleRelease'/);
    assert.match(route, /APK_KEYSTORE_PASSWORD: signing\.password/);
    // nothing secret goes into a log line or onto a command line
    for (const line of route.split('\n').filter((l) => /console\.(log|error|warn)/.test(l))) assert.doesNotMatch(line, /password|signing|key\b|jks/i, line);
    assert.doesNotMatch(route, /execSync\((['`])[^'`]*(password|signing)/i);
    assert.match(route, /code: 'key_invalid'/);
});

test('route: the zip holds the key only for a first export', () => {
    assert.match(SERVER, /if \(firstExport\) files\.push\(\{ name: 'upload-key\.jks'/);
});

test('keys: a generated upload key opens; a wrong password or alias is key_invalid; nothing secret reaches stdout or stderr', { skip: !hasKeytool && 'keytool not installed' }, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aab-test-'));
    const logs = [];
    const orig = { log: console.log, error: console.error, warn: console.warn };
    for (const k of Object.keys(orig)) console[k] = (...a) => logs.push(a.join(' '));
    try {
        const k = generateUploadKey(dir, 'Bean Counter');
        assert.equal(k.alias, UPLOAD_ALIAS);
        assert.match(k.sha256, /^[0-9a-f]{64}$/);
        assert.equal((fs.statSync(k.jksPath).mode & 0o777), 0o600);
        assert.equal(inspectKey(k.jksPath, k.password, 'upload'), k.sha256);
        const jks = fs.readFileSync(k.jksPath).toString('base64');
        const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'aab-test-'));
        try {
            assert.equal(useCreatorKey(dir2, { jks, password: k.password, alias: 'upload' }).sha256, k.sha256);
            assert.throws(() => useCreatorKey(dir2, { jks, password: 'wrong-password', alias: 'upload' }), KeyInvalidError);
            assert.throws(() => useCreatorKey(dir2, { jks, password: k.password, alias: 'nope' }), KeyInvalidError);
            assert.throws(() => useCreatorKey(dir2, { jks: 'bm90IGEga2V5c3RvcmUgYXQgYWxsLCBqdXN0IHRleHQgYnl0ZXM=', password: k.password, alias: 'upload' }), KeyInvalidError);
            assert.throws(() => useCreatorKey(dir2, { jks, password: '', alias: 'upload' }), KeyInvalidError);
        } finally { fs.rmSync(dir2, { recursive: true, force: true }); }
        assert.ok(!logs.join('\n').includes(k.password));
    } finally {
        Object.assign(console, orig);
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
