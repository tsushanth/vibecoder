// Helpers for the APK export. The host is the origin the exported app is served from (https://<host>/), which must be a
// platform subdomain: the proxy only accepts requests whose Origin is the app's own <app>.<base domain>.
const HOST = /^[a-z0-9][a-z0-9-]{1,60}[a-z0-9]\.vibebuild\.cc$/;

export const validApkHost = (h) => typeof h === 'string' && HOST.test(h);

/** Sets the vibe_host string in the template's strings.xml. Throws if the template no longer has the placeholder. */
export function applyApkHost(stringsXml, host) {
    if (!validApkHost(host)) throw new Error('invalid apk host');
    const re = /(<string name="vibe_host" translatable="false">)(<\/string>)/;
    if (!re.test(stringsXml)) throw new Error('template has no vibe_host placeholder');
    return stringsXml.replace(re, `$1${host}$2`);
}

const CAP_PLACEHOLDER = '__VIBE_HOST__';

/**
 * Fills the host placeholder of the Capacitor template's capacitor.config.json (server.hostname) and returns the new JSON text.
 * The host must pass validApkHost. The result is also checked against the invariants that keep the native bridge scoped to
 * that one origin: https scheme, no server.url, no allowNavigation entries, no cleartext. A template that drifts from
 * them throws instead of producing an APK.
 */
export function applyCapacitorHost(configJson, host) {
    if (!validApkHost(host)) throw new Error('invalid apk host');
    let cfg;
    try { cfg = JSON.parse(configJson); } catch { throw new Error('capacitor config is not valid JSON'); }
    const server = cfg && typeof cfg === 'object' ? cfg.server : undefined;
    if (!server || typeof server !== 'object' || server.hostname !== CAP_PLACEHOLDER) throw new Error('template has no hostname placeholder');
    if (server.androidScheme !== 'https') throw new Error('capacitor config must use the https scheme');
    if (server.url !== undefined) throw new Error('capacitor config must not set server.url');
    if (server.allowNavigation !== undefined && !(Array.isArray(server.allowNavigation) && server.allowNavigation.length === 0)) throw new Error('capacitor config must not set server.allowNavigation');
    if (server.cleartext === true) throw new Error('capacitor config must not allow cleartext');
    server.hostname = host;
    return JSON.stringify(cfg, null, 2) + '\n';
}

// Every export gets a versionCode that only goes up: the seconds since 2024-01-01 at build time. The two templates used to
// carry fixed codes (legacy 1, Capacitor 2), so a legacy export could never install over a Capacitor export of the same app;
// with a build-time code, an export always installs over an older export of the same app, whichever shell either one used.
// Seconds since 2024 stay below Android's limit (2,100,000,000) until about 2090.
const VERSION_EPOCH_MS = Date.UTC(2024, 0, 1);
const MIN_VERSION_CODE = 3; // above the fixed codes 1 and 2 of exports made before this change

export function exportVersionCode(nowMs = Date.now()) {
    return Math.max(MIN_VERSION_CODE, Math.floor((nowMs - VERSION_EPOCH_MS) / 1000));
}

/** Sets versionCode in a template's app/build.gradle.kts. Throws when the template has no single `versionCode = <n>` line. */
export function applyVersionCode(gradleText, code) {
    if (!Number.isInteger(code) || code < MIN_VERSION_CODE || code > 2100000000) throw new Error('invalid versionCode');
    const re = /^(\s*versionCode\s*=\s*)\d+/m;
    if ((gradleText.match(/^\s*versionCode\s*=\s*\d+/gm) || []).length !== 1) throw new Error('template has no single versionCode line');
    return gradleText.replace(re, `$1${code}`);
}
