plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "app.hisend"
    compileSdk { version = release(37) { minorApiLevel = 1 } }

    defaultConfig {
        // The final app gets its own id and its owner's key, so a trial can never replace it.
        applicationId = "app.hisend.trial"
        minSdk = 29
        targetSdk = 36
        versionCode = (System.getenv("GITHUB_RUN_NUMBER") ?: "1").toInt()
        versionName = "0.3.0"
        // Phones are arm64. The test emulator in CI is not.
        ndk { abiFilters += if (project.hasProperty("emulator")) "x86_64" else "arm64-v8a" }
    }
    androidResources { localeFilters += listOf("ar", "en") }
    buildFeatures { compose = true }
    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.getByName("debug")
        }
    }
    // Compressed in the download. Android unpacks it once while installing.
    packaging {
        jniLibs.useLegacyPackaging = true
        resources.excludes += listOf("META-INF/**", "kotlin/**", "DebugProbesKt.bin", "*.properties")
    }
    dependenciesInfo { includeInApk = false }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2026.12.00"))
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.activity:activity-compose:1.13.1")
}

// Export the exact resolved runtime artifacts and POMs for the distribution's
// notice bundle. This is a developer task; it does not add an app dependency.
tasks.register("exportDependencyMetadata") {
    doLast {
        fun resolvePom(coordinate: String) = configurations.detachedConfiguration(
            dependencies.create("$coordinate@pom")
        ).apply { isTransitive = false }.singleFile

        fun licensePoms(first: java.io.File): List<String> {
            val poms = mutableListOf<String>()
            var current = first
            while (true) {
                check(poms.size < 10 && current.absolutePath !in poms) { "Cyclic or overly deep POM inheritance" }
                poms.add(current.absolutePath)
                val factory = javax.xml.parsers.DocumentBuilderFactory.newInstance()
                factory.isNamespaceAware = true
                factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true)
                val document = factory.newDocumentBuilder().parse(current)
                if (document.getElementsByTagNameNS("*", "licenses").length > 0) break
                val nodes = document.documentElement.childNodes
                val parent = (0 until nodes.length).map { nodes.item(it) }
                    .filterIsInstance<org.w3c.dom.Element>().firstOrNull { it.localName == "parent" } ?: break
                fun field(name: String) = parent.getElementsByTagNameNS("*", name).item(0)?.textContent?.trim().orEmpty()
                val coordinate = listOf(field("groupId"), field("artifactId"), field("version"))
                check(coordinate.all { it.isNotEmpty() && !it.contains('$') }) { "Unresolved POM parent: $coordinate" }
                current = resolvePom(coordinate.joinToString(":"))
            }
            return poms
        }

        val artifacts = configurations.getByName("releaseRuntimeClasspath").resolvedConfiguration.resolvedArtifacts
        val rows = artifacts.sortedBy { it.moduleVersion.id.toString() }.map { artifact ->
            val id = artifact.moduleVersion.id
            val pom = resolvePom("${id.group}:${id.name}:${id.version}")
            mapOf("id" to id.toString(), "artifact" to artifact.file.absolutePath, "pom" to pom.absolutePath, "poms" to licensePoms(pom))
        }
        val destination = layout.buildDirectory.file("dependency-notices/metadata.json").get().asFile
        destination.parentFile.mkdirs()
        destination.writeText(groovy.json.JsonOutput.prettyPrint(groovy.json.JsonOutput.toJson(rows)))
        println("Exported ${rows.size} runtime artifacts to $destination")
    }
}
