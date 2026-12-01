"""Conservative Windows providers. No registry writes, shell execution, or cleanup."""
from __future__ import annotations

import base64
import ctypes
import hashlib
import json
import ntpath
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile
from typing import Iterable

from .models import Command, HelperError, Record, app_record

GUID = re.compile(r"^\{[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\}$")
PACKAGE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._+\-]{0,254}$")
APPX_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._~\-]{0,511}$")
ARP_KEY = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"
SELF_ARP_KEY = "{C2ABE5C0-ED02-4E2E-A0A4-92E6C24D4753}_is1"
SELF_REMOVE_REASON = "Close Uninstallr, then remove it through Windows Settings. It cannot uninstall itself while running."
SCRIPT_HOSTS = {"cmd.exe", "powershell.exe", "pwsh.exe", "cscript.exe", "wscript.exe",
    "rundll32.exe", "regsvr32.exe", "mshta.exe", "msiexec.exe", "explorer.exe",
    "reg.exe", "python.exe", "pythonw.exe", "node.exe", "wsl.exe", "bash.exe"}
CRITICAL_APPX = ("microsoft.windowsstore", "microsoft.desktopappinstaller", "microsoftwindows.client",
    "microsoft.windows.shellexperiencehost", "microsoft.windows.startmenuexperiencehost",
    "microsoft.aad.brokerplugin", "microsoft.accountscontrol", "microsoft.sechealthui",
    "microsoft.windows.cloudexperiencehost", "microsoft.windows.oobenetwork")
RUNTIME_WORDS = ("redistributable", ".net runtime", ".net host", ".net framework", "windows desktop runtime",
    "webview2 runtime", "windows app runtime", "windows sdk", "windows software development kit")
PROTECTED_WINGET = ("microsoft.vcredist", "microsoft.dotnet", "microsoft.windowsappruntime",
    "microsoft.windowssdk", "microsoft.windows.sdk", "microsoft.edgewebview2runtime", "microsoft.webview2",
    "microsoft.appinstaller", "microsoft.desktopappinstaller", "microsoft.vclibs", "microsoft.ui.xaml")
PS_PREFIX = "$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); "
APPX_DISCOVER = PS_PREFIX + """
$p = @(Get-AppxPackage -PackageTypeFilter Main,Bundle -ErrorAction Stop |
  Select-Object Name,@{Name='Version';Expression={$_.Version.ToString()}},Publisher,
    PackageFullName,PackageFamilyName,InstallLocation,IsFramework,IsResourcePackage,
    NonRemovable,@{Name='SignatureKind';Expression={$_.SignatureKind.ToString()}},IsBundle);
ConvertTo-Json -InputObject $p -Compress -Depth 4
"""
APPX_REMOVE = PS_PREFIX + """
$full = $env:UNINSTALLR_PACKAGE_ID;
$p = @(Get-AppxPackage -PackageTypeFilter Main,Bundle -ErrorAction Stop |
  Where-Object { $_.PackageFullName -ceq $full });
if ($p.Count -ne 1) { throw 'The exact package is no longer uniquely installed.' };
if ($p[0].IsFramework -or $p[0].IsResourcePackage -or $p[0].NonRemovable -or
    $p[0].SignatureKind.ToString() -eq 'System') { throw 'Protected Windows package.' };
Remove-AppxPackage -Package $full -ErrorAction Stop
"""


def clean_text(value, limit=2048) -> str:
    return str(value or "").replace("\x00", "").strip()[:limit]


def local_absolute(path: str) -> bool:
    if not isinstance(path, str) or not path or "\x00" in path:
        return False
    if path.startswith(("\\\\", "//")) or any(p == ".." for p in re.split(r"[\\/]", path)):
        return False
    drive, tail = ntpath.splitdrive(path)
    return bool(re.fullmatch(r"[A-Za-z]:", drive) and tail.startswith(("\\", "/")))


