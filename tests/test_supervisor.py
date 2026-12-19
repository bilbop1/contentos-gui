"""The Windows supervisor must restart the server at Normal priority with no window."""

from pathlib import Path
import subprocess
import sys

import pytest

SUPERVISOR = Path(__file__).resolve().parents[1] / "server" / "windows.pyw"
pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows supervisor")

NORMAL, IDLE = 0x20, 0x40
REPORT = "import ctypes; k = ctypes.windll.kernel32; k.GetCurrentProcess.restype = ctypes.c_void_p; k.GetPriorityClass.argtypes = [ctypes.c_void_p]; print(k.GetPriorityClass(k.GetCurrentProcess()))"
# Runs as an Idle parent, the way a supervisor started by a low priority launcher does.
PARENT = """
import subprocess, sys
flags = int(sys.argv[1])
out = subprocess.run([sys.executable, "-c", sys.argv[2]], capture_output=True, text=True, creationflags=flags)
print(out.stdout.strip())
"""


def flags():
    source = SUPERVISOR.read_text(encoding="utf-8")
    line = next(l for l in source.splitlines() if l.startswith("NODE_FLAGS ="))
    scope = {"subprocess": subprocess}
    exec(line, scope)
    return scope["NODE_FLAGS"], source


def child_priority(creationflags):
    out = subprocess.run(
        [sys.executable, "-c", PARENT, str(creationflags), REPORT],
        capture_output=True, text=True, timeout=60,
        creationflags=subprocess.IDLE_PRIORITY_CLASS | subprocess.CREATE_NO_WINDOW,
    )
    assert out.returncode == 0, out.stderr
    return int(out.stdout.strip())


def test_restarts_use_the_normal_priority_flags():
    value, source = flags()
    assert value & subprocess.CREATE_NO_WINDOW
    assert value & subprocess.NORMAL_PRIORITY_CLASS
    assert not value & (subprocess.IDLE_PRIORITY_CLASS | subprocess.BELOW_NORMAL_PRIORITY_CLASS)
    assert not value & (subprocess.CREATE_NEW_CONSOLE | subprocess.DETACHED_PROCESS)
    assert "creationflags=NODE_FLAGS" in source
    assert source.count("subprocess.Popen(") == 1


def test_an_idle_supervisor_still_starts_the_server_at_normal_priority():
    value, _ = flags()
    assert child_priority(value) == NORMAL
    # Control: the old launch flags copy the Idle parent. This is the bug.
    assert child_priority(subprocess.CREATE_NO_WINDOW) == IDLE
