#!/usr/bin/env python3
"""Write frozen-helper version metadata from package.json into a build folder."""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import sys
import tempfile

# -I omits the script directory. Only add this source tree's own helper path.
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "helper"))
from uninstallr._version import read_version_file  # noqa: E402


def stamp_version(package_file: Path, output_directory: Path) -> str:
    version = read_version_file(Path(package_file))
    directory = Path(output_directory)
    directory.mkdir(parents=True, exist_ok=True)
    destination = directory / "_uninstallr_build_version.py"
    content = (
        "# Generated from package.json by scripts/stamp-helper-version.py.\n"
        "# Build artifact: do not edit or commit.\n"
        f"VERSION = {version!r}\n"
    )
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", newline="\n", dir=directory,
                                         prefix=".version-", suffix=".tmp", delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(content)
        os.replace(temporary, destination)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    return version


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("package_json", type=Path)
    parser.add_argument("output_directory", type=Path)
    args = parser.parse_args()
    try:
        print(stamp_version(args.package_json, args.output_directory))
        return 0
    except (OSError, ValueError) as exc:
        print(f"Cannot stamp the helper version: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
