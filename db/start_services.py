"""Headless service manager for the local AI Longevity Platform (Windows).

`run.bat` calls this script instead of opening `cmd /k` windows for backend and
frontend. Every service (Postgres, FastAPI, Vite) runs in its own HIDDEN console
with its own process group, so:
  - no extra cmd/terminal windows pop up,
  - launcher console Ctrl+C / window close cannot kill the services,
  - output is captured in logs/*.log for troubleshooting.

Commands:
  python db/start_services.py start
  python db/start_services.py stop
  python db/start_services.py status
"""
import os
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LOGS = ROOT / "logs"
PY = ROOT / ".venv" / "Scripts" / "python.exe"
PGBIN = ROOT / ".venv" / "Lib" / "site-packages" / "pgserver" / "pginstall" / "bin"

HIDDEN_FLAGS = getattr(subprocess, "CREATE_NEW_CONSOLE", 0) | getattr(
    subprocess, "CREATE_NEW_PROCESS_GROUP", 0
)


def hidden_startupinfo() -> subprocess.STARTUPINFO:
    si = subprocess.STARTUPINFO()
    si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    si.wShowWindow = subprocess.SW_HIDE
    return si


def port_open(port: int) -> bool:
    with socket.socket() as s:
        s.settimeout(0.6)
        return s.connect_ex(("127.0.0.1", port)) == 0


def write_pid(pidfile: Path, pid: int) -> None:
    pidfile.parent.mkdir(parents=True, exist_ok=True)
    pidfile.write_text(str(pid), encoding="ascii")


def read_pid(pidfile: Path) -> int | None:
    try:
        return int(pidfile.read_text(encoding="ascii").strip())
    except (OSError, ValueError):
        return None


def stop_pid(pidfile: Path) -> None:
    pid = read_pid(pidfile)
    if pid:
        subprocess.run(
            ["taskkill", "/PID", str(pid), "/T", "/F"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=HIDDEN_FLAGS,
            startupinfo=hidden_startupinfo(),
        )
        pidfile.unlink(missing_ok=True)


def launch(name: str, cmd: list[str], cwd: Path, port: int, env: dict) -> bool:
    if port_open(port):
        print(f"{name} pehle se chal raha hai (port {port}), skip.")
        return True
    logfile = LOGS / f"{name}.log"
    pidfile = LOGS / f"{name}.pid"
    LOGS.mkdir(parents=True, exist_ok=True)
    print(f"{name} background mein start ho raha hai (port {port})...")
    with open(logfile, "ab") as log:
        proc = subprocess.Popen(
            cmd,
            cwd=str(cwd),
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=log,
            stderr=subprocess.STDOUT,
            creationflags=HIDDEN_FLAGS,
            startupinfo=hidden_startupinfo(),
            close_fds=True,
        )
    write_pid(pidfile, proc.pid)
    for _ in range(60):
        if port_open(port):
            print(f"{name} ready. Log: logs\\{name}.log")
            return True
        if proc.poll() is not None:
            print(f"[ERROR] {name} jaldi band ho gaya (code {proc.returncode}). Log: logs\\{name}.log", file=sys.stderr)
            return False
        time.sleep(0.5)
    print(f"[ERROR] {name} port {port} par ready nahi hua. Log: logs\\{name}.log", file=sys.stderr)
    return False


def environment() -> dict:
    env = os.environ.copy()
    env.setdefault("DATABASE_URL", "postgresql://postgres@127.0.0.1:5432/longevity_platform")
    env.setdefault("REDIS_HOST", "127.0.0.1")
    env.setdefault("REDIS_PORT", "6379")
    env.setdefault("FRONTEND_URL", "http://localhost:3000")
    return env


def start() -> int:
    env = environment()
    # 1) Postgres — apne hidden console mein (db/start_postgres.py).
    pg_ready = subprocess.run(
        [str(PY), str(ROOT / "db" / "start_postgres.py"),
         str(PGBIN), str(ROOT / ".pgdata"), str(LOGS / "postgres.log")],
        cwd=str(ROOT),
        env=env,
        creationflags=HIDDEN_FLAGS,
        startupinfo=hidden_startupinfo(),
    )
    if pg_ready.returncode != 0:
        return 1

    # 2) FastAPI backend — python -m backend.run, hidden console.
    if not launch("backend", [str(PY), "-m", "backend.run"], ROOT, 8000, env):
        return 1

    # 3) Vite dev server — node directly (npm.cmd / extra cmd.exe nahi).
    node = shutil.which("node")
    vite_js = ROOT / "frontend" / "node_modules" / "vite" / "bin" / "vite.js"
    if not node or not vite_js.exists():
        print("[ERROR] Node ya vite.js nahi mila. Frontend ke liye npm install chalao.", file=sys.stderr)
        return 1
    # --host 127.0.0.1 par dono localhost aur 127.0.0.1 se chalne ke liye,
    # lekin Windows par localhost ::1 bhi resolve karta hai → --host (all) use karo.
    if not launch(
        "frontend",
        [node, str(vite_js), "--host", "--port", "3000", "--strictPort"],
        ROOT / "frontend",
        3000,
        env,
    ):
        return 1
    return 0


def stop() -> int:
    print("Services band ki ja rahi hain...")
    stop_pid(LOGS / "frontend.pid")
    stop_pid(LOGS / "backend.pid")
    pg_ctl = PGBIN / "pg_ctl.exe"
    if pg_ctl.exists():
        subprocess.run(
            [str(pg_ctl), "-D", str(ROOT / ".pgdata"), "stop", "-m", "fast"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=HIDDEN_FLAGS,
            startupinfo=hidden_startupinfo(),
        )
    print("Sab services band. Logs: logs\\*.log")
    return 0


def status() -> int:
    for name, port in (("Postgres", 5432), ("Backend", 8000), ("Frontend", 3000)):
        print(f"{name:10} port {port}: {'RUNNING' if port_open(port) else 'STOPPED'}")
    return 0


if __name__ == "__main__":
    cmd = sys.argv[1].lower() if len(sys.argv) > 1 else "start"
    if cmd == "start":
        sys.exit(start())
    if cmd == "stop":
        sys.exit(stop())
    if cmd == "status":
        sys.exit(status())
    print("usage: start_services.py [start|stop|status]", file=sys.stderr)
    sys.exit(2)
