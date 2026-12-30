plugins {
    `java-library`
    id("com.vanniktech.maven.publish") version "0.37.0"
}

group = "com.openfiliate"
version = "1.1.1"

repositories { mavenCentral() }

tasks.withType<JavaCompile>().configureEach {
    options.release.set(17)
    options.encoding = "UTF-8"
}

mavenPublishing {
    // Uploads to Maven Central for review in the portal; nothing is public until it is released there.
    publishToMavenCentral()
    // Maven Central needs a signature; a local build (publishToMavenLocal) works without a key.
    if (providers.gradleProperty("signingInMemoryKey").isPresent) signAllPublications()
    coordinates("com.openfiliate", "openfiliate-java", version.toString())
    pom {
        name.set("OpenFiliate Java Server SDK")
        description.set("Record sales and refunds and verify webhooks from OpenFiliate, the open-source affiliate and referral platform.")
        url.set("https://docs.openfiliate.com/sdk-java")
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
