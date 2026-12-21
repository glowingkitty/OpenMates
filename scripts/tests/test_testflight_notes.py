# contract-test-file: tooling
"""Tests for the TestFlight notes: since-last-build, dedup, worth testing, limit."""
from __future__ import annotations

import subprocess
import sys
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import testflight_notes as t  # noqa: E402

TODAY = date(2026, 12, 19)


def e(day, kind, text):
    return {"date": day, "kind": kind, "text": text}


# contract-test: tooling
def test_empty_build_says_small_fixes():
    text, shown = t.build_notes([], set(), TODAY)
    assert text == "New in this build\nSmall fixes and improvements" and shown == []


def test_only_changes_since_last_build_are_listed_and_grouped():
    entries = [e("2026-12-10", "new", "Old thing."), e("2026-12-18", "fixed", "Chat list loads faster."),
               e("2026-12-19", "new", "Share sheet.")]
    text, shown = t.build_notes(entries, {t.key_of("Old thing.")}, TODAY)
    top = text.split("Worth testing")[0]
    assert "Old thing" not in top
    assert top.index("New\n- Share sheet.") < top.index("Fixed\n- Chat list loads faster.")
    assert len(shown) == 2


def test_dedup_ignores_case_punctuation_and_prefers_new():
    entries = [e("2026-12-18", "fixed", "Dark mode works."), e("2026-12-19", "new", "dark mode works!"),
               e("2026-12-19", "new", "Dark mode works.")]
    _, shown = t.build_notes(entries, set(), TODAY)
    assert len(shown) == 1 and shown[0]["kind"] == "new"


def test_worth_testing_is_new_last_14_days_newest_first_max_five_without_repeats():
    entries = [e("2026-12-01", "new", "Too old.")] + [e(f"2026-12-{10 + i:02d}", "new", f"Feature {i}.") for i in range(8)]
    entries.append(e("2026-12-18", "fixed", "A fix."))
    text, _ = t.build_notes(entries, set(t.key_of(x["text"]) for x in entries), TODAY)
    worth = text.split("Worth testing\n")[1].splitlines()
    assert worth == [f"- Feature {i}." for i in (7, 6, 5, 4, 3)]
    assert "Too old" not in text and "A fix" not in text


def test_clean_text_removes_hashes_and_jargon_marks():
    assert t.clean_text("Fixed `crash` (commit 4f672c1c5b) ✅") == "Fixed crash."


def test_limit_drops_worth_then_entries():
    entries = [e("2026-12-19", "new", f"Item {i} " + "word " * 40) for i in range(40)]
    text, _ = t.build_notes(entries, set(), TODAY)
    assert len(text) <= t.LIMIT and text.endswith("And more small improvements.")


def test_render_records_listed_so_next_build_has_only_new(tmp_path):
    repo, state = tmp_path / "r", tmp_path / "state.json"
    repo.mkdir()
    run = lambda *a: subprocess.run(["git", "-C", str(repo), *a], check=True, capture_output=True)  # noqa: E731
    run("init", "-q")
    t.add_change(repo, "new", "First feature.", TODAY)
    run("add", "-A")
    run("-c", "user.name=x", "-c", "user.email=x@example.org", "commit", "-qm", "a")
    sha1 = subprocess.run(["git", "-C", str(repo), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    first, keys = t.render_for_build(repo, sha1, state, TODAY)
    assert "Small fixes and improvements" in first  # baseline: history is not dumped
    t.record_listed(state, keys)
    t.add_change(repo, "fixed", "Login button works.", TODAY)
    run("add", "-A")
    run("-c", "user.name=x", "-c", "user.email=x@example.org", "commit", "-qm", "b")
    sha2 = subprocess.run(["git", "-C", str(repo), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    second, keys = t.render_for_build(repo, sha2, state, TODAY)
    assert "Fixed\n- Login button works." in second and "Worth testing\n- First feature." in second
    t.record_listed(state, keys)
    third, _ = t.render_for_build(repo, sha2, state, TODAY)
    assert third.startswith("New in this build\nSmall fixes and improvements")