def executable_and_tail(command: str) -> tuple[str, str]:
    """Keep a vendor's original arguments without sending them to a command shell."""
    command = ntpath.expandvars(command).strip()
    if not command or "\x00" in command or "\n" in command or "\r" in command:
        raise HelperError("UNSUPPORTED_COMMAND", "The registered uninstall command is missing or invalid.")
    if command.startswith('"'):
        end = command.find('"', 1)
        if end < 0:
            raise HelperError("UNSUPPORTED_COMMAND", "The registered executable has an unmatched quote.")
        executable, tail = command[1:end], command[end + 1:]
        if tail and not tail[0].isspace():
            raise HelperError("UNSUPPORTED_COMMAND", "The executable and its arguments are not separated.")
    else:
        match = re.match(r"([^\s]+)(.*)", command, re.DOTALL)
        executable, tail = match.group(1), match.group(2)
    if not local_absolute(executable) or not executable.casefold().endswith(".exe") or '"' in executable:
        raise HelperError("UNSUPPORTED_COMMAND", "This command needs manual review: its executable path is not an unambiguous local .exe. Paths containing spaces must be quoted.")
    if ntpath.basename(executable).casefold() in SCRIPT_HOSTS:
        raise HelperError("UNSUPPORTED_COMMAND", "This uninstall entry uses a command or script host. Use Windows Settings or its vendor uninstaller.")
    return ntpath.normpath(executable), tail


def blocked_arp(values: dict, key: str = "") -> str | None:
    if (clean_text(values.get("DisplayName")).casefold() == "uninstallr"
            or key.casefold() == SELF_ARP_KEY.casefold()):
        return SELF_REMOVE_REASON
    if values.get("SystemComponent") == 1 or values.get("NoRemove") == 1:
        return "Windows or the installer marks this entry as hidden, protected, or non-removable."
    if values.get("ParentKeyName") or clean_text(values.get("ReleaseType")).casefold() in {"update", "hotfix", "security update", "service pack"}:
        return "This is an update or child component. Manage it through Windows or the parent product."
    if any(word in clean_text(values.get("DisplayName")).casefold() for word in RUNTIME_WORDS):
        return "Shared runtime or development component. Removal is disabled in this alpha because other applications may depend on it."
    return None


def arp_record(hive: str, view: int, key: str, values: dict, system_dir: str) -> Record:
    identity = f"{hive}\\{ARP_KEY}\\{key} [{view}-bit view]"
    size = values.get("EstimatedSize")
    size = size * 1024 if isinstance(size, int) and 0 <= size <= 2**50 else None
    date = clean_text(values.get("InstallDate"), 32)
    date = f"{date[:4]}-{date[4:6]}-{date[6:]}" if re.fullmatch(r"\d{8}", date) else None
    location = clean_text(values.get("InstallLocation")) or None
    record = app_record("win32", identity, clean_text(values.get("DisplayName"), 256),
        version=clean_text(values.get("DisplayVersion"), 128), publisher=clean_text(values.get("Publisher"), 256),
        scope="user" if hive == "HKCU" else "machine", installLocation=location,
        installedAt=date, sizeBytes=size, tags=[f"{view}-bit registry"])
    record.private = {"hive": hive, "view": view, "key": key, "values": values}
    reason = blocked_arp(values, key)
    if not reason:
        try:
            arp_command(record, system_dir, False, require_exists=False)
        except HelperError as exc:
            reason = str(exc)
    record.public["canUninstall"] = reason is None
    record.public["reason"] = reason
    if reason:
        record.public["tags"].append("Review required")
    return record


def arp_command(record: Record, system_dir: str, silent: bool, require_exists=True) -> Command:
    values = record.private["values"]
    reason = blocked_arp(values, record.private["key"])
    if reason:
        raise HelperError("PROTECTED", reason)
    warnings = []
    if values.get("WindowsInstaller") == 1:
        key = record.private["key"]
        if not GUID.fullmatch(key):
            raise HelperError("UNSUPPORTED_COMMAND", "Windows Installer entry has no exact product-code GUID.")
        executable = ntpath.join(system_dir, "msiexec.exe")
        argv = [executable, "/x", key, "/norestart"]
        if silent:
            argv.append("/quiet")
        if require_exists and not os.path.isfile(executable):
            raise HelperError("MISSING_BINARY", "Windows Installer could not be found in the Windows system directory.")
        return Command(tuple(argv), subprocess.list2cmdline(argv), record.public["scope"] == "machine",
            ("Windows Installer controls removal. A system elevation prompt may appear.",))
    raw = values.get("QuietUninstallString", "") if silent else ""
    if not raw:
        raw = values.get("UninstallString", "")
        if silent:
            warnings.append("No registered quiet command exists; the vendor's normal uninstall interface will open.")
    if not isinstance(raw, str) or len(raw) > 32767 or "\x00" in raw:
        raise HelperError("UNSUPPORTED_COMMAND", "The registered uninstall command is invalid or exceeds the Windows command-line limit.")
    executable, tail = executable_and_tail(raw)
    if require_exists and not os.path.isfile(executable):
        raise HelperError("MISSING_BINARY", "The registered vendor uninstaller no longer exists. No substitute executable will be launched.")
    raw_line = subprocess.list2cmdline([executable]) + tail
    warnings.append("The vendor uninstaller controls its own prompts and restart behavior.")
    return Command((executable,), raw_line, record.public["scope"] == "machine", tuple(warnings), raw_commandline=raw_line)


