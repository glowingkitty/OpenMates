#!/usr/bin/env python3
"""Refuse tests, proofs and benchmarks that target the shared dev server.

Owner rule (5 Dec 2026): every unit and end-to-end test of the web app, CLI,
backend and the Apple simulator suites runs on isolated GitHub CI (or E2B when
CI has no free slot) with its own backend stack and the CI/E2B keys. That
includes proof recordings and benchmarks. Chats that tested against
`*.dev.openmates.org` overwrote each other's deploys and slowed the host.

Only physical-device tests (the owner's cable-connected iPad through
`scripts/mac_testflight_queue.py enqueue-device`) use the dev server; that lane
never passes through this guard. Any other dev-server test, and any deploy to
dev made only to test, needs the owner's explicit permission first: ask with
`scripts/agent_question.py ask`, then prefix the command with
`OPENMATES_DEV_TEST_APPROVAL=<receipt>` of the verified dev-connector answer.
Every approved use is appended to `logs/dev-test-guard/approvals.jsonl`.

`.claude/hooks/bash-guard.sh` runs this for every Bash command, before the
`sessions.py deploy` shortcut. Only parsed invocations are checked: dev URLs in
quoted search strings, docs or `grep` arguments are ignored.

Usage: dev_server_test_guard.py "<command>" [--chat <id>]
Exit 0 allows the command; exit 2 prints a block decision on stderr.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from datetime import UTC, datetime
from pathlib import Path

if str(Path(__file__).resolve().parent) not in sys.path:
    sys.path.insert(0, str(Path(__file__).resolve().parent))

import safe_bash_guard  # noqa: E402 - sibling module; path set up above for direct-file loading

REPO_ROOT = Path(__file__).resolve().parents[1]
APPROVAL_ENV = "OPENMATES_DEV_TEST_APPROVAL"
APPROVAL_LOG = Path("logs/dev-test-guard/approvals.jsonl")
DEV_HOST = re.compile(r"(^|[/.@=:\s])((app|api|www|preview)\.)?dev\.openmates\.org\b", re.IGNORECASE)

# Harnesses written for the deployed dev server with the personal dev test account.
DEV_HARNESS = re.compile(
    r"(_real_test\.py|^benchmark_chat_latency_[a-z_]+\.(cjs|py)|^chat_latency_benchmark\.py"
    r"|^personal_devtest_terminal\.py|^dev_test_account\.py|^verify_[a-z_]+_live\.py)$"
)
DEV_HARNESS_READONLY = {"--help", "-h", "list", "status", "cleanup", "release", "delete", "show"}
DEV_FLAGS = {"--personal-dev-test-account", "--allow-paid-dev-inference", "--against-dev", "--target-dev"}
DEV_ENV = {"OPENMATES_PROOF_REAL_DEV", "OPENMATES_PRIVATE_ACCOUNT_TIMINGS", "E2E_DEV_TEST_BASE_URL"}
# ci_coordinator submit options whose jobs sign in to the dev server with the personal account.
CI_DEV_OPTIONS = {
    "--apple-startup-evidence-recipient",
    "--apple-dev-voice-evidence-recipient",
    "--apple-dev-watch-evidence-recipient",
}
TEST_RUNNERS = {
    "playwright", "vitest", "pytest", "jest", "xcodebuild", "k6", "locust", "artillery",
    "hey", "ab", "wrk", "oha", "lighthouse", "openmates",
}
TEST_SCRIPT = re.compile(
    r"(^|[/_.-])(tests?|spec|e2e|bench|benchmark|proof|record(ing)?|smoke|run_tests|ci_coordinator)"
    r"([/_.-]|$)",
    re.IGNORECASE,
)
INTERPRETERS = {"node", "python", "python3", "bun", "deno", "tsx", "ts-node", "npx", "pnpm", "npm", "yarn",
                "uv", "heavy_slot.py"}
# Deploy titles or messages that say the deploy exists only to test something on dev.
DEPLOY_TO_TEST = re.compile(
    r"\b(deploy(ed|ing)?\s+(only\s+)?(to|for)\s+(test|testing|try|proof|prove|record|benchmark)"
    r"|(only|just)\s+to\s+(test|try|prove|record|benchmark)"
    r"|(to|for)\s+(test|testing|try|prove|record|benchmark)\w*\s+(it\s+)?(on|against)\s+(the\s+)?dev"
    r"|test\s+deploy|temporary\s+deploy|debug\s+deploy|wip\s+deploy)\b",
    re.IGNORECASE,
)

INSTEAD = (
    "Run it on isolated GitHub CI (or E2B when CI is full) with its own backend stack and the CI keys: "
    "python3 scripts/sessions.py ci-source -> python3 scripts/ci_coordinator.py submit --mode "
    "e2e|pytest|vitest|selfhost|apple-unit|apple-ui ... (real inference: a real-inference-*.spec.ts in the "
    "real_inference group; proof videos: --proof-video-profile; E2B: --runner e2b) -> "
    "python3 scripts/ci_coordinator.py wait <id>. Missing a provider key in CI (Anthropic, E2B, Jev, search, ...)? "
    "Copy the dev server's key into CI yourself, never printed: python3 scripts/ci_provider_secret.py sync "
    "--provider <vault name> --name OPENMATES_REAL_<NAME>_API_KEY, then wire it into the isolated stack; never "
    "fall back to dev and never ask Marco for it. Real-inference CI is always on (Anthropic first, Gemini "
    "fallback; small costs pre-approved): never ask about enabling it or its cost. Physical-device tests go only through "
    "scripts/mac_testflight_queue.py enqueue-device against what is already deployed to dev. "
    "If this really needs the dev server, ask Marco first in one sentence why: "
    "python3 scripts/agent_question.py ask --question \"...\" --recommendation \"...\"; with his verified "
    f"answer re-run the command prefixed {APPROVAL_ENV}=<receipt>. Rule: .claude/rules/testing.md "
    "(Dev server is not a test target)."
)


def _assignments(segment: list[str]) -> dict[str, str]:
    """Leading `VAR=value` words, including those after `env`."""
    found: dict[str, str] = {}
    for word in segment:
        if safe_bash_guard.is_assignment(word):
            name, _, value = word.partition("=")
            found[name] = value
        elif safe_bash_guard.basename(word) != "env":
            break
    return found


def _is_test_invocation(executable: str, args: list[str]) -> bool:
    if executable in TEST_RUNNERS or TEST_SCRIPT.search(executable):
        return True
    if executable in INTERPRETERS or executable.endswith(".py") or executable.endswith(".sh"):
        return any(TEST_SCRIPT.search(Path(arg).name) or arg in TEST_RUNNERS
                   or arg in {"test", "e2e", "bench", "benchmark"} for arg in args if not arg.startswith("-"))
    return False


def _script_names(executable: str, args: list[str]) -> list[str]:
    """The executed program, plus the script an interpreter or wrapper runs (not data arguments)."""
    names = [executable]
    if executable in INTERPRETERS or executable.endswith((".py", ".sh")):
        operands = [arg for arg in args if not arg.startswith("-")]
        if "--" in args:  # heavy_slot.py run -- <cmd>: the wrapped program and its script
            operands = [arg for arg in args[args.index("--") + 1:] if not arg.startswith("-")][:2]
        names.extend(Path(arg).name for arg in operands[:2])
    return names


def _option_value(args: list[str], *names: str) -> str:
    for index, arg in enumerate(args):
        for name in names:
            if arg == name and index + 1 < len(args):
                return args[index + 1]
            if arg.startswith(f"{name}="):
                return arg.split("=", 1)[1]
    return ""


def segment_reason(segment: list[str]) -> str | None:
    """Why one parsed invocation targets the dev server for testing, or None."""
    executable, args = safe_bash_guard.unwrap_invocation(segment)
    if not executable:
        return None
    env = _assignments(segment)
    names = _script_names(executable, args)
    if "mac_testflight_queue.py" in names:
        return None  # The physical-device lane: one run at a time against what dev already serves.
    if "sessions.py" in names and "deploy" in args:
        text = " ".join(filter(None, [_option_value(args, "--title"), _option_value(args, "--message", "-m")]))
        if DEPLOY_TO_TEST.search(text):
            return "a deploy to dev whose title or message says it exists only to test"
        return None
    if "ci_coordinator.py" in names and "submit" in args:
        for option in CI_DEV_OPTIONS:
            if any(arg == option or arg.startswith(f"{option}=") for arg in args):
                return f"a CI job ({option}) that signs in to the dev server with the personal dev account"
    for name in names:
        if DEV_HARNESS.search(name):
            if set(args) & DEV_HARNESS_READONLY and not set(args) & DEV_FLAGS:
                return None
            return f"{name} is a harness that runs against the deployed dev server"
    if set(args) & DEV_FLAGS or any(arg.split("=", 1)[0] in DEV_FLAGS for arg in args):
        return "a dev-server test flag (personal dev test account / paid dev inference)"
    if DEV_ENV & set(env):
        return f"{sorted(DEV_ENV & set(env))[0]} marks a proof run against the dev server"
    if _is_test_invocation(executable, args):
        values = list(env.values()) + args
        hit = next((value for value in values if DEV_HOST.search(value)), "")
        if hit:
            return f"a test, proof or benchmark command pointed at the dev server ({hit[:80]})"
    return None


def command_reason(command: str) -> str | None:
    """The first dev-server test reason in a whole Bash command (including nested shells)."""
    pending = [command]
    while pending:
        candidate = pending.pop()
        pending.extend(safe_bash_guard.embedded_shell_commands(candidate))
        for segment in safe_bash_guard.segments(safe_bash_guard.tokenize(candidate)):
            executable, args = safe_bash_guard.unwrap_invocation(segment)
            if executable in safe_bash_guard.SHELL_EXECUTABLES:
                payload = safe_bash_guard.shell_command_payload(args)
                if payload:
                    pending.append(payload)
                continue
            reason = segment_reason(segment)
            if reason:
                return reason
    return None


def approval_receipt(command: str) -> str:
    for segment in safe_bash_guard.segments(safe_bash_guard.tokenize(command)):
        receipt = _assignments(segment).get(APPROVAL_ENV, "")
        if receipt:
            return receipt
        _, args = safe_bash_guard.unwrap_invocation(segment)
        if receipt := _option_value(args, "--owner-receipt"):  # ci_coordinator.py's own receipt option
            return receipt
    return os.environ.get(APPROVAL_ENV, "")


def verify_receipt(receipt: str, chat_id: str) -> tuple[bool, str]:
    """(verified, reason) for an owner dev-connector receipt issued to this chat."""
    import owner_message  # Lazy: only approved runs ask the broker.

    try:
        return owner_message.check(owner_message.ask_broker(receipt), chat_id)
    except (OSError, ValueError) as error:
        return False, f"the dev connector broker could not be asked ({error})"


def log_approval(root: Path, receipt: str, chat_id: str, reason: str, command: str) -> None:
    path = root / APPROVAL_LOG
    path.parent.mkdir(parents=True, exist_ok=True)
    entry = {"at": datetime.now(UTC).isoformat(), "chat": chat_id, "receipt": receipt,
             "reason": reason, "command": command[:500]}
    with path.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(entry) + "\n")


def decide(command: str, chat_id: str, root: Path = REPO_ROOT) -> tuple[bool, str]:
    """(allowed, message). The message is empty when nothing targets dev."""
    reason = command_reason(command)
    if reason is None:
        return True, ""
    receipt = approval_receipt(command)
    if receipt:
        verified, detail = verify_receipt(receipt, chat_id)
        if verified:
            log_approval(root, receipt, chat_id, reason, command)
            return True, f"dev-server test allowed by owner receipt {receipt}"
        return False, (f"BLOCKED: {reason}. The {APPROVAL_ENV} receipt is not the owner's approval for this "
                       f"chat: {detail.splitlines()[0] if detail else 'not verified'}. {INSTEAD}")
    return False, f"BLOCKED: tests do not run against the dev server: {reason}. {INSTEAD}"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("command")
    parser.add_argument("--chat", default=os.environ.get("CLAUDE_CODE_SESSION_ID", ""))
    args = parser.parse_args(argv)
    allowed, message = decide(args.command, args.chat)
    if allowed:
        return 0
    print(json.dumps({"decision": "block", "reason": message}), file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
