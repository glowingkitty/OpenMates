#!/usr/bin/env python3
"""UI approval gate: no new or restyled UI without the owner's approval (owner rule, 6 Dec 2026).

Purpose: agents kept inventing UI the owner never approved (a separate "file
folder" container in the agentic coding recordings, although the existing
Projects file/folder embed preview had to be reused). A commit that adds a new
UI component (Svelte component, SwiftUI view) or changes how an existing one
looks must carry the owner's approval, given after he reviewed the change on a
`/dev/preview/compare/<slug>` before/after page.

Design (the simplest robust one):
- Proposals are free. Everything under a `ui-proposals/` folder, the
  `/dev/preview` routes, `*.preview.ts` fixtures, tests and the Apple
  DevPreview host is exempt, so an agent can deploy a proposal to dev for review
  without approval. Product code must never import `ui-proposals/`.
- Product UI needs a commit trailer `UI-Approved: <receipt>`: the receipt of the
  owner's connector message that approved the proposal. `sessions.py deploy`
  verifies it live with `owner_message.py verify` (VERIFIED for this chat), so a
  made-up receipt cannot pass. `UI-Approval-Preview: /dev/preview/compare/<slug>`
  records which proposal was approved (written by `scripts/ui_approval.py`).
- `UI-Look-Unchanged: <reason>` is the only waiver: a pure refactor whose
  rendered result is pixel-identical (renamed class, moved rule). Using it for a
  visible change breaks the owner's rule.
- GitHub CI (`ui-approval-guard.yml`) re-checks every pushed commit since
  ACTIVE_FROM for a well-formed trailer; receipts expire after 48 hours, so only
  the deploy can verify them.

What counts as a look change: a new `.svelte` file or SwiftUI view file; a
changed `<style>` block or inline `style=` / `style:` in a `.svelte` file; any
change to a frontend `.css` file; changed SwiftUI visual modifier lines
(`.padding(`, `.font(`, `.foregroundStyle(`, `Color(` ...).

Architecture: docs/architecture/frontend/ui-approval.md.
Tests: scripts/tests/test_ui_approval_guard.py.
CLI:
  ui_approval_guard.py worktree --root DIR --base SHA --message-file FILE PATH...
  ui_approval_guard.py range BEFORE AFTER      (CI: every commit in the range)
"""
from __future__ import annotations

import argparse
import re
import subprocess
import sys
from collections import Counter
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

ACTIVE_FROM = datetime(2026, 12, 6, 0, 0, tzinfo=timezone.utc)
# Owner rule (6 Dec 2026, 12:12): an approved UI change is written into its Specification in the
# same commit. Commits from this moment on need a specification.yml/examples.yml change with it.
SPEC_REQUIRED_FROM = datetime(2026, 12, 6, 12, 0, tzinfo=timezone.utc)
PROPOSALS_DIR = "frontend/packages/ui/src/components/ui-proposals/"
COMPARE_ROUTE = "/dev/preview/compare/"

APPROVED_RE = re.compile(r"^UI-Approved:\s*([0-9a-f]{12,64})\s*$", re.IGNORECASE | re.MULTILINE)
PREVIEW_RE = re.compile(r"^UI-Approval-Preview:\s*(/dev/preview/compare/[A-Za-z0-9_-]+)\s*$", re.MULTILINE)
UNCHANGED_RE = re.compile(r"^UI-Look-Unchanged:\s*(.+?)\s*$", re.IGNORECASE | re.MULTILINE)
MIN_WAIVER_REASON = 20

EXEMPT_PARTS = (
    "/ui-proposals/",
    "/routes/dev/",
    "/tests/",
    "/__tests__/",
    "/generated/",
    "apple/OpenMates/Sources/DevPreview/",
    "apple/OpenMatesTests/",
    "apple/OpenMatesUITests/",
)
SWIFT_VIEW_RE = re.compile(r"(:\s*(some\s+)?View\b)|(\bsome\s+View\b)")
SWIFT_VISUAL_RE = re.compile(
    r"\.(padding|font|fontWeight|foregroundStyle|foregroundColor|background|frame|cornerRadius|clipShape|"
    r"shadow|opacity|overlay|border|tint|lineSpacing|offset|scaleEffect|blur|stroke|fill|"
    r"listRowBackground|containerShape|glassEffect|buttonStyle|labelStyle|symbolRenderingMode|imageScale)\("
    r"|\bColor\(|\bRoundedRectangle\(|\bCapsule\(|\bLinearGradient\(|\bFont\.|\bspacing:\s*\d"
)
STYLE_BLOCK_RE = re.compile(r"<style\b[^>]*>(.*?)</style>", re.DOTALL | re.IGNORECASE)
INLINE_STYLE_RE = re.compile(r"\bstyle(:[\w-]+)?\s*=")
PROPOSAL_IMPORT_RE = re.compile(r"ui-proposals/")


