"""Platform-independent boundary checks. No test runs a real uninstaller."""
from __future__ import annotations

from copy import deepcopy
import json
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "helper"))

from uninstallr.demo import DemoBackend
from uninstallr.engine import Engine
from uninstallr.models import HelperError
from uninstallr.windows import (appx_records, arp_command, arp_record, executable_and_tail,
                                local_absolute, safe_leftover_path, winget_records, WindowsBackend)


class PlanTests(unittest.TestCase):
    def setUp(self):
        self.backend = DemoBackend()
        self.engine = Engine(self.backend)
        self.inventory = self.engine.inventory({"includeWinget": True})
        self.desktop = next(a for a in self.inventory["apps"] if a["source"] == "win32" and a["canUninstall"])
        self.winget = next(a for a in self.inventory["apps"] if a["source"] == "winget")

    def make_plan(self, app=None):
        return self.engine.plan({"appIds": [(app or self.desktop)["id"]], "silent": False})

    def test_unknown_id_cannot_become_an_executable(self):
        with self.assertRaises(HelperError) as error:
            self.engine.plan({"appIds": ['C:\\Windows\\System32\\cmd.exe']})
        self.assertEqual(error.exception.code, "UNKNOWN_APP")

    def test_mixed_winget_batch_is_rejected(self):
        with self.assertRaises(HelperError) as error:
            self.engine.plan({"appIds": [self.desktop["id"], self.winget["id"]]})
        self.assertEqual(error.exception.code, "MIXED_SOURCE_BATCH")

    def test_protected_entry_is_not_plannable(self):
        protected = next(a for a in self.inventory["apps"] if not a["canUninstall"])
        with self.assertRaises(HelperError) as error:
            self.make_plan(protected)
        self.assertEqual(error.exception.code, "PROTECTED")

    def test_duplicate_selections_rejected(self):
        with self.assertRaises(HelperError) as error:
            self.engine.plan({"appIds": [self.desktop["id"], self.desktop["id"]]})
        self.assertEqual(error.exception.code, "DUPLICATE_SELECTION")

    def test_expired_plan_cannot_run(self):
        plan = self.make_plan()
        self.engine.plans[plan["planId"]]["deadline"] = self.engine.clock() - 1
        with self.assertRaises(HelperError) as error:
            self.engine.execute({"planId": plan["planId"], "appId": self.desktop["id"]})
        self.assertEqual(error.exception.code, "PLAN_EXPIRED")
        self.assertFalse(self.backend.removed)

    def test_inventory_refresh_invalidates_old_review(self):
        plan = self.make_plan()
        self.engine.inventory({})
        with self.assertRaises(HelperError):
            self.engine.execute({"planId": plan["planId"], "appId": self.desktop["id"]})

    def test_one_use_plan_and_demo_state_change(self):
        plan = self.make_plan()
        args = {"planId": plan["planId"], "appId": self.desktop["id"]}
        result = self.engine.execute(args)
        self.assertEqual(result["status"], "demo")
        with self.assertRaises(HelperError) as error:
            self.engine.execute(args)
        self.assertEqual(error.exception.code, "PLAN_USED")
        refreshed = self.engine.inventory({})
        self.assertNotIn(self.desktop["id"], [a["id"] for a in refreshed["apps"]])
        leftovers = self.engine.scan_leftovers({"appIds": [self.desktop["id"]]})
        self.assertEqual(len(leftovers["candidates"]), 1)
        self.assertIn("Simulated", leftovers["candidates"][0]["reason"])

    def test_stale_installation_never_launches(self):
        plan = self.make_plan()
        source = next(r for r in self.backend.records if r.public["id"] == self.desktop["id"])
        source.public["version"] = "changed-after-review"
        result = self.engine.execute({"planId": plan["planId"], "appId": self.desktop["id"]})
        self.assertEqual(result["status"], "failed")
        self.assertIn("STALE_PLAN", result["message"])
        self.assertFalse(self.backend.removed)

    def test_disappearing_app_is_skipped(self):
        plan = self.make_plan()
        self.backend.removed.add(self.desktop["id"])
        with patch.object(self.backend, "run") as run:
            result = self.engine.execute({"planId": plan["planId"], "appId": self.desktop["id"]})
        self.assertEqual(result["status"], "skipped")
        run.assert_not_called()

    def test_leftovers_require_confirmed_removal(self):
        report = self.engine.scan_leftovers({"appIds": [self.desktop["id"]]})
        self.assertEqual(report["candidates"], [])
        self.assertIn("no confirmed removal", report["warnings"][0])

    def test_exit_zero_does_not_claim_unverified_removal(self):
        self.backend.demo = False
        plan = self.make_plan()
        with patch.object(self.backend, "run", return_value=(0, "")), \
             patch.object(self.backend, "verify_absent", return_value=(None, "Unable to verify.")):
            result = self.engine.execute({"planId": plan["planId"], "appId": self.desktop["id"]})
        self.assertEqual(result["status"], "completed")
        self.assertNotIn(self.desktop["id"], self.engine.removed)

    def test_verified_removal_and_reboot_code(self):
        self.backend.demo = False
        plan = self.make_plan()
        with patch.object(self.backend, "run", return_value=(3010, "")), \
             patch.object(self.backend, "verify_absent", return_value=(True, "Verified.")):
            result = self.engine.execute({"planId": plan["planId"], "appId": self.desktop["id"]})
        self.assertEqual(result["status"], "removed")
        self.assertTrue(result["rebootRequired"])

    def test_vendor_cancel_is_distinct_from_failure(self):
        plan = self.make_plan()
        with patch.object(self.backend, "run", return_value=(1602, "")):
            result = self.engine.execute({"planId": plan["planId"], "appId": self.desktop["id"]})
        self.assertEqual(result["status"], "cancelled")

    def test_arbitrary_method_is_rejected(self):
        with self.assertRaises(HelperError) as error:
            self.engine.handle("deleteDirectory", {"path": "C:\\"})
        self.assertEqual(error.exception.code, "UNKNOWN_METHOD")


