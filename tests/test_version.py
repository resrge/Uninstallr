"""Canonical source and frozen helper version behavior, without Windows actions."""
from __future__ import annotations

import importlib.util
import json
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "helper"))
from uninstallr._version import read_version_file, resolve_version, validate_version  # noqa: E402

spec = importlib.util.spec_from_file_location("uninstallr_stamp_version", ROOT / "scripts" / "stamp-helper-version.py")
stamp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(stamp)


class VersionTests(unittest.TestCase):
    def test_running_source_helper_matches_package_json(self):
        expected = json.loads((ROOT / "package.json").read_text(encoding="utf-8-sig"))["version"]
        response = subprocess.run([sys.executable, "-B", str(ROOT / "helper" / "main.py"), "--version"],
                                  capture_output=True, text=True, check=True)
        self.assertEqual(response.stdout.strip(), expected)

    def test_clean_source_process_picks_up_package_version_change(self):
        with tempfile.TemporaryDirectory(prefix="uninstallr-version-") as folder:
            project = Path(folder)
            package = project / "package.json"
            module = project / "helper" / "uninstallr"
            module.mkdir(parents=True)
            for filename in ("__init__.py", "_version.py"):
                shutil.copyfile(ROOT / "helper" / "uninstallr" / filename, module / filename)
            code = "import sys; sys.path.insert(0,sys.argv[1]); import uninstallr; print(uninstallr.VERSION)"
            for version in ("0.1.0-alpha.1", "0.1.0-alpha.2", "1.2.0"):
                package.write_text(json.dumps({"version": version}), encoding="utf-8")
                result = subprocess.run([sys.executable, "-I", "-B", "-c", code, str(project / "helper")],
                                        check=True, capture_output=True, text=True)
                self.assertEqual(result.stdout.strip(), version)

    def test_generated_stamp_is_replaced_when_release_version_changes(self):
        with tempfile.TemporaryDirectory(prefix="uninstallr-stamp-") as folder:
            root = Path(folder)
            package = root / "package.json"
            generated = root / "generated"
            for version in ("0.1.0-alpha.1", "0.1.0-alpha.10+build.007", "1.0.0"):
                package.write_text(json.dumps({"version": version}), encoding="utf-8")
                self.assertEqual(stamp.stamp_version(package, generated), version)
                self.assertEqual(runpy.run_path(str(generated / "_uninstallr_build_version.py"))["VERSION"], version)
                self.assertEqual([path.name for path in generated.iterdir()], ["_uninstallr_build_version.py"])

    def test_frozen_helper_uses_embedded_version_without_reading_source(self):
        embedded = types.ModuleType("_uninstallr_build_version")
        embedded.VERSION = "2.0.0-beta.4"
        with patch.dict(sys.modules, {"_uninstallr_build_version": embedded}):
            self.assertEqual(resolve_version(Path("does-not-exist/package.json"), frozen=True), "2.0.0-beta.4")

    def test_missing_or_invalid_embedded_version_fails_without_old_fallback(self):
        with patch("uninstallr._version.importlib.import_module", side_effect=ModuleNotFoundError("missing")):
            with self.assertRaisesRegex(RuntimeError, "Bundled helper version metadata"):
                resolve_version(frozen=True)
        embedded = types.ModuleType("_uninstallr_build_version")
        embedded.VERSION = "not-a-release"
        with patch.dict(sys.modules, {"_uninstallr_build_version": embedded}):
            with self.assertRaisesRegex(RuntimeError, "Bundled helper version metadata"):
                resolve_version(frozen=True)

    def test_invalid_or_missing_source_version_is_not_silently_replaced(self):
        for value in (None, 123, "v1.2.3", "01.2.3", "1.2.3-alpha.01", "1.2.3\n",
                      "9007199254740992.0.0", "1.2.3-alpha.9007199254740992"):
            with self.subTest(version=value), self.assertRaises(ValueError):
                validate_version(value)
        with tempfile.TemporaryDirectory(prefix="uninstallr-version-invalid-") as folder:
            package = Path(folder) / "package.json"
            package.write_text('{"version":"broken"}', encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "package.json"):
                resolve_version(package, frozen=False)
            with self.assertRaises(ValueError):
                stamp.stamp_version(package, Path(folder) / "generated")
            self.assertFalse((Path(folder) / "generated").exists())

    def test_bom_package_metadata_is_supported(self):
        with tempfile.TemporaryDirectory(prefix="uninstallr-version-bom-") as folder:
            package = Path(folder) / "package.json"
            package.write_text('{"version":"1.2.3"}', encoding="utf-8-sig")
            self.assertEqual(read_version_file(package), "1.2.3")


if __name__ == "__main__":
    unittest.main()
