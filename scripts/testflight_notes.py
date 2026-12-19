#!/usr/bin/env python3
"""TestFlight "What to Test" text for OpenMates builds.

Layout (owner, 19 Dec 2026, same rules as the other apps on this host):
  New in this build   only changes since the previous uploaded build, deduplicated,
                      grouped New / Fixed; "Small fixes and improvements" when empty
  Worth testing       user-facing features (kind "new") added in the last 14 days,
                      newest first, at most 5

Chats record one short plain sentence per user-visible change with
`python3 scripts/testflight_notes.py add new|fixed "sentence"`; that appends a line
`- YYYY-MM-DD | new|fixed | sentence` to apple/TESTFLIGHT_CHANGES.md (committed with the
change). The Mac queue renders the notes from that file at the build's commit and, after
a successful upload, remembers which sentences were listed, so the next build lists only
what is newer. Versioning (version and build numbers) is untouched.
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
from datetime import date, timedelta
from pathlib import Path

CHANGES_FILE = "apple/TESTFLIGHT_CHANGES.md"
LIMIT = 3900  # App Store Connect allows 4000 characters; keep a margin
MAX_ENTRY = 240
EMPTY_TEXT = "Small fixes and improvements"
WORTH_DAYS = 14
WORTH_MAX = 5
KINDS = {"new": "New", "fixed": "Fixed"}
_LINE = re.compile(r"^\s*-\s*(\d{4}-\d{2}-\d{2})\s*\|\s*(new|fixed)\s*\|\s*(.+?)\s*$", re.I)


def clean_text(raw: str) -> str:
    """One short plain sentence: no backticks, commit hashes, ticks; capped length."""
    t = raw.replace("`", "")
    t = re.sub(r"\(?\b(?:commit\s+)?[0-9a-f]{7,40}\b\)?",
               lambda m: "" if re.search(r"\d", m.group(0)) and re.search(r"[a-f]", m.group(0), re.I) else m.group(0),
               t, flags=re.I)
    t = re.sub(r"[✓✔✅☑]", "", t)
    t = re.sub(r"\s+", " ", t)
    t = re.sub(r"\s+([,.;:])", r"\1", t).strip()
    if len(t) > MAX_ENTRY:
        cut = t[:MAX_ENTRY]
        stop = max(cut.rfind(". "), cut.rfind("; "))
        t = cut[:stop + 1] if stop > 40 else re.sub(r"[,;:]$", "", cut[:cut.rfind(" ")]) + "..."
    if t and t[-1] not in ".!?":
        t += "."
    return t


def key_of(text: str) -> str:
    return re.sub(r"[^\w]+", " ", text.lower()).strip()


def parse_changes(text: str) -> list[dict]:
    out = []
    for line in text.splitlines():
        m = _LINE.match(line)
        if m and (clean := clean_text(m.group(3))):
            out.append({"date": m.group(1), "kind": m.group(2).lower(), "text": clean})
    return out


def dedupe(entries: list[dict], listed: set[str]) -> list[dict]:
    """Drop sentences listed by an earlier build and repeats; a "new" beats a "fixed" twin."""
    by_key: dict[str, dict] = {}
    for e in entries:
        k = key_of(e["text"])
        if not k or k in listed:
            continue
        prev = by_key.get(k)
        if prev is None or (prev["kind"] == "fixed" and e["kind"] == "new"):
            by_key[k] = e
    return list(by_key.values())


def worth_testing(entries: list[dict], shown: list[dict], today: date) -> list[dict]:
    skip = {key_of(e["text"]) for e in shown}
    cutoff = (today - timedelta(days=WORTH_DAYS)).isoformat()
    ordered = sorted(enumerate(entries), key=lambda p: (p[1]["date"], p[0]), reverse=True)
    out, seen = [], set()
    for _, e in ordered:
        k = key_of(e["text"])
        if e["kind"] != "new" or e["date"] < cutoff or not k or k in skip or k in seen:
            continue
        seen.add(k)
        out.append(e)
    return out[:WORTH_MAX]


def _compose(listed: list[dict], worth: list[dict], dropped: bool) -> str:
    groups = []
    for kind, title in KINDS.items():
        lines = [f"- {e['text']}" for e in listed if e["kind"] == kind]
        if lines:
            groups.append(title + "\n" + "\n".join(lines))
    parts = ["New in this build\n" + ("\n\n".join(groups) if groups else EMPTY_TEXT)]
    if worth:
        parts.append("Worth testing\n" + "\n".join(f"- {e['text']}" for e in worth))
    if dropped:
        parts.append("And more small improvements.")
    return "\n\n".join(parts)


def build_notes(entries: list[dict], listed_keys: set[str], today: date, limit: int = LIMIT) -> tuple[str, list[dict]]:
    """Return (notes text, the sentences listed under "New in this build")."""
    fresh = dedupe(entries, listed_keys)
    worth = worth_testing(entries, fresh, today)
    text = _compose(fresh, worth, False)
    while len(text) > limit and worth:
        worth = worth[:-1]
        text = _compose(fresh, worth, False)
    while len(text) > limit and len(fresh) > 1:
        fresh = fresh[:-1]
        text = _compose(fresh, worth, True)
    return text, fresh


def read_changes_at(repo: Path, commit: str) -> list[dict]:
    """Changes file as committed at `commit`; none when the commit or file is unknown."""
    result = subprocess.run(["git", "-C", str(repo), "show", f"{commit}:{CHANGES_FILE}"],
                            capture_output=True, text=True, check=False)
    return parse_changes(result.stdout) if result.returncode == 0 else []


def load_listed(state_file: Path) -> set[str] | None:
    """Keys listed by earlier uploaded builds; None before the first recorded build."""
    if not state_file.is_file():
        return None
    return set(json.loads(state_file.read_text(encoding="utf-8")))


def record_listed(state_file: Path, keys: list[str]) -> None:
    current = load_listed(state_file) or set()
    state_file.write_text(json.dumps(sorted(current | set(keys))), encoding="utf-8")


def render_for_build(repo: Path, commit: str, state_file: Path, today: date | None = None) -> tuple[str, list[str]]:
    """Notes for a build at `commit` plus the keys to record once it is uploaded.

    Before the first recorded build every existing sentence counts as already shipped, so
    the first build says "Small fixes and improvements" instead of dumping the history.
    """
    today = today or date.today()
    entries = read_changes_at(repo, commit)
    listed = load_listed(state_file)
    baseline: set[str] = set()
    if listed is None:
        baseline = listed = {key_of(e["text"]) for e in entries}
    text, shown = build_notes(entries, listed, today)
    return text, sorted(baseline | {key_of(e["text"]) for e in shown})


def add_change(repo: Path, kind: str, sentence: str, today: date | None = None) -> str:
    if kind not in KINDS:
        raise ValueError('kind must be "new" or "fixed"')
    text = clean_text(sentence)
    if not text:
        raise ValueError("empty sentence")
    path = repo / CHANGES_FILE
    header = ("# TestFlight notes: user-visible changes\n\nOne line per change: `- DATE | new|fixed | sentence`. "
              "Plain words, no commit hashes. Added with scripts/testflight_notes.py.\n\n")
    path.parent.mkdir(parents=True, exist_ok=True)
    body = path.read_text(encoding="utf-8") if path.is_file() else header
    path.write_text(body.rstrip("\n") + f"\n- {(today or date.today()).isoformat()} | {kind} | {text}\n", encoding="utf-8")
    return text


def main(argv: list[str]) -> int:
    repo = Path(__file__).resolve().parent.parent
    if len(argv) >= 3 and argv[0] == "add":
        print(add_change(repo, argv[1], " ".join(argv[2:])))
        return 0
    if argv[:1] == ["preview"]:
        text, _ = build_notes(parse_changes((repo / CHANGES_FILE).read_text(encoding="utf-8")), set(), date.today())
        print(text)
        return 0
    print('usage: testflight_notes.py add new|fixed "sentence" | preview', file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
