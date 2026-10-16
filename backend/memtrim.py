"""
Hand freed heap memory back to the OS.

CP-SAT allocates and frees big chunks on every solve. glibc keeps much of that
freed memory in the process instead of returning it, so resident memory climbs
with every call even though nothing is leaking. malloc_trim(0) returns it.
No-op on systems without glibc.
"""

import ctypes
import gc

try:
    _trim = ctypes.CDLL("libc.so.6").malloc_trim
    _trim.argtypes = [ctypes.c_size_t]
    _trim.restype = ctypes.c_int
except (OSError, AttributeError):
    _trim = None


def release_memory() -> None:
    gc.collect()
    if _trim is not None:
        _trim(0)