@dataclass(frozen=True)
class Finding:
    """One product UI change that needs the owner's approval."""

    path: str
    kind: str  # new-component | style-change | proposal-import

    def describe(self) -> str:
        labels = {
            "new-component": "adds a new UI component",
            "style-change": "changes how a component looks",
            "proposal-import": "imports a ui-proposals/ file into product code",
        }
        return f"{self.path}: {labels[self.kind]}"


def is_exempt(path: str) -> bool:
    """Proposal sandbox, preview routes, fixtures and tests never need approval."""
    probe = "/" + path
    return path.endswith(".preview.ts") or any(part in probe or path.startswith(part) for part in EXEMPT_PARTS)


def _is_web_ui(path: str) -> bool:
    return path.startswith("frontend/") and path.endswith((".svelte", ".css"))


def _is_apple_ui(path: str) -> bool:
    return path.startswith("apple/") and path.endswith(".swift")


def _style_blocks(text: str) -> list[str]:
    return [block.strip() for block in STYLE_BLOCK_RE.findall(text)]


def _inline_style_lines(text: str) -> Counter[str]:
    return Counter(line.strip() for line in text.splitlines() if INLINE_STYLE_RE.search(line))


def _swift_visual_lines(text: str) -> Counter[str]:
    return Counter(line.strip() for line in text.splitlines() if SWIFT_VISUAL_RE.search(line))


def classify(path: str, old: str | None, new: str | None) -> list[Finding]:
    """Findings for one file given its old and new text (None = absent)."""
    if new is None:
        return []  # deletions never add or restyle UI
    findings: list[Finding] = []
    if not is_exempt(path) and path.endswith((".svelte", ".ts", ".swift")) and PROPOSAL_IMPORT_RE.search(new):
        if old is None or len(PROPOSAL_IMPORT_RE.findall(new)) > len(PROPOSAL_IMPORT_RE.findall(old)):
            findings.append(Finding(path, "proposal-import"))
    if is_exempt(path):
        return findings
    if _is_web_ui(path):
        if path.endswith(".css"):
            if old != new:
                findings.append(Finding(path, "new-component" if old is None else "style-change"))
        elif old is None:
            findings.append(Finding(path, "new-component"))
        elif _style_blocks(old) != _style_blocks(new) or _inline_style_lines(old) != _inline_style_lines(new):
            findings.append(Finding(path, "style-change"))
    elif _is_apple_ui(path):
        if old is None:
            if SWIFT_VIEW_RE.search(new):
                findings.append(Finding(path, "new-component"))
        elif _swift_visual_lines(old) != _swift_visual_lines(new):
            findings.append(Finding(path, "style-change"))
    return findings


@dataclass(frozen=True)
class Markers:
    receipts: tuple[str, ...]
    previews: tuple[str, ...]
    waiver: str | None


def parse_markers(message: str) -> Markers:
    waiver = UNCHANGED_RE.search(message)
    return Markers(
        receipts=tuple(APPROVED_RE.findall(message)),
        previews=tuple(PREVIEW_RE.findall(message)),
        waiver=waiver.group(1) if waiver else None,
    )


def is_specification_update(path: str) -> bool:
    """A Specification bundle file (not generated output) changed in the commit."""
    return (
        path.startswith("specifications/")
        and not path.startswith("specifications/generated/")
        and path.endswith((".yml", ".yaml"))
    )


def evaluate(findings: list[Finding], message: str, changed_paths: list[str] | None = None) -> list[str]:
    """Errors for a commit message given its findings; empty when it may ship.

    With `changed_paths`, an approved look change must also update its Specification
    (owner rule 6 Dec 2026: every approved UI change is written into its spec).
    """
    if not findings:
        return []
    errors: list[str] = []
    imports = [f for f in findings if f.kind == "proposal-import"]
    if imports:
        errors.append(
            "product code must never import a ui-proposals/ file; apply the approved change to the real "
            "component instead: " + ", ".join(f.path for f in imports)
        )
    look = [f for f in findings if f.kind != "proposal-import"]
    if not look:
        return errors
    markers = parse_markers(message)
    if markers.receipts:
        if changed_paths is not None and not any(is_specification_update(p) for p in changed_paths):
            errors.append(
                "an approved UI change must be written into its Specification in the same commit "
                "(specifications/<area>/<name>/specification.yml or examples.yml; no owner approval of "
                "the Specification text is needed): " + ", ".join(f.path for f in look)
            )
        return errors
    if markers.waiver and len(markers.waiver) >= MIN_WAIVER_REASON:
        if any(f.kind == "new-component" for f in look):
            errors.append("UI-Look-Unchanged cannot waive a new UI component; it needs UI-Approved.")
        return errors
    errors.append(
        "UI change without the owner's approval:\n  "
        + "\n  ".join(f.describe() for f in look)
        + "\nPut the change on /dev/preview first (a proposal under "
        + PROPOSALS_DIR
        + "<slug>/, reusing existing components), ask Marco with "
        "`python3 scripts/ui_approval.py request --slug <slug> --summary \"...\"`, and deploy the product "
        "change only after his approval with the flags `ui_approval.py trailers` prints "
        "(UI-Approved: <receipt>). A pixel-identical refactor may instead carry "
        "`UI-Look-Unchanged: <reason of at least 20 characters>`. See docs/architecture/frontend/ui-approval.md."
    )
    return errors


