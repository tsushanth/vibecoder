// Helpers for the Google Play export (POST /build-aab, design option A: Play App Signing with a per-app upload key we never keep).
//
//   - The creator's upload key lives only in a 0700 temp folder for the length of one build and is wiped in the route's finally.
//   - Passwords reach keytool, jarsigner and Gradle through environment variables only, never on a command line that `ps` shows.
//   - Nothing here logs a password, the key file or its bytes. Errors carry fixed codes, not tool output.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export const UPLOAD_ALIAS = 'upload';
export const KEY_VALIDITY_DAYS = 10950;
export const KEY_SIZE = 4096;
export const PASSWORD_LENGTH = 24;
// Google Play's target API level for new apps and app updates (Android 16, API 36, since 31 Aug 2026). AAB_TARGET_SDK overrides it.
export const PLAY_TARGET_SDK = 36;

// Java keywords and literals: a package segment may not be one of them.
const JAVA_RESERVED = new Set(('abstract assert boolean break byte case catch char class const continue default do double else enum extends final ' +
    'finally float for goto if implements import instanceof int interface long native new package private protected public return short static ' +
    'strictfp super switch synchronized this throw throws transient try void volatile while true false null _ var record yield sealed permits').split(' '));
const SEGMENT = /^[a-z][a-z0-9_]*$/;

/** The package an export gets when the creator does not pick one: com.vibebuild.app.a<first 20 letters/digits of the project id>. */
export function defaultPackageName(projectId) {
    return `com.vibebuild.app.a${String(projectId || 'app').replace(/[^a-zA-Z0-9]/g, '').substring(0, 20).toLowerCase()}`;
}

/**
 * Checks a package name the creator picked. Returns null when it may be used, else a short reason code:
 * package_format (Java package rules, lowercase, 2+ segments, max 100), package_reserved (com.vibebuild.* other than this
 * project's default), package_example (com.example.*, which Google Play refuses).
 */
export function packageNameProblem(name, projectId) {
    if (typeof name !== 'string' || name.length === 0 || name.length > 100) return 'package_format';
    const parts = name.split('.');
    if (parts.length < 2) return 'package_format';
    for (const p of parts) if (!SEGMENT.test(p) || JAVA_RESERVED.has(p)) return 'package_format';
    if ((name === 'com.vibebuild' || name.startsWith('com.vibebuild.')) && name !== defaultPackageName(projectId)) return 'package_reserved';
    if (name === 'com.example' || name.startsWith('com.example.')) return 'package_example';
    return null;
}

/** A random password of `len` letters and digits (no symbols, so it survives copy and paste from the README). */
export function randomPassword(len = PASSWORD_LENGTH) {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    let out = '';
    while (out.length < len) {
        for (const b of crypto.randomBytes(len * 2)) {
            if (b < 256 - (256 % chars.length)) out += chars[b % chars.length];
            if (out.length === len) break;
        }
    }
    return out;
}

/** The certificate's CN: the app name kept to letters, digits, spaces, dots and dashes, so it needs no DN escaping. */
export function dnFor(appName) {
    const cn = String(appName || '').normalize('NFKD').replace(/[^A-Za-z0-9 .-]/g, '').replace(/\s+/g, ' ').trim().substring(0, 60);
    return `CN=${cn || 'App'}`;
}

/** Key alias check for a creator-supplied key: printable, no control characters, at most 128. */
export const validAlias = (a) => typeof a === 'string' && a.length >= 1 && a.length <= 128 && /^[\x21-\x7e][\x20-\x7e]*$/.test(a);
export const validPassword = (p) => typeof p === 'string' && p.length >= 6 && p.length <= 128 && !/[\0\r\n]/.test(p);
export const MAX_KEYSTORE_BYTES = 64 * 1024;

export class KeyInvalidError extends Error { constructor() { super('key_invalid'); this.code = 'key_invalid'; } }

