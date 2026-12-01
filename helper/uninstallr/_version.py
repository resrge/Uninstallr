"""Resolve the canonical package version in source and frozen helper builds."""
from __future__ import annotations

import importlib
import json
from pathlib import Path
import re
import sys

_VERSION = re.compile(
    r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)"
    r"(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?"
    r"(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?"
)
_MAX_SAFE_INTEGER = 9007199254740991


def validate_version(value: object) -> str:
    """Require a canonical package SemVer, rather than a Git tag or fallback."""
    if not isinstance(value, str) or not 1 <= len(value) <= 128:
        raise ValueError("The package version must be a semantic version of at most 128 characters.")
    match = _VERSION.fullmatch(value)
    if not match:
        raise ValueError("The package version is not a canonical semantic version.")
    if any(int(component) > _MAX_SAFE_INTEGER for component in match.group(1, 2, 3)):
        raise ValueError("A version component exceeds the safe integer range.")
    for identifier in (match.group(4) or "").split("."):
        if identifier and identifier.isdecimal():
            if (len(identifier) > 1 and identifier.startswith("0")) or int(identifier) > _MAX_SAFE_INTEGER:
                raise ValueError("A numeric prerelease component has leading zeroes or exceeds the safe integer range.")
    return value


def read_version_file(package_file: Path) -> str:
    path = Path(package_file)
    if path.stat().st_size > 1024 * 1024:
        raise ValueError("The package metadata exceeds the supported size.")
    metadata = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(metadata, dict):
        raise ValueError("package.json must contain an object.")
    return validate_version(metadata.get("version"))


def resolve_version(package_file: Path | None = None, *, frozen: bool | None = None) -> str:
    """Frozen builds trust their bundled module; development reads package.json."""
    is_frozen = bool(getattr(sys, "frozen", False)) if frozen is None else frozen
    if is_frozen:
        try:
            metadata = importlib.import_module("_uninstallr_build_version")
            return validate_version(metadata.VERSION)
        except (ImportError, AttributeError, ValueError) as exc:
            raise RuntimeError("Bundled helper version metadata is missing or invalid. Rebuild the complete Windows helper.") from exc
    path = Path(package_file) if package_file is not None else Path(__file__).resolve().parents[2] / "package.json"
    try:
        return read_version_file(path)
    except (OSError, ValueError) as exc:
        raise RuntimeError("Cannot read a valid helper version from package.json. Keep the complete source project together.") from exc
