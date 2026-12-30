import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import org.jetbrains.kotlin.gradle.dsl.KotlinVersion

plugins {
    kotlin("jvm") version "2.4.10"
    id("com.vanniktech.maven.publish") version "0.37.0"
}

group = "com.openfiliate"
version = "1.1.1"

repositories { mavenCentral() }

// A plain JVM jar: it uses no Android resources, so Android apps take it like any other library.
java {
    sourceCompatibility = JavaVersion.VERSION_1_8
    targetCompatibility = JavaVersion.VERSION_1_8
}

kotlin {
    // Built for apps on Kotlin 2.2 and later.
    coreLibrariesVersion = "2.2.0"
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_1_8)
        languageVersion.set(KotlinVersion.KOTLIN_2_2)
        apiVersion.set(KotlinVersion.KOTLIN_2_2)
    }
}

dependencies {
    api("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.10.2")
    // Part of Android itself, so it is needed only to compile.
    compileOnly("org.json:json:20240303")
}

mavenPublishing {
    // Uploads to Maven Central for review in the portal; nothing is public until it is released there.
    publishToMavenCentral()
    // Maven Central needs a signature; a local build (publishToMavenLocal) works without a key.
    if (providers.gradleProperty("signingInMemoryKey").isPresent) signAllPublications()
    coordinates("com.openfiliate", "sdk-android", version.toString())
    pom {
        name.set("OpenFiliate Android SDK")
        description.set("Redeem partner promo codes in Android apps and link Google Play purchases to partners with OpenFiliate.")
        url.set("https://docs.openfiliate.com/sdk-kotlin")
        licenses {
            license {
                name.set("MIT License")
                url.set("https://opensource.org/licenses/MIT")
            }
        }
        developers {
            developer {
                id.set("openfiliate")
                name.set("OpenFiliate")
                url.set("https://openfiliate.com")
            }
        }
        scm {
            url.set("https://github.com/openfiliate/openfiliate")
            connection.set("scm:git:https://github.com/openfiliate/openfiliate.git")
        }
    }
}
