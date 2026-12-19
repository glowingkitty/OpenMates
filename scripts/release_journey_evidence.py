#!/usr/bin/env python3
"""Isolated release-journey evidence for the dev-to-main release gate.

The release gate must not run application journeys against the shared dev
server, and it must not pass without real evidence. This tool turns finished
isolated CI jobs (the coordinator's receipts) into one commit status on the
exact release head, and lets the gate verify that status.

A spec counts as proven only when a job for the exact release tree finished
successfully and its receipt reports that spec with exit code 0, full-spec
coverage, at least one passed test and no skipped, failed or flaky test. A
skipped spec (for example a missing credential) is never evidence.

The status description binds the evidence to the canonical spec set through a
short hash, so adding, removing or renaming a release spec invalidates old
evidence.

Usage:
  python3 scripts/release_journey_evidence.py report [--head SHA]      (what is proven, what is missing)
  python3 scripts/release_journey_evidence.py publish [--head SHA]     (post the commit status)
  python3 scripts/release_journey_evidence.py verify --sha SHA         (gate side; needs GH_TOKEN)
"""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import re
import sqlite3
import subprocess
import sys
from pathlib import Path
from typing import Any, Iterable

ROOT = Path(__file__).resolve().parents[1]
STATUS_CONTEXT = "Release Journeys / Isolated"
# Specs that the gate proves with its own step instead of an isolated job: the
# dev-origin reachability check runs from a GitHub-hosted runner against the
# deployed dev origin (a localhost pass cannot prove that origin).
GATE_PROVEN_SPECS = frozenset({"dev-smoke/dev-smoke-reachability.spec.ts"})
PROOF_MODES = frozenset({"e2e", "component"})
# Journeys that send live AI requests run unchanged through a wrapper spec in the
# keyed real-inference profile; a pass of the wrapper proves the canonical journey.
LIVE_INFERENCE_WRAPPERS = {
    "chat-flow.spec.ts": "real-inference-release-chat-flow.spec.ts",
    "usage-token-breakdown.spec.ts": "real-inference-release-usage-token-breakdown.spec.ts",
}
SHA = re.compile(r"[0-9a-f]{40}")


def release_specs() -> list[str]:
    """The canonical release spec list from scripts/run_tests.py."""
    spec = importlib.util.spec_from_file_location("release_run_tests", ROOT / "scripts" / "run_tests.py")
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return list(module.RELEASE_GATE_SPECS)


def spec_set_hash(specs: Iterable[str]) -> str:
    """Short, order-independent identity of the release spec set."""
    return hashlib.sha256("\n".join(sorted(specs)).encode()).hexdigest()[:12]


def spec_proven(result: dict[str, Any]) -> bool:
    """True only for a full-spec result with passed tests and nothing skipped or failed."""
    stats = result.get("stats") or {}
    return (
        result.get("exit_code") == 0
        and result.get("coverage_complete") is True
        and result.get("coverage_scope") == "full-spec"
        and not result.get("error")
        and int(stats.get("expected", 0)) > 0
        and int(stats.get("skipped", 0)) == 0
        and int(stats.get("unexpected", 0)) == 0
        and int(stats.get("flaky", 0)) == 0
    )


def proven_specs(receipts: Iterable[dict[str, Any]]) -> dict[str, str]:
    """Map each proven spec to the job id of one receipt that proves it."""
    proven: dict[str, str] = {}
    for receipt in receipts:
        if receipt.get("state") != "success" or receipt.get("mode") not in PROOF_MODES:
            continue
        report = receipt.get("report") or {}
        if not report.get("success"):
            continue
        for result in report.get("results", []):
            if spec_proven(result):
                name = str(result.get("spec"))
                proven.setdefault(name, str(receipt.get("id")))
                for canonical, wrapper in LIVE_INFERENCE_WRAPPERS.items():
                    if name == wrapper:
                        proven.setdefault(canonical, str(receipt.get("id")))
    return proven


def missing_specs(specs: Iterable[str], proven: dict[str, str]) -> list[str]:
    return [spec for spec in specs if spec not in GATE_PROVEN_SPECS and spec not in proven]


def tree_of(head: str) -> str:
    return subprocess.check_output(
        ["git", "-C", str(ROOT), "rev-parse", "--verify", f"{head}^{{tree}}"], text=True
    ).strip()


