#!/usr/bin/env python3
"""Check the warm-idle working set of the running minimal self-host stack."""

import argparse
import json
from pathlib import Path
import subprocess
import time

BASE = {"api", "cms", "cms-database", "cache", "vault", "task-scheduler", "admin-sidecar", "webapp"}
PROFILES = {
    "lite": (2_500_000_000, {"lite-interactive-worker", "lite-background-worker"}),
    "standard": (3_000_000_000, {"interactive-worker", "background-worker", "user-work-worker", "heavy-worker"}),
}


def docker(*args: str) -> str:
    return subprocess.check_output(["docker", *args], text=True, timeout=30)


def snapshot(expected: set[str]) -> dict[str, int]:
    """Collect all resident cgroups, checking that the intended consumers are running."""
    containers = docker("ps", "-q", "--filter", "label=com.docker.compose.project=openmates-core").split()
    if not containers:
        raise ValueError("No OpenMates core containers are running")
    fields = '{{index .Config.Labels "com.docker.compose.service"}} {{.State.Pid}} {{.State.OOMKilled}} {{.RestartCount}}'
    working_sets: dict[str, int] = {}
    for row in docker("inspect", "--format", fields, *containers).splitlines():
        service, pid, oom, restarts = row.split()
        if pid == "0" or oom != "false" or restarts != "0":
            raise ValueError(f"{service} stopped, restarted or was OOM-killed")
        if service in working_sets:
            raise ValueError(f"Unexpected replica of {service} in the minimal fixture")
        lines = Path(f"/proc/{pid}/cgroup").read_text().splitlines()
        relative = next((line[3:] for line in lines if line.startswith("0::")), None)
        if relative is None:
            raise ValueError("The memory guard requires cgroup v2")
        cgroup = Path("/sys/fs/cgroup") / relative.lstrip("/")
        current = int((cgroup / "memory.current").read_text())
        stats = dict(line.split() for line in (cgroup / "memory.stat").read_text().splitlines())
        working_sets[service] = max(0, current - int(stats["inactive_file"]))

    if working_sets.keys() != expected:
        raise ValueError(
            f"Missing services: {sorted(expected - working_sets.keys())}. "
            f"Unexpected services: {sorted(working_sets.keys() - expected)}."
        )
    return working_sets


def measure(profile: str, *, extra_services: frozenset[str] = frozenset()) -> dict:
    """Sample the exact expected services using the common Lite warm-idle protocol."""
    budget, workers = PROFILES[profile]
    time.sleep(60)
    samples = []
    for index in range(3):
        if index:
            time.sleep(15)
        samples.append(snapshot(BASE | workers | extra_services))
    return {
        "profile": profile,
        "budget_bytes": budget,
        "peak_working_set_bytes": max(sum(sample.values()) for sample in samples),
        "samples": samples,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("profile", choices=PROFILES)
    args = parser.parse_args()
    report = measure(args.profile)
    print(json.dumps(report, indent=2))
    peak, budget = report["peak_working_set_bytes"], report["budget_bytes"]
    if peak > budget:
        raise SystemExit(f"{args.profile} warm-idle memory exceeded its budget by {peak - budget:,} bytes")


if __name__ == "__main__":
    main()
