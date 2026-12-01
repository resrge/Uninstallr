"""Shared records and explicit, user-readable failures."""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
import hashlib
import json


class HelperError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def stable_id(source: str, identity: str) -> str:
    return f"{source}:" + hashlib.sha256(identity.encode("utf-8")).hexdigest()[:24]


def digest(value: object) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=True).encode()).hexdigest()


@dataclass
class Record:
    public: dict
    private: dict = field(default_factory=dict)


@dataclass(frozen=True)
class Command:
    argv: tuple[str, ...]
    preview: str
    requires_elevation: bool
    warnings: tuple[str, ...] = ()
    env: tuple[tuple[str, str], ...] = ()
    raw_commandline: str | None = None


def app_record(source: str, identity: str, name: str, **kwargs) -> Record:
    public = {
        "id": stable_id(source, identity), "name": name, "version": "",
        "publisher": "", "source": source, "scope": "unknown",
        "installLocation": None, "sizeBytes": None, "installedAt": None,
        "canUninstall": False, "reason": None, "tags": [], "identity": identity,
    }
    public.update(kwargs)
    return Record(public)
