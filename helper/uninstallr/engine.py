"""ID-based inventory and single-use, expiring uninstall plans."""
from __future__ import annotations

from copy import deepcopy
from datetime import datetime, timedelta, timezone
import secrets
import time

from . import VERSION
from .models import HelperError, digest, now_iso


class Engine:
    def __init__(self, backend, clock=time.monotonic):
        self.backend = backend
        self.clock = clock
        self.inventory_records = {}
        self.archive = {}
        self.plans = {}
        self.removed = set()
        self.inventory_loaded = False

    def handle(self, method, params):
        if not isinstance(params, dict):
            raise HelperError("INVALID_ARGUMENT", "Request parameters must be an object.")
        methods = {"hello": self.hello, "inventory": self.inventory, "plan": self.plan,
                   "execute": self.execute, "scanLeftovers": self.scan_leftovers}
        if method not in methods:
            raise HelperError("UNKNOWN_METHOD", "This helper method is not available.")
        return methods[method](params)

    def hello(self, params):
        return {"version": VERSION, "platform": self.backend.platform, "demo": self.backend.demo}

    def inventory(self, params):
        include_winget = params.get("includeWinget", False)
        if not isinstance(include_winget, bool):
            raise HelperError("INVALID_ARGUMENT", "includeWinget must be true or false.")
        records, sources = self.backend.discover(include_winget)
        self.inventory_records = {r.public["id"]: r for r in records}
        self.archive.update(deepcopy(self.inventory_records))
        self.inventory_loaded = True
        # A new view invalidates any earlier review, avoiding accidental use of stale selection state.
        self.plans.clear()
        return {"platform": self.backend.platform, "demo": self.backend.demo, "scannedAt": now_iso(),
                "apps": [deepcopy(r.public) for r in records], "sources": sources}

    @staticmethod
    def _ids(params):
        ids = params.get("appIds")
        if (not isinstance(ids, list) or not 1 <= len(ids) <= 50 or
                any(not isinstance(i, str) or not 1 <= len(i) <= 160 for i in ids)):
            raise HelperError("INVALID_ARGUMENT", "Choose between 1 and 50 application IDs.")
        if len(ids) != len(set(ids)):
            raise HelperError("DUPLICATE_SELECTION", "An application may appear only once in a selection.")
        return ids

    def plan(self, params):
        ids = self._ids(params)
        silent = params.get("silent", False)
        if not isinstance(silent, bool):
            raise HelperError("INVALID_ARGUMENT", "silent must be true or false.")
        if not self.inventory_loaded:
            raise HelperError("SCAN_REQUIRED", "Scan installed applications before creating a plan.")
        records = []
        for app_id in ids:
            record = self.inventory_records.get(app_id)
            if not record:
                raise HelperError("UNKNOWN_APP", "A selected application is not in the current inventory. Refresh and select it again.")
            if not record.public["canUninstall"]:
                raise HelperError("PROTECTED", f"{record.public['name']}: {record.public['reason'] or 'Removal is unavailable.'}")
            records.append(record)
        sources = {r.public["source"] for r in records}
        if "winget" in sources and len(sources) > 1:
            raise HelperError("MIXED_SOURCE_BATCH", "WinGet is an alternate view of installed applications. Use WinGet by itself in a batch to avoid removing the same product twice.")
        product_codes = set()
        for record in records:
            private = record.private
            if record.public["source"] == "win32" and private.get("values", {}).get("WindowsInstaller") == 1:
                code = private.get("key", "").casefold()
                if code in product_codes:
                    raise HelperError("DUPLICATE_PRODUCT", "Two selected registry entries have the same Windows Installer product code. Select one entry and review its scope.")
                product_codes.add(code)
                contexts = [r for r in self.inventory_records.values()
                    if r.public["source"] == "win32" and r.private.get("values", {}).get("WindowsInstaller") == 1
                    and r.private.get("key", "").casefold() == code]
                if len(contexts) > 1:
                    raise HelperError("AMBIGUOUS_PRODUCT", "The same Windows Installer product code appears in more than one installed context. Use Windows Settings or the vendor uninstaller to select the intended installation.")
        items, private_items = [], {}
        for record in records:
            command = self.backend.command(record, silent)
            fingerprint = digest(self.backend.fingerprint(record, command))
            items.append({"appId": record.public["id"], "name": record.public["name"],
                "source": record.public["source"], "scope": record.public["scope"],
                "commandPreview": command.preview, "requiresElevation": command.requires_elevation,
                "warnings": list(command.warnings)})
            private_items[record.public["id"]] = {"record": deepcopy(record), "command": command,
                                                  "fingerprint": fingerprint, "consumed": False}
        instant = datetime.now(timezone.utc)
        plan_id = secrets.token_urlsafe(32)
        warnings = ["Applications are removed one at a time. Stop remaining work leaves the running uninstaller to finish.",
                    "Files and registry entries are never cleaned automatically in this alpha.",
                    "This review expires after 10 minutes. A running uninstaller may finish, but remaining items require a fresh review after expiry."]
        if "winget" in sources:
            warnings.append("WinGet catalog export cannot verify physical removal. This alpha pauses after each WinGet result for review.")
        if self.backend.demo:
            warnings = ["Demo mode: this plan simulates changes to sample records only."]
        plan = {"planId": plan_id, "createdAt": instant.isoformat(timespec="seconds"),
                "expiresAt": (instant + timedelta(minutes=10)).isoformat(timespec="seconds"),
                "items": items, "warnings": warnings}
        # Keep bounded state; expired reviews cannot become valid again.
        self.plans = {key: value for key, value in self.plans.items() if value["deadline"] > self.clock()}
        if len(self.plans) >= 20:
            self.plans.pop(next(iter(self.plans)))
        self.plans[plan_id] = {"public": deepcopy(plan), "items": private_items,
                               "deadline": self.clock() + 600, "silent": silent}
        return plan

    def execute(self, params):
        plan_id, app_id = params.get("planId"), params.get("appId")
        if not isinstance(plan_id, str) or not isinstance(app_id, str):
            raise HelperError("INVALID_ARGUMENT", "A plan ID and application ID are required.")
        plan = self.plans.get(plan_id)
        if not plan or plan["deadline"] <= self.clock():
            self.plans.pop(plan_id, None)
            raise HelperError("PLAN_EXPIRED", "This review expired or was invalidated by a scan. Create and confirm a new plan.")
        item = plan["items"].get(app_id)
        if not item:
            raise HelperError("UNKNOWN_APP", "This application was not included in the reviewed plan.")
        if item["consumed"]:
            raise HelperError("PLAN_USED", "This application has already been attempted. A new review is required before trying again.")
        item["consumed"] = True
        record = item["record"]
        result = {"appId": app_id, "name": record.public["name"], "status": "failed", "exitCode": None,
                  "message": "", "rebootRequired": False, "startedAt": now_iso()}
        try:
            fresh = self.backend.refresh(record)
            if fresh is None:
                result.update(status="skipped", message="The exact installed entry disappeared before this operation. No uninstaller was launched.")
            else:
                command = self.backend.command(fresh, plan["silent"])
                current = digest(self.backend.fingerprint(fresh, command))
                if current != item["fingerprint"]:
                    raise HelperError("STALE_PLAN", "The installation or uninstaller changed after review. Refresh the inventory and review a new plan.")
                code, details = self.backend.run(fresh, command)
                result["exitCode"] = code
                if code == 1602 or code == 1223:
                    result.update(status="cancelled", message="The uninstall operation was cancelled.")
                elif code in (0, 3010, 1641):
                    result["rebootRequired"] = code in (3010, 1641)
                    if self.backend.demo:
                        result.update(status="demo", message=details)
                        self.removed.add(app_id)
                        self.inventory_records.pop(app_id, None)
                    else:
                        absent, explanation = self.backend.verify_absent(fresh)
                        if absent is True:
                            result.update(status="removed", message="The registered installation entry is no longer present. " + explanation)
                            self.removed.add(app_id)
                            self.inventory_records.pop(app_id, None)
                        else:
                            result.update(status="completed", message="The uninstaller exited, but removal is not confirmed. " + explanation)
                    if result["rebootRequired"]:
                        result["message"] += " The uninstaller reported that a restart is required."
                else:
                    result.update(status="failed", message=f"The uninstaller reported exit code {code}." + (" " + details if details else ""))
        except HelperError as exc:
            result.update(status="failed", message=f"{exc.code}: {exc}")
        except (OSError, ValueError) as exc:
            result.update(status="failed", message=f"The operation could not complete: {exc}")
        result["finishedAt"] = now_iso()
        return result

    def scan_leftovers(self, params):
        ids = self._ids(params)
        candidates, warnings = [], []
        active_records = list(self.inventory_records.values())
        for app_id in ids:
            record = self.archive.get(app_id)
            if not record:
                warnings.append("An application is not known in this session. Its leftover location was not guessed.")
                continue
            if app_id not in self.removed:
                warnings.append(f"{record.public['name']}: no confirmed removal in this session. Leftover inspection is skipped.")
                continue
            found, notes = self.backend.leftovers(record, active_records)
            candidates.extend(found)
            warnings.extend(notes)
        return {"candidates": candidates, "warnings": warnings, "scannedAt": now_iso()}
