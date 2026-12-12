"""Tests for scripts/ui_approval_guard.py and scripts/ui_approval.py (owner UI approval rule, 6 Dec 2026)."""
from __future__ import annotations

import argparse
import os
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import ui_approval  # noqa: E402  (scripts/ is on sys.path only after the insert above)
import ui_approval_guard as guard  # noqa: E402  (same)

SVELTE_OLD = '<script>let a = 1;</script>\n<div class="card">{a}</div>\n<style>.card { padding: 8px; }</style>\n'
SVELTE_STYLE = SVELTE_OLD.replace("padding: 8px", "padding: 12px")
SVELTE_LOGIC = SVELTE_OLD.replace("let a = 1", "let a = 2")
SWIFT_OLD = 'struct Card: View {\n  var body: some View {\n    Text("x").padding(8)\n  }\n}\n'
RECEIPT = "c5d2e8af4bbbf83f"
CARD = "frontend/packages/ui/src/components/chats/Card.svelte"


def kinds(path, old, new):
    return [f.kind for f in guard.classify(path, old, new)]


# contract-test: tooling
def test_new_svelte_component_needs_approval():
    assert kinds("frontend/packages/ui/src/components/chats/FolderView.svelte", None, SVELTE_OLD) == ["new-component"]


# contract-test: tooling
def test_style_change_detected_but_logic_change_is_free():
    assert kinds(CARD, SVELTE_OLD, SVELTE_STYLE) == ["style-change"]
    assert kinds(CARD, SVELTE_OLD, SVELTE_LOGIC) == []
    inline = SVELTE_OLD.replace('class="card"', 'class="card" style="color: red"')
    assert kinds(CARD, SVELTE_OLD, inline) == ["style-change"]
    directive = SVELTE_OLD.replace('class="card"', 'class="card" style:color="red"')
    assert kinds(CARD, SVELTE_OLD, directive) == ["style-change"]


# contract-test: tooling
def test_css_change_detected():
    assert kinds("frontend/packages/ui/src/styles/theme.css", "a{}", "a{color:red}") == ["style-change"]


# contract-test: tooling
def test_proposals_previews_tests_and_deletions_are_exempt():
    for path in (
        "frontend/packages/ui/src/components/ui-proposals/folder-card/After.svelte",
        "frontend/apps/web_app/src/routes/dev/preview/compare/CompareView.svelte",
        "frontend/apps/web_app/tests/components/x.svelte",
        "apple/OpenMates/Sources/DevPreview/NewHost.swift",
    ):
        assert kinds(path, None, SVELTE_OLD + SWIFT_OLD) == [], path
    assert kinds(CARD, SVELTE_OLD, None) == []


# contract-test: tooling
def test_product_import_of_a_proposal_is_refused_even_with_approval():
    findings = guard.classify(
        "frontend/packages/ui/src/components/chats/chat.ts", "x", "import A from '../ui-proposals/a/After.svelte'"
    )
    assert [f.kind for f in findings] == ["proposal-import"]
    assert guard.evaluate(findings, f"t\n\nUI-Approved: {RECEIPT}")


# contract-test: tooling
def test_swiftui_new_view_and_modifier_change():
    card = "apple/OpenMates/Sources/Chat/Card.swift"
    assert kinds(card, None, SWIFT_OLD) == ["new-component"]
    assert kinds("apple/OpenMates/Sources/Chat/Model.swift", None, "struct M { let a: Int }") == []
    assert kinds(card, SWIFT_OLD, SWIFT_OLD.replace("padding(8)", "padding(12)")) == ["style-change"]
    assert kinds(card, SWIFT_OLD, SWIFT_OLD.replace("  var body", "  let count = 1\n  var body")) == []


# contract-test: tooling
def test_markers():
    findings = guard.classify(CARD, SVELTE_OLD, SVELTE_STYLE)
    assert guard.evaluate(findings, "fix: card")
    approved = f"fix: card\n\nUI-Approved: {RECEIPT}\nUI-Approval-Preview: /dev/preview/compare/card"
    assert guard.evaluate(findings, approved) == []
    assert guard.evaluate(findings, "fix\n\nUI-Look-Unchanged: renamed the class, same pixels") == []
    assert guard.evaluate(findings, "fix\n\nUI-Look-Unchanged: short")
    assert guard.evaluate(findings, "fix\n\nUI-Approved: not-a-receipt")
    new = guard.classify("frontend/packages/ui/src/components/chats/New.svelte", None, SVELTE_OLD)
    assert guard.evaluate(new, "x\n\nUI-Look-Unchanged: renamed the class, same pixels")
    assert guard.evaluate([], "anything") == []


