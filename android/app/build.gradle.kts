plugins {
    id("com.android.application")
    // Kept (not removed like ReadAloudAI) — this app opts OUT of AGP 9's
    // built-in Kotlin instead (android.builtInKotlin=false in
    // gradle.properties), same bridge pattern as RiddleVerse, because the
    // shared library modules still apply this plugin directly and other
    // apps depending on those repos are still on AGP 8.x.
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("com.google.dagger.hilt.android")
    id("org.jetbrains.kotlin.plugin.serialization")
    kotlin("kapt")
    id("com.google.gms.google-services")
}

// Install lifecycle endpoint and per-app ingest key (see defaultConfig). The key never goes in the repo.
val lifecycleBaseUrl = (project.findProperty("lifecycleBaseUrl") as String?)
    ?: "https://shufmkocfnjnlwshqrue.supabase.co/functions/v1/lifecycle"
val lifecycleAppKey = ((project.findProperty("lifecycleAppKey") ?: project.findProperty("vibebuildLifecycleKey")) as String?).orEmpty()
if (lifecycleAppKey.isBlank() && gradle.startParameter.taskNames.any { it.endsWith("Release") }) {
    throw GradleException(
        "Release builds ship the install lifecycle ON and need its ingest key: add vibebuildLifecycleKey to " +
            "~/.gradle/gradle.properties (Keychain item LIFECYCLE_KEY_VIBEBUILD) or pass -PlifecycleAppKey."
    )
}

