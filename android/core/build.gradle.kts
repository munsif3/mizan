plugins {
    id("org.jetbrains.kotlin.jvm")
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
        allWarningsAsErrors.set(true)
    }
}

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}

dependencies {
    testImplementation("junit:junit:4.13.2")
}

// Run with -PwriteFixture after a deliberate change to what the page receives.
tasks.test {
    systemProperty("writeFixture", providers.gradleProperty("writeFixture").isPresent.toString())
    inputs.files("../../tests/fixtures/phone-report.json").optional()
}