def appx_records(rows: object) -> list[Record]:
    if isinstance(rows, dict):
        rows = [rows]
    if not isinstance(rows, list):
        raise HelperError("INVALID_APPX_DATA", "Windows returned an unexpected package inventory.")
    # Bundles own their main packages. Prefer one bundle for each exact family/version.
    bundle_pairs = {(r.get("PackageFamilyName"), str(r.get("Version"))) for r in rows if isinstance(r, dict) and r.get("IsBundle")}
    records = []
    seen = set()
    for row in rows:
        if not isinstance(row, dict):
            continue
        full = clean_text(row.get("PackageFullName"), 512)
        name = clean_text(row.get("Name"), 256)
        if not full or not APPX_ID.fullmatch(full) or full in seen:
            continue
        pair = (row.get("PackageFamilyName"), str(row.get("Version")))
        if pair in bundle_pairs and not row.get("IsBundle"):
            continue
        seen.add(full)
        protected = (any(row.get(k) for k in ("IsFramework", "IsResourcePackage", "NonRemovable"))
                     or str(row.get("SignatureKind")).casefold() in {"system", "4"}
                     or name.casefold().startswith(CRITICAL_APPX))
        record = app_record("store", full, name, version=clean_text(row.get("Version"), 128),
            publisher=clean_text(row.get("Publisher"), 512), scope="user",
            installLocation=clean_text(row.get("InstallLocation")) or None,
            canUninstall=not protected,
            reason="Protected Windows, Store infrastructure, framework, or resource package." if protected else None,
            tags=["Current user"] + (["Protected"] if protected else []))
        record.private = {"package": full, "family": row.get("PackageFamilyName"),
            "protected": protected, "name": name, "version": row.get("Version")}
        records.append(record)
    return records


def is_self_winget(identifier: str) -> bool:
    normalized = identifier.casefold()
    return normalized == "uninstallr" or normalized.endswith(".uninstallr")


def winget_records(document: object) -> list[Record]:
    if not isinstance(document, dict) or not isinstance(document.get("Sources"), list):
        raise HelperError("INVALID_WINGET_DATA", "WinGet returned an unexpected export format.")
    records, seen = [], set()
    for source in document["Sources"]:
        if not isinstance(source, dict) or not isinstance(source.get("SourceDetails"), dict):
            continue
        if source["SourceDetails"].get("Name") != "winget":
            continue
        packages = source.get("Packages", [])
        if not isinstance(packages, list):
            continue
        for package in packages:
            if not isinstance(package, dict):
                continue
            identifier = package.get("PackageIdentifier", "")
            if not isinstance(identifier, str) or not PACKAGE_ID.fullmatch(identifier):
                continue
            version = clean_text(package.get("Version"), 128)
            identity = f"winget:{identifier}@{version}"
            if identity in seen:
                continue
            seen.add(identity)
            reason = (SELF_REMOVE_REASON if is_self_winget(identifier) else
                "Known shared runtime or Windows infrastructure package. Removal is disabled in this alpha."
                if identifier.casefold().startswith(PROTECTED_WINGET) else None)
            record = app_record("winget", identity, identifier, version=version,
                publisher="WinGet catalog", canUninstall=reason is None, reason=reason,
                tags=["Alternate record", "Size unknown"] + (["Protected"] if reason else []))
            record.private = {"package": identifier, "version": version, "source": "winget"}
            records.append(record)
    return records