# ---------------------------------------------------------------------------
# Git helpers


def _git(args: list[str], cwd: Path) -> tuple[int, str]:
    proc = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, check=False)
    return proc.returncode, proc.stdout


def _show(cwd: Path, rev: str, path: str) -> str | None:
    rc, out = _git(["show", f"{rev}:{path}"], cwd)
    return out if rc == 0 else None


def worktree_findings(root: Path, base: str, paths: list[str]) -> list[Finding]:
    """Findings for the deploy candidate: base commit vs the files in the worktree."""
    findings: list[Finding] = []
    for path in paths:
        if not (_is_web_ui(path) or _is_apple_ui(path) or path.endswith(".ts")):
            continue
        file = root / path
        new = file.read_text(encoding="utf-8", errors="replace") if file.is_file() else None
        findings.extend(classify(path, _show(root, base, path), new))
    return findings


def commit_paths(root: Path, commit: str) -> list[str]:
    rc, out = _git(["diff-tree", "--no-commit-id", "-r", "--name-only", "-m", "--first-parent", commit], root)
    if rc != 0:
        raise RuntimeError(f"cannot list files of {commit}")
    return sorted(set(out.split()))


def commit_findings(root: Path, commit: str) -> list[Finding]:
    findings: list[Finding] = []
    for path in commit_paths(root, commit):
        if not (_is_web_ui(path) or _is_apple_ui(path) or path.endswith(".ts")):
            continue
        findings.extend(classify(path, _show(root, f"{commit}^", path), _show(root, commit, path)))
    return findings


def check_range(root: Path, before: str, after: str) -> list[str]:
    """Errors for every non-merge commit in before..after committed since ACTIVE_FROM."""
    spec = after if not before or set(before) == {"0"} else f"{before}..{after}"
    rc, out = _git(["rev-list", "--no-merges", "--format=%H %ct", spec], root)
    if rc != 0:
        raise RuntimeError(f"cannot list commits of {spec}")
    errors: list[str] = []
    for line in out.splitlines():
        if line.startswith("commit "):
            continue
        sha, _, stamp = line.partition(" ")
        committed = datetime.fromtimestamp(int(stamp), tz=timezone.utc)
        if committed < ACTIVE_FROM:
            continue
        _, message = _git(["log", "-1", "--format=%B", sha], root)
        paths = commit_paths(root, sha) if committed >= SPEC_REQUIRED_FROM else None
        for error in evaluate(commit_findings(root, sha), message, paths):
            errors.append(f"{sha[:10]}: {error}")
    return errors


def verify_receipts(message: str, verify) -> list[str]:
    """Errors for UI-Approved receipts that the owner connector does not confirm."""
    errors = []
    for receipt in parse_markers(message).receipts:
        ok, detail = verify(receipt)
        if not ok:
            errors.append(f"UI-Approved receipt {receipt} is not a VERIFIED owner message for this chat: {detail}")
    return errors


def owner_verify(receipt: str) -> tuple[bool, str]:
    """Ask scripts/owner_message.py whether a receipt is the owner's message to this chat."""
    script = Path(__file__).resolve().parent / "owner_message.py"
    proc = subprocess.run([sys.executable, str(script), "verify", receipt], capture_output=True, text=True, check=False)
    text = (proc.stdout + proc.stderr).strip()
    return proc.returncode == 0 and text.startswith("VERIFIED"), text


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = parser.add_subparsers(dest="cmd", required=True)
    wt = sub.add_parser("worktree", help="check a deploy candidate")
    wt.add_argument("--root", type=Path, default=Path.cwd())
    wt.add_argument("--base", required=True)
    wt.add_argument("--message-file", type=Path, required=True)
    wt.add_argument("--no-verify-receipts", action="store_true", help="format check only (tests)")
    wt.add_argument("paths", nargs="*")
    rg = sub.add_parser("range", help="check every commit of a pushed range (CI)")
    rg.add_argument("before")
    rg.add_argument("after")
    rg.add_argument("--root", type=Path, default=Path.cwd())
    args = parser.parse_args(argv)
    if args.cmd == "worktree":
        message = args.message_file.read_text(encoding="utf-8")
        findings = worktree_findings(args.root, args.base, args.paths)
        errors = evaluate(findings, message, args.paths)
        if findings and not errors and not args.no_verify_receipts:
            errors = verify_receipts(message, owner_verify)
    else:
        errors = check_range(args.root, args.before, args.after)
    for error in errors:
        print(f"UI approval guard: {error}", file=sys.stderr)
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
