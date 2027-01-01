# HiSend roadmap

These are intended tasks, not a release schedule. The [native app status](docs/08-native-apps-status.md) records existing evidence and limitations. Discuss scope in an issue before starting a large task.

## First public testing milestone

- [ ] Test physical arm64 Android against Windows 10/11 in both directions; record build IDs and file-integrity results.
- [ ] Test Wi-Fi discovery and reverse connections, including firewall and client-isolation cases.
- [ ] Measure large files, many small files, files over 4 GB, and recovery from a network interruption.
- [ ] Test reception with the phone screen off and document background and battery limits.
- [ ] Test TalkBack, Windows screen readers, keyboard navigation, large text, and Arabic layouts.

## Reliability and releases

- [ ] Store device identity using platform-protected storage.
- [ ] Restore resumable transfers after restarting the app.
- [ ] Add a Windows tray icon and make background reception explicit.
- [x] Generate dependency license inventories and ship original notices with trial distributions.
- [x] Publish versioned trial prereleases with checksums, build provenance, and installation/testing instructions.
- [ ] Establish production signing for Android and Windows.

## Later, after validation

- [ ] QR pairing and empty-folder transfers.
- [ ] Evaluate extracting `hisend-core` into a documented, versioned Rust library with a small example client and a supported API. It is currently internal and not published to crates.io.

## Ways to start contributing

- Improve Arabic or English strings in `design/strings.json` and regenerate them.
- Reproduce a device limitation with a minimal report.
- Improve setup documentation after following it on a clean machine.
- Document concrete problems with theme readability and keyboard focus.

We prioritize useful fixes and evidence from actual users. We do not claim adoption, performance, or platform support that has not been demonstrated.