def safe_leftover_path(path: str, name: str, publisher: str, active_locations: Iterable[str],
                       protected_paths: Iterable[str]) -> tuple[bool, str]:
    """Only assess one registered directory; never enumerate or delete its contents."""
    if not local_absolute(path):
        return False, "The registered location is not a plain local absolute path."
    normalized = ntpath.normcase(ntpath.normpath(path))
    drive, tail = ntpath.splitdrive(normalized)
    parts = [part for part in tail.split("\\") if part]
    if len(parts) < 2:
        return False, "Drive roots and top-level directories are not leftover candidates."
    protected = [ntpath.normcase(ntpath.normpath(p)) for p in protected_paths if p]
    for base in protected:
        # Protected root itself and any ancestor may never be reported; Windows subtree is supplied separately.
        if normalized == base or base.startswith(normalized + "\\"):
            return False, "This location is a shared or system directory."
    for active in active_locations:
        if not active or not local_absolute(active):
            continue
        other = ntpath.normcase(ntpath.normpath(active))
        if normalized == other or other.startswith(normalized + "\\") or normalized.startswith(other + "\\"):
            return False, "Another installed application uses this directory or a parent/child directory."
    normalize = lambda value: re.sub(r"[^a-z0-9]", "", value.casefold())
    leaf, title, vendor = normalize(parts[-1]), normalize(name), normalize(publisher)
    if len(leaf) < 3 or leaf in {"bin", "data", "programs", "commonfiles", "shared", "appdata", "local", "roaming", "temp"}:
        return False, "The directory name is too broad to establish application ownership."
    if leaf == vendor or leaf not in title:
        return False, "The registered directory cannot be associated confidently with this application name."
    return True, "Registered install directory remains after confirmed removal. Review its contents; it may contain personal data."


