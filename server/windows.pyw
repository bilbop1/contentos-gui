"""Run the loopback studio at user sign-in with pythonw.exe on Windows."""

import msvcrt
import os
from pathlib import Path
import subprocess
import sys
import time


root = Path(__file__).resolve().parents[1]
logs = root / "private" / "supervisor"
logs.mkdir(parents=True, exist_ok=True)


def supervise(host):
    env = dict(os.environ)
    if host:
        env["CONTENTOS_SERVE_HOST"] = host
    delay = 5
    while True:
        started = time.monotonic()
        path = logs / "server.log"
        if path.exists() and path.stat().st_size > 1024 * 1024:
            path.replace(logs / "previous.log")
        with path.open("a", encoding="utf-8", buffering=1) as log:
            def record(message):
                print(time.strftime("%Y-%m-%d %I:%M:%S %p CT"), message, file=log)

            try:
                with subprocess.Popen(
                    ["node.exe", "server/index.mjs"], cwd=root, env=env,
                    stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                    creationflags=subprocess.CREATE_NO_WINDOW,
                ) as child:
                    record(f"Supervisor {os.getpid()} started Node {child.pid}")
                    result = f"Node exited with code {child.wait()}"
            except OSError as exc:
                result = f"Cannot start Node: {exc}"
            if time.monotonic() - started >= 60:
                delay = 5
            record(f"{result}. Restarting in {delay}s.")
        time.sleep(delay)
        delay = min(120, delay * 2)


if __name__ == "__main__":
    with (logs / "supervisor.lock").open("a+b") as lock:
        try:
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        except PermissionError:
            sys.exit(0)  # Already supervised in this checkout.
        supervise(sys.argv[1] if len(sys.argv) > 1 else None)
