"""Explicit sample mode. These records never describe the host machine."""
from __future__ import annotations

from copy import deepcopy
from .models import Command, HelperError, app_record


class DemoBackend:
    platform = "demo"
    demo = True

    def __init__(self):
        self.removed: set[str] = set()
        rows = [
            ("win32", "demo-blender", "Blender", "4.5.0", "Blender Foundation", 1380, "machine", "3D creation"),
            ("win32", "demo-discord", "Discord", "1.0.9211", "Discord Inc.", 564, "user", "Communication"),
            ("win32", "demo-firefox", "Mozilla Firefox", "144.0", "Mozilla", 287, "machine", "Browser"),
            ("win32", "demo-obs", "OBS Studio", "31.1.0", "OBS Project", 416, "machine", "Streaming"),
            ("win32", "demo-vlc", "VLC media player", "3.0.21", "VideoLAN", 174, "machine", "Media"),
            ("win32", "demo-vscode", "Visual Studio Code", "1.104.0", "Microsoft Corporation", 467, "user", "Development"),
            ("win32", "demo-steam", "Steam", "2.10", "Valve Corporation", 318, "machine", "Games"),
            ("win32", "demo-git", "Git", "2.51.0", "The Git Development Community", 351, "machine", "Development"),
            ("win32", "demo-7zip", "7-Zip", "25.00", "Igor Pavlov", 7, "machine", "Utility"),
            ("win32", "demo-runtime", "Microsoft Visual C++ Redistributable", "14.44.35211", "Microsoft Corporation", 20, "machine", "Shared runtime"),
            ("store", "demo-spotify", "Spotify", "1.2.74", "Spotify AB", 458, "user", "Music"),
            ("store", "demo-notepad", "Windows Notepad", "11.2507.26.0", "Microsoft Corporation", 12, "user", "Utility"),
            ("store", "demo-shell", "Windows Shell Experience Host", "10.0.26100.1", "Microsoft Corporation", 42, "user", "System component"),
            ("winget", "demo-winget-blender", "BlenderFoundation.Blender", "4.5.0", "WinGet catalog", None, "unknown", "Alternate record"),
            ("winget", "demo-winget-vlc", "VideoLAN.VLC", "3.0.21", "WinGet catalog", None, "unknown", "Alternate record"),
        ]
        self.records = []
        for source, identity, name, version, publisher, size, scope, tag in rows:
            protected = identity in {"demo-runtime", "demo-shell"}
            record = app_record(source, identity, name, version=version,
                publisher=publisher, sizeBytes=size * 1024**2 if size else None,
                scope=scope, installLocation=f"C:\\Program Files\\{name}" if source == "win32" else None,
                installedAt="2026-10-18", tags=[tag], canUninstall=not protected,
                reason="This sample represents a protected shared or Windows component." if protected else None)
            self.records.append(record)

    def discover(self, include_winget=False):
        records = [deepcopy(r) for r in self.records if r.public["id"] not in self.removed
                   and (include_winget or r.public["source"] != "winget")]
        sources = []
        for source, label in (("win32", "Desktop programs"), ("store", "Microsoft Store"), ("winget", "WinGet")):
            enabled = source != "winget" or include_winget
            sources.append({"id": source, "label": label, "status": "ready" if enabled else "skipped",
                "message": "Sample records only; no system scan performed." if enabled else "Optional alternate view is off.",
                "count": sum(r.public["source"] == source for r in records)})
        return records, sources

    def refresh(self, record):
        return next((deepcopy(r) for r in self.records if r.public["id"] == record.public["id"]
                     and r.public["id"] not in self.removed), None)

    def command(self, record, silent=False):
        if not record.public["canUninstall"]:
            raise HelperError("PROTECTED", record.public["reason"])
        return Command(("SIMULATION", record.public["id"]),
                       f"Simulate uninstalling {record.public['name']} (no system changes)", False,
                       ("Demonstration only. No application or file will be changed.",))

    def fingerprint(self, record, command):
        return {"public": record.public, "argv": command.argv}

    def run(self, record, command):
        self.removed.add(record.public["id"])
        return 0, "Sample operation completed. No real application was removed."

    def verify_absent(self, record):
        return record.public["id"] in self.removed, "Sample inventory updated."

    def leftovers(self, record, active_records):
        if record.public["id"] not in self.removed:
            return [], [f"{record.public['name']}: uninstall this sample first to preview a leftover report."]
        if record.public["source"] != "win32":
            return [], [f"{record.public['name']}: no sample leftover directory."]
        return [{"appId": record.public["id"], "appName": record.public["name"],
            "path": record.public["installLocation"], "kind": "directory", "confidence": "Sample only",
            "reason": "Simulated leftover. No filesystem inspection or deletion occurred.", "exists": True}], []
