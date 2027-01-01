// OI v0.1.0 Android companion - app module.
//
// Release signing is intentionally NOT configured here. The signing
// configuration and the physical-device gate are part of the release
// process and are documented in README.md ("Release signing and the
// physical-device gate"). A debug artifact can be produced anywhere the
// Android SDK is available: ./gradlew assembleDebug
plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "dev.mhaway.oi.companion"
    compileSdk = 34

    defaultConfig {
        applicationId = "dev.mhaway.oi.companion"
        minSdk = 26
        targetSdk = 34
        versionCode = 1
        versionName = "0.1.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        compose = true
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.09.03")
    implementation(composeBom)

    implementation("androidx.core:core-ktx:1.13.1")
    // Splash screen: the ⦾ identity on launch (UI-ANDROID-BC06). Stable
    // dependency; does not affect applicationId, signing, or update
    // compatibility.
    implementation("androidx.core:core-splashscreen:1.0.1")
    implementation("androidx.activity:activity-compose:1.9.2")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.6")
    implementation("androidx.lifecycle:lifecycle-service:2.8.6")

    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.material3:material3")
    // Icons for the bottom navigation tabs (Chat/Devices/Permissions/Alerts/Files).
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.compose.foundation:foundation")

    // Transport: the WebSocket connection to the Gateway device surface
    // and the HTTP pairing redemption. No other network stack is used.
    implementation("com.squareup.okhttp3:okhttp:4.12.0")

    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1")

    // Unit tests executed by CI (testDebugUnitTest). The real org.json
    // implementation shadows the stubbed org.json in the mockable
    // android.jar, so the pure parsing suites run on the JVM.
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20231013")

    // Credential protection: the device secret is stored encrypted at
    // rest (EncryptedSharedPreferences with the Android master key).
    implementation("androidx.security:security-crypto:1.0.0")

    // Camera capability (CameraX). The camera is OFF unless the user has
    // granted the CAMERA permission and the Gateway invokes the tool.
    implementation("androidx.camera:camera-core:1.3.4")
    implementation("androidx.camera:camera-lifecycle:1.3.4")
    implementation("androidx.camera:camera-camera2:1.3.4")

}
