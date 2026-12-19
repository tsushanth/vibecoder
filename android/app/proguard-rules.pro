# R8 rules for the release build (minify on since 2026-12-18).
# Libraries (OkHttp, Retrofit 2.11, Ktor, Supabase, Hilt, Coil, Compose, coroutines,
# kotlinx.serialization, DataStore, Credential Manager, RevenueCat, Firebase) ship their
# own consumer rules, so they are not kept wholesale here: blanket -keep on them is what
# kept the DEX unobfuscated. Add a rule only for something R8 actually breaks.

# Keep line numbers so Play can deobfuscate crash stack traces with mapping.txt.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile

# Retrofit
-keepattributes Signature, InnerClasses, EnclosingMethod
-keepattributes RuntimeVisibleAnnotations, RuntimeVisibleParameterAnnotations, AnnotationDefault
-keepclassmembers,allowshrinking,allowobfuscation interface * {
    @retrofit2.http.* <methods>;
}
-dontwarn org.codehaus.mojo.animal_sniffer.IgnoreJRERequirement
-dontwarn javax.annotation.**
-dontwarn kotlin.Unit
-dontwarn retrofit2.KotlinExtensions
-dontwarn retrofit2.KotlinExtensions$*

# Gson models: Gson reads fields by name and most models have no @SerializedName.
# Retrofit request/response types and the SSE events all live in data.model.
-keep class com.kreativekoala.vibecoder.data.model.** { *; }
# Other Gson-serialized classes outside data.model.
-keep class com.kreativekoala.vibecoder.ui.create.TweakTurn { *; }
-keep class com.kreativekoala.vibecoder.data.repository.**ErrBody { *; }
-keep,allowobfuscation,allowshrinking class com.google.gson.reflect.TypeToken
-keep,allowobfuscation,allowshrinking class * extends com.google.gson.reflect.TypeToken

# Room (also WorkManager's own database) creates <Db>_Impl by reflection with its no-arg
# constructor. The room-runtime 2.6.1 consumer rule keeps the class but, in R8 full mode,
# not its constructor, so WorkManager crashed at startup.
-keep class * extends androidx.room.RoomDatabase { <init>(); }

# Firebase finds component registrars by name from the manifest; keep their no-arg
# constructors so the -ktx registrars load.
-keep class * implements com.google.firebase.components.ComponentRegistrar { <init>(); }

# WebView JavaScript bridges.
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

-assumenosideeffects class android.util.Log {
    public static int d(...);
    public static int v(...);
}
-dontwarn com.android.installreferrer.api.InstallReferrerClient$Builder
-dontwarn com.android.installreferrer.api.InstallReferrerClient
-dontwarn com.android.installreferrer.api.InstallReferrerStateListener

# WorkManager < 2.10 under R8 full mode: its consumer rule keeps InputMerger subclasses
# but not their constructors, and WorkManager creates OverwritingInputMerger by
# reflection. Without this every job fails with "Could not create Input Merger".
# (Worker constructors are already kept by work-runtime's own public <init>(...) rule.)
-keep class * extends androidx.work.InputMerger { <init>(); }
