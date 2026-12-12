#!/usr/bin/env python3
"""Measure provider-free idle memory for experimental worker layouts in E2B."""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import tempfile
import time
from pathlib import Path

from e2b_workers import memory_sample, render

CLI_VERSION = "0.36.0-alpha.2"
INSTALL = Path("/tmp/openmates-worker-study")


def run(
    command: list[str], *, log: Path, timeout: int = 120,
    env: dict[str, str] | None = None,
) -> None:
    """Keep package and installation logs, including possible invite codes, private."""
    with log.open("w") as output:
        subprocess.run(
            command, check=True, stdout=output, stderr=subprocess.STDOUT,
            timeout=timeout, env=env,
        )


def docker_state() -> None:
    """Print host memory and the cumulative OOM-kill count."""
    pressure = Path("/proc/meminfo").read_text().splitlines()
    oom = next(line for line in Path("/proc/vmstat").read_text().splitlines() if line.startswith("oom_kill "))
    print(*(line for line in pressure if line.startswith(("MemTotal:", "MemAvailable:"))), oom, sep="\n", flush=True)


def count_active_queues() -> list[str]:
    """Read broker-reported subscription names without logging Celery config."""
    script = """
import json
import logging
logging.disable(logging.CRITICAL)
from backend.core.api.app.tasks.celery_config import app
workers = app.control.inspect(timeout=4).active_queues() or {}
queues = sorted(queue["name"] for worker in workers.values() for queue in worker)
print("WORKER_STUDY_QUEUES", json.dumps(queues))
"""
    result = subprocess.run(
        ["docker", "exec", "api", "python3", "-c", script],
        check=True, capture_output=True, text=True, timeout=50,
    )
    marker = next(line for line in result.stdout.splitlines() if line.startswith("WORKER_STUDY_QUEUES "))
    return json.loads(marker.partition(" ")[2])


def run_study(source: Path, profiles: list[str], idle_seconds: int) -> None:
    """Install once, measure each layout against the same dependency stack."""
    os.environ.update(OPENMATES_SKIP_RUNTIME_MONITORING="1", COMPOSE_PARALLEL_LIMIT="2")
    with tempfile.TemporaryDirectory(prefix="worker-study-") as directory:
        scratch = Path(directory)
        cli_root = scratch / "cli"
        run(
            ["npm", "install", "--silent", "--prefix", str(cli_root), f"openmates@{CLI_VERSION}"],
            log=scratch / "npm.log",
        )
        cli = cli_root / "node_modules/.bin/openmates"
        run(
            [str(cli), "server", "install", "--profile", "minimal", "--path", str(INSTALL),
             "--skip-openrouter", "--yes", "--no-pull"],
            log=scratch / "install.log",
            timeout=300,
        )
        print(f"Prepared published minimal profile with CLI {CLI_VERSION}", flush=True)

        compose = ["docker", "compose", "--env-file", str(INSTALL / ".env"), "--project-name", "openmates-core"]
        original = INSTALL / "backend/core/docker-compose.selfhost.yml"
        def load_configs():
            result = subprocess.run(
                [*compose, "-f", str(original), "config", "--format", "json"],
                check=True, capture_output=True, timeout=30,
            )
            published = json.loads(result.stdout)
            configs = {}
            for profile in profiles:
                config = render(published, profile, source)
                path = scratch / f"{profile}.json"
                path.write_text(json.dumps(config))
                run([*compose, "-f", str(path), "config", "--quiet"], log=scratch / f"{profile}-check.log")
                configs[profile] = (config, path)
            return configs

        configs = load_configs()
        # The schema image and dependencies stay fixed between measurements.
        first = [*compose, "-f", str(configs[profiles[0]][1])]
        run([*first, "pull"], log=scratch / "pull.log", timeout=600)
        subprocess.run(
            ["docker", "image", "inspect", f"ghcr.io/glowingkitty/openmates-api:v{CLI_VERSION}",
             "--format", 'Published API image source {{index .Config.Labels "org.opencontainers.image.revision"}}'],
            check=True,
            timeout=30,
        )
        # Reuse the installer’s staged schema setup and CMS health checks.
        # Launch the workers only after both one-shot setup containers succeed.
        run(
            [str(cli), "server", "start", "--path", str(INSTALL),
             "--services", "cms,cms-database,cache,vault,vault-setup"],
            log=scratch / "bootstrap.log",
            timeout=1800,
        )
        for one_shot in ("cms-setup", "vault-setup"):
            exit_code = subprocess.check_output(["docker", "wait", one_shot], text=True, timeout=300).strip()
            if exit_code != "0":
                raise RuntimeError(f"{one_shot} exited with status {exit_code}")
        print("Initialized the database and Vault", flush=True)
        configs = load_configs()

        failures = []
        for profile, (config, path) in configs.items():
            current = [*compose, "-f", str(path)]
            workers = [
                name for name, service in config["services"].items()
                if service.get("environment", {}).get("CELERY_QUEUES")
            ]
            try:
                print(f"Starting {profile} with {len(workers)} workers", flush=True)
                started = time.monotonic()
                run(
                    [*current, "up", "-d", "--no-deps", "--wait", "--wait-timeout", "420",
                     "api", "task-scheduler", "admin-sidecar", "webapp", *workers],
                    log=scratch / f"{profile}-start.log",
                    timeout=450,
                )
                expected = sorted(
                    queue for worker in workers
                    for queue in config["services"][worker]["environment"]["CELERY_QUEUES"].split(",")
                )
                observed = count_active_queues()
                if observed != expected:
                    raise RuntimeError(f"{profile} queue inventory differs: expected {expected}, reported {observed}")
                print(f"{profile} ready in {time.monotonic() - started:.1f} seconds", flush=True)
                docker_state()
                for phase in ("initial", "post_idle"):
                    if phase == "post_idle":
                        time.sleep(idle_seconds)
                    sample = memory_sample(config)
                    print(json.dumps({"profile": profile, "phase": phase, **sample}, sort_keys=True), flush=True)
                docker_state()
                if profile in ("lite", "standard"):
                    for name in workers:
                        logs = subprocess.check_output(
                            ["docker", "logs", "--tail", "8000", name],
                            text=True, stderr=subprocess.STDOUT, timeout=30,
                        )
                        markers = [
                            line.partition("OPENMATES_WORKER_STUDY_IMPORTS ")[2]
                            for line in logs.splitlines() if "OPENMATES_WORKER_STUDY_IMPORTS " in line
                        ]
                        if not markers:
                            raise RuntimeError(f"No prefork import inventory from {name}")
                        for marker in markers:
                            print(json.dumps({"profile": profile, "worker": name, **json.loads(marker)}), flush=True)
            except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
                failures.append(profile)
                print(f"{profile} failed: {error}", flush=True)
            finally:
                run([*current, "stop", *workers], log=scratch / f"{profile}-stop.log")
        if failures:
            raise RuntimeError(f"No valid sample for {', '.join(failures)}")


def main() -> None:
    """Run the selected experimental profiles in order on the isolated VM."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--idle-seconds", type=int, default=600)
    parser.add_argument(
        "profiles", nargs="*", choices=["lite", "standard", "baseline", "published"],
    )
    args = parser.parse_args()
    run_study(Path(__file__).resolve().parents[3], args.profiles or ["lite", "standard", "baseline"], args.idle_seconds)


if __name__ == "__main__":
    main()
