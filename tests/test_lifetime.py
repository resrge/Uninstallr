"""Installer coordination checks; Windows APIs and uninstallers are never run."""
from __future__ import annotations

import ctypes
import importlib.util
import io
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "helper"))

from uninstallr.lifetime import HelperLifetime, MUTEX_NAME
from uninstallr.models import HelperError
from uninstallr.windows import arp_command, arp_record, winget_records, WindowsBackend

MAIN_SPEC = importlib.util.spec_from_file_location("uninstallr_helper_main", ROOT / "helper" / "main.py")
HELPER_MAIN = importlib.util.module_from_spec(MAIN_SPEC)
MAIN_SPEC.loader.exec_module(HELPER_MAIN)


def fake_kernel(handle=0x123456789ABC):
    return SimpleNamespace(CreateMutexW=Mock(return_value=handle), CloseHandle=Mock(return_value=1))


class LifetimeTests(unittest.TestCase):
    def test_windows_marker_uses_pointer_sized_handles_and_closes_once(self):
        kernel = fake_kernel()
        lifetime = HelperLifetime(platform="nt", kernel32=kernel)
        with lifetime:
            kernel.CreateMutexW.assert_called_once_with(None, False, r"Local\Uninstallr.DesktopRunning")
            self.assertEqual(kernel.CreateMutexW.argtypes, [ctypes.c_void_p, ctypes.c_int, ctypes.c_wchar_p])
            self.assertIs(kernel.CreateMutexW.restype, ctypes.c_void_p)
            self.assertEqual(kernel.CloseHandle.argtypes, [ctypes.c_void_p])
            self.assertIs(kernel.CloseHandle.restype, ctypes.c_int)
            kernel.CloseHandle.assert_not_called()
        lifetime.close()
        kernel.CloseHandle.assert_called_once_with(0x123456789ABC)

    def test_multiple_helpers_keep_separate_handles_to_same_marker(self):
        kernel = fake_kernel()
        kernel.CreateMutexW.side_effect = [0x123456789ABC, 0x123456789ABD]
        with HelperLifetime(platform="nt", kernel32=kernel):
            with HelperLifetime(platform="nt", kernel32=kernel):
                self.assertEqual(kernel.CreateMutexW.call_count, 2)
                kernel.CloseHandle.assert_not_called()
            kernel.CloseHandle.assert_called_once_with(0x123456789ABD)
        self.assertEqual(kernel.CloseHandle.call_count, 2)
        self.assertEqual([call.args for call in kernel.CreateMutexW.call_args_list],
            [(None, False, MUTEX_NAME), (None, False, MUTEX_NAME)])

    def test_null_handle_stops_startup_without_closing_invalid_handle(self):
        kernel = fake_kernel(None)
        lifetime = HelperLifetime(platform="nt", kernel32=kernel)
        with self.assertRaises(HelperError) as error:
            with lifetime:
                self.fail("The helper must not run without its installer marker.")
        self.assertEqual(error.exception.code, "LIFETIME_MUTEX_FAILED")
        self.assertIn("Windows installer activity marker", str(error.exception))
        lifetime.close()
        kernel.CloseHandle.assert_not_called()

    def test_non_windows_demo_does_not_call_windows_apis(self):
        kernel = fake_kernel()
        with HelperLifetime(platform="posix", kernel32=kernel):
            pass
        kernel.CreateMutexW.assert_not_called()
        kernel.CloseHandle.assert_not_called()

    def test_exception_closes_handle_and_is_not_suppressed(self):
        kernel = fake_kernel()
        with self.assertRaisesRegex(RuntimeError, "request failed"):
            with HelperLifetime(platform="nt", kernel32=kernel):
                raise RuntimeError("request failed")
        kernel.CloseHandle.assert_called_once_with(0x123456789ABC)

    def test_windows_library_failure_has_clear_startup_error(self):
        with patch("uninstallr.lifetime.ctypes.WinDLL", create=True, side_effect=OSError("unavailable")):
            with self.assertRaises(HelperError) as error:
                with HelperLifetime(platform="nt"):
                    self.fail("Library failure must stop startup.")
        self.assertEqual(error.exception.code, "LIFETIME_MUTEX_FAILED")

    def test_main_holds_marker_during_both_live_and_demo_service(self):
        for argv, demo in ((["helper", "--demo"], True), (["helper"], False)):
            with self.subTest(demo=demo):
                kernel = fake_kernel()
                marker = HelperLifetime(platform="nt", kernel32=kernel)

                def serve(expected_demo):
                    self.assertEqual(expected_demo, demo)
                    kernel.CreateMutexW.assert_called_once_with(None, False, MUTEX_NAME)
                    kernel.CloseHandle.assert_not_called()
                    return 0

                with patch.object(HELPER_MAIN, "HelperLifetime", return_value=marker), \
                     patch.object(HELPER_MAIN, "serve", side_effect=serve), \
                     patch.object(sys, "argv", argv), \
                     patch.object(sys, "stdin", io.StringIO()), \
                     patch.object(sys, "stdout", io.StringIO()), \
                     patch.object(sys, "stderr", io.StringIO()):
                    self.assertEqual(HELPER_MAIN.main(), 0)
                kernel.CloseHandle.assert_called_once_with(0x123456789ABC)

    def test_main_reports_mutex_failure_and_does_not_start_service(self):
        kernel = fake_kernel(None)
        stderr = io.StringIO()
        with patch.object(HELPER_MAIN, "HelperLifetime", return_value=HelperLifetime(platform="nt", kernel32=kernel)), \
             patch.object(HELPER_MAIN, "serve") as serve, \
             patch.object(sys, "argv", ["helper", "--demo"]), \
             patch.object(sys, "stdin", io.StringIO()), \
             patch.object(sys, "stdout", io.StringIO()) as stdout, \
             patch.object(sys, "stderr", stderr):
            self.assertEqual(HELPER_MAIN.main(), 2)
        serve.assert_not_called()
        self.assertEqual(stdout.getvalue(), "")
        self.assertIn("Windows installer activity marker", stderr.getvalue())
        kernel.CloseHandle.assert_not_called()


