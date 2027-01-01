"""Retain resolved Android dependency metadata and packaged legal notices.

Fail on an unfamiliar or missing POM license rather than guessing its terms.
"""
import io
import json
import re
import sys
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET


def packaged_notices(data, prefix=""):
    found = []
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        for entry in sorted(archive.namelist()):
            basename = entry.rsplit("/", 1)[-1]
            if re.match(r"^(?:licen[cs]e|notice|copying|copyright)(?:[._-].*)?$", basename, re.I):
                found.append((prefix + entry, archive.read(entry).decode("utf-8", errors="replace")))
            elif entry == "classes.jar":
                found.extend(packaged_notices(archive.read(entry), prefix + "classes.jar/"))
    return found


def generate(metadata, destination):
    root = Path(__file__).resolve().parent.parent
    rows = json.loads(Path(metadata).read_text(encoding="utf-8"))
    if not rows:
        raise ValueError("No Android runtime dependencies were resolved")
    chunks = ["HiSend — resolved Android runtime dependency licenses\n"]
    inventory = []
    ns = {"m": "http://maven.apache.org/POM/4.0.0"}
    for row in rows:
        licenses = []
        for filename in row.get("poms", [row["pom"]]):
            pom = ET.parse(filename).getroot()
            licenses = [{"name": item.findtext("m:name", namespaces=ns), "url": item.findtext("m:url", namespaces=ns)} for item in pom.findall("m:licenses/m:license", ns)]
            if licenses:
                break
        if not licenses or not all("apache" in ((item["name"] or "") + (item["url"] or "")).lower() and "2.0" in ((item["name"] or "") + (item["url"] or "")) for item in licenses):
            raise ValueError(f"Review the license for {row['id']}: {licenses}")
        inventory.append({"id": row["id"], "licenses": licenses})
        chunks.append("\n" + "=" * 80 + "\n" + row["id"] + "\n")
        chunks.extend(f"{item['name']} — {item['url']}\n" for item in licenses)
        for name, text in packaged_notices(Path(row["artifact"]).read_bytes()):
            chunks.append(f"\nPackaged notice: {name}\n{text}\n")
    chunks.append("\n" + "=" * 80 + "\nFull Apache License 2.0 text\n")
    chunks.append((root / "licenses/Apache-2.0.txt").read_text(encoding="utf-8"))
    out = Path(destination)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("".join(chunks), encoding="utf-8")
    out.with_suffix(".json").write_text(json.dumps(inventory, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Retained licensing information for {len(rows)} Android runtime artifacts")


if __name__ == "__main__":
    generate(*sys.argv[1:])
