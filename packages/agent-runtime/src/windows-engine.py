"""Keep a native development engine and its descendants inside a Windows job."""
import ctypes
from ctypes import wintypes as win
import os
import subprocess
import sys
import threading


class Limits(ctypes.Structure):
    _fields_ = [("times", ctypes.c_int64 * 2), ("flags", win.DWORD),
                ("working_set", ctypes.c_uint64 * 5), ("io", ctypes.c_uint64 * 6),
                ("memory", ctypes.c_uint64 * 4)]


kernel = ctypes.WinDLL("kernel32", use_last_error=True)
kernel.CreateJobObjectW.restype = win.HANDLE
kernel.OpenProcess.argtypes = [win.DWORD, win.BOOL, win.DWORD]
kernel.OpenProcess.restype = win.HANDLE
kernel.WaitForSingleObject.argtypes = [win.HANDLE, win.DWORD]
job = kernel.CreateJobObjectW(None, None)
limits = Limits(flags=0x2000)
if not job or not kernel.SetInformationJobObject(win.HANDLE(job), 9, ctypes.byref(limits), ctypes.sizeof(limits)):
    raise ctypes.WinError(ctypes.get_last_error())
if not kernel.AssignProcessToJobObject(win.HANDLE(job), win.HANDLE(-1)):
    raise ctypes.WinError(ctypes.get_last_error())
parent = kernel.OpenProcess(0x00100000, False, int(os.environ.pop("ONTOMATO_ENGINE_PARENT")))
if not parent:
    raise ctypes.WinError(ctypes.get_last_error())


def watch_parent():
    kernel.WaitForSingleObject(parent, 0xFFFFFFFF)
    os._exit(1)


threading.Thread(target=watch_parent, daemon=True).start()
sys.exit(subprocess.call(sys.argv[1:]))