class SelfUninstallTests(unittest.TestCase):
    SYSTEM_DIR = r"C:\Windows\System32"
    INNO_KEY = "{C2ABE5C0-ED02-4E2E-A0A4-92E6C24D4753}_is1"

    def desktop_record(self, name, key="vendor-key"):
        return arp_record("HKCU", 64, key, {
            "DisplayName": name,
            "UninstallString": r'"C:\Tools\App\unins000.exe"',
        }, self.SYSTEM_DIR)

    def assert_self_blocked(self, record):
        self.assertFalse(record.public["canUninstall"])
        self.assertIn("Close Uninstallr", record.public["reason"])
        self.assertIn("Windows Settings", record.public["reason"])

    def test_win32_exact_name_or_stable_inno_key_is_blocked(self):
        for name, key in (("Uninstallr", "vendor-key"), ("uNiNsTaLlR", "vendor-key"),
                          ("Renamed product", self.INNO_KEY.lower())):
            with self.subTest(name=name, key=key):
                record = self.desktop_record(name, key)
                self.assert_self_blocked(record)
                # Command validation must enforce the rule independently of UI flags.
                record.public["canUninstall"] = True
                with self.assertRaises(HelperError) as error:
                    arp_command(record, self.SYSTEM_DIR, False, require_exists=False)
                self.assertEqual(error.exception.code, "PROTECTED")

    def test_win32_similar_unrelated_names_and_keys_remain_available(self):
        for name, key in (("Uninstallr Tools", "vendor-key"), ("NotUninstallr", "vendor-key"),
                          ("Other product", self.INNO_KEY + "-extra")):
            with self.subTest(name=name, key=key):
                self.assertTrue(self.desktop_record(name, key).public["canUninstall"])

    def test_winget_exact_id_and_product_segment_are_blocked(self):
        for identifier in ("Uninstallr", "uninstallr", "Example.Uninstallr", "Example.Product.UNINSTALLR"):
            with self.subTest(identifier=identifier):
                records = winget_records({"Sources": [{"SourceDetails": {"Name": "winget"},
                    "Packages": [{"PackageIdentifier": identifier, "Version": "1.0"}]}]})
                record = records[0]
                self.assert_self_blocked(record)
                record.public["canUninstall"] = True
                backend = WindowsBackend.__new__(WindowsBackend)
                with self.assertRaises(HelperError) as error:
                    backend.command(record)
                self.assertEqual(error.exception.code, "PROTECTED")
                self.assertIn("Windows Settings", str(error.exception))

    def test_winget_similar_unrelated_ids_remain_available(self):
        for identifier in ("Uninstallr.Tools", "Example.NotUninstallr", "Example.UninstallrBeta", "NotUninstallr"):
            with self.subTest(identifier=identifier):
                records = winget_records({"Sources": [{"SourceDetails": {"Name": "winget"},
                    "Packages": [{"PackageIdentifier": identifier, "Version": "1.0"}]}]})
                self.assertTrue(records[0].public["canUninstall"])


if __name__ == "__main__":
    unittest.main()
