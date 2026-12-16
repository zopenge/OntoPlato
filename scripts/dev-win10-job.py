"""Run one Windows development service and bound its entire process tree to this launcher."""
import ctypes
from ctypes import wintypes as win
import subprocess
import sys
import threading
import os


class Limits(ctypes.Structure):
    # JOBOBJECT_EXTENDED_LIMIT_INFORMATION, Windows x64. Only LimitFlags is set.
    _fields_ = [("time_limits", ctypes.c_int64 * 2), ("flags", win.DWORD),
                ("working_set_and_limits", ctypes.c_uint64 * 5),
                ("io_counters", ctypes.c_uint64 * 6), ("memory_limits", ctypes.c_uint64 * 4)]


def bind_job():
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateJobObjectW.restype = win.HANDLE
    job = kernel.CreateJobObjectW(None, None)
    limits = Limits(flags=0x2000)  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    if not job or not kernel.SetInformationJobObject(win.HANDLE(job), 9, ctypes.byref(limits), ctypes.sizeof(limits)):
        raise ctypes.WinError(ctypes.get_last_error())
    # Assign before spawning: no child can escape between creation and assignment.
    if not kernel.AssignProcessToJobObject(win.HANDLE(job), win.HANDLE(-1)):
        raise ctypes.WinError(ctypes.get_last_error())


if __name__ == "__main__":
    bind_job()
    def parent_closed():
        # Do not hold Python's buffered stdin lock while the service exits independently.
        while os.read(0, 1):
            pass
        os._exit(0)

    threading.Thread(target=parent_closed, daemon=True).start()
    sys.exit(subprocess.call(sys.argv[1:], stdin=subprocess.DEVNULL))
