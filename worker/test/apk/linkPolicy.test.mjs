import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// The URL policy exists twice on purpose: the APK shell template (built on the worker host from this folder alone) and the
// app's own preview WebView. Behaviour is unit tested in Kotlin (UrlPolicyTest); here we keep the copies from drifting and
// check that every WebView entry point is wired through the policy.
const rd = (p) => fs.readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8');
const APP = 'android/app/src/main/java/com/kreativekoala/vibecoder/ui/preview';
const APP_TEST = 'android/app/src/test/java/com/kreativekoala/vibecoder/ui/preview';
const SHELL = 'worker/apk-template/app/src/main/java/com/vibebuild/export';
const SHELL_TEST = 'worker/apk-template/app/src/test/java/com/vibebuild/export';
const noPackage = (s) => s.replace(/^package .*\n/, '');

for (const [name, a, b] of [
    ['UrlPolicy.kt', `${APP}/UrlPolicy.kt`, `${SHELL}/UrlPolicy.kt`],
    ['LinkCore.kt', `${APP}/LinkCore.kt`, `${SHELL}/LinkCore.kt`],
    ['LinkRouting.kt', `${APP}/LinkRouting.kt`, `${SHELL}/LinkRouting.kt`],
    ['UrlPolicyTest.kt', `${APP_TEST}/UrlPolicyTest.kt`, `${SHELL_TEST}/UrlPolicyTest.kt`],
    ['LinkCoreTest.kt', `${APP_TEST}/LinkCoreTest.kt`, `${SHELL_TEST}/LinkCoreTest.kt`],
]) {
    test(`${name} is the same in the app and in the APK shell template (only the package line differs)`, () => {
        assert.equal(noPackage(rd(a)), noPackage(rd(b)));
        assert.match(rd(a), /^package com\.kreativekoala\.vibecoder\.ui\.preview\n/);
        assert.match(rd(b), /^package com\.vibebuild\.export\n/);
    });
}

test('UrlPolicy.kt and LinkCore.kt stay pure Kotlin (no Android imports) so they run in JVM unit tests', () => {
    assert.doesNotMatch(rd(`${SHELL}/UrlPolicy.kt`), /^import android\./m);
    assert.doesNotMatch(rd(`${SHELL}/LinkCore.kt`), /^import android\./m);
});

test('the Android glue only forwards to LinkCore: gesture, main-frame flag and popup acceptance come from the platform call', () => {
    const r = rd(`${SHELL}/LinkRouting.kt`);
    assert.match(r, /onNavigation\(request\.url\.toString\(\), request\.isForMainFrame, request\.hasGesture\(\)\)/);
    assert.match(r, /if \(!core\.acceptNewWindow\(isUserGesture, transport != null\)\) return false/);
    assert.match(r, /NewWindowSession\(core\)/);
    assert.doesNotMatch(r, /main\.loadUrl|UrlPolicy\.decide/);
});

test('legacy shell: every WebView client goes through the link router, window.open is routed, no bare WebViewClient', () => {
    const m = rd(`${SHELL}/MainActivity.kt`);
    assert.match(m, /object : RoutingWebViewClient\(router\) \{\s*override fun shouldInterceptRequest/);
    assert.match(m, /webView\.webViewClient = RoutingWebViewClient\(router\)/);
    assert.match(m, /webView\.webChromeClient = RoutingChromeClient\(router\)/);
    assert.match(m, /setSupportMultipleWindows\(true\)/);
    assert.match(m, /javaScriptCanOpenWindowsAutomatically = true/);
    assert.match(m, /appHost = if \(served\) host else null/);
    assert.match(m, /fileRoot = if \(served\) null else "file:\/\/\/android_asset\/"/);
    assert.doesNotMatch(m, /WebViewClient\(\)/);
    assert.doesNotMatch(m, /= WebChromeClient\(\)/);
});

test('legacy shell: the first page and Back still work (served and file modes untouched, history back first)', () => {
    const m = rd(`${SHELL}/MainActivity.kt`);
    assert.match(m, /loadUrl\(if \(served\) "https:\/\/\$host\/index\.html" else "file:\/\/\/android_asset\/index\.html"\)/);
    assert.match(m, /if \(webView\.canGoBack\(\)\) \{\s*webView\.goBack\(\)/);
});

test('app preview WebViews: both use the router and the toast text is a translated resource', () => {
    const c = rd(`${APP}/WebViewComposable.kt`);
    assert.equal((c.match(/RoutingWebViewClient\(router\)/g) || []).length, 2);
    assert.equal((c.match(/RoutingChromeClient\(router\)/g) || []).length, 2);
    assert.equal((c.match(/setSupportMultipleWindows\(true\)/g) || []).length, 2);
    assert.doesNotMatch(c, /= WebViewClient\(\)/);
    assert.match(c, /LinkRouter\(Uri\.parse\(url\)\.host, null\)/);
    assert.match(c, /LinkRouter\(null, Uri\.fromFile\(bundleDir\)/);
    assert.match(rd('android/app/src/main/res/values/strings.xml'), /<string name="preview_no_app_for_link">/);
});

test('the router never builds an intent from page data beyond ACTION_VIEW on a policy-approved URI', () => {
    const r = rd(`${SHELL}/LinkRouting.kt`);
    assert.match(r, /Intent\(Intent\.ACTION_VIEW, Uri\.parse\(uri\)\)\.addCategory\(Intent\.CATEGORY_BROWSABLE\)/);
    assert.doesNotMatch(r, /parseUri|Intent\.getIntent|setComponent|setPackage|setSelector/);
    assert.match(r, /catch \(e: ActivityNotFoundException\)/);
});

test('the template carries its JUnit dependency for the policy test', () => {
    assert.match(rd('worker/apk-template/app/build.gradle.kts'), /testImplementation\("junit:junit:4\.13\.2"\)/);
});
