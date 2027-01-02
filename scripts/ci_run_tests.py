"""Run an isolated CI batch and retain source-bound, honest test outcomes.

The web server and API are on the GitHub VM. Account setup executes the real
CLI signup and key initialization flow against that API; temporary secrets stay
in a private directory excluded from artifacts. No shared account pool is read.
See docs/plans/isolated-github-tests/plan.yml.
"""

from __future__ import annotations

import json
import base64
import hmac
import re
import ast
import hashlib
import importlib.util
import os
from pathlib import Path
import secrets
import shutil
import socket
import struct
import stat
import tempfile
import subprocess
import sys
import time
import urllib.request
import uuid
from datetime import datetime, timedelta, timezone

from ci_voice_recovery_epoch import (
    AUTHORED_MEDIA_RECOVERY_SPEC,
    VOICE_RECOVERY_SPECS,
    activate_isolated_authored_media_recovery_epoch,
    activate_isolated_voice_recovery_epoch,
)
from ci_real_inference_recovery_epoch import (
    REAL_INFERENCE_RECOVERY_SPECS,
    activate_real_inference_recovery,
)
from ci_web_performance import (
    PERFORMANCE_SPECS,
    collect as collect_web_performance,
    performance_environment,
)
from ci_worker_benchmark import BENCHMARK_CASES
from ci_web_search_diagnostics import capture_scope as web_search_capture_scope

from ci_environment import (
    COMPOSE_PATH,
    PROVIDER_KEY_ALIASES,
    SHARED_DEV_SINK,
    SOURCE,
    browser_account_count,
    browser_account_slots,
    compose,
    require_runner,
    has_team_storage_billing_schema,
    load_data_layer_module,
    scoped_codex_run,
)

try:
    from scripts.ci_pytest_targets import validate_pytest_targets
except ModuleNotFoundError:
    from ci_pytest_targets import validate_pytest_targets

ROOT = Path(SOURCE)
WEB = ROOT / "frontend/apps/web_app"
RESULTS = ROOT / "test-results"
API = "http://localhost:8000"
APP = "http://localhost:5173"
# Real signup endpoint permits five email requests per minute per runner IP.
SIGNUP_INTERVAL_SECONDS = 15
# Real-inference specs pay real multi-turn chats (one focus-mode run spends
# about 1,250 credits), so their accounts start with more; replayed specs keep 1,000.
FIXTURE_CREDITS = 10000 if os.environ.get("OPENMATES_CI_REAL_INFERENCE") == "1" else 1000
_last_signup_started = None
CAPACITY_EPOCH_SPECS = frozenset(
    {
        "storage-capacity-replay.spec.ts",
        "storage-capacity-calibration.spec.ts",
        "storage-message-embed-bundle.spec.ts",
        "storage-capacity-target.spec.ts",
        "storage-capacity-target-smoke.spec.ts",
        "storage-recovery-replay.spec.ts",
        "storage-recovery-canonical-receipts.spec.ts",
        "storage-detached-producer.spec.ts",
        "wiki-learning-flow.spec.ts",
    }
)
CAPACITY_WORKLOAD_SPECS = frozenset(
    {
        "storage-capacity-replay.spec.ts",
        "storage-capacity-calibration.spec.ts",
        "storage-capacity-target.spec.ts",
        "storage-capacity-target-smoke.spec.ts",
    }
)
TARGET_SMOKE_SPEC = "storage-capacity-target-smoke.spec.ts"
RUST_BROWSER_SPEC = "rust-core-browser-session.spec.ts"
RUST_BROWSER_PASSWORD_SPEC = "rust-core-browser-password-entry.spec.ts"
RUST_BROWSER_SPECS = frozenset({RUST_BROWSER_SPEC, RUST_BROWSER_PASSWORD_SPEC})
RUST_PRODUCTION_BROWSER_SPECS = frozenset(
    {
        "rust-core-production-saved-session.spec.ts",
        "rust-core-production-platform.spec.ts",
        "rust-core-production-local-cursor.spec.ts",
        "rust-core-production-saved-paging.spec.ts",
        "rust-core-ordinary-login-retention.spec.ts",
        "rust-core-native-metadata-prototype.spec.ts",
        "rust-core-initial-startup.spec.ts",
        "web-essential-startup-performance.spec.ts",
        "rust-core-first-session.spec.ts",
        "rust-core-native-recovery-port.spec.ts",
        "rust-core-activechat-send.spec.ts",
        "rust-core-new-chat-send.spec.ts",
    }
)
RECOVERY_FAILURE_CASE_TITLE = "SDK reports a Project directory failure after durable epoch-one first Personal admission"
COMPOSITE_RECOVERY_CASE_TITLE = "ten-child composite replays every sealed embed with typed acknowledgements and ordered fullscreen after reload"
VOICE_CLEANUP_CASE_TITLE = "keeps lifecycle-only calls neutral in another tab and removes their empty chat after hangup"
APPROVED_RECOVERY_CASES = frozenset(
    {
        ("cli-recovery-discovery.spec.ts", RECOVERY_FAILURE_CASE_TITLE),
        ("storage-recovery-replay.spec.ts", COMPOSITE_RECOVERY_CASE_TITLE),
        ("voice-call.spec.ts", VOICE_CLEANUP_CASE_TITLE),
        *BENCHMARK_CASES,
        (
            "startup-sync-contract.spec.ts",
            "authenticated startup observes HTTP-cache cold fill and two same-route warm reloads",
        ),
    }
)
ACCOUNTABILITY_SPEC = "storage-accountability-integration.spec.ts"
TEAM_PORTABILITY_SPEC = "storage-team-portability.spec.ts"
ARCHIVE_LIFECYCLE_SPEC = "storage-archive-lifecycle.spec.ts"
MARKER_CHAT_EPOCH_SPECS = frozenset(
    {
        "timeline/cli-starts-beside-open-app.spec.ts",
        "timeline/timeline-task-memory-jobs.spec.ts",
        "cli-rust-request-performance.spec.ts",
        "cli-authored-results.spec.ts",
        "authored-results-flow.spec.ts",
        "stop-new-chat-draft.spec.ts",
        "rust-core-browser-session.spec.ts",
        "rust-core-browser-password-entry.spec.ts",
        "rust-core-production-saved-session.spec.ts",
        "rust-core-production-platform.spec.ts",
        "rust-core-production-local-cursor.spec.ts",
        "rust-core-production-saved-paging.spec.ts",
        "rust-core-ordinary-login-retention.spec.ts",
        "rust-core-native-metadata-prototype.spec.ts",
        "rust-core-initial-startup.spec.ts",
        "web-essential-startup-performance.spec.ts",
        "rust-core-first-session.spec.ts",
        "rust-core-native-recovery-port.spec.ts",
        "rust-core-activechat-send.spec.ts",
        "rust-core-new-chat-send.spec.ts",
        "cli-rust-core-essential.spec.ts",
        # Native CLI sends require recovery epoch one; Project-scoped turns
        # skip the atomic first-Personal path and would read epoch zero.
        "cli-native-project-application-files.spec.ts",
        "chat-first-send-title-and-composer.spec.ts",
        "cli-memory-write.spec.ts",
        "cli-rust-chat-sync-feed.spec.ts",
        "cli-rust-tui-unread.spec.ts",
        "chat-unread-read-position.spec.ts",
        "cli-recovery-fixtures.spec.ts",
        "cli-recovery-discovery.spec.ts",
        "diagram-html-editing.spec.ts",
        # Slides focus replies come from the server-fired Focus continuation, which
        # has no legacy claim; like dev and production they persist through epoch one.
        "slides-focus-template-designer.spec.ts",
        "slides-focus-presentation-planner.spec.ts",
        "maps-discovery-chat.spec.ts",
        "audio-recording-deferred-send.spec.ts",
        "chat-queued-followups-protocol.spec.ts",
        "chat-queued-followups-same-tab.spec.ts",
        "chat-interrupted-followup.spec.ts",
        "workflow-metadata-warmup.spec.ts",
        "connection-resilience.spec.ts",
        "chat-edit-question.spec.ts",
        "chat-saved-followup-admission.spec.ts",
        "chat-reload-followup-send.spec.ts",
        "chat-finished-turn-resend.spec.ts",
        "timeline/timeline-for-you-iphone.spec.ts",
        "timeline/timeline-for-you-laptop.spec.ts",
        "timeline/timeline-buttons-iphone.spec.ts",
        "timeline/timeline-buttons-ipad.spec.ts",
        "timeline/timeline-buttons-laptop.spec.ts",
        "timeline/timeline-dead-presses-iphone.spec.ts",
        "timeline/timeline-dead-presses-ipad.spec.ts",
        "timeline/timeline-dead-presses-laptop.spec.ts",
        "skill-web-search.spec.ts",
        "native-cache-selected-tools.spec.ts",
        "timeline/timeline-next.spec.ts",
        "timeline/timeline-known-people.spec.ts",
        "timeline/timeline-settings.spec.ts",
        "timeline/timeline-settings-leaf.spec.ts",
        "timeline/timeline-incognito.spec.ts",
        "timeline/timeline-projects-calm.spec.ts",
        # Sending, refusals and reloads must be proven the way dev and production admit a turn.
        "timeline/timeline-one-frame.spec.ts",
        "timeline/timeline-reload-after-send.spec.ts",
        "timeline/timeline-refused-question.spec.ts",
        "timeline/timeline-project-many-chats.spec.ts",
        "timeline/timeline-area-e.spec.ts",
        "timeline/timeline-send-visits-chromium.spec.ts",
        "timeline/timeline-send-visits-webkit.spec.ts",
        "timeline/timeline-send-wide.spec.ts",
        "timeline/timeline-result-question.spec.ts",
        "timeline/timeline-version-conflict.spec.ts",
    }
)
BILLING_STORAGE_PROFILES = {
    "billing-storage-legacy.spec.ts": "legacy",
    "billing-storage-logical.spec.ts": "logical",
}


def pinned_node() -> str:
    """The early trusted producer is mandatory; package managers cannot select Node."""
    node = os.environ.get("OPENMATES_CI_NODE", "")
    if not re.fullmatch(r"/tmp/openmates-ci-node-[A-Za-z0-9]+/node", node):
        raise RuntimeError("Trusted Node runtime was not staged")
    return node


def verify_pinned_node_runtime() -> None:
    """Attest actual process.execPath before any disposable account is created."""
    node = pinned_node()
    env = {
        k: v for k, v in os.environ.items() if k not in {"NODE_OPTIONS", "NODE_PATH"}
    }
    result = subprocess.run(
        [node, str(Path(__file__).with_name("ci_stage_node_runtime.mjs")), "verify"],
        env=env,
        capture_output=True,
        text=True,
        timeout=15,
    )
    if result.returncode != 0:
        raise RuntimeError("Trusted Node runtime attestation failed")
    receipt = json.loads(result.stdout)
    if (
        receipt.get("schema_version") != 1
        or receipt.get("producer") != "trusted-node-runtime-v1"
        or not re.fullmatch(r"v24\.\d+\.\d+", receipt.get("node_version", ""))
        or not re.fullmatch(r"[0-9a-f]{64}", receipt.get("sha256", ""))
        or not re.fullmatch(r"[0-9a-f]{64}", receipt.get("producer_sha256", ""))
        or receipt.get("architecture") not in {"x64", "arm64"}
        or not all(
            receipt.get("source", {}).get(key) is True
            for key in (
                "proc_identity",
                "toolcache_supplier",
                "stable",
                "regular_elf",
                "single_link",
                "owner_admitted",
            )
        )
        or not all(
            receipt.get("destination", {}).get(key) is True
            for key in (
                "fresh_inode",
                "private_directory",
                "owner_current",
                "mode_0700",
                "single_link",
                "fsynced",
                "hash_matches",
            )
        )
    ):
        raise RuntimeError("Trusted Node runtime provenance is incomplete")
    (RESULTS / "ci-node-runtime.json").write_text(json.dumps(receipt, indent=2) + "\n")
    os.environ["PATH"] = (
        str(Path(node).parent) + os.pathsep + os.environ.get("PATH", "")
    )
    os.environ["npm_node_execpath"] = node
    os.environ["NODE"] = node


def playwright_command() -> list[str]:
    # Invoke the JS entry directly: pnpm exec can inject package-scoped Node.
    cli = WEB / "node_modules/@playwright/test/cli.js"
    if not cli.is_file() or not cli.resolve().is_relative_to(ROOT.resolve()):
        raise RuntimeError("Workspace Playwright CLI is unavailable")
    return [pinned_node(), str(cli)]


def capacity_selector_environment(name: str) -> dict[str, str]:
    if name not in CAPACITY_EPOCH_SPECS:
        return {}
    return {
        "E2E_STORAGE_CAPACITY": "1",
        "E2E_STORAGE_CAPACITY_TARGET": "1"
        if name == "storage-capacity-target.spec.ts"
        else "0",
        "E2E_STORAGE_CAPACITY_TARGET_SMOKE": "1" if name == TARGET_SMOKE_SPEC else "0",
    }


VITEST_TARGET_ROOTS = {
    "ui": ("frontend", "packages", "ui", "src"),
    "web_app": ("frontend", "apps", "web_app", "src"),
    "openmates-cli": ("frontend", "packages", "openmates-cli", "tests"),
}


def validate_vitest_targets(raw: object, *, root: Path = ROOT) -> dict[str, list[str]]:
    """Admit existing exact unit files in the three trusted frontend packages."""
    if not isinstance(raw, list) or len(raw) > 30:
        raise ValueError("Vitest selection must be a bounded list of exact test paths")
    selected: dict[str, list[str]] = {name: [] for name in VITEST_TARGET_ROOTS}
    for target in raw:
        if not isinstance(target, str) or not target or "\\" in target:
            raise ValueError("Vitest selection contains an invalid test path")
        path = Path(target)
        if path.is_absolute() or any(part in ("", ".", "..") for part in path.parts):
            raise ValueError("Vitest selection contains path traversal")
        group = next(
            (
                name
                for name, prefix in VITEST_TARGET_ROOTS.items()
                if path.parts[: len(prefix)] == prefix and len(path.parts) > len(prefix)
            ),
            None,
        )
        if group is None or not re.fullmatch(r"[A-Za-z0-9_.-]+\.test\.tsx?", path.name):
            raise ValueError("Vitest selection contains an unsupported test kind")
        if group == "openmates-cli" and not path.name.endswith(".test.ts"):
            raise ValueError("Vitest selection contains an unsupported test kind")
        candidate = root / path
        if not candidate.is_file() or not candidate.resolve().is_relative_to(
            root.resolve()
        ):
            raise ValueError(
                "Vitest selection must name an existing repository test file"
            )
        if target not in selected[group]:
            selected[group].append(target)
    return selected


def run_selected_vitest(selection: dict[str, list[str]]) -> list[dict]:
    """Run selected UI/web Vitest files and CLI node:test files in package cwd."""
    results: list[dict] = []
    if selection["ui"] or selection["web_app"]:
        subprocess.run(["pnpm", "exec", "svelte-kit", "sync"], cwd=WEB, check=True)
    for group, directory in (("ui", ROOT / "frontend/packages/ui"), ("web_app", WEB)):
        targets = selection[group]
        if not targets:
            continue
        relative = [
            str(Path(target).relative_to(directory.relative_to(ROOT)))
            for target in targets
        ]
        # Keep a readable collection stack alongside the structured receipt.
        # JSON alone reduces import failures to a message without a module line.
        with (RESULTS / f"ci-unit-{group}-selected.log").open("w") as output:
            result = subprocess.run(
                [
                    "pnpm",
                    "exec",
                    "vitest",
                    "run",
                    *relative,
                    "--reporter=default",
                    "--reporter=json",
                    "--outputFile.json=" + str(RESULTS / f"ci-unit-{group}.json"),
                ],
                cwd=directory,
                stdout=output,
                stderr=subprocess.STDOUT,
                timeout=300,
            )
        results.append(
            {
                "suite": str(directory.relative_to(ROOT)),
                "exit_code": result.returncode,
                "selected_tests": targets,
                "selection_mode": "focused",
            }
        )
    if selection["openmates-cli"]:
        cli = ROOT / "frontend/packages/openmates-cli"
        relative = [
            str(Path(target).relative_to(cli.relative_to(ROOT)))
            for target in selection["openmates-cli"]
        ]
        # The provisioning contract invokes dist/cli.js as a subprocess. Build
        # only the selected CLI package before its node:test files run.
        subprocess.run(["pnpm", "run", "build"], cwd=cli, check=True, timeout=300)
        with (RESULTS / "ci-unit-cli-selected.log").open("w") as output:
            result = subprocess.run(
                [
                    pinned_node(),
                    "--test",
                    "--experimental-strip-types",
                    "--loader",
                    "./tests/loader.mjs",
                    *relative,
                ],
                cwd=cli,
                stdout=output,
                stderr=subprocess.STDOUT,
                timeout=300,
            )
        results.append(
            {
                "suite": "cli-selected",
                "exit_code": result.returncode,
                "selected_tests": selection["openmates-cli"],
                "selection_mode": "focused",
            }
        )
    return results


def configure_proof_dimensions():
    """Use canonical full-frame dimensions, never legacy browser-chrome insets.

    Read only literal dimensions from the trusted harness profile definitions;
    importing the media tool would require unrelated rendering dependencies.
    Playwright uses these same values for viewport and recording size.
    """
    profile = os.environ.get("PLAYWRIGHT_PROOF_VIDEO_PROFILE", "")
    if not profile:
        return None
    if profile not in ("web-phone", "web-laptop"):
        raise ValueError("Unsupported isolated proof profile")
    tree = ast.parse(Path(__file__).with_name("spec_demo.py").read_text())
    assignment = next(
        node
        for node in tree.body
        if isinstance(node, ast.Assign)
        and any(
            isinstance(target, ast.Name) and target.id == "DEVICE_PROFILES"
            for target in node.targets
        )
    )
    definition = next(
        value
        for key, value in zip(assignment.value.keys, assignment.value.values)
        if ast.literal_eval(key) == profile
    )
    dimensions = {
        ast.literal_eval(key): ast.literal_eval(value)
        for key, value in zip(definition.keys, definition.values)
        if ast.literal_eval(key) in ("width", "height")
    }
    if set(dimensions) != {"width", "height"} or any(
        type(value) is not int or value <= 0 for value in dimensions.values()
    ):
        raise ValueError("Invalid canonical proof dimensions")
    for axis, value in dimensions.items():
        os.environ[f"PLAYWRIGHT_VIDEO_{axis.upper()}"] = str(value)
    return dimensions


def reject_inherited_accounts():
    """Cold jobs must provision identities, never inherit a shared account pool."""
    prefixes = (
        "TEST_ACCOUNT",
        "OPENMATES_TEST_ACCOUNT_",
        "E2E_SIGNUP_INVITE_CODE",
        "E2E_SIGNUP_GIFTED_INVITE_CODE",
        "OPENMATES_E2E_GIFT_CARD_CODE",
        "OPENMATES_CLI_SIGNUP_",
    )
    if any(key.startswith(prefixes) for key in os.environ):
        raise RuntimeError(
            "Inherited test credentials are forbidden; provision fresh runner accounts"
        )


