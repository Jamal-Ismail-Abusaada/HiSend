# Changelog

## 0.3.0-alpha.1 — first public testing preview

- Preserve Windows text selection, selection direction, and field scroll position across state redraws.
- Let Escape cancel the exit confirmation without ending a transfer.
- Show failed command/send explanations while preserving the pending draft.
- Focus new screen / incoming-request headings for keyboard users; do not interrupt focus for routine progress updates.
- Add four browser regressions and eight automated accessibility cases across Arabic/English screens, alongside existing native and browser transfer tests.
- Check all 1,500 files in the core's many-small-files integration case.
- Add generated dependency notices to trial distributions and preserve packaged Android legal notices.
- Add verified-source prerelease packaging, SHA-256 checksums, build provenance, and a silent native CI screenshot walkthrough with transcript and captions.
- Add a physical-device testing guide, synthetic-file generator/hash verifier, and a prepared volunteer-testing invitation.

Experimental limitations remain: physical Android-to-Windows operation and Wi-Fi discovery need validation, identity storage is not platform-protected, resume does not persist after app restart, Windows has no tray icon, and trial builds do not use production signing.
