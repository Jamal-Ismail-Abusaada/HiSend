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
        val artifacts = configurations.getByName("releaseRuntimeClasspath").resolvedConfiguration.resolvedArtifacts
        val rows = artifacts.sortedBy { it.moduleVersion.id.toString() }.map { artifact ->
            val id = artifact.moduleVersion.id
            val pom = configurations.detachedConfiguration(
                dependencies.create("${id.group}:${id.name}:${id.version}@pom")
            ).apply { isTransitive = false }.singleFile
            mapOf("id" to id.toString(), "artifact" to artifact.file.absolutePath, "pom" to pom.absolutePath)
        }
        val destination = layout.buildDirectory.file("dependency-notices/metadata.json").get().asFile
        destination.parentFile.mkdirs()
        destination.writeText(groovy.json.JsonOutput.prettyPrint(groovy.json.JsonOutput.toJson(rows)))
        println("Exported ${rows.size} runtime artifacts to $destination")
    }
}
