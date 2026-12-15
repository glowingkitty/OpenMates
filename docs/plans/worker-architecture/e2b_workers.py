#!/usr/bin/env python3
"""Render and measure disposable E2B worker layouts from an installed Compose config."""

from __future__ import annotations

import argparse
import copy
import json
import os
import re
import subprocess
from collections.abc import Iterator
from pathlib import Path
from typing import Any

CORE = (
    "api", "cms", "cms-database", "cache", "vault", "vault-setup", "cms-setup",
    "task-scheduler", "admin-sidecar", "webapp",
)
INTERACTIVE = ("app-ai-worker", "app-ai-routing-worker")
GENERAL = ("task-worker", "user-init-worker", "core-worker", "reminder-worker", "app-social-media-worker")
WORKFLOWS = ("user-tasks-worker", "workflow-worker")
HEAVY = ("app-images-worker", "app-music-worker", "app-videos-worker", "app-pdf-worker", "app-docs-worker", "app-code-worker")
ALL_WORKERS = INTERACTIVE + GENERAL + WORKFLOWS + HEAVY
CELERY = ["python", "-m", "celery", "-A", "backend.core.api.app.tasks.celery_config"]
# Keep the rest of the published image unchanged. These files contain the speech
# split and the lazy registry implementation already integrated on dev.
BACKEND_PATCH = (
    "apps/ai/processing/main_processor.py",
    "apps/ai/tasks/__init__.py",
    "apps/ai/tasks/stream_consumer.py",
    "apps/audio/assistant_speech/segment_task.py",
    "core/api/app/tasks/assistant_speech_routing.py",
    "apps/audio/tasks/__init__.py",
    "apps/base_app.py",
    "apps/lazy_skill_classes.py",
    "core/api/app/routes/handlers/websocket_handlers/assistant_speech_handler.py",
    "core/api/app/tasks/__init__.py",
    "core/api/app/tasks/base_task.py",
    "core/api/app/tasks/celery_config.py",
    "core/api/app/tasks/health_check_tasks.py",
    "core/api/app/services/billing_service.py",
    "core/api/app/services/cache.py",
    "core/api/app/routes/connection_manager.py",
    "core/api/app/routes/websockets.py",
    "core/api/app/services/embed_service.py",
    "shared/python_utils/application_identity.py",
    "shared/python_utils/workflow_chat_authoring_context.py",
)


def make_group(
    services: dict[str, Any], members: tuple[str, ...], *, name: str,
    slots: int, memory: int, interactive: bool = False,
) -> dict[str, Any]:
    """Merge a named set of legacy consumers without dropping queues or mounts."""
    template = "app-docs-worker" if "app-docs-worker" in members else members[0]
    group = copy.deepcopy(services[template])
    group["container_name"] = name
    group["mem_limit"] = memory * 1024**2
    environment: dict[str, str] = {}
    volumes: dict[str, dict] = {}
    queues: set[str] = set()
    for member in members:
        source = services[member]
        queues.update(source["environment"]["CELERY_QUEUES"].split(","))
        for key, value in source["environment"].items():
            if key == "CELERY_QUEUES" or key.startswith("CELERY_AUTOSCALE") or key in {
                "CELERY_METRICS_PORT", "CELERY_VIDEOS_AUTOSCALE_MAX",
            }:
                continue
            if key in environment and environment[key] != value:
                raise ValueError(f"{name} has conflicting {key} values")
            environment[key] = value
        for volume in source["volumes"]:
            target = volume["target"]
            if target in volumes and volumes[target] != volume:
                raise ValueError(f"{name} has conflicting {target} mounts")
            volumes[target] = volume
    if interactive:
        queues.add("app_speech")
    queue_list = ",".join(sorted(queues))
    environment.update(CELERY_QUEUES=queue_list, CELERY_INTERACTIVE_SPEECH="1")
    group["environment"] = environment
    group["volumes"] = list(volumes.values())
    group["command"] = [
        *CELERY, "worker", "--loglevel=info", "--pool=prefork",
        f"--queues={queue_list}", f"--concurrency={slots}", "--prefetch-multiplier=1",
        "--max-tasks-per-child=50", "--max-memory-per-child=600000",
    ]
    return group


