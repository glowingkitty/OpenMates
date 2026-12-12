#!/usr/bin/env python3
"""Ask Marco to approve a UI proposal on /dev/preview, then ship it with his receipt.

Owner rule (6 Dec 2026): no new UI component and no changed look (web or Apple)
reaches the product before Marco approved it on a /dev/preview before/after page
with realistic data. Reuse existing components first; a new container type is
itself a proposal. Rule and flow: docs/architecture/frontend/ui-approval.md.
Gate: scripts/ui_approval_guard.py (sessions.py deploy and GitHub CI).

  ui_approval.py url --slug <slug>
      The review link: https://app.dev.openmates.org/dev/preview/compare/<slug>
  ui_approval.py request --slug <slug> --summary "<what changes>" --attach <before-after.png>
                         [--apple-screenshot <simulator.png>]... [--dry-run]
      Checks the proposal is deployed to dev, sends Marco ONE ask push with the
      link and the screenshots, and registers a waiter so the chat is reopened
      when he answers through the connector.
  ui_approval.py trailers --slug <slug> --receipt <receipt>
      Verifies the receipt of Marco's approving connector message and prints the
      `sessions.py deploy` flags that carry the approval into the commit.
"""
from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PROPOSALS_DIR = "frontend/packages/ui/src/components/ui-proposals"
DEV_ORIGIN = "https://app.dev.openmates.org"
SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{2,63}$")


def compare_path(slug: str) -> str:
    return f"/dev/preview/compare/{slug}"


def compare_url(slug: str) -> str:
    return DEV_ORIGIN + compare_path(slug)


def check_slug(slug: str) -> None:
    if not SLUG_RE.fullmatch(slug):
        raise SystemExit(f"ui_approval: slug must be kebab-case (a-z, 0-9, -): {slug!r}")


def proposal_on_dev(slug: str, root: Path = ROOT) -> bool:
    """True when origin/dev already holds the proposal manifest, so the link works for Marco."""
    subprocess.run(["git", "fetch", "--quiet", "origin", "dev"], cwd=root, check=False, capture_output=True)
    proc = subprocess.run(
        ["git", "cat-file", "-e", f"origin/dev:{PROPOSALS_DIR}/{slug}/proposal.ts"],
        cwd=root, check=False, capture_output=True,
    )
    return proc.returncode == 0


def request_command(args: argparse.Namespace) -> list[str]:
    """The agent_question.py ask call for one approval request."""
    url = compare_url(args.slug)
    # agent_question needs one question that ends in a question mark.
    summary = args.summary.strip().rstrip("?.! ")
    question = f"Approve this UI change: {summary}?"
    details = (
        f"Before/after with realistic data: {url}\n"
        "Reply through the connector with approve, or with what to change. "
        "Nothing of this reaches the product before your approval (UI approval rule)."
    )
    if getattr(args, "extra", ""):
        # A related decision asked in the same push (owner: one question, not one per step).
        details += "\n\n" + args.extra.strip()
    cmd = [sys.executable, str(ROOT / "scripts/agent_question.py"), "ask", "--question", question,
           "--recommendation", "approve if it matches your intent", "--details", details]
    for path in [*args.attach, *args.apple_screenshot]:
        cmd += ["--attach", path]
    if args.dry_run:
        cmd.append("--dry-run")
    return cmd


def trailer_flags(slug: str, receipt: str) -> list[str]:
    return ["--trailer", f"UI-Approved: {receipt}", "--trailer", f"UI-Approval-Preview: {compare_path(slug)}"]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = parser.add_subparsers(dest="cmd", required=True)
    url = sub.add_parser("url")
    url.add_argument("--slug", required=True)
    req = sub.add_parser("request")
    req.add_argument("--slug", required=True)
    req.add_argument("--summary", required=True, help="what changes, a few words")
    req.add_argument("--attach", action="append", default=[], help="screenshot of the compare page (repeatable)")
    req.add_argument("--apple-screenshot", action="append", default=[], help="simulator screenshot of the Apple version")
    req.add_argument("--extra", default="", help="a related decision for the same push, shown below the link")
    req.add_argument("--dry-run", action="store_true")
    req.add_argument("--skip-dev-check", action="store_true", help="tests only")
    tr = sub.add_parser("trailers")
    tr.add_argument("--slug", required=True)
    tr.add_argument("--receipt", required=True)
    args = parser.parse_args(argv)
    check_slug(args.slug)

    if args.cmd == "url":
        print(compare_url(args.slug))
        return 0
    if args.cmd == "request":
        if not args.attach and not args.apple_screenshot:
            raise SystemExit("ui_approval: attach a screenshot of the before/after page (--attach)")
        if not args.skip_dev_check and not proposal_on_dev(args.slug):
            raise SystemExit(
                f"ui_approval: {PROPOSALS_DIR}/{args.slug}/proposal.ts is not on origin/dev yet; deploy the proposal "
                "first (proposal files need no approval), then request."
            )
        rc = subprocess.run(request_command(args), cwd=ROOT, check=False).returncode
        if rc != 0 or args.dry_run:
            return rc
        subprocess.run(
            [sys.executable, str(ROOT / "scripts/claude_chat_waiters.py"), "add", "--on",
             f"Marco's approval of UI proposal {args.slug} ({compare_path(args.slug)})"],
            cwd=ROOT, check=False,
        )
        print(f"Asked Marco to review {compare_url(args.slug)}. Park or wait; ship nothing of it before his answer.")
        return 0
    # trailers
    sys.path.insert(0, str(ROOT / "scripts"))
    import ui_approval_guard  # noqa: E402  (scripts/ is not a package)

    ok, detail = ui_approval_guard.owner_verify(args.receipt)
    if not ok:
        raise SystemExit(f"ui_approval: receipt {args.receipt} is not VERIFIED for this chat: {detail}")
    print(detail)
    print("Check that the text above approves this proposal, then deploy the product change with:")
    print(" ".join(f'"{flag}"' if " " in flag else flag for flag in trailer_flags(args.slug, args.receipt)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
