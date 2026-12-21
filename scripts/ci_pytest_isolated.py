#!/usr/bin/env python3
"""Run the broad backend pytest suite with one interpreter per test file.

Many backend test modules install import-time stand-ins in ``sys.modules`` for
heavy packages (``redis``, Directus clients, Celery). In one shared interpreter
the first module to do so changes what every later module imports, which
produced ~1,000 order-dependent failures in the full run while every file passed
when run on its own. One interpreter per file reproduces how developers and the
focused CI mode already run these tests, and changes no assertion or marker
policy. The merged report keeps the pytest-json-report shape the CI harness
reads (``tests``, ``collectors``, ``summary``).
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

DEFAULT_ROOT = "backend/tests"
FILE_TIMEOUT_SECONDS = 900
IGNORED_PARTS = {"fixtures", "provider_contracts"}


def discover_test_files(root: Path, tests_dir: str, ignore: set[str]) -> list[str]:
    """Return repo-relative test files below ``tests_dir`` in a stable order."""
    base = root / tests_dir
    files = []
    for path in sorted(base.rglob("test_*.py")):
        relative = path.relative_to(root).as_posix()
        if IGNORED_PARTS & set(path.relative_to(base).parts[:-1]) or relative in ignore:
            continue
        files.append(relative)
    return files


def run_file(root: Path, test_file: str, pytest_args: list[str], workdir: Path) -> dict:
    """Run one file and return its json-report (or a synthetic failed collector)."""
    report_path = workdir / (test_file.replace("/", "__") + ".json")
    started = time.monotonic()
    try:
        completed = subprocess.run(
            [sys.executable, "-m", "pytest", test_file, "-q", "-p", "no:cacheprovider",
             "--json-report", f"--json-report-file={report_path}", *pytest_args],
            cwd=root, timeout=FILE_TIMEOUT_SECONDS, check=False,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        )
        output, code = completed.stdout, completed.returncode
    except subprocess.TimeoutExpired as exc:
        output, code = (exc.stdout or "") if isinstance(exc.stdout, str) else "", -1
        output += f"\nTIMEOUT after {FILE_TIMEOUT_SECONDS}s"
    duration = time.monotonic() - started
    if report_path.is_file():
        try:
            report = json.loads(report_path.read_text())
        except json.JSONDecodeError:
            report = None
    else:
        report = None
    if report is None:
        report = {"tests": [], "collectors": [], "summary": {}}
        if code == 0:
            output += "\nPytest exited successfully without a valid JSON report"
            code = 1
    if code not in (0, 5):  # 5 = no tests collected (all deselected)
        if not any(
            item.get("outcome") == "failed"
            for item in report.get("tests", []) + report.get("collectors", [])
        ):
            report.setdefault("collectors", []).append(
                {"nodeid": test_file, "outcome": "failed", "longrepr": output[-4000:]}
            )
            summary = report.setdefault("summary", {})
            summary["failed"] = summary.get("failed", 0) + 1
            summary["total"] = summary.get("total", 0) + 1
        print(f"::group::FAILED {test_file} (exit {code}, {duration:.0f}s)\n{output[-6000:]}\n::endgroup::",
              flush=True)
    return report


def merge(reports: list[dict]) -> dict:
    """Merge per-file reports into one pytest-json-report-shaped document."""
    merged = {"created": time.time(), "tests": [], "collectors": [], "summary": {}}
    for report in reports:
        merged["tests"].extend(report.get("tests", []))
        merged["collectors"].extend(report.get("collectors", []))
        for key, value in (report.get("summary") or {}).items():
            if isinstance(value, int):
                merged["summary"][key] = merged["summary"].get(key, 0) + value
    return merged


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", default=".")
    parser.add_argument("--tests-dir", default=DEFAULT_ROOT)
    parser.add_argument("--report", required=True)
    parser.add_argument("--ignore", action="append", default=[])
    parser.add_argument("--jobs", type=int, default=max(2, (os.cpu_count() or 2) * 2))
    parser.add_argument("pytest_args", nargs="*", help="Passed to every pytest run (after --)")
    args = parser.parse_args()
    root = Path(args.root).resolve()
    ignore = {Path(item).as_posix() for item in args.ignore}
    files = discover_test_files(root, args.tests_dir, ignore)
    if not files:
        parser.error(f"no test files found under {args.tests_dir}")
    print(f"Running {len(files)} backend test files, one interpreter each, {args.jobs} at a time", flush=True)
    with tempfile.TemporaryDirectory(prefix="pytest-isolated-") as directory:
        with concurrent.futures.ThreadPoolExecutor(max_workers=args.jobs) as pool:
            reports = list(pool.map(
                lambda name: run_file(root, name, args.pytest_args, Path(directory)), files))
    merged = merge(reports)
    Path(args.report).parent.mkdir(parents=True, exist_ok=True)
    Path(args.report).write_text(json.dumps(merged))
    failed = [t for t in merged["tests"] + merged["collectors"] if t.get("outcome") == "failed"]
    print(f"Merged {len(merged['tests'])} tests, {len(failed)} failed", flush=True)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
