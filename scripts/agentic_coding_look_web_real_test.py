#!/usr/bin/env python3
# contract-test-file: infrastructure
"""Opt-in dev-only real-inference 1080p recording of how agentic coding looks in a chat (TASK-8904).

Runs frontend/apps/web_app/tests/agentic-coding-look-web-real.spec.ts without mocks against
https://app.dev.openmates.org with the personal dev test account. A normal request that does not
name the Project edits it: the focus activation shows, files stream as code cards and edits as diff
cards, more than 5 files collapse into the folder card, a card opens the code fullscreen and from
there the file in the Project, and the reply ends with a Project link.
--location machine uses the existing "Habit tracker" Project served by a connected remote-access host;
its folder is first restored from a baseline copy, so every recording starts from the same app;
--location cloud first creates the hosted "Workout log" Project in a setup chat and deletes it after.
Same harness, leases and draft guard as scripts/design_embroidery_web_real_test.py.

Example (after deployment; paid inference requires explicit opt-in):
  python3 scripts/agentic_coding_look_web_real_test.py --location machine --session ID \\
    --revision FULL_SHA --output-dir /tmp/agentic-coding-look/machine-1 \\
    --personal-dev-test-account --allow-paid-dev-inference --timeout-seconds 3600

Never run in CI.
"""
from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path

from design_embroidery_web_real_test import main

SPEC = "tests/agentic-coding-look-web-real.spec.ts"
DEMO_ROOT = Path(os.environ.get("OPENMATES_LOOK_DEMO_ROOT", Path.home() / "openmates-demo-projects"))
MACHINE_FOLDER = DEMO_ROOT / "habit-tracker"
MACHINE_BASELINE = DEMO_ROOT / ".baseline" / "habit-tracker"


def _reset_machine_folder() -> None:
    """Restores the machine Project folder from its baseline; earlier runs left their files."""
    if not MACHINE_BASELINE.is_dir():
        raise SystemExit(f"Machine demo baseline missing: {MACHINE_BASELINE}")
    # Keep the folder itself: the connected host serves this exact directory.
    MACHINE_FOLDER.mkdir(parents=True, exist_ok=True)
    for child in MACHINE_FOLDER.iterdir():
        if child.is_dir() and not child.is_symlink():
            shutil.rmtree(child)
        else:
            child.unlink()
    shutil.copytree(MACHINE_BASELINE, MACHINE_FOLDER, dirs_exist_ok=True)
    print(f"Restored {MACHINE_FOLDER} from its baseline", flush=True)



def _take_location(argv: list[str]) -> str:
    """Removes `--location machine|cloud` from argv (the shared harness does not know it)."""
    if "--location" not in argv:
        return "machine"
    index = argv.index("--location")
    if index + 1 >= len(argv) or argv[index + 1] not in {"machine", "cloud"}:
        raise SystemExit("--location must be machine or cloud")
    location = argv[index + 1]
    del argv[index:index + 2]
    return location


if __name__ == "__main__":
    # Passed into the E2B sandbox (OPENMATES_PROOF_* prefix); the spec's CI guard accepts this marker.
    location = _take_location(sys.argv)
    if location == "machine":
        _reset_machine_folder()
    os.environ["OPENMATES_PROOF_LOOK_LOCATION"] = location
    os.environ["OPENMATES_PROOF_REAL_DEV"] = "1"
    raise SystemExit(main(spec=SPEC, title="Agentic coding look", doc=__doc__))