const PASS_ENV = 'VIBE_AAB_STORE_PASS';
const toolEnv = (password, env = process.env) => ({ ...env, [PASS_ENV]: password });
const run = (tool, args, password, opts = {}) => execFileSync(tool, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000, env: toolEnv(password, opts.env), ...opts.exec });

/** Pulls the SHA-256 certificate fingerprint (64 lowercase hex) out of `keytool -list -v` or `keytool -printcert` text. */
export function parseSha256(text) {
    const m = /SHA-?256:\s*((?:[0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2})/.exec(String(text));
    return m ? m[1].replace(/:/g, '').toLowerCase() : null;
}

/** 64 hex -> AA:BB:... (the form Play Console shows). */
export const colonHex = (hex) => String(hex).toUpperCase().match(/.{2}/g).join(':');

/** Makes a new upload key in `dir` (which must already be a private 0700 folder). Returns { jksPath, password, alias, sha256 }. */
export function generateUploadKey(dir, appName, { keytool = 'keytool', env } = {}) {
    const jksPath = path.join(dir, 'upload-key.jks');
    const password = randomPassword();
    run(keytool, ['-genkeypair', '-keystore', jksPath, '-storetype', 'PKCS12', '-alias', UPLOAD_ALIAS, '-keyalg', 'RSA', '-keysize', String(KEY_SIZE),
        '-validity', String(KEY_VALIDITY_DAYS), '-dname', dnFor(appName), `-storepass:env`, PASS_ENV, `-keypass:env`, PASS_ENV], password, { env });
    fs.chmodSync(jksPath, 0o600);
    const sha256 = inspectKey(jksPath, password, UPLOAD_ALIAS, { keytool, env });
    return { jksPath, password, alias: UPLOAD_ALIAS, sha256 };
}

/**
 * Writes a creator's key (base64) into `dir` and proves it opens: the store password opens the store, the alias names a private-key
 * entry, and the same password unlocks that key (Gradle signs with one password for both). Throws KeyInvalidError for anything else.
 */
export function useCreatorKey(dir, key, { keytool = 'keytool', env } = {}) {
    if (!key || typeof key !== 'object' || typeof key.jks !== 'string' || !validPassword(key.password) || !validAlias(key.alias)) throw new KeyInvalidError();
    const bytes = Buffer.from(key.jks, 'base64');
    if (bytes.length < 32 || bytes.length > MAX_KEYSTORE_BYTES) throw new KeyInvalidError();
    const jksPath = path.join(dir, 'upload-key.jks');
    fs.writeFileSync(jksPath, bytes, { mode: 0o600 });
    const sha256 = inspectKey(jksPath, key.password, key.alias, { keytool, env });
    return { jksPath, password: key.password, alias: key.alias, sha256 };
}

/** Fingerprint of the key entry `alias`; throws KeyInvalidError when the password or alias is wrong or the entry has no private key. */
export function inspectKey(jksPath, password, alias, { keytool = 'keytool', env } = {}) {
    let listed;
    try { listed = run(keytool, ['-list', '-v', '-keystore', jksPath, '-alias', alias, '-storepass:env', PASS_ENV], password, { env }); }
    catch { throw new KeyInvalidError(); }
    if (!/Entry type:\s*PrivateKeyEntry/i.test(listed)) throw new KeyInvalidError();
    const sha256 = parseSha256(listed);
    if (!sha256) throw new KeyInvalidError();
    // The key itself must open with the same password: a certificate request needs the private key and goes to stdout (discarded).
    try { run(keytool, ['-certreq', '-keystore', jksPath, '-alias', alias, '-storepass:env', PASS_ENV, '-keypass:env', PASS_ENV], password, { env }); }
    catch { throw new KeyInvalidError(); }
    return sha256;
}

/**
 * Checks a built AAB: `jarsigner -verify` must say "jar verified." and the one signer must be `sha256` (the upload key).
 * Returns { verified: true, signer }. Throws with a fixed message otherwise.
 */
export function verifyAab(aabPath, sha256, { jarsigner = 'jarsigner', keytool = 'keytool', env } = {}) {
    let out;
    try { out = execFileSync(jarsigner, ['-verify', aabPath], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000, env: env || process.env }); }
    catch { throw new Error('bundle signature check failed'); }
    if (!/jar verified\./.test(out)) throw new Error('bundle signature check failed');
    let certs;
    try { certs = execFileSync(keytool, ['-printcert', '-jarfile', aabPath], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000, env: env || process.env }); }
    catch { throw new Error('bundle signer could not be read'); }
    const signers = (certs.match(/^Signer #\d+/gm) || []).length;
    const signer = parseSha256(certs);
    if (signers > 1) throw new Error('bundle has more than one signer');
    if (!signer || signer !== sha256) throw new Error('bundle was signed with another key');
    return { verified: true, signer };
}

/** Sets compileSdk and targetSdk in a template's app/build.gradle.kts. Throws when the template has no single line for either. */
export function applyTargetSdk(gradleText, sdk) {
    if (!Number.isInteger(sdk) || sdk < 34 || sdk > 99) throw new Error('invalid target sdk');
    let out = gradleText;
    for (const key of ['compileSdk', 'targetSdk']) {
        const re = new RegExp(`^(\\s*${key}\\s*=\\s*)\\d+`, 'm');
        if ((out.match(new RegExp(`^\\s*${key}\\s*=\\s*\\d+`, 'gm')) || []).length !== 1) throw new Error(`template has no single ${key} line`);
        out = out.replace(re, `$1${sdk}`);
    }
    return out;
}

/** Sets the applicationId. Throws when the template's placeholder is missing. */
export function applyPackageName(gradleText, pkg) {
    const from = 'applicationId = "com.vibebuild.export"';
    if (!gradleText.includes(from)) throw new Error('template has no applicationId placeholder');
    return gradleText.replace(from, `applicationId = "${pkg}"`);
}

/** The README that goes with the bundle. `secrets` (alias + password) are written only for a first export, which also ships the key. */
export function buildReadme({ appName, packageName, versionCode, sha256, targetSdk, alias, password, firstExport }) {
    const fp = colonHex(sha256);
    const lines = [
        `${appName}: Google Play bundle`,
        '',
        `Package name: ${packageName}`,
        `Version code: ${versionCode}`,
        `Target SDK: ${targetSdk}`,
        `Upload key certificate SHA-256: ${fp}`,
        '',
    ];
    if (firstExport) {
        lines.push(
            'YOUR UPLOAD KEY (keep it safe, VibeBuild does not keep a copy)',
            '',
            'File: upload-key.jks (PKCS12 keystore)',
            `Key alias: ${alias}`,
            `Password (keystore and key): ${password}`,
            '',
            'Store upload-key.jks and this password somewhere safe, such as a password manager. You need both for every update.',
            'VibeBuild does not keep the key or the password. If you lose them, see "If you lose the upload key" below.',
            '',
            'Files in this download:',
            '  app-release.aab   the app bundle to upload to Google Play',
            '  upload-key.jks    your upload key',
            '  README.txt        this file',
            '',
            'Publish on Google Play (first release)',
            '1. Open Google Play Console (play.google.com/console) and create the app.',
            '2. Go to Test and release > Production (or a testing track) and create a new release.',
            '3. When asked about app signing, keep "Play App Signing" on (let Google create and manage the app signing key).',
            '4. Upload app-release.aab. Google records the key that signed it as your upload key.',
            '5. Fill in the store listing, content rating, data safety and pricing pages, then send the release for review.',
            '',
            `The package name ${packageName} is permanent on Google Play. Every update must use the same package name.`,
            '',
            'Publish an update',
            'In VibeBuild choose "Download for Google Play" again and attach upload-key.jks with its password.',
            'Upload the new app-release.aab as a new release in Play Console. Each download has a higher version code.',
        );
    } else {
        lines.push(
            'This bundle is signed with the upload key you attached. VibeBuild did not keep the key or its password.',
            '',
            'Files in this download:',
            '  app-release.aab   the app bundle to upload to Google Play',
            '  README.txt        this file',
            '',
            'Publish this update',
            '1. Open Google Play Console (play.google.com/console) and select the app.',
            '2. Go to Test and release > Production (or a testing track) and create a new release.',
            '3. Upload app-release.aab, add release notes, then send the release for review.',
            '',
            `Check that the upload key certificate SHA-256 above matches the one shown in Play Console under Test and release > App integrity > App signing.`,
        );
    }
    lines.push(
        '',
        'If you lose the upload key',
        'With Play App Signing on, Google keeps the app signing key, so a lost upload key can be replaced:',
        '1. Make a new upload key (for example: keytool -genkeypair -keystore new-upload-key.jks -alias upload -keyalg RSA -keysize 4096 -validity 10950).',
        '2. Export its certificate: keytool -export -rfc -keystore new-upload-key.jks -alias upload -file upload_certificate.pem',
        '3. In Play Console open Test and release > App integrity > App signing and choose "Request upload key reset", then attach upload_certificate.pem.',
        '4. When Google confirms the reset, attach the new key in VibeBuild for your next update.',
        'More: https://support.google.com/googleplay/android-developer/answer/9842756',
        '',
    );
    return lines.join('\n');
}

/** A plain zip (deflate) of [{ name, data: Buffer }]. */
export function zipFiles(files) {
    const locals = [], central = [];
    let offset = 0;
    for (const f of files) {
        const name = Buffer.from(f.name, 'utf8');
        const data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data);
        const deflated = zlib.deflateRawSync(data);
        const crc = zlib.crc32(data) >>> 0;
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
        local.writeUInt32LE(0, 10); local.writeUInt32LE(crc, 14); local.writeUInt32LE(deflated.length, 18); local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
        locals.push(local, name, deflated);
        const c = Buffer.alloc(46);
        c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10);
        c.writeUInt32LE(0, 12); c.writeUInt32LE(crc, 16); c.writeUInt32LE(deflated.length, 20); c.writeUInt32LE(data.length, 24);
        c.writeUInt16LE(name.length, 28); c.writeUInt32LE(offset, 42);
        central.push(c, name);
        offset += 30 + name.length + deflated.length;
    }
    const cd = Buffer.concat(central);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(files.length, 8); eocd.writeUInt16LE(files.length, 10);
    eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, cd, eocd]);
}

