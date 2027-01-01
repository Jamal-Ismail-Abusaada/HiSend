"""Package a prerelease only from successful main-branch CI at the exact source SHA."""
import hashlib
import json
import os
import re
import subprocess
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
REPO = os.environ.get("GITHUB_REPOSITORY", "Jamal-Ismail-Abusaada/HiSend")


def gh(*args):
    return subprocess.check_output(["gh", *map(str, args)], text=True, encoding="utf-8").strip()


def successful_run(workflow, sha):
    runs = json.loads(gh("api", f"repos/{REPO}/actions/workflows/{workflow}/runs?head_sha={sha}&status=completed&per_page=10"))["workflow_runs"]
    runs = [run for run in runs if run["head_sha"] == sha and run["head_branch"] == "main" and run["event"] in ("push", "workflow_dispatch")]
    if not runs or runs[0]["conclusion"] != "success":
        raise RuntimeError(f"Need a successful {workflow} run on main at {sha}")
    return runs[0]


def main():
    tag = os.environ["RELEASE_TAG"]
    version = json.loads((ROOT / "windows/tauri.conf.json").read_text())["version"]
    if not re.fullmatch(r"v" + re.escape(version) + r"-alpha\.[1-9][0-9]*", tag):
        raise ValueError(f"Expected a prerelease tag such as v{version}-alpha.1")
    sha = gh("api", f"repos/{REPO}/commits/main", "--jq", ".sha")
    local_sha = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    if sha != local_sha:
        raise RuntimeError("Release checkout must match the current main commit")
    runs = {key: successful_run(f"{key}.yml", sha) for key in ("core", "android", "windows", "preview")}
    out = ROOT / "output" / tag
    out.mkdir(parents=True, exist_ok=False)
    with tempfile.TemporaryDirectory(prefix="hisend-release-") as temporary:
        work = Path(temporary)
        for platform in ("android", "windows"):
            gh("run", "download", runs[platform]["id"], "--repo", REPO, "--name", f"HiSend-{platform}", "--dir", work / platform)
            binary = "HiSend-trial.apk" if platform == "android" else "HiSend-trial-setup.exe"
            source = work / platform
            if not (source / binary).is_file() or not (source / "licenses/RUST.txt").is_file():
                raise RuntimeError(f"Missing {platform} binary or Rust notices")
            if platform == "android" and not (source / "licenses/ANDROID.txt").is_file():
                raise RuntimeError("Missing Android runtime dependency notices")
            build = {"tag": tag, "source_commit": sha, "repository": f"https://github.com/{REPO}", "platform": platform, "trial_signing": "Android debug key" if platform == "android" else "No production Authenticode signature", "checks": {key: run["html_url"] for key, run in runs.items()}}
            (source / "BUILD_INFO.json").write_text(json.dumps(build, indent=2) + "\n", encoding="utf-8")
            (source / "INSTALL.txt").write_text(
                f"HiSend {tag} — experimental {platform} trial\n\n"
                f"Install {binary}. Android requires arm64 and Android 10+. Windows requires Windows 10+ and WebView2.\n"
                "These builds do not use production signing. Test with synthetic files.\n"
                "Connect your own devices to the same private network, open both apps, and enable receiving.\n"
                "Compare pairing numbers and approve the transfer.\n"
                "Physical-device interoperability and Wi-Fi discovery still require validation.\n"
                "Closing the Windows app stops reception; resume after restarting is not implemented.\n\n"
                f"Testing guide: https://github.com/{REPO}/blob/{sha}/TESTING.md\n"
                f"Private security reporting: https://github.com/{REPO}/security/advisories/new\n"
                "Keep the accompanying LICENSE and licenses directory when redistributing.\n", encoding="utf-8")
            filename = f"HiSend-{tag[1:]}-{'android-arm64' if platform == 'android' else 'windows-x64'}.zip"
            with zipfile.ZipFile(out / filename, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
                for path in sorted(source.rglob("*")):
                    if path.is_file():
                        archive.write(path, path.relative_to(source).as_posix())
                archive.write(ROOT / "LICENSE", "LICENSE")
                archive.write(ROOT / "TESTING.md", "TESTING.md")
                archive.write(ROOT / "SECURITY.md", "SECURITY.md")
            print(f"Packaged {filename}")
        # Retain screenshots from the same tested source for a truthful walkthrough.
        for platform in ("windows", "android"):
            gh("run", "download", runs[platform]["id"], "--repo", REPO, "--name", f"{platform}-screens", "--dir", out / "screens" / platform)
    notes = [f"# HiSend {tag}\n", "An experimental Android/Windows local file-sharing preview with Arabic and English interfaces.\n", "## Download\n", "Extract the ZIP for your platform, read INSTALL.txt, and keep its license notices. Android: arm64, Android 10+. Windows: x64, Windows 10+ with WebView2.\n", "## Changes\n", "- Preserve text selections during live state updates on Windows.\n- Allow Escape to cancel the exit confirmation.\n- Explain rejected sends and preserve the draft.\n- Move keyboard focus to incoming request headings.\n- Add browser regression and automated accessibility checks for Arabic and English.\n- Include dependency license notices, a device-testing guide, and synthetic file/hash verification tooling.\n", "## Validation and limitations\n", "Native apps were tested in CI against a Rust test peer. The walkthrough uses actual CI screenshots, not physical-device footage. Physical Android-to-Windows transfers, Wi-Fi discovery, background behavior, speed, and battery use still require validation. These builds use trial signing; there is no independent security audit. Resume after app restart and a Windows tray icon are not implemented.\n", "## Verified build provenance\n", f"Source commit: `{sha}`\n"]
    notes.extend(f"- [{key}]({run['html_url']})" for key, run in runs.items())
    (out / "RELEASE_NOTES.md").write_text("\n".join(notes) + "\n", encoding="utf-8")
    print(f"Release staging directory: {out}")


if __name__ == "__main__":
    main()
