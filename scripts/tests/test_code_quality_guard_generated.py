#!/usr/bin/env python3
"""Regression test: generated UniFFI Swift is exempt from the source-size and marker rules."""

from __future__ import annotations

import importlib.util
import subprocess
import sys
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parents[2]
GUARD_PATH = PROJECT_ROOT / "scripts" / "code_quality_guard.py"
GENERATED = "apple/OpenMatesCore/Sources/OpenMatesCore/OpenMatesCore.swift"
HANDWRITTEN = "apple/OpenMates/Sources/Big.swift"


def load_guard_module():
    sys.path.insert(0, str(PROJECT_ROOT / "scripts"))
    spec = importlib.util.spec_from_file_location("openmates_code_quality_guard_generated", GUARD_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


# contract-test: tooling
def test_generated_bindings_skip_line_limit_and_todo_check(monkeypatch, capsys):
    guard = load_guard_module()
    monkeypatch.setattr(guard, "_staged_files", lambda: [GENERATED, HANDWRITTEN])
    monkeypatch.setattr(guard, "_staged_file_line_count", lambda path: 2585)
    monkeypatch.setattr(guard, "_is_new_file", lambda path: True)
    monkeypatch.setattr(
        guard, "_added_lines_with_numbers",
        lambda: [(GENERATED, 1, "// TODO generated"), (HANDWRITTEN, 1, "// TODO manual")],
    )
    monkeypatch.setattr(guard, "_git", lambda args, check=True: subprocess.CompletedProcess(args, 0, stdout="", stderr=""))
    assert guard.main() == 1
    err = capsys.readouterr().err
    assert GENERATED not in err
    assert f"{HANDWRITTEN}: new source file has 2585 lines" in err
    assert f"{HANDWRITTEN}: new TODO" in err


BUNDLE = "apple/OpenMates/Resources/WebCardRenderer/"


def _bundle_blobs(listed_digest):
    import hashlib
    import json
    built = b"// TODO built\n" * 900
    digest = hashlib.sha256(built).hexdigest()
    return {
        BUNDLE + "assets/app.js": built,
        BUNDLE + "assets/handmade.js": b"// TODO manual\n",
        BUNDLE + "GENERATED.json": json.dumps({"generated": True, "files": {"assets/app.js": listed_digest(digest)}}).encode(),
    }


def _stage(monkeypatch, guard, blobs, staged, added):
    monkeypatch.setattr(guard, "_staged_files", lambda: staged)
    monkeypatch.setattr(guard, "_staged_blob", lambda path: blobs.get(path))
    monkeypatch.setattr(guard, "_staged_file_line_count", lambda path: 900)
    monkeypatch.setattr(guard, "_is_new_file", lambda path: True)
    monkeypatch.setattr(guard, "_added_lines_with_numbers", lambda: added)
    monkeypatch.setattr(guard, "_git", lambda args, check=True: subprocess.CompletedProcess(args, 0, stdout="", stderr=""))


# contract-test: tooling
def test_built_card_bundle_is_excluded_but_unlisted_files_are_refused(monkeypatch, capsys):
    guard = load_guard_module()
    blobs = _bundle_blobs(lambda digest: digest)
    _stage(monkeypatch, guard, blobs, list(blobs),
           [(BUNDLE + "assets/app.js", 1, "// TODO built"), (BUNDLE + "assets/handmade.js", 1, "// TODO manual")])
    assert guard.main() == 1
    err = capsys.readouterr().err
    assert BUNDLE + "assets/app.js" not in err
    assert f"{BUNDLE}assets/handmade.js: not build output listed in {BUNDLE}GENERATED.json" in err


# contract-test: tooling
def test_edited_build_output_is_refused(monkeypatch, capsys):
    guard = load_guard_module()
    blobs = _bundle_blobs(lambda digest: "0" * 64)
    _stage(monkeypatch, guard, blobs, [BUNDLE + "assets/app.js", BUNDLE + "GENERATED.json"], [])
    assert guard.main() == 1
    assert f"{BUNDLE}assets/app.js: not build output listed" in capsys.readouterr().err


# contract-test: tooling
def test_bundle_without_manifest_is_refused(monkeypatch, capsys):
    guard = load_guard_module()
    blobs = _bundle_blobs(lambda digest: digest)
    del blobs[BUNDLE + "GENERATED.json"]
    _stage(monkeypatch, guard, blobs, [BUNDLE + "assets/app.js"], [])
    assert guard.main() == 1
    assert f"{BUNDLE}assets/app.js: generated folder without a valid" in capsys.readouterr().err
