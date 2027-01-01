"""Create synthetic device-test files, or verify a received set against its manifest.

No personal files, network access, or extra Python packages are needed.
"""
import argparse
import hashlib
import json
from pathlib import Path


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def create(args):
    root = args.directory
    # Never replace an existing test set or write into an existing user folder.
    root.mkdir(parents=True, exist_ok=False)
    block = bytes(range(256)) * 4096
    with (root / "large.bin").open("xb") as stream:
        for _ in range(args.size_mib):
            stream.write(block)
    samples = {"empty.txt": b"", "رحلة/نص عربي.txt": "ملف تجريبي من هاي سيند\n".encode(), "one/same.txt": b"first", "two/same.txt": b"second"}
    samples.update({f"small/{i:04}.txt": f"HiSend synthetic file {i}\n".encode() for i in range(args.small_files)})
    for relative, data in samples.items():
        path = root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    files = [{"path": p.relative_to(root).as_posix(), "bytes": p.stat().st_size, "sha256": digest(p)} for p in sorted(root.rglob("*")) if p.is_file()]
    (root / "manifest.json").write_text(json.dumps({"format": 1, "files": files}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Created {len(files)} synthetic files. Transfer the whole folder, including manifest.json.")


def verify(args):
    root = args.directory.resolve()
    manifest = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
    if manifest.get("format") != 1 or not manifest.get("files"):
        raise ValueError("Unsupported or empty manifest")
    failures = []
    for entry in manifest["files"]:
        path = (root / entry["path"]).resolve()
        if not path.is_relative_to(root) or path == root:
            raise ValueError("Manifest path leaves the test folder")
        if not path.is_file() or path.stat().st_size != entry["bytes"] or digest(path) != entry["sha256"]:
            failures.append(entry["path"])
    if failures:
        raise SystemExit("Missing or changed files: " + ", ".join(failures))
    print(f"PASS: all {len(manifest['files'])} files match their recorded sizes and SHA-256 digests.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["create", "verify"])
    parser.add_argument("directory", type=Path)
    parser.add_argument("--size-mib", type=int, choices=range(1, 8193), default=64, metavar="1..8192")
    parser.add_argument("--small-files", type=int, choices=range(1, 5001), default=100, metavar="1..5000")
    args = parser.parse_args()
    (create if args.action == "create" else verify)(args)
