# Third-party software and assets

The root MIT license covers HiSend's original code and assets. Dependencies retain their licenses. Other projects' names and logos are not licensed by this repository.

| Component | Dependency declarations and resolved versions |
| --- | --- |
| Rust engine | `core/Cargo.toml`, `core/Cargo.lock` |
| Windows app | `windows/Cargo.toml`, `windows/Cargo.lock` |
| Android app | `android/build.gradle.kts`, `android/app/build.gradle.kts` |
| Browser prototype | `package.json`; no npm runtime dependencies |
| CI and tooling | `.github/workflows/`, `CONTRIBUTING.md` |

Dependencies include rustls, ring, BLAKE3, serde, Tauri, Kotlin, and AndroidX / Jetpack Compose. Consult each resolved dependency's distribution for its license and notices, including transitive and bundled native components.

This file is an index. The binary distributions carry generated notice bundles: Rust dependency texts are collected using pinned cargo-about 0.9.3 and the checked-in lockfiles, including transitive dependencies; Android runtime artifacts are resolved by Gradle and their POM license metadata and packaged legal notices are retained. Missing or unrecognized Android license metadata stops the build for review. Configuration and the Apache 2.0 text are in `licenses/`.

Original Rust license/notice files are also preserved separately, with a per-file hash index, so nonstandard filenames such as `license-mit` and `LICENSE_MIT` retain their original copyright lines even if the interpretation tool falls back to canonical text. This source bundle may conservatively include additional target/build dependencies.

Windows installs the generated `licenses` directory. Android includes the texts in `assets/licenses/`. The release ZIPs also include the notice files and HiSend's MIT license alongside the binaries. Keep these together when redistributing. See [generation instructions](CONTRIBUTING.md#generate-distribution-notices).

HiSend is independent of LocalSend and uses a separate protocol. References in design documents are research context, not endorsements or permission to copy code or assets. Imported material must have a documented compatible license and retain required notices.
