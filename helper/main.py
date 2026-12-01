#!/usr/bin/env python3
"""Private JSONL helper. Call with --demo to use sample data on any platform."""
from __future__ import annotations

import argparse
import json
import sys

from uninstallr import VERSION
from uninstallr.demo import DemoBackend
from uninstallr.engine import Engine
from uninstallr.lifetime import HelperLifetime
from uninstallr.models import HelperError

MAX_LINE = 65536


def main():
    parser = argparse.ArgumentParser(description="Uninstallr local JSONL helper")
    parser.add_argument("--demo", action="store_true", help="Use sample data; never inspect or modify the host.")
    parser.add_argument("--version", action="version", version=VERSION)
    options = parser.parse_args()
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="strict")
    try:
        with HelperLifetime():
            return serve(options.demo)
    except HelperError as exc:
        print(str(exc), file=sys.stderr)
        return 2


def serve(demo):
    if demo:
        engine = Engine(DemoBackend())
    else:
        from uninstallr.windows import WindowsBackend
        engine = Engine(WindowsBackend())
    while True:
        line = sys.stdin.readline(MAX_LINE + 1)
        if not line:
            return 0
        request_id = None
        try:
            if len(line) > MAX_LINE:
                # Reject the connection instead of interpreting a remaining fragment as another command.
                raise HelperError("REQUEST_TOO_LARGE", "The request exceeded the local protocol size limit.")
            request = json.loads(line)
            if not isinstance(request, dict):
                raise HelperError("INVALID_REQUEST", "Request must be a JSON object.")
            request_id = request.get("id")
            if not isinstance(request_id, str) or not 1 <= len(request_id) <= 128:
                request_id = None
                raise HelperError("INVALID_REQUEST", "Request ID must be a non-empty string of at most 128 characters.")
            method = request.get("method")
            if not isinstance(method, str):
                raise HelperError("INVALID_REQUEST", "A helper method is required.")
            result = engine.handle(method, request.get("params", {}))
            response = {"id": request_id, "ok": True, "result": result}
        except HelperError as exc:
            response = {"id": request_id, "ok": False, "error": {"code": exc.code, "message": str(exc)}}
        except (json.JSONDecodeError, UnicodeError):
            response = {"id": request_id, "ok": False, "error": {"code": "INVALID_JSON", "message": "Request is not valid UTF-8 JSON."}}
        except Exception as exc:
            print(f"Helper error ({type(exc).__name__}): {exc}", file=sys.stderr)
            response = {"id": request_id, "ok": False, "error": {"code": "INTERNAL_ERROR", "message": "The helper could not complete this request. Refresh the inventory and review the application log."}}
        print(json.dumps(response, ensure_ascii=True, separators=(",", ":")), flush=True)
        if len(line) > MAX_LINE:
            return 2


if __name__ == "__main__":
    raise SystemExit(main())
