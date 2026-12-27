"""Start embedded PostgreSQL isolated from the launcher console (Windows).

`run.bat` calls: python db/start_postgres.py <pgbin> <pgdata> <logfile>

postgres.exe (postmaster) is launched DIRECTLY with CREATE_NEW_CONSOLE (hidden
via STARTUPINFO/SW_HIDE) so it and every child backend have their own console.
Windows CTRL_C_EVENT / CTRL_BREAK_EVENT sent to the launcher's console can then
never reach Postgres (otherwise child processes die with 0xC000013A and the
postmaster keeps crashing/reinitializing). pg_ctl -D <pgdata> stop still works
via postmaster.pid.
"""
import os
import subprocess
import sys
import time

DETACH = getattr(subprocess, "CREATE_NEW_CONSOLE", 0) | getattr(
    subprocess, "CREATE_NEW_PROCESS_GROUP", 0
)


def hidden_startupinfo() -> subprocess.STARTUPINFO:
    si = subprocess.STARTUPINFO()
    si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    si.wShowWindow = subprocess.SW_HIDE
    return si


def main() -> int:
    if len(sys.argv) < 4:
        print("usage: start_postgres.py <pgbin> <pgdata> <logfile>", file=sys.stderr)
        return 2
    pgbin, pgdata, logfile = sys.argv[1:4]
    pg_isready = os.path.join(pgbin, "pg_isready.exe")
    postgres = os.path.join(pgbin, "postgres.exe")

    def ready() -> bool:
        return subprocess.run(
            [pg_isready, "-h", "127.0.0.1", "-p", "5432"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=DETACH,
            startupinfo=hidden_startupinfo(),
        ).returncode == 0

    if ready():
        print("Postgres pehle se chal raha hai (port 5432), skip.")
        return 0

    print("Postgres start ho raha hai (port 5432)...")
    os.makedirs(os.path.dirname(logfile), exist_ok=True)
    cmd = [
        postgres, "-D", pgdata, "-p", "5432", "-c", "listen_addresses=127.0.0.1",
    ]
    with open(logfile, "ab") as log:
        subprocess.Popen(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=log,
            stderr=log,
            creationflags=DETACH,
            startupinfo=hidden_startupinfo(),
            close_fds=True,
        )
    for _ in range(60):
        if ready():
            print("Postgres ready.")
            return 0
        time.sleep(0.5)
    print(f"[ERROR] Postgres start nahi hua. Details: {logfile}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
