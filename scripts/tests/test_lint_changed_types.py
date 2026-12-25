#!/usr/bin/env python3
"""The type checks of the deployment lint: run side by side, and never "ok" unless they finished.

The E2B runner, pnpm and ESLint are small stand-ins in a temporary repository.
"""
# contract-test-file: tooling
import os
import shutil
import subprocess
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
PADDING = "\n".join(f"src/other{n}.ts(1,1): error TS1: old" for n in range(600))


def lint(tmp_path, *, tsc="tsc finished", svelte="svelte-check found 0 errors"):
    files = {
        "app/package.json": '{"devDependencies":{"svelte-check":"1"}}',
        "app/tsconfig.json": "{}",
        "app/node_modules/.bin/tsc": "",
        "app/node_modules/.bin/svelte-check": "",
        "app/node_modules/eslint/bin/eslint.js": "",
        "app/src/a.ts": "export {};\n",
        "app/src/B.svelte": "<p>b</p>\n",
        "tsc.txt": tsc,
        "svelte.txt": svelte,
        "scripts/heavy_slot.py": "import sys\nprint(open('svelte.txt' if 'svelte-check' in sys.argv[-1] else 'tsc.txt').read())\n",
        "bin/pnpm": "#!/bin/sh\nexit 0\n",
    }
    for name, text in files.items():
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text(text)
    (tmp_path / "bin/pnpm").chmod(0o755)
    shutil.copyfile(REPO_ROOT / "scripts/lint_changed.sh", tmp_path / "scripts/lint_changed.sh")
    subprocess.run(["git", "init", "--quiet", str(tmp_path)], check=True)
    subprocess.run(["git", "add", "app/src"], cwd=tmp_path, check=True)
    return subprocess.run(
        ["bash", "scripts/lint_changed.sh", "full_repo", "--ts", "--svelte",
         "--path", "app/src/a.ts", "--path", "app/src/B.svelte"],
        cwd=tmp_path, capture_output=True, text=True, check=False,
        env={**os.environ, "PATH": f"{tmp_path}/bin:{os.environ['PATH']}"},
    )


def test_finished_checks_without_errors_in_the_changed_files_pass(tmp_path):
    result = lint(tmp_path, tsc=f"{PADDING}\ntsc finished")
    assert result.returncode == 0, result.stdout + result.stderr
    assert "TypeScript: ok app" in result.stdout
    assert "Svelte: ok app" in result.stdout


@pytest.mark.parametrize("which", ["tsc", "svelte"])
def test_an_error_in_a_changed_file_fails_even_before_hundreds_of_old_ones(tmp_path, which):
    text = {"tsc": f"src/a.ts(1,1): error TS2: new\n{PADDING}\ntsc finished",
            "svelte": f"src/B.svelte:1:1\nError: new\n{PADDING}\nsvelte-check found 601 errors"}[which]
    result = lint(tmp_path, **{which: text})
    assert result.returncode == 1, result.stdout + result.stderr
    assert "(changed files only)" in result.stderr


def test_a_check_that_did_not_finish_says_so(tmp_path):
    result = lint(tmp_path, tsc="installing packages")
    assert "TypeScript: NOT RUN for app" in result.stderr
    assert "TypeScript: ok" not in result.stdout