android {
    namespace = "com.kreativekoala.vibecoder"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.kreativekoala.vibecoder"
        minSdk = 26
        targetSdk = 36
        versionCode = 124
        versionName = "2.8.24"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        vectorDrawables {
            useSupportLibrary = true
        }
        // Install lifecycle (daily check-in) and feedback questions. Owner 2026-12-18: ON in release builds (LIFECYCLE_DEFAULT is set
        // per build type below); debug builds stay OFF unless built with -PlifecycleDefault=true, and then send "<version>-debug".
        // The endpoint is public. The per-app key is a write-only ingest key kept out of the repo: `vibebuildLifecycleKey` in
        // ~/.gradle/gradle.properties (Keychain item LIFECYCLE_KEY_VIBEBUILD) or -PlifecycleAppKey. A release build without it fails.
        buildConfigField("String", "LIFECYCLE_BASE_URL", "\"$lifecycleBaseUrl\"")
        buildConfigField("String", "LIFECYCLE_APP_KEY", "\"$lifecycleAppKey\"")
        // "Rate VibeBuild" banner once, 3 days after any review dialog (util/RatingFallback.kt). Existing approved text only.
        buildConfigField("boolean", "RATING_STORE_FALLBACK", "true")
    }

    signingConfigs {
        create("release") {
            // Credentials live outside the repo, in ~/.gradle/gradle.properties:
            // ANDROID_UPLOAD_STORE_FILE, ANDROID_UPLOAD_STORE_PASSWORD, ANDROID_UPLOAD_KEY_ALIAS, ANDROID_UPLOAD_KEY_PASSWORD
            val uploadStore = providers.gradleProperty("ANDROID_UPLOAD_STORE_FILE").orNull
            if (uploadStore != null) {
                storeFile = file(uploadStore)
                storePassword = providers.gradleProperty("ANDROID_UPLOAD_STORE_PASSWORD").get()
                keyAlias = providers.gradleProperty("ANDROID_UPLOAD_KEY_ALIAS").get()
                keyPassword = providers.gradleProperty("ANDROID_UPLOAD_KEY_PASSWORD").get()
            } else if (gradle.startParameter.taskNames.any { it.contains("Release", ignoreCase = true) }) {
                throw GradleException("Release signing needs ANDROID_UPLOAD_* in ~/.gradle/gradle.properties (see build.gradle.kts).")
            }
        }
    }

    buildTypes {
        release {
            buildConfigField("boolean", "LIFECYCLE_DEFAULT", (project.findProperty("lifecycleDefault") as String?) ?: "true")
            buildConfigField("String", "LIFECYCLE_VERSION", "\"${defaultConfig.versionName}\"")
            // R8 shrink + obfuscate (Play flags DEX obfuscation below threshold). mapping.txt goes
            // into the bundle, so Play deobfuscates crashes. Keep rules: proguard-rules.pro.
            isMinifyEnabled = true
            isShrinkResources = true
            signingConfig = signingConfigs.getByName("release")
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
        debug {
            buildConfigField("boolean", "LIFECYCLE_DEFAULT", (project.findProperty("lifecycleDefault") as String?) ?: "false")
            buildConfigField("String", "LIFECYCLE_VERSION", "\"${defaultConfig.versionName}-debug\"")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    lint {
        // RatingKit-Android :lint-checks: raw "HTTP 500" / "HTTP $code" text shown to people is an error here (0 findings on
        // 2026-12-31, #779), so lintDebug and :app:checkNoRawHttpText fail on a new one. The other kit rules stay warnings.
        error += "RawHttpTextInUi"
    }

    testOptions {
        // android.util.Log etc. return defaults instead of throwing in JVM unit tests.
        unitTests.isReturnDefaultValues = true
        // Robolectric layout tests of the full-screen preview (src/test/.../ui/PreviewFullScreenLayoutTest.kt) need the merged resources.
        unitTests.isIncludeAndroidResources = true
    }

    // The in-app language picker offers languages other than the device language; ship every language in the base APK so it
    // also works on Android 8-12 (Play otherwise delivers only the device language's strings).
    bundle {
        language {
            enableSplit = false
        }
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

// Replaces the deprecated android { kotlinOptions { jvmTarget = "17" } }
// block — hard compile error under AGP 9's Kotlin DSL script compilation.
kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

dependencies {
    // Compose BOM
    val composeBom = platform("androidx.compose:compose-bom:2024.12.01")
    implementation(composeBom)
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.ui:ui-tooling-preview")
    debugImplementation("androidx.compose.ui:ui-tooling")
    debugImplementation("androidx.compose.ui:ui-test-manifest")

    // Activity & Lifecycle
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.7")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")

    // Navigation
    implementation("androidx.navigation:navigation-compose:2.9.8") // 2.9.x fixes the NavHost predictive-back IndexOutOfBounds crash (h-9bdb8a51c1)

    // Hilt DI
    implementation("com.google.dagger:hilt-android:2.60.1")
    kapt("com.google.dagger:hilt-compiler:2.60.1")
    implementation("androidx.hilt:hilt-navigation-compose:1.2.0")

    // Supabase
    val supabaseBom = platform("io.github.jan-tennert.supabase:bom:3.1.1")
    implementation(supabaseBom)
    implementation("io.github.jan-tennert.supabase:auth-kt")
    implementation("io.github.jan-tennert.supabase:postgrest-kt")
    implementation("io.ktor:ktor-client-android:3.0.3")

    // Google Sign-In (Credential Manager - for getting Google ID token)
    implementation("com.google.android.gms:play-services-auth:21.3.0")
    implementation("com.google.android.libraries.identity.googleid:googleid:1.1.1")
    implementation("androidx.credentials:credentials:1.3.0")
    implementation("androidx.credentials:credentials-play-services-auth:1.3.0")

    // Networking (for REST API to backend)
    implementation("com.squareup.retrofit2:retrofit:2.11.0")
    implementation("com.squareup.retrofit2:converter-gson:2.11.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.squareup.okhttp3:okhttp-sse:4.12.0")
    implementation("com.squareup.okhttp3:logging-interceptor:4.12.0")

    // RevenueCat (wraps Google Play Billing)
    implementation("com.revenuecat.purchases:purchases:9.22.2")
    implementation("com.revenuecat.purchases:purchases-ui:9.22.2")

    // Image loading
    implementation("io.coil-kt:coil-compose:2.7.0")

    // QR code of a published app's address (first-visitor kit); pure Java, no Android dependencies
    implementation("com.google.zxing:core:3.5.3")

    // DataStore
    implementation("androidx.datastore:datastore-preferences:1.1.1")

    // WorkManager (the once-a-day install record, see lifecycle/)
    implementation("androidx.work:work-runtime-ktx:2.9.1")

    // Coroutines
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-play-services:1.9.0")

    // Serialization
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3")

    // WebView
    implementation("androidx.webkit:webkit:1.12.1")

    // Facebook SDK (for Meta Ads attribution and CAPI)
    implementation("com.facebook.android:facebook-android-sdk:17.0.2")

    // Firebase Analytics (for Google Ads conversion tracking)
    implementation(platform("com.google.firebase:firebase-bom:33.7.0"))
    implementation("com.google.firebase:firebase-analytics")
    implementation("com.google.firebase:firebase-messaging")

    // TikTok Events SDK (install attribution & event tracking)
    implementation("com.github.tiktok:tiktok-business-android-sdk:1.6.0")

    // In-App Review
    implementation("com.google.android.play:review:2.0.1")
    implementation("com.google.android.play:review-ktx:2.0.1")

    implementation(project(":crosspromokit"))

    // RatingKit
    implementation(project(":ratingkit"))
    implementation(project(":whatsnew"))
    implementation(project(":update"))
    implementation(project(":enjoy"))
    implementation(project(":notices")) // fix notices: "we're fixing a problem you ran into" card (off until the Worker serves notices)

    // ---- Tests ----
    testImplementation("junit:junit:4.13.2")
    // JVM Compose layout tests (no device): the full-screen preview, its insets and the keyboard
    testImplementation("org.robolectric:robolectric:4.16")
    testImplementation(composeBom)
    testImplementation("androidx.compose.ui:ui-test-junit4")
    // Screen geometry kit (RatingKit-Android/screengeometry): fails on a tappable or text under a system bar, or clipped text.
    testImplementation(project(":screengeometry"))
    // RatingKit-Android bad-state kit: lint rules (UnguardedStartActivity, RawHttpTextInUi, ExceptionMessageInUi,
    // SilentCatchInTapHandler) and the BadStateMatrix test helpers (src/test/.../badstate).
    lintChecks(project(":lint-checks"))
    testImplementation(project(":badstate-testing"))
    testImplementation("io.mockk:mockk:1.13.13")
    // Real org.json for plain-JVM unit tests (the Android SDK copy is a "not mocked" stub); the lifecycle payload tests build and parse JSON.
    testImplementation("org.json:json:20231013")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.9.0")
    // Must match the OkHttp that actually resolves at runtime (a 5.0.0-alpha.14 pulled in by a kit module wins conflict resolution
    // over the 4.12.0 declared above; mockwebserver 4.x then fails with NoClassDefFoundError).
    testImplementation("com.squareup.okhttp3:mockwebserver:5.0.0-alpha.14")

    androidTestImplementation(composeBom)
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")
    // Registers the ComponentActivity that createComposeRule() launches (debug builds only).
    debugImplementation("androidx.compose.ui:ui-test-manifest")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
    androidTestImplementation("androidx.test:runner:1.7.0")
    // Espresso 3.5.0 (pulled in by compose ui-test) calls InputManager.getInstance, which is gone on Android 17.
    androidTestImplementation("androidx.test.espresso:espresso-core:3.7.0")
}

kapt {
    correctErrorTypes = true
}

// Fails when lintDebug reports RawHttpTextInUi (raw "HTTP <code>" text shown to the user), like ScribeAI. Part of `check`.
val checkNoRawHttpText by tasks.registering {
    group = "verification"
    description = "Fails if lint found raw HTTP status text in the UI (RawHttpTextInUi)."
    dependsOn("lintDebug")
    val report = layout.buildDirectory.file("reports/lint-results-debug.xml")
    doLast {
        val file = report.get().asFile
        if (!file.exists()) throw GradleException("lint report missing: ${file.path}")
        val hits = Regex("id=\"RawHttpTextInUi\"").findAll(file.readText()).count()
        if (hits > 0) throw GradleException("RawHttpTextInUi: $hits place(s) show raw HTTP text to users. See ${file.path}")
        logger.lifecycle("RawHttpTextInUi: 0 findings")
    }
}
tasks.named("check") { dependsOn(checkNoRawHttpText) }
