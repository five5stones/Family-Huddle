plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "net.five5stones.familyhuddle"
    compileSdk = 36
    buildToolsVersion = "35.0.0"

    defaultConfig {
        applicationId = "net.five5stones.familyhuddle"
        minSdk = 29
        targetSdk = 36
        versionCode = 13
        versionName = "0.1.12"
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures { compose = true }
    testOptions.unitTests.isIncludeAndroidResources = true

    val signingPath = providers.environmentVariable("HUDDLE_ANDROID_KEYSTORE")
    if (signingPath.isPresent) {
        val releaseKey = signingConfigs.create("localRelease") {
            storeFile = file(signingPath.get())
            storePassword = providers.environmentVariable("HUDDLE_ANDROID_STORE_PASSWORD").get()
            keyAlias = providers.environmentVariable("HUDDLE_ANDROID_KEY_ALIAS").get()
            keyPassword = providers.environmentVariable("HUDDLE_ANDROID_KEY_PASSWORD").get()
        }
        buildTypes.getByName("release").signingConfig = releaseKey
    }
}

kotlin { compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) } }

dependencies {
    implementation("androidx.glance:glance-appwidget:1.1.1")
    implementation("androidx.work:work-runtime-ktx:2.10.1")
    implementation("androidx.activity:activity:1.10.1")
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.15.1")
    testImplementation("androidx.work:work-testing:2.10.1")
}
