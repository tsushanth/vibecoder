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

// ---- device permissions of the default (WebView) shell. It can only ask the person for a permission its manifest declares, so
// each is declared only for an app whose own code uses the capability: other exports keep INTERNET alone.
const PLATFORM_FILE = /(^|\/)(vibe|vibe-verify|vibedata|hooks)\.js$/i; // they mention these APIs whether or not the app calls them
export const APK_CODE_FILE = /\.(html?|js|mjs)$/i;

/** files: [{ name, text }] of the bundle. Text matching: a false positive declares a permission that is then never asked for. */
export function deviceUse(files) {
    const code = files.filter((f) => APK_CODE_FILE.test(f.name) && !PLATFORM_FILE.test(f.name)).map((f) => f.text).join('\n');
    const media = /\bgetUserMedia\b/.test(code);
    const video = /\bvideo\s*:(?!\s*false)|\{\s*video\s*[,}]|\bfacingMode\b/.test(code);
    const audio = /\baudio\s*:(?!\s*false)|[{,]\s*audio\s*\}/.test(code);
    return {
        // constraints built elsewhere name neither: declare both
        camera: media && (video || !audio),
        microphone: media && (audio || !video),
        location: /\b(getCurrentPosition|watchPosition)\b|\bdevice\s*\??\.\s*geolocation\b/.test(code),
    };
}

const DEVICE_MANIFEST = {
    camera: { permissions: ['CAMERA'], features: ['camera', 'camera.autofocus'] },
    microphone: { permissions: ['RECORD_AUDIO', 'MODIFY_AUDIO_SETTINGS'], features: ['microphone'] },
    location: { permissions: ['ACCESS_COARSE_LOCATION', 'ACCESS_FINE_LOCATION'], features: ['location', 'location.gps', 'location.network'] },
};

/** Adds the permissions for `use` after the template's INTERNET permission; no hardware is marked required. */
export function applyDevicePermissions(manifestXml, use) {
    const anchor = /^([ \t]*)<uses-permission android:name="android\.permission\.INTERNET" \/>\r?\n/m;
    if (!anchor.test(manifestXml)) throw new Error('template manifest has no INTERNET permission to add after');
    const lines = Object.entries(DEVICE_MANIFEST).filter(([k]) => use?.[k]).flatMap(([, d]) => [
        ...d.permissions.map((p) => `<uses-permission android:name="android.permission.${p}" />`),
        ...d.features.map((f) => `<uses-feature android:name="android.hardware.${f}" android:required="false" />`),
    ]);
    return manifestXml.replace(anchor, (line, indent) => line + lines.map((l) => `${indent}${l}\n`).join(''));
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
