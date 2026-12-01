#!/usr/bin/env python3
"""Bundle only the web i18n keys the watchOS app uses into OpenMatesWatch.app/i18n.

App Store Connect rejects a Watch app whose thinned variant exceeds 75 MB (ITMS 90389,
iOS build 101). The full generated web locales are about 23 MB across 21 languages,
while the Watch reads a small subset through `WatchLocalization.text(...)`.

Selection, recomputed on every build from the Watch target's own Swift sources
(the `OpenMatesWatch` target in apple/project.yml), so no hand-kept key list drifts:
- a string literal that is a full key (`"chat.new_chat"`) keeps that key;
- a literal with an interpolation or a trailing dot (`"embeds.\\(type).title"`,
  `"artifact_history." + key`) keeps the subtree of its static dotted prefix,
  unless it is only an argument to dropFirst/hasPrefix-style trimming;
- SERVER_NAMESPACES stay whole: the server sends translation keys from them
  (for example memory category `name_translation_key` values).
Output is minified JSON with the same nesting, at i18n/<locale>.json, which is the
first location `WatchLocalization.loadBundledJSON` looks in.

Runs as the Watch target's "Bundle Watch locales" build phase (stdlib only, Python 3.9+,
Xcode's `python3`). `--report` prints sizes without writing.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

APPLE_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = APPLE_DIR.parent
DEFAULT_PROJECT = APPLE_DIR / "project.yml"
DEFAULT_LOCALES = REPO_ROOT / "frontend/packages/ui/src/i18n/locales"
TARGET = "OpenMatesWatch"
SERVER_NAMESPACES = ("apps", "app_skills", "workflows")
STRING_LITERAL = re.compile(r'"((?:[^"\\\n]|\\.)*)"')
KEY_SEGMENT = re.compile(r"^[A-Za-z0-9_-]+$")
# A prefix literal passed to these only trims or tests a key; it builds none.
STRING_MANIPULATION = re.compile(r"(?:dropFirst|dropLast|hasPrefix|hasSuffix|removingPrefix)\(\s*$")


def watch_source_paths(project: Path) -> list[Path]:
    """Swift files of the OpenMatesWatch target, read from its `sources:` list."""
    lines = project.read_text(encoding="utf-8").splitlines()
    try:
        start = next(i for i, line in enumerate(lines)
                     if line.rstrip() == f"  {TARGET}:" and i + 1 < len(lines)
                     and lines[i + 1].strip() == "type: application")
    except StopIteration:
        raise SystemExit(f"bundle_watch_locales: target {TARGET} not found in {project}") from None
    paths: list[Path] = []
    for line in lines[start + 1:]:
        if re.match(r"^  \S", line):
            break
        match = re.match(r"^\s+- path: (.+?)\s*$", line)
        if not match:
            continue
        path = (project.parent / match.group(1).strip("'\"")).resolve()
        if path.is_dir():
            paths.extend(sorted(path.rglob("*.swift")))
        elif path.suffix == ".swift" and path.is_file():
            paths.append(path)
    if not paths:
        raise SystemExit(f"bundle_watch_locales: no Swift sources found for {TARGET}")
    return paths


def referenced_paths(sources: list[Path], namespaces: set[str]) -> set[tuple[str, ...]]:
    """Dotted key paths (exact keys or subtree prefixes) the sources can resolve."""
    selected = {(name,) for name in SERVER_NAMESPACES if name in namespaces}
    for source in sources:
        text = source.read_text(encoding="utf-8")
        for match in STRING_LITERAL.finditer(text):
            literal = match.group(1)
            if STRING_MANIPULATION.search(text, max(0, match.start() - 40), match.start()):
                continue
            static = literal.split("\\(", 1)[0]
            dynamic = static != literal or static.endswith(".")
            parts = static.split(".")
            if dynamic:
                parts = parts[:-1]  # the last segment is incomplete or empty
            elif len(parts) < 2:
                continue
            if not parts or parts[0] not in namespaces or not all(KEY_SEGMENT.match(p) for p in parts):
                continue
            selected.add(tuple(parts))
    return selected


def prune(locale: dict, selected: set[tuple[str, ...]]) -> dict:
    """Copy each selected path (leaf or subtree) from locale, keeping the nesting."""
    result: dict = {}
    for path in sorted(selected):
        node = locale
        for part in path:
            if not isinstance(node, dict) or part not in node:
                break
            node = node[part]
        else:
            target = result
            for part in path[:-1]:
                target = target.setdefault(part, {})
                if not isinstance(target, dict):
                    break
            else:
                target[path[-1]] = node
    return result


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--project", type=Path, default=DEFAULT_PROJECT)
    parser.add_argument("--locales", type=Path, default=DEFAULT_LOCALES)
    parser.add_argument("--output", type=Path, help="Directory to write <locale>.json into (the app's i18n folder)")
    parser.add_argument("--report", action="store_true", help="Print sizes only")
    args = parser.parse_args(argv)
    if not args.report and args.output is None:
        parser.error("--output is required unless --report is given")

    locale_files = sorted(args.locales.glob("*.json"))
    if not any(path.stem == "en" for path in locale_files):
        raise SystemExit(f"bundle_watch_locales: en.json missing in {args.locales}")
    english = json.loads((args.locales / "en.json").read_text(encoding="utf-8"))
    selected = referenced_paths(watch_source_paths(args.project), set(english))

    writing = args.output is not None and not args.report
    if writing:
        args.output.mkdir(parents=True, exist_ok=True)
        for stale in args.output.glob("*.json"):
            if stale.stem not in {path.stem for path in locale_files}:
                stale.unlink()
    full_total = pruned_total = 0
    for path in locale_files:
        raw = path.read_bytes()
        pruned = json.dumps(prune(json.loads(raw), selected), ensure_ascii=False, separators=(",", ":"),
                            sort_keys=True).encode("utf-8")
        full_total += len(raw)
        pruned_total += len(pruned)
        if writing:
            (args.output / path.name).write_bytes(pruned)
    print(f"watch_locales=bundled locales={len(locale_files)} key_paths={len(selected)} "
          f"source_bytes={full_total} bundled_bytes={pruned_total}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
