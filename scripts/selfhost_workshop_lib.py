#!/usr/bin/env python3
"""Helpers for scripts/selfhost_workshop_e2b.py: E2B sandbox driver, docs parser, memory maths.

Only the sandbox class touches the network; the parsers are pure and unit-tested in
scripts/tests/test_selfhost_workshop_lib.py. Never prints or stores API keys.
"""

from __future__ import annotations

import json
import re
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(Path(__file__).resolve().parent))

DOCS = ROOT / "docs" / "self-hosting" / "setup.md"
STATE = ROOT / ".runtime" / "selfhost-workshop"
GIB = 1024.0
UNITS = {"GiB": 1024.0, "MiB": 1.0, "KiB": 1 / 1024, "kB": 1 / 1024, "B": 1 / 1048576}
# Subcommands the "Before the workshop" list must still contain; docs drift fails the test.
REQUIRED_STEPS = ("install.sh", "server install", "server check", "server start", "server stop")

# Sampler run inside the sandbox: one JSON line per ~2 s with MiB per container.
SAMPLER = r'''
import json, subprocess, time, os
U = {"GiB": 1024.0, "MiB": 1.0, "KiB": 1/1024, "kB": 1/1024, "B": 1/1048576}
while not os.path.exists("/root/sampler.stop"):
    out = subprocess.run(["docker", "stats", "--no-stream", "--format", "{{.Name}} {{.MemUsage}}"],
                         capture_output=True, text=True).stdout
    row = {}
    for line in out.splitlines():
        name, _, rest = line.partition(" ")
        val = rest.split("/")[0].strip()
        for unit in ("GiB", "MiB", "KiB", "kB", "B"):
            if val.endswith(unit):
                row[name] = float(val[: -len(unit)]) * U[unit]
                break
    print(json.dumps({"t": time.time(), "mib": row}), flush=True)
    time.sleep(1)
'''


def workshop_commands(text: str | None = None) -> list[str]:
    """Return the shell commands of the docs' "Before the workshop" checklist, in order."""
    text = DOCS.read_text() if text is None else text
    match = re.search(r"^## Before the workshop\n(.*?)(?=^## )", text, re.S | re.M)
    if not match:
        raise ValueError("docs/self-hosting/setup.md has no 'Before the workshop' section")
    commands: list[str] = []
    for line in match.group(1).splitlines():
        if not line.startswith("- [ ]"):
            continue
        for span in re.findall(r"`([^`]+)`", line):
            if span.startswith(("curl ", "openmates ")):
                commands.append(span)
    missing = [s for s in REQUIRED_STEPS if not any(s in c for c in commands)]
    if missing:
        raise ValueError(f"'Before the workshop' no longer contains steps: {missing}")
    return commands


def chat_answered(log: str) -> bool:
    """True when the CLI chat turn got the real answer: the CLI exits 0 even when the server answers with an AI error."""
    return "EXIT chat=0" in log and "391" in log and "error_occured" not in log and "encountered an error" not in log


def parse_mib(value: str) -> float:
    """Parse a docker MemUsage figure such as '445.3MiB' or '1.2GiB' into MiB."""
    value = value.strip()
    for unit in ("GiB", "MiB", "KiB", "kB", "B"):
        if value.endswith(unit):
            return float(value[: -len(unit)]) * UNITS[unit]
    raise ValueError(f"unknown memory figure: {value!r}")


def parse_samples(text: str) -> list[dict]:
    rows = []
    for line in text.splitlines():
        line = line.strip()
        if line.startswith("{"):
            rows.append(json.loads(line))
    return rows


def peak(samples: list[dict]) -> tuple[float, dict[str, float]]:
    """Highest summed MiB over all samples and the per-container peak (MiB)."""
    total = max((sum(s["mib"].values()) for s in samples), default=0.0)
    per: dict[str, float] = {}
    for sample in samples:
        for name, mib in sample["mib"].items():
            per[name] = max(per.get(name, 0.0), mib)
    return total, per


def timings(log: str) -> dict[str, int]:
    return {m.group(1): int(m.group(2)) for m in re.finditer(r"^TIMING (\w+)=(\d+)", log, re.M)}


class Results:
    """Collects PASS/FAIL lines and merges a JSON summary into the results file."""

    def __init__(self, path: Path, command: str):
        self.path, self.command, self.checks, self.data = path, command, [], {}

    def check(self, ok: bool, name: str, detail: str = "") -> bool:
        self.checks.append({"name": name, "ok": ok, "detail": detail})
        print(f"{'PASS' if ok else 'FAIL'} {name}" + (f": {detail}" if detail else ""), flush=True)
        return ok

    def finish(self) -> int:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        merged = json.loads(self.path.read_text()) if self.path.exists() else {}
        merged[self.command] = {"checks": self.checks, "data": self.data, "at": time.time()}
        self.path.write_text(json.dumps(merged, indent=2))
        failed = [c for c in self.checks if not c["ok"]]
        print(json.dumps({"command": self.command, "failed": len(failed), "data": self.data}), flush=True)
        return 1 if failed else 0


