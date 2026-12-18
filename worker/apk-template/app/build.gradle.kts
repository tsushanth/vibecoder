plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.vibebuild.export"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.vibebuild.export"
        minSdk = 24
        targetSdk = 34
        versionCode = 1 // replaced per build by applyVersionCode (lib/apk.js) with a build-time code that only goes up
        versionName = "1.0"
    }

    signingConfigs {
        create("release") {
            // The release key is NOT in this repository. The build host provides it through APK_KEYSTORE_PATH,
            // APK_KEYSTORE_PASSWORD and (optionally) APK_KEY_ALIAS. There is no fallback key: a release build without
            // them fails (see the check below) instead of producing an APK signed with an old or throwaway key.
            val ksPath = System.getenv("APK_KEYSTORE_PATH")
            val ksPassword = System.getenv("APK_KEYSTORE_PASSWORD")
            if (!ksPath.isNullOrBlank() && !ksPassword.isNullOrBlank()) {
                storeFile = file(ksPath)
                storePassword = ksPassword
                keyAlias = System.getenv("APK_KEY_ALIAS") ?: "vibebuild-export"
                keyPassword = ksPassword
            }
        }
    }

    buildTypes {
        release {
            signingConfig = signingConfigs.getByName("release")
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

gradle.taskGraph.whenReady {
    val releasing = allTasks.any { it.name.contains("Release") && it.project == project }
    if (releasing && (System.getenv("APK_KEYSTORE_PATH").isNullOrBlank() || System.getenv("APK_KEYSTORE_PASSWORD").isNullOrBlank())) {
        throw GradleException("APK_KEYSTORE_PATH and APK_KEYSTORE_PASSWORD must be set to build a release APK")
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.12.0")
    implementation("androidx.appcompat:appcompat:1.6.1")
    implementation("androidx.webkit:webkit:1.9.0")
}
