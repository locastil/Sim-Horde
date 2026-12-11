plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "org.simhorde.app"
    compileSdk = 36
    defaultConfig {
        applicationId = "org.simhorde.app"
        minSdk = 26
        targetSdk = 36   // Google Play: new apps and updates must target Android 16 (from Aug 31, 2026)
        versionCode = (System.getenv("VERSION_CODE") ?: "1").toInt()
        versionName = System.getenv("VERSION_NAME") ?: "1.0"
    }
    signingConfigs {
        create("release") {
            // the same key every build, so a new version installs over the old one (kept as GitHub secrets)
            storeFile = file(System.getenv("KEYSTORE_FILE") ?: "release.jks")
            storePassword = System.getenv("KEYSTORE_PASSWORD")
            keyAlias = System.getenv("KEY_ALIAS") ?: "simhorde"
            keyPassword = System.getenv("KEY_PASSWORD")
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            // the release key when it's set up as GitHub secrets; until then a throwaway key (that version can't be
            // updated in place: uninstall it before installing a newer one)
            signingConfig = signingConfigs.getByName(if (System.getenv("KEYSTORE_PASSWORD").isNullOrEmpty()) "debug" else "release")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.javascriptengine:javascriptengine:1.0.0")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("com.google.guava:guava:33.2.1-android")
}
