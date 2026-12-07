// Verifies who signed a built APK, with the Android SDK's own apksigner, before the file is handed out.
//   - the signature must verify (apksigner exit 0) and there must be exactly one signer;
//   - when APK_SIGNER_SHA256 is set (the hex fingerprint of the export key), the signer must be that key. A build that fell back to
//     any other key, a debug key or a throwaway key is refused, not returned.
// Fails closed: a missing apksigner or an unreadable answer is an error.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const compare = (a, b) => { const pa = a.split('.').map(Number), pb = b.split('.').map(Number); for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0); return 0; };

/** APKSIGNER env var, else the newest build-tools/<v>/apksigner under the SDK. */
export function findApksigner(env = process.env) {
    if (env.APKSIGNER) return env.APKSIGNER;
    const homes = [env.ANDROID_HOME, env.ANDROID_SDK_ROOT, '/opt/android-sdk', env.HOME && path.join(env.HOME, 'Library/Android/sdk')].filter(Boolean);
    for (const home of homes) {
        const dir = path.join(home, 'build-tools');
        let versions;
        try { versions = fs.readdirSync(dir).filter((v) => /^\d+(\.\d+)*$/.test(v)).sort(compare).reverse(); } catch { continue; }
        for (const v of versions) { const p = path.join(dir, v, 'apksigner'); if (fs.existsSync(p)) return p; }
    }
    return null;
}

/** Pulls the signer fingerprints out of `apksigner verify --print-certs` text. */
export function parseSigners(text) {
    const out = [];
    for (const line of String(text).split(/\r?\n/)) {
        const m = /^Signer #(\d+) certificate SHA-256 digest:\s*([0-9a-fA-F]{64})\s*$/.exec(line);
        if (m) out.push(m[2].toLowerCase());
    }
    return out;
}

const norm = (h) => String(h || '').replace(/[^0-9a-fA-F]/g, '').toLowerCase();

/** Throws unless the APK verifies with exactly one signer (and that signer is `expectedSha256`, when given). Returns the fingerprint. */
export function verifySigner(apkPath, { expectedSha256 = process.env.APK_SIGNER_SHA256, env = process.env } = {}) {
    const tool = findApksigner(env);
    if (!tool) throw new Error('apksigner not found (set APKSIGNER or ANDROID_HOME)');
    let out;
    try { out = execFileSync(tool, ['verify', '--print-certs', apkPath], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { throw new Error(`signature check failed: ${String(e.stderr || e.message).split('\n')[0]}`); }
    const signers = parseSigners(out);
    if (signers.length !== 1) throw new Error(`signature check failed: expected one signer, found ${signers.length}`);
    const want = norm(expectedSha256);
    if (want) {
        if (want.length !== 64) throw new Error('signature check failed: APK_SIGNER_SHA256 is not a SHA-256 fingerprint');
        if (signers[0] !== want) throw new Error('signature check failed: signed with a key other than the export key');
    }
    return signers[0];
}
