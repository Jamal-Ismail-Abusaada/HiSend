"""Distribution checks: reject incomplete CI and preserve dependency notices."""
import importlib.util
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts" / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


release = load("hisend_release", "release.py")
notices = load("hisend_notices", "android-notices.py")


class ReleaseTests(unittest.TestCase):
    def run_result(self, **updates):
        return {"id": 1, "head_sha": "abc", "head_branch": "main", "event": "push", "conclusion": "success", **updates}

    def test_release_rejects_failed_incomplete_or_wrong_source_ci(self):
        for runs in [[], [self.run_result(conclusion="failure")], [self.run_result(head_sha="other")], [self.run_result(event="pull_request")]]:
            with self.subTest(runs=runs), patch.object(release, "gh", return_value=json.dumps({"workflow_runs": runs})):
                with self.assertRaises(RuntimeError):
                    release.successful_run("windows.yml", "abc")

    def test_latest_failed_run_does_not_fall_back_to_an_older_success(self):
        runs = [self.run_result(conclusion="failure"), self.run_result()]
        with patch.object(release, "gh", return_value=json.dumps({"workflow_runs": runs})):
            with self.assertRaises(RuntimeError):
                release.successful_run("windows.yml", "abc")

    def test_exact_source_success_is_accepted(self):
        run = self.run_result()
        with patch.object(release, "gh", return_value=json.dumps({"workflow_runs": [run]})):
            self.assertEqual(release.successful_run("windows.yml", "abc")["id"], 1)

    def test_packaged_copyright_notice_is_retained(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            artifact = root / "library.jar"
            with zipfile.ZipFile(artifact, "w") as archive:
                archive.writestr("META-INF/NOTICE.txt", "Copyright example contributor")
            pom = root / "library.pom"
            pom.write_text('<project xmlns="http://maven.apache.org/POM/4.0.0"><licenses><license><name>Apache License 2.0</name><url>https://www.apache.org/licenses/LICENSE-2.0</url></license></licenses></project>')
            metadata = root / "metadata.json"
            metadata.write_text(json.dumps([{"id": "example:library:1.0", "artifact": str(artifact), "pom": str(pom)}]))
            output = root / "notices.txt"
            notices.generate(metadata, output)
            text = output.read_text(encoding="utf-8")
            self.assertIn("Copyright example contributor", text)
            self.assertIn("TERMS AND CONDITIONS", text)
            self.assertIn("example:library:1.0", text)

    def test_missing_android_license_requires_review(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            pom = root / "library.pom"
            pom.write_text('<project xmlns="http://maven.apache.org/POM/4.0.0"/>')
            metadata = root / "metadata.json"
            metadata.write_text(json.dumps([{"id": "example:library:1.0", "pom": str(pom)}]))
            with self.assertRaisesRegex(ValueError, "Review the license"):
                notices.generate(metadata, root / "notices.txt")

    def test_inherited_maven_license_is_retained(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            artifact = root / "library.jar"
            with zipfile.ZipFile(artifact, "w"):
                pass
            child = root / "child.pom"
            child.write_text('<project xmlns="http://maven.apache.org/POM/4.0.0"/>')
            parent = root / "parent.pom"
            parent.write_text('<project xmlns="http://maven.apache.org/POM/4.0.0"><licenses><license><name>Apache License 2.0</name></license></licenses></project>')
            metadata = root / "metadata.json"
            metadata.write_text(json.dumps([{"id": "example:child:1.0", "artifact": str(artifact), "pom": str(child), "poms": [str(child), str(parent)]}]))
            output = root / "notices.txt"
            notices.generate(metadata, output)
            self.assertIn("Apache License 2.0", output.read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
