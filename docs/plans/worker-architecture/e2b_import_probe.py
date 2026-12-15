"""Log app import families after each isolated prefork child initializes."""

import json
import os
import sys
from pathlib import Path

from celery import signals


@signals.worker_process_init.connect
def report_app_imports(**_kwargs: object) -> None:
    """Emit only shipped module names, with no task payload or environment values."""
    known_apps = {manifest.parent.name for manifest in Path("/app/backend/apps").glob("*/app.yml")}
    families: dict[str, set[str]] = {"apps": set(), "tasks": set(), "skills": set()}
    for module_name in tuple(sys.modules):
        parts = module_name.split(".")
        if parts[:2] != ["backend", "apps"] or len(parts) < 3 or parts[2] not in known_apps:
            continue
        families["apps"].add(parts[2])
        if len(parts) > 3 and (parts[3] == "tasks" or parts[-1].endswith("_task")):
            families["tasks"].add(parts[2])
        if len(parts) > 3 and parts[3] == "skills":
            families["skills"].add(parts[2])
    report = {name: sorted(values) for name, values in families.items()}
    payload = json.dumps({"pid": os.getpid(), **report})
    os.write(1, f"OPENMATES_WORKER_STUDY_IMPORTS {payload}\n".encode())
