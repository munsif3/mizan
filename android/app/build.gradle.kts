import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val household = Properties().apply {
    val file = rootProject.file("mizan.properties")
    if (file.exists()) file.reader().use(::load)
}

/** A debug build opens the emulator-backed copy on this computer, never the household's real data. */
val localOrigin = "http://localhost:5274"
val publishedOrigin: String = household.getProperty("origin", "").trim().trimEnd('/')

android {
    namespace = "app.mizan.phone"
    compileSdk = 36

    defaultConfig {
        applicationId = "app.mizan.phone"
        minSdk = 26
        targetSdk = 36
        versionCode = 4
        versionName = "1.3"
        buildConfigField("String", "WEB_CLIENT_ID", "\"${household.getProperty("webClientId", "").trim()}\"")
    }

    signingConfigs {
        if (household.getProperty("storeFile") != null) create("household") {
            storeFile = file(household.getProperty("storeFile"))
            storePassword = household.getProperty("storePassword")
            keyAlias = household.getProperty("keyAlias")
            keyPassword = household.getProperty("keyPassword")
        }
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
            buildConfigField("String", "ORIGIN", "\"$localOrigin\"")
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.findByName("household") ?: signingConfigs.getByName("debug")
            buildConfigField("String", "ORIGIN", "\"$publishedOrigin\"")
        }
    }

    buildFeatures { buildConfig = true }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    lint {
        warningsAsErrors = true
        // Library versions are raised on purpose, not because a newer one appeared overnight.
        disable += setOf("GradleDependency", "NewerVersionAvailable", "AndroidGradlePluginVersion", "OldTargetApi")
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
        allWarningsAsErrors.set(true)
    }
}

dependencies {
    implementation(project(":core"))
    implementation("androidx.activity:activity:1.10.1")
    implementation("androidx.core:core:1.16.0")
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.credentials:credentials:1.5.0")
    implementation("androidx.credentials:credentials-play-services-auth:1.5.0")
    implementation("com.google.android.libraries.identity.googleid:googleid:1.1.1")
}

// Refuse to produce an app that opens nothing, or something other than a secure address.
tasks.matching { it.name == "preReleaseBuild" }.configureEach {
    doFirst {
        check(publishedOrigin.matches(Regex("""https://[a-z0-9.\-]+"""))) {
            "Set origin=https://… in android/mizan.properties before building a release."
        }
    }
}