# contract-test: tooling
def test_approved_ui_change_must_update_its_specification():
    findings = guard.classify(CARD, SVELTE_OLD, SVELTE_STYLE)
    approved = f"fix: card\n\nUI-Approved: {RECEIPT}"
    errors = guard.evaluate(findings, approved, [CARD])
    assert errors and "Specification" in errors[0]
    assert guard.evaluate(findings, approved, [CARD, "specifications/features/card/examples.yml"]) == []
    assert guard.evaluate(findings, approved, [CARD, "specifications/generated/registry.yml"])
    waived = "fix\n\nUI-Look-Unchanged: renamed the class, same pixels"
    assert guard.evaluate(findings, waived, [CARD]) == []


# contract-test: tooling
def test_receipts_are_verified_live():
    message = f"t\n\nUI-Approved: {RECEIPT}"
    assert guard.verify_receipts(message, lambda r: (True, "VERIFIED")) == []
    errors = guard.verify_receipts(message, lambda r: (False, "unknown receipt"))
    assert errors and RECEIPT in errors[0]


def _git(repo: Path, *args: str, date: str | None = None) -> str:
    env = dict(os.environ)
    if date:
        env.update(GIT_COMMITTER_DATE=date, GIT_AUTHOR_DATE=date)
    return subprocess.run(["git", *args], cwd=repo, check=True, capture_output=True, text=True, env=env).stdout.strip()


def _repo(tmp_path: Path) -> Path:
    repo = tmp_path / "repo"
    repo.mkdir()
    _git(repo, "init", "-q")
    _git(repo, "config", "user.email", "t@example.org")
    _git(repo, "config", "user.name", "t")
    card = repo / CARD
    card.parent.mkdir(parents=True)
    card.write_text(SVELTE_OLD)
    _git(repo, "add", ".")
    _git(repo, "commit", "-q", "-m", "base", date="2026-11-01T00:00:00Z")
    return repo


# contract-test: tooling
def test_worktree_and_range_checks(tmp_path):
    repo = _repo(tmp_path)
    base = _git(repo, "rev-parse", "HEAD")
    (repo / CARD).write_text(SVELTE_STYLE)
    assert [f.kind for f in guard.worktree_findings(repo, base, [CARD])] == ["style-change"]
    msg = tmp_path / "msg"
    msg.write_text("fix: card")
    argv = ["worktree", "--root", str(repo), "--base", base, "--message-file", str(msg), "--no-verify-receipts", CARD]
    assert guard.main(argv) == 1
    msg.write_text(f"fix: card\n\nUI-Approved: {RECEIPT}")
    assert guard.main(argv) == 1  # approved, but its Specification is not updated
    spec = "specifications/features/card/specification.yml"
    (repo / spec).parent.mkdir(parents=True)
    (repo / spec).write_text("assertions: []\n")
    assert guard.main([*argv, spec]) == 0
    _git(repo, "add", ".")
    _git(repo, "commit", "-qm", "fix: card", date="2026-12-07T00:00:00Z")
    assert guard.check_range(repo, base, "HEAD")
    _git(repo, "commit", "-q", "--amend", "-m", f"fix: card\n\nUI-Approved: {RECEIPT}", date="2026-12-07T00:00:00Z")
    assert guard.check_range(repo, base, "HEAD") == []


# contract-test: tooling
def test_commits_before_activation_are_not_checked(tmp_path):
    repo = _repo(tmp_path)
    base = _git(repo, "rev-parse", "HEAD")
    (repo / CARD).write_text(SVELTE_STYLE)
    _git(repo, "commit", "-qam", "old", date="2026-12-01T00:00:00Z")
    assert guard.check_range(repo, base, "HEAD") == []


# contract-test: tooling
def test_helper_builds_one_ask_push_with_link_and_trailers():
    args = argparse.Namespace(slug="folder-card", summary="Coding chats reuse the folder card", attach=["a.png"],
                              apple_screenshot=["ios.png"], dry_run=True)
    cmd = ui_approval.request_command(args)
    assert cmd[2] == "ask" and "--dry-run" in cmd
    assert "https://app.dev.openmates.org/dev/preview/compare/folder-card" in cmd[cmd.index("--details") + 1]
    assert cmd.count("--attach") == 2
    flags = ui_approval.trailer_flags("folder-card", RECEIPT)
    assert flags == ["--trailer", f"UI-Approved: {RECEIPT}",
                     "--trailer", "UI-Approval-Preview: /dev/preview/compare/folder-card"]
    markers = guard.parse_markers("\n".join(flags[1::2]))
    assert markers.receipts == (RECEIPT,) and markers.previews == ("/dev/preview/compare/folder-card",)


# contract-test: tooling
def test_helper_adds_a_related_decision_to_the_same_ask():
    args = argparse.Namespace(slug="folder-card", summary="Coding chats reuse the folder card", attach=["a.png"],
                              apple_screenshot=[], dry_run=True, extra="Also: gift codes of 1,500 credits?")
    details = ui_approval.request_command(args)
    details = details[details.index("--details") + 1]
    assert details.index("dev/preview/compare/folder-card") < details.index("gift codes of 1,500 credits")

