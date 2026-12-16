"""Exercise the packaged program in an empty directory without Bun or node_modules."""
import fcntl
import json
import os
from pathlib import Path
import pty
import select
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile
import termios
import time


def lobby(binary, cwd, env):
    master, slave = pty.openpty()
    try:
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
        with subprocess.Popen([binary], cwd=cwd, env=env, stdin=slave, stdout=slave,
                              stderr=slave, start_new_session=True) as app:
            frame = bytearray()
            deadline = time.monotonic() + 20
            escape = None
            try:
                while time.monotonic() < deadline:
                    if select.select([master], [], [], 0.1)[0]:
                        frame.extend(os.read(master, 65536))
                    elif app.poll() is not None:
                        break
                    if escape is None and b"Play" in frame and b"Watch" in frame:
                        escape = time.monotonic() + 1
                    if escape and time.monotonic() >= escape:
                        os.write(master, b"\x1b")
                        escape = 0
                if escape != 0 or app.poll() != 0:
                    raise RuntimeError(f"Lobby did not start and exit cleanly: {frame[-1500:]!r}")
            finally:
                if app.poll() is None:
                    app.kill()
    finally:
        os.close(master)
        os.close(slave)


with tempfile.TemporaryDirectory() as tmp:
    cwd = Path(tmp)
    binary = cwd / "aceace"
    with tarfile.open(sys.argv[1]) as archive:
        assert "LICENSE" in archive.getnames()
        program = archive.getmember("aceace")
        assert program.isfile() and program.mode & 0o111
        with archive.extractfile(program) as source, binary.open("wb") as dest:
            shutil.copyfileobj(source, dest)
        binary.chmod(0o755)
    env = {"HOME": tmp, "PATH": "/usr/bin:/bin", "TERM": "xterm-256color", "LANG": "en_US.UTF-8"}

    def run(*args):
        return subprocess.check_output([binary, *args], cwd=cwd, env=env, text=True, timeout=60)

    assert run("--version").strip() == json.loads(Path("package.json").read_text())["version"]
    (cwd / "bunfig.toml").write_text('preload = ["./missing.ts"]')
    (cwd / ".env").write_text("ACEACE_BENCHMARKS_DIR=wrong")
    lobby(binary, cwd, env)
    shutil.copy2("examples/strategy-lab.json", cwd / "trial.json")
    for flags in [[], ["--resume"]]:
        assert "31/31 matches, 0 requests" in run("benchmark", "trial.json", *flags)
    assert "10 complete groups" in run("lab", "lab-demo", "Amber", "Blue")
    assert (cwd / ".aceace/benchmarks/lab-demo/lab.json").is_file()
    print("Standalone lobby, benchmark, resume and Lab passed")
