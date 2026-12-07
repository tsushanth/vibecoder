// Which device permissions an exported app declares. The newer shell used to declare camera and location for every app. Now an
// app gets one only if its own files call it, so the install screen and the store-style permission list do not show access the
// app never uses. Detection is on the app's text files (pages and scripts); an app that builds a call name at run time can miss
// the match, and then the browser-style prompt is simply refused (the call fails like it does on a device without the sensor).
import fs from 'node:fs';
import path from 'node:path';

export const MARKER = '<!-- VIBE_PERMISSIONS -->';
const CAMERA = 'android.permission.CAMERA';
const LOCATION = ['android.permission.ACCESS_COARSE_LOCATION', 'android.permission.ACCESS_FINE_LOCATION'];

const TEXT_FILE = /\.(html?|js|mjs|cjs|jsx|ts|tsx|json|svg|webmanifest)$/i;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_FILES = 2000;

// vibe.device.camera / vibe.device['camera'], camera.capture, the browser's getUserMedia, and a file input that asks for the camera.
const CAMERA_USE = /device\s*(?:\.|\[\s*['"`])\s*camera\b|\bcamera\s*(?:\.|\[\s*['"`])\s*capture\b|getUserMedia|\bcapture\s*=\s*["']?(?:environment|user|camera)|\.capture\s*=\s*["'`](?:environment|user|camera)/;
// vibe.device.geolocation, geolocation.get, the browser's navigator.geolocation (getCurrentPosition, watchPosition).
const LOCATION_USE = /device\s*(?:\.|\[\s*['"`])\s*geolocation\b|\bgeolocation\s*(?:\.|\[\s*['"`])\s*get\b|navigator\s*(?:\.|\[\s*['"`])\s*geolocation|getCurrentPosition\s*\(|watchPosition\s*\(/;

/** { camera, location } for the app's files under `dir`. Skips the platform's own sdk file names and anything unreadable or huge. */
export function detectDeviceUse(dir) {
    const found = { camera: false, location: false };
    let seen = 0;
    const walk = (d) => {
        let entries;
        try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
        for (const e of entries) {
            if (found.camera && found.location) return;
            const p = path.join(d, e.name);
            if (e.isSymbolicLink()) continue;
            if (e.isDirectory()) { walk(p); continue; }
            if (!e.isFile() || !TEXT_FILE.test(e.name) || ++seen > MAX_FILES) continue;
            let text;
            try { if (fs.statSync(p).size > MAX_FILE_BYTES) continue; text = fs.readFileSync(p, 'utf8'); } catch { continue; }
            if (!found.camera && CAMERA_USE.test(text)) found.camera = true;
            if (!found.location && LOCATION_USE.test(text)) found.location = true;
        }
    };
    walk(dir);
    return found;
}

const grant = (name) => `    <uses-permission android:name="${name}" />`;
const drop = (name) => `    <uses-permission android:name="${name}" tools:node="remove" />`;

/** Fills the manifest marker: a declared permission for what the app uses, an explicit removal for the rest (library manifests included). */
export function applyManifestPermissions(manifestXml, { camera = false, location = false } = {}) {
    if (!manifestXml.includes(MARKER) || manifestXml.indexOf(MARKER) !== manifestXml.lastIndexOf(MARKER)) throw new Error('template manifest must have exactly one permission marker');
    const lines = [
        ...(camera ? [grant(CAMERA)] : [drop(CAMERA)]),
        ...LOCATION.map((p) => (location ? grant(p) : drop(p))),
    ];
    if (camera) lines.push('    <uses-feature android:name="android.hardware.camera" android:required="false" />');
    return manifestXml.replace(MARKER, lines.join('\n'));
}