def request(url, data=None, token=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    req = urllib.request.Request(
        url,
        data=json.dumps(data).encode() if data is not None else None,
        headers=headers,
    )
    with urllib.request.urlopen(req, timeout=20) as response:
        return json.load(response)


CMS_FIXTURE_BASE = "http://localhost:8055"


def rust_data_layer(profile: dict) -> bool:
    """Whether this stack runs on the Rust data layer with Directus stopped.

    Read from the stack profile, not the step environment: the workflow sets
    CI_DATA_LAYER only for the step that starts the backend. Private-cloud Directus
    runs also carry a data-layer service, but only for the billing workloads; its
    one-shot setup service marks that profile, and Directus keeps serving it.
    """
    services = profile["services"]
    return load_data_layer_module().SERVICE in services and "data-layer-setup" not in services


class FixtureStore:
    """Harness fixture reads and writes against the store this run uses.

    Directus runs use the generated CMS admin identity. Rust data layer runs stop
    Directus, so fixtures go through the data layer with its service tokens (stopgap
    until the Rust replacement of this harness).
    """

    def __init__(self, profile: dict):
        self.profile = profile
        self.rust = rust_data_layer(profile)
        self.cms_token = None if self.rust else cms_admin_token(profile)

    def request(self, path: str, data=None):
        route = (
            load_data_layer_module().fixture_route(self.profile, path, data is not None)
            if self.rust
            else (CMS_FIXTURE_BASE + path, self.cms_token)
        )
        if data is None:
            return request(route[0], token=route[1])
        return request(route[0], data, route[1])


def cms_admin_token(profile: dict) -> str:
    """Authenticate fixture writes using this runner's generated CMS identity."""
    if rust_data_layer(profile):
        raise RuntimeError(
            "This fixture still writes through Directus, which the Rust data layer run "
            "stopped; route it through FixtureStore"
        )
    environment = profile["services"]["api"]["environment"]
    response = request(
        "http://localhost:8055/auth/login",
        {
            "email": environment["DATABASE_ADMIN_EMAIL"],
            "password": environment["DATABASE_ADMIN_PASSWORD"],
            "mode": "json",
        },
    )
    token = response.get("data", {}).get("access_token")
    if not isinstance(token, str) or not token:
        raise RuntimeError("Runner-local CMS did not issue an admin access token")
    identity = request("http://localhost:8055/users/me", token=token)
    if identity.get("data", {}).get("email") != environment["DATABASE_ADMIN_EMAIL"]:
        raise RuntimeError("Runner-local CMS fixture identity mismatch")
    return token


def reserved_account_slot(name: str) -> int:
    """Read the existing candidate account policy without importing its old runner."""
    tree = ast.parse((ROOT / "scripts/run_tests.py").read_text())
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(
            isinstance(target, ast.Name)
            and target.id == "RESERVED_PLAYWRIGHT_ACCOUNTS_BY_SPEC"
            for target in node.targets
        ):
            return int(ast.literal_eval(node.value).get(name, 1))
    raise RuntimeError(
        "Candidate lacks reserved account policy; refusing shared-account fallback"
    )


# Only this controller's freshly minted disposable CLI fixture may be handed to
# the explicit-credential SDK. No HOME/profile discovery or crypto downgrade.
FIXTURE_SESSION_LIMIT = 64 * 1024


def fixture_cookie_map(value):
    return (
        type(value) is dict
        and 0 < len(value) <= 16
        and bool(value.get("auth_refresh_token"))
        and all(
            type(k) is str
            and re.fullmatch(r"[!#$%&'*+\-.^_`|~0-9A-Za-z]+", k)
            and type(v) is str
            and 0 < len(v) <= 8192
            and not any(c in v for c in "\r\n\0")
            for k, v in value.items()
        )
    )


def fixture_file_email_key(session):
    # Do not let old SDK loadSession reach a keyring or machine-ID decrypt path.
    if session.get("emailEncryptionKeyEncrypted") is not None:
        return False
    storage = session.get("emailEncryptionKeyStorage")
    key = session.get("emailEncryptionKeyB64")
    if storage is None:
        return key is None
    if storage != "file" or type(key) is not str:
        return False
    try:
        return len(base64.b64decode(key, validate=True)) == 32
    except (ValueError, TypeError):
        return False


def fresh_fixture_session(account: dict) -> dict:
    require_runner()
    try:
        return _fresh_fixture_session(account)
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        raise RuntimeError("Explicit fresh fixture session is unavailable") from None


def _fresh_fixture_session(account: dict) -> dict:
    root = COMPOSE_PATH.parent
    email = account.get("OPENMATES_TEST_ACCOUNT_EMAIL")
    if type(email) is not str or not email or len(email) > 512:
        raise RuntimeError("Explicit fresh fixture identity is required")
    expected_owner = base64.b64encode(
        hashlib.sha256(email.strip().lower().encode()).digest()
    ).decode()
    state = Path(account.get("OPENMATES_STATE_DIR", ""))
    if (
        not state.is_absolute()
        or state.parent != root
        or not re.fullmatch(r"state-[1-9][0-9]{0,5}-[0-9a-f]{16}", state.name)
        or root.resolve() != root
        or state.resolve() != state
    ):
        raise RuntimeError("Explicit fresh fixture state is required")
    for directory in (root, state):
        info = directory.lstat()
        if (
            not stat.S_ISDIR(info.st_mode)
            or info.st_uid != os.getuid()
            or stat.S_IMODE(info.st_mode) != 0o700
        ):
            raise RuntimeError("Fresh fixture directory ownership is invalid")
    directory = os.open(state, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        owner = os.fstat(directory)
        fd = os.open(
            "session.json",
            os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK,
            dir_fd=directory,
        )
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(stream.fileno())
            if (
                not stat.S_ISREG(info.st_mode)
                or info.st_uid != os.getuid()
                or stat.S_IMODE(info.st_mode) != 0o600
                or info.st_nlink != 1
                or not 0 < info.st_size <= FIXTURE_SESSION_LIMIT
            ):
                raise RuntimeError("Fresh fixture session ownership is invalid")
            raw = stream.read(FIXTURE_SESSION_LIMIT + 1)
            after = os.fstat(stream.fileno())

            def identity(row):
                return (
                    row.st_dev,
                    row.st_ino,
                    row.st_size,
                    row.st_mtime_ns,
                    row.st_ctime_ns,
                )

            if identity(info) != identity(after) or len(raw) != info.st_size:
                raise RuntimeError("Fresh fixture session changed while reading")
        if (owner.st_dev, owner.st_ino) != (state.lstat().st_dev, state.lstat().st_ino):
            raise RuntimeError("Fresh fixture state changed while reading")
    finally:
        os.close(directory)
    try:
        session = json.loads(raw)
        key = base64.b64decode(session.get("masterKeyExportedB64", ""), validate=True)
        valid = (
            type(session) is dict
            and session.get("apiUrl") == API
            and session.get("hashedEmail") == expected_owner
            and session.get("masterKeyStorage") == "file"
            and session.get("masterKeyEncrypted") is None
            and fixture_file_email_key(session)
            and len(key) == 32
            and session.get("activeTeamId") is None
            and all(
                type(session.get(k)) is str and 0 < len(session[k]) <= 512
                for k in ("sessionId", "hashedEmail", "userEmailSalt")
            )
            and type(session.get("createdAt")) is int
            and session["createdAt"] > 0
            and fixture_cookie_map(session.get("cookies"))
        )
    except (ValueError, TypeError, AttributeError):
        valid = False
    if not valid:
        raise RuntimeError(
            "Fresh fixture requires its existing owner-only file session"
        )
    return {
        "state": state,
        "raw": raw,
        "session": session,
        "email": email,
        "directoryIdentity": (owner.st_dev, owner.st_ino),
    }


def persist_fresh_fixture_session(snapshot: dict, update) -> None:
    try:
        _persist_fresh_fixture_session(snapshot, update)
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        raise RuntimeError(
            "Fresh fixture session handoff could not be persisted"
        ) from None


def _persist_fresh_fixture_session(snapshot: dict, update) -> None:
    # Only the caller-owned cookie/ws-token handoff is persisted; original keys,
    # storage policy and identity remain byte-held as values in this same file.
    if (
        type(update) is not dict
        or set(update) != {"cookies", "wsToken"}
        or not fixture_cookie_map(update["cookies"])
        or update["wsToken"] is not None
        and (
            type(update["wsToken"]) is not str
            or not 0 < len(update["wsToken"]) <= 16384
        )
    ):
        raise RuntimeError("Fresh fixture session handoff is invalid")
    current = fresh_fixture_session(
        {
            "OPENMATES_STATE_DIR": str(snapshot["state"]),
            "OPENMATES_TEST_ACCOUNT_EMAIL": snapshot["email"],
        }
    )
    if (
        current["raw"] != snapshot["raw"]
        or current["directoryIdentity"] != snapshot["directoryIdentity"]
    ):
        raise RuntimeError("Fresh fixture session owner changed")
    state = snapshot["state"]
    directory = os.open(state, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    lock = "session.json.write.lock"  # Original CLI proper-lockfile write lock.
    temporary = "session.json.fixture-" + secrets.token_hex(8) + ".tmp"
    locked = False
    try:
        owner = os.fstat(directory)
        if (owner.st_dev, owner.st_ino) != snapshot["directoryIdentity"]:
            raise RuntimeError("Fresh fixture state owner changed")
        os.mkdir(lock, mode=0o700, dir_fd=directory)
        locked = True
        # Refuse concurrent CLI/fixture changes under the original write lock.
        held = fresh_fixture_session(
            {
                "OPENMATES_STATE_DIR": str(state),
                "OPENMATES_TEST_ACCOUNT_EMAIL": snapshot["email"],
            }
        )
        if (
            held["raw"] != snapshot["raw"]
            or held["directoryIdentity"] != snapshot["directoryIdentity"]
        ):
            raise RuntimeError("Fresh fixture session changed before handoff")
        value = {
            **snapshot["session"],
            "cookies": update["cookies"],
            "wsToken": update["wsToken"],
        }
        raw = (json.dumps(value, sort_keys=True) + "\n").encode()
        if len(raw) > FIXTURE_SESSION_LIMIT:
            raise RuntimeError("Fresh fixture session handoff exceeded bound")
        fd = os.open(
            temporary,
            os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
            0o600,
            dir_fd=directory,
        )
        with os.fdopen(fd, "wb") as stream:
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(
            temporary, "session.json", src_dir_fd=directory, dst_dir_fd=directory
        )
        os.fsync(directory)
    finally:
        try:
            os.unlink(temporary, dir_fd=directory)
        except FileNotFoundError:
            pass
        if locked:
            os.rmdir(lock, dir_fd=directory)
        os.close(directory)


def run_fresh_fixture_sdk(snapshot, command, *, timeout, sensitive_env=None):
    """Old SDKs may save only inside a disposable copy; caller CAS stays strict."""
    require_runner()
    node = pinned_node()  # Already attested before account provisioning.
    if not command or command[0] != node or not Path(node).is_absolute():
        raise RuntimeError("Fresh fixture requires the attested absolute Node runtime")
    sensitive_env = {} if sensitive_env is None else sensitive_env
    if type(sensitive_env) is not dict or set(sensitive_env) - {
        "OPENMATES_CI_SENSITIVE_TOTP_CODE"
    }:
        raise RuntimeError("Fresh fixture child environment override is invalid")
    root = COMPOSE_PATH.parent
    owner = root.lstat()
    if (
        root.resolve() != root
        or not stat.S_ISDIR(owner.st_mode)
        or owner.st_uid != os.getuid()
        or stat.S_IMODE(owner.st_mode) != 0o700
    ):
        raise RuntimeError("Fresh fixture private copy root is invalid")
    with tempfile.TemporaryDirectory(prefix="fixture-sdk-", dir=root) as temporary:
        private = Path(temporary)
        state, search = private / "state", private / "empty-path"
        state.mkdir(mode=0o700)
        search.mkdir(mode=0o700)
        for directory in (private, state, search):
            info = directory.lstat()
            if (
                directory.resolve() != directory
                or not stat.S_ISDIR(info.st_mode)
                or info.st_uid != os.getuid()
                or stat.S_IMODE(info.st_mode) != 0o700
            ):
                raise RuntimeError("Fresh fixture private copy ownership is invalid")
        fd = os.open(
            state / "session.json",
            os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
            0o600,
        )
        with os.fdopen(fd, "wb") as output:
            output.write(snapshot["raw"])
            output.flush()
            os.fsync(output.fileno())
        # One owned absolute EMPTY search directory, never missing/empty PATH or
        # an inherited/appended path. Exact reviewed old/new SDKs dispatch their
        # keychain/ioreg helpers only by lookup name. Existing file fallback is
        # unchanged; external master/email storage references refused earlier.
        if (
            os.pathsep in str(search)
            or not search.is_absolute()
            or any(search.iterdir())
        ):
            raise RuntimeError(
                "Fresh fixture requires one empty executable search directory"
            )
        env = {
            **os.environ,
            **sensitive_env,
            "OPENMATES_STATE_DIR": str(state),
            "PATH": str(search),
        }
        return subprocess.run(
            command,
            env=env,
            input=json.dumps(snapshot["session"]),
            capture_output=True,
            text=True,
            timeout=timeout,
        )


def cli_session_client_entry() -> str:
    """Module URI of the subject CLI build's first-party session client.

    The harness runs from CI_HARNESS_COMMIT while the CLI dist is built from the
    subject, which may be based on an older dev commit. Subjects that contain
    0c5ab48c32 build the non-SDK `cli-internal-client.js` entry, the only entry
    that serves the CLI login once the root SDK is API-key only (39f78b1dee).
    Older subjects predate both changes, so their root barrel still exports the
    CLI session client. A subject root that is API-key only refuses `session`
    and fails loudly in the caller; nothing here grants credits or bypasses auth.
    """
    dist = ROOT / "frontend/packages/openmates-cli/dist"
    internal = dist / "cli-internal-client.js"
    if internal.is_file():
        return internal.as_uri()
    if (dist / "index.js").is_file():
        return (dist / "index.js").as_uri()
    raise RuntimeError("Subject CLI build has no first-party session client entry")


def provision_api_key(account: dict) -> str:
    """Issue an expiring key through the real SDK using the new CLI session."""
    require_runner()
    snapshot = fresh_fixture_session(account)
    # Signup just enrolled this authenticator. Wait for a fresh time step so
    # the account-wide one-use TOTP guard cannot mistake setup for a replay.
    time.sleep(30 - (time.time() % 30) + 1)
    totp_code = generate_ci_totp(account["OPENMATES_TEST_ACCOUNT_OTP_KEY"])
    sdk = cli_session_client_entry()
    program = """
const { OpenMatesClient, OpenMates } = await import(process.argv[1]);
const { platform, arch } = await import("node:os");
const { readFileSync } = await import("node:fs");
const session = JSON.parse(readFileSync(0, "utf8"));
const client = new OpenMatesClient({apiUrl: process.argv[2], session});
if (!client.hasSession()) throw new Error('Fresh CLI session is missing');
await client.verifyTotpForCurrentSession(process.env.OPENMATES_CI_SENSITIVE_TOTP_CODE);
const FIXTURE_CREDIT_LIMIT = 1000;
const FIXTURE_KEY_LIFETIME_MS = 60 * 60 * 1000;
const result = await client.createApiKey({
  name: 'Disposable CI fixture', fullAccess: true,
  creditLimit: {period: 'lifetime', credits: FIXTURE_CREDIT_LIMIT},
  expiresAt: new Date(Date.now() + FIXTURE_KEY_LIFETIME_MS).toISOString()
});
// Register the actual CLI device with a read-only request, then approve only
// that device through its fresh owner's authenticated first-party session.
const deviceId = "cli:" + platform() + ":" + arch();
const api = new OpenMates({apiKey: result.api_key, apiUrl: process.argv[2], sdkName: "cli", deviceId});
try { await api.chats.list({limit: 1}); }
catch (error) { if (error.status !== 403) throw error; }
const devices = await client.settingsGet("api-key-devices");
const owned = devices.devices.filter(d => d.api_key_id === result.key.id && d.machine_identifier === deviceId);
if (owned.length !== 1) throw new Error("Fresh CLI device registration was not unique");
if (!owned[0].approved_at) await client.settingsPost("api-key-devices/" + owned[0].id + "/approve", {});
const verified = await client.settingsGet("api-key-devices");
if (!verified.devices.some(d => d.id === owned[0].id && d.approved_at)) throw new Error("Fresh CLI device approval failed");
await api.chats.list({limit: 1});
const sessionHandoff = client.getSession();
process.stdout.write(JSON.stringify({api_key: result.api_key, sessionUpdate: {cookies: sessionHandoff.cookies, wsToken: sessionHandoff.wsToken}}));
"""
    result = run_fresh_fixture_sdk(
        snapshot,
        [pinned_node(), "--input-type=module", "-e", program, sdk, API],
        sensitive_env={"OPENMATES_CI_SENSITIVE_TOTP_CODE": totp_code},
        timeout=60,
    )
    if result.returncode:
        raise RuntimeError(
            "Fresh-account SDK API key issuance failed; no shared-key fallback"
        )
    if len(result.stdout.encode()) > 256 * 1024:
        raise RuntimeError("Fresh fixture SDK handoff exceeded output bound")
    response = json.loads(result.stdout)
    key = response.get("api_key")
    if not isinstance(key, str) or not key.startswith("sk-api-"):
        raise RuntimeError("Fresh-account SDK returned no API key")
    persist_fresh_fixture_session(snapshot, response.get("sessionUpdate"))
    return key


def generate_ci_totp(secret: str, *, timestamp: float | None = None) -> str:
    """RFC 6238 SHA-1 code for the disposable account's enrolled authenticator."""
    normalized = secret.strip().upper().replace(" ", "")
    key = base64.b32decode(normalized + "=" * ((-len(normalized)) % 8), casefold=True)
    counter = int(time.time() if timestamp is None else timestamp) // 30
    digest = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    value = struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF
    return f"{value % 1_000_000:06d}"


def accept_fixture_credits(account: dict, gift_card_code: str | None = None) -> int:
    """Accept the new invite gift through genuine first-party authentication.

    Credits exist only in the disposable database. They enable original chat
    controls while provider credentials and outbound replay restrictions remain
    unchanged. Never patch encrypted balances or bypass the product gift flow.
    """
    require_runner()
    snapshot = fresh_fixture_session(account)
    sdk = cli_session_client_entry()
    program = """
const { OpenMatesClient } = await import(process.argv[1]);
const { readFileSync } = await import("node:fs");
const session = JSON.parse(readFileSync(0, "utf8"));
const client = new OpenMatesClient({apiUrl: process.argv[2], session});
if (!client.hasSession()) throw new Error('Fresh CLI session is missing');
// The first authenticated request may refresh and retire the signup cookie.
// Use the SDK session endpoint so any replacement is in the explicit caller
// jar before raw fetch; the controller persists the private handoff on success.
await client.whoAmI();
const cookie = Object.entries(client.getSession().cookies).map(([k,v]) => k + '=' + v).join('; ');
const giftCardCode = process.argv[4];
// Official-cloud signup is open (no invite), so its credits come from a
// disposable gift card redeemed through the product's own payment API.
const response = giftCardCode
  ? await fetch(process.argv[2] + '/v1/payments/redeem-gift-card', {
      method: 'POST',
      headers: {Cookie: cookie, Origin: 'https://app.dev.openmates.org', 'Content-Type': 'application/json'},
      body: JSON.stringify({code: giftCardCode}),
    })
  : await fetch(process.argv[2] + '/v1/auth/accept-gift', {
      method: 'POST', headers: {Cookie: cookie, Origin: 'http://localhost:5173'}
    });
if (!response.ok) throw new Error('Fresh signup gift acceptance failed: ' + response.status);
const result = await response.json();
if (result.success !== true || result.current_credits !== Number(process.argv[3]))
  throw new Error('Fresh signup credit balance differs from the bounded fixture');
const sessionHandoff = client.getSession();
process.stdout.write(JSON.stringify({credits: result.current_credits, sessionUpdate: {cookies: sessionHandoff.cookies, wsToken: sessionHandoff.wsToken}}));
"""
    result = run_fresh_fixture_sdk(
        snapshot,
        [
            pinned_node(),
            "--input-type=module",
            "-e",
            program,
            sdk,
            API,
            str(FIXTURE_CREDITS),
            gift_card_code or "",
        ],
        timeout=30,
    )
    if result.returncode:
        raise RuntimeError(
            "Fresh-account signup gift acceptance failed; no balance bypass"
        )
    if len(result.stdout.encode()) > 256 * 1024:
        raise RuntimeError("Fresh fixture SDK handoff exceeded output bound")
    response = json.loads(result.stdout)
    credits = response.get("credits")
    if credits != FIXTURE_CREDITS:
        raise RuntimeError("Fresh-account credit fixture balance mismatch")
    persist_fresh_fixture_session(snapshot, response.get("sessionUpdate"))
    return credits


def provision_shared_archive(account: dict) -> str:
    """Seed synthetic encrypted archive rows, then share via the genuine client."""
    require_runner()
    result = subprocess.run(
        [
            pinned_node(),
            "--experimental-strip-types",
            str(Path(__file__).with_name("ci_shared_chat_fixture.mjs")),
            str(ROOT),
        ],
        env={
            **os.environ,
            "OPENMATES_STATE_DIR": account["OPENMATES_STATE_DIR"],
            "OPENMATES_CI_FIXTURE_CMS_TOKEN": cms_admin_token(
                json.loads(COMPOSE_PATH.read_text())
            ),
        },
        capture_output=True,
        text=True,
        timeout=120,
    )
    if result.returncode:
        raise RuntimeError(
            "Fresh encrypted shared archive provisioning failed; no historical shared-dev fallback"
        )
    url = json.loads(result.stdout).get("url", "")
    if not url.startswith(APP + "/share/chat/") or "#key=" not in url:
        raise RuntimeError(
            "Shared archive fixture returned a non-local or unencrypted URL"
        )
    return url


def provision_startup_sync_chats(account: dict) -> None:
    """Seed disposable encrypted history before a startup browser sync begins."""
    require_runner()
    result = subprocess.run(
        [
            pinned_node(),
            "--experimental-strip-types",
            str(ROOT / "scripts" / "ci_startup_sync_fixture.mjs"),
            str(ROOT),
        ],
        env={
            **os.environ,
            "OPENMATES_STATE_DIR": account["OPENMATES_STATE_DIR"],
            "OPENMATES_CI_FIXTURE_CMS_TOKEN": cms_admin_token(
                json.loads(COMPOSE_PATH.read_text())
            ),
        },
        capture_output=True,
        text=True,
        timeout=180,
    )
    if result.returncode:
        raise RuntimeError(
            "Fresh encrypted startup chat provisioning failed; no shared-account fallback"
        )
    summary = json.loads(result.stdout)
    if (
        summary.get("chats") != 23
        or summary.get("messages") != 33
        or summary.get("persisted_null_messages_v_count") != 1
    ):
        raise RuntimeError(
            "Encrypted startup chat fixture has the wrong bounded shape or legacy version"
        )
    print("Startup sync fixture: " + json.dumps(summary, sort_keys=True), flush=True)


def activate_isolated_recovery_epoch() -> dict:
    """Activate v1 only inside the disposable signed recovery replay stack."""
    require_runner()
    profile = json.loads(COMPOSE_PATH.read_text())
    api_env = profile["services"]["api"]["environment"]
    expected = {
        "OPENMATES_CI_ISOLATED": "1",
        "OPENMATES_STORAGE_CAPACITY_FIXTURES": "true",
        "MOCK_EXTERNAL_APIS": "true",
        "SERVER_ENVIRONMENT": "development",
        "S3_ENDPOINT_URL": "http://storage.ci.test:9000",
        "CMS_URL": "http://cms:8055",
        "VAULT_URL": "http://vault:8200",
    }
    if any(api_env.get(key) != value for key, value in expected.items()):
        raise RuntimeError(
            "Recovery epoch fixture requires the exact isolated capacity profile"
        )
    program = """
import asyncio
import json
import os
from backend.core.api.app.services.chat_recovery_service import ChatRecoveryService
from backend.core.api.app.services.chat_recovery_cutover import ChatRecoveryCutoverController
from backend.core.api.app.services.cache import CacheService
from backend.core.api.app.services.directus import DirectusService

async def main():
    if (os.getenv('OPENMATES_CI_ISOLATED') != '1'
            or os.getenv('OPENMATES_STORAGE_CAPACITY_FIXTURES') != 'true'
            or os.getenv('OPENMATES_CI_RECOVERY_EPOCH_FIXTURE') != '1'
            or os.getenv('S3_ENDPOINT_URL') != 'http://storage.ci.test:9000'
            or os.getenv('SERVER_ENVIRONMENT', 'production') in ('production', 'prod')):
        raise RuntimeError('Recovery epoch activation requires disposable isolated fixtures')
    cache = CacheService()
    directus = DirectusService(cache_service=cache)
    try:
        service = ChatRecoveryService(directus)
        state = await service.execute('get_cutover_state', {'protocol_version': 1})
        if state.get('protocol_epoch') != 0 or state.get('legacy_in_flight') != 0 or state.get('sends_paused'):
            raise RuntimeError('Recovery fixture cutover state is not a fresh idle epoch zero')
        paused = False
        try:
            await service.execute('set_sends_paused', {'protocol_version': 1, 'sends_paused': True})
            paused = True
            activated = await service.execute(
                'activate_protocol_epoch', {'protocol_version': 1, 'target_epoch': 1},
            )
            if activated.get('protocol_epoch') != 1 or activated.get('activated') is not True:
                raise RuntimeError('Recovery fixture epoch one was not activated')
        finally:
            if paused:
                await service.execute('set_sends_paused', {'protocol_version': 1, 'sends_paused': False})
        controller = ChatRecoveryCutoverController(cache, directus)
        final = await controller.get_state(authoritative=True)
        cached = await controller.get_state()
        if (final.get('protocol_epoch') != 1 or final.get('sends_paused')
                or cached.get('protocol_epoch') != 1 or cached.get('sends_paused')):
            raise RuntimeError('Recovery fixture epoch one is not open for sends')
    finally:
        await directus.close()
        await cache.close()
    print(json.dumps({'protocol_epoch': 1, 'sends_paused': False, 'legacy_in_flight': 0}))

asyncio.run(main())
"""
    try:
        result = compose(
            "exec",
            "-T",
            "-e",
            "OPENMATES_CI_RECOVERY_EPOCH_FIXTURE=1",
            "api",
            "python",
            "-c",
            program,
            capture=True,
            timeout=60,
        )
    except subprocess.CalledProcessError as exc:
        stderr = exc.stderr if isinstance(exc.stderr, str) else ""
        (RESULTS / "ci-private" / "recovery-epoch.stderr.log").write_text(
            stderr[-100_000:],
            encoding="utf-8",
        )
        frames = re.findall(
            r'File "<string>", line ([0-9]+), in ([A-Za-z_][A-Za-z_0-9]*)',
            stderr,
        )
        line, function = frames[-1] if frames else ("unknown", "unknown")
        terminal = stderr.strip().splitlines()[-1] if stderr.strip() else ""
        error_type_match = re.match(r"([A-Za-z_][A-Za-z_0-9.]*)(?::|$)", terminal)
        error_type = error_type_match.group(1) if error_type_match else "unknown"
        raise RuntimeError(
            f"Disposable recovery epoch activation failed at {function}:{line} ({error_type})"
        ) from None
    try:
        receipt = json.loads(result.stdout.splitlines()[-1])
    except (IndexError, json.JSONDecodeError) as exc:
        raise RuntimeError(
            "Disposable recovery epoch activation omitted its receipt"
        ) from exc
    if receipt != {"protocol_epoch": 1, "sends_paused": False, "legacy_in_flight": 0}:
        raise RuntimeError("Disposable recovery epoch activation was incomplete")
    return receipt


def activate_isolated_marker_chat_epoch(spec_name: str) -> dict:
    """Open v1 for the selected disposable marker-only chat browser fixtures."""
    require_runner()
    if spec_name not in MARKER_CHAT_EPOCH_SPECS:
        raise RuntimeError("Marker chat recovery epoch requires the exact browser spec")
    profile = json.loads(COMPOSE_PATH.read_text())
    services = profile.get("services", {})
    api_env = services.get("api", {}).get("environment", {})
    worker_env = services.get("ai-worker", {}).get("environment", {})
    expected = {
        "CI": "true",
        "OPENMATES_CI_ISOLATED": "1",
        "OPENMATES_CI_AI_FIXTURES": "1",
        "MOCK_EXTERNAL_APIS": "true",
        "SERVER_ENVIRONMENT": "development",
        "CMS_URL": "http://cms:8055",
        "VAULT_URL": "http://vault:8200",
    }
    if (
        any(api_env.get(key) != value for key, value in expected.items())
        or profile.get("networks", {}).get("default", {}).get("internal") is not True
        or worker_env.get("CELERY_QUEUES") != "app_ai,app_ai_routing"
        or "object-storage" in services
        or api_env.get("OPENMATES_STORAGE_CAPACITY_FIXTURES") is not None
        or api_env.get("S3_ENDPOINT_URL") is not None
        or services.get("runner-gateway", {})
        .get("environment", {})
        .get("OPENMATES_CI_PUBLIC_PROVIDER_PROXY")
        is not None
        or any(
            "HTTPS_PROXY" in service.get("environment", {})
            for service in services.values()
            if isinstance(service, dict)
        )
    ):
        raise RuntimeError(
            "Marker chat recovery epoch requires the isolated marker-only AI profile"
        )
    program = """
import asyncio
import json
import os
from backend.core.api.app.services.chat_recovery_service import ChatRecoveryService
from backend.core.api.app.services.chat_recovery_cutover import ChatRecoveryCutoverController
from backend.core.api.app.services.cache import CacheService
from backend.core.api.app.services.directus import DirectusService

async def main():
    if (os.getenv('CI') != 'true' or os.getenv('OPENMATES_CI_ISOLATED') != '1'
            or os.getenv('OPENMATES_CI_AI_FIXTURES') != '1'
            or os.getenv('OPENMATES_CI_MARKER_CHAT_EPOCH_FIXTURE') != '1'
            or os.getenv('MOCK_EXTERNAL_APIS') != 'true'
            or os.getenv('SERVER_ENVIRONMENT') != 'development'
            or os.getenv('S3_ENDPOINT_URL') is not None
            or os.getenv('HTTPS_PROXY') is not None):
        raise RuntimeError('Marker chat recovery activation requires the isolated AI fixture')
    cache = CacheService()
    directus = DirectusService(cache_service=cache)
    try:
        service = ChatRecoveryService(directus)
        state = await service.execute('get_cutover_state', {'protocol_version': 1})
        if (type(state.get('protocol_epoch')) is not int or state['protocol_epoch'] != 0
                or type(state.get('legacy_in_flight')) is not int or state['legacy_in_flight'] != 0
                or state.get('sends_paused') is not False):
            raise RuntimeError('Marker chat recovery state is not fresh idle epoch zero')
        paused = False
        try:
            pause = await service.execute('set_sends_paused',
                                          {'protocol_version': 1, 'sends_paused': True})
            paused = True
            if (pause.get('protocol_epoch') != 0 or pause.get('sends_paused') is not True
                    or pause.get('legacy_in_flight') != 0):
                raise RuntimeError('Marker chat recovery pause was not acknowledged')
            # The transaction rejects active legacy tasks, admissions, claims,
            # and pending output producers under the protocol-state lock.
            activated = await service.execute('activate_protocol_epoch',
                                              {'protocol_version': 1, 'target_epoch': 1})
            if (activated.get('protocol_epoch') != 1 or activated.get('activated') is not True
                    or activated.get('sends_paused') is not True
                    or activated.get('legacy_in_flight') != 0):
                raise RuntimeError('Marker chat recovery epoch one was not activated')
        finally:
            if paused:
                resumed = await service.execute('set_sends_paused',
                                                {'protocol_version': 1, 'sends_paused': False})
                if (resumed.get('protocol_epoch') != 1 or resumed.get('sends_paused') is not False
                        or resumed.get('legacy_in_flight') != 0):
                    raise RuntimeError('Marker chat recovery sends were not safely resumed')
        controller = ChatRecoveryCutoverController(cache, directus)
        final = await controller.get_state(authoritative=True)
        cached = await controller.get_state()
        if any(state != {'protocol_epoch': 1, 'sends_paused': False, 'legacy_in_flight': 0}
               for state in (final, cached)):
            raise RuntimeError('Marker chat recovery epoch one is not open for sends')
    finally:
        await directus.close()
        await cache.close()
    print(json.dumps({'protocol_epoch': 1, 'sends_paused': False, 'legacy_in_flight': 0}))

asyncio.run(main())
"""
    try:
        result = compose(
            "exec",
            "-T",
            "-e",
            "OPENMATES_CI_MARKER_CHAT_EPOCH_FIXTURE=1",
            "api",
            "python",
            "-c",
            program,
            capture=True,
            timeout=60,
        )
    except subprocess.CalledProcessError:
        raise RuntimeError(
            "Disposable marker chat recovery epoch activation failed"
        ) from None
    try:
        receipt = json.loads(result.stdout.splitlines()[-1])
    except (IndexError, json.JSONDecodeError) as exc:
        raise RuntimeError(
            "Disposable marker chat recovery epoch omitted its receipt"
        ) from exc
    if receipt != {"protocol_epoch": 1, "sends_paused": False, "legacy_in_flight": 0}:
        raise RuntimeError(
            "Disposable marker chat recovery epoch activation was incomplete"
        )
    return receipt


def run_isolated_legacy_claim_probe() -> dict:
    """Prove epoch-zero claim fences before this disposable stack activates v1."""
    require_runner()
    profile = json.loads(COMPOSE_PATH.read_text())
    api_env = profile["services"]["api"]["environment"]
    expected = {
        "OPENMATES_CI_ISOLATED": "1",
        "OPENMATES_STORAGE_CAPACITY_FIXTURES": "true",
        "MOCK_EXTERNAL_APIS": "true",
        "SERVER_ENVIRONMENT": "development",
        "S3_ENDPOINT_URL": "http://storage.ci.test:9000",
        "CMS_URL": "http://cms:8055",
        "VAULT_URL": "http://vault:8200",
    }
    if any(api_env.get(key) != value for key, value in expected.items()):
        raise RuntimeError(
            "Legacy claim probe requires the exact isolated capacity profile"
        )
    private = _private_evidence_dir("ci-capacity-private")
    try:
        result = compose(
            "exec",
            "-T",
            "-e",
            "OPENMATES_CI_LEGACY_CLAIM_PROBE=1",
            "api",
            "python",
            "/app/scripts/storage_archive_integration.py",
            capture=True,
            timeout=300,
        )
    except subprocess.CalledProcessError as exc:
        stderr = exc.stderr if isinstance(exc.stderr, str) else ""
        (private / "legacy-claim-probe.stderr.log").write_text(
            stderr[-100_000:],
            encoding="utf-8",
        )
        reason = sanitize_archive_probe_failure(stderr).replace(
            "Disposable archive DB/S3 transaction probe",
            "Disposable legacy claim SQL probe",
        )
        raise RuntimeError(reason) from None
    try:
        line = result.stdout.splitlines()[-1]
        if len(line) > 4096:
            raise ValueError("oversized receipt")
        receipt = json.loads(line)
    except (IndexError, json.JSONDecodeError, ValueError) as exc:
        raise RuntimeError(
            "Disposable legacy claim SQL probe omitted a bounded receipt"
        ) from exc
    counts = (
        receipt.get("legacy_claim_sql_races") if isinstance(receipt, dict) else None
    )
    if (
        not isinstance(receipt, dict)
        or receipt.get("passed") is not True
        or not isinstance(counts, dict)
        or (
            set(counts)
            != {
                "ordinary",
                "batch",
                "canonical_present",
                "lifecycle_retired",
                "chat_deleted",
                "account_deleted",
            }
            or any(type(counts[key]) is not int or counts[key] < 1 for key in counts)
            or counts["ordinary"] != counts["batch"]
            or counts["canonical_present"] != 2 * counts["ordinary"] + counts["batch"]
            or counts["lifecycle_retired"] != counts["ordinary"] + counts["batch"]
            or counts["chat_deleted"] != counts["ordinary"]
            or counts["account_deleted"] != counts["batch"]
        )
    ):
        raise RuntimeError("Disposable legacy claim SQL probe was incomplete")
    path = private / "legacy-claim-probe.json"
    descriptor = os.open(
        path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600
    )
    with os.fdopen(descriptor, "w", encoding="utf-8") as output:
        os.fchmod(output.fileno(), 0o600)
        json.dump(receipt, output, sort_keys=True)
    return receipt


def pace_signup():
    """Respect the real shared-IP limit without disabling product rate limits."""
    global _last_signup_started
    now = time.monotonic()
    if _last_signup_started is not None:
        remaining = SIGNUP_INTERVAL_SECONDS - (now - _last_signup_started)
        if remaining > 0:
            time.sleep(remaining)
    _last_signup_started = time.monotonic()


def promote_telemetry_admin_fixture(profile: dict, email: str) -> None:
    """Use normal server-admin promotion only for this disposable proxy fixture."""
    environment = profile["services"]["api"]["environment"]
    allowed_emails = {
        value
        for key, value in environment.items()
        if re.fullmatch(r"OPENMATES_TEST_ACCOUNT_CI_\d+_EMAIL", key)
    }
    if (
        email not in allowed_emails
        or not email.startswith("ci-")
        or not email.endswith("@example.com")
        or environment.get("OPENOBSERVE_ROOT_EMAIL") != "telemetry-fixture@example.com"
        or environment.get("SERVER_ENVIRONMENT") != "development"
        or profile.get("networks", {}).get("default", {}).get("internal") is not True
    ):
        raise RuntimeError(
            "Telemetry admin promotion requires its isolated disposable fixture"
        )
    store = FixtureStore(profile)
    hashed_email = base64.b64encode(
        hashlib.sha256(email.strip().lower().encode()).digest()
    ).decode()
    query = urllib.parse.urlencode(
        {
            "filter[hashed_email][_eq]": hashed_email,
            "fields": "id,hashed_email,is_admin",
            "limit": "2",
        }
    )
    users_path = "/users?" + query
    users = store.request(users_path).get("data", [])
    if (
        len(users) != 1
        or users[0].get("hashed_email") != hashed_email
        or not users[0].get("id")
    ):
        raise RuntimeError("Disposable telemetry admin identity was not found uniquely")
    user_id = users[0]["id"]
    # The same entry point used by `openmates server make-admin`. Its private
    # output is captured; independent reads verify success because it may exit
    # zero after a reported promotion failure.
    try:
        compose(
            "exec",
            "-T",
            "api",
            "python",
            "/app/backend/scripts/create_admin.py",
            email,
            capture=True,
        )
    except (OSError, subprocess.SubprocessError):
        raise RuntimeError(
            "Disposable telemetry admin promotion command failed"
        ) from None
    users = store.request(users_path).get("data", [])
    hashed_user_id = hashlib.sha256(user_id.encode()).hexdigest()
    admin_query = urllib.parse.urlencode(
        {
            "filter[hashed_user_id][_eq]": hashed_user_id,
            "filter[is_active][_eq]": "true",
            "fields": "hashed_user_id,is_active",
            "limit": "2",
        }
    )
    admins = store.request("/items/server_admins?" + admin_query).get("data", [])
    if (
        len(users) != 1
        or users[0].get("id") != user_id
        or users[0].get("is_admin") is not True
        or len(admins) != 1
        or admins[0].get("hashed_user_id") != hashed_user_id
        or admins[0].get("is_active") is not True
    ):
        raise RuntimeError("Disposable telemetry admin promotion was not confirmed")


def provision_account(
    slot: int, *, identity_index: int, cli_slot: int | None = None, admin: bool = False
) -> dict:
    """Use real client crypto/auth; keep the fixture identity separate from CLI slot labels."""
    cli_slot = slot if cli_slot is None else cli_slot
    if cli_slot not in (14, 15, 16, 17, 18, 19, 20):
        raise RuntimeError("CLI provisioning requires a reserved auth-account slot")
    pace_signup()
    profile = json.loads(COMPOSE_PATH.read_text())
    store = FixtureStore(profile)
    invite = secrets.token_hex(9)
    store.request(
        "/items/invite_codes",
        {
            "code": invite,
            "remaining_uses": 1,
            "is_admin": False,
            "gifted_credits": FIXTURE_CREDITS,
        },
    )
    private = COMPOSE_PATH.parent
    artifact = private / f"account-{slot}-{secrets.token_hex(4)}.env"
    email = profile["services"]["api"]["environment"][
        f"OPENMATES_TEST_ACCOUNT_CI_{identity_index}_EMAIL"
    ]
    env = {
        **os.environ,
        "OPENMATES_CLI_SIGNUP_INVITE_CODE": invite,
        "NO_COLOR": "1",
        "OPENMATES_STATE_DIR": str(private / f"state-{slot}-{secrets.token_hex(8)}"),
    }
    command = [
        pinned_node(),
        str(ROOT / "frontend/packages/openmates-cli/dist/cli.js"),
        "--api-url",
        API,
        "e2e",
        "provision-auth-accounts",
        "--slot",
        str(cli_slot),
        "--artifact",
        str(artifact),
        "--email",
        email,
        "--username",
        "ci" + secrets.token_hex(8),
        "--force",
    ]
    # Keep signup secrets and security setup output out of public workflow logs.
    with (private / f"provision-{slot}.log").open("w") as log:
        child = subprocess.Popen(
            command,
            cwd=ROOT,
            env=env,
            stdin=subprocess.PIPE,
            stdout=log,
            stderr=log,
            text=True,
        )
        try:
            deadline = time.monotonic() + 120
            while time.monotonic() < deadline:
                if child.poll() is not None:
                    raise RuntimeError(
                        f"Account provisioning exited early ({child.returncode}); private diagnostics retained until runner teardown"
                    )
                password = profile["services"]["cache"]["command"][2]
                # The real email worker generated this code. Reading only this new
                # account key avoids an external inbox dependency in fixture setup.
                result = compose(
                    "exec",
                    "-T",
                    "-e",
                    "REDISCLI_AUTH=" + password,
                    "cache",
                    "redis-cli",
                    "--raw",
                    "GET",
                    "email_verification:" + email,
                    capture=True,
                )
                value = result.stdout.strip().strip('"')
                if len(value) == 6 and value.isdigit():
                    child.stdin.write(value + "\n")
                    child.stdin.flush()
                    break
                time.sleep(2)
            else:
                raise RuntimeError("Private signup email code was not generated")
            if child.wait(timeout=120):
                raise RuntimeError("Real CLI signup/security initialization failed")
        finally:
            if child.poll() is None:
                child.kill()
                child.wait()
    values = dict(
        line.split("=", 1)
        for line in artifact.read_text().splitlines()
        if line and not line.startswith("#")
    )
    prefix = f"OPENMATES_TEST_ACCOUNT_{cli_slot}_"
    mapped = {
        key.replace(prefix, "OPENMATES_TEST_ACCOUNT_"): value
        for key, value in values.items()
    }
    # The web signup input accepts exactly twelve alphanumeric characters and
    # sends them to the API in XXXX-XXXX-XXXX form.
    invite_chars = secrets.token_hex(6).upper()
    fixture_invite = f"{invite_chars[:4]}-{invite_chars[4:8]}-{invite_chars[8:]}"
    store.request(
        "/items/invite_codes",
        {"code": fixture_invite, "remaining_uses": 20, "is_admin": False},
    )
    mapped["E2E_SIGNUP_INVITE_CODE"] = fixture_invite
    # One invite with gifted credits per provisioned set (two uses: the signup
    # case and its Playwright retry each sign up a fresh account). Isolated CI
    # runs the self-hosted edition (no billing routes, so no gift cards); a fresh
    # signup with this invite accepts its gift through the product's own
    # /v1/auth/accept-gift, so paid features (voice calls) work without patching
    # balances. Only the disposable database holds it.
    gifted_chars = secrets.token_hex(6).upper()
    gifted_invite = f"{gifted_chars[:4]}-{gifted_chars[4:8]}-{gifted_chars[8:]}"
    store.request(
        "/items/invite_codes",
        {"code": gifted_invite, "remaining_uses": 2, "is_admin": False, "gifted_credits": FIXTURE_CREDITS},
    )
    mapped["E2E_SIGNUP_GIFTED_INVITE_CODE"] = gifted_invite
    # One disposable gift card for the seeded gift-card redemption journey; it only
    # exists in this throwaway database and is redeemed through the real payment API.
    card_chars = "".join(secrets.choice("ABCDEFGHJKLMNPQRSTUVWXYZ23456789") for _ in range(12))
    gift_card_code = "-".join(card_chars[i : i + 4] for i in range(0, 12, 4))
    store.request(
        "/items/gift_cards",
        {
            "code": gift_card_code,
            "credits_value": 321,
            "notes": "Disposable gift-card fixture for the isolated redemption journey.",
        },
    )
    mapped["OPENMATES_E2E_GIFT_CARD_CODE"] = gift_card_code
    mapped["OPENMATES_CLI_SIGNUP_INVITE_CODE"] = fixture_invite
    mapped["OPENMATES_STATE_DIR"] = env["OPENMATES_STATE_DIR"]
    fixture_gift_card = None
    if profile["services"]["api"]["environment"].get("OPENMATES_CI_PRIVATE_CLOUD") == "1":
        # Open cloud signup ignores invites, so fund this account with its own card.
        card_chars = "".join(secrets.choice("ABCDEFGHJKLMNPQRSTUVWXYZ23456789") for _ in range(12))
        fixture_gift_card = "-".join(card_chars[i : i + 4] for i in range(0, 12, 4))
        store.request(
            "/items/gift_cards",
            {
                "code": fixture_gift_card,
                "credits_value": FIXTURE_CREDITS,
                "notes": "Disposable account-funding fixture for the isolated private-cloud run.",
            },
        )
        # Referral rewards need an active campaign with a promotional budget.
        store.request(
            "/items/referral_campaigns",
            {
                "name": "Isolated private-cloud referral fixture",
                "is_active": True,
                "credits_per_referrer": 2000,
                "credits_per_referred_user": 2000,
                "max_total_credits": 1000000,
                "min_purchase_amount_cents": 1000,
                "created_at": datetime.now(timezone.utc).isoformat(),
            },
        )
    accept_fixture_credits(mapped, fixture_gift_card)
    if admin:
        promote_telemetry_admin_fixture(profile, email)
    return mapped


STORAGE_BILLING_PG_PROOF_FLAGS = frozenset(
    {
        "passed",
        "frozen_snapshot",
        "exact_ledger_replay",
        "partial_invoice_unpaid",
        "four_delivered_warning_gates",
        "manual_hold",
        "deleted_owner_closed",
        "rollback_verified",
        "immutable_selected_units",
        "actual_expiry_transaction",
        "exact_warned_waiver",
        "regional_purge_outbox",
        "expiry_audit_replay",
    }
)


TEAM_STORAGE_BILLING_PG_PROOF_FLAGS = frozenset(
    {
        "team_wallet_once",
        "team_four_recipient_warnings",
        "team_exact_warned_waiver",
        "team_rollback_verified",
    }
)


def run_storage_billing_pg_probe(
    api_env: dict, user_id: str, log_path: Path, *, hashed_email: str
) -> None:
    """Run the real rollback SQL proof before preparing the owner's S3 fixture."""
    guards = {
        "OPENMATES_CI_ISOLATED": "1",
        "OPENMATES_STORAGE_CAPACITY_FIXTURES": "true",
        "S3_ENDPOINT_URL": "http://storage.ci.test:9000",
        "SERVER_ENVIRONMENT": "development",
    }
    source = api_env.get("BUILD_COMMIT_SHA", "")
    team_capable = has_team_storage_billing_schema(ROOT)
    if (
        any(api_env.get(key) != value for key, value in guards.items())
        or api_env.get("STORAGE_LOGICAL_S3_BILLING_ENABLED") != "1"
        or (team_capable and api_env.get("TEAM_STORAGE_BILLING_ENABLED") != "1")
        or not re.fullmatch(r"[0-9a-f]{40}", source)
        or not re.fullmatch(r"[A-Za-z0-9+/]{43}=", hashed_email)
        or str(uuid.UUID(user_id, version=4)) != user_id
    ):
        raise RuntimeError(
            "Storage billing PG proof requires the isolated logical profile"
        )
    command = ["exec", "-T"]
    for key, value in {**guards, "BUILD_COMMIT_SHA": source}.items():
        command.extend(("-e", f"{key}={value}"))
    command.extend(
        (
            "cms",
            "node",
            "/directus/extensions/sub-chat-orchestration-transaction/test/storage-billing-postgres-probe.mjs",
            user_id,
            hashed_email,
        )
    )
    expected_flags = STORAGE_BILLING_PG_PROOF_FLAGS | (
        TEAM_STORAGE_BILLING_PG_PROOF_FLAGS if team_capable else frozenset()
    )
    record = {"source_commit": source, "passed": False}
    try:
        completed = compose(*command, capture=True, timeout=300)
        if (
            not isinstance(completed.stdout, str)
            or len(completed.stdout.encode()) > 4096
        ):
            raise ValueError("unbounded receipt")
        proof = json.loads(completed.stdout)
        if (
            not isinstance(proof, dict)
            or set(proof) != expected_flags
            or any(value is not True for value in proof.values())
        ):
            raise ValueError("incomplete receipt")
        record["proof"] = proof
        record["passed"] = True
    except subprocess.CalledProcessError as exc:
        # The Node probe emits an error code. Never persist raw SQL, environment,
        # object keys, user UUIDs or arbitrary subprocess output in its receipt.
        stderr = exc.stderr if isinstance(exc.stderr, str) else ""
        codes = re.findall(
            r"(?m)^storage_billing_pg_probe_failed:([a-z][a-z0-9_]{0,100})$",
            stderr[-4096:],
        )
        record["error"] = codes[-1] if codes else "probe_process_failed"
    except (ValueError, TypeError, subprocess.TimeoutExpired):
        record["error"] = "probe_receipt_invalid_or_timeout"
    descriptor = os.open(
        log_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600
    )
    with os.fdopen(descriptor, "w", encoding="utf-8") as output:
        os.fchmod(output.fileno(), 0o600)
        json.dump(record, output, sort_keys=True)
        output.write("\n")
    if record["passed"] is not True:
        raise RuntimeError(
            "Isolated storage billing PG proof failed:" + record["error"]
        ) from None


def prepare_storage_billing_fixture(
    account: dict, profile_name: str
) -> tuple[dict[str, str], tuple[Path, Path]]:
    """Prepare one real encrypted-storage fixture for a disposable CI identity."""
    require_runner()
    if profile_name not in ("legacy", "logical"):
        raise RuntimeError("Unknown exact storage billing profile")
    profile = json.loads(COMPOSE_PATH.read_text())
    api_env = profile["services"]["api"]["environment"]
    if (
        api_env.get("OPENMATES_CI_ISOLATED") != "1"
        or api_env.get("OPENMATES_STORAGE_CAPACITY_FIXTURES") != "true"
        or api_env.get("S3_ENDPOINT_URL") != "http://storage.ci.test:9000"
        or api_env.get("SERVER_ENVIRONMENT") != "development"
        or api_env.get("STORAGE_LOGICAL_S3_BILLING_ENABLED")
        != ("1" if profile_name == "logical" else "0")
    ):
        raise RuntimeError(
            "Storage billing fixture requires the exact isolated profile"
        )
    team_capable = has_team_storage_billing_schema(ROOT)
    team_rated_profile = team_capable and profile_name == "logical"
    if team_capable and api_env.get("TEAM_STORAGE_BILLING_ENABLED") != (
        "1" if team_rated_profile else "0"
    ):
        raise RuntimeError("Storage billing fixture requires the exact Team profile")
    if team_capable and profile_name == "legacy":
        cms_env = profile["services"]["cms"]["environment"]
        if (
            api_env.get("OPENMATES_DEPLOYMENT_MODE") != "self_host"
            or cms_env.get("OPENMATES_DEPLOYMENT_MODE") != "official_cloud"
            or any(
                environment.get("OPENMATES_CLOUD_OVERLAY_ENABLED") == "true"
                or environment.get("OPENMATES_CLOUD_OVERLAY_PACKAGE")
                == "OpenMatesCloud"
                or environment.get("TEAM_STORAGE_BILLING_ENABLED") != "0"
                for environment in (api_env, cms_env)
            )
        ):
            raise RuntimeError(
                "Storage billing fixture requires the isolated CMS guard profile"
            )
    email = account.get("OPENMATES_TEST_ACCOUNT_EMAIL", "")
    if (
        not isinstance(email, str)
        or not email.startswith("ci-")
        or not email.endswith("@example.com")
    ):
        raise RuntimeError("Storage billing fixture requires a disposable CI identity")
    source = api_env.get("BUILD_COMMIT_SHA", "")
    if not re.fullmatch(r"[0-9a-f]{40}", source):
        raise RuntimeError("Storage billing fixture lacks an exact source commit")
    store = FixtureStore(profile)
    hashed_email = base64.b64encode(
        hashlib.sha256(email.strip().lower().encode()).digest()
    ).decode()
    query = urllib.parse.urlencode(
        {
            "filter[hashed_email][_eq]": hashed_email,
            "fields": "id,email,hashed_email",
            "limit": "2",
        }
    )
    users = store.request("/users?" + query).get("data", [])
    if (
        len(users) != 1
        or users[0].get("hashed_email") != hashed_email
        or users[0].get("email") != hashed_email[:64] + "@example.com"
    ):
        raise RuntimeError("Disposable storage billing identity was not found uniquely")
    user_id = users[0].get("id")
    try:
        if str(uuid.UUID(user_id, version=4)) != user_id:
            raise ValueError("noncanonical UUID")
    except (ValueError, AttributeError, TypeError) as exc:
        raise RuntimeError(
            "Disposable storage billing identity has no canonical UUID"
        ) from exc
    private = COMPOSE_PATH.parent / "storage-billing"
    if not private.is_dir() or private.is_symlink():
        raise RuntimeError("Isolated billing fixture mount is unavailable")
    fixture_id = str(uuid.uuid4())
    if profile_name == "logical":
        run_storage_billing_pg_probe(
            api_env,
            user_id,
            private / f"pg-proof-{fixture_id}.json",
            hashed_email=hashed_email,
        )
    selector_path = private / f"selector-{fixture_id}.json"
    receipt_path = private / f"receipt-{fixture_id}.json"
    selector = {
        "schema": "storage-billing-selector-v1",
        "source_commit": source,
        "user_id": user_id,
        "fixture_prefix": "ci-storage-billing/" + fixture_id,
    }
    payload = json.dumps(selector, separators=(",", ":")).encode()
    if len(payload) > 4096:
        raise RuntimeError("Storage billing selector exceeds its private bound")
    descriptor = os.open(
        selector_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600
    )
    with os.fdopen(descriptor, "wb") as output:
        os.fchmod(output.fileno(), 0o600)
        output.write(payload)
    command = (
        "exec",
        "-T",
        "api",
        "python",
        "/app/scripts/storage_billing_integration.py",
        "prepare",
        "--selector-file",
        "/app/ci-storage-billing/" + selector_path.name,
        "--receipt-file",
        "/app/ci-storage-billing/" + receipt_path.name,
    )
    try:
        completed = compose(*command, capture=True, timeout=300)
    except subprocess.CalledProcessError as exc:
        stderr = str(exc.stderr or "")
        (private / f"probe-{fixture_id}.stderr.log").write_text(stderr[-200_000:])
        codes = re.findall(
            r"(?m)^storage_billing_fixture_failed:([a-z][a-z0-9_]{0,180})$",
            stderr[-4096:],
        )
        code = codes[-1] if codes else "probe_failed"
        origins = re.findall(
            r"(?m)^storage_billing_fixture_origin:([a-z0-9_]{1,60}:[a-z0-9_]{1,80}:[0-9]{1,6})$",
            stderr[-4096:],
        )
        origin = " origin=" + origins[-1] if origins else ""
        raise RuntimeError(
            "Isolated storage billing fixture preparation failed:" + code + origin
        ) from None
    try:
        summary = json.loads(completed.stdout.splitlines()[-1])
        legacy = summary["legacy_upload_bytes"]
        page = summary["page_bytes"]
        total = summary["full_total_bytes"]
        expiry = summary.get("expiry")
        team_capable = has_team_storage_billing_schema(ROOT)
        if team_capable:
            team_id = summary["team_id"]
            team_bytes = summary["team_total_bytes"]
            if (
                not isinstance(team_id, str)
                or not re.fullmatch(r"[0-9a-f-]{36}", team_id)
                or type(team_bytes) is not int
            ):
                raise ValueError("incomplete Team identity")
            if team_rated_profile:
                if (
                    summary.get("team_rated") is not True
                    or summary.get("team_contact_crypto") is not True
                    or team_bytes <= 0
                ):
                    raise ValueError("incomplete Team billing")
            elif (
                summary.get("team_rated") is not False
                or summary.get("team_contact_crypto") is not False
                or summary.get("cms_team_disabled_claim_rejected") is not True
                or team_bytes != 0
            ):
                raise ValueError("incomplete disabled Team claim proof")
        elif summary.get("team_unrated") is not True:
            raise ValueError("incomplete legacy Team exclusion")
        if (
            summary.get("prepared") is not True
            or summary.get("dedup") is not True
            or summary.get("conflict_failed_closed") is not True
            or any(
                type(value) is not int or value <= 0 for value in (legacy, page, total)
            )
            or total != legacy + page
            or not receipt_path.is_file()
        ):
            raise ValueError("incomplete")
        if profile_name == "logical" and (
            not isinstance(expiry, dict)
            or any(
                expiry.get(key) is not True
                for key in (
                    "verified",
                    "real_regional_purge",
                    "ledger_unchanged",
                    "warned_only_waived",
                )
            )
            or type(expiry.get("physical_object_bytes")) is not int
            or not 0 < expiry["physical_object_bytes"] < 1024
        ):
            raise ValueError("incomplete expiry")
        if profile_name == "legacy" and expiry is not None:
            raise ValueError("expiry outside logical profile")
    except (IndexError, KeyError, ValueError, TypeError, json.JSONDecodeError):
        if receipt_path.is_file():
            try:
                cleanup_storage_billing_fixture((selector_path, receipt_path))
            except (OSError, RuntimeError, subprocess.SubprocessError, ValueError):
                pass  # The isolated stack teardown remains the final fixture boundary.
        raise RuntimeError(
            "Isolated storage billing fixture omitted a complete bounded receipt"
        ) from None
    env = {
        "E2E_STORAGE_BILLING_EXPECTED_LEGACY_BYTES": str(legacy),
        "E2E_STORAGE_BILLING_EXPECTED_PAGE_BYTES": str(page),
        "E2E_STORAGE_BILLING_EXPECTED_TOTAL_BYTES": str(total),
        **(
            {
                "E2E_STORAGE_BILLING_TEAM_RATED": "1",
                "E2E_STORAGE_BILLING_TEAM_ID": team_id,
                "E2E_STORAGE_BILLING_TEAM_BYTES": str(team_bytes),
            }
            if team_rated_profile
            else {"E2E_STORAGE_BILLING_CMS_TEAM_DISABLED_CLAIM_REJECTED": "1"}
            if team_capable
            else {"E2E_STORAGE_BILLING_TEAM_UNRATED": "1"}
        ),
        "E2E_STORAGE_BILLING_CONFLICT_REJECTED": "1",
        "E2E_STORAGE_BILLING_LEGACY_PROFILE": "1" if profile_name == "legacy" else "0",
        "E2E_STORAGE_BILLING_LOGICAL_PROFILE": "1"
        if profile_name == "logical"
        else "0",
        "E2E_STORAGE_BILLING_EXPIRY_VERIFIED": "1"
        if profile_name == "logical"
        else "0",
    }
    return env, (selector_path, receipt_path)


def cleanup_storage_billing_fixture(paths: tuple[Path, Path]) -> None:
    """Clean only the exact isolated fixture named by its private selector."""
    selector_path, receipt_path = paths
    private = COMPOSE_PATH.parent / "storage-billing"
    if (
        selector_path.parent != private
        or receipt_path.parent != private
        or not selector_path.is_file()
        or not receipt_path.is_file()
    ):
        raise RuntimeError("Isolated storage billing cleanup lacks its private receipt")
    command = (
        "exec",
        "-T",
        "api",
        "python",
        "/app/scripts/storage_billing_integration.py",
        "cleanup",
        "--selector-file",
        "/app/ci-storage-billing/" + selector_path.name,
        "--receipt-file",
        "/app/ci-storage-billing/" + receipt_path.name,
    )
    try:
        completed = compose(*command, capture=True, timeout=300)
        summary = json.loads(completed.stdout.splitlines()[-1])
        if summary.get("cleaned") is not True:
            raise RuntimeError(
                "Isolated storage billing fixture cleanup was incomplete"
            )
    except subprocess.CalledProcessError as exc:
        (private / "cleanup.stderr.log").write_text((exc.stderr or "")[-200_000:])
        raise RuntimeError("Isolated storage billing fixture cleanup failed") from None


def wait_web(child):
    for _ in range(60):
        if child.poll() is not None:
            raise RuntimeError("Local web server exited before readiness")
        try:
            with urllib.request.urlopen(APP, timeout=2) as response:
                if response.status == 200:
                    body = response.read()
                    # SvelteKit server routes are real; bind their client entries
                    # to immutable built bytes instead of expecting static SPA HTML.
                    assets = set(
                        re.findall(
                            r"_app/immutable/entry/[A-Za-z0-9_.-]+\.js", body.decode()
                        )
                    )
                    if not assets:
                        raise RuntimeError("Frontend HTML lacks candidate entry assets")
                    asset_hashes = {}
                    for asset in sorted(assets):
                        built = WEB / "build" / asset
                        with urllib.request.urlopen(
                            APP + "/" + asset, timeout=5
                        ) as asset_response:
                            data = asset_response.read()
                        if not built.is_file() or data != built.read_bytes():
                            raise RuntimeError(
                                "Served frontend entry differs from candidate build"
                            )
                        asset_hashes[asset] = hashlib.sha256(data).hexdigest()
                    evidence_path = RESULTS / "ci-environment.json"
                    evidence = json.loads(evidence_path.read_text())
                    evidence["frontend"] = {
                        "url": APP,
                        "source_commit": evidence["source_commit"],
                        "renderer": "sveltekit-preview",
                        "entry_asset_sha256": asset_hashes,
                        "served_index_sha256": hashlib.sha256(body).hexdigest(),
                    }
                    evidence_path.write_text(json.dumps(evidence, indent=2))
                    return
        except OSError:
            pass
        time.sleep(1)
    raise RuntimeError("Local web app did not become ready")


def wait_component_web(child):
    """Record exact-source evidence for the runner-local Vite component host."""
    verify_shared_dev_rejected()
    for _ in range(90):
        if child.poll() is not None:
            raise RuntimeError("Component Vite server exited before readiness")
        try:
            with urllib.request.urlopen(APP, timeout=2) as response:
                if response.status == 200:
                    source_commit = subprocess.check_output(
                        ["git", "rev-parse", "HEAD"], cwd=ROOT, text=True
                    ).strip()
                    evidence = {
                        "source_commit": source_commit,
                        "run_id": os.environ["GITHUB_RUN_ID"],
                        "environment": "github-isolated",
                        "harness_commit": os.environ.get("CI_HARNESS_COMMIT"),
                        "runner_environment": os.environ["RUNNER_ENVIRONMENT"],
                        "shared_dev_https": "rejected",
                        "services": {},
                        "frontend": {
                            "url": APP,
                            "source_commit": source_commit,
                            "renderer": "vite-dev",
                        },
                    }
                    (RESULTS / "ci-environment.json").write_text(
                        json.dumps(evidence, indent=2)
                    )
                    return
        except OSError:
            pass
        time.sleep(1)
    raise RuntimeError("Component Vite server did not become ready")


COMPONENT_WARMUP_TIMEOUT_MS = 180_000
COMPONENT_WARMUP_DEFAULT_ROUTE = "/dev/preview/embeds/slides/SlideCanvas"
# One headless Chromium visit: Vite optimises dependencies and transforms the
# preview graph on first request, which GET / does not trigger. With the Rust
# core lane on, idle network after mounting also covers the wasm package load.
COMPONENT_WARMUP_SCRIPT = r"""
const { chromium } = require('@playwright/test');
const [url, timeout, core] = [process.argv[1], Number(process.argv[2]), process.argv[3] === '1'];
(async () => {
  const started = Date.now();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    let wasm = false;
    page.context().on('response', (r) => { if (r.url().includes('.wasm')) wasm = true; });
    await page.goto(url, { timeout });
    await page.waitForSelector('[data-testid=component-preview-canvas][data-preview-ready=true]', { timeout: Math.max(1, timeout - (Date.now() - started)) });
    if (core) await page.waitForLoadState('networkidle', { timeout: Math.max(1, timeout - (Date.now() - started)) });
    console.log(`component warm-up ready in ${Date.now() - started} ms${core ? ` (wasm response seen: ${wasm})` : ''}`);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(`component warm-up failed: ${error && error.message ? error.message : error}`);
  process.exit(1);
});
"""


def component_warmup_route(specs: list[str]) -> str:
    """First preview route named in the first component spec, else a small default."""
    for name in specs[:1]:
        source = (WEB / "tests" / name).read_text()
        for found in re.finditer(r"/dev/preview/[A-Za-z0-9_/.-]+", source):
            # A template literal continues the route (`.../DiagramHtmlEmbed${component}`):
            # the matched prefix is not a page, so it never reaches data-preview-ready.
            if found.group(0).endswith("/") or source[found.end():found.end() + 2] == "${":
                continue
            return found.group(0)
    return COMPONENT_WARMUP_DEFAULT_ROUTE


def warm_component_preview(specs: list[str]) -> None:
    """Pay the cold Vite (and wasm) cost once before the first test's timeout runs."""
    url = f"{APP}{component_warmup_route(specs)}?chrome=0"
    core = os.environ.get("CI_LANE_WEB_RUST_CORE") == "true"
    result = subprocess.run(
        [
            pinned_node(),
            "-e",
            COMPONENT_WARMUP_SCRIPT,
            url,
            str(COMPONENT_WARMUP_TIMEOUT_MS),
            "1" if core else "0",
        ],
        cwd=WEB,
        capture_output=True,
        text=True,
        timeout=COMPONENT_WARMUP_TIMEOUT_MS / 1000 + 60,
    )
    print((result.stdout + result.stderr).strip(), flush=True)
    if result.returncode != 0:
        raise RuntimeError(
            f"Component preview warm-up did not reach data-preview-ready=true at {url} "
            f"within {COMPONENT_WARMUP_TIMEOUT_MS // 1000} s (see ci-web.log for Vite errors)"
        )


def verify_shared_dev_rejected():
    for host in ("api.dev.openmates.org", "app.dev.openmates.org"):
        if set(socket.gethostbyname_ex(host)[2]) != {SHARED_DEV_SINK}:
            raise RuntimeError("Shared-dev DNS was not rejected for artifact proof")
        try:
            connection = socket.create_connection((host, 443), timeout=2)
        except OSError:
            continue
        connection.close()
        raise RuntimeError("Shared-dev HTTPS reachable during artifact proof")


def verify_artifact_profile(specs: list[str]):
    from ci_coverage import ARTIFACT_SPECS

    if not specs or not set(specs).issubset(ARTIFACT_SPECS):
        raise ValueError("Artifact-only mode cannot run application specs")
    verify_shared_dev_rejected()


def prepare_storage_accountability_selector() -> dict[str, str]:
    """Write one source-bound selector for the exact account-free Directus probe."""
    require_runner()
    profile = json.loads(COMPOSE_PATH.read_text())
    services = profile.get("services", {})
    api = services.get("api", {}).get("environment", {})
    source = api.get("BUILD_COMMIT_SHA", "")
    if (
        api.get("CI") != "true"
        or api.get("OPENMATES_CI_ISOLATED") != "1"
        or api.get("OPENMATES_CI_STORAGE_ACCOUNTABILITY") != "1"
        or api.get("OPENMATES_CI_PRIVATE_HOST_UID") != str(os.getuid())
        or api.get("OPENMATES_CI_PRIVATE_HOST_GID") != str(os.getgid())
        or api.get("SERVER_ENVIRONMENT") != "development"
        or api.get("DATABASE_ADMIN_EMAIL") != "runtime@example.com"
        or tuple(api.get(name) for name in ("DB_HOST", "DB_DATABASE", "DB_USER"))
        != ("cms-database", "openmates", "openmates")
        or not re.fullmatch(r"[0-9a-f]{40}", source)
        or profile.get("networks", {}).get("default", {}).get("internal") is not True
        or any(name in services for name in ("ai-worker", "object-storage", "uploads"))
    ):
        raise RuntimeError(
            "Accountability probe requires the exact isolated zero-provider profile"
        )
    private = COMPOSE_PATH.parent / "accountability"
    if not private.is_dir() or private.is_symlink():
        raise RuntimeError("Accountability private selector mount is missing")
    if private.stat().st_uid != os.getuid() or private.stat().st_gid != os.getgid():
        raise RuntimeError("Accountability private selector mount has the wrong owner")
    private.chmod(0o700)
    selector = {
        "schema": "storage-accountability-selector-v1",
        "source_commit": source,
        "fixture_prefix": "ci-accountability/" + str(uuid.uuid4()),
    }
    payload = json.dumps(selector, separators=(",", ":")).encode("utf-8")
    if len(payload) > 4096:
        raise RuntimeError("Accountability selector exceeds its private bound")
    path = private / "selector.json"
    descriptor = os.open(
        path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600
    )
    with os.fdopen(descriptor, "wb") as output:
        os.fchmod(output.fileno(), 0o600)
        output.write(payload)
    return {
        "E2E_STORAGE_ACCOUNTABILITY": "1",
        "E2E_STORAGE_ACCOUNTABILITY_SOURCE_COMMIT": source,
        "E2E_STORAGE_ACCOUNTABILITY_COMPOSE_FILE": str(COMPOSE_PATH),
        "E2E_STORAGE_ACCOUNTABILITY_SELECTOR_FILE": "/app/ci-accountability/selector.json",
        "E2E_STORAGE_ACCOUNTABILITY_RECEIPT_FILE": "/app/ci-accountability/receipt.json",
        "E2E_STORAGE_ACCOUNTABILITY_PRIVATE_DIR": str(private),
    }


def cleanup_storage_accountability_selector() -> None:
    """Run idempotent exact-fixture cleanup even after a test process failure."""
    private = COMPOSE_PATH.parent / "accountability"
    selector = private / "selector.json"
    if not selector.is_file() or selector.is_symlink():
        raise RuntimeError("Accountability cleanup requires its private selector")
    command = (
        "exec",
        "-T",
        "api",
        "python",
        "/app/backend/scripts/storage_accountability_integration.py",
        "cleanup",
        "--selector-file",
        "/app/ci-accountability/selector.json",
    )
    try:
        compose(*command, capture=True, timeout=120)
    except subprocess.CalledProcessError as exc:
        stderr = exc.stderr if isinstance(exc.stderr, str) else ""
        path = private / "cleanup.stderr.log"
        descriptor = os.open(
            path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600
        )
        with os.fdopen(descriptor, "wb") as output:
            os.fchmod(output.fileno(), 0o600)
            output.write(stderr.encode("utf-8")[-100_000:])
        raise RuntimeError(
            "Accountability cleanup failed; private diagnostics retained"
        ) from None


def retain_storage_accountability_private_evidence() -> list[str]:
    """Copy bounded probe evidence outside the disposable credential directory."""
    private = COMPOSE_PATH.parent / "accountability"
    if (
        not private.is_dir()
        or private.is_symlink()
        or private.stat().st_mode & 0o777 != 0o700
    ):
        raise RuntimeError("Accountability evidence requires its private directory")
    retained = _private_evidence_dir("ci-accountability-private")
    copied: list[str] = []
    for source_name, destination_name, maximum in (
        ("receipt.json", "receipt.retained.json", 16 * 1024),
        ("prove.stderr.log", "prove.stderr.retained.log", 100_000),
        ("cleanup.stderr.log", "cleanup.stderr.retained.log", 100_000),
    ):
        source = private / source_name
        if source.is_symlink():
            raise RuntimeError("Accountability private evidence cannot be a symlink")
        if not source.exists():
            continue
        if not source.is_file() or source.stat().st_mode & 0o777 != 0o600:
            raise RuntimeError(
                "Accountability private evidence has invalid permissions"
            )
        size = source.stat().st_size
        if source_name == "receipt.json" and size > maximum:
            raise RuntimeError("Accountability private receipt exceeds its bound")
        with source.open("rb") as input_file:
            if size > maximum:
                input_file.seek(size - maximum)
            payload = input_file.read(maximum + 1)
        if len(payload) > maximum:
            raise RuntimeError(
                "Accountability private evidence exceeded its copy bound"
            )
        destination = retained / destination_name
        descriptor = os.open(
            destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600
        )
        with os.fdopen(descriptor, "wb") as output:
            os.fchmod(output.fileno(), 0o600)
            output.write(payload)
        copied.append(destination_name)
    return copied


def _private_evidence_dir(name: str) -> Path:
    """Keep only exact diagnostic files through stack teardown, with 0700 access."""
    if name not in {"ci-capacity-private", "ci-accountability-private"}:
        raise ValueError("Unsupported private evidence directory")
    destination = RESULTS / name
    if destination.is_symlink():
        raise RuntimeError("Private evidence directory cannot be a symlink")
    destination.mkdir(mode=0o700, exist_ok=True)
    if not destination.is_dir() or destination.stat().st_mode & 0o777 != 0o700:
        raise RuntimeError("Private evidence directory has invalid permissions")
    return destination


def playwright_case_args(case_title: str) -> list[str]:
    """Pass the approved exact title as a Playwright argument, never shell text."""
    if not case_title:
        return []
    if case_title not in {title for _, title in APPROVED_RECOVERY_CASES}:
        raise ValueError("Unknown recovery case title")
    return ["--grep", re.escape(case_title) + "$"]


def reported_playwright_case_title(report: dict) -> str | None:
    """Read the one executed leaf title from Playwright JSON, not the request."""
    titles: list[str] = []

    def collect(suites: list) -> None:
        for suite in suites:
            if not isinstance(suite, dict):
                continue
            for spec in suite.get("specs", []):
                if not isinstance(spec, dict) or not isinstance(spec.get("title"), str):
                    continue
                for test in spec.get("tests", []):
                    if (
                        isinstance(test, dict)
                        and test.get("status") in {"expected", "unexpected", "flaky"}
                        and isinstance(test.get("results"), list)
                        and test["results"]
                    ):
                        titles.append(spec["title"])
            collect(suite.get("suites", []))

    if not isinstance(report, dict) or not isinstance(report.get("suites"), list):
        return None
    collect(report["suites"])
    return titles[0] if len(titles) == 1 else None


def case_coverage_complete(
    executed: int, skipped: int, case_title: str, reported_case_title: str | None = None
) -> bool:
    return (
        bool(executed)
        and not skipped
        and (not case_title or (executed == 1 and reported_case_title == case_title))
    )


def run_e2e(
    specs: list[str],
    *,
    artifact=False,
    component=False,
    visual_smoke=False,
    results=None,
    case_title="",
):
    if not specs:
        raise ValueError("An explicit nonempty spec batch is required")
    from ci_web_paired_profile import (
        SPEC as PAIRED_SPEC,
        Profile as PairedProfile,
        case_proof as paired_case_proof,
    )

    paired = PAIRED_SPEC in specs
    if "rust-core-new-chat-send.spec.ts" in specs and (
        specs != ["rust-core-new-chat-send.spec.ts"]
        or artifact
        or component
        or visual_smoke
        or case_title
    ):
        raise ValueError(
            "The genuine Rust new-chat profile requires one exact full spec"
        )
    if "rust-core-activechat-send.spec.ts" in specs and (
        specs != ["rust-core-activechat-send.spec.ts"]
        or artifact
        or component
        or visual_smoke
        or case_title
    ):
        raise ValueError("ActiveChat requires its exact unfiltered E2E singleton")
    if "rust-core-native-recovery-port.spec.ts" in specs and (
        specs != ["rust-core-native-recovery-port.spec.ts"]
        or artifact
        or component
        or visual_smoke
        or case_title
    ):
        raise ValueError("Native recovery requires its exact unfiltered E2E singleton")
    if paired and (
        specs != [PAIRED_SPEC] or artifact or component or visual_smoke or case_title
    ):
        raise ValueError("Paired startup requires its exact unfiltered E2E singleton")
    if case_title and (
        len(specs) != 1
        or artifact
        or component
        or visual_smoke
        or (specs[0], case_title) not in APPROVED_RECOVERY_CASES
    ):
        raise ValueError(
            "Case filter requires the exact recovery spec and approved test title"
        )
    accountability_only = specs == [ACCOUNTABILITY_SPEC] and not (
        artifact or component or visual_smoke
    )
    node_probe_only = accountability_only or specs in (
        ["cli-memory-readiness.spec.ts"],
        [TEAM_PORTABILITY_SPEC],
        [ARCHIVE_LIFECYCLE_SPEC],
        [TARGET_SMOKE_SPEC],
    )
    if TEAM_PORTABILITY_SPEC in specs and specs != [TEAM_PORTABILITY_SPEC]:
        raise ValueError("Team portability requires its exact standalone E2E selector")
    if ACCOUNTABILITY_SPEC in specs and not accountability_only:
        raise ValueError(
            "Accountability probe requires its exact standalone E2E selector"
        )
    if ARCHIVE_LIFECYCLE_SPEC in specs and specs != [ARCHIVE_LIFECYCLE_SPEC]:
        raise ValueError("Archive lifecycle requires its exact standalone E2E selector")
    if TARGET_SMOKE_SPEC in specs and specs != [TARGET_SMOKE_SPEC]:
        raise ValueError("Target-path smoke requires its exact standalone E2E selector")
    if visual_smoke:
        from ci_visual_smoke import validate_targets

        validate_targets(specs)
    for name in [] if visual_smoke else specs:
        path = (WEB / "tests" / name).resolve()
        if (
            not path.is_relative_to(WEB / "tests")
            or not path.is_file()
            or not name.endswith(".spec.ts")
        ):
            raise ValueError("Invalid spec selection")
    if any(name in RUST_BROWSER_SPECS for name in specs) and (
        len(specs) != 1 or artifact or component or visual_smoke or case_title
    ):
        raise ValueError(
            "Rust browser package requires its exact unfiltered E2E selector"
        )
    production_browser = any(name in RUST_PRODUCTION_BROWSER_SPECS for name in specs)
    if production_browser:
        from ci_rust_wasm import production_browser_e2e_targets

        if (
            not production_browser_e2e_targets(specs)
            or artifact
            or component
            or visual_smoke
            or case_title
        ):
            raise ValueError(
                "Production Rust browser package requires its closed unfiltered E2E subset"
            )
    if "cli-memory-readiness.spec.ts" in specs and (
        specs != ["cli-memory-readiness.spec.ts"] or artifact or component or visual_smoke or case_title
    ):
        raise ValueError("Memory readiness requires its exact unfiltered E2E selector")
    if artifact:
        verify_artifact_profile(specs)
    if component:
        from ci_coverage import COMPONENT_MARKER

        for name in specs:
            if COMPONENT_MARKER not in (WEB / "tests" / name).read_text():
                raise ValueError(
                    "Component mode requires the isolated component marker"
                )
    if results is None:
        results = []
    from ci_native_keyring import SPEC as NATIVE_KEYRING_SPEC

    if NATIVE_KEYRING_SPEC in specs:
        if (
            specs != [NATIVE_KEYRING_SPEC]
            or artifact
            or component
            or visual_smoke
            or case_title
        ):
            raise ValueError(
                "Native keyring requires its exact unfiltered E2E selector"
            )
        from ci_native_keyring import prepare as prepare_native_keyring

        prepare_native_keyring(specs, ROOT)
    browser_package_env = {}
    if len(specs) == 1 and specs[0] in RUST_BROWSER_SPECS:
        from ci_rust_wasm import prepare_browser_e2e_package

        browser_package_env = prepare_browser_e2e_package(ROOT)
    if production_browser:
        from ci_production_rust_browser import verify_for_e2e

        browser_package_env = verify_for_e2e(ROOT)
    billing_fixtures: list[tuple[Path, Path]] = []
    with (RESULTS / "ci-web.log").open("w") as log:
        app_server = None
        paired_profile = None
        if component:
            child = subprocess.Popen(
                [
                    "pnpm",
                    "exec",
                    "vite",
                    "dev",
                    "--host",
                    "127.0.0.1",
                    "--port",
                    "5173",
                    "--strictPort",
                ],
                cwd=WEB,
                stdout=log,
                stderr=log,
            )
        else:
            app_server = (
                None
                if artifact or node_probe_only or paired
                else subprocess.Popen(
                    [
                        "pnpm",
                        "exec",
                        "vite",
                        "preview",
                        "--host",
                        "127.0.0.1",
                        "--port",
                        "5174",
                        "--strictPort",
                    ],
                    cwd=WEB,
                    stdout=log,
                    stderr=log,
                )
            )
            child = (
                None
                if artifact or node_probe_only or paired
                else subprocess.Popen(
                    [
                        sys.executable,
                        str(Path(__file__).with_name("ci_static_web.py")),
                        str(WEB / "build"),
                        "--sveltekit",
                    ],
                    cwd=WEB,
                    stdout=log,
                    stderr=log,
                )
            )
        try:
            if child is not None:
                (wait_component_web if component else wait_web)(child)
            if component:
                warm_component_preview(specs)
            performance_metadata = {}
            if (
                child is not None
                and not component
                and PERFORMANCE_SPECS.intersection(specs)
            ):
                performance_metadata = collect_web_performance(
                    ROOT,
                    RESULTS,
                    pinned_node(),
                    source=subprocess.check_output(
                        ["git", "rev-parse", "HEAD"], cwd=ROOT, text=True
                    ).strip(),
                    harness=os.environ.get("CI_HARNESS_COMMIT", ""),
                    run_id=os.environ.get("GITHUB_RUN_ID", ""),
                )
            if visual_smoke:
                from ci_visual_smoke import capture

                results.extend(capture(specs, WEB, RESULTS))
                return results
            capacity_epoch_receipt = None
            marker_chat_epoch_receipt = None
            voice_chat_epoch_receipt = None
            authored_media_epoch_receipt = None
            identity_index = 0
            for index, name in enumerate(specs):
                account_slots = browser_account_slots(name)
                first_identity_index = identity_index
                identity_index += account_slots
                source = (WEB / "tests" / name).read_text()
                env = performance_environment(os.environ, name, performance_metadata)
                if name in RUST_BROWSER_SPECS or name in RUST_PRODUCTION_BROWSER_SPECS:
                    env.update(browser_package_env)
                env.pop("OPENMATES_RUST_FIRST_SESSION_PROVIDER", None)
                if name == "rust-core-first-session.spec.ts":
                    env["OPENMATES_RUST_FIRST_SESSION_PROVIDER"] = "1"
                env["PLAYWRIGHT_TEST_API_URL"] = API
                if name == "real-inference-web-voice-processing.spec.ts" and os.environ.get("CI_CODEX_WEB_VOICE") == "1":
                    env["OPENMATES_CI_REAL_WEB_VOICE"] = "1"
                recovery_epoch_receipt = None
                if not (component or artifact):
                    profile = json.loads(COMPOSE_PATH.read_text())
                    if "mailpit" in profile["services"]:
                        env["OPENMATES_CI_MAILPIT_URL"] = "http://127.0.0.1:8025"
                        env["OPENMATES_CI_MAIL_TEST_ADDRESS"] = "ci-inbox@example.com"
                        # Only the private-cloud sandbox allows the official development
                        # origin; the browser shim presents it only there.
                        env.pop("OPENMATES_CI_OFFICIAL_CLOUD", None)
                        if profile["services"]["api"]["environment"].get(
                            "OPENMATES_DEPLOYMENT_MODE"
                        ) == "official_cloud":
                            env["OPENMATES_CI_OFFICIAL_CLOUD"] = "1"
                        env["SIGNUP_TEST_EMAIL_DOMAINS"] = profile["services"]["api"][
                            "environment"
                        ]["SIGNUP_TEST_EMAIL_DOMAINS"]
                env.update(capacity_selector_environment(name))
                if name in {TEAM_PORTABILITY_SPEC, ARCHIVE_LIFECYCLE_SPEC}:
                    env["E2E_STORAGE_CAPACITY"] = "1"
                    env["E2E_STORAGE_TEAM_COMPOSE_FILE"] = str(COMPOSE_PATH)
                    env["E2E_STORAGE_TEAM_SOURCE_COMMIT"] = json.loads(
                        COMPOSE_PATH.read_text()
                    )["services"]["api"]["environment"]["BUILD_COMMIT_SHA"]
                if name == "storage-detached-producer.spec.ts":
                    env["E2E_STORAGE_DETACHED_COMPOSE_FILE"] = str(COMPOSE_PATH)
                    env["E2E_STORAGE_DETACHED_SOURCE_COMMIT"] = json.loads(
                        COMPOSE_PATH.read_text()
                    )["services"]["api"]["environment"]["BUILD_COMMIT_SHA"]
                local_signup_assertion = (
                    not (component or artifact)
                    and name == "signup-skip-2fa-flow.spec.ts"
                    and "mailpit" in profile["services"]
                )
                account_free = (
                    component
                    or artifact
                    or name
                    in {
                        "cli-memory-readiness.spec.ts",
                        ACCOUNTABILITY_SPEC,
                        TEAM_PORTABILITY_SPEC,
                        ARCHIVE_LIFECYCLE_SPEC,
                        TARGET_SMOKE_SPEC,
                    }
                    or (
                        "// playwright-account: not_required reason=isolated_component_preview"
                        in source
                    )
                )
                if name == ACCOUNTABILITY_SPEC:
                    env.update(prepare_storage_accountability_selector())
                if name == TARGET_SMOKE_SPEC:
                    run_isolated_legacy_claim_probe()
                    capacity_epoch_receipt = activate_isolated_recovery_epoch()
                    recovery_epoch_receipt = capacity_epoch_receipt
                if not account_free:
                    primary = provision_account(
                        14,
                        identity_index=first_identity_index,
                        **(
                            {"admin": True}
                            if name == "telemetry-proxy-api.spec.ts"
                            else {}
                        ),
                    )
                    # helpers/provider-boundary.ts reads the key on behalf of
                    # the specs that import it, so the name is not in their text.
                    if (
                        (
                            "OPENMATES_TEST_ACCOUNT_API_KEY" in source
                            or "helpers/provider-boundary" in source
                        )
                        and not local_signup_assertion
                    ):
                        primary["OPENMATES_TEST_ACCOUNT_API_KEY"] = provision_api_key(
                            primary
                        )
                    secondary = provision_account(
                        15, identity_index=first_identity_index + 1
                    )
                    accounts = [primary, secondary]
                    if account_slots == 3:
                        accounts.append(
                            provision_account(
                                16, identity_index=first_identity_index + 2
                            )
                        )
                    if name in CAPACITY_EPOCH_SPECS:
                        if capacity_epoch_receipt is None:
                            run_isolated_legacy_claim_probe()
                            capacity_epoch_receipt = activate_isolated_recovery_epoch()
                        recovery_epoch_receipt = capacity_epoch_receipt
                    if name in MARKER_CHAT_EPOCH_SPECS:
                        if marker_chat_epoch_receipt is None:
                            marker_chat_epoch_receipt = (
                                activate_isolated_marker_chat_epoch(name)
                            )
                        recovery_epoch_receipt = marker_chat_epoch_receipt
                    if name in VOICE_RECOVERY_SPECS:
                        if voice_chat_epoch_receipt is None:
                            voice_chat_epoch_receipt = (
                                activate_isolated_voice_recovery_epoch(
                                    name,
                                    compose_path=COMPOSE_PATH,
                                    require_runner=require_runner,
                                    compose=compose,
                                )
                            )
                        recovery_epoch_receipt = voice_chat_epoch_receipt
                    if name == AUTHORED_MEDIA_RECOVERY_SPEC:
                        if authored_media_epoch_receipt is None:
                            authored_media_epoch_receipt = (
                                activate_isolated_authored_media_recovery_epoch(
                                    name,
                                    compose_path=COMPOSE_PATH,
                                    require_runner=require_runner,
                                    compose=compose,
                                )
                            )
                        recovery_epoch_receipt = authored_media_epoch_receipt
                    if name in REAL_INFERENCE_RECOVERY_SPECS:
                        recovery_epoch_receipt = activate_real_inference_recovery(
                            name, compose_path=COMPOSE_PATH, require_runner=require_runner, compose=compose,
                        )
                    env.update(primary)
                    if name in BILLING_STORAGE_PROFILES:
                        billing_env, billing_paths = prepare_storage_billing_fixture(
                            primary, BILLING_STORAGE_PROFILES[name]
                        )
                        billing_fixtures.append(billing_paths)
                        env.update(billing_env)
                    if local_signup_assertion:
                        # The backend and browser share only this runner-generated
                        # assertion secret; no live or SDK key is needed here.
                        env["OPENMATES_TEST_ACCOUNT_API_KEY"] = profile["services"][
                            "api"
                        ]["environment"]["OPENMATES_TEST_ACCOUNT_API_KEY"]
                    if name in {
                        "shared-chat-open.spec.ts",
                        "shared-chat-bounded-history.spec.ts",
                        "startup-sync-contract.spec.ts",
                        "web-rust-core-crypto.spec.ts",
                    }:
                        env["OPENMATES_CI_SHARED_CHAT_URL"] = provision_shared_archive(
                            primary
                        )
                    if name == "startup-sync-contract.spec.ts":
                        provision_startup_sync_chats(primary)
                    env["PLAYWRIGHT_WORKER_SLOT"] = "1"
                    env["OPENMATES_TEST_ACCOUNT_SOURCE_SLOT"] = str(
                        reserved_account_slot(name)
                    )
                    for account_slot, account in enumerate(accounts, start=1):
                        env.update(
                            {
                                k.replace(
                                    "OPENMATES_TEST_ACCOUNT_",
                                    f"OPENMATES_TEST_ACCOUNT_{account_slot}_",
                                ): v
                                for k, v in account.items()
                                if k.startswith("OPENMATES_TEST_ACCOUNT_")
                            }
                        )
                account_evidence = {
                    "legacy_credentials_absent": True,
                    "provisioning": "none"
                    if account_free
                    else "real-cli-signup-crypto-totp",
                    "identity_hashes": [],
                }
                if not account_free:
                    identities = [
                        hashlib.sha256(
                            item["OPENMATES_TEST_ACCOUNT_EMAIL"].encode()
                        ).hexdigest()
                        for item in accounts
                    ]
                    if len(set(identities)) != account_slots:
                        raise RuntimeError(
                            "Isolated batch received duplicate account identities"
                        )
                    account_evidence["identity_hashes"] = identities
                    account_evidence["credits_per_identity"] = FIXTURE_CREDITS
                    account_evidence["credits_provisioning"] = (
                        "real-signup-invite-gift-acceptance"
                    )
                    account_evidence["api_key_provisioned"] = (
                        "OPENMATES_TEST_ACCOUNT_API_KEY" in primary
                    )
                    if recovery_epoch_receipt is not None:
                        account_evidence["recovery_protocol_epoch"] = (
                            recovery_epoch_receipt["protocol_epoch"]
                        )
                env["PLAYWRIGHT_JSON_OUTPUT_NAME"] = str(
                    RESULTS / f"ci-spec-{index}.json"
                )
                if paired:
                    # Controller derives every build/served/browser/fixture fact.
                    # Caller JSON cannot provide profile authority or switch paths.
                    paired_profile = PairedProfile(ROOT, RESULTS, pinned_node(), env)
                    env = {
                        k: v
                        for k, v in env.items()
                        if not k.startswith("OPENMATES_PAIRED_")
                    }
                    env.update(paired_profile.environment())
                accountability_cleanup_error = None
                accountability_retention_error = None
                try:
                    with web_search_capture_scope(
                        name,
                        ROOT,
                        index,
                        enabled=not (component or artifact or visual_smoke),
                    ) as web_search_capture:
                        result = (
                            paired_profile.run_browser(env)
                            if paired
                            else subprocess.run(
                                [
                                    *playwright_command(),
                                    "test",
                                    "tests/" + name,
                                    "--workers=1",
                                    "--reporter=json",
                                    "--output",
                                    f"test-results/ci-{index}",
                                    *playwright_case_args(case_title),
                                ],
                                cwd=WEB,
                                env=env,
                                timeout=1200,
                                **(
                                    {"stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL}
                                    if scoped_codex_run() else {}
                                ),
                            )
                        )
                finally:
                    if paired_profile is not None:
                        paired_profile.close()
                        paired_profile = None
                    if name == ACCOUNTABILITY_SPEC:
                        try:
                            cleanup_storage_accountability_selector()
                        except (
                            OSError,
                            RuntimeError,
                            subprocess.SubprocessError,
                            ValueError,
                        ) as exc:
                            accountability_cleanup_error = type(exc).__name__
                        try:
                            retain_storage_accountability_private_evidence()
                        except (OSError, RuntimeError, ValueError) as exc:
                            accountability_retention_error = type(exc).__name__
                report_path = RESULTS / f"ci-spec-{index}.json"
                report = (
                    json.loads(report_path.read_text()) if report_path.is_file() else {}
                )
                stats = report.get("stats", {})
                if scoped_codex_run():
                    stats = scoped_playwright_stats(stats)
                executed = (
                    int(stats.get("expected", 0))
                    + int(stats.get("unexpected", 0))
                    + int(stats.get("flaky", 0))
                )
                reported_case_title = (
                    reported_playwright_case_title(report) if case_title else None
                )
                selected_case_complete = case_coverage_complete(
                    executed,
                    stats.get("skipped", 0),
                    case_title,
                    reported_case_title,
                )
                metadata_native_proof = None
                if name == "rust-core-native-metadata-prototype.spec.ts":
                    from ci_metadata_rust_browser import browser_case_proof

                    metadata_native_proof = browser_case_proof(report)
                    selected_case_complete = (
                        selected_case_complete and metadata_native_proof["complete"]
                    )
                if name == "rust-core-initial-startup.spec.ts":
                    from ci_metadata_rust_browser import startup_browser_case_proof

                    metadata_native_proof = startup_browser_case_proof(report)
                    selected_case_complete = (
                        selected_case_complete and metadata_native_proof["complete"]
                    )
                if name == "rust-core-first-session.spec.ts":
                    from ci_metadata_rust_browser import (
                        first_session_browser_case_proof,
                    )

                    metadata_native_proof = first_session_browser_case_proof(report)
                    selected_case_complete = (
                        selected_case_complete and metadata_native_proof["complete"]
                    )
                if name == "rust-core-native-recovery-port.spec.ts":
                    from ci_metadata_rust_browser import (
                        native_recovery_browser_case_proof,
                    )

                    metadata_native_proof = native_recovery_browser_case_proof(report)
                    selected_case_complete = (
                        selected_case_complete and metadata_native_proof["complete"]
                    )
                if name == "rust-core-activechat-send.spec.ts":
                    from ci_metadata_rust_browser import activechat_browser_case_proof

                    metadata_native_proof = activechat_browser_case_proof(report)
                    selected_case_complete = (
                        selected_case_complete and metadata_native_proof["complete"]
                    )
                if name == "rust-core-new-chat-send.spec.ts":
                    from ci_metadata_rust_browser import new_chat_browser_case_proof

                    metadata_native_proof = new_chat_browser_case_proof(report)
                    selected_case_complete = (
                        selected_case_complete and metadata_native_proof["complete"]
                    )
                if paired:
                    selected_case_complete = (
                        selected_case_complete and paired_case_proof(report)
                    )
                results.append(
                    {
                        "spec": name,
                        "accounts": account_evidence,
                        "exit_code": result.returncode if selected_case_complete else 1,
                        "coverage_complete": selected_case_complete,
                        "case_title": case_title,
                        "reported_case_title": (
                            None if scoped_codex_run() and reported_case_title != case_title
                            else reported_case_title
                        ),
                        "coverage_scope": "single-case" if case_title else "full-spec",
                        "stats": stats,
                        "error": (
                            "Selected cases were skipped; coverage is incomplete"
                            if stats.get("skipped", 0)
                            else "Case filter did not select exactly one test"
                            if case_title and executed != 1
                            else "Playwright reported a different case title"
                            if case_title and reported_case_title != case_title
                            else None
                            if executed
                            else "No tests executed; skipped coverage is not a pass"
                        ),
                    }
                )
                spec_result = results[-1]
                if metadata_native_proof is not None:
                    spec_result["metadata_native_proof"] = metadata_native_proof
                    if not metadata_native_proof["complete"]:
                        spec_result["error"] = (
                            "The genuine ActiveChat send/follow-up/cancel case requires exactly one passed result with integer retry zero"
                            if name == "rust-core-activechat-send.spec.ts"
                            else (
                                "All twenty-four genuine native recovery browser cases require exactly one passed result with integer retry zero"
                                if name == "rust-core-native-recovery-port.spec.ts"
                                else (
                                    "All four genuine first-session browser cases require exactly one passed result with integer retry zero"
                                    if name == "rust-core-first-session.spec.ts"
                                    else "All fifteen genuine metadata browser cases lack complete passed observations"
                                )
                            )
                        )
                        if name == "rust-core-new-chat-send.spec.ts":
                            spec_result["error"] = (
                                "The genuine first-request/native-route/follow-up/cancel case requires exactly one passed result with integer retry zero"
                            )
                if web_search_capture is not None:
                    spec_result["web_search_diagnostics"] = (
                        web_search_capture.summarize(
                            report,
                            WEB / "test-results" / f"ci-{index}",
                        )
                    )
                if accountability_cleanup_error:
                    results.append(
                        {
                            "suite": "storage-accountability-cleanup",
                            "exit_code": 1,
                            "failure": accountability_cleanup_error,
                        }
                    )
                if accountability_retention_error:
                    results.append(
                        {
                            "suite": "storage-accountability-private-evidence",
                            "exit_code": 1,
                            "failure": accountability_retention_error,
                        }
                    )
                # Playwright may exit successfully after a retry. Retain the first
                # failed receipt attempt's bounded API window in that case too.
                if name in {
                    "storage-recovery-canonical-receipts.spec.ts",
                    "native-cache-selected-tools.spec.ts",
                    "cli-authored-results.spec.ts",
                } or (
                    name == "voice-call.spec.ts"
                    and case_title == VOICE_CLEANUP_CASE_TITLE
                ):
                    try:
                        spec_result["recovery_api_trace"] = (
                            capture_recovery_receipt_api_diagnostics(report, index)
                        )
                    except (
                        OSError,
                        RuntimeError,
                        subprocess.SubprocessError,
                        ValueError,
                    ) as exc:
                        spec_result["recovery_api_trace_error"] = type(exc).__name__
                if spec_result["exit_code"] and not (
                    artifact or component or node_probe_only
                ):
                    if name in {
                        "storage-recovery-replay.spec.ts",
                        "storage-recovery-canonical-receipts.spec.ts",
                        "native-cache-selected-tools.spec.ts",
                    }:
                        try:
                            spec_result["recovery_ai_trace"] = (
                                capture_recovery_ai_diagnostics(report, index)
                            )
                        except (
                            OSError,
                            RuntimeError,
                            subprocess.SubprocessError,
                            ValueError,
                        ) as exc:
                            spec_result["recovery_ai_trace_error"] = type(exc).__name__
                    try:
                        capture_failed_spec_diagnostics(index)
                    except (RuntimeError, subprocess.TimeoutExpired) as exc:
                        spec_result["diagnostic_error"] = str(exc)
                if name in CAPACITY_WORKLOAD_SPECS and spec_result["exit_code"] == 0:
                    try:
                        results.append(
                            run_storage_capacity(
                                identity_start=0
                                if name == TARGET_SMOKE_SPEC
                                else browser_account_count(specs),
                                full=name == "storage-capacity-target.spec.ts",
                                target_smoke=name == TARGET_SMOKE_SPEC,
                                calibration=name
                                == "storage-capacity-calibration.spec.ts",
                            )
                        )
                    except Exception as exc:
                        results.append(
                            {
                                "suite": "storage-capacity",
                                "exit_code": 1,
                                "failure": f"{type(exc).__name__}: {exc}",
                            }
                        )
        finally:
            if paired_profile is not None:
                paired_profile.close()
            for paths in reversed(billing_fixtures):
                try:
                    cleanup_storage_billing_fixture(paths)
                except (
                    OSError,
                    RuntimeError,
                    subprocess.SubprocessError,
                    ValueError,
                ) as exc:
                    results.append(
                        {
                            "suite": "storage-billing-fixture-cleanup",
                            "exit_code": 1,
                            "failure": type(exc).__name__,
                        }
                    )
            for process in (child, app_server):
                if process is not None:
                    process.terminate()
                    try:
                        process.wait(timeout=15)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.wait()
    return results


def scoped_playwright_stats(stats):
    """Keep only bounded counts from the candidate's Playwright report."""
    counts = {}
    for name in ("expected", "unexpected", "flaky", "skipped"):
        count = stats.get(name, 0) if isinstance(stats, dict) else None
        if type(count) is not int or not 0 <= count <= 1000:
            raise RuntimeError("Invalid scoped Playwright statistics")
        counts[name] = count
    return counts


def capture_failed_spec_diagnostics(index):
    """Keep the failure's server evidence before the next fresh login replaces it."""
    # The scoped lane has one spec. The immutable cleanup runner collects
    # finite status after it, without reading raw service logs.
    if scoped_codex_run():
        return
    env = {**os.environ, "CI_DIAGNOSTIC_LABEL": f"spec-{index}"}
    result = subprocess.run(
        [sys.executable, str(Path(__file__).with_name("ci_environment.py")), "logs"],
        env=env,
        capture_output=True,
        timeout=90,
    )
    if result.returncode:
        raise RuntimeError("Failed to retain bounded per-spec stack diagnostics")


def capture_recovery_ai_diagnostics(
    report: dict, index: int
) -> list[dict[str, object]]:
    """Retain only failed recovery cases' AI logs; expose stack locations alone."""
    private = RESULTS / "ci-private"
    private.mkdir(parents=True, exist_ok=True, mode=0o700)
    if private.is_symlink():
        raise RuntimeError("Recovery diagnostics require the runner-private directory")
    private.chmod(0o700)
    summaries: list[dict[str, object]] = []
    for suite in report.get("suites", []):
        for spec in suite.get("specs", []):
            for test in spec.get("tests", []):
                for result in test.get("results", []):
                    if result.get("status") != "failed":
                        continue
                    if len(summaries) >= 8:
                        return summaries
                    start_text = result.get("startTime", "")
                    duration = result.get("duration")
                    try:
                        start = datetime.fromisoformat(
                            start_text.replace("Z", "+00:00")
                        )
                        if (
                            start.tzinfo is None
                            or start.utcoffset() != timedelta(0)
                            or type(duration) is not int
                            or not 0 <= duration <= 600_000
                        ):
                            raise ValueError("invalid failed-case window")
                    except (AttributeError, TypeError, ValueError):
                        summaries.append(
                            {
                                "exception_class": "ValueError",
                                "function": "none",
                                "line": 0,
                            }
                        )
                        continue
                    since = (
                        (start - timedelta(seconds=2))
                        .astimezone(timezone.utc)
                        .isoformat()
                    )
                    until = (
                        (start + timedelta(milliseconds=duration, seconds=5))
                        .astimezone(timezone.utc)
                        .isoformat()
                    )
                    filename = (
                        private
                        / f"recovery-ai-spec-{index}-result-{len(summaries)}.log"
                    )
                    try:
                        completed = compose(
                            "logs",
                            "--no-color",
                            "--since",
                            since,
                            "--until",
                            until,
                            "--tail",
                            "2000",
                            "ai-worker",
                            capture=True,
                            timeout=90,
                        )
                        output = (
                            completed.stdout
                            if isinstance(completed.stdout, str)
                            else ""
                        )
                    except subprocess.CalledProcessError as exc:
                        output = exc.stderr if isinstance(exc.stderr, str) else ""
                    # Full fixture diagnostics remain private and bounded on both axes.
                    lines = output.splitlines()[-2000:]
                    bounded = "\n".join(lines).encode("utf-8")[-200_000:]
                    descriptor = os.open(
                        filename,
                        os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                        0o600,
                    )
                    with os.fdopen(descriptor, "wb") as output:
                        os.fchmod(output.fileno(), 0o600)
                        output.write(bounded)
                    frames = re.findall(
                        r'File "[^"\n]+", line ([0-9]{1,6}), in ([A-Za-z_][A-Za-z_0-9]{0,79})',
                        bounded.decode("utf-8", "replace"),
                    )
                    classes = re.findall(
                        r"(?m)(?:^|[\s|])([A-Za-z_][A-Za-z_0-9.]{0,75}(?:Error|Exception))(?::|\s*$)",
                        bounded.decode("utf-8", "replace"),
                    )
                    line, function = frames[-1] if frames else ("0", "none")
                    summaries.append(
                        {
                            "exception_class": classes[-1] if classes else "none",
                            "function": function,
                            "line": int(line),
                        }
                    )
    return summaries


def _fixture_final_publication_summary(
    output: str,
) -> tuple[list[dict[str, object]], bool]:
    """Read only fixed fixture publication facts; discard all worker log bytes."""
    events = []
    truncated = False
    for row in output.splitlines()[-2000:]:
        start = row.find("{")
        if start < 0 or len(row) > 65_536:
            continue
        try:
            record = json.loads(row[start:])
        except (ValueError, TypeError):
            continue
        if (
            not isinstance(record, dict)
            or record.get("name") != "backend.apps.ai.testing.mock_replay"
        ):
            continue
        message = record.get("message")
        match = (
            re.fullmatch(
                r"Fixture final publication stage=(begin|complete) success=(none|true|false)",
                message,
            )
            if isinstance(message, str)
            else None
        )
        if not match or (match[1] == "begin") != (match[2] == "none"):
            continue
        if len(events) == 8:
            truncated = True
            continue
        events.append(
            {
                "stage": match[1],
                "success": {"none": None, "true": True, "false": False}[match[2]],
            }
        )
    return events, truncated


def capture_recovery_receipt_api_diagnostics(
    report: dict, index: int
) -> list[dict[str, object]]:
    """Retain bounded API logs for only allowlisted receipt and cache cases."""
    authored_title = "saved authored results preserve all admitted typed records through fresh CLI reads"
    titles = {
        "legacy connection preserves typed rows while completing the existing v1 final job",
        "saved code embed and version diff replay with canonical ciphertext acknowledgements",
        "native cache keeps selected math tools and settled billing across five chat turns",
        authored_title,
        VOICE_CLEANUP_CASE_TITLE,
    }
    private = RESULTS / "ci-private"
    private.mkdir(parents=True, exist_ok=True, mode=0o700)
    if private.is_symlink():
        raise RuntimeError(
            "Recovery API diagnostics require the runner-private directory"
        )
    private.chmod(0o700)
    summaries: list[dict[str, object]] = []

    def nested_suites(suites):
        for suite in suites:
            yield suite
            yield from nested_suites(suite.get("suites", []))

    for suite in nested_suites(report.get("suites", [])):
        for spec in suite.get("specs", []):
            if spec.get("title") not in titles:
                continue
            tail_lines = 8000 if spec.get("title") == authored_title else 2000
            for test in spec.get("tests", []):
                for result in test.get("results", []):
                    if result.get("status") not in {"failed", "timedOut"}:
                        continue
                    if len(summaries) >= 4:
                        return summaries
                    start_text, duration = (
                        result.get("startTime", ""),
                        result.get("duration"),
                    )
                    try:
                        start = datetime.fromisoformat(
                            start_text.replace("Z", "+00:00")
                        )
                        if (
                            start.tzinfo is None
                            or start.utcoffset() != timedelta(0)
                            or type(duration) is not int
                            or not 0 <= duration <= 600_000
                        ):
                            raise ValueError("invalid failed-case window")
                    except (AttributeError, TypeError, ValueError):
                        summaries.append(
                            {
                                "exception_class": "ValueError",
                                "function": "none",
                                "line": 0,
                            }
                        )
                        continue
                    since = (
                        (start - timedelta(seconds=2))
                        .astimezone(timezone.utc)
                        .isoformat()
                    )
                    until = (
                        (start + timedelta(milliseconds=duration, seconds=5))
                        .astimezone(timezone.utc)
                        .isoformat()
                    )
                    completed = compose(
                        "logs",
                        "--no-color",
                        "--since",
                        since,
                        "--until",
                        until,
                        "--tail",
                        str(tail_lines),
                        "api",
                        capture=True,
                        timeout=90,
                    )
                    output = (
                        completed.stdout if isinstance(completed.stdout, str) else ""
                    )
                    diagnostic_lines = output.splitlines()[-tail_lines:]
                    diagnostic_text = "\n".join(diagnostic_lines)
                    bounded = diagnostic_text.encode("utf-8")[-tail_lines * 100 :]
                    filename = (
                        private
                        / f"recovery-api-spec-{index}-result-{len(summaries)}.log"
                    )
                    descriptor = os.open(
                        filename,
                        os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                        0o600,
                    )
                    with os.fdopen(descriptor, "wb") as retained:
                        os.fchmod(retained.fileno(), 0o600)
                        retained.write(bounded)
                    # Extract the fixed public fields before the private byte cap
                    # trims an early failure out of a noisy failed-case window.
                    safe_text = diagnostic_text
                    frames = re.findall(
                        r'File "[^"\n]+", line ([0-9]{1,6}), in ([A-Za-z_][A-Za-z_0-9]{0,79})',
                        safe_text,
                    )
                    classes = re.findall(
                        r"(?m)(?:^|[\s|])([A-Za-z_][A-Za-z_0-9.]{0,75}(?:Error|Exception))(?::|\s*$)",
                        safe_text,
                    )
                    line, function = frames[-1] if frames else ("0", "none")
                    summary = {
                        "exception_class": classes[-1] if classes else "none",
                        "function": function,
                        "line": int(line),
                    }
                    if spec.get("title") == authored_title:
                        publication_error = None
                        try:
                            publication_log = compose(
                                "logs",
                                "--no-color",
                                "--since",
                                since,
                                "--until",
                                until,
                                "--tail",
                                "2000",
                                "ai-worker",
                                capture=True,
                                timeout=90,
                            )
                            publication_output = (
                                publication_log.stdout
                                if isinstance(publication_log.stdout, str)
                                else ""
                            )
                            publication_events, publication_truncated = (
                                _fixture_final_publication_summary(publication_output)
                            )
                        except (
                            OSError,
                            RuntimeError,
                            subprocess.SubprocessError,
                        ) as exc:
                            publication_events, publication_truncated = [], False
                            error_name = type(exc).__name__
                            publication_error = (
                                error_name
                                if error_name
                                in {
                                    "OSError",
                                    "FileNotFoundError",
                                    "PermissionError",
                                    "RuntimeError",
                                    "SubprocessError",
                                    "CalledProcessError",
                                    "TimeoutExpired",
                                }
                                else "other"
                            )
                        structured = None
                        recovery_failure = None
                        delivery_stages = []
                        delivery_truncated = False
                        protocol_rejections = []
                        stage_names = {
                            "final_received",
                            "jobs_begin",
                            "jobs_result",
                            "outputs_begin",
                            "outputs_result",
                            "final_send",
                        }
                        exception_names = {
                            "none",
                            "other",
                            "RuntimeError",
                            "ValueError",
                            "TypeError",
                            "PermissionError",
                            "TimeoutError",
                            "ConnectionError",
                            "WebSocketDisconnect",
                            "ChatRecoveryProtocolError",
                            "ReadTimeout",
                            "PoolTimeout",
                            "WriteTimeout",
                            "ConnectTimeout",
                            "ConnectError",
                            "ReadError",
                            "RemoteProtocolError",
                            "AttributeError",
                            "KeyError",
                            "IndexError",
                            "JSONDecodeError",
                            "HTTPException",
                        }
                        stage_codes = {
                            "none",
                            "other",
                            "forbidden",
                            "not_found",
                            "invalid_request",
                            "lease_conflict",
                            "transaction_failed",
                        }
                        rejection_codes = stage_codes | {
                            "internal_error",
                            "invalid_operation",
                            "chat_not_found",
                            "recovery_job_not_found",
                            "recovery_output_not_found",
                            "invalid_owner",
                            "invalid_device",
                            "invalid_protocol",
                        }
                        for row in diagnostic_lines:
                            # Container JSON rows escape traceback newlines/quotes.
                            # Decode only bounded rows; never return their messages.
                            json_start = row.find("{")
                            if json_start < 0 or len(row) > 65_536:
                                continue
                            try:
                                record = json.loads(row[json_start:])
                            except (ValueError, TypeError):
                                continue
                            if not isinstance(record, dict):
                                continue
                            message = record.get("message")
                            if isinstance(message, str):
                                stage_match = re.fullmatch(
                                    r"Final stream delivery stage=([a-z_]{1,32}) device=([0-9]{1,3}) "
                                    r"success=(true|false|none) exception=([A-Za-z_][A-Za-z_0-9]{0,79}) code=([a-z_]{1,80})",
                                    message,
                                )
                                if (
                                    record.get("name")
                                    == "backend.core.api.app.routes.websockets"
                                    and stage_match
                                    and stage_match[1] in stage_names
                                    and int(stage_match[2]) <= 128
                                ):
                                    if len(delivery_stages) < 64:
                                        event = {
                                            "stage": stage_match[1],
                                            "device": int(stage_match[2]),
                                            "success": {
                                                "true": True,
                                                "false": False,
                                                "none": None,
                                            }[stage_match[3]],
                                        }
                                        event["exception_class"] = (
                                            stage_match[4]
                                            if stage_match[4] in exception_names
                                            else "other"
                                        )
                                        event["code"] = (
                                            stage_match[5]
                                            if stage_match[5] in stage_codes
                                            else "other"
                                        )
                                        delivery_stages.append(event)
                                    else:
                                        delivery_truncated = True
                                rejection = re.fullmatch(
                                    r"Chat recovery transaction rejected: operation=(list_available_jobs|list_pending_outputs) "
                                    r"code=([a-z_]{1,100}) status=([45][0-9]{2})",
                                    message,
                                )
                                if (
                                    record.get("name")
                                    == "backend.core.api.app.services.chat_recovery_service"
                                    and rejection
                                    and len(protocol_rejections) < 16
                                ):
                                    protocol_rejections.append(
                                        {
                                            "operation": rejection[1],
                                            "code": rejection[2]
                                            if rejection[2] in rejection_codes
                                            else "other",
                                            "status": int(rejection[3]),
                                        }
                                    )
                            if not isinstance(record.get("exc_info"), str):
                                continue
                            trace = record["exc_info"]
                            trace_frames = re.findall(
                                r'File "[^"\n]+", line ([0-9]{1,6}), in ([A-Za-z_][A-Za-z_0-9]{0,79})',
                                trace,
                            )
                            trace_classes = re.findall(
                                r"(?m)(?:^|[\s|])([A-Za-z_][A-Za-z_0-9.]{0,75}(?:Error|Exception))(?::|\s*$)",
                                trace,
                            )
                            if not trace_frames or not trace_classes:
                                continue
                            trace_line, trace_function = trace_frames[-1]
                            structured = {
                                "exception_class": trace_classes[-1],
                                "function": trace_function,
                                "line": int(trace_line),
                            }
                            logger_name, message = (
                                record.get("name"),
                                record.get("message"),
                            )
                            if logger_name in {
                                "backend.core.api.app.services.chat_recovery_service",
                                "backend.core.api.app.routes.handlers.websocket_handlers.chat_recovery_job_handlers",
                            } or (
                                logger_name == "backend.core.api.app.routes.websockets"
                                and isinstance(message, str)
                                and message.startswith(
                                    ("AI Stream Listener:", "Foreground recovery")
                                )
                            ):
                                recovery_failure = structured
                        # Recovery/listener failures take precedence over later
                        # unrelated exporter/DNS errors in the same bounded tail.
                        summary = recovery_failure or structured or summary
                        summary["final_delivery_stages"] = delivery_stages
                        summary["final_delivery_truncated"] = delivery_truncated
                        summary["fixture_final_publications"] = publication_events
                        summary["fixture_publication_truncated"] = publication_truncated
                        if publication_error is not None:
                            summary["fixture_publication_capture_error"] = (
                                publication_error
                            )
                        if protocol_rejections:
                            summary["recovery_protocol_rejections"] = (
                                protocol_rejections
                            )
                    # Raw windows stay runner-private. Boolean cache failures
                    # have no traceback, so deliver only fixed stage names.
                    cache_stages = []
                    for stage, pattern in (
                        (
                            "current_message_save_failure",
                            r"Failed to save message [^\r\n]{1,150} to cache or update versions",
                        ),
                        (
                            "client_history_recache_failure",
                            r"Failed to replace AI history for chat ",
                        ),
                        (
                            "ai_history_append_failure",
                            r"Failed to save vault-encrypted message to AI cache",
                        ),
                        (
                            "messages_version_failure",
                            r"Failed to (?:set explicit messages_v|increment messages_v)",
                        ),
                        (
                            "chat_score_failure",
                            r"Failed to update last_edited_overall_timestamp",
                        ),
                    ):
                        if re.search(pattern, safe_text):
                            cache_stages.append(stage)
                    if cache_stages:
                        summary["cache_failure_stages"] = cache_stages
                    recache_failures = re.findall(
                        r"Failed to replace AI history for chat [^:\r\n]{1,150}: "
                        r"([A-Za-z_][A-Za-z_0-9]{0,79})"
                        r"(?:; operation=(delete|prior_row_prepare|prior_row_encrypt|"
                        r"prior_row_append|current_row_append))?",
                        safe_text,
                    )
                    if recache_failures:
                        exception_class, operation = recache_failures[-1]
                        if summary["exception_class"] == "none":
                            summary["exception_class"] = exception_class
                        summary["cache_recache_exception_class"] = exception_class
                        if operation:
                            summary["cache_recache_operation"] = operation
                    summaries.append(summary)
    return summaries


def sanitize_archive_probe_failure(stderr: str) -> str:
    """Expose frame/class, plus only the fixed legacy actor schema diagnosis."""
    frames = re.findall(
        r'File "/app/[^"\n]+", line ([0-9]{1,6}), in ([A-Za-z_][A-Za-z_0-9]{0,79})',
        stderr,
    )
    line, function = frames[-1] if frames else ("unknown", "unknown")
    terminal = stderr.strip().splitlines()[-1] if stderr.strip() else ""
    error_type_match = re.match(
        r"([A-Za-z_][A-Za-z_0-9.]{0,75}(?:Error|Exception))(?::|$)", terminal
    )
    error_type = error_type_match.group(1) if error_type_match else "unknown"
    result = f"Disposable archive DB/S3 transaction probe failed at {function}:{line} ({error_type})"
    if function == "_legacy_claim_fixture_user" and error_type == "RuntimeError":
        match = re.fullmatch(
            r"RuntimeError: Synthetic legacy claim actor creation failed "
            r"status=([0-9]{3}) code=([A-Z0-9_]{1,48}|unknown) "
            r"field=(id|email|password|status|role|hashed_email|account_id|unknown)",
            terminal,
        )
        if match:
            result += (
                f" status={match.group(1)} code={match.group(2)} field={match.group(3)}"
            )
    return result


def retain_capacity_failure_rows(results_path: Path, private: Path) -> int:
    """Keep only bounded worker failures in an explicitly private CI artifact."""
    if not results_path.is_file() or results_path.is_symlink():
        return 0
    rows = []
    with results_path.open(encoding="utf-8") as source:
        for line in source:
            if len(rows) >= 20:
                break
            if len(line) > 4096:
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError:
                continue
            if not isinstance(row, dict) or row.get("kind") != "failure":
                continue
            retained = {
                name: str(row.get(name, ""))[:200]
                for name in ("phase", "error_class", "source_location", "reason")
            }
            if isinstance(row.get("response_status"), str) and row[
                "response_status"
            ] in {"completed", "waiting_for_user", "missing", "other"}:
                retained["response_status"] = row["response_status"]
            for name, upper_bound in (
                ("callback_count", 1000),
                ("expected_revision", 1_000_000),
            ):
                value = row.get(name)
                minimum = 0 if name == "callback_count" else 1
                if type(value) is int and minimum <= value <= upper_bound:
                    retained[name] = value
            rows.append(retained)
    if not rows:
        return 0
    if not private.is_dir() or private.is_symlink():
        raise RuntimeError("Capacity private diagnostic directory is unavailable")
    destination = (
        _private_evidence_dir("ci-capacity-private") / "capacity-failure-rows.jsonl"
    )
    descriptor = os.open(
        destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600
    )
    with os.fdopen(descriptor, "w", encoding="utf-8") as output:
        os.fchmod(output.fileno(), 0o600)
        for row in rows:
            output.write(json.dumps(row, separators=(",", ":")) + "\n")
    return len(rows)


def verify_capacity_admission(full: bool, environment: dict) -> None:
    """Reject a target job before account provisioning unless 500 slots are real."""
    if not full:
        return
    capacity = environment.get("storage_capacity") or {}
    admission = environment.get("target_capacity_admission") or {}
    if (
        admission.get("worker_slots") != 500
        or capacity.get("worker_slots") != 500
        or capacity.get("worker_replicas") != 125
        or capacity.get("observed_worker_processes") != 500
    ):
        raise RuntimeError(
            "Full capacity target lacks measured 500-slot isolated admission"
        )


def load_subject_capacity_target():
    """Load the reconstructed subject module, never a pinned tooling package."""
    source = ROOT / "backend/shared/testing/capacity_target.py"
    if (
        source.is_symlink()
        or not source.is_file()
        or not source.resolve().is_relative_to(ROOT.resolve())
    ):
        raise RuntimeError("Capacity target subject source unavailable")
    spec = importlib.util.spec_from_file_location(
        "openmates_ci_subject_capacity_target", source
    )
    if spec is None or spec.loader is None:
        raise RuntimeError("Capacity target subject source cannot be loaded")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def run_storage_capacity(
    *,
    identity_start: int,
    full: bool,
    calibration: bool = False,
    target_smoke: bool = False,
) -> dict:
    """Run a small pilot or explicit full target on the disposable isolated stack."""
    private = RESULTS / "ci-private"
    version_adapter = ROOT / "scripts/storage_capacity_version_adapter.mjs"
    page_adapter = ROOT / "scripts/storage_capacity_page_adapter.mjs"
    for adapter in (version_adapter, page_adapter):
        if not adapter.is_file():
            raise RuntimeError(
                "Capacity output adapter missing before account provisioning"
            )
    cli = ROOT / "frontend/packages/openmates-cli"
    if not (cli / "dist/index.js").is_file():
        raise RuntimeError(
            "Capacity run requires the isolated CLI build; submit CI with prepare_cli=true"
        )
    helper_build = subprocess.run(
        [
            "pnpm",
            "exec",
            "tsup",
            "src/crypto.ts",
            "src/objectSlugs.ts",
            "--format",
            "esm",
            "--out-dir",
            "dist/capacity-helpers",
        ],
        cwd=cli,
        capture_output=True,
        text=True,
    )
    if helper_build.returncode or not all(
        (cli / "dist/capacity-helpers" / name).is_file()
        for name in ("crypto.js", "objectSlugs.js")
    ):
        raise RuntimeError("Failed to build test-only CLI crypto helpers")
    try:
        archive_probe = compose(
            "exec",
            "-T",
            "api",
            "python",
            "/app/scripts/storage_archive_integration.py",
            capture=True,
            timeout=300,
        )
    except subprocess.CalledProcessError as exc:
        # compose(check=True) raises before the returncode branch below. Keep
        # the full traceback private and publish only source location/type.
        stderr = exc.stderr if isinstance(exc.stderr, str) else ""
        (private / "capacity-archive-probe.stderr.log").write_text(
            stderr[-200_000:],
            encoding="utf-8",
        )
        raise RuntimeError(sanitize_archive_probe_failure(stderr)) from None
    try:
        archive_probe_receipt = json.loads(archive_probe.stdout.splitlines()[-1])
    except (IndexError, json.JSONDecodeError) as exc:
        raise RuntimeError(
            "Disposable archive probe omitted a bounded JSON receipt"
        ) from exc
    if archive_probe_receipt.get("passed") is not True:
        raise RuntimeError("Disposable archive DB/S3 transaction probe was incomplete")
    (RESULTS / "ci-storage-archive-probe.json").write_text(
        json.dumps(archive_probe_receipt, indent=2),
        encoding="utf-8",
    )
    environment = json.loads((RESULTS / "ci-environment.json").read_text())
    capacity = environment.get("storage_capacity") or {}
    if (
        capacity.get("provider_network") != "internal"
        or capacity.get("provider_credentials") != "absent"
    ):
        raise RuntimeError(
            "Capacity run lacks independent zero-inference network proof"
        )
    if full and target_smoke:
        raise RuntimeError(
            "Full capacity target and target smoke are distinct selectors"
        )
    target_mode = full or target_smoke
    users = (
        int(os.environ.get("CI_STORAGE_CAPACITY_TARGET_SMOKE_USERS", "2"))
        if target_smoke
        else int(
            os.environ.get(
                "CI_STORAGE_CAPACITY_USERS",
                "1000" if full else "8" if calibration else "2",
            )
        )
    )
    concurrency = (
        int(os.environ.get("CI_STORAGE_CAPACITY_TARGET_SMOKE_CONCURRENCY", "2"))
        if target_smoke
        else int(
            os.environ.get(
                "CI_STORAGE_CAPACITY_CONCURRENCY",
                "500" if full else "4" if calibration else "2",
            )
        )
    )
    if calibration and (full or users != 8 or concurrency != 4):
        raise RuntimeError(
            "Capacity calibration requires exact eight-user, four-slot pilot"
        )
    if full and (users != 1000 or concurrency != 500):
        raise RuntimeError(
            "Full capacity mode requires 1000 users and 500 worker slots"
        )
    if target_smoke and (not 1 <= users <= 8 or not 1 <= concurrency <= min(users, 4)):
        raise RuntimeError("Target-path smoke dimensions exceed bounded CI scope")
    if target_smoke and capacity.get("worker_slots") != concurrency:
        raise RuntimeError("Target-path smoke lacks its declared isolated worker slots")
    verify_capacity_admission(full, environment)
    profile = os.environ.get("CI_STORAGE_CAPACITY_PROFILE", "accelerated")
    if profile not in {"accelerated", "burst", "sustained"}:
        raise RuntimeError("Unsupported capacity rate profile")
    states = []
    target_owners = {}
    target_profile = json.loads(COMPOSE_PATH.read_text()) if target_mode else None
    target_cms_token = cms_admin_token(target_profile) if target_mode else None
    for index in range(users):
        account = provision_account(
            100 + index, identity_index=identity_start + index, cli_slot=14
        )
        states.append(
            {"state_dir": account["OPENMATES_STATE_DIR"], "allowlisted": True}
        )
        if target_mode:
            email = account.get("OPENMATES_TEST_ACCOUNT_EMAIL", "")
            if (
                not isinstance(email, str)
                or not email.startswith("ci-")
                or not email.endswith("@example.com")
            ):
                raise RuntimeError("Capacity target account identity unavailable")
            hashed = base64.b64encode(
                hashlib.sha256(email.strip().lower().encode()).digest()
            ).decode()
            query = urllib.parse.urlencode(
                {
                    "filter[hashed_email][_eq]": hashed,
                    "fields": "id,email,hashed_email",
                    "limit": "2",
                }
            )
            matches = request(
                "http://localhost:8055/users?" + query, token=target_cms_token
            ).get("data", [])
            if (
                len(matches) != 1
                or matches[0].get("hashed_email") != hashed
                or matches[0].get("email") != hashed[:64] + "@example.com"
            ):
                raise RuntimeError("Capacity target account did not resolve uniquely")
            owner = matches[0].get("id")
            try:
                if str(uuid.UUID(owner, version=4)) != owner:
                    raise ValueError("noncanonical UUID")
            except (ValueError, TypeError, AttributeError) as exc:
                raise RuntimeError("Capacity target account ID invalid") from exc
            if owner in target_owners:
                raise RuntimeError("Capacity target account was reused")
            target_owners[owner] = index
    states_path = private / "capacity-states.json"
    states_path.write_text(json.dumps(states), encoding="utf-8")
    states_path.chmod(0o600)
    metrics_before = _capacity_runtime_metrics()
    calibration_before = (
        _capacity_calibration_snapshot(environment) if calibration else None
    )
    plan_path = private / "capacity-plan.json"
    results_path = private / "capacity-results.jsonl"
    report_path = RESULTS / "ci-storage-capacity.json"
    plan_cmd = [
        sys.executable,
        "scripts/storage_capacity.py",
        "plan",
        "--plan",
        str(plan_path),
        "--users",
        str(users),
        "--concurrency",
        str(concurrency),
        "--profile",
        profile,
    ]
    if profile == "sustained":
        duration = int(os.environ.get("CI_STORAGE_CAPACITY_DURATION_SECONDS", "900"))
        if not 1 <= duration <= 86400:
            raise RuntimeError("Capacity paced duration must be 1..86400 seconds")
        plan_cmd.extend(["--duration-seconds", str(duration)])
    if not target_mode:
        pilot_rounds = int(os.environ.get("CI_STORAGE_CAPACITY_PILOT_ROUNDS", "30"))
        if calibration and pilot_rounds != 30:
            raise RuntimeError(
                "Capacity calibration requires 30 replay rounds per user"
            )
        if not 2 <= pilot_rounds <= 100:
            raise RuntimeError("Capacity pilot rounds must be 2..100")
        pilot_artifacts = min(pilot_rounds, 4)
        plan_cmd.extend(
            [
                "--rounds",
                str(pilot_rounds),
                "--embeds",
                str(pilot_artifacts),
                "--versions",
                str(pilot_artifacts),
                "--round-bytes",
                "20000",
                "--pilot",
            ]
        )
    elif target_smoke:
        smoke_rounds = int(
            os.environ.get("CI_STORAGE_CAPACITY_TARGET_SMOKE_ROUNDS", "3")
        )
        smoke_versions = int(
            os.environ.get("CI_STORAGE_CAPACITY_TARGET_SMOKE_VERSIONS", "3")
        )
        if not 2 <= smoke_rounds <= 10 or not 1 <= smoke_versions <= 10:
            raise RuntimeError("Target-path smoke workload exceeds bounded CI scope")
        plan_cmd.extend(
            [
                "--rounds",
                str(smoke_rounds),
                "--embeds",
                str(min(smoke_rounds, 4)),
                "--versions",
                str(smoke_versions),
                "--target-smoke",
            ]
        )
    subprocess.run(plan_cmd, cwd=ROOT, check=True, capture_output=True, text=True)
    if target_mode:
        capacity_target = load_subject_capacity_target()
        plan = json.loads(plan_path.read_text())
        environment = target_profile["services"]["api"]["environment"]
        run_id = environment.get("OPENMATES_CAPACITY_RUN_ID")
        expected_run_id = (
            f"{os.environ['GITHUB_RUN_ID']}:{os.environ.get('GITHUB_RUN_ATTEMPT', '1')}"
        )
        if run_id != expected_run_id:
            raise RuntimeError("Capacity target descriptor run identity unavailable")
        descriptor = capacity_target.sign_descriptor(
            plan,
            target_owners,
            environment["BUILD_COMMIT_SHA"],
            run_id,
            secret=environment["DRAGONFLY_PASSWORD"].encode(),
            ttl=capacity_target.MAX_TTL,
        )
        # The isolated runner installs the signed descriptor directly into its
        # private cache. The API exposes no registration endpoint.
        command = [
            "docker",
            "compose",
            "-f",
            str(COMPOSE_PATH),
            "exec",
            "-T",
            "-e",
            "REDISCLI_AUTH",
            "cache",
            "redis-cli",
            "-x",
            "EVAL",
            "return redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[1])",
            "1",
            capacity_target.CACHE_KEY,
            str(capacity_target.MAX_TTL),
        ]
        installed = subprocess.run(
            command,
            cwd=ROOT,
            env={**os.environ, "REDISCLI_AUTH": environment["DRAGONFLY_PASSWORD"]},
            input=json.dumps(descriptor, separators=(",", ":")),
            text=True,
            capture_output=True,
            timeout=30,
        )
        if installed.returncode or installed.stdout.strip() != "OK":
            raise RuntimeError("Capacity target descriptor installation failed")
    run_env = {
        **os.environ,
        "OPENMATES_CAPACITY_STATES_JSON": str(states_path),
        "OPENMATES_CAPACITY_VERSION_ADAPTER": str(version_adapter),
        "OPENMATES_CAPACITY_PAGE_ADAPTER": str(page_adapter),
        "OPENMATES_CAPACITY_API_URL": API,
        "OPENMATES_CAPACITY_CLIENT_REPLAY": "1",
        "OPENMATES_CAPACITY_NETWORK_DENY": "confirmed",
        "OPENMATES_CAPACITY_NO_PROVIDER_CREDENTIALS": "confirmed",
    }
    run_cmd = [
        sys.executable,
        "scripts/storage_capacity.py",
        "run",
        "--plan",
        str(plan_path),
        "--results",
        str(results_path),
        "--receipts",
        str(private / "capacity-receipts"),
        "--client-command",
        pinned_node(),
        "scripts/storage_capacity_client.mjs",
    ]
    result = subprocess.run(
        run_cmd, cwd=ROOT, env=run_env, capture_output=True, text=True
    )
    (private / "capacity-run.stderr.log").write_text(
        result.stderr[-200_000:], encoding="utf-8"
    )
    private_failure_rows = retain_capacity_failure_rows(results_path, private)
    metrics_after = _capacity_runtime_metrics()
    calibration_after = (
        _capacity_calibration_snapshot(environment) if calibration else None
    )
    try:
        report = json.loads(result.stdout.splitlines()[-1])
    except (IndexError, json.JSONDecodeError):
        report = {
            "passed": False,
            "failure": "capacity run failed before a complete report",
        }
    report["infrastructure"] = _capacity_metric_delta(metrics_before, metrics_after)
    report["private_failure_rows_retained"] = private_failure_rows
    if full and report["infrastructure"].get("object_store_operations") is None:
        report["passed"] = False
        report["target_achieved"] = False
        report.setdefault("failures", []).append(
            "raw object-store operation counters unavailable"
        )
    report["target_achieved"] = bool(
        full
        and result.returncode == 0
        and report.get("passed") is True
        and report.get("workload_target_met") is True
        and report["infrastructure"].get("object_store_operations") is not None
    )
    report_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    if calibration:
        _write_capacity_calibration_receipt(
            environment,
            report,
            report_path,
            calibration_before,
            calibration_after,
            succeeded=result.returncode == 0,
        )
    return {
        "suite": "storage-capacity-target-smoke"
        if target_smoke
        else "storage-capacity-target"
        if full
        else "storage-capacity-pilot",
        "exit_code": 0 if result.returncode == 0 and report.get("passed") else 1,
        "report": report,
    }


def _container_cgroup_peak(container: str) -> tuple[str, int]:
    """Read aggregate container memory; prefork RSS would count shared pages."""
    for metric, path in (
        ("cgroup_v2_memory_peak", "/sys/fs/cgroup/memory.peak"),
        ("cgroup_v1_max_usage", "/sys/fs/cgroup/memory/memory.max_usage_in_bytes"),
    ):
        result = subprocess.run(
            ["docker", "exec", container, "cat", path],
            capture_output=True,
            text=True,
            timeout=10,
        )
        if result.returncode:
            continue
        value = result.stdout.strip()
        if value.isdecimal() and 0 < int(value) < 2**63:
            return metric, int(value)
    raise RuntimeError("Capacity calibration cannot measure container cgroup peak")


def _capacity_calibration_snapshot(environment: dict) -> dict:
    capacity = environment.get("storage_capacity") or {}
    services = environment.get("services") or {}
    if (
        capacity.get("worker_slots") != 4
        or capacity.get("worker_replicas") != 1
        or capacity.get("observed_worker_processes") != 4
        or "ai-worker" not in services
    ):
        raise RuntimeError(
            "Capacity calibration requires four live isolated prefork slots"
        )
    peaks = {}
    metric = None
    for name, identity in services.items():
        container = identity.get("container") if isinstance(identity, dict) else None
        if not container or name in {"cms-setup", "vault-init", "fixture-init"}:
            continue
        current_metric, peak = _container_cgroup_peak(container)
        if metric is not None and current_metric != metric:
            raise RuntimeError("Capacity calibration mixes memory cgroup versions")
        metric = current_metric
        peaks[name] = peak
    if not peaks or "ai-worker" not in peaks:
        raise RuntimeError("Capacity calibration lacks isolated container peaks")
    docker_root = subprocess.check_output(
        ["docker", "info", "--format", "{{.DockerRootDir}}"],
        text=True,
        timeout=10,
    ).strip()
    if not docker_root or not Path(docker_root).is_dir():
        raise RuntimeError("Capacity calibration cannot measure Docker disk")
    return {
        "metric": metric,
        "peaks": peaks,
        "source_free": shutil.disk_usage(ROOT).free,
        "docker_free": shutil.disk_usage(docker_root).free,
    }


def _capacity_calibration_payload(
    environment: dict, report: dict, before: dict, after: dict, *, succeeded: bool
) -> dict:
    """Construct a private receipt only from a verified isolated workload."""
    counts = report.get("counts") or {}
    provider = report.get("provider") or {}
    hardware = report.get("hardware") or {}
    capacity = environment.get("storage_capacity") or {}
    if (
        not all(
            isinstance(value, dict) for value in (counts, provider, hardware, capacity)
        )
        or not re.fullmatch(r"[a-f0-9]{40}", str(environment.get("source_commit", "")))
        or not re.fullmatch(r"[a-f0-9]{40}", str(environment.get("harness_commit", "")))
        or not str(environment.get("run_id", "")).isdecimal()
        or capacity.get("provider_credentials") != "absent"
        or capacity.get("provider_network") != "internal"
        or capacity.get("worker_slots") != 4
        or capacity.get("worker_replicas") != 1
        or capacity.get("observed_worker_processes") != 4
    ):
        raise RuntimeError(
            "Capacity calibration lacks isolated source and zero-provider identity"
        )
    if (
        not succeeded
        or report.get("passed") is not True
        or report.get("validation_level") != "pilot"
        or counts != {"round": 240, "embed": 32, "version": 32}
        or type(report.get("server_task_peak_concurrency")) is not int
        or report["server_task_peak_concurrency"] < 4
        or type(report.get("task_receipt_count")) is not int
        or report["task_receipt_count"] < 16
        or any(
            provider.get(key) != 0
            for key in ("real_provider_calls", "blocked_provider_calls", "cache_misses")
        )
        or type(provider.get("cache_hits")) is not int
        or provider["cache_hits"] <= 0
        or hardware.get("worker_threads") != 4
        or hardware.get("driver_peak_metric") != "process_rss_peak"
    ):
        raise RuntimeError(
            "Capacity calibration pilot did not pass exact zero-provider four-slot proof"
        )
    if (
        before["metric"] != after["metric"]
        or set(before["peaks"]) != set(after["peaks"])
        or not all(
            after["peaks"][name] >= before["peaks"][name] for name in before["peaks"]
        )
    ):
        raise RuntimeError(
            "Capacity calibration container measurements changed identity"
        )
    idle, sample = (
        hardware.get("driver_idle_peak_bytes"),
        hardware.get("driver_sample_peak_bytes"),
    )
    if (
        any(type(value) is not int or value <= 0 for value in (idle, sample))
        or sample <= idle
    ):
        raise RuntimeError("Capacity calibration lacks sampled capacity-driver RSS")
    operations = sum(counts.values())
    elapsed = report.get("measured_duration_seconds")
    disk_delta = max(
        before["source_free"] - after["source_free"],
        before["docker_free"] - after["docker_free"],
    )
    if (
        type(elapsed) not in (int, float)
        or not 0 < elapsed < 2**31
        or operations <= 0
        or disk_delta <= 0
    ):
        raise RuntimeError(
            "Capacity calibration lacks positive measured duration or disk growth"
        )
    fixed = sum(value for name, value in after["peaks"].items() if name != "ai-worker")
    if fixed <= 0:
        raise RuntimeError("Capacity calibration lacks fixed-stack cgroup peaks")
    return {
        "schema": 2,
        "source_commit": environment["source_commit"],
        "harness_commit": environment["harness_commit"],
        "run_id": environment["run_id"],
        "pilot_passed": True,
        "worker_container_peak_metric": after["metric"],
        "worker_container_peak_bytes": after["peaks"]["ai-worker"],
        "observed_worker_slots": 4,
        "observed_worker_task_receipts": report["task_receipt_count"],
        "driver_peak_metric": "process_rss_peak",
        "driver_idle_peak_bytes": idle,
        "driver_sample_peak_bytes": sample,
        "driver_sample_threads": 4,
        "fixed_stack_peak_metric": "sum_cgroup_memory_peak",
        "fixed_stack_peak_bytes": fixed,
        "observed_source_disk_delta_bytes": before["source_free"]
        - after["source_free"],
        "observed_docker_disk_delta_bytes": before["docker_free"]
        - after["docker_free"],
        "observed_operations": operations,
        "disk_bytes_per_operation": disk_delta / operations,
        "measured_operations_per_second": operations / elapsed,
    }


def _write_capacity_calibration_receipt(
    environment: dict,
    report: dict,
    report_path: Path,
    before: dict,
    after: dict,
    *,
    succeeded: bool,
) -> None:
    receipt = _capacity_calibration_payload(
        environment,
        report,
        before,
        after,
        succeeded=succeeded,
    )
    receipt["pilot_report_sha256"] = hashlib.sha256(
        report_path.read_bytes()
    ).hexdigest()
    receipt["ci_environment_sha256"] = hashlib.sha256(
        (RESULTS / "ci-environment.json").read_bytes()
    ).hexdigest()
    target = RESULTS / "ci-capacity-calibration-private" / "receipt.json"
    target.parent.mkdir(mode=0o700, exist_ok=False)
    descriptor = os.open(
        target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600
    )
    with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
        json.dump(receipt, handle, sort_keys=True)
        handle.write("\n")


def _capacity_runtime_metrics() -> dict:
    """Snapshot objective isolated DB/WAL and object-store counters."""
    import urllib.request

    metrics: dict[str, object] = {}
    try:
        db = compose(
            "exec",
            "-T",
            "cms-database",
            "psql",
            "-U",
            "openmates",
            "-d",
            "openmates",
            "-At",
            "-c",
            "select pg_database_size(current_database()), pg_current_wal_lsn()",
            capture=True,
            timeout=15,
        ).stdout.strip()
        size, lsn = db.split("|", 1)
        metrics["database_bytes"] = int(size)
        high, low = lsn.split("/", 1)
        metrics["wal_position_bytes"] = int(high, 16) * 2**32 + int(low, 16)
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    try:
        ai_container = compose("ps", "-q", "ai-worker", capture=True).stdout.strip()
        if ai_container:
            metrics["ai_worker_memory"] = subprocess.check_output(
                [
                    "docker",
                    "stats",
                    "--no-stream",
                    "--format",
                    "{{.MemUsage}}",
                    ai_container,
                ],
                text=True,
                timeout=10,
            ).strip()
    except (OSError, subprocess.SubprocessError):
        pass
    try:
        with urllib.request.urlopen(
            "http://127.0.0.1:9000/metrics", timeout=5
        ) as response:
            body = response.read(2_000_000).decode("utf-8", "replace")
        operations = 0.0
        matched = False
        for line in body.splitlines():
            if line.startswith("#") or not re.search(
                r"(?i)(s3|object).*(request|operation).*_total", line
            ):
                continue
            try:
                operations += float(line.rsplit(None, 1)[-1])
                matched = True
            except ValueError:
                continue
        if matched:
            metrics["object_store_operations"] = operations
    except (OSError, ValueError):
        pass
    return metrics


def _capacity_metric_delta(before: dict, after: dict) -> dict:
    report = {}
    for key in ("database_bytes", "wal_position_bytes", "object_store_operations"):
        old, new = before.get(key), after.get(key)
        report[key] = (
            new - old
            if isinstance(old, (int, float)) and isinstance(new, (int, float))
            else None
        )
    report["ai_worker_memory_before"] = before.get("ai_worker_memory")
    report["ai_worker_memory_after"] = after.get("ai_worker_memory")
    return report


def pytest_failures(report_path: Path) -> list[str]:
    """Return exact failed test/collector node IDs from pytest-json-report."""
    if not report_path.is_file():
        return []
    report = json.loads(report_path.read_text())
    failed = []
    for section in ("tests", "collectors"):
        for item in report.get(section, []):
            if item.get("outcome") == "failed" and item.get("nodeid"):
                failed.append(item["nodeid"])
    return list(dict.fromkeys(failed))


def main():
    if scoped_codex_run():
        for alias in PROVIDER_KEY_ALIASES:
            os.environ.pop(alias, None)
    require_runner()
    RESULTS.mkdir(exist_ok=True)
    mode = os.environ["CI_TEST_MODE"]
    case_title = os.environ.get("CI_CASE_TITLE", "")
    results = []
    error = None
    proof_dimensions = None
    try:
        if case_title and mode != "e2e":
            raise ValueError("Case filter requires E2E mode")
        if mode not in (
            "pytest",
            "backend-probe",
            "sdk-lockfiles",
            "rust-wasm",
            "rust-native-dev",
            "rust-check",
        ):
            verify_pinned_node_runtime()
        proof_dimensions = configure_proof_dimensions()
        if mode in ("component", "e2e", "artifact", "visual-smoke"):
            reject_inherited_accounts()
            selection = json.loads(os.environ["CI_SPECS_JSON"])
            if mode == "visual-smoke":
                results = run_e2e(selection, visual_smoke=True, results=results)
            else:
                results = run_e2e(
                    selection,
                    artifact=mode == "artifact",
                    component=mode == "component",
                    results=results,
                    **({"case_title": case_title} if case_title else {}),
                )
        elif mode == "rust-native-dev":
            reject_inherited_accounts()
            from ci_native_dev import run

            run(ROOT, results)
        elif mode == "rust-check":
            reject_inherited_accounts()
            from ci_rust_check import run as run_rust_check

            run_rust_check(ROOT, results, json.loads(os.environ["CI_SPECS_JSON"]))
        elif mode == "rust-wasm":
            reject_inherited_accounts()
            from ci_rust_wasm import run

            run(
                ROOT,
                results,
                node=pinned_node(),
                verify_node=verify_pinned_node_runtime,
            )
        elif mode == "sdk-lockfiles":
            reject_inherited_accounts()
            from ci_sdk_lockfiles import run

            run(ROOT, results)
        elif mode == "sdk-conformance":
            reject_inherited_accounts()
            verify_shared_dev_rejected()
            from ci_sdk_conformance import run

            run(ROOT, results, pinned_node(), verify_node=verify_pinned_node_runtime)
        elif mode == "selfhost":
            reject_inherited_accounts()
            from ci_selfhost import run
            from ci_selfhost_contract import validate_targets

            selection = json.loads(os.environ.get("CI_SPECS_JSON", "[]"))
            if selection == ["selfhost-smoke.spec.ts"]:
                run(ROOT, results)
            else:
                run(ROOT, results, target=validate_targets(selection))
        elif mode == "codex":
            result = subprocess.run(
                [
                    pinned_node(),
                    str(Path(__file__).with_name("ci_codex_fixture.mjs")),
                    "verify",
                ],
                cwd=ROOT,
            )
            receipt = json.loads((RESULTS / "ci-codex.json").read_text())
            if (
                receipt.get("inference_requested") is not False
                or receipt.get("status") != "ready"
            ):
                raise RuntimeError("Codex metadata fixture lacks no-inference evidence")
            results.append(
                {
                    "suite": "codex-metadata",
                    "exit_code": result.returncode,
                    "thread_id": receipt["thread_id"],
                    "inference_requested": False,
                }
            )
        elif mode == "pytest":
            selection = validate_pytest_targets(
                json.loads(os.environ.get("CI_SPECS_JSON", "[]")), root=ROOT
            )
            install_command = [
                sys.executable,
                "-m",
                "pip",
                "install",
                "-r",
                "backend/requirements-dev.txt",
            ]
            # SDK-only selections use the SDK's declared dependencies. Installing
            # backend API requirements here would introduce its conflicting TOON pin.
            sdk_only = bool(selection) and all(
                target.startswith("packages/openmates-python/tests/")
                for target in selection
            )
            if not sdk_only:
                install_command.extend(["-r", "backend/core/api/requirements.txt"])
            # Backend-only focused tests do not import the Python SDK. Its
            # separate TOON pin conflicts with the backend's declared Git
            # dependency when both are resolved in one pip transaction.
            if not (
                selection
                and all(target.startswith("backend/tests/") for target in selection)
            ):
                install_command.extend(["-e", "packages/openmates-python"])
            subprocess.run(
                install_command,
                cwd=ROOT,
                check=True,
            )
            policy_marker = (
                "not integration and not slow and not vault and not benchmark "
                "and not provider_contract"
            )
            if selection:
                command = [
                    sys.executable, "-m", "pytest", *selection,
                    "--json-report", "--json-report-file=test-results/ci-pytest.json",
                ]
            else:
                # Broad run: one interpreter per file (see ci_pytest_isolated.py).
                command = [
                    sys.executable, "scripts/ci_pytest_isolated.py",
                    "--report", "test-results/ci-pytest.json",
                    "--ignore", "backend/tests/test_encryption_service.py",
                    "--ignore", "backend/tests/test_integration_encryption.py",
                    "--ignore", "backend/tests/test_status_service_v2.py",
                    "--", "-m", policy_marker,
                ]
            result = subprocess.run(command, cwd=ROOT)
            failed_tests = pytest_failures(RESULTS / "ci-pytest.json")
            results = [
                {
                    "suite": mode,
                    "exit_code": result.returncode,
                    "selected_tests": selection,
                    "selection_mode": "focused" if selection else "broad",
                    "failed_tests": failed_tests,
                    "failure": (
                        None
                        if result.returncode == 0
                        else "pytest failed; inspect ci-pytest.json"
                    ),
                }
            ]
            # Preserve the SDK account coverage in the existing daily unit workflow.
            if not selection:
                sdk = subprocess.run(
                    [
                        sys.executable,
                        "-m",
                        "pytest",
                        "packages/openmates-python/tests/test_account_import.py",
                        "packages/openmates-python/tests/test_account_export.py",
                        "--json-report",
                        "--json-report-file=test-results/ci-unit-sdk.json",
                    ],
                    cwd=ROOT,
                )
                results.append(
                    {"suite": "python-sdk-accounts", "exit_code": sdk.returncode}
                )
        elif mode == "vitest" and any(
            (
                selection := validate_vitest_targets(
                    json.loads(os.environ.get("CI_SPECS_JSON", "[]")), root=ROOT
                )
            ).values()
        ):
            results.extend(run_selected_vitest(selection))
        elif mode == "vitest":
            subprocess.run(["pnpm", "exec", "svelte-kit", "sync"], cwd=WEB, check=True)
            for directory in [ROOT / "frontend/packages/ui", WEB]:
                result = subprocess.run(
                    [
                        "pnpm",
                        "exec",
                        "vitest",
                        "run",
                        "--reporter=json",
                        # The json reporter alone hides unhandled errors, which still
                        # fail the run; the dot reporter prints them to the job log.
                        "--reporter=dot",
                        "--outputFile.json="
                        + str(RESULTS / f"ci-unit-{directory.name}.json"),
                    ],
                    cwd=directory,
                    timeout=300,
                )
                results.append(
                    {
                        "suite": str(directory.relative_to(ROOT)),
                        "exit_code": result.returncode,
                    }
                )
            cli = ROOT / "frontend/packages/openmates-cli"
            # tests/cli.test.ts imports dist/index.js and spawns dist/cli.js.
            build_log = RESULTS / "ci-unit-cli-build.log"
            with build_log.open("w") as build_output:
                try:
                    build = subprocess.run(
                        ["pnpm", "run", "build"],
                        cwd=cli,
                        stdout=build_output,
                        stderr=subprocess.STDOUT,
                        timeout=600,
                    )
                    build_code = build.returncode
                except subprocess.TimeoutExpired:
                    build_code = 124
            results.append({"suite": "cli-build", "exit_code": build_code})

            def run_cli_node_test(suite: str, log_name: str, files: list[str]) -> None:
                # One subprocess and one timeout per file: a hang is recorded
                # as exit 124 for that file and never loses the other results.
                for name in files:
                    log = RESULTS / f"{log_name}-{Path(name).stem}.log"
                    with log.open("w") as output:
                        try:
                            code = subprocess.run(
                                [
                                    pinned_node(),
                                    "--test",
                                    "--experimental-strip-types",
                                    "--loader",
                                    "./tests/loader.mjs",
                                    name,
                                ],
                                cwd=cli,
                                stdout=output,
                                stderr=subprocess.STDOUT,
                                timeout=300,
                            ).returncode
                        except subprocess.TimeoutExpired:
                            output.write("\nTIMEOUT after 300s\n")
                            code = 124
                    results.append(
                        {"suite": f"{suite}/{Path(name).name}", "exit_code": code}
                    )

            run_cli_node_test(
                "cli-accounts",
                "ci-unit-cli-accounts",
                [
                    "tests/account-import.test.ts",
                    "tests/account-import-sdk.test.ts",
                ],
            )
            run_cli_node_test(
                "cli-plans",
                "ci-unit-cli-plans",
                [
                    "tests/plans.test.ts",
                    "tests/sdk-plans.test.ts",
                    "tests/sdk-cleartext-boundary.test.ts",
                    "tests/sdk.test.ts",
                    "tests/teams-permissions.test.ts",
                    "tests/cli.test.ts",
                ],
            )
        else:
            raise ValueError("Unknown test mode")
    except Exception as exc:
        error = "Scoped CI test execution failed" if scoped_codex_run() else str(exc)
    payload = {
        "source_commit": subprocess.check_output(
            ["git", "rev-parse", "HEAD"], cwd=ROOT, text=True
        ).strip(),
        "run_id": os.environ["GITHUB_RUN_ID"],
        "environment": "github-isolated",
        "harness_commit": os.environ.get("CI_HARNESS_COMMIT"),
        "executed_test_harness_commit": os.environ.get("CI_EXECUTED_TEST_HARNESS_COMMIT") or os.environ.get("CI_HARNESS_COMMIT"),
        "runtime_profile": mode,
        "case_title": case_title,
        "coverage_scope": (
            "compilation-only"
            if mode == "rust-native-dev"
            else "recipe-target"
            if mode == "selfhost"
            and json.loads(os.environ.get("CI_SPECS_JSON", "[]"))
            != ["selfhost-smoke.spec.ts"]
            else "single-case"
            if case_title
            else "full-spec"
        ),
        "artifact_shared_dev_rejected": mode == "artifact" and not error,
        "proof_dimensions": proof_dimensions,
        "proof_profile": os.environ.get("PLAYWRIGHT_PROOF_VIDEO_PROFILE", ""),
        # What this run built, not what was requested: the lane was on and the
        # wasm package step exported its directory.
        "web_rust_core": os.environ.get("CI_LANE_WEB_RUST_CORE") == "true"
        and bool(os.environ.get("OPENMATES_RUST_CORE_PKG")),
        "results": results,
        "error": error,
        "success": bool(results)
        and not error
        and all(r["exit_code"] == 0 for r in results),
    }
    (RESULTS / "ci-results.json").write_text(json.dumps(payload, indent=2))
    # Optional closed observation follows the authoritative report write. A log
    # failure must never replace the original report, raw error or exit status.
    try:
        from ci_closed_failure_summary import failure_summary

        summary = failure_summary(results)
        if summary is not None:
            print(summary)
    except Exception:
        pass  # Best-effort observation only; preserve the original result below.
    if error:
        print(error, file=sys.stderr)
    return 0 if payload["success"] else 1


if __name__ == "__main__":
    sys.exit(main())