def render(config: dict[str, Any], profile: str, source: Path | None) -> dict[str, Any]:
    """Return one experimental layout with the published minimal service selection."""
    config = copy.deepcopy(config)
    original = config["services"]
    services = {name: original[name] for name in CORE}
    if profile in ("baseline", "published"):
        services.update({name: original[name] for name in ALL_WORKERS})
        if profile == "baseline":
            # Use the current production slot counts to get a comparison on the
            # 8 GiB E2B host. Leave the published default available separately.
            for name in ALL_WORKERS:
                slots = 2 if name in INTERACTIVE else 1
                service = services[name]
                command = service["command"]
                command = [command] if isinstance(command, str) else command
                service["command"] = [
                    re.sub(r"--concurrency=[^\s\"]+", f"--concurrency={slots}", part)
                    for part in command
                ]
    else:
        if source is None:
            raise ValueError("candidate profiles require the candidate source")
        layouts = [
            ("interactive-worker", INTERACTIVE, 2 if profile == "lite" else 3, 1250 if profile == "lite" else 2000),
        ]
        if profile == "lite":
            layouts.append(("background-worker", GENERAL + WORKFLOWS + HEAVY, 1, 1200))
        else:
            layouts.extend([
                ("background-worker", GENERAL, 1, 1500),
                ("user-work-worker", WORKFLOWS, 1, 1500),
                ("heavy-worker", HEAVY, 1, 2000),
            ])
        # Every queue in the published worker layout has exactly one owner.
        claimed: set[str] = set()
        for name, members, slots, limit in layouts:
            worker = make_group(
                original, members, name=name, slots=slots, memory=limit,
                interactive=name == "interactive-worker",
            )
            queues = set(worker["environment"]["CELERY_QUEUES"].split(","))
            if queues & claimed:
                raise ValueError(f"{name} overlaps an existing queue owner")
            claimed.update(queues)
            services[name] = worker
        baseline = {queue for name in ALL_WORKERS for queue in original[name]["environment"]["CELERY_QUEUES"].split(",")}
        if claimed != baseline | {"app_speech"}:
            raise ValueError("candidate layout does not cover the published queues")
        services["api"]["environment"]["CELERY_INTERACTIVE_SPEECH"] = "1"
        services["task-scheduler"]["environment"]["CELERY_BEAT_ONLY"] = "1"
        for path in BACKEND_PATCH:
            if not (source / "backend" / path).is_file():
                raise ValueError(f"candidate source is missing {path}")
        probe = source / "docs/plans/worker-architecture/e2b_import_probe.py"
        if not probe.is_file():
            raise ValueError("candidate source is missing the import probe")
        for worker_name, *_group in layouts:
            worker = services[worker_name]
            worker["command"].append("--include=e2b_import_probe")
            worker["volumes"].append({
                "type": "bind", "source": str(probe), "target": "/app/e2b_import_probe.py",
                "read_only": True, "bind": {"create_host_path": False},
            })
        for name in ("api", "task-scheduler", *(layout[0] for layout in layouts)):
            services[name]["volumes"].extend({
                "type": "bind", "source": str(source / "backend" / path),
                "target": f"/app/backend/{path}", "read_only": True,
                "bind": {"create_host_path": False},
            } for path in BACKEND_PATCH)
    config["services"] = services
    return config


def running_cgroups(names: list[str]) -> Iterator[tuple[str, Path]]:
    """Identify each container's cgroup from its running init process."""
    inspection = subprocess.check_output(
        ["docker", "inspect", "--format", "{{.Name}} {{.State.Pid}} {{.State.OOMKilled}} {{.RestartCount}}", *names],
        text=True,
        timeout=30,
    )
    for line in inspection.splitlines():
        name, pid, oom, restarts = line.split()
        if pid == "0" or oom != "false" or restarts != "0":
            raise ValueError(f"{name} is stopped, restarted or OOM-killed")
        membership = Path(f"/proc/{pid}/cgroup").read_text().splitlines()
        relative = next(item[3:] for item in membership if item.startswith("0::"))
        yield name.lstrip("/"), Path("/sys/fs/cgroup") / relative.lstrip("/")


def memory_sample(config: dict[str, Any]) -> dict[str, Any]:
    """Count cgroup working sets once per resident service."""
    one_shots = {"cms-setup", "vault-setup"}
    names = [service["container_name"] for name, service in config["services"].items() if name not in one_shots]
    services = {}
    for name, cgroup in running_cgroups(names):
        stat = dict(line.split() for line in (cgroup / "memory.stat").read_text().splitlines())
        current = int((cgroup / "memory.current").read_text())
        services[name] = {
            "working_set_bytes": max(0, current - int(stat["inactive_file"])),
            "anon_bytes": int(stat["anon"]),
            "shmem_bytes": int(stat["shmem"]),
        }
    return {
        "working_set_bytes": sum(item["working_set_bytes"] for item in services.values()),
        "services": services,
    }


def main() -> None:
    """Load an already rendered Compose JSON file without printing its environment."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("compose", type=Path)
    subcommands = parser.add_subparsers(dest="command", required=True)
    layout = subcommands.add_parser("render")
    layout.add_argument("profile", choices=["published", "baseline", "lite", "standard"])
    layout.add_argument("output", type=Path)
    layout.add_argument("--source", type=Path)
    subcommands.add_parser("measure")
    args = parser.parse_args()
    config = json.loads(args.compose.read_text())
    if args.command == "render":
        result = render(config, args.profile, args.source.resolve() if args.source else None)
        fd = os.open(args.output, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        with os.fdopen(fd, "w") as handle:
            json.dump(result, handle)
    else:
        print(json.dumps(memory_sample(config), sort_keys=True))


if __name__ == "__main__":
    main()
