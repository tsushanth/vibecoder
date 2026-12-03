import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { deviceUse, applyDevicePermissions } from '../../lib/apk.js';

const TEMPLATE = new URL('../../apk-template/app/src/main/', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, TEMPLATE), 'utf8');
const MANIFEST = read('AndroidManifest.xml');
const SDK = fs.readFileSync(new URL('../../../platform/sdk/vibe.js', import.meta.url), 'utf8');
const use = (js, extra = []) => deviceUse([{ name: 'index.html', text: `<script>${js}</script>` }, ...extra]);
const NONE = { camera: false, microphone: false, location: false };

test('a capability is declared only for an app whose own code uses it', () => {
    assert.deepEqual(use('console.log("a game about video and audio: none")'), NONE);
    assert.deepEqual(use('<input type="file" accept="image/*" capture>; vibe.device.camera.capture()'), NONE); // the camera app, no permission
    assert.deepEqual(use('', [{ name: 'vibe.js', text: SDK }]), NONE, 'the platform SDK alone declares nothing');
    assert.deepEqual(use('navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" } })'), { ...NONE, camera: true });
    assert.deepEqual(use('navigator.mediaDevices.getUserMedia({audio:true, video: false})'), { ...NONE, microphone: true });
    assert.deepEqual(use('navigator.mediaDevices.getUserMedia({video:true,audio:true})'), { ...NONE, camera: true, microphone: true });
    assert.deepEqual(use('navigator.mediaDevices.getUserMedia(constraints)'), { ...NONE, camera: true, microphone: true });
    assert.deepEqual(use('navigator.geolocation.getCurrentPosition(f)'), { ...NONE, location: true });
    assert.deepEqual(use('', [{ name: 'js/map.js', text: 'vibe.device.geolocation.get().then(f)' }]), { ...NONE, location: true });
    assert.deepEqual(deviceUse([{ name: 'notes.txt', text: 'getUserMedia getCurrentPosition' }]), NONE);
});

const permissions = (xml) => [...xml.matchAll(/<uses-permission android:name="android\.permission\.([A-Z_]+)" \/>/g)].map((m) => m[1]);

test('the template alone asks for INTERNET only, and gets exactly what the app uses', () => {
    assert.deepEqual(permissions(MANIFEST), ['INTERNET']);
    assert.equal(applyDevicePermissions(MANIFEST, NONE), MANIFEST);
    const all = applyDevicePermissions(MANIFEST, { camera: true, microphone: true, location: true });
    assert.deepEqual(permissions(all), ['INTERNET', 'CAMERA', 'RECORD_AUDIO', 'MODIFY_AUDIO_SETTINGS', 'ACCESS_COARSE_LOCATION', 'ACCESS_FINE_LOCATION']);
    const features = [...all.matchAll(/<uses-feature [^>]*>/g)].map((m) => m[0]);
    assert.ok(features.length >= 4 && features.every((f) => f.includes('android:required="false"')));
    assert.doesNotMatch(all, /READ_MEDIA|READ_EXTERNAL_STORAGE|BACKGROUND/);
    assert.throws(() => applyDevicePermissions('<manifest/>', NONE), /INTERNET/);
});

test('the shell handles file inputs and device requests for its own pages, and is not minified', () => {
    const main = read('java/com/vibebuild/export/MainActivity.kt');
    const access = read('java/com/vibebuild/export/DeviceAccess.kt');
    assert.match(main, /webChromeClient = DeviceAccess\(this, webView, if \(served\) "https:\/\/\$host" else "file:\/\/\/android_asset\/"\)/);
    for (const m of ['onShowFileChooser', 'onPermissionRequest', 'onGeolocationPermissionsShowPrompt']) assert.match(access, new RegExp(`override fun ${m}\\(`));
    assert.match(MANIFEST, /FileProvider[\s\S]*android:exported="false"/);
    assert.match(fs.readFileSync(new URL('../../apk-template/app/build.gradle.kts', import.meta.url), 'utf8'), /isMinifyEnabled = false/);
});
