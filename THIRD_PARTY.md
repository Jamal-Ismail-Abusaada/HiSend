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

This index is not a complete binary-distribution notice bundle. Before publishing versioned binary releases, maintainers must inventory dependencies and include the license texts and notices those distributions require. This remains a [release task](ROADMAP.md).

HiSend is independent of LocalSend and uses a separate protocol. References in design documents are research context, not endorsements or permission to copy code or assets. Imported material must have a documented compatible license and retain required notices.