def head_commit(head: str) -> str:
    return subprocess.check_output(
        ["git", "-C", str(ROOT), "rev-parse", "--verify", f"{head}^{{commit}}"], text=True
    ).strip()


def canonical_root() -> Path:
    """The control-plane checkout that owns the coordinator queue and receipts."""
    common = subprocess.check_output(
        ["git", "-C", str(ROOT), "rev-parse", "--git-common-dir"], text=True
    ).strip()
    return (Path(common) if Path(common).is_absolute() else ROOT / common).parent


def load_receipts(control_root: Path, tree: str, commit: str) -> list[dict[str, Any]]:
    """Receipts of successful e2e jobs run on exactly this commit or this candidate tree."""
    queue = control_root / "logs/ci-coordinator/queue.sqlite3"
    connection = sqlite3.connect(f"file:{queue}?mode=ro", uri=True)
    try:
        ids = [
            row[0]
            for row in connection.execute(
                "select id from jobs where mode in ('e2e','component') and state='success' and (candidate_tree=? or source=?)",
                (tree, commit),
            )
        ]
    finally:
        connection.close()
    receipts = []
    for job_id in ids:
        path = control_root / "test-results/ci-runs" / job_id / "receipt.json"
        if path.is_file():
            receipts.append(json.loads(path.read_text(encoding="utf-8")))
    return receipts


def description(total: int, proven_count: int, specs: Iterable[str]) -> str:
    return f"{proven_count}/{total} release journeys passed in isolated CI (set {spec_set_hash(specs)})"


def status_matches(status_description: str, specs: list[str]) -> bool:
    """Gate check: full count and the exact current spec set."""
    match = re.fullmatch(
        r"(\d+)/(\d+) release journeys passed in isolated CI \(set ([0-9a-f]{12})\)",
        status_description,
    )
    return bool(
        match
        and match.group(1) == match.group(2) == str(len(specs))
        and match.group(3) == spec_set_hash(specs)
    )


def evaluate(head: str) -> tuple[list[str], dict[str, str], list[str]]:
    specs = release_specs()
    commit = head_commit(head)
    proven = proven_specs(load_receipts(canonical_root(), tree_of(commit), commit))
    return specs, proven, missing_specs(specs, proven)


def publish(head: str) -> int:
    specs, proven, missing = evaluate(head)
    commit = head_commit(head)
    covered = len(specs) - len(missing)
    ok = not missing
    text = description(len(specs), covered, specs)
    if not ok:
        text = f"{covered}/{len(specs)} release journeys proven; missing {len(missing)} (set {spec_set_hash(specs)})"
    subprocess.run(
        [
            "gh", "api", "--method", "POST", f"repos/{{owner}}/{{repo}}/statuses/{commit}",
            "-f", f"state={'success' if ok else 'pending'}", "-f", f"context={STATUS_CONTEXT}",
            "-f", f"description={text[:140]}",
        ],
        check=True, capture_output=True, text=True, cwd=ROOT,
    )
    print(("PUBLISHED success: " if ok else "PUBLISHED pending: ") + text)
    return 0 if ok else 1


def verify(sha: str) -> int:
    if not SHA.fullmatch(sha):
        raise SystemExit("verify needs a full commit SHA")
    status = json.loads(subprocess.check_output(
        ["gh", "api", f"repos/{{owner}}/{{repo}}/commits/{sha}/status"], text=True, cwd=ROOT,
    ))
    matching = [s for s in status.get("statuses", []) if s.get("context") == STATUS_CONTEXT]
    state = matching[0].get("state", "missing") if matching else "missing"
    text = matching[0].get("description", "") if matching else ""
    if state != "success" or not status_matches(text, release_specs()):
        print(f"{STATUS_CONTEXT} for {sha} is {state}: {text}")
        return 1
    print(f"{STATUS_CONTEXT}: {text}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("action", choices=("report", "publish", "verify"))
    parser.add_argument("--head", default="origin/dev")
    parser.add_argument("--sha", default="")
    args = parser.parse_args()
    if args.action == "verify":
        return verify(args.sha)
    if args.action == "publish":
        return publish(args.head)
    specs, proven, missing = evaluate(args.head)
    print(json.dumps({"set": spec_set_hash(specs), "total": len(specs), "proven": proven, "missing": missing,
                      "gate_proven": sorted(GATE_PROVEN_SPECS)}, indent=1))
    return 0 if not missing else 1


if __name__ == "__main__":
    sys.exit(main())