/** Permission lines (aapt2 text form) read from a merged AndroidManifest.xml, so check-apk-permissions' rule can judge an AAB build. */
export function manifestPermissionText(manifestXml, pkg) {
    const lines = [`package: name='${pkg}'`];
    for (const m of String(manifestXml).matchAll(/<uses-permission(?:-sdk-23)?\b[^>]*?android:name="([^"]+)"[^>]*>/g)) {
        if (/tools:node="remove"/.test(m[0])) continue;
        lines.push(`uses-permission: name='${m[1]}'`);
    }
    for (const m of String(manifestXml).matchAll(/<permission\b[^>]*?android:name="([^"]+)"[^>]*>/g)) lines.push(`permission: name='${m[1]}'`);
    return lines.join('\n');
}

/** The merged release manifest under app/build/intermediates (AGP puts it in a version-dependent folder). null when not found. */
export function findMergedManifest(projectDir) {
    const root = path.join(projectDir, 'app', 'build', 'intermediates');
    const stack = [root];
    const hits = [];
    while (stack.length) {
        const d = stack.pop();
        let entries;
        try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
        for (const e of entries) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) stack.push(p);
            else if (e.name === 'AndroidManifest.xml' && /merged_manifests?[/\\]release/.test(p)) hits.push(p);
        }
    }
    hits.sort((a, b) => a.length - b.length);
    return hits[0] || null;
}