class Box:
    """One E2B sandbox: exec, detached jobs with in-sandbox waiting, put/get, kill."""

    def __init__(self, sandbox_id: str | None = None):
        import e2b_dev_capacity
        import heavy_remote
        from e2b import Sandbox

        self.hr, self.cap, self.Sandbox = heavy_remote, e2b_dev_capacity, Sandbox
        self.key = heavy_remote.e2b_api_key()
        if sandbox_id is None:
            refused = e2b_dev_capacity.budget_exhausted()
            if refused:
                raise RuntimeError(refused)
            self.sbx = Sandbox.create(
                template=heavy_remote.TEMPLATE_ALIAS, timeout=4 * 3600, api_key=self.key,
                metadata=heavy_remote.owner_labels("selfhost-workshop-test", str(Path.cwd()),
                                                   "self-host workshop test", 4 * 3600, launcher=False))
            self._remember(self.sbx.sandbox_id)
        else:
            self.sbx = Sandbox.connect(sandbox_id, api_key=self.key)
        self.id = self.sbx.sandbox_id

    def _remember(self, sid: str) -> None:
        STATE.mkdir(parents=True, exist_ok=True)
        path = STATE / "boxes.json"
        boxes = json.loads(path.read_text()) if path.exists() else {}
        boxes[sid] = time.time()
        path.write_text(json.dumps(boxes))

    def run(self, script: str, timeout: float = 600) -> tuple[int, str]:
        """Run a bash script as root and return (exit code, combined output)."""
        from e2b import CommandExitException, TimeoutException

        path = f"/root/step-{time.time_ns()}.sh"
        self.sbx.files.write(path, script)
        out: list[str] = []
        try:
            r = self.sbx.commands.run(f"bash {path}", user="root", timeout=timeout,
                                      on_stdout=out.append, on_stderr=out.append)
            code = r.exit_code
        except CommandExitException as exc:
            code = exc.exit_code
        except TimeoutException:
            code = 124
        return code, "".join(out)

    def detached(self, name: str, script: str, max_seconds: float) -> tuple[int, str]:
        """Run a long script with nohup, wait inside the sandbox for DONE; (code, log). 124 = budget hit."""
        self.sbx.files.write(f"/root/{name}.sh", script)
        self.run(f"rm -f /root/{name}.log; nohup bash -c 'bash /root/{name}.sh > /root/{name}.log 2>&1; "
                 f"echo \"DONE $?\" >> /root/{name}.log' >/dev/null 2>&1 &", 60)
        # Short reads instead of one call held open for the whole run: a long E2B stream can break
        # ("stream error received") while the script itself keeps running in the sandbox.
        end = time.time() + max_seconds
        log, failures = "", 0
        while time.time() < end:
            try:
                log = self.sbx.files.read(f"/root/{name}.log")
                failures = 0
            except Exception as exc:  # noqa: BLE001 - transport errors of the E2B SDK have no common base class
                failures += 1
                if failures >= 10:
                    raise RuntimeError(f"sandbox unreachable while waiting for {name}: {exc}") from exc
            if re.search(r"^DONE \d+", log, re.M):
                break
            time.sleep(15)
        done = re.search(r"^DONE (\d+)", log, re.M)
        return (int(done.group(1)) if done else 124), log

    def put(self, local: Path | str, remote: str, mode: int | None = None) -> None:
        self.sbx.files.write(remote, Path(local).read_bytes())
        if mode is not None:
            self.run(f"chmod {mode:o} {remote}", 30)

    def put_text(self, text: str, remote: str, mode: int = 0o600) -> None:
        self.sbx.files.write(remote, text)
        self.run(f"chmod {mode:o} {remote}", 30)

    def get_text(self, remote: str) -> str:
        return self.sbx.files.read(remote)

    def kill(self) -> float:
        """Kill the sandbox and record its estimated spend (returns USD)."""
        started = time.time()
        path = STATE / "boxes.json"
        boxes = json.loads(path.read_text()) if path.exists() else {}
        started = boxes.pop(self.id, started)
        try:
            self.Sandbox.kill(self.id, api_key=self.key)
        finally:
            if path.exists():
                path.write_text(json.dumps(boxes))
        return self.cap.record_spend(time.time() - started, self.hr.SANDBOX_CPUS, self.hr.SANDBOX_MEMORY_MB)
