# HiSend | هاي سيند

**Local file sharing for Android and Windows, with Arabic and English interfaces.**

[العربية](README.ar.md) · [Contributing](CONTRIBUTING.md) · [Roadmap](ROADMAP.md) · [Security](SECURITY.md)

[![Core](https://github.com/Jamal-Ismail-Abusaada/HiSend/actions/workflows/core.yml/badge.svg)](https://github.com/Jamal-Ismail-Abusaada/HiSend/actions/workflows/core.yml)
[![Android](https://github.com/Jamal-Ismail-Abusaada/HiSend/actions/workflows/android.yml/badge.svg)](https://github.com/Jamal-Ismail-Abusaada/HiSend/actions/workflows/android.yml)
[![Windows](https://github.com/Jamal-Ismail-Abusaada/HiSend/actions/workflows/windows.yml/badge.svg)](https://github.com/Jamal-Ismail-Abusaada/HiSend/actions/workflows/windows.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

Send files directly between nearby devices on the same network, without an account or a cloud relay. HiSend combines a shared Rust transfer engine with Kotlin / Jetpack Compose on Android and Tauri 2 on Windows. It uses its own protocol and does not interoperate with LocalSend, Quick Share, or AirDrop.

> **Experimental, version 0.3.0.** Automated tests exercise the native apps against a test peer. Physical Android-to-Windows transfers, Wi-Fi discovery, real network throughput, and battery use still need validation. See the [current status](docs/08-native-apps-status.md) and [roadmap](ROADMAP.md).

<p>
  <img src="docs/images/android-arabic.png" width="240" alt="HiSend Android home screen in Arabic with send and receive controls">
  <img src="docs/images/windows-arabic.png" width="510" alt="HiSend Windows home screen in Arabic with file selection and receive controls">
</p>

Screenshots are from the actual apps running in CI: an Android emulator and a Windows runner, not physical-device demonstrations.

## What is implemented

- Direct encrypted sessions, device pairing and trust controls in a shared Rust engine.
- File and folder transfers, integrity checks, pause, cancellation, and resume during the running session.
- Arabic and English interfaces, right-to-left layouts, and light and dark themes.
- Native Android and Windows apps, with automated transfer tests against a Rust peer.

Known gaps include resume after restarting the app, OS-protected identity storage, a Windows tray icon, QR scanning, and empty folders. Android installers use a debug signing key; Windows installers have no production signing certificate. The project has not undergone an independent security audit.

## Try a trial build

1. Open the [Android workflow](https://github.com/Jamal-Ismail-Abusaada/HiSend/actions/workflows/android.yml) or [Windows workflow](https://github.com/Jamal-Ismail-Abusaada/HiSend/actions/workflows/windows.yml).
2. Select a successful run for `main` and download its artifact while signed into GitHub.
3. Extract `HiSend-android` for `HiSend-trial.apk`, or `HiSend-windows` for `HiSend-trial-setup.exe`.

| Platform | Trial target |
| --- | --- |
| Android | Android 10+, arm64 |
| Windows | Windows 10+, WebView2 runtime |

Artifacts expire after seven days. They are development snapshots, not stable releases. Maintainers can rebuild them with **Run workflow**. Trial Android builds use the separate package ID `app.hisend.trial`.

## Develop and test

With a current stable Rust toolchain compatible with the lockfiles:

```sh
git clone https://github.com/Jamal-Ismail-Abusaada/HiSend.git
cd HiSend
cargo test --locked --manifest-path core/Cargo.toml --no-fail-fast
```

Native build requirements are in [CONTRIBUTING.md](CONTRIBUTING.md). GitHub Actions also builds and tests both apps.

The older browser prototype remains available for UI experiments. With Node.js 24+, no npm installation is needed:

```sh
npm test
npm run check
npm run build
npm start
```

Open `http://127.0.0.1:5330`. This runs the legacy local server. Read its [limitations](docs/07-browser-preview.md) before using the optional network preview.

## Project layout

| Path | Purpose |
| --- | --- |
| `core/` | Shared Rust engine and integration tests |
| `android/` | Kotlin / Jetpack Compose app |
| `windows/` | Tauri 2 app and web UI |
| `design/` | Shared strings, icons, and design tokens |
| `scripts/e2e/` | Native application test automation |
| `docs/` | Architecture, decisions, testing, and status; mainly Arabic |
| `app/`, `server/`, `tests/` | Legacy browser prototype |
| `bench/` | Historical experiments, not current app performance claims |

## Help improve HiSend

We welcome reproducible device reports, Arabic/English wording improvements, accessibility testing, and focused fixes. Start with [CONTRIBUTING.md](CONTRIBUTING.md) and the [roadmap](ROADMAP.md). Report vulnerabilities through the [private security channel](SECURITY.md).

## License

HiSend's original code and assets are available under the [MIT License](LICENSE). Dependencies retain their own licenses; see [third-party information](THIRD_PARTY.md). HiSend is independent and is not affiliated with LocalSend.
