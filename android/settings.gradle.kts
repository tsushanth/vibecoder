pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
        maven { url = uri("https://jitpack.io") }
    }
}

rootProject.name = "VibeBuild"
include(":app")
include(":ratingkit")
project(":ratingkit").projectDir = file("/Users/sushanthtiruvaipati/Documents/GitHub/RatingKit-Android/ratingkit")
include(":whatsnew")
project(":whatsnew").projectDir = file("/Users/sushanthtiruvaipati/Documents/GitHub/RatingKit-Android/whatsnew")
include(":update")
project(":update").projectDir = file("/Users/sushanthtiruvaipati/Documents/GitHub/RatingKit-Android/update")
include(":enjoy")
project(":enjoy").projectDir = file("/Users/sushanthtiruvaipati/Documents/GitHub/RatingKit-Android/enjoy")
// Test-only: screen geometry check (system bars, gesture insets, dark, German, 1.3x font). testImplementation only.
include(":screengeometry")
project(":screengeometry").projectDir = file("/Users/sushanthtiruvaipati/Documents/GitHub/RatingKit-Android/screengeometry")
include(":notices")
project(":notices").projectDir = file("/Users/sushanthtiruvaipati/Documents/GitHub/RatingKit-Android/notices")
// Bad-state kit (release-process item 7): lint rules (lintChecks) and the BadStateMatrix test helpers (testImplementation only).
include(":lint-checks")
project(":lint-checks").projectDir = file("/Users/sushanthtiruvaipati/Documents/GitHub/RatingKit-Android/lint-checks")
include(":badstate-testing")
project(":badstate-testing").projectDir = file("/Users/sushanthtiruvaipati/Documents/GitHub/RatingKit-Android/badstate-testing")

include(":crosspromokit")
project(":crosspromokit").projectDir = file("/Users/sushanthtiruvaipati/Documents/GitHub/CrossPromoKit-Android/crosspromokit")