class WindowsIdentityTests(unittest.TestCase):
    def test_unquoted_path_with_spaces_is_not_guessed(self):
        with self.assertRaises(HelperError):
            executable_and_tail(r'C:\Program Files\Acme\uninstall.exe /S')

    def test_preserve_vendor_tail_without_shell_parsing(self):
        path, tail = executable_and_tail(r'"C:\Program Files\Acme\uninstall.exe" /S _?=C:\Program Files\Acme')
        self.assertEqual(path, r"C:\Program Files\Acme\uninstall.exe")
        self.assertEqual(tail, r" /S _?=C:\Program Files\Acme")

    def test_remote_relative_and_script_hosts_are_rejected(self):
        for command in [r'\\server\share\uninstall.exe', r'..\uninstall.exe',
                        r'C:\Windows\System32\cmd.exe /c del data',
                        r'C:\Windows\System32\rundll32.exe setup.dll,Uninstall',
                        r'C:\\folder\..\tool.exe', '"C:\\Apps\\tool.exe"/bad']:
            with self.subTest(command=command), self.assertRaises(HelperError):
                executable_and_tail(command)

    def test_msi_product_code_not_original_command_controls_removal(self):
        guid = "{12345678-ABCD-1234-ABCD-123456789012}"
        record = arp_record("HKLM", 64, guid, {"DisplayName": "Example Product", "WindowsInstaller": 1,
            "UninstallString": "msiexec.exe /I" + guid}, r"C:\Windows\System32")
        command = arp_command(record, r"C:\Windows\System32", True, require_exists=False)
        self.assertEqual(command.argv, (r"C:\Windows\System32\msiexec.exe", "/x", guid, "/norestart", "/quiet"))

    def test_msi_invalid_guid_and_shared_runtime_are_blocked(self):
        for key, values in [("Not-A-GUID", {"DisplayName": "Example", "WindowsInstaller": 1}),
                            ("Runtime", {"DisplayName": "Microsoft Visual C++ Redistributable", "UninstallString": r"C:\x\uninstall.exe"})]:
            record = arp_record("HKLM", 64, key, values, r"C:\Windows\System32")
            self.assertFalse(record.public["canUninstall"])

    def test_vendor_command_is_never_silently_truncated_or_sanitized(self):
        for raw in [r"C:\Apps\Example\uninstall.exe " + "x" * 32768,
                    "C:\\Apps\\Example\\uninstall.exe\x00 /S"]:
            record = arp_record("HKCU", 64, "Example", {"DisplayName": "Example", "UninstallString": raw}, r"C:\Windows\System32")
            self.assertFalse(record.public["canUninstall"])

    def test_appx_protected_and_bundle_identity(self):
        rows = [
            {"Name": "Contoso.App", "PackageFullName": "Contoso.App_1.0_x64__abc", "Version": "1.0", "PackageFamilyName": "Contoso.App_abc", "SignatureKind": "Store"},
            {"Name": "Contoso.App", "PackageFullName": "Contoso.App_1.0_neutral_~_abc", "Version": "1.0", "PackageFamilyName": "Contoso.App_abc", "SignatureKind": "Store", "IsBundle": True},
            {"Name": "Microsoft.WindowsStore", "PackageFullName": "Microsoft.WindowsStore_1.0_x64__abc", "SignatureKind": "Store"},
            {"Name": "Contoso.System", "PackageFullName": "Contoso.System_1.0_x64__abc", "SignatureKind": 4},
            {"Name": "Contoso.Unsafe", "PackageFullName": "bad;Remove-Item"},
        ]
        records = appx_records(rows)
        # The bundle's '~' is legal in package identities and must not be mistaken for an injection.
        self.assertTrue(any(r.public["name"] == "Contoso.App" for r in records))
        self.assertTrue(all(not r.public["canUninstall"] for r in records if r.public["name"].startswith("Microsoft.") or r.public["name"] == "Contoso.System"))
        self.assertFalse(any(r.public["name"] == "Contoso.Unsafe" for r in records))

    def test_winget_only_known_source_and_valid_ids(self):
        document = {"Sources": [
            {"SourceDetails": {"Name": "winget"}, "Packages": [
                {"PackageIdentifier": "VideoLAN.VLC", "Version": "3.0.21"},
                {"PackageIdentifier": "Microsoft.VCRedist.2015+.x64", "Version": "14"},
                {"PackageIdentifier": "bad;cmd.exe"},
                {"PackageIdentifier": "--override"}]},
            {"SourceDetails": {"Name": "untrusted-source"}, "Packages": [{"PackageIdentifier": "Contoso.Tool"}]}]}
        records = winget_records(document)
        self.assertEqual([r.public["name"] for r in records], ["VideoLAN.VLC", "Microsoft.VCRedist.2015+.x64"])
        self.assertTrue(records[0].public["canUninstall"])
        self.assertFalse(records[1].public["canUninstall"])

    def test_leftover_checks_shared_parents_roots_and_traversal(self):
        protected = [r"C:\Program Files", r"C:\Users\Alice", r"C:\Windows"]
        cases = ["C:\\", r"C:\Program Files", r"\\server\share\Example", r"C:\Programs\..\Example", r"C:\Program Files\Example"]
        for path in cases:
            with self.subTest(path=path):
                safe, reason = safe_leftover_path(path, "Example", "Company", [r"C:\Program Files\Example\SharedApp"], protected)
                self.assertFalse(safe)
        safe, _ = safe_leftover_path(r"C:\Program Files\Example", "Example", "Company", [r"C:\Program Files\Other"], protected)
        self.assertTrue(safe)

    def test_winget_omission_never_proves_removed(self):
        backend = object.__new__(WindowsBackend)
        record = winget_records({"Sources": [{"SourceDetails": {"Name": "winget"},
            "Packages": [{"PackageIdentifier": "VideoLAN.VLC", "Version": "3.0"}]}]})[0]
        absent, message = backend.verify_absent(record)
        self.assertIsNone(absent)
        self.assertIn("cannot prove", message)

    def test_vendor_ui_has_own_console_and_cannot_write_json_pipe(self):
        backend = object.__new__(WindowsBackend)
        record = arp_record("HKCU", 64, "Example", {"DisplayName": "Example", "UninstallString": r'C:\Apps\Example\uninstall.exe /S'}, r"C:\Windows\System32")
        command = arp_command(record, r"C:\Windows\System32", False, require_exists=False)
        with patch.object(subprocess, "CREATE_NEW_CONSOLE", 16, create=True), \
             patch.object(subprocess, "run", return_value=subprocess.CompletedProcess("vendor", 0)) as run:
            code, _ = backend.run(record, command)
        self.assertEqual(code, 0)
        self.assertEqual(run.call_args.kwargs["creationflags"], 16)
        self.assertTrue(run.call_args.kwargs["close_fds"])
        self.assertNotIn("stdin", run.call_args.kwargs)
        self.assertNotIn("stdout", run.call_args.kwargs)
        self.assertFalse(run.call_args.kwargs["shell"])


class ProtocolTests(unittest.TestCase):
    def test_demo_json_lines_and_malformed_request(self):
        requests = [{"id": "one", "method": "hello", "params": {}},
                    {"id": "two", "method": "inventory", "params": {"includeWinget": False}}]
        completed = subprocess.run([sys.executable, str(ROOT / "helper" / "main.py"), "--demo"],
            input="not json\n" + "\n".join(json.dumps(r) for r in requests) + "\n",
            text=True, capture_output=True, check=True)
        replies = [json.loads(line) for line in completed.stdout.splitlines()]
        self.assertEqual(replies[0]["error"]["code"], "INVALID_JSON")
        self.assertTrue(replies[1]["result"]["demo"])
        self.assertGreater(len(replies[2]["result"]["apps"]), 0)
        self.assertEqual(completed.stderr, "")


if __name__ == "__main__":
    unittest.main()