class WindowsBackend:
    platform = "win32"
    demo = False

    def __init__(self):
        if os.name != "nt":
            raise HelperError("WINDOWS_REQUIRED", "Live discovery requires Windows. Start with --demo to explore sample data.")
        import winreg
        self.winreg = winreg
        buffer = ctypes.create_unicode_buffer(32768)
        length = ctypes.windll.kernel32.GetWindowsDirectoryW(buffer, len(buffer))
        if not length or length >= len(buffer):
            raise HelperError("SYSTEM_DIRECTORY", "Unable to resolve the Windows installation directory.")
        self.windows_dir = buffer.value
        native = ntpath.join(self.windows_dir, "Sysnative")
        self.system_dir = native if os.path.isdir(native) else ntpath.join(self.windows_dir, "System32")
        self.powershell = ntpath.join(self.system_dir, "WindowsPowerShell", "v1.0", "powershell.exe")
        local = os.environ.get("LOCALAPPDATA", "")
        self.winget = ntpath.join(local, "Microsoft", "WindowsApps", "winget.exe") if local_absolute(local) else None

    def _powershell_argv(self, script: str):
        if not os.path.isfile(self.powershell):
            raise HelperError("POWERSHELL_UNAVAILABLE", "Windows PowerShell is unavailable in the Windows system directory.")
        encoded = base64.b64encode(script.encode("utf-16le")).decode("ascii")
        return [self.powershell, "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded]

    def _read_process(self, argv, timeout=60):
        try:
            result = subprocess.run(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                shell=False, timeout=timeout, creationflags=subprocess.CREATE_NO_WINDOW)
        except subprocess.TimeoutExpired as exc:
            raise HelperError("DISCOVERY_TIMEOUT", "Read-only discovery timed out; the source was not treated as complete.") from exc
        except OSError as exc:
            raise HelperError("DISCOVERY_FAILED", f"Cannot start discovery: {exc}") from exc
        if result.returncode != 0:
            detail = result.stderr.decode("utf-8", "replace").strip()[-900:]
            raise HelperError("DISCOVERY_FAILED", f"Discovery exited with code {result.returncode}. {detail}".strip())
        if len(result.stdout) > 16 * 1024**2:
            raise HelperError("DISCOVERY_TOO_LARGE", "The source returned more data than the inventory limit.")
        return result.stdout.decode("utf-8-sig", "strict")

    def _arp_values(self, hive: str, view: int, key: str):
        wr = self.winreg
        access = wr.KEY_READ | (wr.KEY_WOW64_64KEY if view == 64 else wr.KEY_WOW64_32KEY)
        handle = wr.HKEY_CURRENT_USER if hive == "HKCU" else wr.HKEY_LOCAL_MACHINE
        with wr.OpenKey(handle, ARP_KEY + "\\" + key, 0, access) as entry:
            values = {}
            wanted = {"DisplayName", "DisplayVersion", "Publisher", "InstallLocation", "EstimatedSize",
                      "InstallDate", "UninstallString", "QuietUninstallString", "WindowsInstaller",
                      "SystemComponent", "NoRemove", "ParentKeyName", "ReleaseType"}
            for index in range(wr.QueryInfoKey(entry)[1]):
                name, value, kind = wr.EnumValue(entry, index)
                if name in wanted and kind in (wr.REG_SZ, wr.REG_EXPAND_SZ, wr.REG_DWORD, wr.REG_QWORD):
                    values[name] = value
            return values

    def _arp(self):
        wr = self.winreg
        records, skipped, aliases = [], 0, set()
        for hive, handle in (("HKCU", wr.HKEY_CURRENT_USER), ("HKLM", wr.HKEY_LOCAL_MACHINE)):
            for view, flag in ((64, wr.KEY_WOW64_64KEY), (32, wr.KEY_WOW64_32KEY)):
                try:
                    with wr.OpenKey(handle, ARP_KEY, 0, wr.KEY_READ | flag) as root:
                        keys = [wr.EnumKey(root, i) for i in range(wr.QueryInfoKey(root)[0])]
                except FileNotFoundError:
                    continue
                except OSError:
                    skipped += 1
                    continue
                for key in keys:
                    try:
                        values = self._arp_values(hive, view, key)
                        if not clean_text(values.get("DisplayName")):
                            continue
                        # HKCU is shared across WOW64 views on current Windows. Deduplicate exact mirrored values.
                        alias = (hive, key.casefold(), json.dumps(values, sort_keys=True, default=str))
                        if alias in aliases:
                            continue
                        aliases.add(alias)
                        record = arp_record(hive, view, key, values, self.system_dir)
                        if record.public["canUninstall"]:
                            try:
                                arp_command(record, self.system_dir, False)
                            except HelperError as exc:
                                record.public.update(canUninstall=False, reason=str(exc))
                        records.append(record)
                    except OSError:
                        skipped += 1
        return records, skipped

    def _appx(self):
        return appx_records(json.loads(self._read_process(self._powershell_argv(APPX_DISCOVER))))

    def _winget(self):
        if not self.winget or not os.path.exists(self.winget):
            raise HelperError("WINGET_UNAVAILABLE", "WinGet is unavailable. Install or enable Microsoft's App Installer to use this alternate view.")
        with tempfile.TemporaryDirectory(prefix="uninstallr-inventory-") as folder:
            output = os.path.join(folder, "inventory.json")
            self._read_process([self.winget, "export", "--output", output, "--source", "winget",
                "--include-versions", "--disable-interactivity"], timeout=90)
            try:
                if os.path.getsize(output) > 16 * 1024**2:
                    raise HelperError("DISCOVERY_TOO_LARGE", "The WinGet export exceeds the inventory limit.")
                with open(output, encoding="utf-8-sig") as stream:
                    return winget_records(json.load(stream))
            except (OSError, ValueError) as exc:
                raise HelperError("INVALID_WINGET_DATA", "WinGet did not provide a readable JSON inventory.") from exc

    def discover(self, include_winget=False):
        records, sources = [], []
        for source, label, getter in (("win32", "Desktop programs", self._arp), ("store", "Microsoft Store", self._appx),
                                       ("winget", "WinGet", self._winget)):
            if source == "winget" and not include_winget:
                sources.append({"id": source, "label": label, "status": "skipped", "count": 0,
                                "message": "Optional catalog view is off. It may duplicate desktop programs."})
                continue
            try:
                found = getter()
                skipped = 0
                if source == "win32":
                    found, skipped = found
                records.extend(found)
                message = "Current user's packages only." if source == "store" else ""
                if source == "winget":
                    message = "Catalog matches only; not proof an app was originally installed by WinGet. May duplicate desktop entries."
                if skipped:
                    message = f"Partial registry scan: {skipped} inaccessible entries or views were skipped."
                sources.append({"id": source, "label": label, "status": "error" if skipped else "ready",
                                "count": len(found), "message": message})
            except (HelperError, ValueError, UnicodeError) as exc:
                message = str(exc)
                if source == "winget":
                    message += " Open a terminal and run winget list to review any source agreements, then retry."
                sources.append({"id": source, "label": label, "status": "unavailable" if isinstance(exc, HelperError) and exc.code.endswith("UNAVAILABLE") else "error",
                                "count": 0, "message": message})
        return records, sources

    def refresh(self, record):
        source = record.public["source"]
        if source == "win32":
            private = record.private
            try:
                values = self._arp_values(private["hive"], private["view"], private["key"])
            except FileNotFoundError:
                return None
            except OSError as exc:
                raise HelperError("REVALIDATION_FAILED", "The installed entry is no longer readable. Refresh before trying again.") from exc
            if not clean_text(values.get("DisplayName")):
                return None
            return arp_record(private["hive"], private["view"], private["key"], values, self.system_dir)
        candidates = self._appx() if source == "store" else self._winget()
        return next((r for r in candidates if r.public["id"] == record.public["id"]), None)

    def command(self, record, silent=False):
        if not record.public["canUninstall"]:
            raise HelperError("PROTECTED", record.public["reason"] or "This entry cannot be removed by this alpha.")
        if record.public["source"] == "win32":
            return arp_command(record, self.system_dir, silent)
        identifier = record.private["package"]
        if record.public["source"] == "store":
            if not APPX_ID.fullmatch(identifier) or record.private.get("protected"):
                raise HelperError("PROTECTED", "This package identity is invalid or protected.")
            argv = self._powershell_argv(APPX_REMOVE)
            return Command(tuple(argv), f'Remove-AppxPackage -Package "{identifier}" (current user only)', False,
                ("Removes this package for the current user. App data may be removed by Windows.",),
                (("UNINSTALLR_PACKAGE_ID", identifier),))
        if not PACKAGE_ID.fullmatch(identifier):
            raise HelperError("INVALID_PACKAGE_ID", "The WinGet package identifier is invalid.")
        if is_self_winget(identifier):
            raise HelperError("PROTECTED", SELF_REMOVE_REASON)
        if identifier.casefold().startswith(PROTECTED_WINGET):
            raise HelperError("PROTECTED", "Known shared runtime or Windows infrastructure package.")
        argv = [self.winget, "uninstall", "--id", identifier, "--exact", "--source", "winget", "--disable-interactivity"]
        version = record.private.get("version")
        if version and version.casefold() != "unknown":
            argv.extend(["--version", version])
        argv.append("--silent" if silent else "--interactive")
        return Command(tuple(argv), subprocess.list2cmdline(argv), True,
            ("WinGet must resolve exactly one installed match. Source agreements are never accepted automatically.",
             "WinGet records may refer to the same applications as the desktop inventory."))

    def fingerprint(self, record, command):
        executable = command.argv[0]
        try:
            file_stat = os.stat(executable)
            # App execution aliases are reparse points; source identity plus alias metadata is retained.
            file_identity = [file_stat.st_dev, file_stat.st_ino, file_stat.st_size, file_stat.st_mtime_ns]
            content_hash = None
            if record.public["source"] == "win32" and record.private["values"].get("WindowsInstaller") != 1:
                if file_stat.st_size > 512 * 1024**2:
                    raise HelperError("UNSUPPORTED_COMMAND", "This vendor uninstaller is too large for this alpha's identity check.")
                hasher = hashlib.sha256()
                with open(executable, "rb") as stream:
                    for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                        hasher.update(chunk)
                content_hash = hasher.hexdigest()
        except OSError as exc:
            raise HelperError("MISSING_BINARY", "The planned executable cannot be read. Refresh the inventory.") from exc
        return {"public": record.public, "private": record.private, "argv": command.argv,
            "raw": command.raw_commandline, "env": command.env, "file": file_identity, "sha256": content_hash}

    def run(self, record, command):
        environment = os.environ.copy()
        environment.update(dict(command.env))
        if command.raw_commandline:
            # Vendor EXEs may be console programs. Give them their own standard
            # handles and console, so prompts cannot hide or corrupt our JSONL pipe.
            try:
                result = subprocess.run(command.raw_commandline, executable=command.argv[0],
                    env=environment, shell=False, close_fds=True,
                    creationflags=subprocess.CREATE_NEW_CONSOLE, timeout=None)
            except OSError as exc:
                if getattr(exc, "winerror", None) == 740:
                    raise HelperError("ELEVATION_REQUIRED", "This vendor uninstaller requires elevation before it can launch. This alpha does not elevate the application; use Windows Settings or run the vendor uninstaller separately.") from exc
                raise HelperError("LAUNCH_FAILED", f"The uninstaller could not start: {exc}") from exc
            return result.returncode, "Vendor messages are shown in its own window."
        # Temporary output files keep a verbose vendor uninstaller from exhausting helper memory.
        with tempfile.TemporaryFile() as stdout, tempfile.TemporaryFile() as stderr:
            try:
                result = subprocess.run(command.raw_commandline or list(command.argv),
                    executable=command.argv[0] if command.raw_commandline else None,
                    stdin=subprocess.DEVNULL, stdout=stdout, stderr=stderr, env=environment, shell=False,
                    creationflags=subprocess.CREATE_NO_WINDOW, timeout=None)
            except OSError as exc:
                if getattr(exc, "winerror", None) == 740:
                    raise HelperError("ELEVATION_REQUIRED", "This vendor uninstaller requires elevation before it can launch. This alpha does not elevate the application; use Windows Settings or run the vendor uninstaller separately.") from exc
                raise HelperError("LAUNCH_FAILED", f"The uninstaller could not start: {exc}") from exc
            detail = []
            for stream in (stderr, stdout):
                stream.seek(0, os.SEEK_END)
                length = stream.tell()
                stream.seek(max(0, length - 1800))
                text = stream.read().decode("utf-8", "replace").strip()
                if text:
                    detail.append(re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", text))
            return result.returncode, "\n".join(detail)[:2400]

    def verify_absent(self, record):
        try:
            if record.public["source"] == "winget":
                # Export omission can mean a source stopped matching. It is not proof of removal.
                return None, "WinGet completed, but its catalog export cannot prove physical removal. Refresh and inspect Windows Installed apps before continuing."
            return self.refresh(record) is None, "The source entry was checked again after the uninstaller returned."
        except (HelperError, ValueError, OSError) as exc:
            return None, f"Removal could not be verified: {exc}"

    def leftovers(self, record, active_records):
        label = record.public["name"]
        if record.public["source"] != "win32":
            return [], [f"{label}: this alpha reports only registered desktop install directories, not Store containers or guessed catalog paths."]
        absent, reason = self.verify_absent(record)
        if absent is not True:
            return [], [f"{label}: removal is not confirmed; no leftover directory will be reported."]
        path = record.public.get("installLocation")
        if not path:
            return [], [f"{label}: no registered install location is available; no path was guessed."]
        windows = ntpath.normcase(ntpath.normpath(self.windows_dir))
        candidate = ntpath.normcase(ntpath.normpath(path))
        if candidate == windows or candidate.startswith(windows + "\\"):
            return [], [f"{label}: Windows directories are excluded."]
        protected = [self.windows_dir, os.environ.get("USERPROFILE"), os.environ.get("ProgramFiles"),
            os.environ.get("ProgramFiles(x86)"), os.environ.get("ProgramData"), os.environ.get("APPDATA"),
            os.environ.get("LOCALAPPDATA"), os.environ.get("PUBLIC")]
        try:
            refreshed, skipped = self._arp()
            if skipped:
                return [], [f"{label}: the current desktop inventory is incomplete, so shared directory ownership cannot be checked."]
        except OSError:
            return [], [f"{label}: the current desktop inventory could not be refreshed; ownership was not guessed."]
        active = [r.public.get("installLocation") for r in refreshed if r.public["id"] != record.public["id"]]
        safe, reason = safe_leftover_path(path, label, record.public.get("publisher", ""), active, protected)
        if not safe:
            return [], [f"{label}: {reason}"]
        try:
            normalized = ntpath.normpath(path)
            drive, tail = ntpath.splitdrive(normalized)
            current = drive + "\\"
            for part in [p for p in tail.split("\\") if p]:
                current = ntpath.join(current, part)
                attrs = os.lstat(current)
                if stat.S_ISLNK(attrs.st_mode) or getattr(attrs, "st_file_attributes", 0) & 0x400:
                    return [], [f"{label}: a junction or reparse point was skipped."]
            if not os.path.isdir(path):
                return [], [f"{label}: the registered install directory no longer exists."]
        except FileNotFoundError:
            return [], [f"{label}: the registered install directory no longer exists."]
        except OSError:
            return [], [f"{label}: the directory could not be inspected safely."]
        return [{"appId": record.public["id"], "appName": label, "path": path,
            "kind": "directory", "confidence": "Review required", "reason": reason, "exists": True}], []
