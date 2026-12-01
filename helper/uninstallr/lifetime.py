"""Keep the Windows installer aware of every running helper process."""
from __future__ import annotations

import ctypes
import os

from .models import HelperError


# Must match installer/Uninstallr.iss. This is an existence marker, not an
# exclusive lock: every helper, including Windows demo helpers, holds a handle.
MUTEX_NAME = r"Local\Uninstallr.DesktopRunning"


class HelperLifetime:
    def __init__(self, *, platform: str | None = None, kernel32=None):
        self._platform = os.name if platform is None else platform
        self._kernel32 = kernel32
        self._handle = None

    def __enter__(self):
        if self._platform != "nt":
            return self
        if self._handle is not None:
            raise RuntimeError("The helper lifetime context is already active.")
        try:
            if self._kernel32 is None:
                self._kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
            # HANDLE is pointer-sized. Leaving ctypes' default int restype would
            # truncate handles in a 64-bit helper. BOOL remains a 32-bit integer.
            self._kernel32.CreateMutexW.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_wchar_p]
            self._kernel32.CreateMutexW.restype = ctypes.c_void_p
            self._kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
            self._kernel32.CloseHandle.restype = ctypes.c_int
            handle = self._kernel32.CreateMutexW(None, False, MUTEX_NAME)
        except (AttributeError, OSError) as exc:
            raise HelperError("LIFETIME_MUTEX_FAILED",
                "The helper could not create its Windows installer activity marker. "
                "Close Uninstallr and start it again.") from exc
        if not handle:
            # get_last_error is Windows-only; the fallback also supports tests
            # with an injected kernel32 on other platforms.
            error = getattr(ctypes, "get_last_error", lambda: 0)()
            detail = f" (Windows error {error})" if error else ""
            raise HelperError("LIFETIME_MUTEX_FAILED",
                "The helper could not create its Windows installer activity marker"
                f"{detail}. Close Uninstallr and start it again.")
        # ERROR_ALREADY_EXISTS is success: a second process keeps the same
        # marker alive. No thread owns it, so ReleaseMutex must not be called.
        self._handle = handle
        return self

    def close(self):
        handle, self._handle = self._handle, None
        if handle is not None:
            self._kernel32.CloseHandle(handle)

    def __exit__(self, exc_type, exc_value, traceback):
        self.close()
        return False
