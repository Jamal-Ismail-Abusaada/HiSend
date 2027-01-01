# Security policy

HiSend 0.3.x is experimental. Fixes target the latest `main`; there is no supported stable release yet. Older browser prototypes are retained for development reference.

## Report privately

Use [GitHub private vulnerability reporting](https://github.com/Jamal-Ismail-Abusaada/HiSend/security/advisories/new). Include the affected commit, platform, expected and actual behavior, and a minimal reproduction with synthetic files. Avoid public issues or pull requests containing an unpatched vulnerability.

Never send real files, private keys, pairing credentials, device identities, or unredacted personal logs. If private reporting is unavailable, open an issue asking the maintainer to enable a private channel without including vulnerability details.

This is a small community project with no guaranteed response time. The maintainer will investigate reports and coordinate fixes and disclosure when possible.

## Current limitations

No independent security audit has been performed. Identity storage is in the app's private directory rather than platform-protected key storage. Trial installers do not use production signing. Physical-device discovery and background behavior require validation. See [current status](docs/08-native-apps-status.md).
