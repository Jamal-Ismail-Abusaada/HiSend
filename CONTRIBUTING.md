# Contributing to HiSend

Arabic and English reports and pull requests are welcome. HiSend is experimental; describe what you actually tested and distinguish physical-device results from emulator or loopback tests.

## Pick a useful change

See the [roadmap](ROADMAP.md). Wording corrections, device reports, accessibility checks, and clearer setup instructions are good first contributions. Discuss substantial protocol or architecture changes in an issue before implementing them. Report vulnerabilities [privately](SECURITY.md).

## Local checks

Clone the repository and create a branch. Use a current stable Rust toolchain compatible with the checked-in lockfiles; `core/Cargo.toml` declares the core's minimum compiler version. From the repository root:

```sh
cargo test --locked --manifest-path core/Cargo.toml --no-fail-fast
```

For browser prototype changes, install Node.js 24+ and run:

```sh
npm test
npm run check
npm run build
```

There are no npm runtime dependencies. On Windows PowerShell, use `npm.cmd` if execution policy blocks `npm.ps1`.

For shared strings, edit `design/strings.json`, run `node scripts/strings.mjs`, and commit generated Android and Windows strings together.

## Native builds

The workflows are the reference for the tested environments:

- [Android](.github/workflows/android.yml): JDK 21, Gradle compatible with the plugin in `android/build.gradle.kts`, Android SDK/NDK, and Rust Android targets. The workflow builds `libhisend_core.so` for arm64 and x86_64, copies it to `android/app/src/main/jniLibs/`, then runs `gradle --no-daemon --console=plain :app:assembleRelease` inside `android/`. Phones use arm64; `-Pemulator` selects x86_64. Never commit a signing key.
- [Windows](.github/workflows/windows.yml): Windows, Rust, Microsoft C++ build tools, Node.js, and WebView2. Inside `windows/`, run `npx --yes @tauri-apps/cli@2.13.1 icon ../design/app-icon.svg -o icons`, then `npx --yes @tauri-apps/cli@2.13.1 build`. The debugging-port configuration under `scripts/e2e/` is for tests only.

Native end-to-end tests use `core/examples/peer.rs` as the other endpoint. CI does not establish physical-device Wi-Fi discovery or Android-to-Windows interoperability.

## Device reports

Include the commit or Actions run, phone model and Android version, Windows version, network arrangement, transfer direction, file count and size, steps, expected behavior, and actual behavior. Use synthetic files. Remove device addresses, pairing codes, file contents, keys, and identifying metadata from logs and screenshots.

For performance claims, report network conditions and the measurement method. Historical results in `bench/` are not current native-app measurements.

## Pull requests

Keep changes focused. Explain the problem, resulting behavior, and checks run. Add regression coverage for behavioral fixes where practical, and screenshots for UI changes. Run checks relevant to changed files. Pull requests run the relevant CI workflows without production credentials.

Contributions are distributed under the [MIT License](LICENSE). Keep third-party notices and explain the source and license of imported code or assets. Follow the [code of conduct](CODE_OF_CONDUCT.md).
