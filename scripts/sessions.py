#!/usr/bin/env python3
"""OpenMates workspace and deployment coordination.

Use `start --mode feature --task ...`, work in the returned workspace, and run
`deploy --title ...`. Commands infer the bound session; manual SSH callers can
supply --session. `status --all` is an explicit inventory; --json is for parsers.
"""

import argparse
import fcntl
import fnmatch
import glob as glob_mod
import hashlib
import html
import io
import json
import math
import os
import re
import secrets
import shutil
import socket
import stat
import subprocess
import sys
import tarfile
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
from functools import wraps
import time
import urllib.error
import urllib.parse
import urllib.request
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

try:
    from scripts import _workflow_decisions as workflow_decisions
except ModuleNotFoundError:
    import _workflow_decisions as workflow_decisions

try:
    from scripts import ci_impact
except ModuleNotFoundError:
    import ci_impact

try:
    from scripts import dev_docker_images
except ModuleNotFoundError:
    import dev_docker_images

try:
    from scripts import product_runtime_translations
except ModuleNotFoundError:
    import product_runtime_translations

try:
    from scripts.engineering_control_plane import (
        ControlPlaneApiError,
        ENV_FILE as ENGINEERING_CONTROL_PLANE_ENV_FILE,
        control_plane_api_request,
    )
except ModuleNotFoundError:
    from engineering_control_plane import (
        ControlPlaneApiError,
        ENV_FILE as ENGINEERING_CONTROL_PLANE_ENV_FILE,
        control_plane_api_request,
    )

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------


def _resolve_control_plane_root(checkout_root: Path) -> Path:
    """Resolve the main checkout that owns shared session and lock state."""
    try:
        result = subprocess.run(
            ["git", "rev-parse", "--git-common-dir"],
            cwd=str(checkout_root),
            capture_output=True,
            text=True,
            timeout=10,
        )
    except (OSError, subprocess.TimeoutExpired):
        return checkout_root
    if result.returncode != 0 or not result.stdout.strip():
        return checkout_root
    common_dir = Path(result.stdout.strip())
    if not common_dir.is_absolute():
        common_dir = checkout_root / common_dir
    common_dir = common_dir.resolve()
    return common_dir.parent if common_dir.name == ".git" else checkout_root


PROJECT_ROOT = Path(__file__).resolve().parent.parent
CONTROL_PLANE_ROOT = _resolve_control_plane_root(PROJECT_ROOT)
SESSIONS_FILE = CONTROL_PLANE_ROOT / ".claude" / "sessions.json"
TASKS_DIR = CONTROL_PLANE_ROOT / ".claude" / "tasks"
TASKS_META_FILE = TASKS_DIR / ".meta.json"
AGENT_WORKTREES_DIR = CONTROL_PLANE_ROOT / ".openmates-agent-worktrees"
WORKTREE_PATH_PREFIX_RE = re.compile(r"^(?:\.openmates-agent-worktrees|\.agent-worktrees)/agent-[^/]+/")
PROJECT_INDEX_FILE = CONTROL_PLANE_ROOT / ".claude" / "project-index.json"
CONTROL_PLANE_DEPLOY_PROTOCOL_FILE = "scripts/deploy-protocol-version"
# Older origin/dev refs (and older checkouts) only carry the legacy marker.
LEGACY_CONTROL_PLANE_DEPLOY_PROTOCOL_FILE = ".codex/deploy-protocol-version"
CONTROL_PLANE_DEPLOY_PROTOCOL_VERSION = 3
CODE_MAPPING_FILE = PROJECT_ROOT / "docs" / "architecture" / "code-mapping.yml"
STALE_SESSION_HOURS = 24
STALE_EMPTY_SESSION_HOURS = 6  # Sessions with zero tracked files expire faster
STALE_LOCK_MINUTES = 5
CHECKPOINT_LOCK_RETENTION_HOURS = 24
VERCEL_DEPLOY_LOCK_MINUTES = 90
DOCKER_TEST_LEASE_TTL_SECONDS = 30 * 60
DOCKER_TEST_LEASE_RENEW_INTERVAL_SECONDS = 60
DOCKER_OPERATION_HISTORY_LIMIT = 20
DOCKER_OPERATION_ACTIVE_STATUSES = {"queued", "admitted", "draining_tests", "restarting", "verifying"}
DOCKER_OPERATION_TERMINAL_STATUSES = {"completed", "failed"}
DOCKER_RESOURCE_DEV_STACK = "dev-stack"
DOCKER_RESTART_DEFAULT_TIMEOUT_SECONDS = 2 * 60 * 60
DOCKER_OPERATION_TTL_SECONDS = 3 * 60 * 60
DOCKER_HEALTH_DEFAULT_TIMEOUT_SECONDS = 5 * 60
DOCKER_SETUP_GATED_STOP_TIMEOUT_SECONDS = 35 * 60
RECOVERY_BACKUP_REQUIRED_SERVICES = {"cache", "cms", "cms-database", "vault", "vault-setup"}
RECOVERY_BACKUP_DATABASE_SERVICE = "cms-database"
RECOVERY_BACKUP_SETUP_SERVICES = {"cms-setup", "vault-setup"}
RECOVERY_BACKUP_STORAGE_SERVICES = {"cache", "vault"}
RECOVERY_BACKUP_SOURCES = {
    "cms-uploads": ("cms", "/directus/uploads"),
    "vault-file": ("vault", "/vault/file"),
    "cache-data": ("cache", "/data"),
    "vault-setup-data": ("vault-setup", "/app/data"),
}
PRODUCT_RUNTIME_CHECKOUT = CONTROL_PLANE_ROOT.parent / ".openmates-runtime" / "product-stack"
PRODUCT_RUNTIME_TRANSLATIONS_STORE = PRODUCT_RUNTIME_CHECKOUT.parent / "translations"
_PRODUCT_TRANSLATION_SELECTION_ALLOWED: ContextVar[bool] = ContextVar(
    "product_translation_selection_allowed", default=False
)
PRODUCT_RUNTIME_STATE_FILE = CONTROL_PLANE_ROOT / ".claude" / "product-runtime-state.json"
PRODUCT_RUNTIME_STATE_LOCK_FILE = CONTROL_PLANE_ROOT / ".claude" / "product-runtime-state.lock"
PRODUCT_RUNTIME_GENERATED_PATHS = frozenset(
    {
        "docs/architecture/compliance/browser-storage.yml",
        "docs/architecture/compliance/cookies.yml",
    }
)
API_HEALTH_DEFAULT_URL = "https://api.dev.openmates.org/health"
API_HEALTH_INCIDENT_STALE_SECONDS = 5 * 60
API_HEALTH_PROBE_TIMEOUT_SECONDS = 10
CONTINUATION_ALLOWED_TYPES = {"resource_ready", "health_ready", "deployment_ready", "media_delivery", "task_ready"}
CONTINUATION_MAX_DELIVERY_ATTEMPTS = 2
OPENMATES_TASK_ACTIVITY_MAX_ENTRIES = 20
OPENMATES_TASK_ACTIVITY_MAX_CHARACTERS = 12000
OPENMATES_TASK_ACTIVITY_ENTRY_CHARACTERS = 2000
OPENMATES_TASK_OPEN_STATUSES = {"backlog", "todo", "in_progress", "blocked"}
OPENMATES_TASK_WAIT_QUEUE_STATES = {"waiting", "waiting_for_user", "blocked"}
OPENMATES_TASK_STOP_EXECUTION_STATES = {"failed", "aborted", "stopped", "waiting_for_user"}
MEDIA_DELIVERY_MAX_ATTEMPTS = 2
PROTECTED_CONTROL_PLANE_EXACT_PATHS = frozenset(
    {





        "scripts/sessions.py",
        "scripts/server-restart.sh",

    }
)
PROTECTED_CONTROL_PLANE_PREFIXES = (

    "backend/engineering_control_plane/",

)
PREPARED_VERIFICATION_PROFILES = {
    "cli-typecheck": {
        "command": ["pnpm", "--dir", "frontend/packages/openmates-cli", "run", "typecheck"],
        "dependency_paths": ["node_modules", "frontend/packages/openmates-cli/node_modules"],
        "timeout": 300,
    },
    "cli-storage-unit": {
        "command": ["pnpm", "--dir", "frontend/packages/openmates-cli", "run", "test:unit:storage"],
        "dependency_paths": ["node_modules", "frontend/packages/openmates-cli/node_modules"],
        "timeout": 300,
    },
}
DOCKER_COMPOSE_FILE = CONTROL_PLANE_ROOT / "backend" / "core" / "docker-compose.yml"
DOCKER_COMPOSE_OVERRIDE = CONTROL_PLANE_ROOT / "backend" / "core" / "docker-compose.override.yml"
DOCKER_SETUP_SERVICES = {"cms-setup", "vault-setup"}
DOCKER_NON_RESTARTABLE_SERVICES = DOCKER_SETUP_SERVICES
WORKTREE_CLEANUP_IDLE_HOURS = 4 * 24
# A clean worktree whose HEAD is already in dev (or a reproducible integration
# checkout) holds nothing unique, so it is reclaimed sooner than other classes.
# Each one costs about 0.4 GB; a four-day window let ~180 of them fill the disk.
WORKTREE_INTEGRATED_IDLE_HOURS = 2 * 24
# Managed worktrees (including ones created for other agents) are kept a full
# week before hard expiry.
WORKTREE_HARD_MAX_AGE_HOURS = 7 * 24
# Minimum inactivity (session, worktree and chat transcript) before the nightly
# expiry may reclaim a worktree; unique changes are archived first.
WORKTREE_INACTIVE_EXPIRY_HOURS = 24
# Expiry recovery archives are deleted automatically after this long.
WORKTREE_EXPIRY_ARCHIVE_RETENTION_HOURS = 7 * 24
WORKTREE_MAX_COUNT = int(os.environ.get("OPENMATES_WORKTREE_MAX_COUNT", "200"))
WORKTREE_MIN_FREE_BYTES = int(float(os.environ.get("OPENMATES_WORKTREE_MIN_FREE_GIB", "10")) * 1024**3)
WORKTREE_MAX_DISK_PERCENT = int(os.environ.get("OPENMATES_WORKTREE_MAX_DISK_PERCENT", "100"))
WORKTREE_MANIFEST_RETENTION_HOURS = 30 * 24
# A new worktree measured 400-600 MB before its first build (TASK-7646).
WORKTREE_RESERVE_BYTES = 512 * 1024**2
WORKTREE_AUTO_INTEGRATION_GRACE_MINUTES = 15
WORKTREE_AUTO_INTEGRATION_BINDING_MODES = {"native", "pilot_fallback", "worktree_routed"}
WORKTREE_AUTO_INTEGRATION_SENSITIVE_PREFIXES = (
    ".env",
    ".claude/",
    ".codex/",
    ".github/workflows/",
    "scripts/deploy-protocol-version",

    "apple/",
    "backend/core/api/app/routes/auth",
    "backend/core/directus/migrations/",
    "backend/core/directus/schema/",
    "scripts/apple_remote.py",
    "scripts/prod-",
    "scripts/sessions.py",
    "scripts/worktree-",
)
WORKTREE_AUTO_INTEGRATION_SENSITIVE_PATH_RE = re.compile(
    r"(^|/)(auth|billing|encrypt(?:ion)?|entitlements?|migrations?|payments?|permissions?|privacy|secrets?|signing)(/|[._-])",
    re.IGNORECASE,
)
WORKTREE_AUTO_INTEGRATION_SENSITIVE_SUFFIXES = (".key", ".mobileprovision", ".p12", ".pbxproj", ".pem")
WORKTREE_NON_DEPLOYABLE_RUNTIME_PREFIXES = ("scripts/.tmp/", "test-results/")
WORKTREE_ROOT_HANDOFF_DENIED_PATHS = frozenset({"config.json"})
WORKTREE_ROOT_HANDOFF_DENIED_PREFIXES = (".git/", "logs/nightly-reports/")
WORKTREE_CHECKPOINT_LOCKS_DIR = CONTROL_PLANE_ROOT / ".claude" / "checkpoint-locks"
WORKTREE_RECONCILIATION_REPORT = CONTROL_PLANE_ROOT / "logs" / "nightly-reports" / "worktree-reconciliation.json"
WORKTREE_ORPHAN_RECOVERY_DIR = CONTROL_PLANE_ROOT.parent / ".openmates-worktree-recovery"
WORKTREE_EXPIRY_ARCHIVE_DIR = WORKTREE_ORPHAN_RECOVERY_DIR / "expired-worktrees"
WORKTREE_EXPIRY_LOCK_FILE = CONTROL_PLANE_ROOT / ".claude" / "worktree-expiry.lock"
_WORKTREE_EXPIRY_THREAD_LOCK = threading.Lock()
DEFAULT_REPO_ID = "openmates"
OPENMATESCLOUD_REPO_ID = "openmatescloud"
OPENMATESCLOUD_REPO_ROOT = (CONTROL_PLANE_ROOT.parent / "OpenMatesCloud").resolve()
OPENMATESCLOUD_REPO_BRANCH = "main"
OPENMATESCLOUD_REPO_REMOTE = "origin"
OPENMATESCLOUD_REPO_REMOTE_ID_SHA256 = "7fccd2227ef3f311f489546cb0823c292a28aec9d7dafc2840389f022246e490"
REPO_ALIASES = {
    "default": DEFAULT_REPO_ID,
    "openmates": DEFAULT_REPO_ID,
    "openmatescloud": OPENMATESCLOUD_REPO_ID,
    "openmates-cloud": OPENMATESCLOUD_REPO_ID,
    "cloud": OPENMATESCLOUD_REPO_ID,
}
try:
    from scripts.lane_ci_source import (
        RUST_MIGRATION_GENERATED_ARTIFACTS,
        SPECIFICATION_GENERATED_ARTIFACTS,
    )
except ModuleNotFoundError:
    from lane_ci_source import (
        RUST_MIGRATION_GENERATED_ARTIFACTS,
        SPECIFICATION_GENERATED_ARTIFACTS,
    )
WORKTREE_BOOTSTRAP_TIMEOUT_SECONDS = 300
WORKTREE_SHARED_RUNTIME_PATHS = (Path(".env"), Path("logs/nightly-reports"))
WORKTREE_BINDING_MODES = {"pending", "native", "pilot_fallback", "legacy_grandfathered", "worktree_routed", "repo_routed"}
INTEGRATION_WORKTREE_PREFIX = "integration-"
STALE_DOC_HOURS = 24
RECENT_COMMITS_COUNT = 5  # Number of recent git commits to show at session start
CONTRIBUTING_GUIDES_DIR = PROJECT_ROOT / "docs" / "contributing" / "guides"
CONTRIBUTING_STANDARDS_DIR = PROJECT_ROOT / "docs" / "contributing" / "standards"
DESIGN_GUIDE_DIR = PROJECT_ROOT / "docs" / "design-guide"
ARCH_DOCS_DIR = PROJECT_ROOT / "docs" / "architecture"
ENV_FILE = CONTROL_PLANE_ROOT / ".env"
VISUAL_SMOKE_UI_PATH_RE = re.compile(
    r"^(frontend/packages/ui/src/.+\.(svelte|css|ts)|frontend/apps/web_app/src/routes/.+\.(svelte|css|ts))$"
)
VISUAL_SMOKE_PLAN_PATH_RE = re.compile(r"^docs/plans/.+/plan\.yml$")
VISUAL_SMOKE_HIGH_RISK_RE = re.compile(
    r"(ActiveChat|Chat|MessageInput|Composer|Settings|Share|Embed|Landing|DailyInspiration|Welcome|Auth|Login|Signup|Billing|Usage|Navigation|Header|Sidebar)",
    re.IGNORECASE,
)
VISUAL_SMOKE_PASS_STATUSES = {"passed", "skipped"}
VISUAL_SMOKE_REQUIRED_VIEWPORTS = {"laptop", "mobile"}
VISUAL_SMOKE_REVIEW_RE = re.compile(r"\bscreenshot\w*\b.*\breview\w*\b|\breview\w*\b.*\bscreenshot\w*\b", re.IGNORECASE | re.DOTALL)
VISUAL_SMOKE_DEFECTS_RE = re.compile(r"\b(defects?|issues?|findings?)\s*:", re.IGNORECASE)
VISUAL_SMOKE_ACCEPTED_DIFF_RE = re.compile(r"\baccepted differences?\s*:", re.IGNORECASE)
PROOF_VIDEO_PRODUCT_PATH_RE = re.compile(
    r"^(frontend/(apps/web_app/src|packages/ui/src|packages/openmates-cli/src)/|backend/(apps|core|shared)/|packages/openmates-python/openmates/|apple/)",
)
PROOF_VIDEO_DEV_TEST_RECORDING_CLEANUP_PATHS = {
    "backend/core/api/app/routes/test_recordings.py",
    "backend/core/api/main.py",
    "backend/tests/test_test_recordings.py",
    "deployment/dev_server/Caddyfile",
    "scripts/audit_rest_api_surface.py",
}
PROOF_VIDEO_EXAMPLE_CHAT_PATH_RE = re.compile(
    r"^(frontend/packages/ui/src/(data/web-app-example-chats\.json|demo_chats/data/example_chats/|i18n/sources/example_chats/)|frontend/apps/web_app/tests/.*example-chat.*\.spec\.ts$)",
    re.IGNORECASE,
)
PROOF_VIDEO_E2E_PATH_RE = re.compile(r"^frontend/apps/web_app/tests/.+\.spec\.ts$", re.IGNORECASE)
PROOF_VIDEO_NOT_REQUIRED_RE = re.compile(r"proof-video:\s*not_required\s+reason=([A-Za-z0-9_.-]+)")
PROOF_VIDEO_NOT_REQUIRED_REASONS = {
    "api_setup",
    "account_health",
    "cleanup_only",
    "cli_helper",
    "non_visual_setup",
    "performance_probe",
    "storage_audit",
    "visual_smoke_not_needed",
}
PROOF_VIDEO_PASS_STATUSES = {"passed", "reviewed"}
PROOF_VIDEO_PRIVACY_ACCEPTED_STATUSES = {"passed", "not_applicable"}
PROOF_VIDEO_DEVICE_PROFILES = {
    "cli-terminal": (1280, 720),
    "web-phone": (390, 844),
    "web-laptop": (1440, 900),
    "apple-iphone-portrait": (393, 852),
    "apple-ipad-landscape": (1366, 1024),
}
OPENMATES_CLI_PROOF_EXECUTABLES = {"openmates", "openmates-cli"}
OPENMATES_CLI_PROOF_SOURCE_MARKERS = (
    "frontend/packages/openmates-cli",
    "packages/openmates-cli",
)
APPLE_CONTEXT_KEYWORDS = (
    "apple",
    "ios",
    "iphone",
    "ipad",
    "macos",
    "watchos",
    "watch",
    "swift",
    "swiftui",
    "xcode",
    "testflight",
    "native",
)
COORDINATION_COMPLETED_HOURS = 1
COORDINATION_SESSION_LIMIT = 12

# ---------------------------------------------------------------------------
# Tag system — maps task tags to relevant instruction docs
# Docs are searched in: contributing/guides/, contributing/standards/, design-guide/
# ---------------------------------------------------------------------------

# Tags that map to instruction docs (loaded at session start)
TAG_TO_DOCS: dict[str, list[str]] = {
    "frontend": ["standards/frontend.md"],
    "backend": ["standards/backend.md"],
    "cli": ["standards/cli.md"],
    "debug": ["guides/debugging.md"],
    "test": ["guides/testing.md"],
    "i18n": ["guides/i18n.md", "guides/manage-translations.md"],
    "figma": ["guides/figma-to-code.md"],
    "settings": ["design-guide/settings-ui.md"],
    "embed": ["guides/add-embed-type.md"],
    "api": ["guides/add-api.md"],
    "planning": ["guides/planning.md"],
    "feature": ["guides/planning.md"],
    "logging": ["guides/logging.md"],
    "security": ["standards/backend.md"],
}

# Docs deferred until deploy phase (not loaded at session start)
DEPLOY_PHASE_DOCS = {"guides/git-and-deployment.md"}

# ---------------------------------------------------------------------------
# Session modes — controls what output sections are shown at start
# ---------------------------------------------------------------------------

VALID_MODES = ("feature", "bug", "docs", "question", "testing")
MODE_ALIASES = {
    "debug": "bug",
    "execute": "feature",
    "investigate": "question",
    "investigation": "question",
    "plan": "question",
}

# Tag keyword tables (TAG_KEYWORDS, ARCH_DOC_DESCRIPTIONS, TAG_TO_ARCH_KEYWORDS)
# live in sessions_tags.py to keep this file smaller.
try:
    from scripts.sessions_tags import ARCH_DOC_DESCRIPTIONS, TAG_KEYWORDS
except ModuleNotFoundError:
    from sessions_tags import ARCH_DOC_DESCRIPTIONS, TAG_KEYWORDS

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _now_iso() -> str:
    """Return current UTC time as ISO string."""
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _resolve_repo_id(raw_repo: str | None) -> str:
    """Normalize a user-facing repository selector to a supported repo id."""
    key = (raw_repo or DEFAULT_REPO_ID).strip().lower()
    repo_id = REPO_ALIASES.get(key)
    if not repo_id:
        supported = ", ".join(sorted(REPO_ALIASES))
        raise ValueError(f"Unsupported repository {raw_repo!r}. Supported: {supported}")
    return repo_id


def _repo_metadata(repo_id: str) -> dict[str, str]:
    """Return allowlisted repository metadata for the session control plane."""
    if repo_id == DEFAULT_REPO_ID:
        return {
            "repo_id": DEFAULT_REPO_ID,
            "repo_name": "OpenMates",
            "repo_root": str(CONTROL_PLANE_ROOT.resolve()),
            "repo_branch": "dev",
            "repo_remote": "origin",
            "repo_kind": "control_plane",
        }
    if repo_id == OPENMATESCLOUD_REPO_ID:
        return {
            "repo_id": OPENMATESCLOUD_REPO_ID,
            "repo_name": "OpenMatesCloud",
            "repo_root": str(OPENMATESCLOUD_REPO_ROOT),
            "repo_branch": OPENMATESCLOUD_REPO_BRANCH,
            "repo_remote": OPENMATESCLOUD_REPO_REMOTE,
            "repo_remote_identity_sha256": OPENMATESCLOUD_REPO_REMOTE_ID_SHA256,
            "repo_kind": "sibling",
        }
    raise ValueError(f"Unsupported repository id: {repo_id}")


def _session_repo_metadata(session: dict | None) -> dict[str, str]:
    """Return canonical allowlisted metadata for a persisted session."""
    return _repo_metadata(_session_repo_id(session))


def _remote_identity_sha256(remote_url: str) -> str:
    """Hash the canonical git remote identity without storing private URLs."""
    normalized = remote_url.strip().rstrip("/")
    if not normalized:
        return ""
    if "://" in normalized:
        parsed = urllib.parse.urlparse(normalized)
        try:
            port = parsed.port
        except ValueError:
            return ""
        default_ports = {"git": 9418, "http": 80, "https": 443, "ssh": 22}
        if port and default_ports.get(parsed.scheme) != port:
            return ""
        host = parsed.hostname or ""
        path = parsed.path.lstrip("/")
        identity = f"{host.lower()}/{path}" if host and path else normalized
    elif re.match(r"^[^@]+@[^:]+:.+", normalized):
        user_host, path = normalized.split(":", 1)
        host = user_host.rsplit("@", 1)[-1]
        identity = f"{host.lower()}/{path.lstrip('/')}"
    else:
        identity = str(Path(normalized).expanduser().resolve())
    return hashlib.sha256(identity.encode("utf-8")).hexdigest()


def _validate_session_repo(repo: dict[str, str]) -> None:
    """Fail fast when an allowlisted sibling repository is unavailable."""
    root = Path(repo["repo_root"])
    if repo.get("repo_kind") == "control_plane":
        return
    if not root.is_dir():
        raise RuntimeError(f"{repo['repo_name']} checkout not found: {root}")
    rc, stdout, stderr = _run_cmd(["git", "rev-parse", "--show-toplevel"], cwd=str(root))
    if rc != 0 or Path(stdout).resolve() != root.resolve():
        raise RuntimeError(f"{repo['repo_name']} is not a git checkout at {root}: {stderr or stdout}")
    rc, stdout, stderr = _run_cmd(["git", "rev-parse", "--abbrev-ref", "HEAD"], cwd=str(root))
    expected_branch = repo["repo_branch"]
    if rc != 0 or stdout.strip() != expected_branch:
        raise RuntimeError(
            f"{repo['repo_name']} checkout must be on {expected_branch}: {stderr or stdout or '<unknown>'}"
        )
    expected_remote = repo["repo_remote"]
    rc, stdout, stderr = _run_cmd(["git", "remote", "get-url", expected_remote], cwd=str(root))
    expected_remote_identity = repo.get("repo_remote_identity_sha256")
    if rc != 0 or not expected_remote_identity or _remote_identity_sha256(stdout) != expected_remote_identity:
        detail = stderr or "remote identity mismatch"
        raise RuntimeError(f"{repo['repo_name']} {expected_remote} remote is not valid: {detail}")


def _session_repo_id(session: dict | None) -> str:
    return str((session or {}).get("repo_id") or DEFAULT_REPO_ID)


def _session_repo_name(session: dict | None) -> str:
    return _session_repo_metadata(session)["repo_name"]


def _session_repo_branch(session: dict | None) -> str:
    return _session_repo_metadata(session)["repo_branch"]


def _session_repo_remote(session: dict | None) -> str:
    return _session_repo_metadata(session)["repo_remote"]


def _session_checkout_root(session: dict | None) -> Path:
    repo_root = Path(_session_repo_metadata(session)["repo_root"]).expanduser().resolve()
    # Only the control-plane repository uses per-session managed worktrees.
    # Persisted or injected worktree metadata must never redirect a sibling
    # repository session outside its allowlisted checkout.
    if repo_root != CONTROL_PLANE_ROOT.resolve():
        return repo_root
    worktree = (session or {}).get("worktree")
    if isinstance(worktree, dict) and worktree.get("path"):
        return Path(str(worktree["path"])).expanduser().resolve()
    return repo_root


def _session_is_control_plane_repo(session: dict | None) -> bool:
    repo_root = Path(_session_repo_metadata(session)["repo_root"]).expanduser().resolve()
    return repo_root == CONTROL_PLANE_ROOT.resolve()


def _current_head() -> str:
    rc, stdout, _ = _run_cmd(["git", "rev-parse", "HEAD"])
    return stdout.strip() if rc == 0 else ""


def _normalize_visual_smoke_viewports(value: object) -> set[str]:
    if isinstance(value, str):
        return {value.strip().lower()} if value.strip() else set()
    if isinstance(value, list):
        return {str(item).strip().lower() for item in value if str(item).strip()}
    return set()


def _visual_smoke_summary_has_review(summary: str) -> bool:
    return bool(
        VISUAL_SMOKE_REVIEW_RE.search(summary)
        and VISUAL_SMOKE_DEFECTS_RE.search(summary)
        and VISUAL_SMOKE_ACCEPTED_DIFF_RE.search(summary)
    )


def _parse_iso(s: str) -> datetime:
    """Parse an ISO timestamp string to datetime."""
    # Handle both with and without Z suffix
    s = s.replace("Z", "+00:00")
    return datetime.fromisoformat(s)


def _hours_since(iso_str: str) -> float:
    """Return hours elapsed since the given ISO timestamp."""
    dt = _parse_iso(iso_str)
    now = datetime.now(timezone.utc)
    return (now - dt).total_seconds() / 3600


def _minutes_since(iso_str: str) -> float:
    """Return minutes elapsed since the given ISO timestamp."""
    return _hours_since(iso_str) * 60


def _format_write_claim_conflict(filepath: str, session_id: str, session_info: dict) -> str:
    """Return an agent-actionable explanation for a live manual write claim."""
    task = session_info.get("task") or "No task description recorded"
    zellij = session_info.get("zellij_session") or "unknown"
    task_id = session_info.get("agent_task_id") or "manual"
    last_active = session_info.get("last_active") or ""
    try:
        age = f"{_minutes_since(last_active):.1f} minutes ago" if last_active else "unknown"
    except (ValueError, TypeError):
        age = "unknown"

    return (
        f"BLOCKED: Another live agent has a manual WRITING claim on '{filepath}'.\n"
        f"Task: {task}\n"
        f"Last active: {age}; terminal: {zellij}; agent task: {task_id}; diagnostic id: {session_id}.\n"
        "Agent next step: do not ask the user to interpret this id. Work on non-conflicting files, "
        "check `python3 scripts/sessions.py status`, or retry after the claim is released. "
        "Ask the user only if this exact file blocks all useful progress."
    )


try:
    from scripts.sessions_state_merge import merge_concurrent_state as merge_concurrent_session_state
    from scripts.sessions_state_merge import remember_loaded as remember_loaded_sessions
except ModuleNotFoundError:
    from sessions_state_merge import merge_concurrent_state as merge_concurrent_session_state
    from sessions_state_merge import remember_loaded as remember_loaded_sessions


def _load_sessions() -> dict:
    """Load sessions.json, creating it with defaults if missing."""
    if not SESSIONS_FILE.exists():
        SESSIONS_FILE.parent.mkdir(parents=True, exist_ok=True)
        data = _default_sessions()
        _save_sessions(data)
        return data
    try:
        with open(SESSIONS_FILE) as f:
            data = json.load(f)
        _normalize_session_state_paths(data)
        return remember_loaded_sessions(data)
    except (json.JSONDecodeError, OSError):
        # Corrupted file — reinitialize
        data = _default_sessions()
        _save_sessions(data)
        return data


def _save_sessions(data: dict) -> None:
    """Atomically write sessions.json with advisory file lock.

    Uses fcntl.flock to prevent concurrent write races when multiple
    Claude sessions modify sessions.json simultaneously.
    """
    SESSIONS_FILE.parent.mkdir(parents=True, exist_ok=True)
    lock_path = SESSIONS_FILE.with_suffix(".lock")
    try:
        with open(lock_path, "w") as lock_fd:
            fcntl.flock(lock_fd, fcntl.LOCK_EX)
            try:
                if SESSIONS_FILE.exists():
                    try:
                        with open(SESSIONS_FILE) as current_file:
                            # Keep concurrent writes a stale snapshot cannot know (lifecycle, new sessions).
                            merge_concurrent_session_state(data, json.load(current_file))
                    except (json.JSONDecodeError, OSError):
                        pass
                tmp = SESSIONS_FILE.with_suffix(".tmp")
                with open(tmp, "w") as f:
                    json.dump(data, f, indent=2)
                    f.write("\n")
                tmp.replace(SESSIONS_FILE)
            finally:
                fcntl.flock(lock_fd, fcntl.LOCK_UN)
    except OSError:
        # Fallback: write without lock (better than failing entirely)
        tmp = SESSIONS_FILE.with_suffix(".tmp")
        with open(tmp, "w") as f:
            json.dump(data, f, indent=2)
            f.write("\n")
        tmp.replace(SESSIONS_FILE)


def _mutate_sessions(callback):
    """Run one sessions.json read-modify-write transaction under its file lock."""
    SESSIONS_FILE.parent.mkdir(parents=True, exist_ok=True)
    lock_path = SESSIONS_FILE.with_suffix(".lock")
    with open(lock_path, "a+") as lock_fd:
        fcntl.flock(lock_fd, fcntl.LOCK_EX)
        try:
            if SESSIONS_FILE.exists():
                try:
                    with open(SESSIONS_FILE) as sessions_file:
                        data = json.load(sessions_file)
                except (json.JSONDecodeError, OSError):
                    data = _default_sessions()
            else:
                data = _default_sessions()
            _normalize_session_state_paths(data)
            result = callback(data)
            tmp = SESSIONS_FILE.with_suffix(".tmp")
            with open(tmp, "w") as sessions_file:
                json.dump(data, sessions_file, indent=2)
                sessions_file.write("\n")
            tmp.replace(SESSIONS_FILE)
            return result
        finally:
            fcntl.flock(lock_fd, fcntl.LOCK_UN)


def _default_sessions() -> dict:
    """Return a clean default sessions structure."""
    return {
        "locks": {
            "docker_rebuild": {"status": "NONE"},
            "vercel_deploy": {"status": "NONE"},
        },
        "edit_leases": {},
        "infrastructure": {
            "test_leases": {},
            "docker_operations": [],
        },
        "deploy_queue": [],
        "worktree_archive": [],
        "worktree_deletion_manifests": [],
        "sessions": {},
    }


def _infrastructure_state(data: dict) -> dict:
    infrastructure = data.setdefault("infrastructure", {})
    infrastructure.setdefault("test_leases", {})
    infrastructure.setdefault("docker_operations", [])
    return infrastructure


def _persistent_coordination_enabled() -> bool:
    configured = os.getenv("OPENMATES_COORDINATION_BACKEND", "").strip().lower()
    if configured not in {"", "api", "local"}:
        raise RuntimeError("OPENMATES_COORDINATION_BACKEND must be 'api' or 'local'")
    if configured == "local":
        return False
    if configured == "api" and not ENGINEERING_CONTROL_PLANE_ENV_FILE.is_file():
        raise RuntimeError(
            f"Persistent coordination was requested but configuration is missing: {ENGINEERING_CONTROL_PLANE_ENV_FILE}"
        )
    return configured == "api" or ENGINEERING_CONTROL_PLANE_ENV_FILE.is_file()


def _coordination_owner_key(pid: int | None = None) -> str:
    return f"{socket.gethostname()}:{pid if pid is not None else os.getpid()}"


def _legacy_lease_record(lease: dict, *, owner: str = "") -> dict:
    owner_key = str(lease.get("owner_key") or "")
    owner_pid = int(owner_key.rsplit(":", 1)[-1]) if owner_key.rsplit(":", 1)[-1].isdigit() else 0
    return {
        "lease_id": str(lease.get("lease_key") or ""),
        "owner": owner,
        "owner_pid": owner_pid,
        "owner_host": owner_key.rsplit(":", 1)[0] if ":" in owner_key else "",
        "resources": list(lease.get("resources") or []),
        "acquired_at": str(lease.get("acquired_at") or ""),
        "updated_at": str(lease.get("acquired_at") or ""),
        "expires_at": str(lease.get("expires_at") or ""),
        "status": str(lease.get("status") or ""),
    }


def _lease_has_dead_local_owner(lease: dict) -> bool:
    owner_pid = int(lease.get("owner_pid") or 0)
    return bool(
        owner_pid
        and lease.get("owner_host") == socket.gethostname()
        and not _process_is_alive(owner_pid)
    )


def _legacy_operation_record(operation: dict) -> dict:
    metadata = operation.get("metadata") if isinstance(operation.get("metadata"), dict) else {}
    return {
        "id": str(operation.get("operation_key") or ""),
        "session_id": str(metadata.get("session_id") or ""),
        "services": list(metadata.get("services") or []),
        "resources": list(operation.get("resources") or []),
        "status": str(operation.get("status") or ""),
        "requested_at": str(operation.get("requested_at") or ""),
        "updated_at": str(operation.get("completed_at") or operation.get("admitted_at") or operation.get("requested_at") or ""),
        "started_at": str(operation.get("admitted_at") or ""),
        "completed_at": str(operation.get("completed_at") or ""),
        **metadata,
    }


def _process_is_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except (OSError, ValueError):
        return False
    return True


def _prune_stale_test_resource_leases(data: dict) -> list[str]:
    leases = _infrastructure_state(data)["test_leases"]
    removed = []
    now = datetime.now(timezone.utc)
    host = socket.gethostname()
    for lease_id, lease in list(leases.items()):
        try:
            updated_at = _parse_iso(str(lease.get("updated_at") or lease.get("acquired_at") or ""))
        except (TypeError, ValueError):
            updated_at = None
        expired = not updated_at or (now - updated_at).total_seconds() > DOCKER_TEST_LEASE_TTL_SECONDS
        owner_pid = int(lease.get("owner_pid") or 0)
        dead_local_process = bool(
            owner_pid
            and lease.get("owner_host") == host
            and not _process_is_alive(owner_pid)
        )
        if expired or dead_local_process:
            leases.pop(lease_id, None)
            removed.append(lease_id)
    return removed


def _docker_operation_resources(_services: list[str]) -> set[str]:
    return {DOCKER_RESOURCE_DEV_STACK}


def _active_docker_operation(data: dict) -> dict | None:
    operations = _infrastructure_state(data)["docker_operations"]
    return next(
        (
            operation
            for operation in operations
            if operation.get("status") in DOCKER_OPERATION_ACTIVE_STATUSES
        ),
        None,
    )


def _prune_stale_docker_operations(data: dict) -> list[str]:
    operations = _infrastructure_state(data)["docker_operations"]
    now = datetime.now(timezone.utc)
    host = socket.gethostname()
    failed = []
    for operation in operations:
        if operation.get("status") not in DOCKER_OPERATION_ACTIVE_STATUSES:
            continue
        try:
            updated_at = _parse_iso(str(operation.get("updated_at") or operation.get("requested_at") or ""))
        except (TypeError, ValueError):
            updated_at = None
        owner_pid = int(operation.get("owner_pid") or 0)
        process_ended = bool(
            owner_pid
            and operation.get("owner_host") == host
            and not _process_is_alive(owner_pid)
        )
        expired = not updated_at or (now - updated_at).total_seconds() > DOCKER_OPERATION_TTL_SECONDS
        if not process_ended and not expired:
            continue
        operation["status"] = "failed"
        operation["updated_at"] = _now_iso()
        operation["completed_at"] = operation["updated_at"]
        operation["error"] = (
            "Restart owner process ended before completion"
            if process_ended
            else "Restart operation expired"
        )
        failed.append(str(operation.get("id") or "unknown"))
    return failed


def acquire_test_resource_lease(
    lease_id: str,
    owner: str,
    resources: set[str],
    *,
    timeout: int = DOCKER_RESTART_DEFAULT_TIMEOUT_SECONDS,
    poll: int = 5,
    mode: str = "exclusive",
) -> dict:
    """Acquire or renew a test lease after any conflicting operation completes."""
    if not resources:
        return {}
    if mode not in {"shared", "exclusive"}:
        raise ValueError(f"Unknown test resource lease mode: {mode}")
    if _persistent_coordination_enabled():
        deadline = time.time() + max(0, timeout)
        last_report = 0.0
        while True:
            try:
                response = control_plane_api_request(
                    "POST",
                    "/v1/coordination/leases",
                    data={
                        "lease_key": lease_id,
                        "owner_key": _coordination_owner_key(),
                        "resources": sorted(resources),
                        "ttl_seconds": DOCKER_TEST_LEASE_TTL_SECONDS,
                        "mode": mode,
                    },
                )
                return _legacy_lease_record(response["lease"], owner=owner)
            except ControlPlaneApiError as exc:
                conflict = re.search(r"(?:already leased|unavailable): ([A-Za-z0-9_.:-]+)$", exc.detail)
                if exc.status == 409 and conflict:
                    conflicting_lease_id = conflict.group(1)
                    try:
                        response = control_plane_api_request(
                            "GET",
                            f"/v1/coordination/leases/{urllib.parse.quote(conflicting_lease_id, safe='')}",
                        )
                    except ControlPlaneApiError:
                        response = {}
                    conflicting = _legacy_lease_record(response.get("lease") or {})
                    if (
                        conflicting.get("owner_host") == socket.gethostname()
                        and int(conflicting.get("owner_pid") or 0) > 0
                        and not _process_is_alive(int(conflicting["owner_pid"]))
                    ):
                        control_plane_api_request(
                            "DELETE",
                            f"/v1/coordination/leases/{urllib.parse.quote(conflicting_lease_id, safe='')}",
                        )
                        continue
                if exc.status != 409 or time.time() >= deadline:
                    raise RuntimeError(f"Persistent test lease acquisition failed: {exc.detail}") from exc
                now = time.time()
                if last_report == 0.0 or now - last_report >= 60:
                    print(
                        f"Waiting for test resource admission: {exc.detail}",
                        file=sys.stderr,
                        flush=True,
                    )
                    last_report = now
                time.sleep(min(max(1, poll), max(1, int(deadline - time.time()))))
    deadline = time.time() + max(0, timeout)
    poll = max(1, poll)
    while True:
        blocked_by = ""

        def mutate(data: dict) -> dict | None:
            nonlocal blocked_by
            _prune_stale_test_resource_leases(data)
            _prune_stale_docker_operations(data)
            operation = _active_docker_operation(data)
            if operation and resources.intersection(operation.get("resources", [])):
                blocked_by = str(operation.get("id") or "unknown")
                return None
            leases = _infrastructure_state(data)["test_leases"]
            existing = leases.get(lease_id)
            if isinstance(existing, dict):
                if (
                    existing.get("owner") == owner
                    and set(existing.get("resources") or []) == resources
                    and str(existing.get("mode") or "exclusive") == mode
                ):
                    existing["updated_at"] = _now_iso()
                    return dict(existing)
                blocked_by = lease_id
                return None
            for active_lease_id, active_lease in leases.items():
                if not resources.intersection(active_lease.get("resources", [])):
                    continue
                if str(active_lease.get("mode") or "exclusive") == "exclusive" or mode == "exclusive":
                    blocked_by = str(active_lease_id)
                    return None
            now = _now_iso()
            lease = {
                "lease_id": lease_id,
                "owner": owner,
                "owner_pid": os.getpid(),
                "owner_host": socket.gethostname(),
                "resources": sorted(resources),
                "mode": mode,
                "acquired_at": now,
                "updated_at": now,
            }
            leases[lease_id] = lease
            return lease

        lease = _mutate_sessions(mutate)
        if lease:
            return lease
        if time.time() >= deadline:
            raise RuntimeError(
                f"Docker restart {blocked_by} is queued or active for {', '.join(sorted(resources))}"
            )
        time.sleep(min(poll, max(1, int(deadline - time.time()))))




def release_test_resource_lease(lease_id: str) -> bool:
    if _persistent_coordination_enabled():
        response = control_plane_api_request("DELETE", f"/v1/coordination/leases/{lease_id}")
        return bool(response.get("released"))

    def mutate(data: dict) -> bool:
        return _infrastructure_state(data)["test_leases"].pop(lease_id, None) is not None

    return _mutate_sessions(mutate)


def renew_test_resource_lease(
    lease_id: str,
    owner: str,
    resources: set[str],
    *,
    mode: str = "exclusive",
) -> dict:
    """Refresh a lease TTL without changing ownership, resources, or mode."""
    return acquire_test_resource_lease(
        lease_id,
        owner,
        resources,
        timeout=0,
        poll=1,
        mode=mode,
    )


def transfer_test_resource_lease(lease_id: str, *, expected_owner_pid: int, new_owner_pid: int) -> dict:
    """Atomically transfer a local test lease to a spawned child process."""
    host = socket.gethostname()
    if _persistent_coordination_enabled():
        try:
            response = control_plane_api_request(
                "POST",
                f"/v1/coordination/leases/{lease_id}/transfer",
                data={
                    "expected_owner_key": _coordination_owner_key(expected_owner_pid),
                    "new_owner_key": _coordination_owner_key(new_owner_pid),
                },
            )
        except ControlPlaneApiError as exc:
            raise RuntimeError(f"Docker test lease {lease_id} is not owned by the launching process") from exc
        return _legacy_lease_record(response["lease"])

    def mutate(data: dict) -> dict:
        lease = _infrastructure_state(data)["test_leases"].get(lease_id)
        if not isinstance(lease, dict):
            raise RuntimeError(f"Docker test lease {lease_id} no longer exists")
        if lease.get("owner_host") != host or int(lease.get("owner_pid") or 0) != expected_owner_pid:
            raise RuntimeError(f"Docker test lease {lease_id} is not owned by the launching process")
        lease["owner_pid"] = new_owner_pid
        lease["updated_at"] = _now_iso()
        return dict(lease)

    return _mutate_sessions(mutate)


def test_resource_lease_owned_by(lease_id: str, *, owner_pid: int) -> bool:
    """Return whether a local lease is currently owned by the expected process."""
    if _persistent_coordination_enabled():
        response = control_plane_api_request(
            "GET",
            f"/v1/coordination/leases/{lease_id}/owned?{urllib.parse.urlencode({'owner_key': _coordination_owner_key(owner_pid)})}",
        )
        return bool(response.get("owned"))
    data = _load_sessions()
    lease = _infrastructure_state(data)["test_leases"].get(lease_id)
    return bool(
        isinstance(lease, dict)
        and lease.get("owner_host") == socket.gethostname()
        and int(lease.get("owner_pid") or 0) == owner_pid
    )


def request_docker_restart(session_id: str, services: list[str]) -> dict:
    """Atomically queue one restart, preventing new dependent test leases."""
    normalized_services = sorted(set(services))
    resources = sorted(_docker_operation_resources(normalized_services))
    now = _now_iso()
    if _persistent_coordination_enabled():
        operation_id = f"docker-{secrets.token_hex(4)}"
        try:
            response = control_plane_api_request(
                "POST",
                "/v1/coordination/runtime-operations",
                data={
                    "operation_key": operation_id,
                    "operation_type": "product_docker_restart",
                    "resources": resources,
                    "metadata": {
                        "session_id": session_id,
                        "services": normalized_services,
                        "owner_pid": os.getpid(),
                        "owner_host": socket.gethostname(),
                        "waiting_for_tests": [],
                    },
                },
            )
        except ControlPlaneApiError as exc:
            raise RuntimeError(f"Docker restart request conflicted: {exc.detail}") from exc
        return _legacy_operation_record(response["operation"])

    def mutate(data: dict) -> dict:
        _prune_stale_test_resource_leases(data)
        _prune_stale_docker_operations(data)
        operations = _infrastructure_state(data)["docker_operations"]
        for active in operations:
            if active.get("status") not in DOCKER_OPERATION_ACTIVE_STATUSES:
                continue
            if (
                active.get("session_id") == session_id
                and sorted(active.get("services", [])) == normalized_services
                and sorted(active.get("resources", [])) == resources
            ):
                active["updated_at"] = now
                return dict(active)
        operation = {
            "id": f"docker-{secrets.token_hex(4)}",
            "session_id": session_id,
            "services": normalized_services,
            "resources": resources,
            "status": "queued",
            "owner_pid": os.getpid(),
            "owner_host": socket.gethostname(),
            "requested_at": now,
            "updated_at": now,
            "waiting_for_tests": [],
        }
        operations.append(operation)
        del operations[:-DOCKER_OPERATION_HISTORY_LIMIT]
        return dict(operation)

    return _mutate_sessions(mutate)


def request_docker_backup(session_id: str, services: list[str]) -> dict:
    """Queue a recovery backup through the same exclusive dev-stack admission path."""
    operation = request_docker_restart(session_id, services)
    return update_docker_operation(operation["id"], operation["status"], action="recovery-backup")


def update_docker_operation(operation_id: str, status: str, **fields) -> dict:
    if status not in DOCKER_OPERATION_ACTIVE_STATUSES | DOCKER_OPERATION_TERMINAL_STATUSES:
        raise ValueError(f"Unknown Docker operation status: {status}")
    if _persistent_coordination_enabled():
        try:
            response = control_plane_api_request(
                "PATCH",
                f"/v1/coordination/runtime-operations/{operation_id}",
                data={"status": status, "metadata": fields},
            )
        except ControlPlaneApiError as exc:
            raise RuntimeError(f"Docker operation update failed: {exc.detail}") from exc
        return _legacy_operation_record(response["operation"])

    def mutate(data: dict) -> dict:
        operations = _infrastructure_state(data)["docker_operations"]
        operation = next((item for item in operations if item.get("id") == operation_id), None)
        if operation is None:
            raise RuntimeError(f"Docker operation not found: {operation_id}")
        now = _now_iso()
        operation.update(fields)
        operation["status"] = status
        operation["updated_at"] = now
        if status == "restarting" and not operation.get("started_at"):
            operation["started_at"] = now
        if status in DOCKER_OPERATION_TERMINAL_STATUSES:
            operation["completed_at"] = now
        return dict(operation)

    return _mutate_sessions(mutate)


def _list_persistent_docker_operations(*, limit: int = DOCKER_OPERATION_HISTORY_LIMIT) -> list[dict]:
    if not _persistent_coordination_enabled():
        return []
    statuses = sorted(DOCKER_OPERATION_ACTIVE_STATUSES | DOCKER_OPERATION_TERMINAL_STATUSES)
    query = urllib.parse.urlencode(
        [
            ("operation_type", "product_docker_restart"),
            ("limit", str(max(1, min(limit, 100)))),
            *[("status", status) for status in statuses],
        ]
    )
    try:
        response = control_plane_api_request("GET", f"/v1/coordination/runtime-operations?{query}")
    except ControlPlaneApiError:
        return []
    return [_legacy_operation_record(operation) for operation in response.get("operations") or []]


def _active_docker_operation_from_list(docker_operations: list[dict]) -> dict | None:
    active_status_priority = {
        "restarting": 0,
        "verifying": 1,
        "draining_tests": 2,
        "admitted": 3,
        "queued": 4,
    }
    active_candidates = [
        operation
        for operation in docker_operations
        if isinstance(operation, dict) and operation.get("status") in DOCKER_OPERATION_ACTIVE_STATUSES
    ]
    active_candidates.sort(
        key=lambda operation: (
            active_status_priority.get(str(operation.get("status") or ""), 99),
            str(operation.get("requested_at") or ""),
            str(operation.get("id") or ""),
        )
    )
    return next(iter(active_candidates), None)


def _persistent_active_docker_operation() -> dict | None:
    return _active_docker_operation_from_list(_list_persistent_docker_operations(limit=50))



def wait_for_docker_operation_admitted(
    operation_id: str,
    *,
    timeout: int = DOCKER_RESTART_DEFAULT_TIMEOUT_SECONDS,
    poll: int = 5,
) -> dict:
    """Wait for the persistent coordinator to admit a queued restart."""
    if not _persistent_coordination_enabled():
        return {"id": operation_id, "status": "admitted"}
    deadline = time.time() + max(0, timeout)
    poll = max(1, poll)
    last_report = 0.0
    while True:
        operation = update_docker_operation(operation_id, "queued")
        status = str(operation.get("status") or "")
        if status == "admitted":
            return operation
        if status in DOCKER_OPERATION_TERMINAL_STATUSES:
            raise RuntimeError(f"Docker operation {operation_id} ended before admission: {status}")
        if status != "queued":
            return operation
        now = time.time()
        if now >= deadline:
            raise RuntimeError(f"Timed out after {timeout}s waiting for Docker operation admission: {operation_id}")
        if last_report == 0.0 or now - last_report >= 30:
            blockers = _runtime_operation_blockers(operation_id)
            failed_operations = _fail_dead_local_persistent_operation_blockers(blockers["operations"])
            if failed_operations:
                last_report = 0.0
                continue
            update_docker_operation(
                operation_id,
                "queued",
                waiting_for_tests=[str(item.get("lease_id") or "unknown") for item in blockers["leases"]],
                waiting_for_operations=[str(item.get("id") or "unknown") for item in blockers["operations"]],
            )
            lease_ids = [str(item.get("lease_id") or "unknown") for item in blockers["leases"]]
            operation_labels = [
                "/".join(
                    filter(
                        None,
                        [
                            str(item.get("id") or "unknown"),
                            str(item.get("session_id") or ""),
                            str(item.get("status") or ""),
                        ],
                    )
                )
                for item in blockers["operations"]
            ]
            reasons = []
            if lease_ids:
                reasons.append(f"leases={','.join(lease_ids)}")
            if operation_labels:
                reasons.append(f"operations={','.join(operation_labels)}")
            detail = "; ".join(reasons) if reasons else "no blocker after reconciliation; retrying admission"
            print(f"Waiting for Docker operation admission: {operation_id} ({detail})", flush=True)
            last_report = now
        time.sleep(min(poll, max(1, int(deadline - now))))


def _fail_dead_local_persistent_operation_blockers(operations: list[dict]) -> list[str]:
    """Fail active same-host blockers after their owning process has exited."""
    host = socket.gethostname()
    failed: list[str] = []
    for operation in operations:
        operation_id = str(operation.get("id") or "")
        owner_pid = int(operation.get("owner_pid") or 0)
        if (
            not operation_id
            or operation.get("status") not in DOCKER_OPERATION_ACTIVE_STATUSES
            or operation.get("owner_host") != host
            or not owner_pid
            or _process_is_alive(owner_pid)
        ):
            continue
        update_docker_operation(
            operation_id,
            "failed",
            failure_class="owner-exited",
            error="Restart owner process ended before completion",
        )
        failed.append(operation_id)
    return failed


def _runtime_operation_blockers(operation_id: str) -> dict[str, list[dict]]:
    """Return current lease and operation blockers after safe reconciliation."""
    if _persistent_coordination_enabled():
        response = control_plane_api_request(
            "GET",
            f"/v1/coordination/runtime-operations/{operation_id}/blocking-leases",
        )
        leases = [_legacy_lease_record(lease) for lease in response.get("leases") or []]
        operations = [_legacy_operation_record(operation) for operation in response.get("operations") or []]
        released = []
        for lease in leases:
            if not _lease_has_dead_local_owner(lease):
                continue
            control_plane_api_request("DELETE", f"/v1/coordination/leases/{lease['lease_id']}")
            released.append(lease["lease_id"])
        if released:
            response = control_plane_api_request(
                "GET",
                f"/v1/coordination/runtime-operations/{operation_id}/blocking-leases",
            )
            leases = [_legacy_lease_record(lease) for lease in response.get("leases") or []]
            operations = [_legacy_operation_record(operation) for operation in response.get("operations") or []]
        return {"leases": leases, "operations": operations}

    def mutate(data: dict) -> dict[str, list[dict]]:
        _prune_stale_test_resource_leases(data)
        operations = _infrastructure_state(data)["docker_operations"]
        operation = next((item for item in operations if item.get("id") == operation_id), None)
        if operation is None:
            raise RuntimeError(f"Docker operation not found: {operation_id}")
        resources = set(operation.get("resources", []))
        leases = [
            dict(lease)
            for lease in _infrastructure_state(data)["test_leases"].values()
            if resources.intersection(lease.get("resources", []))
        ]
        operation["waiting_for_tests"] = sorted(str(lease.get("lease_id")) for lease in leases)
        operation["updated_at"] = _now_iso()
        blockers = [
            dict(item)
            for item in operations
            if item is not operation
            and item.get("status") in DOCKER_OPERATION_ACTIVE_STATUSES
            and resources.intersection(item.get("resources", []))
        ]
        return {"leases": leases, "operations": blockers}

    return _mutate_sessions(mutate)


def _blocking_test_resource_leases(operation_id: str) -> list[dict]:
    return _runtime_operation_blockers(operation_id)["leases"]


def wait_for_docker_test_leases(
    operation_id: str,
    *,
    timeout: int = DOCKER_RESTART_DEFAULT_TIMEOUT_SECONDS,
    poll: int = 5,
    heartbeat=None,
) -> list[dict]:
    deadline = time.time() + max(0, timeout)
    poll = max(1, poll)
    update_docker_operation(operation_id, "draining_tests")
    while True:
        leases = _blocking_test_resource_leases(operation_id)
        if not leases:
            return []
        if heartbeat:
            heartbeat()
        if time.time() >= deadline:
            lease_ids = ", ".join(str(lease.get("lease_id")) for lease in leases)
            raise RuntimeError(f"Timed out waiting for dependent tests: {lease_ids}")
        time.sleep(min(poll, max(1, int(deadline - time.time()))))


def _current_git_sha(cwd: str | Path | None = None) -> str:
    """Return the current git commit for the requested checkout."""
    rc, stdout, stderr = _run_cmd(["git", "rev-parse", "HEAD"], cwd=str(cwd) if cwd else None)
    if rc != 0 or not stdout.strip():
        raise RuntimeError(f"Failed to resolve current git commit: {stderr}")
    return stdout.strip()


def _safe_worktree_name(session_id: str) -> str:
    """Return a deterministic local worktree directory name for one session."""
    safe = re.sub(r"[^A-Za-z0-9_.-]+", "-", session_id).strip(".-")
    if not safe:
        raise ValueError("session id must contain at least one safe character")
    return f"agent-{safe}"


def _session_worktree_path(session_id: str) -> Path:
    return AGENT_WORKTREES_DIR / _safe_worktree_name(session_id)


def is_valid_managed_worktree_path(path: str | Path) -> bool:
    """Return whether path is one direct managed source-worktree child."""
    candidate = Path(path).resolve()
    root = AGENT_WORKTREES_DIR.resolve()
    try:
        relative = candidate.relative_to(root)
    except ValueError:
        return False
    return len(relative.parts) == 1 and relative.name.startswith("agent-")


def link_shared_worktree_resources(worktree_path: str | Path) -> list[str]:
    """Link ignored runtime inputs to their canonical control-plane copies."""
    worktree = Path(worktree_path).resolve()
    available: list[tuple[Path, Path, Path]] = []
    for relative_path in WORKTREE_SHARED_RUNTIME_PATHS:
        source = CONTROL_PLANE_ROOT / relative_path
        target = worktree / relative_path
        if target.is_symlink():
            if target.resolve(strict=False) != source.resolve():
                raise RuntimeError(f"Refusing to replace existing worktree runtime resource: {relative_path}")
        elif target.exists():
            raise RuntimeError(f"Refusing to replace existing worktree runtime resource: {relative_path}")
        available.append((relative_path, source, target))

    for _relative_path, source, target in available:
        if not target.is_symlink():
            target.parent.mkdir(parents=True, exist_ok=True)
            target.symlink_to(source, target_is_directory=source.is_dir())
    return [relative_path.as_posix() for relative_path, _source, _target in available]


def validate_worktree_binding_mode(session: dict) -> str:
    """Validate and return one mutually exclusive worktree binding mode."""
    mode = str(session.get("binding_mode") or "legacy_grandfathered")
    if mode not in WORKTREE_BINDING_MODES:
        raise ValueError(f"Invalid worktree binding mode: {mode}")
    return mode


def _prepared_workspace_manifests(root: Path) -> list[Path]:
    """List the exact manifests covered by the checked-in pnpm workspace."""
    import yaml

    config = yaml.safe_load((root / "pnpm-workspace.yaml").read_text(encoding="utf-8"))
    patterns = config.get("packages") if isinstance(config, dict) else None
    if not isinstance(patterns, list) or not patterns or not all(
        isinstance(pattern, str) and pattern and not pattern.startswith("!")
        and not Path(pattern).is_absolute() and ".." not in Path(pattern).parts
        for pattern in patterns
    ):
        raise RuntimeError("Prepared dependencies require simple checked-in workspace patterns")
    manifests = {Path("package.json")}
    for pattern in patterns:
        manifests.update(
            (directory / "package.json").relative_to(root)
            for directory in root.glob(pattern)
            if (directory / "package.json").is_file()
        )
    return sorted(manifests)


def _manifest_differs_only_in_exports(candidate: Path, installed: Path) -> bool:
    """Compare valid manifest objects without relaxing any install-affecting field."""
    def unique_pairs(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError("Duplicate manifest key")
            result[key] = value
        return result

    def invalid_constant(value):
        raise ValueError(f"Invalid JSON constant: {value}")

    def finite_float(value):
        parsed = float(value)
        if not math.isfinite(parsed):
            raise ValueError("Non-finite manifest number")
        return parsed

    try:
        manifests = [
            json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique_pairs,
                       parse_constant=invalid_constant, parse_float=finite_float)
            for path in (candidate, installed)
        ]
        if not all(isinstance(manifest, dict) for manifest in manifests):
            return False
        for manifest in manifests:
            manifest.pop("exports", None)
        # JSON serialization preserves primitive types (True must not equal 1).
        return json.dumps(manifests[0], sort_keys=True) == json.dumps(manifests[1], sort_keys=True)
    except (OSError, UnicodeError, ValueError, TypeError):
        return False


def _validate_prepared_dependency_source(
    checkout: Path, prepared: Path, *, exports_only_manifests: frozenset[Path] = frozenset(),
) -> list[Path]:
    """Refuse stale or incomplete installed dependencies before touching checkout."""
    if checkout == prepared or (checkout / "node_modules").exists() or (checkout / "node_modules").is_symlink():
        raise RuntimeError("Prepared dependencies require a fresh integration checkout")
    checked_files = ["pnpm-lock.yaml", "pnpm-workspace.yaml", ".npmrc", ".pnpmfile.cjs"]
    for relative in checked_files:
        candidate = checkout / relative
        installed = prepared / relative
        if candidate.is_file() != installed.is_file() or (
            candidate.is_file() and _file_sha256(candidate) != _file_sha256(installed)
        ):
            raise RuntimeError(f"Prepared dependencies are stale: {relative} differs")
    candidate_manifests = _prepared_workspace_manifests(checkout)
    installed_manifests = _prepared_workspace_manifests(prepared)
    if candidate_manifests != installed_manifests:
        raise RuntimeError("Prepared dependencies are stale: workspace package set differs")
    if not exports_only_manifests.issubset(candidate_manifests):
        raise RuntimeError("Prepared dependencies require selected workspace manifests")
    for relative in candidate_manifests:
        if _file_sha256(checkout / relative) != _file_sha256(prepared / relative) and (
            relative not in exports_only_manifests
            or not _manifest_differs_only_in_exports(checkout / relative, prepared / relative)
        ):
            raise RuntimeError(f"Prepared dependencies are stale: {relative} differs")
    for relative in ("pnpm-lock.yaml", "pnpm-workspace.yaml"):
        if not (checkout / relative).is_file():
            raise RuntimeError(f"Prepared dependencies require {relative}")
    candidate_patches = {path.relative_to(checkout) for path in (checkout / "patches").rglob("*") if path.is_file()}
    installed_patches = {path.relative_to(prepared) for path in (prepared / "patches").rglob("*") if path.is_file()}
    if candidate_patches != installed_patches or any(
        _file_sha256(checkout / path) != _file_sha256(prepared / path) for path in candidate_patches
    ):
        raise RuntimeError("Prepared dependencies are stale: pnpm patches differ")
    modules = prepared / "node_modules"
    if not modules.is_dir() or not (modules / ".pnpm").is_dir() or not (modules / ".modules.yaml").is_file():
        raise RuntimeError("Prepared dependencies are unavailable: installed pnpm layout is missing")
    if _file_sha256(prepared / "pnpm-lock.yaml") != _file_sha256(modules / ".pnpm" / "lock.yaml"):
        raise RuntimeError("Prepared dependencies are stale: installed pnpm lock differs")
    import yaml

    layout = yaml.safe_load((modules / ".modules.yaml").read_text(encoding="utf-8"))
    root_manifest = json.loads((prepared / "package.json").read_text(encoding="utf-8"))
    if not isinstance(layout, dict) or layout.get("nodeLinker") != "isolated" or (
        layout.get("packageManager") != root_manifest.get("packageManager")
    ) or layout.get("virtualStoreDir") != ".pnpm" or not all(
        layout.get("included", {}).get(kind) is True
        for kind in ("dependencies", "devDependencies", "optionalDependencies")
    ):
        raise RuntimeError("Prepared dependencies are incompatible with the installed pnpm layout")
    for relative in candidate_manifests:
        package_root = prepared / relative.parent
        manifest = json.loads((prepared / relative).read_text(encoding="utf-8"))
        for dependency_kind in ("dependencies", "devDependencies", "optionalDependencies", "peerDependencies"):
            for name, version in manifest.get(dependency_kind, {}).items():
                if isinstance(version, str) and version.startswith((
                    "file:", "link:", "portal:", "git+file:", "./", "../", "/",
                )):
                    raise RuntimeError(
                        f"Prepared dependencies do not support local dependency {relative}:{name}"
                    )
        for name in set(manifest.get("dependencies", {})) | set(manifest.get("devDependencies", {})):
            if not (package_root / "node_modules" / name).exists():
                raise RuntimeError(f"Prepared dependencies are incomplete: {relative.parent}/{name}")
    return candidate_manifests


_PREPARED_DEPENDENCY_CACHE_DIRS = frozenset({".cache", ".vite", ".vite-temp", ".remotion"})


def _copy_prepared_dependency_entry(source: Path, target: Path, prepared: Path, checkout: Path) -> None:
    """Copy pnpm's small link/shim layout, keeping package bytes in prepared storage."""
    if source.is_symlink():
        link = source.readlink()
        if link.is_absolute():
            if not link.is_relative_to(prepared):
                raise RuntimeError(f"Prepared dependency link escapes its root: {source}")
            if not link.is_relative_to(prepared / "node_modules"):
                link = checkout / link.relative_to(prepared)
        target.symlink_to(link, target_is_directory=True)
    elif source.is_dir():
        target.mkdir()
        for entry in source.iterdir():
            if entry.name not in _PREPARED_DEPENDENCY_CACHE_DIRS:
                _copy_prepared_dependency_entry(entry, target / entry.name, prepared, checkout)
    elif source.is_file():
        if source.stat().st_size > 8 * 1024 * 1024:
            raise RuntimeError(f"Prepared dependency layout contains an oversized file: {source}")
        content = source.read_bytes()
        if ".bin" in source.parts:
            content = content.replace(os.fsencode(prepared), os.fsencode(checkout))
        target.write_bytes(content)
        shutil.copymode(source, target)
    else:
        raise RuntimeError(f"Prepared dependency layout contains an unsupported entry: {source}")


def _reuse_prepared_dependencies(
    checkout: Path, prepared: Path, *, exports_only_manifests: frozenset[Path] = frozenset(),
) -> None:
    """Mirror pnpm links into integration while resolving workspace packages locally."""
    checkout = checkout.resolve()
    prepared = prepared.resolve()
    manifests = _validate_prepared_dependency_source(
        checkout, prepared, exports_only_manifests=exports_only_manifests,
    )
    source_modules = prepared / "node_modules"
    target_modules = checkout / "node_modules"
    target_modules.mkdir()
    for entry in source_modules.iterdir():
        if entry.name in _PREPARED_DEPENDENCY_CACHE_DIRS:
            continue
        if entry.name == ".pnpm":
            target_store = target_modules / ".pnpm"
            target_store.mkdir()
            for stored in entry.iterdir():
                if stored.name == "node_modules":
                    _copy_prepared_dependency_entry(stored, target_store / stored.name, prepared, checkout)
                elif stored.name == "lock.yaml":
                    _copy_prepared_dependency_entry(stored, target_store / stored.name, prepared, checkout)
                elif stored.is_symlink():
                    raise RuntimeError(f"Prepared dependency package store contains a link: {stored}")
                elif stored.is_dir():
                    (target_store / stored.name).symlink_to(stored, target_is_directory=True)
        elif entry.name == "node_modules" and entry.is_symlink():
            (target_modules / "node_modules").symlink_to(target_modules, target_is_directory=True)
        else:
            _copy_prepared_dependency_entry(entry, target_modules / entry.name, prepared, checkout)
    workspace_roots = {
        json.loads((checkout / relative).read_text(encoding="utf-8"))["name"]: checkout / relative.parent
        for relative in manifests if relative != Path("package.json")
    }
    for name, expected in workspace_roots.items():
        hoisted = target_modules / ".pnpm/node_modules" / name
        if hoisted.is_symlink() and hoisted.resolve(strict=False) != expected:
            raise RuntimeError(f"Prepared hoisted workspace link points outside integration: {name}")
    for relative in manifests:
        package_root = checkout / relative.parent
        source_package_modules = prepared / relative.parent / "node_modules"
        if relative != Path("package.json") and source_package_modules.is_dir():
            _copy_prepared_dependency_entry(
                source_package_modules, package_root / "node_modules", prepared, checkout,
            )
        manifest = json.loads((checkout / relative).read_text(encoding="utf-8"))
        for name in set(manifest.get("dependencies", {})) | set(manifest.get("devDependencies", {})):
            dependency = package_root / "node_modules" / name
            if not dependency.exists():
                raise RuntimeError(f"Prepared dependency link is missing: {relative.parent}/{name}")
            if str(manifest.get("dependencies", {}).get(name, manifest.get("devDependencies", {}).get(name))).startswith("workspace:"):
                expected = workspace_roots.get(name)
                if expected is None or dependency.resolve() != expected:
                    raise RuntimeError(f"Prepared workspace link points outside integration: {name}")
    module_roots = [target_modules, *(
        checkout / relative.parent / "node_modules"
        for relative in manifests if relative != Path("package.json")
    )]
    for link in (entry for root in module_roots if root.is_dir() for entry in root.rglob("*")):
        if not link.is_symlink():
            continue
        # pnpm keeps links for platform-specific optional packages (for example
        # fsevents on Linux) even when their package directory is absent.
        resolved = link.resolve(strict=False)
        if not resolved.is_relative_to(checkout) and not resolved.is_relative_to(source_modules):
            raise RuntimeError(f"Prepared dependency link escapes integration and cached packages: {link}")


def bootstrap_session_worktree(
    worktree_path: str | Path, *, dependencies_prepared: bool = False,
) -> dict:
    """Install cached dependencies and generate prerequisites in one worktree."""
    worktree = Path(worktree_path).resolve()
    linked_resources = link_shared_worktree_resources(worktree)
    commands = []
    if not dependencies_prepared:
        commands.append(("dependency_install_failed", [
            "pnpm", "install", "--offline", "--frozen-lockfile",
            "--ignore-scripts", "--config.engine-strict=false",
        ]))
    commands.extend(("prerequisite_generation_failed", command) for command in [
        ["node", "frontend/packages/ui/scripts/build-tokens.js"],
        ["node", "frontend/packages/ui/scripts/build-translations.js"],
        ["node", "frontend/packages/ui/scripts/validate-locales.js"],
    ])
    started = time.monotonic()
    for reason, command in commands:
        try:
            rc, stdout, stderr = _run_cmd(
                command,
                cwd=str(worktree),
                timeout=WORKTREE_BOOTSTRAP_TIMEOUT_SECONDS,
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            return {
                "status": "failed",
                "reason": reason,
                "message": str(exc),
                "duration_ms": round((time.monotonic() - started) * 1000),
            }
        if rc != 0:
            return {
                "status": "failed",
                "reason": reason,
                "message": stderr or stdout or f"Command failed: {' '.join(command)}",
                "duration_ms": round((time.monotonic() - started) * 1000),
            }
    return {
        "status": "ready",
        "completed_at": _now_iso(),
        "duration_ms": round((time.monotonic() - started) * 1000),
        "shared_runtime_resources": linked_resources,
    }


# One process-local nesting marker complements the existing cross-process lock.
# Nested lifecycle helpers share their caller's transaction instead of flocking twice.
_WORKSPACE_NESTING = threading.local()
_WORKSPACE_THREAD_LOCKS: dict[str, threading.RLock] = {}
_WORKSPACE_THREAD_LOCKS_GUARD = threading.Lock()
WORKSPACE_OPERATION_HISTORY_LIMIT = 32
WORKSPACE_LIFECYCLE_VERSION = 1


def _run_workspace_transition(
    session_id: str,
    action: str,
    operation,
    *,
    expected_generation=None,
    operation_id="",
):
    """Serialize one lifecycle intent and reject stale owners before source writes."""
    if session_id in getattr(_WORKSPACE_NESTING, "active", set()):
        return operation()
    with _worktree_checkpoint_lock(session_id):
        current = _load_sessions().get("sessions", {}).get(session_id)
        if not isinstance(current, dict):
            raise RuntimeError("Workspace owner disappeared before transition")
        lifecycle = current.get("lifecycle") or {}
        generation = int(lifecycle.get("generation") or 0)
        operation_id = operation_id or secrets.token_hex(16)
        history = lifecycle.get("operations") or []
        prior = next((item for item in history if item.get("id") == operation_id), None)
        if prior:
            if prior.get("action") != action:
                raise RuntimeError(
                    "Workspace operation id reused for a different action"
                )
            if prior.get("status") == "completed":
                return prior["result"]
            raise RuntimeError(
                "Workspace operation needs explicit recovery; preserve current source"
            )
        if expected_generation is not None and generation != expected_generation:
            raise RuntimeError(
                f"Stale workspace generation: expected {expected_generation}, current {generation}"
            )
        metadata = current.get("worktree") or {}
        record = {
            "id": operation_id,
            "action": action,
            "generation": generation + 1,
            "expected_base": metadata.get("merged_commit")
            or metadata.get("base_commit")
            or "",
            "status": "running",
            "started_at": _now_iso(),
        }

        def begin(data):
            owner = data["sessions"][session_id]
            owner["lifecycle"] = {
                "version": WORKSPACE_LIFECYCLE_VERSION,
                "generation": generation + 1,
                "operations": [
                    *history[-(WORKSPACE_OPERATION_HISTORY_LIMIT - 1) :],
                    record,
                ],
            }

        _mutate_sessions(begin)
        active = getattr(_WORKSPACE_NESTING, "active", set())
        _WORKSPACE_NESTING.active = active | {session_id}
        try:
            result = operation()
        except BaseException:

            def fail(data):
                state = data["sessions"][session_id]["lifecycle"]
                state["operations"][-1]["status"] = "recovery_needed"

            _mutate_sessions(fail)
            raise
        finally:
            _WORKSPACE_NESTING.active = active

        def finish(data):
            state = data["sessions"][session_id]["lifecycle"]
            if state["generation"] != generation + 1:
                raise RuntimeError("Workspace generation changed during transition")
            state["operations"][-1].update(
                status="completed", result=result, finished_at=_now_iso()
            )

        _mutate_sessions(finish)
        return result


def _workspace_transition(action):
    """Route legacy entry points through the same owner; no second writer remains."""

    def decorate(function):
        @wraps(function)
        def wrapped(
            reference, *args, expected_generation=None, operation_id="", **kwargs
        ):
            data = _load_sessions()
            session_id = (
                str(reference) if str(reference) in data.get("sessions", {}) else ""
            )
            if not session_id:
                return function(reference, *args, **kwargs)
            generation = int(
                (data["sessions"][session_id].get("lifecycle") or {}).get("generation")
                or 0
            )
            return _run_workspace_transition(
                session_id,
                action + (":" + str(kwargs["event"]) if "event" in kwargs else ""),
                lambda: function(reference, *args, **kwargs),
                expected_generation=generation
                if expected_generation is None
                else expected_generation,
                operation_id=operation_id,
            )

        return wrapped

    return decorate


@_workspace_transition("ensure")
def ensure_session_worktree(session_id: str) -> dict:
    """Ensure one session has an active local git worktree and metadata."""
    session = _load_sessions().get("sessions", {}).get(session_id, {})
    metadata = session.get("worktree") or {}
    if metadata.get("path") and metadata.get("status") in {"active", "merged"}:
        return _ensure_session_worktree_impl(session_id)
    try:
        from scripts.resource_budget import reserve
    except ModuleNotFoundError:
        from resource_budget import reserve
    with reserve(CONTROL_PLANE_ROOT, WORKTREE_RESERVE_BYTES, operation=f"workspace:{session_id}",
                 min_free=WORKTREE_MIN_FREE_BYTES,
                 max_used_percent=WORKTREE_MAX_DISK_PERCENT):
        return _ensure_session_worktree_impl(session_id)


def _ensure_session_worktree_impl(session_id: str) -> dict:
    created: dict | None = None

    def existing(data: dict) -> dict | None:
        session = data.get("sessions", {}).get(session_id)
        if not session:
            raise RuntimeError(f"Session {session_id} not found")
        metadata = session.get("worktree")
        if isinstance(metadata, dict) and metadata.get("path") and metadata.get("status") in {"active", "merged"}:
            worktree_path = Path(str(metadata["path"]))
            if not _existing_direct_managed_worktree(worktree_path):
                raise RuntimeError(f"Session {session_id} has an invalid or missing managed worktree: {worktree_path}")
            if metadata.get("status") == "merged":
                metadata["status"] = "active"
            metadata["last_active"] = _now_iso()
            session["last_active"] = _now_iso()
            return dict(metadata)
        return None

    current = _mutate_sessions(existing)
    if current:
        current["shared_runtime_resources"] = link_shared_worktree_resources(current["path"])
        return current

    _enforce_worktree_creation_capacity()
    session_data = _load_sessions().get("sessions", {}).get(session_id, {})
    base_commit = (
        _fetch_origin_dev_commit()
        if _session_is_control_plane_repo(session_data)
        else _current_git_sha(_session_checkout_root(session_data))
    )
    path = _session_worktree_path(session_id)
    if not is_valid_managed_worktree_path(path):
        raise RuntimeError(f"Refusing nested or unmanaged session worktree path: {path}")
    path.parent.mkdir(parents=True, exist_ok=True)
    if not path.exists():
        rc, _stdout, stderr = _run_cmd(["git", "worktree", "add", str(path), base_commit])
        if rc != 0:
            raise RuntimeError(f"Failed to create session worktree: {stderr}")
    metadata = {
        "session_id": session_id,
        "path": str(path),
        "base_commit": base_commit,
        "status": "active",
        "created_at": _now_iso(),
        "last_active": _now_iso(),
    }

    def store(data: dict) -> dict:
        session = data.get("sessions", {}).get(session_id)
        if not session:
            raise RuntimeError(f"Session {session_id} not found")
        session["worktree"] = dict(metadata)
        session["last_active"] = _now_iso()
        return dict(metadata)

    created = _mutate_sessions(store)
    return created


def _worktree_changed_files(metadata: dict) -> list[str]:
    """Return repository-relative files changed in a session worktree."""
    worktree_path = metadata.get("path")
    base_commit = metadata.get("base_commit") or "HEAD"
    if not worktree_path:
        return []
    rc, stdout, stderr = _run_cmd(
        ["git", "diff", "--name-only", str(base_commit), "--"],
        cwd=str(worktree_path),
    )
    if rc != 0:
        raise RuntimeError(f"Failed to inspect worktree diff: {stderr}")
    changed = {line.strip() for line in stdout.splitlines() if line.strip()}
    rc, stdout, stderr = _run_cmd(
        ["git", "ls-files", "--others", "--exclude-standard"],
        cwd=str(worktree_path),
    )
    if rc != 0:
        raise RuntimeError(f"Failed to inspect worktree untracked files: {stderr}")
    changed.update(line.strip() for line in stdout.splitlines() if line.strip())
    return sorted(changed)


def _worktree_untracked_files(metadata: dict) -> set[str]:
    worktree_path = metadata.get("path")
    if not worktree_path:
        return set()
    rc, stdout, stderr = _run_cmd(
        ["git", "ls-files", "--others", "--exclude-standard"],
        cwd=str(worktree_path),
    )
    if rc != 0:
        raise RuntimeError(f"Failed to inspect worktree untracked files: {stderr}")
    return {line.strip() for line in stdout.splitlines() if line.strip()}


def _worktree_new_files(metadata: dict, files: set[str]) -> set[str]:
    """Return selected source files that do not exist in the recorded base."""
    worktree_path = metadata.get("path")
    base_commit = metadata.get("merged_commit") or metadata.get("base_commit") or ""
    if not worktree_path or not base_commit:
        return set()
    worktree_root = Path(str(worktree_path))
    new_files: set[str] = set()
    for relative_path in files:
        source = worktree_root / relative_path
        if not source.exists():
            continue
        rc, _stdout, _stderr = _run_cmd(
            ["git", "cat-file", "-e", f"{base_commit}:{relative_path}"],
            cwd=str(worktree_root),
        )
        if rc != 0:
            new_files.add(relative_path)
    return new_files


def _worktree_has_changes(metadata: dict) -> bool:
    return bool(_worktree_changed_files(metadata))


def _normalize_root_handoff_path(path_value: str | Path) -> str:
    """Return one safe repository-relative path for explicit root handoff."""
    raw = str(path_value or "").replace("\\", "/")
    candidate = Path(raw)
    if not raw or candidate.is_absolute() or ".." in candidate.parts:
        raise ValueError(f"Unsafe root handoff path: {path_value}")
    normalized = _canonical_stored_repo_path(raw).removeprefix("./")
    if not normalized or normalized == "." or normalized.startswith("/"):
        raise ValueError(f"Unsafe root handoff path: {path_value}")
    if is_protected_control_plane_path(normalized):
        raise ValueError(f"Protected control-plane path cannot be imported: {normalized}")
    if normalized in WORKTREE_ROOT_HANDOFF_DENIED_PATHS:
        raise ValueError(f"Sensitive runtime path cannot be imported: {normalized}")
    if any(normalized.startswith(prefix) for prefix in WORKTREE_ROOT_HANDOFF_DENIED_PREFIXES):
        raise ValueError(f"Shared runtime path cannot be imported: {normalized}")
    if any(normalized.startswith(prefix) for prefix in WORKTREE_NON_DEPLOYABLE_RUNTIME_PREFIXES):
        raise ValueError(f"Non-deployable runtime path cannot be imported: {normalized}")
    name = Path(normalized).name.lower()
    if name == ".env" or name.startswith(".env.") or name.endswith(WORKTREE_AUTO_INTEGRATION_SENSITIVE_SUFFIXES):
        raise ValueError(f"Sensitive file cannot be imported: {normalized}")
    resolved = (CONTROL_PLANE_ROOT / normalized).resolve(strict=False)
    try:
        resolved.relative_to(CONTROL_PLANE_ROOT.resolve())
    except ValueError as exc:
        raise ValueError(f"Root handoff path escapes the repository: {normalized}") from exc
    return normalized


def list_root_dirty_files(*, path_prefix: str = "") -> dict:
    """List safe dirty root paths without exposing file contents."""
    prefix = path_prefix.replace("\\", "/").removeprefix("./")
    if prefix:
        prefix_path = Path(prefix)
        if prefix_path.is_absolute() or ".." in prefix_path.parts:
            raise ValueError(f"Unsafe root dirty prefix: {path_prefix}")
        prefix = prefix.rstrip("/") + "/"

    dirty = _get_dirty_files(checkout_root=CONTROL_PLANE_ROOT)
    staged = _get_staged_files(checkout_root=CONTROL_PLANE_ROOT)
    rc, stdout, stderr = _run_cmd(
        ["git", "ls-files", "--others", "--exclude-standard"], cwd=str(CONTROL_PLANE_ROOT)
    )
    if rc != 0:
        raise RuntimeError(f"Failed to inspect root untracked files: {stderr}")
    untracked = {line.strip() for line in stdout.splitlines() if line.strip()}
    rc, stdout, stderr = _run_cmd(
        ["git", "diff", "--name-only", "origin/dev", "--"], cwd=str(CONTROL_PLANE_ROOT)
    )
    if rc != 0:
        raise RuntimeError(f"Failed to compare root files with origin/dev: {stderr}")
    differs_from_origin = {line.strip() for line in stdout.splitlines() if line.strip()} | untracked

    files: list[dict] = []
    omitted = 0
    for raw_path in sorted(dirty):
        if prefix and not (raw_path + "/").startswith(prefix):
            continue
        try:
            relative_path = _normalize_root_handoff_path(raw_path)
        except ValueError:
            omitted += 1
            continue
        root_path = CONTROL_PLANE_ROOT / relative_path
        if root_path.is_symlink() or (root_path.exists() and not root_path.is_file()):
            omitted += 1
            continue
        files.append({
            "path": relative_path,
            "state": "deleted" if not root_path.exists() else "untracked" if relative_path in untracked else "modified",
            "staged": relative_path in staged,
            "differs_from_origin": relative_path in differs_from_origin,
        })
    rc, origin_dev, stderr = _run_cmd(["git", "rev-parse", "origin/dev"], cwd=str(CONTROL_PLANE_ROOT))
    if rc != 0:
        raise RuntimeError(f"Failed to resolve origin/dev: {stderr}")
    return {
        "root": str(CONTROL_PLANE_ROOT),
        "origin_dev": origin_dev.strip(),
        "files": files,
        "omitted_unsafe_count": omitted,
    }


def import_root_dirty_file(
    path_value: str | Path,
    *,
    session_id: str = "",
) -> dict:
    """Copy one explicitly selected dirty root file into a clean session path."""
    relative_path = _normalize_root_handoff_path(path_value)
    data = _load_sessions()
    resolved_session_id = _resolve_session_id(
        data, session_id=session_id
    )
    session = data["sessions"][resolved_session_id]
    if not _session_is_control_plane_repo(session):
        raise RuntimeError("Root handoff is only available for the OpenMates control-plane repository")
    metadata = session.get("worktree")
    if not isinstance(metadata, dict) or not metadata.get("path"):
        raise RuntimeError(f"Session {resolved_session_id} has no managed worktree")
    worktree_root = Path(str(metadata["path"])).resolve()
    if not is_valid_managed_worktree_path(worktree_root) or not _existing_direct_managed_worktree(worktree_root):
        raise RuntimeError(f"Session {resolved_session_id} has an invalid managed worktree")
    if relative_path not in _get_dirty_files(checkout_root=CONTROL_PLANE_ROOT):
        raise RuntimeError(f"Root path is not currently dirty: {relative_path}")
    if relative_path in _get_dirty_files(checkout_root=worktree_root):
        raise RuntimeError(f"Session path already has local changes: {relative_path}")

    source = CONTROL_PLANE_ROOT / relative_path
    destination = worktree_root / relative_path
    try:
        destination.resolve(strict=False).relative_to(worktree_root)
    except ValueError as exc:
        raise RuntimeError(f"Session destination escapes through a symlink: {relative_path}") from exc
    if source.is_symlink() or (source.exists() and not source.is_file()):
        raise RuntimeError(f"Unsupported root handoff source: {relative_path}")
    if destination.is_symlink() or (destination.exists() and not destination.is_file()):
        raise RuntimeError(f"Unsupported session handoff destination: {relative_path}")

    source_state = "deleted"
    source_sha256 = ""
    if source.exists():
        source_state = "file"
        source_sha256 = _file_sha256(source)
        destination.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=destination.parent, prefix=".root-import-", delete=False) as handle:
            temporary = Path(handle.name)
        try:
            shutil.copy2(source, temporary)
            if _file_sha256(source) != source_sha256:
                raise RuntimeError(f"Root path changed during import: {relative_path}")
            temporary.replace(destination)
        finally:
            temporary.unlink(missing_ok=True)
    elif destination.exists():
        destination.unlink()

    imported_at = _now_iso()

    def record(current: dict) -> None:
        current_session = current.get("sessions", {}).get(resolved_session_id)
        if not isinstance(current_session, dict):
            raise RuntimeError(f"Session {resolved_session_id} disappeared during root import")
        if relative_path not in current_session.setdefault("modified_files", []):
            current_session["modified_files"].append(relative_path)
        current_session["workspace_state"] = "changes_pending"
        current_session["last_active"] = imported_at
        current_worktree = current_session.get("worktree")
        if not isinstance(current_worktree, dict):
            raise RuntimeError(f"Session {resolved_session_id} worktree disappeared during root import")
        imports = current_worktree.setdefault("root_imports", [])
        imports.append({
            "path": relative_path,
            "state": source_state,
            "sha256": source_sha256,
            "root_head": _current_git_sha(CONTROL_PLANE_ROOT),
            "imported_at": imported_at,
        })
        del imports[:-50]
        current_worktree["last_active"] = imported_at

    _mutate_sessions(record)
    return {
        "session_id": resolved_session_id,
        "path": relative_path,
        "state": source_state,
        "sha256": source_sha256,
        "worktree_path": str(worktree_root),
    }


def _worktree_head(path: str | Path) -> str:
    rc, stdout, stderr = _run_cmd(["git", "rev-parse", "HEAD"], cwd=str(path))
    if rc != 0:
        raise RuntimeError(f"Failed to inspect worktree HEAD: {stderr}")
    return stdout.strip()


def _worktree_branch(path: str | Path) -> str:
    rc, stdout, stderr = _run_cmd(["git", "branch", "--show-current"], cwd=str(path))
    if rc != 0:
        raise RuntimeError(f"Failed to inspect worktree branch: {stderr}")
    return stdout.strip()


def _session_worktree_warnings(session_id: str, session: dict) -> list[str]:
    """Return actionable warnings when session metadata and git state diverge."""
    metadata = session.get("worktree") if isinstance(session.get("worktree"), dict) else None
    if not isinstance(metadata, dict) or not metadata.get("path"):
        return []
    worktree_path = Path(str(metadata["path"]))
    if not worktree_path.exists():
        return [f"session {session_id} worktree path is missing: {worktree_path}"]
    warnings: list[str] = []
    try:
        head = _worktree_head(worktree_path)
        branch = _worktree_branch(worktree_path)
    except RuntimeError as exc:
        return [str(exc)]
    status = str(metadata.get("status") or "")
    merged_commit = str(metadata.get("merged_commit") or "")
    if status == "merged":
        if merged_commit and head != merged_commit:
            warnings.append(
                f"session {session_id} is marked merged at {merged_commit[:9]} but worktree HEAD is {head[:9]}"
            )
        if not branch:
            warnings.append(
                f"session {session_id} worktree is detached after merge; start a new worktree before follow-up edits or evidence"
            )
        pending_files = _worktree_changed_files(metadata)
        if pending_files:
            warnings.append(
                f"session {session_id} merged worktree still has {len(pending_files)} changed file(s); do not bind new evidence to this checkout"
            )
    elif status == "active" and not branch:
        warnings.append(f"session {session_id} active worktree is detached at {head[:9]}")
    return warnings


def _is_deployable_worktree_path(relative_path: str) -> bool:
    return not any(relative_path.startswith(prefix) for prefix in WORKTREE_NON_DEPLOYABLE_RUNTIME_PREFIXES)


def _session_deploy_files(session: dict, exclude: set[str]) -> list[str]:
    """Return the deploy file set, preferring the isolated worktree diff."""
    if not _session_is_control_plane_repo(session):
        dirty_files = _get_dirty_files(checkout_root=_session_checkout_root(session))
        tracked = {_canonical_stored_repo_path(path) for path in session.get("modified_files") or []}
        return sorted(f for f in tracked if f in dirty_files and f not in exclude and _is_deployable_worktree_path(f))

    metadata = session.get("worktree")
    if isinstance(metadata, dict) and metadata.get("path"):
        changed = set(_worktree_changed_files(metadata))
        tracked = {_canonical_stored_repo_path(path) for path in session.get("modified_files") or []}
        if metadata.get("merged_commit"):
            changed.update(tracked)
        changed = {relative_path for relative_path in changed if _is_deployable_worktree_path(relative_path)}
        deployed_states = metadata.get("root_applied_files")
        if metadata.get("merged_commit"):
            current_states = _snapshot_file_states(Path(metadata["path"]), sorted(changed))
            baseline_states = _snapshot_worktree_base_states(metadata, sorted(changed))
            changed = {
                relative_path
                for relative_path in changed
                if current_states.get(relative_path) != baseline_states.get(relative_path)
            }
        elif isinstance(deployed_states, dict):
            current_states = _snapshot_file_states(Path(metadata["path"]), sorted(changed))
            baseline_states = dict(deployed_states)
            changed = {
                relative_path
                for relative_path in changed
                if current_states.get(relative_path) != baseline_states.get(relative_path)
            }
        if tracked:
            changed &= tracked
        if changed:
            target_ref = f"{_session_repo_remote(session)}/{_session_repo_branch(session)}"
            try:
                current_states = _snapshot_file_states(Path(metadata["path"]), sorted(changed))
                target_states = _snapshot_worktree_base_states(
                    {"path": metadata["path"], "merged_commit": target_ref},
                    sorted(changed),
                )
                changed = {
                    relative_path
                    for relative_path in changed
                    if current_states.get(relative_path) != target_states.get(relative_path)
                }
            except RuntimeError:
                # A missing/stale remote-tracking ref must not hide real work.
                pass
        return sorted(f for f in changed if f not in exclude)
    dirty_files = _get_dirty_files(checkout_root=_session_checkout_root(session))
    return sorted(
        f for f in session.get("modified_files", [])
        if f in dirty_files and f not in exclude and _is_deployable_worktree_path(f)
    )


def is_protected_control_plane_path(path: str) -> bool:
    """Return whether a repository path belongs to the shared coding traffic controller."""
    normalized = _canonical_stored_repo_path(str(path or "").replace("\\", "/")).removeprefix("./")
    if normalized in PROTECTED_CONTROL_PLANE_EXACT_PATHS:
        return True
    return any(normalized.startswith(prefix) for prefix in PROTECTED_CONTROL_PLANE_PREFIXES)


def _current_runtime_allows_control_plane_deploy(session: dict | None) -> bool:
    """All supported agents use the reviewed isolated-worktree deployment lane."""
    return isinstance(session, dict)


def validate_product_session_deploy_paths(paths: list[str], session: dict | None = None) -> None:
    """Reject control-plane changes from the product-session deployment lane."""
    protected = sorted({path for path in paths if is_protected_control_plane_path(path)})
    if not protected:
        return
    if _current_runtime_allows_control_plane_deploy(session):
        return
    rendered = ", ".join(protected)
    raise RuntimeError(
        "CONTROL-PLANE DEPLOY BLOCKED — unbound sessions cannot deploy "
        f"shared orchestration files: {rendered}. Preserve the worktree and move these changes "
        "to a dedicated control-plane recovery branch for review."
    )


def _resolve_deploy_selection(
    session: dict,
    *,
    exclude: set[str],
    use_staged: bool = False,
    only: list[str] | None = None,
) -> tuple[list[str], str]:
    """Resolve one authoritative deploy file selector.

    Historical ``modified_files`` entries remain advisory. An explicit staged
    or path selector must never be widened with other dirty files from the same
    long-running session.
    """
    requested_only = {
        _canonical_stored_repo_path(path)
        for path in (only or [])
        if _canonical_stored_repo_path(path) not in exclude
    }
    if use_staged and requested_only:
        raise RuntimeError("--use-staged and --only are mutually exclusive deploy selectors")

    default_files = set(_session_deploy_files(session, exclude))
    if requested_only:
        unavailable = requested_only - default_files
        if unavailable:
            # Files git reports dirty in the session checkout are real work even
            # when modified_files never recorded them (edited via a sub-agent).
            dirty = {
                _canonical_stored_repo_path(path)
                for path in _get_dirty_files(
                    checkout_root=_session_checkout_root(session), missing_ok=True
                )
            }
            unavailable -= dirty
        if unavailable:
            raise RuntimeError(
                "--only contains files that are not dirty in this session's worktree: "
                + ", ".join(sorted(unavailable))
                + ". Check the path is repo-relative and edited inside the session worktree."
            )
        return sorted(requested_only), "only"

    if use_staged:
        checkout_root = _session_checkout_root(session)
        staged_files = (
            _get_staged_files()
            if checkout_root == CONTROL_PLANE_ROOT
            else _get_staged_files(checkout_root=checkout_root)
        )
        staged = {
            _canonical_stored_repo_path(path)
            for path in staged_files
            if _canonical_stored_repo_path(path) not in exclude
        }
        tracked = {
            _canonical_stored_repo_path(path)
            for path in session.get("modified_files") or []
        }
        foreign = sorted(staged - tracked)
        if foreign:
            raise RuntimeError(
                "--use-staged found staged files outside this session: " + ", ".join(foreign)
            )
        return sorted(staged), "staged"

    return sorted(default_files), "tracked_dirty"


def _build_deploy_manifest(
    session_id: str,
    session: dict,
    files: list[str],
    *,
    selector: str,
) -> dict:
    """Build a deterministic identity for one resolved source patch."""
    metadata = (
        session.get("worktree")
        if _session_is_control_plane_repo(session) and isinstance(session.get("worktree"), dict)
        else None
    )
    patch_id = _worktree_patch_id(metadata, files) if metadata and files else ""
    payload = {
        "session_id": session_id,
        "repository": _session_repo_id(session),
        "target_branch": _session_repo_branch(session),
        "source_base": str((metadata or {}).get("base_commit") or ""),
        "selector": selector,
        "selected_files": sorted(files),
        "generated_files": [],
        "patch_id": patch_id,
    }
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return {**payload, "manifest_id": hashlib.sha256(encoded).hexdigest()}


def _file_sha256(path: Path) -> str:
    """Return one content identity without exposing file contents."""
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _prepared_dependency_identity(root: Path) -> str:
    """Return the exact dependency lock identity for a prepared checkout."""
    lockfile = root / "pnpm-lock.yaml"
    if not lockfile.is_file():
        raise RuntimeError(f"Prepared dependency root has no pnpm-lock.yaml: {root}")
    return _file_sha256(lockfile)


def _link_prepared_dependencies(
    checkout_root: Path,
    dependency_root: Path,
    relative_paths: list[str],
) -> str:
    """Link immutable, lockfile-compatible dependency trees into one checkout."""
    checkout_identity = _prepared_dependency_identity(checkout_root)
    prepared_identity = _prepared_dependency_identity(dependency_root)
    if checkout_identity != prepared_identity:
        raise RuntimeError(
            "Prepared dependencies are stale for this patch base: lockfile identity mismatch"
        )
    for relative in relative_paths:
        source = dependency_root / relative
        target = checkout_root / relative
        if not source.is_dir():
            raise RuntimeError(f"Prepared dependency path is unavailable: {relative}")
        if target.exists() or target.is_symlink():
            raise RuntimeError(f"Validation checkout unexpectedly contains dependency state: {relative}")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.symlink_to(source, target_is_directory=True)
    return prepared_identity


def _installed_cli_identity(candidate_root: Path, executable: str = "") -> dict:
    """Inspect the installed CLI and candidate package without changing either."""
    requested = executable or os.environ.get("OPENMATES_CLI", "") or shutil.which("openmates") or ""
    if not requested:
        raise RuntimeError("The openmates executable is not installed or on PATH")
    executable_path = Path(requested).expanduser()
    if not executable_path.is_absolute():
        resolved_command = shutil.which(str(executable_path))
        if not resolved_command:
            raise RuntimeError(f"Could not resolve installed CLI executable: {requested}")
        executable_path = Path(resolved_command)
    executable_path = executable_path.absolute()
    resolved_path = executable_path.resolve(strict=True)
    installed_package_root = resolved_path.parent.parent
    installed_package_json = installed_package_root / "package.json"
    installed_metadata = json.loads(installed_package_json.read_text()) if installed_package_json.is_file() else {}

    candidate_package_root = candidate_root / "frontend" / "packages" / "openmates-cli"
    candidate_package_json = candidate_package_root / "package.json"
    if not candidate_package_json.is_file():
        raise RuntimeError("Candidate CLI package.json is unavailable")
    candidate_metadata = json.loads(candidate_package_json.read_text())
    candidate_dist = candidate_package_root / "dist" / "cli.js"
    installed_hash = _file_sha256(resolved_path)
    candidate_hash = _file_sha256(candidate_dist) if candidate_dist.is_file() else ""
    return {
        "executable_path": str(executable_path),
        "resolved_path": str(resolved_path),
        "installed_package_root": str(installed_package_root),
        "installed_version": str(installed_metadata.get("version") or ""),
        "installed_executable_sha256": installed_hash,
        "candidate_package_root": str(candidate_package_root),
        "candidate_version": str(candidate_metadata.get("version") or ""),
        "candidate_executable_sha256": candidate_hash,
        "contains_candidate_source": bool(candidate_hash and candidate_hash == installed_hash),
        "inspection_mutated_install": False,
    }



def _relative_repo_path_for_session(path_value: str | Path, session: dict | None = None) -> str:
    """Normalize a root or worktree path to a repository-relative file path."""
    stored_path = _canonical_stored_repo_path(path_value)
    if stored_path != str(path_value):
        return stored_path
    candidate = Path(stored_path)
    if not candidate.is_absolute():
        return stored_path
    try:
        resolved = candidate.resolve()
    except OSError:
        resolved = candidate
    metadata = session.get("worktree") if isinstance(session, dict) else None
    worktree_path = metadata.get("path") if isinstance(metadata, dict) else None
    if worktree_path:
        try:
            return resolved.relative_to(Path(worktree_path).resolve()).as_posix()
        except ValueError:
            pass
    repo_root = None
    if isinstance(session, dict):
        try:
            repo_root = _session_checkout_root(session)
        except ValueError:
            repo_root = None
    if repo_root:
        try:
            return resolved.relative_to(repo_root).as_posix()
        except ValueError:
            pass
    try:
        return resolved.relative_to(PROJECT_ROOT.resolve()).as_posix()
    except ValueError:
        pass
    return stored_path


def _canonical_stored_repo_path(path_value: str | Path) -> str:
    """Strip legacy internal worktree prefixes from a stored repository path."""
    normalized = str(path_value).replace("\\", "/")
    while match := WORKTREE_PATH_PREFIX_RE.match(normalized):
        normalized = normalized[match.end():]
    return normalized


# Session records written before the Claude Code migration used Codex field names.
LEGACY_AGENT_TASK_FIELDS = (
    ("codex_task_id", "agent_task_id"),
    ("codex_host", "agent_host"),
    ("codex_adopted_at", "agent_adopted_at"),
)


def _migrate_agent_task_fields(sessions: dict) -> None:
    """Rename legacy ``codex_*`` binding fields to tool-neutral ``agent_*`` names."""
    for session in sessions.values():
        if not isinstance(session, dict):
            continue
        for legacy, current in LEGACY_AGENT_TASK_FIELDS:
            if legacy in session:
                value = session.pop(legacy)
                if session.get(current) is None:
                    session[current] = value


def _normalize_session_state_paths(data: dict) -> None:
    """Canonicalize persisted path keys created by legacy nested-worktree hooks."""
    sessions = data.setdefault("sessions", {})
    _migrate_agent_task_fields(sessions)
    for session in sessions.values():
        if not isinstance(session, dict):
            continue
        normalized_files: list[str] = []
        for path_value in session.get("modified_files") or []:
            normalized = _relative_repo_path_for_session(path_value, session)
            if normalized not in normalized_files:
                normalized_files.append(normalized)
        session["modified_files"] = normalized_files
        if session.get("writing"):
            session["writing"] = _relative_repo_path_for_session(session["writing"], session)

    normalized_leases: dict[str, dict] = {}
    for path_value, lease in data.setdefault("edit_leases", {}).items():
        if not isinstance(lease, dict):
            continue
        session = sessions.get(lease.get("session_id"))
        normalized = _relative_repo_path_for_session(path_value, session)
        existing = normalized_leases.get(normalized)
        existing_updated = str((existing or {}).get("last_updated") or (existing or {}).get("since") or "")
        lease_updated = str(lease.get("last_updated") or lease.get("since") or "")
        if existing is None or lease_updated >= existing_updated:
            normalized_leases[normalized] = lease
    data["edit_leases"] = normalized_leases

    active_queue: list[dict] = []
    for item in data.setdefault("deploy_queue", []):
        if not isinstance(item, dict) or item.get("status") != "blocked":
            active_queue.append(item)
            continue
        session = sessions.get(item.get("session_id"))
        worktree = session.get("worktree") if isinstance(session, dict) else None
        if session is not None and (not isinstance(worktree, dict) or worktree.get("status") != "merged"):
            active_queue.append(item)
    data["deploy_queue"] = active_queue


def _resolve_session_id(data: dict, *, session_id: str = "", **retired) -> str:
    """Resolve only explicit identity, host-scoped agent binding or exact workspace."""
    try:
        from scripts.session_binding import resolve_session
    except ModuleNotFoundError:
        from session_binding import resolve_session
    try:
        return resolve_session(data, session_id=session_id, thread_id=_agent_task_identity(),
                               host=socket.gethostname(), cwd=PROJECT_ROOT, repo_id=DEFAULT_REPO_ID)
    except RuntimeError as exc:
        policy = _expiry_policy()
        manifest = policy.find_recovery_record(
            data, session_id=session_id, agent_task_id="" if session_id else _agent_task_identity()
        )
        if manifest is None:
            raise
        raise RuntimeError(f"{exc}. {policy.recovery_hint(manifest, WORKTREE_EXPIRY_ARCHIVE_RETENTION_HOURS)}") from exc


def _normalize_edit_lease_path(path_value: str | Path, session: dict | None = None) -> str | None:
    """Return a repo-relative file key for root/worktree paths, or None outside the repo."""
    candidate = Path(path_value)
    try:
        resolved = (candidate if candidate.is_absolute() else PROJECT_ROOT / candidate).resolve()
    except OSError:
        resolved = candidate if candidate.is_absolute() else PROJECT_ROOT / candidate
    metadata = session.get("worktree") if isinstance(session, dict) else None
    worktree_path = metadata.get("path") if isinstance(metadata, dict) else None
    if worktree_path:
        try:
            return resolved.relative_to(Path(worktree_path).resolve()).as_posix()
        except ValueError:
            pass
    try:
        return _canonical_stored_repo_path(resolved.relative_to(PROJECT_ROOT.resolve()).as_posix())
    except ValueError:
        pass
    return None


def _edit_lease_is_active(lease: dict) -> bool:
    """Return whether an edit lease is still active under the normal lock TTL."""
    last_updated = str(lease.get("last_updated") or lease.get("since") or "")
    try:
        return bool(last_updated and _minutes_since(last_updated) < STALE_LOCK_MINUTES)
    except (TypeError, ValueError):
        return False


def _lease_owner_matches(lease: dict, *, session_id: str = "") -> bool:
    return bool(session_id and lease.get("session_id") == session_id)


def _prune_stale_edit_leases(data: dict) -> list[str]:
    """Remove expired agent edit leases and return the released file keys."""
    leases = data.setdefault("edit_leases", {})
    released: list[str] = []
    for filepath, lease in list(leases.items()):
        if not isinstance(lease, dict) or not _edit_lease_is_active(lease):
            released.append(filepath)
            leases.pop(filepath, None)
    return released


def _format_edit_lease_conflict(filepath: str, lease: dict, sessions: dict) -> str:
    owner = str(lease.get("session_id") or "unknown")
    info = sessions.get(owner, {}) if isinstance(sessions, dict) else {}
    task = info.get("task") or "No task description recorded"
    task_id = info.get("agent_task_id") or "manual"
    last_updated = lease.get("last_updated") or lease.get("since") or ""
    try:
        age = f"{_minutes_since(str(last_updated)):.1f} minutes ago" if last_updated else "unknown"
    except (TypeError, ValueError):
        age = "unknown"
    return (
        f"BLOCKED: Another live agent has an edit lease on '{filepath}'.\n"
        f"Task: {task}\n"
        f"Last active: {age}; agent task: {task_id}; diagnostic id: {owner}.\n"
        "Agent next step: do not ask the user to interpret this id. Work on non-conflicting files, "
        "check `python3 scripts/sessions.py status`, or retry after the lease expires/releases. "
        "Ask the user only if this exact file blocks all useful progress."
    )


def _manual_write_claim_conflict(filepath: str, session_id: str, sessions: dict) -> str | None:
    """Return a conflict message when another session has a live manual claim."""
    for other_sid, other_info in sessions.items():
        if other_sid == session_id:
            continue
        if other_info.get("writing") != filepath:
            continue
        last_active = other_info.get("last_active", "")
        try:
            if last_active and _minutes_since(last_active) > STALE_LOCK_MINUTES:
                other_info["writing"] = None
                continue
        except (TypeError, ValueError):
            other_info["writing"] = None
            continue
        return _format_write_claim_conflict(filepath, other_sid, other_info)
    return None


def acquire_edit_leases(*, session_id: str = "", files: list[str]) -> dict:
    """Acquire short-lived multi-file edit leases for one agent edit tool call."""
    now = _now_iso()

    def mutate(data: dict) -> dict:
        sid = _resolve_session_id(data, session_id=session_id)
        sessions = data.setdefault("sessions", {})
        session = sessions[sid]
        _prune_stale_edit_leases(data)
        normalized_files = sorted(
            {
                normalized
                for raw_file in files
                if (normalized := _normalize_edit_lease_path(raw_file, session))
            }
        )
        if not normalized_files:
            session["last_active"] = now
            return {"session_id": sid, "files": []}

        leases = data.setdefault("edit_leases", {})
        for filepath in normalized_files:
            manual_conflict = _manual_write_claim_conflict(filepath, sid, sessions)
            if manual_conflict:
                raise RuntimeError(manual_conflict)
            existing = leases.get(filepath)
            if isinstance(existing, dict) and _edit_lease_is_active(existing) and not _lease_owner_matches(
                existing,
                session_id=sid,
            ):
                raise RuntimeError(_format_edit_lease_conflict(filepath, existing, sessions))

        for filepath in normalized_files:
            leases[filepath] = {
                "session_id": sid,
                "since": now,
                "last_updated": now,
            }
            if filepath not in session.get("modified_files", []):
                session.setdefault("modified_files", []).append(filepath)
        session["last_active"] = now
        return {"session_id": sid, "files": normalized_files}

    return _mutate_sessions(mutate)


def release_edit_leases(*, session_id: str = "", files: list[str] | None = None) -> dict:
    """Release matching edit leases. Missing sessions are tolerated for cleanup."""
    def mutate(data: dict) -> dict:
        sid = ""
        session = None
        try:
            sid = _resolve_session_id(data, session_id=session_id)
            session = data.get("sessions", {}).get(sid)
        except RuntimeError:
            sid = session_id
        normalized_files = None
        if files:
            normalized_files = {
                normalized
                for raw_file in files
                if (normalized := _normalize_edit_lease_path(raw_file, session))
            }
        leases = data.setdefault("edit_leases", {})
        released: list[str] = []
        for filepath, lease in list(leases.items()):
            if normalized_files is not None and filepath not in normalized_files:
                continue
            if not isinstance(lease, dict):
                leases.pop(filepath, None)
                released.append(filepath)
                continue
            if _lease_owner_matches(lease, session_id=sid):
                leases.pop(filepath, None)
                released.append(filepath)
        if session is not None:
            session["last_active"] = _now_iso()
        return {"session_id": sid, "files": sorted(released)}

    return _mutate_sessions(mutate)


def _worktree_patch_id(metadata: dict, files: list[str] | None = None) -> str:
    """Return a stable identifier for the current worktree diff."""
    worktree_path = metadata.get("path")
    base_commit = metadata.get("base_commit") or "HEAD"
    if not worktree_path:
        return ""
    untracked_files = _worktree_untracked_files(metadata)
    selected_files = set(files) if files is not None else None
    if selected_files is not None:
        new_files = (
            _worktree_new_files(metadata, selected_files) | untracked_files
        ) & selected_files
        tracked_files = sorted(selected_files - new_files)
    else:
        new_files = untracked_files
        tracked_files = []
    diff_command = ["git", "diff", "--binary", str(base_commit), "--"]
    if files is None or tracked_files:
        result = subprocess.run(
            diff_command + tracked_files,
            cwd=str(worktree_path),
            capture_output=True,
            timeout=120,
        )
        if result.returncode != 0:
            detail = result.stderr.decode("utf-8", errors="replace").strip()
            raise RuntimeError(f"Failed to hash worktree diff: {detail}")
        diff_bytes = result.stdout
    else:
        diff_bytes = b""
    digest = hashlib.sha256(diff_bytes)
    for relative_path in sorted(new_files):
        path = Path(worktree_path) / relative_path
        digest.update(relative_path.encode("utf-8"))
        if path.is_file():
            digest.update(path.read_bytes())
    return digest.hexdigest()


def _worktree_root_patch_is_applied(session_id: str, patch_id: str, files: list[str] | None = None) -> bool:
    """Return whether this exact worktree patch was already integrated into root."""
    if files is not None:
        return _worktree_root_patch_action(session_id, patch_id, files) == "applied"
    metadata = _load_sessions().get("sessions", {}).get(session_id, {}).get("worktree")
    return bool(patch_id and isinstance(metadata, dict) and metadata.get("root_applied_patch_id") == patch_id)


def _snapshot_file_states(base_path: Path, files: list[str]) -> dict[str, dict]:
    """Return content and executable-bit state for selected repository files."""
    states: dict[str, dict] = {}
    for relative_path in files:
        path = base_path / relative_path
        if not path.exists():
            states[relative_path] = {"exists": False}
            continue
        if not path.is_file():
            raise RuntimeError(f"Unsupported non-file deploy path: {relative_path}")
        states[relative_path] = {
            "exists": True,
            "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
            "executable": bool(path.stat().st_mode & 0o111),
        }
    return states


def _snapshot_worktree_base_states(metadata: dict, files: list[str]) -> dict[str, dict]:
    """Return selected states from the last deploy commit or original source base."""
    worktree_path = Path(str(metadata.get("path") or ""))
    reference_commit = str(metadata.get("merged_commit") or metadata.get("base_commit") or "")
    if not worktree_path.is_dir() or not reference_commit:
        raise RuntimeError("Worktree base metadata is incomplete")
    states: dict[str, dict] = {}
    for relative_path in files:
        mode = subprocess.run(
            ["git", "ls-tree", reference_commit, "--", f":(literal){relative_path}"],
            cwd=str(worktree_path),
            capture_output=True,
            text=True,
            timeout=30,
        )
        if mode.returncode != 0:
            raise RuntimeError(f"Could not inspect base file mode: {relative_path}")
        if not mode.stdout.strip():
            states[relative_path] = {"exists": False}
            continue
        content = subprocess.run(
            ["git", "show", f"{reference_commit}:{relative_path}"],
            cwd=str(worktree_path),
            capture_output=True,
            timeout=30,
        )
        if content.returncode != 0:
            raise RuntimeError(f"Could not inspect base file content: {relative_path}")
        states[relative_path] = {
            "exists": True,
            "sha256": hashlib.sha256(content.stdout).hexdigest(),
            "executable": mode.stdout.split(maxsplit=1)[0] == "100755",
        }
    return states


def _worktree_root_patch_action(session_id: str, patch_id: str, files: list[str]) -> str:
    """Return apply, applied, refresh, or conflict for a worktree integration retry."""
    metadata = _load_sessions().get("sessions", {}).get(session_id, {}).get("worktree")
    if not isinstance(metadata, dict) or not metadata.get("root_applied_patch_id"):
        return "apply"
    if metadata.get("root_applied_patch_id") == patch_id:
        return "applied" if _root_files_match_worktree(metadata, files) else "conflict"
    recorded_states = metadata.get("root_applied_files")
    if not isinstance(recorded_states, dict):
        return "conflict"
    missing_files = [relative_path for relative_path in files if relative_path not in recorded_states]
    base_states: dict[str, dict] = {}
    if missing_files:
        try:
            base_states = _snapshot_worktree_base_states(metadata, missing_files)
        except RuntimeError:
            return "conflict"
    expected = {
        relative_path: recorded_states.get(relative_path, base_states.get(relative_path))
        for relative_path in files
    }
    return "refresh" if _snapshot_file_states(CONTROL_PLANE_ROOT, files) == expected else "conflict"


def _record_worktree_root_patch(session_id: str, patch_id: str, files: list[str] | None = None) -> None:
    """Persist successful root integration so deploy retries are idempotent."""
    if not patch_id:
        raise ValueError("worktree patch id is required")

    def record(data: dict) -> None:
        metadata = data.get("sessions", {}).get(session_id, {}).get("worktree")
        if not isinstance(metadata, dict):
            raise RuntimeError(f"Session {session_id} worktree not found")
        metadata["root_applied_patch_id"] = patch_id
        metadata["root_applied_at"] = _now_iso()
        if files is not None:
            recorded_states = metadata.setdefault("root_applied_files", {})
            recorded_states.update(_snapshot_file_states(CONTROL_PLANE_ROOT, files))

    _mutate_sessions(record)


def _sync_worktree_files_to_root(metadata: dict, files: list[str]) -> None:
    """Refresh selected root files after a safely verified amended worktree retry."""
    worktree_path = metadata.get("path")
    if not worktree_path:
        raise RuntimeError("Session worktree path is missing")
    for relative_path in files:
        source = Path(worktree_path) / relative_path
        destination = CONTROL_PLANE_ROOT / relative_path
        if source.exists():
            if not source.is_file():
                raise RuntimeError(f"Unsupported non-file deploy path: {relative_path}")
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, destination)
        elif destination.exists() or destination.is_symlink():
            if not destination.is_file() and not destination.is_symlink():
                raise RuntimeError(f"Unsupported non-file deploy path: {relative_path}")
            destination.unlink()


def _mark_worktree_deployed(
    session_id: str,
    patch_id: str,
    commit_hash: str,
    *,
    integration: dict | None = None,
) -> None:
    """Mark a worktree merged and clear its matching blocked deploy record."""
    current_session = _load_sessions().get("sessions", {}).get(session_id, {})
    current_metadata = current_session.get("worktree") if isinstance(current_session, dict) else None
    source_head_matches_deployed_commit = False
    source_matches_deployed_commit = False
    if isinstance(current_metadata, dict) and current_metadata.get("path"):
        try:
            source_head_matches_deployed_commit = _worktree_head(current_metadata["path"]) == commit_hash
            source_matches_deployed_commit = (
                source_head_matches_deployed_commit
                and not _worktree_changed_files({**current_metadata, "base_commit": commit_hash})
            )
        except (OSError, RuntimeError):
            source_matches_deployed_commit = False
    # Synchronisation rebases any work created after the immutable deployment
    # checkpoint onto commit_hash.  A clean source at that exact commit is the
    # only state that may truthfully be called merged.  A patch fingerprint
    # cannot be compared here: after a successful deploy the selected patch is
    # part of HEAD and therefore correctly disappears from the working diff.
    merged_state_is_truthful = source_matches_deployed_commit

    def mark(data: dict) -> None:
        metadata = data.get("sessions", {}).get(session_id, {}).get("worktree")
        if isinstance(metadata, dict):
            metadata["status"] = "merged" if merged_state_is_truthful else "changes_pending"
            metadata["merged_commit"] = commit_hash
            if source_head_matches_deployed_commit:
                metadata["base_commit"] = commit_hash
            metadata["last_active"] = _now_iso()
            metadata.pop("pending_commit", None)
            metadata.pop("pending_commit_patch_id", None)
            if integration:
                metadata["integration"] = {
                    "id": integration.get("id"),
                    "patch_id": patch_id,
                    "source_base": integration.get("source_base"),
                    "final_base": integration.get("prepared_base"),
                    "commit": commit_hash,
                    "completed_at": _now_iso(),
                    "status": "merged",
                }
            session = data.get("sessions", {}).get(session_id)
            if isinstance(session, dict):
                session["workspace_state"] = "integrated" if merged_state_is_truthful else "changes_pending"
                auto = session.get("auto_integration")
                if isinstance(auto, dict):
                    auto["status"] = "integrated" if merged_state_is_truthful else "changes_pending"
                    auto["updated_at"] = _now_iso()
        if patch_id:
            data["deploy_queue"] = [
                item
                for item in data.setdefault("deploy_queue", [])
                if item.get("session_id") != session_id
            ]

    _mutate_sessions(mark)
    if merged_state_is_truthful:
        with _worktree_checkpoint_lock(session_id):
            latest_session = _load_sessions().get("sessions", {}).get(session_id, {})
            latest_auto = latest_session.get("auto_integration") if isinstance(latest_session.get("auto_integration"), dict) else {}
            if latest_auto.get("patch_id") == patch_id and latest_auto.get("status") == "integrated":
                _delete_worktree_checkpoint_ref(
                    session_id,
                    expected_commit=str(latest_auto.get("checkpoint_commit") or ""),
                )


def _git_is_ancestor(commit: str, target_ref: str) -> bool:
    """Return whether commit is reachable from target_ref."""
    if not commit or not target_ref:
        return False
    rc, _stdout, _stderr = _run_cmd(["git", "merge-base", "--is-ancestor", commit, target_ref])
    return rc == 0


def _record_worktree_pending_commit(session_id: str, patch_id: str, commit_hash: str) -> None:
    """Record a local deploy commit so a failed push can resume safely."""
    if not patch_id or not commit_hash:
        return

    def record(data: dict) -> None:
        metadata = data.get("sessions", {}).get(session_id, {}).get("worktree")
        if not isinstance(metadata, dict) or metadata.get("root_applied_patch_id") != patch_id:
            raise RuntimeError(f"Session {session_id} worktree integration state changed before commit")
        metadata["pending_commit"] = commit_hash
        metadata["pending_commit_patch_id"] = patch_id

    _mutate_sessions(record)


def _pending_worktree_push_commit(
    session_id: str,
    patch_id: str,
    files: list[str],
    dirty_files: list[str],
) -> str:
    """Return an exact clean local commit that should be pushed on deploy retry."""
    metadata = _load_sessions().get("sessions", {}).get(session_id, {}).get("worktree")
    if not isinstance(metadata, dict) or metadata.get("pending_commit_patch_id") != patch_id:
        return ""
    pending_commit = str(metadata.get("pending_commit") or "")
    if not pending_commit or set(files) & set(dirty_files):
        return ""
    rc, head_commit, _stderr = _run_cmd(["git", "rev-parse", "HEAD"])
    if rc != 0:
        return ""
    head_commit = head_commit.strip()
    if head_commit != pending_commit and not _root_files_match_worktree(metadata, files):
        return ""
    if _get_git_status_summary().get("unpushed", 0) <= 0:
        return ""
    return head_commit


def _root_files_match_worktree(metadata: dict, files: list[str]) -> bool:
    """Return whether selected root files exactly match their worktree versions."""
    worktree_path = metadata.get("path")
    if not worktree_path:
        return False
    for relative_path in files:
        source = Path(worktree_path) / relative_path
        destination = CONTROL_PLANE_ROOT / relative_path
        if source.exists() != destination.exists():
            return False
        if not source.exists():
            continue
        if not source.is_file() or not destination.is_file():
            return False
        if source.read_bytes() != destination.read_bytes():
            return False
        if (source.stat().st_mode & 0o111) != (destination.stat().st_mode & 0o111):
            return False
    return True


def _apply_worktree_diff_to_root(metadata: dict, files: list[str]) -> None:
    """Apply selected worktree changes to the root checkout working tree."""
    if not files:
        return
    worktree_path = metadata.get("path")
    base_commit = metadata.get("base_commit") or "HEAD"
    if not worktree_path:
        return
    untracked = _worktree_untracked_files(metadata) & set(files)
    tracked_files = [f for f in files if f not in untracked]
    diff_cmd = ["git", "diff", "--binary", str(base_commit), "--"] + tracked_files
    if tracked_files:
        diff_result = subprocess.run(
            diff_cmd,
            cwd=str(worktree_path),
            capture_output=True,
            text=False,
            timeout=120,
        )
        if diff_result.returncode != 0:
            raise RuntimeError(diff_result.stderr.decode("utf-8", errors="replace").strip())
        if diff_result.stdout:
            apply_result = subprocess.run(
                ["git", "apply", "--whitespace=nowarn", "-"],
                cwd=str(CONTROL_PLANE_ROOT),
                input=diff_result.stdout,
                capture_output=True,
                timeout=120,
            )
            if apply_result.returncode != 0:
                raise RuntimeError(apply_result.stderr.decode("utf-8", errors="replace").strip())
    for relative_path in sorted(untracked):
        source = Path(worktree_path) / relative_path
        destination = CONTROL_PLANE_ROOT / relative_path
        destination.parent.mkdir(parents=True, exist_ok=True)
        if source.is_file():
            shutil.copy2(source, destination)


class IntegrationConflict(RuntimeError):
    """A selected source patch cannot be reproduced on the requested dev base."""

    def __init__(self, message: str, *, patch_id: str, source_base: str, final_base: str):
        super().__init__(message)
        self.patch_id = patch_id
        self.source_base = source_base
        self.final_base = final_base


def _integration_worktree_path(session_id: str) -> Path:
    """Return a unique direct child reserved for disposable integration state."""
    safe_session_id = re.sub(r"[^a-zA-Z0-9_-]", "-", session_id)[:32] or "unknown"
    return AGENT_WORKTREES_DIR / f"{INTEGRATION_WORKTREE_PREFIX}{safe_session_id}-{secrets.token_hex(6)}"


def _integration_checkout_landed(path: Path, target_ref: str) -> bool:
    """Whether a leftover integration checkout's changes are all pushed (scripts/integration_checkout_expiry.py)."""
    try:
        from scripts.integration_checkout_expiry import integration_checkout_landed
    except ModuleNotFoundError:
        from integration_checkout_expiry import integration_checkout_landed
    return integration_checkout_landed(path, target_ref)


def _deploy_scaffolding_only(path: Path, ignored: list[str]) -> bool:
    try:
        from scripts.integration_checkout_expiry import deploy_scaffolding_only
    except ModuleNotFoundError:
        from integration_checkout_expiry import deploy_scaffolding_only
    return deploy_scaffolding_only(path, ignored, ENV_FILE)


def _is_integration_worktree_path(path: Path) -> bool:
    """Return whether path is a direct managed disposable integration checkout."""
    if ".." in path.parts:
        return False
    try:
        resolved = path.resolve(strict=False)
        parent = AGENT_WORKTREES_DIR.resolve(strict=False)
    except OSError:
        return False
    if resolved.parent != parent:
        return False
    if re.fullmatch(r"integration-[A-Za-z0-9_-]+-[0-9a-f]{12}", resolved.name):
        return True
    legacy = re.fullmatch(r"integration-[A-Za-z0-9_-]+-([0-9]{8}t[0-9]{4})", resolved.name)
    if legacy is None:
        return False
    try:
        datetime.strptime(legacy.group(1), "%Y%m%dt%H%M")
    except ValueError:
        return False
    return True


def _remove_integration_worktree(integration: dict) -> None:
    """Remove only a recognized disposable integration worktree."""
    path = Path(str(integration.get("path") or ""))
    if not _is_integration_worktree_path(path):
        raise RuntimeError(f"Refusing to remove unmanaged integration path: {path}")
    if not path.exists():
        return
    rc, _stdout, stderr = _run_cmd(
        ["git", "worktree", "remove", "--force", str(path)],
        cwd=str(CONTROL_PLANE_ROOT),
    )
    if rc != 0:
        raise RuntimeError(f"Could not remove integration worktree {path}: {stderr}")


def _split_specification_generated_artifacts(files: list[str]) -> tuple[list[str], list[str]]:
    """Separate deterministic Specification outputs from source patches."""
    generated = [relative_path for relative_path in files if relative_path in SPECIFICATION_GENERATED_ARTIFACTS]
    source = [relative_path for relative_path in files if relative_path not in SPECIFICATION_GENERATED_ARTIFACTS]
    return source, generated


def _split_rust_migration_generated_artifacts(files: list[str]) -> tuple[list[str], list[str]]:
    """Separate generated Rust migration YAML outputs from source patches."""
    generated = [relative_path for relative_path in files if relative_path in RUST_MIGRATION_GENERATED_ARTIFACTS]
    source = [relative_path for relative_path in files if relative_path not in RUST_MIGRATION_GENERATED_ARTIFACTS]
    return source, generated


def _should_regenerate_rust_migration_artifacts(files: list[str]) -> bool:
    """Return True when deploy inputs can change the generated Rust migration YAML."""
    return _touches_rust_migration_inputs(files) or any(
        relative_path in RUST_MIGRATION_GENERATED_ARTIFACTS for relative_path in files
    )


def _regenerate_rust_migration_artifacts(checkout_root: Path, files: list[str]) -> list[str]:
    """Rebuild and stage the generated Rust migration YAML in one checkout.

    Runs the checkout's own generator so outputs match exactly the sources that
    will be committed. Returns the generated paths that differ from HEAD.
    """
    if not _should_regenerate_rust_migration_artifacts(files):
        return []
    script = checkout_root / "scripts" / "rust_migration_yaml.py"
    if not script.exists():
        raise RuntimeError("Rust migration YAML generation unavailable: scripts/rust_migration_yaml.py is missing")
    rc, stdout, stderr = _run_cmd([sys.executable, str(script)], cwd=str(checkout_root), timeout=120)
    if rc != 0:
        raise RuntimeError(f"Rust migration YAML generation failed: {stderr or stdout}")
    generated = sorted(RUST_MIGRATION_GENERATED_ARTIFACTS)
    existing = [relative_path for relative_path in generated if (checkout_root / relative_path).exists()]
    if existing:
        rc, _stdout, stderr = _run_cmd(["git", "add", "--", *existing], cwd=str(checkout_root))
        if rc != 0:
            raise RuntimeError(f"Could not stage regenerated Rust migration YAML: {stderr}")
    rc, stdout, stderr = _run_cmd(
        ["git", "diff", "--cached", "--name-only", "HEAD", "--", *generated],
        cwd=str(checkout_root),
    )
    if rc != 0:
        raise RuntimeError(f"Could not inspect regenerated Rust migration YAML: {stderr}")
    return sorted(line.strip() for line in stdout.splitlines() if line.strip())


AGENTS_MD = "AGENTS.md"


def _regenerate_agents_md(checkout_root: Path) -> list[str]:
    """Rebuild and stage AGENTS.md (Codex instructions) from CLAUDE.md, rules and skills.

    Runs on every deploy, so a CLAUDE.md, rule or skill change, or a drift another
    deploy left on dev, never reaches dev without its AGENTS.md (owner, 23 Nov: a stale
    AGENTS.md must never block Codex chats). Returns ["AGENTS.md"] when it differs from HEAD.
    """
    script = checkout_root / "scripts" / "agents_md.py"
    if not script.exists():
        return []
    rc, stdout, stderr = _run_cmd([sys.executable, str(script), "generate", "--repo", str(checkout_root)],
                                  cwd=str(checkout_root), timeout=60)
    if rc != 0:
        raise RuntimeError(f"AGENTS.md generation failed: {stderr or stdout}")
    rc, _stdout, stderr = _run_cmd(["git", "add", "--", AGENTS_MD], cwd=str(checkout_root))
    if rc != 0:
        raise RuntimeError(f"Could not stage regenerated AGENTS.md: {stderr}")
    rc, stdout, stderr = _run_cmd(["git", "diff", "--cached", "--name-only", "HEAD", "--", AGENTS_MD],
                                  cwd=str(checkout_root))
    if rc != 0:
        raise RuntimeError(f"Could not inspect regenerated AGENTS.md: {stderr}")
    return [AGENTS_MD] if stdout.strip() else []


def _numstat_deletions(
    checkout_root: Path,
    base_ref: str,
    files: list[str],
    *,
    cached: bool = False,
) -> dict[str, int | None]:
    """Return per-file text deletions, using None for binary changes."""
    command = ["git", "diff", "--numstat"]
    if cached:
        command.append("--cached")
    command.extend([base_ref, "--", *files])
    rc, stdout, stderr = _run_cmd(command, cwd=str(checkout_root))
    if rc != 0:
        raise RuntimeError(f"Could not inspect integration deletion counts: {stderr}")
    deletions: dict[str, int | None] = {relative_path: 0 for relative_path in files}
    for line in stdout.splitlines():
        fields = line.split("\t", 2)
        if len(fields) != 3:
            continue
        _added, removed, relative_path = fields
        if relative_path not in deletions:
            continue
        deletions[relative_path] = None if removed == "-" else int(removed)
    return deletions


def _enforce_no_integration_deletion_amplification(
    source_metadata: dict,
    files: list[str],
    checkout_root: Path,
    *,
    patch_id: str,
    prepared_base: str,
) -> None:
    """Block stale worktree rebases that delete lines absent from the source edit.

    A long-lived worktree may retain an old file while partial deploy metadata
    advances ``merged_commit``. Diffing that old file against the newer global
    baseline turns unrelated upstream additions into apparent deletions. The
    actual worktree HEAD remains the authoritative statement of what the agent
    edited, so integration must never delete more text than that source patch.
    """
    if not files:
        return
    source_path = Path(str(source_metadata.get("path") or ""))
    source_head = _worktree_head(source_path)
    if not source_head:
        raise RuntimeError("Could not resolve the source worktree HEAD for deletion safety")
    review = source_metadata.get("reviewed_deploy")
    source_deletions = (
        review["deletions"] if review
        else _numstat_deletions(source_path, source_head, files)
    )
    integrated_deletions = _numstat_deletions(
        checkout_root,
        prepared_base,
        files,
        cached=True,
    )
    amplified = []
    for relative_path in files:
        source_count = source_deletions.get(relative_path)
        integrated_count = integrated_deletions.get(relative_path)
        if source_count is None or integrated_count is None or integrated_count <= source_count:
            continue
        amplified.append(f"{relative_path} ({source_count} intended, {integrated_count} integrated)")
    if amplified:
        source_base = str(source_metadata.get("merged_commit") or source_metadata.get("base_commit") or "")
        raise IntegrationConflict(
            "Deletion amplification detected while rebasing a stale worktree: "
            + ", ".join(amplified)
            + ". Refresh or reconcile these files against current origin/dev before deploying.",
            patch_id=patch_id,
            source_base=source_base,
            final_base=prepared_base,
        )


def _selected_paths_changed_between_refs(
    repo_root: Path,
    source_ref: str,
    target_ref: str,
    files: list[str],
) -> list[str]:
    """Return selected paths whose upstream content changed between two refs."""
    if not files or source_ref == target_ref:
        return []
    result = subprocess.run(
        [
            "git",
            "diff",
            "--name-only",
            "-z",
            source_ref,
            target_ref,
            "--",
            *(f":(literal){relative_path}" for relative_path in files),
        ],
        cwd=str(repo_root),
        capture_output=True,
        timeout=120,
    )
    if result.returncode != 0:
        detail = result.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"Could not inspect selected upstream changes: {detail}")
    return sorted(
        {
            raw_path.decode("utf-8", errors="replace")
            for raw_path in result.stdout.split(b"\0")
            if raw_path
        }
    )


def _regenerate_specification_artifacts(checkout_root: Path, generated_files: list[str]) -> None:
    """Regenerate selected Specification artifacts in an integration checkout."""
    if not generated_files:
        return
    script = checkout_root / "scripts" / "specifications.py"
    if not script.exists():
        raise RuntimeError("Specification artifact generation unavailable: scripts/specifications.py is missing")
    result = subprocess.run(
        [sys.executable, str(script), "generate", "--repo-root", str(checkout_root)],
        cwd=str(checkout_root),
        capture_output=True,
        text=True,
        timeout=120,
    )
    if result.returncode != 0:
        detail = result.stderr or result.stdout or "Specification artifact generation failed"
        raise RuntimeError(detail.strip())
    rc, _stdout, stderr = _run_cmd(["git", "add", "--", *sorted(generated_files)], cwd=str(checkout_root))
    if rc != 0:
        raise RuntimeError(f"Could not stage regenerated Specification artifacts: {stderr}")


def _apply_worktree_diff_to_checkout(
    source_metadata: dict,
    files: list[str],
    checkout_root: Path,
    *,
    patch_id: str,
    prepared_base: str,
    checkpoint_commit: str = "",
) -> None:
    """Apply selected source changes to a clean integration checkout and stage them."""
    source_path = Path(str(source_metadata.get("path") or ""))
    source_base = str(source_metadata.get("merged_commit") or source_metadata.get("base_commit") or "")
    if not source_path.is_dir() or not source_base:
        raise RuntimeError("Session source worktree metadata is incomplete")
    patch_files, specification_generated_files = _split_specification_generated_artifacts(files)
    patch_files, rust_migration_generated_files = _split_rust_migration_generated_artifacts(patch_files)
    if checkpoint_commit and checkpoint_commit == source_base:
        # An empty-diff checkpoint is the base itself: it carries no patch.
        checkpoint_commit = ""
    if checkpoint_commit:
        rc, checkpoint_parent, stderr = _run_cmd(
            ["git", "rev-parse", f"{checkpoint_commit}^"],
            cwd=str(CONTROL_PLANE_ROOT),
        )
        checkpoint_parent = checkpoint_parent.strip()
        if rc != 0 or checkpoint_parent != source_base:
            if not _checkpoint_has_unique_work(checkpoint_commit, source_metadata):
                # Nothing to preserve: reproduce the patch from the live worktree.
                checkpoint_commit = ""
            else:
                raise IntegrationConflict(
                    stderr
                    or (
                        f"Checkpoint {checkpoint_commit[:9]} holds unique work on base "
                        f"{checkpoint_parent[:9]}, not the recorded source base {source_base[:9]}; "
                        "inspect the session checkpoint ref before redeploying"
                    ),
                    patch_id=patch_id,
                    source_base=source_base,
                    final_base=prepared_base,
                )
    if checkpoint_commit:
        diff_result = subprocess.run(
            ["git", "diff", "--binary", source_base, checkpoint_commit, "--", *patch_files],
            cwd=str(CONTROL_PLANE_ROOT),
            capture_output=True,
            timeout=120,
        )
        if diff_result.returncode != 0:
            raise RuntimeError(diff_result.stderr.decode("utf-8", errors="replace").strip())
        diff_bytes = diff_result.stdout
        if diff_bytes:
            apply_command = ["git", "apply", "--index", "--whitespace=nowarn"]
            if prepared_base != source_base:
                apply_command.append("--3way")
            apply_result = subprocess.run(
                [*apply_command, "-"],
                cwd=str(checkout_root),
                input=diff_bytes,
                capture_output=True,
                timeout=120,
            )
            if apply_result.returncode != 0:
                detail = apply_result.stderr.decode("utf-8", errors="replace").strip()
                raise IntegrationConflict(
                    detail or "Checkpoint conflicts with current origin/dev",
                    patch_id=patch_id,
                    source_base=source_base,
                    final_base=prepared_base,
                )
        _regenerate_specification_artifacts(checkout_root, specification_generated_files)
        _regenerate_rust_migration_artifacts(checkout_root, files)
        _regenerate_agents_md(checkout_root)
        _enforce_no_integration_deletion_amplification(
            source_metadata,
            patch_files,
            checkout_root,
            patch_id=patch_id,
            prepared_base=prepared_base,
        )
        return
    current_patch_id = _worktree_patch_id(source_metadata, files)
    if current_patch_id != patch_id:
        raise IntegrationConflict(
            "Session source patch changed during integration preparation",
            patch_id=patch_id,
            source_base=source_base,
            final_base=prepared_base,
        )

    new_files = (
        _worktree_untracked_files(source_metadata)
        | _worktree_new_files(source_metadata, set(patch_files))
    ) & set(patch_files)
    new_files = {
        relative_path
        for relative_path in new_files
        if _run_cmd(
            ["git", "cat-file", "-e", f"{source_base}:{relative_path}"],
            cwd=str(source_path),
        )[0] != 0
    }
    tracked_files = [relative_path for relative_path in patch_files if relative_path not in new_files]
    if tracked_files:
        with tempfile.TemporaryDirectory(prefix="openmates-integration-index-") as temp_dir:
            index_env = {**os.environ, "GIT_INDEX_FILE": str(Path(temp_dir) / "index")}
            read_tree_result = subprocess.run(
                ["git", "read-tree", source_base],
                cwd=str(source_path),
                env=index_env,
                capture_output=True,
                timeout=120,
            )
            if read_tree_result.returncode != 0:
                raise RuntimeError(read_tree_result.stderr.decode("utf-8", errors="replace").strip())
            diff_result = subprocess.run(
                ["git", "diff", "--binary", source_base, "--", *tracked_files],
                cwd=str(source_path),
                env=index_env,
                capture_output=True,
                timeout=120,
            )
        if diff_result.returncode != 0:
            raise RuntimeError(diff_result.stderr.decode("utf-8", errors="replace").strip())
        if diff_result.stdout:
            apply_command = ["git", "apply", "--index", "--whitespace=nowarn"]
            if prepared_base != source_base:
                apply_command.append("--3way")
            apply_result = subprocess.run(
                [*apply_command, "-"],
                cwd=str(checkout_root),
                input=diff_result.stdout,
                capture_output=True,
                timeout=120,
            )
            if apply_result.returncode != 0:
                detail = apply_result.stderr.decode("utf-8", errors="replace").strip()
                raise IntegrationConflict(
                    detail or "Selected patch conflicts with current origin/dev",
                    patch_id=patch_id,
                    source_base=source_base,
                    final_base=prepared_base,
                )

    for relative_path in sorted(new_files):
        source = source_path / relative_path
        destination = checkout_root / relative_path
        if not source.is_file() or source.is_symlink():
            raise RuntimeError(f"Unsupported untracked deploy path: {relative_path}")
        if destination.exists() or destination.is_symlink():
            raise IntegrationConflict(
                f"Untracked source path already exists on current dev: {relative_path}",
                patch_id=patch_id,
                source_base=source_base,
                final_base=prepared_base,
            )
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, destination)
        rc, _stdout, stderr = _run_cmd(["git", "add", "--", relative_path], cwd=str(checkout_root))
        if rc != 0:
            raise RuntimeError(f"Could not stage untracked deploy path {relative_path}: {stderr}")

    _regenerate_specification_artifacts(checkout_root, specification_generated_files)
    _regenerate_rust_migration_artifacts(checkout_root, files)
    _regenerate_agents_md(checkout_root)
    _enforce_no_integration_deletion_amplification(
        source_metadata,
        patch_files,
        checkout_root,
        patch_id=patch_id,
        prepared_base=prepared_base,
    )


def _prepare_integration_worktree(
    session_id: str,
    source_metadata: dict,
    files: list[str],
    patch_id: str,
    prepared_base: str,
    *,
    checkpoint_commit: str = "",
) -> dict:
    """Create and populate one disposable exact-base integration checkout."""
    if not files or not patch_id or not prepared_base:
        raise ValueError("Integration preparation requires files, patch ID, and base commit")
    AGENT_WORKTREES_DIR.mkdir(parents=True, exist_ok=True)
    path = _integration_worktree_path(session_id)
    integration = {
        "id": path.name,
        "path": str(path),
        "session_id": session_id,
        "patch_id": patch_id,
        "source_base": str(source_metadata.get("merged_commit") or source_metadata.get("base_commit") or ""),
        "prepared_base": prepared_base,
        "files": sorted(files),
        "checkpoint_commit": checkpoint_commit,
        "created_at": _now_iso(),
    }
    rc, _stdout, stderr = _run_cmd(
        ["git", "worktree", "add", "--detach", str(path), prepared_base],
        cwd=str(CONTROL_PLANE_ROOT),
    )
    if rc != 0:
        raise RuntimeError(f"Could not create integration worktree at {prepared_base[:9]}: {stderr}")
    try:
        _apply_worktree_diff_to_checkout(
            source_metadata,
            files,
            path,
            patch_id=patch_id,
            prepared_base=prepared_base,
            checkpoint_commit=checkpoint_commit,
        )
    except Exception:
        _remove_integration_worktree(integration)
        raise
    return integration


def _rebuild_integration_worktree(
    integration: dict,
    source_metadata: dict,
    files: list[str],
    prepared_base: str,
) -> dict:
    """Discard stale prepared state and reproduce the same patch on a newer base."""
    _remove_integration_worktree(integration)
    prepare_args = (
        str(integration.get("session_id") or "unknown"),
        source_metadata,
        files,
        str(integration.get("patch_id") or ""),
        prepared_base,
    )
    checkpoint_commit = str(integration.get("checkpoint_commit") or "")
    if checkpoint_commit:
        return _prepare_integration_worktree(*prepare_args, checkpoint_commit=checkpoint_commit)
    return _prepare_integration_worktree(*prepare_args)


def enqueue_worktree_deploy(
    session_id: str,
    title: str,
    patch_id: str,
    *,
    reason: str,
    integration: dict | None = None,
    final_base: str = "",
) -> dict:
    """Record a visible blocked deploy item for manual retry."""
    now = _now_iso()
    item = {
        "id": f"deploy-{session_id}-{hashlib.sha256((patch_id or title).encode('utf-8')).hexdigest()[:10]}",
        "session_id": session_id,
        "title": title,
        "patch_id": patch_id,
        "status": "blocked",
        "reason": reason,
        "created_at": now,
        "updated_at": now,
        "next_action": "Resolve the root integration conflict, then rerun sessions.py deploy.",
    }
    if integration:
        item.update(
            {
                "integration_id": integration.get("id"),
                "source_base": integration.get("source_base"),
                "final_base": final_base or integration.get("prepared_base"),
                "next_action": "Resolve the source patch conflict against current origin/dev, then rerun sessions.py deploy.",
            }
        )

    def store(data: dict) -> dict:
        queue = data.setdefault("deploy_queue", [])
        for existing in queue:
            if existing.get("id") == item["id"]:
                existing.update(item)
                return dict(existing)
        queue.append(dict(item))
        return dict(item)

    return _mutate_sessions(store)


def _worktree_checkpoint_ref(session_id: str) -> str:
    """Return the local-only Git ref used to retain one session checkpoint."""
    safe_session_id = re.sub(r"[^A-Za-z0-9_-]", "-", session_id)[:64] or "unknown"
    return f"refs/openmates/checkpoints/{safe_session_id}"


def _checkpoint_has_unique_work(commit: str, metadata: dict | None = None) -> bool:
    """Return whether a checkpoint commit preserves anything not already on dev.

    A checkpoint without unique work is the session's own recorded base, any
    commit reachable from origin/dev, or a commit whose tree equals its
    parent's (an empty checkpoint). Such a commit can be discarded and
    recreated; anything else must be preserved for manual inspection.
    """
    if not commit:
        return False
    metadata = metadata or {}
    recorded = {str(metadata.get("base_commit") or ""), str(metadata.get("merged_commit") or "")}
    if commit in recorded - {""}:
        return False
    rc, _stdout, _stderr = _run_cmd(
        ["git", "merge-base", "--is-ancestor", commit, "refs/remotes/origin/dev"],
        cwd=str(CONTROL_PLANE_ROOT),
    )
    if rc == 0:
        return False
    rc, trees, _stderr = _run_cmd(
        ["git", "rev-parse", f"{commit}^{{tree}}", f"{commit}^^{{tree}}"],
        cwd=str(CONTROL_PLANE_ROOT),
    )
    tree_lines = trees.split() if rc == 0 else []
    if len(tree_lines) == 2 and tree_lines[0] == tree_lines[1]:
        return False
    return True


def _checkpoint_ref_expected_commit(session_id: str, checkpoint_ref: str, new_commit: str) -> str:
    """Return the compare-and-swap value without overwriting unrelated recovery state."""
    rc, previous_commit, _stderr = _run_cmd(
        ["git", "rev-parse", "--verify", checkpoint_ref],
        cwd=str(CONTROL_PLANE_ROOT),
    )
    if rc != 0:
        return "0" * 40
    previous_commit = previous_commit.strip()
    if previous_commit == new_commit:
        return previous_commit
    session = _load_sessions().get("sessions", {}).get(session_id, {})
    auto_integration = session.get("auto_integration") if isinstance(session.get("auto_integration"), dict) else {}
    if (
        auto_integration.get("checkpoint_ref") == checkpoint_ref
        and auto_integration.get("checkpoint_commit") == previous_commit
    ):
        return previous_commit
    # A normal deploy attempt creates the recovery commit before running its
    # gates. If a gate fails, that commit remains at the session-owned ref but
    # is intentionally not promoted into auto_integration metadata. A retry
    # must be able to replace that exact session checkpoint without weakening
    # the compare-and-swap guard for arbitrary commits or reused session IDs.
    rc, subject, _stderr = _run_cmd(
        ["git", "show", "-s", "--format=%s", previous_commit],
        cwd=str(CONTROL_PLANE_ROOT),
    )
    if rc == 0 and subject.strip() == f"checkpoint: preserve session {session_id}":
        return previous_commit
    worktree = session.get("worktree") if isinstance(session.get("worktree"), dict) else {}
    if not _checkpoint_has_unique_work(previous_commit, worktree):
        # Stale ref pointing at the recorded base or at integrated history
        # (for example an earlier empty-diff checkpoint): safe to replace.
        return previous_commit
    raise RuntimeError(f"Refusing to overwrite checkpoint ref with unverified provenance: {checkpoint_ref}")


def _delete_worktree_checkpoint_ref(session_id: str, *, expected_commit: str = "") -> bool:
    """Delete a local checkpoint ref after its exact patch is integrated."""
    command = ["git", "update-ref", "-d", _worktree_checkpoint_ref(session_id)]
    if expected_commit:
        command.append(expected_commit)
    rc, _stdout, _stderr = _run_cmd(command, cwd=str(CONTROL_PLANE_ROOT))
    if rc == 0:
        return True
    verify_rc, _actual, _verify_stderr = _run_cmd(
        ["git", "rev-parse", "--verify", _worktree_checkpoint_ref(session_id)],
        cwd=str(CONTROL_PLANE_ROOT),
    )
    return verify_rc != 0


def _discard_stale_worktree_checkpoint_ref(session_id: str, metadata: dict) -> bool:
    """Delete the session checkpoint ref only when it holds no unique work."""
    checkpoint_ref = _worktree_checkpoint_ref(session_id)
    rc, previous_commit, _stderr = _run_cmd(
        ["git", "rev-parse", "--verify", checkpoint_ref],
        cwd=str(CONTROL_PLANE_ROOT),
    )
    if rc != 0:
        return False
    previous_commit = previous_commit.strip()
    if _checkpoint_has_unique_work(previous_commit, metadata):
        return False
    return _delete_worktree_checkpoint_ref(session_id, expected_commit=previous_commit)


def _usable_supplied_checkpoint(checkpoint_commit: str, metadata: dict) -> str:
    """Return a supplied checkpoint, or "" when it must be recreated.

    A checkpoint equal to the source base is an empty checkpoint. A checkpoint
    whose parent is no longer the recorded source base (the lane was rebased or
    refreshed) is recreated when it has no unique work; one holding unique work
    is returned unchanged so integration hard-fails instead of dropping it.
    """
    if not checkpoint_commit:
        return ""
    source_base = str(metadata.get("merged_commit") or metadata.get("base_commit") or "")
    if checkpoint_commit == source_base:
        return ""
    rc, parent, _stderr = _run_cmd(["git", "rev-parse", f"{checkpoint_commit}^"], cwd=str(CONTROL_PLANE_ROOT))
    if rc == 0 and parent.strip() == source_base:
        return checkpoint_commit
    if not _checkpoint_has_unique_work(checkpoint_commit, metadata):
        print(
            f"Discarding stale checkpoint {checkpoint_commit[:9]} (no unique work; parent "
            f"is not source base {source_base[:9]}); recreating."
        )
        return ""
    return checkpoint_commit


@contextmanager
def _worktree_checkpoint_lock(session_id: str):
    """Serialize all lifecycle writers with reentrant nesting in one thread."""
    with _WORKSPACE_THREAD_LOCKS_GUARD:
        mutex = _WORKSPACE_THREAD_LOCKS.setdefault(session_id, threading.RLock())
    with mutex:
        held = getattr(_WORKSPACE_NESTING, "locks", set())
        if session_id in held:
            yield
            return
        WORKTREE_CHECKPOINT_LOCKS_DIR.mkdir(parents=True, exist_ok=True)
        safe_session_id = re.sub(r"[^A-Za-z0-9_-]", "-", session_id)[:64] or "unknown"
        with (WORKTREE_CHECKPOINT_LOCKS_DIR / f"{safe_session_id}.lock").open(
            "a+", encoding="utf-8"
        ) as handle:
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
            _WORKSPACE_NESTING.locks = held | {session_id}
            try:
                yield
            finally:
                _WORKSPACE_NESTING.locks = held
                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


def _prune_checkpoint_lock_files(data: dict) -> list[str]:
    """Remove orphaned checkpoint lock files after their session records expire."""
    if not WORKTREE_CHECKPOINT_LOCKS_DIR.is_dir():
        return []
    active_lock_names = {
        f"{re.sub(r'[^A-Za-z0-9_-]', '-', str(session_id))[:64] or 'unknown'}.lock"
        for session_id in data.get("sessions", {})
    }
    removed: list[str] = []
    cutoff = time.time() - CHECKPOINT_LOCK_RETENTION_HOURS * 60 * 60
    for lock_path in WORKTREE_CHECKPOINT_LOCKS_DIR.glob("*.lock"):
        if lock_path.name in active_lock_names:
            continue
        try:
            if lock_path.stat().st_mtime > cutoff:
                continue
            lock_path.unlink()
        except OSError:
            continue
        removed.append(lock_path.stem)
    try:
        WORKTREE_CHECKPOINT_LOCKS_DIR.rmdir()
    except OSError:
        pass
    return removed


def _create_worktree_checkpoint_commit(
    session_id: str,
    metadata: dict,
    files: list[str],
    patch_id: str,
) -> str:
    """Commit an exact source patch to a local ref without changing source or dev."""
    source_base = str(metadata.get("merged_commit") or metadata.get("base_commit") or "")
    if not source_base:
        raise RuntimeError("Cannot checkpoint a worktree without a source base")
    integration = _prepare_integration_worktree(session_id, metadata, files, patch_id, source_base)
    try:
        checkout_root = Path(str(integration["path"]))
        rc, _stdout, stderr = _run_cmd(
            ["git", "commit", "--no-verify", "-m", f"checkpoint: preserve session {session_id}"],
            cwd=str(checkout_root),
            timeout=300,
        )
        if rc != 0:
            diff_rc, _diff_stdout, diff_stderr = _run_cmd(
                ["git", "diff", "--cached", "--quiet"],
                cwd=str(checkout_root),
            )
            if diff_rc != 0:
                raise RuntimeError(f"Could not create worktree checkpoint commit: {stderr or _stdout or diff_stderr}")
            # Empty diff: there is nothing to preserve, so no ref is written.
            # Drop a stale ref that carries no unique work so it cannot block
            # a later deploy; keep compare-and-swap for anything else.
            _discard_stale_worktree_checkpoint_ref(session_id, metadata)
            return ""
        else:
            rc, commit_hash, stderr = _run_cmd(["git", "rev-parse", "HEAD"], cwd=str(checkout_root))
            commit_hash = commit_hash.strip()
            if rc != 0 or not commit_hash:
                raise RuntimeError(f"Could not resolve worktree checkpoint commit: {stderr}")
        checkpoint_ref = _worktree_checkpoint_ref(session_id)
        expected_commit = _checkpoint_ref_expected_commit(session_id, checkpoint_ref, commit_hash)
        rc, _stdout, stderr = _run_cmd(
            ["git", "update-ref", checkpoint_ref, commit_hash, expected_commit],
            cwd=str(CONTROL_PLANE_ROOT),
        )
        if rc != 0:
            raise RuntimeError(f"Could not retain worktree checkpoint ref: {stderr}")
        return commit_hash
    finally:
        _remove_integration_worktree(integration)


def _auto_integration_block_reason(files: list[str]) -> str:
    """Return a stable reason when a patch requires explicit operator review."""
    for relative_path in files:
        if any(relative_path == prefix or relative_path.startswith(prefix) for prefix in WORKTREE_AUTO_INTEGRATION_SENSITIVE_PREFIXES):
            return f"sensitive_path:{relative_path}"
        if relative_path.endswith(WORKTREE_AUTO_INTEGRATION_SENSITIVE_SUFFIXES) or WORKTREE_AUTO_INTEGRATION_SENSITIVE_PATH_RE.search(relative_path):
            return f"sensitive_path:{relative_path}"
    return ""






























def _validate_managed_worktree_path(path: str | Path) -> Path:
    managed_path = Path(path).resolve()
    if not is_valid_managed_worktree_path(managed_path):
        raise RuntimeError(
            f"Refusing agent worktree outside or nested beneath {AGENT_WORKTREES_DIR}: {managed_path}"
        )
    return managed_path


def _existing_direct_managed_worktree(path: str | Path, *, linked_paths: set[Path] | None = None) -> bool:
    """Return whether a path is a linked worktree of the control-plane repository."""
    candidate = Path(path)
    if not is_valid_managed_worktree_path(candidate) or not candidate.is_dir():
        return False
    if linked_paths is None:
        linked_paths = {
            Path(str(item.get("path") or "")).resolve()
            for item in _linked_git_worktrees()
            if item.get("path")
        }
    return candidate.resolve() in linked_paths


def _remove_git_worktree(metadata: dict) -> None:
    path = metadata.get("path")
    if not path:
        return
    managed_path = _validate_managed_worktree_path(path)
    rc, _stdout, stderr = _run_cmd(["git", "worktree", "remove", "--force", str(managed_path)])
    if rc != 0:
        raise RuntimeError(f"Failed to remove worktree {managed_path}: {stderr}")
    _run_cmd(["git", "worktree", "prune"])


def _linked_git_worktrees() -> list[dict]:
    """Return linked Git worktrees without changing repository state."""
    rc, stdout, stderr = _run_cmd(["git", "worktree", "list", "--porcelain"])
    if rc != 0:
        raise RuntimeError(f"Failed to list Git worktrees: {stderr}")
    records: list[dict] = []
    current: dict[str, str] = {}
    for line in [*stdout.splitlines(), ""]:
        if not line.strip():
            if current.get("path"):
                records.append(current)
            current = {}
            continue
        key, _, value = line.partition(" ")
        if key == "worktree":
            current["path"] = value
        elif key == "HEAD":
            current["head"] = value
        elif key == "branch":
            current["branch"] = value
        elif key == "detached":
            current["detached"] = "true"
    return records


def _worktree_candidate_id(path: str, metadata: dict | None = None) -> str:
    if metadata and metadata.get("session_id"):
        return str(metadata["session_id"])
    name = Path(path).name
    return name.removeprefix("agent-") if name.startswith("agent-") else name


def _candidate_last_active(session: dict | None, metadata: dict | None, path: Path, changed_files: list[str]) -> str:
    timestamps = [
        str((session or {}).get("last_active") or ""),
        str((metadata or {}).get("last_active") or ""),
    ]
    for relative_path in changed_files:
        candidate = path / relative_path
        try:
            timestamps.append(datetime.fromtimestamp(candidate.stat().st_mtime, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"))
        except OSError:
            continue
    valid = []
    for value in timestamps:
        if not value:
            continue
        try:
            valid.append((_parse_iso(value), value))
        except (TypeError, ValueError):
            continue
    if valid:
        return max(valid)[1]
    try:
        source_timestamps = [
            os.path.getmtime(child)
            for child in path.iterdir()
            if child.is_file() and child.name != ".git"
        ]
        if source_timestamps:
            return datetime.fromtimestamp(max(source_timestamps), timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    except OSError:
        pass
    try:
        return datetime.fromtimestamp(path.stat().st_mtime, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    except OSError:
        return ""


def _candidate_changed_files(path: Path, metadata: dict | None) -> list[str]:
    if not path.exists():
        return []
    effective = dict(metadata or {})
    effective["path"] = str(path)
    effective.setdefault("base_commit", "HEAD")
    return _worktree_changed_files(effective)


def _missing_managed_worktree_gitdir(path: Path) -> str:
    """Return a missing Git administrative path referenced by one managed worktree."""
    if not is_valid_managed_worktree_path(path) or not path.is_dir():
        return ""
    marker = path / ".git"
    try:
        marker_text = marker.read_text(encoding="utf-8").strip()
    except OSError:
        return ""
    prefix = "gitdir: "
    if not marker_text.startswith(prefix):
        return ""
    gitdir = Path(marker_text[len(prefix):].strip())
    if not gitdir.is_absolute():
        gitdir = (path / gitdir).resolve(strict=False)
    else:
        gitdir = gitdir.resolve(strict=False)
    expected_root = (CONTROL_PLANE_ROOT / ".git" / "worktrees").resolve(strict=False)
    try:
        gitdir.relative_to(expected_root)
    except ValueError:
        return ""
    return str(gitdir) if not gitdir.exists() else ""


def _discover_worktree_candidates(*, only_session_ids: set[str] | None = None) -> list[dict]:
    """Join sessions, linked worktrees, and physical worktree directories."""
    data = _load_sessions()
    sessions = data.get("sessions", {})
    by_path: dict[str, dict] = {}
    for session_id, session in sessions.items():
        metadata = session.get("worktree") if isinstance(session, dict) else None
        if not isinstance(metadata, dict) or not metadata.get("path"):
            continue
        by_path[str(Path(metadata["path"]).resolve())] = {
            "session_id": session_id,
            "session": session,
            "metadata": metadata,
        }

    linked = _linked_git_worktrees()
    managed_root = AGENT_WORKTREES_DIR.resolve()
    paths: dict[str, dict] = {}
    for item in linked:
        resolved = Path(item["path"]).resolve()
        try:
            resolved.relative_to(managed_root)
        except ValueError:
            if str(resolved) not in by_path:
                continue
        paths[str(resolved)] = dict(item)
    if AGENT_WORKTREES_DIR.exists():
        for pattern in ("agent-*", f"{INTEGRATION_WORKTREE_PREFIX}*"):
            for path in AGENT_WORKTREES_DIR.glob(pattern):
                if path.is_dir():
                    paths.setdefault(str(path.resolve()), {"path": str(path.resolve())})
    paths.update({path: {"path": path, **entry} for path, entry in by_path.items() if path not in paths})

    candidates: list[dict] = []
    root = CONTROL_PLANE_ROOT.resolve()
    for resolved_path, linked_item in sorted(paths.items()):
        path = Path(resolved_path)
        if path == root:
            continue
        registered = by_path.get(resolved_path, {})
        metadata = registered.get("metadata") if isinstance(registered.get("metadata"), dict) else {}
        session = registered.get("session") if isinstance(registered.get("session"), dict) else {}
        session_id = str(registered.get("session_id") or _worktree_candidate_id(resolved_path, metadata))
        if only_session_ids and session_id not in only_session_ids:
            continue
        worktree_kind = "integration" if _is_integration_worktree_path(path) else "source"
        inspection_error = ""
        try:
            changed_files = _candidate_changed_files(path, metadata)
        except (OSError, RuntimeError) as exc:
            changed_files = []
            inspection_error = str(exc)
        last_active = _candidate_last_active(session, metadata, path, changed_files)
        try:
            idle_hours = _hours_since(last_active) if last_active else float("inf")
        except (TypeError, ValueError):
            idle_hours = float("inf")
        candidates.append(
            {
                "session_id": session_id,
                "path": resolved_path,
                "head": linked_item.get("head", ""),
                "linked": bool(linked_item.get("head")),
                "registered": bool(registered),
                "session": session,
                "metadata": metadata,
                "worktree_kind": worktree_kind,
                "binding_mode": validate_worktree_binding_mode(session) if registered else "",
                "last_active": last_active,
                "idle_hours": idle_hours,
                "changed_files": changed_files,
                "inspection_error": inspection_error,
                "path_exists": path.is_dir(),
                "missing_gitdir": _missing_managed_worktree_gitdir(path),
            }
        )
    return candidates


def _target_file_bytes(target_ref: str, relative_path: str) -> bytes | None:
    result = subprocess.run(
        ["git", "show", f"{target_ref}:{relative_path}"],
        cwd=str(PROJECT_ROOT),
        capture_output=True,
        timeout=30,
    )
    return result.stdout if result.returncode == 0 else None


def _target_file_mode(target_ref: str, relative_path: str) -> str | None:
    result = subprocess.run(
        ["git", "ls-tree", target_ref, "--", relative_path],
        cwd=str(PROJECT_ROOT),
        capture_output=True,
        text=True,
        timeout=30,
    )
    if result.returncode != 0 or not result.stdout.strip():
        return None
    return result.stdout.split(maxsplit=1)[0]


def _local_file_mode(path: Path) -> str | None:
    if path.is_symlink():
        return "120000"
    if not path.is_file():
        return None
    return "100755" if path.stat().st_mode & 0o111 else "100644"


def _worktree_target_files_match(candidate: dict, target_ref: str) -> bool:
    path = Path(candidate.get("path") or "")
    changed_files = candidate.get("changed_files") or []
    if not path.exists() or not changed_files:
        return False
    for relative_path in changed_files:
        local_path = path / relative_path
        target_bytes = _target_file_bytes(target_ref, relative_path)
        target_mode = _target_file_mode(target_ref, relative_path)
        if local_path.exists() or local_path.is_symlink():
            local_mode = _local_file_mode(local_path)
            if local_mode is None:
                return False
            local_bytes = os.readlink(local_path).encode() if local_path.is_symlink() else local_path.read_bytes()
            if target_bytes is None or target_mode is None or local_mode != target_mode or local_bytes != target_bytes:
                return False
        elif target_bytes is not None or target_mode is not None:
            return False
    return True














def _classify_worktree_candidate(
    candidate: dict,
    target_ref: str,
    idle_threshold: int,
    approved_obsolete: set[str],
) -> dict:
    """Classify one worktree conservatively against an exact dev target."""
    result = dict(candidate)
    session_id = str(result.get("session_id") or "")
    candidate_idle_hours = float(result.get("idle_hours", float("inf")))
    if not result.get("path") or not session_id:
        result.update(classification="malformed", reason_code="missing_identity")
        return result
    if candidate_idle_hours < idle_threshold:
        result.update(classification="recent_active", reason_code="recent_activity")
        return result
    if session_id in approved_obsolete:
        result.update(classification="superseded", reason_code="review_approved_obsolete")
        return result
    if result.get("path_exists") is False:
        result.update(classification="missing_worktree", reason_code="registered_path_missing")
        return result
    if result.get("missing_gitdir"):
        result.update(classification="orphaned_git_metadata", reason_code="git_admin_missing")
        return result
    if result.get("inspection_error"):
        result.update(classification="malformed", reason_code="inspection_failed")
        return result
    if result.get("worktree_kind") == "integration":
        if result.get("changed_files"):
            result.update(classification="unique_stale", reason_code="integration_has_changes")
            return result
        result.update(classification="disposable_integration", reason_code="reproducible_integration_state")
        return result
    if result.get("classification") in {"integrated", "duplicated", "superseded", "unique_stale", "uncertain"}:
        return result
    metadata = result.get("metadata") if isinstance(result.get("metadata"), dict) else {}
    integration = metadata.get("integration") if isinstance(metadata.get("integration"), dict) else {}
    deployed_patch = str(metadata.get("root_applied_patch_id") or integration.get("patch_id") or "")
    merged_commit = str(metadata.get("merged_commit") or "")
    if merged_commit and _git_is_ancestor(merged_commit, target_ref):
        if _worktree_target_files_match(result, merged_commit):
            result.update(classification="integrated", reason_code="merged_file_states_reachable")
            return result
    if deployed_patch and merged_commit and _git_is_ancestor(merged_commit, target_ref):
        try:
            current_patch = _worktree_patch_id(metadata)
        except (OSError, RuntimeError):
            current_patch = ""
        if current_patch == deployed_patch:
            result.update(classification="integrated", reason_code="recorded_patch_reachable")
            return result
    if _worktree_target_files_match(result, target_ref):
        result.update(classification="duplicated", reason_code="target_files_match")
        return result
    changed_files = result.get("changed_files") or []
    head = str(result.get("head") or "")
    if not changed_files and head and _git_is_ancestor(head, target_ref):
        result.update(classification="integrated", reason_code="clean_head_reachable")
        return result
    result.update(
        classification="unique_stale" if changed_files else "uncertain",
        reason_code="unique_changes" if changed_files else "unproven_head",
    )
    return result


def _remove_reconciled_worktree(candidate: dict) -> None:
    candidate_path = Path(str(candidate.get("path") or ""))
    path = (
        candidate_path.resolve()
        if _is_integration_worktree_path(candidate_path)
        else _validate_managed_worktree_path(candidate_path)
    )
    rc, _stdout, stderr = _run_cmd(["git", "worktree", "remove", "--force", str(path)])
    if rc != 0 and path.exists():
        try:
            shutil.rmtree(path)
        except OSError as host_exc:
            try:
                _remove_expired_worktree_with_container(path)
            except (OSError, RuntimeError) as cleanup_exc:
                details = "; ".join(
                    item for item in (stderr.strip(), str(host_exc), str(cleanup_exc)) if item
                )
                raise RuntimeError(f"Failed to remove worktree {path}: {details}") from cleanup_exc
    if path.exists():
        raise RuntimeError(f"Worktree still exists after removal: {path}")
    _run_cmd(["git", "worktree", "prune"])


def _quarantine_orphaned_worktree(candidate: dict) -> Path:
    """Move an unreadable managed worktree aside without deleting source bytes."""
    source = _validate_managed_worktree_path(str(candidate.get("path") or ""))
    if not source.is_dir() or not _missing_managed_worktree_gitdir(source):
        raise RuntimeError(f"Refusing to quarantine a worktree without missing Git metadata: {source}")
    try:
        WORKTREE_ORPHAN_RECOVERY_DIR.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        raise RuntimeError(f"Could not create orphan recovery directory: {exc}") from exc
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    destination = WORKTREE_ORPHAN_RECOVERY_DIR / f"{source.name}-{timestamp}-{secrets.token_hex(3)}"
    try:
        shutil.move(str(source), str(destination))
    except OSError as exc:
        raise RuntimeError(f"Could not quarantine orphaned worktree {source}: {exc}") from exc
    if source.exists() or not destination.is_dir():
        raise RuntimeError(f"Could not quarantine orphaned worktree {source}")
    _run_cmd(["git", "worktree", "prune"])
    return destination


def _retained_worktree_checkpoint_ref(session_id: str) -> str:
    checkpoint_ref = _worktree_checkpoint_ref(session_id)
    rc, _stdout, _stderr = _run_cmd(["git", "show-ref", "--verify", "--quiet", checkpoint_ref])
    return checkpoint_ref if rc == 0 else ""


def _refresh_reconciliation_candidate(
    candidate: dict,
    data: dict,
    target_ref: str,
    idle_hours: int,
    approved_obsolete: set[str],
) -> dict:
    """Re-read one deletion candidate while the sessions-state lock is held."""
    session_id = str(candidate.get("session_id") or "")
    current_session = data.get("sessions", {}).get(session_id)
    session = current_session if isinstance(current_session, dict) else {}
    metadata = session.get("worktree") if isinstance(session.get("worktree"), dict) else candidate.get("metadata", {})
    path = Path(str((metadata or {}).get("path") or candidate.get("path") or ""))
    fresh = {
        key: value
        for key, value in candidate.items()
        if key not in {"classification", "reason_code", "inspection_error"}
    }
    fresh["path"] = str(path)
    fresh["metadata"] = metadata or {}
    try:
        fresh["changed_files"] = _candidate_changed_files(path, metadata or {})
        fresh["inspection_error"] = ""
    except (OSError, RuntimeError) as exc:
        fresh["changed_files"] = []
        fresh["inspection_error"] = str(exc)
    fresh["path_exists"] = path.is_dir()
    fresh["missing_gitdir"] = _missing_managed_worktree_gitdir(path)
    fresh["last_active"] = _candidate_last_active(session, metadata or {}, path, fresh["changed_files"])
    try:
        fresh["idle_hours"] = _hours_since(fresh["last_active"]) if fresh["last_active"] else float("inf")
    except (TypeError, ValueError):
        fresh["idle_hours"] = float("inf")
    # A write marker or edit lease can survive a crashed session indefinitely.
    # Their acquisition paths also refresh session.last_active, so the timestamp
    # is the authoritative liveness signal here. Treating the marker alone as
    # activity makes stale orphaned worktrees impossible to reconcile.
    if _expiry_policy().chat_has_waiter(str(session.get("agent_task_id") or ""), CONTROL_PLANE_ROOT):
        return {**fresh, "classification": "recent_active", "reason_code": "waiting_chat"}
    return _classify_worktree_candidate(fresh, target_ref, idle_hours, approved_obsolete)


def _prune_deletion_manifests(data: dict) -> None:
    retained = []
    for manifest in data.setdefault("worktree_deletion_manifests", []):
        deleted_at = str(manifest.get("deleted_at") or "")
        try:
            expired = not deleted_at or _hours_since(deleted_at) >= WORKTREE_MANIFEST_RETENTION_HOURS
        except (TypeError, ValueError):
            expired = True
        if not expired:
            retained.append(manifest)
    data["worktree_deletion_manifests"] = retained


def _queue_coordinated_worktree_cleanup() -> bool:
    try:
        from scripts.disk_coordinator import configured, owner_check
    except ModuleNotFoundError:
        from disk_coordinator import configured, owner_check
    disk_owner = configured(CONTROL_PLANE_ROOT)
    if disk_owner is None or owner_check(disk_owner):
        return False
    if os.environ.get("OPENMATES_DISK_OWNER_FD"):
        # Invoked by the coordinator itself: re-queueing would only schedule
        # this same job again, so fail visibly instead of looping.
        raise RuntimeError("Coordinator-invoked worktree reconcile lost disk ownership; not re-queueing")
    disk_owner.enqueue_maintenance(CONTROL_PLANE_ROOT, "worktrees")
    return True


# Classes a lifecycle-managed session may still be reclaimed under: the work is
# provably on dev (or reproducible) and the worktree has no changed files.
LIFECYCLE_RECLAIMABLE_CLASSES = frozenset({"integrated", "disposable_integration"})


def _reconcile_idle_threshold(idle_hours: int | None, only_classes: set[str] | None) -> int:
    """Resolve the idle threshold; reclaimable-only runs default to the shorter window."""
    if idle_hours is not None:
        return idle_hours
    if only_classes and set(only_classes) <= LIFECYCLE_RECLAIMABLE_CLASSES:
        return WORKTREE_INTEGRATED_IDLE_HOURS
    return WORKTREE_CLEANUP_IDLE_HOURS


def reconcile_session_worktrees(
    *,
    target_ref: str = "origin/dev",
    idle_hours: int | None = None,
    apply_safe: bool = False,
    approved_obsolete: set[str] | None = None,
    only_session_ids: set[str] | None = None,
    only_classes: set[str] | None = None,
    coordinated: bool = True,
) -> dict:
    """Report or safely apply reconciliation for all known agent worktrees.

    ``only_classes`` narrows which safe classifications may be deleted.
    ``coordinated=False`` runs in-process instead of queueing on the disk
    coordinator; callers use it only with integrated/disposable classes.
    ``idle_hours=None`` uses ``WORKTREE_INTEGRATED_IDLE_HOURS`` when only the
    reclaimable classes are requested and ``WORKTREE_CLEANUP_IDLE_HOURS`` otherwise.
    """
    idle_hours = _reconcile_idle_threshold(idle_hours, only_classes)
    if apply_safe and coordinated and _queue_coordinated_worktree_cleanup():
        return {"target_ref": target_ref, "target_commit": "", "apply_safe": True,
                "items": [], "deleted": [], "unresolved": [], "queued": True}
    approved = set(approved_obsolete or set())
    rc, target_commit, stderr = _run_cmd(["git", "rev-parse", target_ref])
    if rc != 0:
        raise RuntimeError(f"Failed to resolve {target_ref}: {stderr}")
    target_commit = target_commit.strip()
    items = []
    if only_session_ids:
        try:
            discovered = _discover_worktree_candidates(only_session_ids=only_session_ids)
        except TypeError as exc:
            # Preserve compatibility with tests and downstream wrappers that
            # monkeypatch the historical zero-argument discovery hook.
            if "unexpected keyword argument" not in str(exc):
                raise
            discovered = _discover_worktree_candidates()
            discovered = [
                candidate
                for candidate in discovered
                if str(candidate.get("session_id") or "") in only_session_ids
            ]
    else:
        discovered = _discover_worktree_candidates()
    for candidate in discovered:
        if candidate.get("classification"):
            item = dict(candidate)
            if float(item.get("idle_hours", float("inf"))) < idle_hours:
                item.update(classification="recent_active", reason_code="recent_activity")
        else:
            item = _classify_worktree_candidate(candidate, target_commit, idle_hours, approved)
        items.append(item)

    safe_classes = {
        "integrated",
        "duplicated",
        "superseded",
        "disposable_integration",
        "missing_worktree",
        "orphaned_git_metadata",
    }
    if only_classes is not None:
        safe_classes &= set(only_classes)
    deletable = [
        item for item in items
        if item.get("classification") in safe_classes and float(item.get("idle_hours", float("inf"))) >= idle_hours
    ]
    deleted: list[str] = []
    if apply_safe:
        refreshed_by_id: dict[str, dict] = {}

        def record(data: dict) -> None:
            _prune_deletion_manifests(data)
            sessions = data.setdefault("sessions", {})
            queue = data.setdefault("deploy_queue", [])
            manifests = data.setdefault("worktree_deletion_manifests", [])
            for item in deletable:
                lifecycle_managed = (
                    (sessions.get(str(item.get("session_id")), {}).get("lifecycle") or {}).get("version")
                    == WORKSPACE_LIFECYCLE_VERSION
                )
                if lifecycle_managed and item.get("classification") not in LIFECYCLE_RECLAIMABLE_CLASSES:
                    continue
                fresh = _refresh_reconciliation_candidate(item, data, target_commit, idle_hours, approved)
                session_id = str(fresh["session_id"])
                refreshed_by_id[session_id] = fresh
                if (
                    fresh.get("classification") not in safe_classes
                    or float(fresh.get("idle_hours", float("inf"))) < idle_hours
                ):
                    continue
                if lifecycle_managed and (
                    fresh.get("classification") not in LIFECYCLE_RECLAIMABLE_CLASSES
                    or fresh.get("inspection_error")
                    or (
                        fresh.get("changed_files")
                        and not _worktree_target_files_match(fresh, target_commit)
                    )
                ):
                    # Lifecycle sessions are reclaimed only when integrated,
                    # clean (no file differs from dev) and idle.
                    continue
                try:
                    recovery_path = ""
                    if fresh.get("classification") == "orphaned_git_metadata":
                        recovery_path = str(_quarantine_orphaned_worktree(fresh))
                    else:
                        _remove_reconciled_worktree(fresh)
                except RuntimeError as exc:
                    fresh["classification"] = "cleanup_blocked"
                    fresh["reason_code"] = "remove_failed"
                    fresh["cleanup_error"] = str(exc)
                    continue
                deleted.append(session_id)
                sessions.pop(session_id, None)
                queue[:] = [entry for entry in queue if entry.get("session_id") != session_id]
                manifests.append(
                    {
                        "session_id": session_id,
                        "worktree_name": Path(str(fresh.get("path") or "")).name,
                        "classification": str(fresh.get("classification") or ""),
                        "reason": str(fresh.get("classification") or ""),
                        "reason_code": str(fresh.get("reason_code") or ""),
                        "last_active": str(fresh.get("last_active") or ""),
                        "changed_file_count": len(fresh.get("changed_files") or []),
                        "head": str(fresh.get("head") or ""),
                        "target_commit": target_commit,
                        "recovery_path": recovery_path,
                        "checkpoint_ref": (
                            _retained_worktree_checkpoint_ref(session_id)
                            if fresh.get("classification") == "orphaned_git_metadata"
                            else ""
                        ),
                        "deleted_at": _now_iso(),
                    }
                )

        _mutate_sessions(record)
        items = [refreshed_by_id.get(str(item.get("session_id")), item) for item in items]

    unresolved = [item for item in items if str(item.get("session_id")) not in deleted and item not in deletable]
    if not apply_safe:
        unresolved = [item for item in items if item.get("classification") not in safe_classes]
    else:
        unresolved = [item for item in items if str(item.get("session_id")) not in deleted]
    return {
        "target_ref": target_ref,
        "target_commit": target_commit,
        "apply_safe": apply_safe,
        "items": items,
        "deleted": deleted,
        "unresolved": unresolved,
    }


def _write_worktree_reconciliation_payload(payload: dict) -> None:
    WORKTREE_RECONCILIATION_REPORT.parent.mkdir(parents=True, exist_ok=True)
    temporary = WORKTREE_RECONCILIATION_REPORT.with_suffix(f".{os.getpid()}.tmp")
    temporary.write_text(json.dumps(payload, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    temporary.replace(WORKTREE_RECONCILIATION_REPORT)


def _write_worktree_reconciliation_started(target_ref: str) -> None:
    """Replace stale scheduler health before reconciliation can mutate state."""
    _write_worktree_reconciliation_payload(
        {
            "generated_at": _now_iso(),
            "status": "running",
            "target_ref": target_ref,
        }
    )


def _write_worktree_reconciliation_report(report: dict) -> None:
    """Persist a bounded scheduler health summary without source contents."""
    counts: dict[str, int] = {}
    for item in report.get("items", []):
        classification = str(item.get("classification") or "unknown")
        counts[classification] = counts.get(classification, 0) + 1
    unresolved_stale = sum(
        1
        for item in report.get("unresolved", [])
        if item.get("classification") != "recent_active"
    )
    summary = {
        "generated_at": _now_iso(),
        "status": "warning" if unresolved_stale else "ok",
        "target_ref": str(report.get("target_ref") or ""),
        "target_commit": str(report.get("target_commit") or ""),
        "inspected": len(report.get("items", [])),
        "deleted": len(report.get("deleted", [])),
        "unresolved": len(report.get("unresolved", [])),
        "unresolved_stale": unresolved_stale,
        "counts": counts,
    }
    _write_worktree_reconciliation_payload(summary)


READINESS_NON_BLOCKING_CLASSES = {"integrated", "duplicated", "superseded", "disposable_integration"}
# An integration checkout is deploy scratch rebuilt from the lane; past this age no deploy uses it.
READINESS_INTEGRATION_RESIDUE_HOURS = 2


def _worktree_wip_module():
    try:
        from scripts import worktree_wip
    except ModuleNotFoundError:
        import worktree_wip
    return worktree_wip


def _readiness_verdict(item: dict) -> str:
    """'ok', 'parked' or 'blocking' for one worktree, judged by content, not by idle time."""
    if item.get("classification") in READINESS_NON_BLOCKING_CLASSES:
        return "ok"
    if item.get("reason_code") == "integration_has_changes":
        idle = float(item.get("idle_hours", 0.0))
        return "ok" if idle >= READINESS_INTEGRATION_RESIDUE_HOURS else "blocking"
    path = Path(str(item.get("path") or ""))
    if item.get("classification") not in {"unique_stale", "recent_active"} or not path.is_dir():
        return "blocking"
    wip = _worktree_wip_module()
    try:
        if not wip.unfinished_files(path, "origin/dev"):
            return "ok"  # only landed or generated files differ
        if wip.parked_entry(str(item.get("session_id") or ""), path):
            return "parked"  # preserved by its WIP snapshot, reason recorded by the owner
    except (OSError, RuntimeError):
        return "blocking"
    return "blocking"


def worktree_release_readiness(*, target_ref: str, excluded_active: set[str]) -> dict:
    """Block a release only on worktrees holding unfinished, unparked work (or broken state).

    Content decides, not idle time: a recently active worktree whose files are all on dev
    does not block, and unfinished work blocks however recent it is. ``excluded_active``
    holds sessions the user confirmed may stay out of this release.
    """
    report = reconcile_session_worktrees(target_ref=target_ref, apply_safe=False, idle_hours=0)
    blocked_deploys = [
        str(item.get("id") or item.get("session_id") or "")
        for item in _load_sessions().get("deploy_queue", [])
        if item.get("status") == "blocked"
    ]
    excluded, blocking, parked = [], [], []
    for item in report["items"]:
        session_id = str(item.get("session_id"))
        verdict = _readiness_verdict(item)
        item["readiness"] = verdict
        if verdict == "parked":
            parked.append(session_id)
        elif verdict == "blocking":
            (excluded if session_id in excluded_active else blocking).append(session_id)
    return {
        **report,
        "ready": not blocking and not blocked_deploys,
        "excluded_active": sorted(excluded),
        "blocking_worktrees": sorted(blocking),
        "parked_worktrees": sorted(parked),
        "blocked_deploys": blocked_deploys,
    }


def _worktree_pending_files(session: dict) -> list[str]:
    """Return files whose current state differs from the last deployed commit."""
    metadata = session.get("worktree")
    if not isinstance(metadata, dict) or not metadata.get("path"):
        return []
    worktree_path = str(metadata["path"])
    rc, stdout, stderr = _run_cmd(["git", "diff", "--name-only", "HEAD", "--"], cwd=worktree_path)
    if rc != 0:
        raise RuntimeError(f"Failed to inspect worktree dirtiness: {stderr}")
    candidates = {line.strip() for line in stdout.splitlines() if line.strip()}
    candidates.update(_worktree_untracked_files(metadata))
    candidates.update(_canonical_stored_repo_path(path) for path in session.get("modified_files") or [])
    if not candidates:
        return []
    merged_commit = str(metadata.get("merged_commit") or "")
    if not merged_commit:
        return sorted(candidates)
    files = sorted(candidates)
    current_states = _snapshot_file_states(Path(str(metadata["path"])), files)
    deployed_states = _snapshot_worktree_base_states(metadata, files)
    return [path for path in files if current_states.get(path) != deployed_states.get(path)]


def finalize_session_worktree(session_id: str, *, target_ref: str = "origin/dev", force: bool = False) -> None:
    """Retain lifecycle-owned workspaces; finalize legacy disposable records safely."""
    current = _load_sessions().get("sessions", {}).get(session_id, {})
    if (current.get("lifecycle") or {}).get("version") == WORKSPACE_LIFECYCLE_VERSION:
        return
    def finalize(data: dict) -> str:
        session = data.get("sessions", {}).get(session_id)
        if not isinstance(session, dict):
            return "missing"
        metadata = session.get("worktree")
        if not isinstance(metadata, dict) or not metadata.get("path"):
            data.setdefault("sessions", {}).pop(session_id, None)
            return "removed"
        docker_lock = data.get("locks", {}).get("docker_rebuild", {})
        if _is_lock_active(docker_lock, "docker_rebuild") and docker_lock.get("claimed_by") == session_id:
            metadata["last_active"] = _now_iso()
            return "docker_busy"
        live_lease = any(
            isinstance(lease, dict) and lease.get("session_id") == session_id
            for lease in data.get("edit_leases", {}).values()
        )
        try:
            pending_files = _worktree_pending_files(session)
        except (OSError, RuntimeError):
            pending_files = ["<inspection-failed>"]
        merged_commit = str(metadata.get("merged_commit") or "")
        pristine_undeployed = (
            not merged_commit
            and not pending_files
            and _current_git_sha(Path(str(metadata["path"]))) == str(metadata.get("base_commit") or "")
        )
        integrated = (
            not session.get("writing")
            and not live_lease
            and (
                pristine_undeployed
                or (bool(merged_commit) and not pending_files and _git_is_ancestor(merged_commit, target_ref))
            )
        )
        if not integrated and force:
            data.setdefault("sessions", {}).pop(session_id, None)
            data["deploy_queue"] = [
                item for item in data.setdefault("deploy_queue", []) if item.get("session_id") != session_id
            ]
            return "force_removed"
        if not integrated:
            metadata["status"] = "changes_pending"
            metadata["last_active"] = _now_iso()
            return "pending"
        _remove_git_worktree(metadata)
        data.setdefault("sessions", {}).pop(session_id, None)
        data["deploy_queue"] = [
            item for item in data.setdefault("deploy_queue", []) if item.get("session_id") != session_id
        ]
        return "removed"

    result = _mutate_sessions(finalize)
    if result == "docker_busy":
        raise RuntimeError(f"Session {session_id} worktree is in use by a Docker restart")
    if result == "pending":
        raise RuntimeError(f"Session {session_id} worktree has residual or unintegrated changes")


def _managed_worktree_records() -> list[dict]:
    """Return lightweight managed worktree records without running source diffs."""
    data = _load_sessions()
    sessions = data.get("sessions", {})
    root = AGENT_WORKTREES_DIR.resolve(strict=False)
    by_path: dict[str, dict] = {}
    for session_id, session in sessions.items():
        if not isinstance(session, dict):
            continue
        metadata = session.get("worktree")
        if not isinstance(metadata, dict) or not metadata.get("path"):
            continue
        path = Path(str(metadata["path"])).resolve(strict=False)
        try:
            path.relative_to(root)
        except ValueError:
            continue
        by_path[str(path)] = {
            "session_id": str(session_id),
            "session": session,
            "metadata": metadata,
        }

    paths: dict[str, dict] = {}
    for linked in _linked_git_worktrees():
        path = Path(str(linked.get("path") or "")).resolve(strict=False)
        try:
            path.relative_to(root)
        except ValueError:
            continue
        paths[str(path)] = {**linked, "linked": True}
    if AGENT_WORKTREES_DIR.is_dir():
        for path in AGENT_WORKTREES_DIR.iterdir():
            if not path.name.startswith("agent-") or not path.is_dir():
                continue
            resolved = path.resolve(strict=False)
            try:
                resolved.relative_to(root)
            except ValueError:
                continue
            paths.setdefault(str(resolved), {"path": str(resolved), "linked": False})
    for path in by_path:
        paths.setdefault(path, {"path": path, "linked": False})

    records: list[dict] = []
    for path_text, linked in sorted(paths.items()):
        registered = by_path.get(path_text, {})
        metadata = registered.get("metadata") if isinstance(registered.get("metadata"), dict) else {}
        session = registered.get("session") if isinstance(registered.get("session"), dict) else {}
        path = Path(path_text)
        timestamp: float | None = None
        created_at = str(metadata.get("created_at") or session.get("started") or "")
        if created_at:
            try:
                timestamp = _parse_iso(created_at).timestamp()
            except (TypeError, ValueError):
                timestamp = None
        if timestamp is None and path.exists():
            # Unregistered recovery/orphan directories have no durable birth
            # timestamp, so filesystem age is the conservative fallback only.
            timestamp = path.stat().st_mtime
        records.append(
            {
                "session_id": str(registered.get("session_id") or _worktree_candidate_id(path_text, metadata)),
                "path": path_text,
                "path_timestamp": timestamp,
                "linked": bool(linked.get("linked") or linked.get("head")),
                "registered": bool(registered),
                "metadata": metadata,
                "session": session,
            }
        )
    return records


def _expiry_policy():
    try:
        from scripts import worktree_expiry_policy as policy
    except ModuleNotFoundError:
        import worktree_expiry_policy as policy
    return policy


def _expiry_landed_integration_checkout(record: dict, data: dict) -> bool:
    """True for an existing integration-* checkout whose patch is on its target branch."""
    path = Path(str(record.get("path") or ""))
    if not (_is_integration_worktree_path(path) and path.exists()):
        return False
    current = data.get("sessions", {}).get(str(record.get("session_id") or ""))
    session = current if isinstance(current, dict) else (
        record.get("session") if isinstance(record.get("session"), dict) else {}
    )
    target_ref = f"{_session_repo_remote(session)}/{_session_repo_branch(session)}"
    try:
        return _integration_checkout_landed(path, target_ref)
    except (OSError, RuntimeError, ValueError, subprocess.SubprocessError):
        return False


def _expiry_record_is_live(record: dict, data: dict, *, now_timestamp: float, idle_hours: int) -> bool:
    """Existing liveness protections plus recent activity in the owning chat."""
    if _expiry_landed_integration_checkout(record, data):
        # A leftover deploy checkout whose patch already landed holds nothing the
        # owning chat still needs; only a process still using it (a running
        # deploy) keeps it. Before, every landed checkout of an active chat
        # stayed on disk (~0.5 GiB each, TASK-790).
        return _expiry_worktree_has_runtime_references(Path(str(record.get("path") or "")))
    if _expiry_policy().usage_handover_pending(str(record.get("path") or "")):
        return True
    if _hard_expiry_record_is_live(record, data, now_timestamp=now_timestamp, idle_hours=idle_hours):
        return True
    session_id = str(record.get("session_id") or "")
    current = data.get("sessions", {}).get(session_id)
    session = current if isinstance(current, dict) else (
        record.get("session") if isinstance(record.get("session"), dict) else {}
    )
    return _expiry_policy().chat_is_active(
        str(session.get("agent_task_id") or ""), now_timestamp=now_timestamp, idle_hours=idle_hours
    )


def _managed_worktree_age_hours(record: dict, now_timestamp: float) -> float:
    timestamp = record.get("path_timestamp")
    if not isinstance(timestamp, (int, float)):
        return 0
    return max(0.0, (now_timestamp - float(timestamp)) / 3600)


# Successful probe results per (pid, process start time), reused for at most
# _EXPIRY_PROBE_CACHE_SECONDS. One expiry pass checks every worktree against
# the same non-dumpable processes (e.g. `systemd --user`); probing each once
# per minute keeps a pass bounded without trusting stale references.
_EXPIRY_PROBE_CACHE: dict[tuple[int, str], tuple[float, list[str]]] = {}
_EXPIRY_PROBE_CACHE_SECONDS = 60


def _expiry_privileged_process_references(pid: int) -> list[str] | None:
    """Inspect one inaccessible process only under the elected disk owner."""
    try:
        try:
            from scripts.disk_coordinator import configured, owner_check
        except ModuleNotFoundError:
            from disk_coordinator import configured, owner_check
        coordinator = configured(CONTROL_PLANE_ROOT)
        if coordinator is None or not owner_check(coordinator):
            return None
        stat_path = Path("/proc") / str(pid) / "stat"
        start = stat_path.read_text().rsplit(")", 1)[1].split()[19]
        cached = _EXPIRY_PROBE_CACHE.get((int(pid), start))
        if cached is not None and time.monotonic() - cached[0] < _EXPIRY_PROBE_CACHE_SECONDS:
            return cached[1]
        rc, image, _stderr = _run_cmd(["docker", "inspect", "--format", "{{.Image}}", "api"], timeout=15)
        image = image.strip()
        if rc or not re.fullmatch(r"sha256:[0-9a-f]{64}", image):
            return None
        # Fixed code, exact numeric PID, read-only proc mount and no shell.
        code = (
            "import os,json,sys; from pathlib import Path\n"
            "p=Path('/host-proc')/str(int(sys.argv[1]))\n"
            "start=p.joinpath('stat').read_text().rsplit(')',1)[1].split()[19]\n"
            "refs=[os.readlink(p/'cwd')]\n"
            "for fd in (p/'fd').iterdir():\n"
            " if len(refs)>4096: raise RuntimeError('too many descriptors')\n"
            " try: refs.append(os.readlink(fd))\n"
            " except FileNotFoundError: pass\n"
            "end=p.joinpath('stat').read_text().rsplit(')',1)[1].split()[19]\n"
            "if start!=end: raise RuntimeError('process identity changed')\n"
            "result=json.dumps({'start':start,'references':refs})\n"
            "if len(result)>1048576: raise RuntimeError('reference inventory too large')\n"
            "print(result)\n"
        )
        if not owner_check(coordinator):
            return None
        rc, stdout, _stderr = _run_cmd([
            "docker", "run", "--pull=never", "--rm", "--network", "none", "--read-only",
            # SYS_PTRACE passes the ptrace access check on /proc/<pid>/fd;
            # DAC_READ_SEARCH lets root list that dr-x------ directory owned
            # by the host user. Without it every probe failed and expiry
            # retained all worktrees as possibly referenced.
            "--cap-drop", "ALL", "--cap-add", "SYS_PTRACE", "--cap-add", "DAC_READ_SEARCH",
            "--security-opt", "no-new-privileges",
            "--security-opt", "apparmor=unconfined",
            "--user", "0:0", "--pids-limit", "64", "--memory", "64m", "--cpus", "0.5",
            "--mount", "type=bind,source=/proc,target=/host-proc,readonly",
            "--entrypoint", "python3", image, "-c", code, str(int(pid)),
        ], timeout=30)
        if rc:
            # Reference targets may contain private paths; report the bounded
            # failure stage without exposing the helper's captured inventory.
            print(f"Worktree expiry retained: process reference probe failed for PID {pid} (exit {rc})", file=sys.stderr)
            return None
        if len(stdout) > 1048576 or not owner_check(coordinator):
            return None
        result = json.loads(stdout)
        end = stat_path.read_text().rsplit(")", 1)[1].split()[19]
        refs = result["references"]
        if result["start"] != start or end != start or not isinstance(refs, list):
            return None
        if len(refs) > 4097 or not all(isinstance(ref, str) for ref in refs):
            return None
        _EXPIRY_PROBE_CACHE[(int(pid), start)] = (time.monotonic(), refs)
        return refs
    except (OSError, ValueError, TypeError, KeyError, IndexError, subprocess.SubprocessError):
        return None


def _expiry_worktree_has_runtime_references(path: Path) -> bool:
    """Protect host process references and Docker mounts; uncertainty retains work.

    Linux exposes command lines across users; cwd and fd inspection is limited to
    our own processes. Other users' containers are covered by Docker inspection.
    """
    path = path.resolve(strict=False)

    def references(value: str, *, ancestor: bool = False) -> bool:
        candidate = Path(value.removesuffix(" (deleted)"))
        if not candidate.is_absolute():
            return False
        candidate = candidate.resolve(strict=False)
        if candidate.is_relative_to(path):
            return True
        # A mount of the whole worktrees folder, the repository or / (cadvisor and
        # node-exporter mount /, the admin sidecar mounts the repository) names no
        # single worktree. Counting it marked every worktree as in use, so expiry
        # inspected 127 and removed none while the dev disk filled (25 Dec 2026).
        whole = AGENT_WORKTREES_DIR.resolve(strict=False).is_relative_to(candidate)
        return ancestor and not whole and path.is_relative_to(candidate)

    try:
        for process in Path("/proc").iterdir():
            if not process.name.isdigit():
                continue
            try:
                command_line = (process / "cmdline").read_bytes()
                for arg in command_line.split(b"\0"):
                    value = os.fsdecode(arg)
                    if references(value) or references(value.partition("=")[2]):
                        return True
                if process.stat().st_uid != os.getuid():
                    continue
                if references(os.readlink(process / "cwd")):
                    return True
                for fd in (process / "fd").iterdir():
                    try:
                        if references(os.readlink(fd)):
                            return True
                    except FileNotFoundError:
                        continue  # fd closed during inspection
            except (FileNotFoundError, ProcessLookupError):
                continue  # process exited during inspection
            except PermissionError:
                refs = _expiry_privileged_process_references(int(process.name))
                if refs is None or any(references(ref) for ref in refs):
                    return True
        rc, stdout, _stderr = _run_cmd(["docker", "ps", "--quiet"], timeout=15)
        if rc:
            return True
        container_ids = stdout.split()
        if container_ids:
            rc, stdout, _stderr = _run_cmd(["docker", "inspect", *container_ids], timeout=30)
            if rc:
                return True
            containers = json.loads(stdout)
            if not isinstance(containers, list) or len(containers) != len(container_ids):
                return True
            for container in containers:
                for mount in container["Mounts"]:
                    if references(str(mount.get("Source") or ""), ancestor=True):
                        return True
        return False
    except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError):
        return True


def _expiry_agent_task_is_live(session: dict) -> bool:
    """A workspace bound to the agent conversation running this command is live.

    Other bound conversations are judged by activity and runtime references only.
    """
    thread = str(session.get("agent_task_id") or "")
    return bool(thread) and thread == _agent_task_identity()


def _hard_expiry_record_is_live(
    record: dict,
    data: dict,
    *,
    now_timestamp: float,
    idle_hours: int,
) -> bool:
    """Protect active work, without treating a stale task binding as a lease."""
    session_id = str(record.get("session_id") or "")
    current = data.get("sessions", {}).get(session_id)
    session = current if isinstance(current, dict) else (
        record.get("session") if isinstance(record.get("session"), dict) else {}
    )
    if _expiry_policy().chat_has_waiter(str(session.get("agent_task_id") or ""), CONTROL_PLANE_ROOT):
        return True
    if any(
        isinstance(lease, dict) and str(lease.get("session_id") or "") == session_id
        and _edit_lease_is_active(lease)
        for lease in data.get("edit_leases", {}).values()
    ):
        return True
    docker_lock = data.get("locks", {}).get("docker_rebuild", {})
    if _is_lock_active(docker_lock, "docker_rebuild") and str(docker_lock.get("claimed_by") or "") == session_id:
        return True
    worktree = session.get("worktree") or {}
    for last_active in (session.get("last_active"), worktree.get("last_active")):
        if not isinstance(last_active, str) or not last_active.strip():
            continue
        try:
            last_active_timestamp = _parse_iso(last_active).timestamp()
        except (TypeError, ValueError):
            continue
        if now_timestamp - last_active_timestamp < idle_hours * 3600:
            return True
    # A write marker is only historical intent, not a heartbeat. Even unbound
    # orphan worktrees need live process/container inspection before expiry.
    return _expiry_agent_task_is_live(session) or _expiry_worktree_has_runtime_references(
        Path(str(record.get("path") or worktree.get("path") or ""))
    )


# Ignored directories that are regenerable build output, caches or disposable
# run artifacts. They are never copied into an expired worktree's recovery archive.
WORKTREE_EXPIRY_REPRODUCIBLE_DIRS = frozenset({
    "node_modules", ".venv", "venv", "__pycache__", ".pytest_cache",
    ".mypy_cache", ".ruff_cache", ".svelte-kit", ".next", ".turbo",
    "target", "dist", "build", ".runtime", "coverage", "playwright-report",
    "test-results",
})
WORKTREE_EXPIRY_MAX_ARCHIVE_BYTES = 256 * 1024**2
# Large *ignored* files (source tarballs, videos, binaries) are listed in the
# archive manifest as omitted instead of copied. Tracked changes and untracked,
# non-ignored files are always archived in full.
WORKTREE_EXPIRY_OMIT_IGNORED_BYTES = 8 * 1024**2


def _snapshot_expired_worktree(record: dict) -> None:
    """Keep uncommitted work on refs/openmates/wip/<session> beyond the archive's retention."""
    try:
        from scripts import worktree_wip
    except ModuleNotFoundError:
        import worktree_wip
    path = Path(str(record.get("path") or ""))
    if not (path / ".git").exists():
        return
    session = record.get("session") if isinstance(record.get("session"), dict) else {}
    try:
        worktree_wip.snapshot({"path": str(path), "session_id": str(record["session_id"]),
                               "task": session.get("task") or "",
                               "chat_id": session.get("agent_task_id") or ""}, "expiry")
    except (OSError, RuntimeError, subprocess.SubprocessError) as exc:
        # The verified archive taken next is the removal gate; this ref is extra.
        print(f"Expiry WIP snapshot failed for {record['session_id']}: {exc}", file=sys.stderr)


def _expiry_sha256_stream(stream: Any) -> str:
    digest = hashlib.sha256()
    for chunk in iter(lambda: stream.read(1024 * 1024), b""):
        digest.update(chunk)
    return digest.hexdigest()


def _expiry_ignored_roots(path: Path) -> list[str]:
    output = subprocess.run(
        ["git", "ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"],
        cwd=path, capture_output=True, check=True, timeout=120,
    ).stdout
    return [os.fsdecode(name).rstrip("/") for name in output.split(b"\0") if name]


def _hard_expiry_record_is_safely_disposable(record: dict) -> tuple[bool, str]:
    """Require proof that an aged worktree contains no unrecoverable work."""
    path = Path(str(record.get("path") or ""))
    if not path.exists():
        return True, "missing"
    metadata = record.get("metadata") if isinstance(record.get("metadata"), dict) else {}
    session = record.get("session") if isinstance(record.get("session"), dict) else {}
    target_ref = f"{_session_repo_remote(session)}/{_session_repo_branch(session)}"
    landed = False
    try:
        if _candidate_changed_files(path, metadata):
            # A leftover deploy checkout whose patch is on the target branch (or still in
            # its lane) holds nothing unpushed (TASK-541); everything else is unique work.
            landed = _is_integration_worktree_path(path) and _integration_checkout_landed(path, target_ref)
            if not landed:
                return False, "unique_changes"
        unique = [
            name for name in _expiry_ignored_roots(path)
            if Path(name).name not in WORKTREE_EXPIRY_REPRODUCIBLE_DIRS
            or not (path / name).is_dir()
            or (path / name).is_symlink()
        ]
        # The deploy's own links and generated files in a landed checkout are not work.
        if unique and not (landed and _deploy_scaffolding_only(path, unique)):
            return False, "unique_ignored_files"
    except (OSError, RuntimeError, ValueError, subprocess.SubprocessError):
        return False, "inspection_failed"
    rc, head, _stderr = _run_cmd(["git", "rev-parse", "HEAD"], cwd=str(path))
    if rc != 0 or not head.strip():
        return False, "inspection_failed"
    if not _git_is_ancestor(head.strip(), target_ref):
        return False, "unmerged_head"
    return True, "integration_landed" if landed else "reachable_clean_head"


def _expiry_archive_snapshot(path: Path) -> tuple[str, bytes, bytes, list[dict]]:
    """Capture source changes and ignored user files, omitting known generated caches."""
    head = subprocess.run(
        ["git", "rev-parse", "HEAD"], cwd=path, capture_output=True, check=True, timeout=30
    ).stdout.decode().strip()
    staged_patch = subprocess.run(
        ["git", "diff", "--binary", "--no-ext-diff", "--cached", "HEAD", "--"],
        cwd=path, capture_output=True, check=True, timeout=120,
    ).stdout
    working_patch = subprocess.run(
        ["git", "diff", "--binary", "--no-ext-diff", "--"],
        cwd=path, capture_output=True, check=True, timeout=120,
    ).stdout
    untracked = subprocess.run(
        ["git", "ls-files", "--others", "--exclude-standard", "-z"],
        cwd=path, capture_output=True, check=True, timeout=60,
    ).stdout
    names = {os.fsdecode(name) for name in filter(None, untracked.split(b"\0"))}
    ignored: set[str] = set()
    for root_name in _expiry_ignored_roots(path):
        if not root_name:
            continue
        pending = [Path(root_name)]
        while pending:
            relative = pending.pop()
            source = path / relative
            if source.is_dir() and not source.is_symlink():
                if relative.name in WORKTREE_EXPIRY_REPRODUCIBLE_DIRS:
                    continue
                names.add(relative.as_posix())
                pending.extend(relative / child.name for child in source.iterdir())
            else:
                names.add(relative.as_posix())
                ignored.add(relative.as_posix())
    entries: list[dict] = []
    for name in sorted(names):
        relative = Path(name)
        if relative.is_absolute() or ".." in relative.parts or not relative.parts:
            raise RuntimeError(f"Unsafe untracked path in expired worktree: {name!r}")
        source = path / relative
        if any((path / Path(*relative.parts[:index])).is_symlink() for index in range(1, len(relative.parts))):
            raise RuntimeError(f"Untracked path crosses a symlink: {name!r}")
        mode = source.lstat().st_mode
        if stat.S_ISLNK(mode):
            target = os.readlink(source)
            payload = os.fsencode(target)
            kind = "symlink"
        elif stat.S_ISREG(mode) and name in ignored and source.stat().st_size >= WORKTREE_EXPIRY_OMIT_IGNORED_BYTES:
            entries.append({"path": name, "kind": "omitted", "sha256": hashlib.sha256(b"").hexdigest(),
                            "size": 0, "omitted_bytes": source.stat().st_size})
            continue
        elif stat.S_ISREG(mode):
            with source.open("rb") as source_stream:
                file_hash = _expiry_sha256_stream(source_stream)
            kind = "file"
            entries.append({"path": name, "kind": kind, "sha256": file_hash, "size": source.stat().st_size})
            continue
        elif stat.S_ISDIR(mode):
            payload = b""
            kind = "directory"
        else:
            raise RuntimeError(f"Unsupported untracked file type in expired worktree: {name!r}")
        entries.append({"path": name, "kind": kind, "sha256": hashlib.sha256(payload).hexdigest(), "size": len(payload)})
    return head, staged_patch, working_patch, entries


def _archive_expired_worktree(record: dict) -> str:
    """Write and verify a private recovery archive before removing unique work."""
    path = Path(str(record["path"])).resolve(strict=True)
    if not (is_valid_managed_worktree_path(path) or _is_integration_worktree_path(path)):
        raise RuntimeError(f"Refusing to archive unmanaged worktree: {path}")
    head, staged_patch, working_patch, entries = _expiry_archive_snapshot(path)
    # Recovery is itself an allocation. Never amplify a capacity incident by
    # copying gigabytes of unique proof into a second local archive. Retain that
    # worktree and continue with smaller, safely recoverable candidates.
    archive_peak = (len(staged_patch) + len(working_patch)
                    + sum(entry["size"] for entry in entries)
                    + len(entries) * 4096 + 65536)
    if archive_peak > WORKTREE_EXPIRY_MAX_ARCHIVE_BYTES:
        raise RuntimeError("Recovery snapshot exceeds the bounded archive budget; worktree retained")
    archive_volume = WORKTREE_EXPIRY_ARCHIVE_DIR
    while not archive_volume.exists():
        archive_volume = archive_volume.parent
    if shutil.disk_usage(archive_volume).free < WORKTREE_MIN_FREE_BYTES + 2 * archive_peak:
        raise RuntimeError("Recovery snapshot would cross the disk reserve; worktree retained")
    session = record.get("session") if isinstance(record.get("session"), dict) else {}
    target_ref = f"{_session_repo_remote(session)}/{_session_repo_branch(session)}"
    head_bundle = b""
    if not _git_is_ancestor(head, target_ref):
        # Commits not on the target branch are preserved as a git bundle inside the archive.
        head_bundle = _expiry_policy().head_bundle(path, target_ref, WORKTREE_EXPIRY_MAX_ARCHIVE_BYTES - archive_peak)
    archive_id = hashlib.sha256(str(path).encode()).hexdigest()[:20]
    manifest = {
        "format": 1,
        "session_id": str(record.get("session_id") or ""),
        "worktree": str(path),
        "head": head,
        "head_reachable_from": "" if head_bundle else target_ref,
        "staged_patch_sha256": hashlib.sha256(staged_patch).hexdigest(),
        "working_patch_sha256": hashlib.sha256(working_patch).hexdigest(),
        "untracked": entries,
        "head_bundle_sha256": hashlib.sha256(head_bundle).hexdigest() if head_bundle else "",
        "restore": "Check out the exact head commit (fetch head.bundle first when present) in a new workspace. Apply staged.patch with git apply --index, then working.patch with git apply. Inspect links before extracting untracked/.",
    }
    WORKTREE_EXPIRY_ARCHIVE_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
    WORKTREE_EXPIRY_ARCHIVE_DIR.chmod(0o700)
    archive = WORKTREE_EXPIRY_ARCHIVE_DIR / f"{path.name}-{archive_id}-{secrets.token_hex(8)}.tar.gz"
    temporary = archive.with_name(f".{archive.name}.{secrets.token_hex(6)}.tmp")
    try:
        with temporary.open("xb") as raw:
            os.fchmod(raw.fileno(), 0o600)
            with tarfile.open(fileobj=raw, mode="w:gz", dereference=False) as output:
                for name, payload in (
                    ("manifest.json", json.dumps(manifest, sort_keys=True, indent=2).encode()),
                    ("staged.patch", staged_patch),
                    ("working.patch", working_patch),
                    *((("head.bundle", head_bundle),) if head_bundle else ()),
                ):
                    info = tarfile.TarInfo(name)
                    info.size = len(payload)
                    info.mode = 0o600
                    output.addfile(info, io.BytesIO(payload))
                for entry in entries:
                    if entry["kind"] == "omitted":
                        continue
                    source = path / entry["path"]
                    info = output.gettarinfo(source, arcname=f"untracked/{entry['path']}")
                    if info.islnk():
                        # Each manifest file must have its own verifiable payload.
                        info.type = tarfile.REGTYPE
                        info.linkname = ""
                        info.size = entry["size"]
                    if info.isfile():
                        with source.open("rb") as payload:
                            output.addfile(info, payload)
                    else:
                        output.addfile(info)
            raw.flush()
            os.fsync(raw.fileno())
        with tarfile.open(temporary, mode="r:gz") as verified:
            expected = {
                "manifest.json": hashlib.sha256(json.dumps(manifest, sort_keys=True, indent=2).encode()).hexdigest(),
                "staged.patch": manifest["staged_patch_sha256"],
                "working.patch": manifest["working_patch_sha256"],
            }
            if head_bundle:
                expected["head.bundle"] = manifest["head_bundle_sha256"]
            expected.update({f"untracked/{entry['path']}": entry["sha256"] for entry in entries
                             if entry["kind"] != "omitted"})
            actual = {}
            for member in verified:
                if member.name not in expected or member.name in actual:
                    raise RuntimeError("Expired worktree archive has unexpected or duplicate members")
                if member.issym():
                    actual[member.name] = hashlib.sha256(os.fsencode(member.linkname)).hexdigest()
                elif member.isdir():
                    actual[member.name] = hashlib.sha256(b"").hexdigest()
                elif member.isfile():
                    stream = verified.extractfile(member)
                    if stream is None:
                        raise RuntimeError("Expired worktree archive member is unreadable")
                    actual[member.name] = _expiry_sha256_stream(stream)
                else:
                    raise RuntimeError("Expired worktree archive contains unsupported member")
            if actual != expected:
                raise RuntimeError("Expired worktree archive verification failed")
        if (head, staged_patch, working_patch, entries) != _expiry_archive_snapshot(path):
            raise RuntimeError("Expired worktree changed during archive creation")
        # Link publication is atomic and refuses to overwrite any prior recovery.
        os.link(temporary, archive)
        return str(archive)
    finally:
        temporary.unlink(missing_ok=True)


def _verify_expired_worktree_archive_snapshot(record: dict, archive_path: str) -> None:
    """Stop deletion if the source changed after its recovery archive was written."""
    with tarfile.open(archive_path, mode="r:gz") as saved:
        manifest_stream = saved.extractfile("manifest.json")
        if manifest_stream is None:
            raise RuntimeError("Expired worktree recovery archive has no manifest")
        manifest = json.load(manifest_stream)
    head, staged_patch, working_patch, entries = _expiry_archive_snapshot(Path(str(record["path"])))
    if (
        head != manifest.get("head")
        or hashlib.sha256(staged_patch).hexdigest() != manifest.get("staged_patch_sha256")
        or hashlib.sha256(working_patch).hexdigest() != manifest.get("working_patch_sha256")
        or entries != manifest.get("untracked")
    ):
        raise RuntimeError("Expired worktree changed after recovery archive verification")


def _remove_expired_worktree_with_container(path: Path) -> None:
    """Remove root-owned contents from one exact managed directory."""
    image = os.environ.get("OPENMATES_WORKTREE_CLEANUP_IMAGE", "openmates-core-api:latest")
    inspect_rc, _stdout, inspect_stderr = _run_cmd(["docker", "image", "inspect", image])
    if inspect_rc != 0:
        raise RuntimeError(f"cleanup image {image!r} is unavailable: {inspect_stderr or 'image inspect failed'}")
    cleanup_script = (
        "from pathlib import Path; import shutil; root=Path('/cleanup'); "
        "[(item.unlink() if item.is_symlink() or item.is_file() else shutil.rmtree(item)) "
        "for item in list(root.iterdir())]"
    )
    rc, _stdout, stderr = _run_cmd(
        [
            "docker", "run", "--rm", "--network", "none", "--pids-limit", "64",
            "--memory", "128m", "--cpus", "0.5",
            "--mount", f"type=bind,source={path},target=/cleanup",
            "--entrypoint", "python3", image, "-c", cleanup_script,
        ]
    )
    if rc != 0:
        raise RuntimeError(stderr or "container cleanup failed")
    path.rmdir()


def _remove_expired_worktree(record: dict) -> None:
    """Remove one exact expired path while refusing anything outside managed storage."""
    path = Path(str(record.get("path") or "")).resolve(strict=False)
    root = AGENT_WORKTREES_DIR.resolve(strict=False)
    try:
        relative = path.relative_to(root)
    except ValueError as exc:
        raise RuntimeError(f"Refusing expired worktree outside {root}: {path}") from exc
    if not relative.parts or path == root or path == CONTROL_PLANE_ROOT.resolve():
        raise RuntimeError(f"Refusing unsafe expired worktree path: {path}")
    if not path.exists():
        return
    rc, _stdout, stderr = _run_cmd(
        ["git", "worktree", "remove", "--force", str(path)],
        cwd=str(CONTROL_PLANE_ROOT),
    )
    if rc != 0 and path.exists():
        try:
            shutil.rmtree(path)
        except OSError as host_exc:
            try:
                _remove_expired_worktree_with_container(path)
            except (OSError, RuntimeError) as cleanup_exc:
                details = "; ".join(
                    item for item in (stderr.strip(), str(host_exc), str(cleanup_exc)) if item
                )
                raise RuntimeError(f"Failed to remove expired worktree {path}: {details}") from cleanup_exc
    if path.exists():
        raise RuntimeError(f"Expired worktree still exists after removal: {path}")


def _serialized_worktree_expiry(callback):
    """Hold one host-wide lock through inventory, archiving, and manifests."""
    @wraps(callback)
    def wrapped(*args, **kwargs):
        with _WORKTREE_EXPIRY_THREAD_LOCK:
            WORKTREE_EXPIRY_LOCK_FILE.parent.mkdir(parents=True, exist_ok=True)
            with WORKTREE_EXPIRY_LOCK_FILE.open("a+", encoding="utf-8") as handle:
                fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
                try:
                    return callback(*args, **kwargs)
                finally:
                    fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
    return wrapped


@_serialized_worktree_expiry
def expire_managed_worktrees(
    *,
    max_age_hours: int = WORKTREE_HARD_MAX_AGE_HOURS,
    now_timestamp: float | None = None,
    dry_run: bool = False,
    preserve_unfinished: bool = False,
) -> dict:
    """Delete inactive worktrees only when their changes are recoverable.

    With ``dry_run`` nothing is archived, removed, pruned or queued.
    """
    if not dry_run and _queue_coordinated_worktree_cleanup():
        return {"max_age_hours": max_age_hours, "inspected": 0, "deleted": [],
                "retained": [], "failures": [], "queued": True}

    if max_age_hours < WORKTREE_INACTIVE_EXPIRY_HOURS:
        raise ValueError(
            f"max_age_hours below the minimum inactivity window ({WORKTREE_INACTIVE_EXPIRY_HOURS}) is not allowed"
        )
    current_timestamp = time.time() if now_timestamp is None else now_timestamp
    records = _managed_worktree_records()
    current_data = _load_sessions()
    live_session_ids = {
        str(record.get("session_id") or "")
        for record in records
        if _expiry_record_is_live(
            record,
            current_data,
            now_timestamp=current_timestamp,
            idle_hours=max_age_hours,
        )
    }
    expired: list[dict] = []
    protected_unresolved: list[dict] = []
    for record in records:
        age_hours = _managed_worktree_age_hours(record, current_timestamp)
        session_id = str(record.get("session_id") or "")
        if age_hours < max_age_hours or session_id in live_session_ids:
            continue
        disposable, reason = _hard_expiry_record_is_safely_disposable(record)
        candidate = {**record, "age_hours": age_hours}
        if disposable or (not preserve_unfinished
                          and reason in {"unique_changes", "unique_ignored_files", "unmerged_head"}):
            candidate["requires_archive"] = not disposable
            expired.append(candidate)
        else:
            protected_unresolved.append(
                {"session_id": session_id, "path": str(record.get("path") or ""), "reason": reason}
            )
    expired.sort(key=lambda item: len(Path(str(item["path"])).parts), reverse=True)
    retained = sorted(
        str(record["session_id"])
        for record in records
        if _managed_worktree_age_hours(record, current_timestamp) < max_age_hours
        or str(record.get("session_id") or "") in live_session_ids
    )
    policy = _expiry_policy()
    if dry_run:
        return {
            "max_age_hours": max_age_hours,
            "dry_run": True,
            "inspected": len(records),
            "would_delete": sorted(str(item["session_id"]) for item in expired),
            "archive_required": sorted(str(item["session_id"]) for item in expired if item["requires_archive"]),
            "deleted": [],
            "retained": retained,
            "protected_live": sorted(
                str(record.get("session_id") or "") for record in records
                if str(record.get("session_id") or "") in live_session_ids
                and _managed_worktree_age_hours(record, current_timestamp) >= max_age_hours
            ),
            "protected_unresolved": protected_unresolved,
            "would_prune_archives": policy.prune_expiry_archives(
                WORKTREE_EXPIRY_ARCHIVE_DIR, WORKTREE_EXPIRY_ARCHIVE_RETENTION_HOURS, current_timestamp, dry_run=True
            ),
            "failures": [],
        }
    deleted_records: list[dict] = []
    failures: list[dict] = []
    for record in expired:
        path = Path(str(record["path"])).resolve(strict=False)
        deleted_path_set = {Path(str(item["path"])).resolve(strict=False) for item in deleted_records}
        blocking_children = [
            child for child in records
            if (child_path := Path(str(child["path"])).resolve(strict=False)) != path
            and child_path.is_relative_to(path)
            and child_path not in deleted_path_set
        ]
        if blocking_children:
            protected_unresolved.append({
                "session_id": str(record["session_id"]),
                "path": str(record["path"]),
                "reason": "nested_worktree_retained",
            })
            continue
        try:
            if _expiry_record_is_live(
                record, _load_sessions(), now_timestamp=time.time(), idle_hours=max_age_hours
            ):
                continue
            if record.get("requires_archive"):
                _snapshot_expired_worktree(record)
                archive_path = _archive_expired_worktree(record)
                record["recovery_archive"] = archive_path

                def record_archive(data: dict) -> None:
                    session = data.get("sessions", {}).get(str(record["session_id"]))
                    if isinstance(session, dict) and isinstance(session.get("worktree"), dict):
                        session["worktree"]["recovery_archive"] = archive_path

                _mutate_sessions(record_archive)
                _verify_expired_worktree_archive_snapshot(record, archive_path)
            else:
                disposable_now, reason_now = _hard_expiry_record_is_safely_disposable(record)
                if not disposable_now:
                    raise RuntimeError(f"Expired worktree changed before removal: {reason_now}")
            if _expiry_record_is_live(
                record, _load_sessions(), now_timestamp=time.time(), idle_hours=max_age_hours
            ):
                raise RuntimeError("Expired worktree became active before removal")
            _remove_expired_worktree(record)
        except (OSError, RuntimeError, subprocess.SubprocessError) as exc:
            failures.append({"session_id": record["session_id"], "path": record["path"], "error": str(exc)})
            continue
        deleted_records.append(record)

    deleted_ids = sorted({str(record["session_id"]) for record in deleted_records})
    for session_id in deleted_ids:
        _delete_worktree_checkpoint_ref(session_id)
    deleted_paths = [Path(str(record["path"])).resolve(strict=False) for record in deleted_records]

    pruned_archives = policy.prune_expiry_archives(
        WORKTREE_EXPIRY_ARCHIVE_DIR, WORKTREE_EXPIRY_ARCHIVE_RETENTION_HOURS, current_timestamp
    )

    def store(data: dict) -> None:
        _prune_deletion_manifests(data)
        policy.mark_manifests_archive_pruned(
            data.setdefault("worktree_deletion_manifests", []), pruned_archives, _now_iso()
        )
        sessions = data.setdefault("sessions", {})
        manifests = data.setdefault("worktree_deletion_manifests", [])
        removed_session_ids: set[str] = set()
        for session_id, session in list(sessions.items()):
            metadata = session.get("worktree") if isinstance(session, dict) else None
            path_text = str(metadata.get("path") or "") if isinstance(metadata, dict) else ""
            if not path_text:
                continue
            session_path = Path(path_text).resolve(strict=False)
            if not any(session_path == deleted_path or session_path.is_relative_to(deleted_path) for deleted_path in deleted_paths):
                continue
            removed_session_ids.add(str(session_id))
            sessions.pop(session_id, None)
        removed_session_ids.update(deleted_ids)
        data["deploy_queue"] = [
            item for item in data.setdefault("deploy_queue", [])
            if str(item.get("session_id") or "") not in removed_session_ids
        ]
        data["edit_leases"] = {
            path: lease
            for path, lease in data.setdefault("edit_leases", {}).items()
            if str(lease.get("session_id") or "") not in removed_session_ids
        }
        for record in deleted_records:
            metadata = record.get("metadata") if isinstance(record.get("metadata"), dict) else {}
            session = record.get("session") if isinstance(record.get("session"), dict) else {}
            manifests.append(
                {
                    "session_id": str(record["session_id"]),
                    "agent_task_id": str(session.get("agent_task_id") or ""),
                    "worktree_name": Path(str(record["path"])).name,
                    "classification": "expired",
                    "reason": f"hard_max_age_{max_age_hours}h",
                    "reason_code": "hard_max_age",
                    "last_active": str(metadata.get("last_active") or session.get("last_active") or ""),
                    "changed_file_count": len(session.get("modified_files") or []),
                    "head": str(record.get("head") or ""),
                    "target_commit": str(metadata.get("merged_commit") or ""),
                    "recovery_archive": str(record.get("recovery_archive") or ""),
                    "deleted_at": _now_iso(),
                }
            )

    if deleted_records or pruned_archives:
        _mutate_sessions(store)
    if deleted_records:
        _run_cmd(["git", "worktree", "prune"], cwd=str(CONTROL_PLANE_ROOT))
    return {
        "max_age_hours": max_age_hours,
        "pruned_archives": pruned_archives,
        "inspected": len(records),
        "deleted": deleted_ids,
        "retained": retained,
        "protected_live": sorted(
            str(record.get("session_id") or "")
            for record in records
            if str(record.get("session_id") or "") in live_session_ids
            and _managed_worktree_age_hours(record, current_timestamp) >= max_age_hours
        ),
        "protected_unresolved": protected_unresolved,
        "failures": failures,
    }


def _enforce_worktree_creation_capacity() -> None:
    """Clean expired worktrees, then refuse creation before disk or count exhaustion."""
    # Expiry is scheduled by the disk owner after cutover, never by every chat.
    try:
        from scripts.disk_coordinator import configured
    except ModuleNotFoundError:
        from disk_coordinator import configured
    if configured(CONTROL_PLANE_ROOT) is None:
        expire_managed_worktrees(max_age_hours=WORKTREE_HARD_MAX_AGE_HOURS)
    breaches = _worktree_capacity_breaches()
    if breaches:
        # Reclaim provably integrated, clean, idle worktrees once before
        # refusing, so a full cap never needs a human to clear it.
        try:
            reclaimed = reconcile_session_worktrees(
                apply_safe=True,
                only_classes=set(LIFECYCLE_RECLAIMABLE_CLASSES),
                coordinated=False,
            )["deleted"]
        except RuntimeError as exc:
            print(f"Worktree capacity reconcile failed: {exc}", file=sys.stderr)
            reclaimed = []
        if reclaimed:
            print(f"Reclaimed {len(reclaimed)} integrated idle worktree(s) to restore capacity.", file=sys.stderr)
            breaches = _worktree_capacity_breaches()
    if breaches:
        raise RuntimeError(
            "; ".join(breaches)
            + f". Run: python3 scripts/sessions.py worktree expire --max-age-hours {WORKTREE_HARD_MAX_AGE_HOURS}"
        )


def _worktree_capacity_breaches() -> list[str]:
    """Return human-readable reasons why a new worktree may not be created."""
    worktree_count = sum(1 for path in AGENT_WORKTREES_DIR.iterdir() if path.is_dir()) if AGENT_WORKTREES_DIR.is_dir() else 0
    usage = shutil.disk_usage(CONTROL_PLANE_ROOT)
    # free excludes reserved blocks, while used does not include them. Using
    # total-free double-counts reserved capacity and trips the 85% gate early.
    used_percent = (usage.used * 100 / usage.total) if usage.total else 100.0
    breaches: list[str] = []
    if worktree_count >= WORKTREE_MAX_COUNT:
        breaches.append(f"worktree count limit reached ({worktree_count}/{WORKTREE_MAX_COUNT})")
    if usage.free < WORKTREE_MIN_FREE_BYTES:
        breaches.append(
            f"free space below minimum ({usage.free / 1024**3:.1f} GiB < {WORKTREE_MIN_FREE_BYTES / 1024**3:.1f} GiB)"
        )
    if used_percent >= WORKTREE_MAX_DISK_PERCENT:
        breaches.append(f"filesystem use limit reached ({used_percent:.1f}% >= {WORKTREE_MAX_DISK_PERCENT}%)")
    return breaches


def cmd_disk(args: argparse.Namespace) -> None:
    """Inspect managed bytes, or apply an explicit previously reviewed manifest."""
    try:
        from scripts import resource_budget
    except ModuleNotFoundError:
        import resource_budget
    if args.disk_action == "inventory":
        report = resource_budget.inventory(CONTROL_PLANE_ROOT)
        rendered = json.dumps(report, indent=2, sort_keys=True) + "\n"
        if args.output:
            destination = args.output.resolve()
            if destination.exists():
                raise RuntimeError("Refusing to overwrite an existing disk manifest")
            destination.write_text(rendered)
            print(f"Dry-run disk manifest: {destination}")
        else:
            print(rendered, end="")
    elif args.disk_action == "cleanup":
        report = resource_budget.cleanup(CONTROL_PLANE_ROOT,
                                         manifest=json.loads(args.manifest.read_text()))
        print(json.dumps(report, indent=2, sort_keys=True))
    elif args.disk_action == "enable":
        resource_budget.enable_auto(CONTROL_PLANE_ROOT,
                                    manifest=json.loads(args.manifest.read_text()))
        print("Verified disposable-payload cleanup enabled for budget admission")
    elif args.disk_action == "disable":
        resource_budget.disable_auto(CONTROL_PLANE_ROOT)
        print("Disposable-payload cleanup disabled")


def cleanup_session_worktrees(*, idle_hours: int = WORKTREE_CLEANUP_IDLE_HOURS) -> list[str]:
    """Compatibility wrapper for the safe reconciliation cleanup."""
    return reconcile_session_worktrees(idle_hours=idle_hours, apply_safe=True)["deleted"]


def _is_root_checkout_path(path: Path) -> bool:
    try:
        relative = path.resolve().relative_to(CONTROL_PLANE_ROOT.resolve())
    except ValueError:
        return False
    return not relative.parts or relative.parts[0] not in {AGENT_WORKTREES_DIR.name, ".agent-worktrees"}


def evaluate_root_guard(action: str, target_path: str | Path, *, session_id: str = "") -> dict:
    """Return allow/warn/block for source operations attempted from root."""
    if action == "control-plane":
        return {"decision": "allow", "message": "control-plane operation allowed"}
    mode = os.environ.get("OPENMATES_ROOT_GUARD", "strict").strip().lower()
    if mode in {"off", "0", "false"}:
        return {"decision": "allow", "message": "root guard disabled"}
    target = Path(target_path)
    if not _is_root_checkout_path(target):
        return {"decision": "allow", "message": "target is outside root checkout"}
    command = f"python3 scripts/sessions.py worktree ensure --session {session_id or '<id>'}"
    message = (
        "Root checkout is the OpenMates control plane. Use the session worktree for source edits: "
        f"{command}"
    )
    if mode == "strict":
        return {"decision": "block", "message": message}
    return {"decision": "warn", "message": message}


def _prune_stale(data: dict) -> list[str]:
    """Remove sessions older than STALE_SESSION_HOURS. Returns list of pruned IDs."""
    pruned = []
    to_remove = []
    for sid, session in data.get("sessions", {}).items():
        # Disconnects do not retire durable agent ownership. A missing workspace
        # needs explicit repair, never a new session allocated by stale pruning.
        if session.get("agent_task_id"):
            continue
        worktree = session.get("worktree")
        if (
            isinstance(worktree, dict)
            and worktree.get("path")
            and worktree.get("status") in {"active", "merged"}
        ):
            continue
        last_active = session.get("last_active", session.get("started", ""))
        if last_active and _hours_since(last_active) > STALE_SESSION_HOURS:
            to_remove.append(sid)
    for sid in to_remove:
        del data["sessions"][sid]
        pruned.append(sid)
    return pruned


def _prune_stale_locks(data: dict) -> list[str]:
    """Clear locks older than STALE_LOCK_MINUTES. Returns list of cleared lock types."""
    cleared = []
    for lock_type in ("docker_rebuild", "vercel_deploy"):
        lock = data.get("locks", {}).get(lock_type, {})
        if lock.get("status") == "IN_PROGRESS":
            last_updated = lock.get("last_updated", "")
            stale_minutes = _lock_stale_minutes(lock_type)
            if last_updated and _minutes_since(last_updated) > stale_minutes:
                data["locks"][lock_type] = {"status": "NONE"}
                cleared.append(lock_type)
    return cleared


def _lock_stale_minutes(lock_type: str) -> int:
    """Return lock-specific stale timeout in minutes."""
    if lock_type == "vercel_deploy" or lock_type.endswith("_deploy"):
        return VERCEL_DEPLOY_LOCK_MINUTES
    return STALE_LOCK_MINUTES


def _process_start(pid: int) -> str:
    """Start time of a process; empty for one that has ended and only waits to be collected."""
    state, *fields = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()
    return "" if state in ("Z", "X") else fields[18]


def _lock_holder() -> dict:
    """This process, so that others can tell a landing at work from one that was killed."""
    pid = os.getpid()
    return {"pid": pid, "start": _process_start(pid), "pid_space": os.readlink("/proc/self/ns/pid")}


def _lock_holder_is_gone(lock: dict) -> bool:
    """True only when the noted process certainly ended; a lock without one just ages."""
    holder = lock.get("holder")
    if not holder:
        return False
    try:
        if os.readlink("/proc/self/ns/pid") != holder["pid_space"]:
            return False
        return _process_start(int(holder["pid"])) != holder["start"]
    except (FileNotFoundError, ProcessLookupError):
        return True
    except PermissionError:
        return False


def _is_lock_active(lock: dict, lock_type: str) -> bool:
    if lock.get("status") != "IN_PROGRESS" or _lock_holder_is_gone(lock):
        return False
    last_updated = lock.get("last_updated", "")
    return bool(last_updated and _minutes_since(last_updated) < _lock_stale_minutes(lock_type))


def _format_lock_block_message(lock_type: str, lock: dict) -> str:
    commit = str(lock.get("commit_sha") or "")
    commit_text = f", commit {commit[:9]}" if commit else ""
    return (
        f"BLOCKED: {lock_type} lock held by {lock.get('claimed_by', '?')}"
        f"{commit_text} (since {lock.get('since', '?')}, updated {lock.get('last_updated', '?')}). "
        "Wait for the root deploy push to finish, or run "
        f"`python3 scripts/sessions.py unlock --session <id> --type {_lock_type_short_name(lock_type)}` "
        "if you have confirmed the deploy is no longer active."
    )


def _lock_type_short_name(lock_type: str) -> str:
    if lock_type == "vercel_deploy":
        return "vercel"
    if lock_type == "docker_rebuild":
        return "docker"
    return lock_type


def _acquire_session_lock(
    lock_type: str, session_id: str, *, commit_sha: str = "", phase: str = "", holder: dict | None = None
) -> bool:
    """Atomically acquire a shared session lock, or raise RuntimeError if active.

    ``holder`` is given by a landing, which keeps the lock only while its process runs. A lock taken
    by hand outlives the command that took it and has none.
    """
    now = _now_iso()

    def mutate(data: dict) -> bool:
        locks = data.setdefault("locks", {})
        lock = locks.get(lock_type, {})
        if _is_lock_active(lock, lock_type):
            same_owner = lock.get("claimed_by") == session_id
            same_commit = not commit_sha or not lock.get("commit_sha") or lock.get("commit_sha") == commit_sha
            if same_owner and same_commit:
                lock["last_updated"] = now
                if commit_sha:
                    lock["commit_sha"] = commit_sha
                elif phase in {"integrating_worktree", "preparing_commit"}:
                    lock.pop("commit_sha", None)
                if phase:
                    lock["phase"] = phase
                if holder:
                    lock["holder"] = holder
                locks[lock_type] = lock
                return False
            raise RuntimeError(_format_lock_block_message(lock_type, lock))
        if lock.get("status") == "IN_PROGRESS":
            print(
                f"Warning: Taking over stale {lock_type} lock from {lock.get('claimed_by', '?')}.",
                file=sys.stderr,
            )
        locks[lock_type] = {
            "status": "IN_PROGRESS",
            "claimed_by": session_id,
            "since": now,
            "last_updated": now,
        }
        if commit_sha:
            locks[lock_type]["commit_sha"] = commit_sha
        if phase:
            locks[lock_type]["phase"] = phase
        if holder:
            locks[lock_type]["holder"] = holder
        return True

    return _mutate_sessions(mutate)


def _release_session_lock(lock_type: str, *, commit_sha: str = "", released_by: str = "") -> bool:
    """Release a shared lock when the optional commit matches."""
    def mutate(data: dict) -> bool:
        lock = data.setdefault("locks", {}).get(lock_type, {})
        if lock.get("status") != "IN_PROGRESS":
            return False
        if released_by and lock.get("claimed_by") and lock.get("claimed_by") != released_by:
            return False
        if commit_sha and lock.get("commit_sha") and lock.get("commit_sha") != commit_sha:
            return False
        data["locks"][lock_type] = {
            "status": "NONE",
            "last_released": _now_iso(),
            "released_by": released_by or "sessions.py",
        }
        if commit_sha:
            data["locks"][lock_type]["released_commit_sha"] = commit_sha
        return True

    return _mutate_sessions(mutate)


def _check_stale_docs() -> list[dict]:
    """Check for architecture docs that are stale relative to their mapped code.

    Returns list of dicts with doc, doc_modified, code_modified, code_file info.
    """
    stale = []
    if not CODE_MAPPING_FILE.exists():
        return stale

    # Simple YAML-like parser (no external dependency)
    mapping = _parse_code_mapping()

    for doc_name, code_patterns in mapping.items():
        doc_path = PROJECT_ROOT / "docs" / "architecture" / doc_name
        if not doc_path.exists():
            continue
        doc_mtime = doc_path.stat().st_mtime

        newest_code_file = ""
        newest_code_mtime = 0.0

        for pattern in code_patterns:
            full_pattern = str(PROJECT_ROOT / pattern)
            matches = glob_mod.glob(full_pattern, recursive=True)
            for match in matches:
                mtime = os.path.getmtime(match)
                if mtime > newest_code_mtime:
                    newest_code_mtime = mtime
                    newest_code_file = os.path.relpath(match, PROJECT_ROOT)

        if newest_code_mtime <= 0:
            continue

        hours_diff = (newest_code_mtime - doc_mtime) / 3600
        if hours_diff > STALE_DOC_HOURS:
            stale.append({
                "doc": doc_name,
                "doc_modified": datetime.fromtimestamp(
                    doc_mtime, tz=timezone.utc
                ).strftime("%Y-%m-%d"),
                "code_file": newest_code_file,
                "code_modified": datetime.fromtimestamp(
                    newest_code_mtime, tz=timezone.utc
                ).strftime("%Y-%m-%d"),
            })

    return stale


def _parse_code_mapping() -> dict[str, list[str]]:
    """Parse the simple YAML code-mapping file without requiring PyYAML.

    Expected format:
        embeds.md:
          - backend/apps/*/skills/*/embed*.py
          - frontend/packages/ui/src/components/embeds/**/*.svelte
    """
    mapping: dict[str, list[str]] = {}
    if not CODE_MAPPING_FILE.exists():
        return mapping

    current_doc = None
    with open(CODE_MAPPING_FILE) as f:
        for line in f:
            stripped = line.strip()
            # Skip comments and empty lines
            if not stripped or stripped.startswith("#"):
                continue
            # Doc name line (ends with colon, no leading dash)
            if stripped.endswith(":") and not stripped.startswith("-"):
                current_doc = stripped[:-1].strip()
                mapping[current_doc] = []
            # Pattern line (starts with dash)
            elif stripped.startswith("- ") and current_doc is not None:
                pattern = stripped[2:].strip()
                mapping[current_doc].append(pattern)

    return mapping


def _find_related_docs(modified_files: list[str]) -> list[str]:
    """Given a list of modified file paths, find architecture docs that cover them."""
    mapping = _parse_code_mapping()
    related = set()

    for doc_name, patterns in mapping.items():
        for pattern in patterns:
            for mod_file in modified_files:
                # Check if the modified file would match the glob pattern
                full_pattern = str(PROJECT_ROOT / pattern)
                full_file = str(PROJECT_ROOT / mod_file)
                if fnmatch.fnmatch(full_file, full_pattern):
                    related.add(doc_name)
                    break

    return sorted(related)


def _generate_project_index() -> dict:
    """Generate a compact project index for Claude's context."""
    index: dict = {}

    # Backend apps
    apps_dir = PROJECT_ROOT / "backend" / "apps"
    if apps_dir.exists():
        apps = sorted(
            d.name
            for d in apps_dir.iterdir()
            if d.is_dir() and not d.name.startswith("_")
        )
        index["backend_apps"] = apps

    # Frontend components
    comp_dir = PROJECT_ROOT / "frontend" / "packages" / "ui" / "src" / "components"
    if comp_dir.exists():
        comps = sorted(d.name for d in comp_dir.iterdir() if d.is_dir())
        index["frontend_components"] = comps

    # Frontend stores
    stores_dir = PROJECT_ROOT / "frontend" / "packages" / "ui" / "src" / "stores"
    if stores_dir.exists():
        stores = sorted(
            f.stem for f in stores_dir.iterdir() if f.suffix == ".ts" and f.is_file()
        )
        index["frontend_stores"] = stores

    # API routes
    routes_dir = PROJECT_ROOT / "backend" / "core" / "api" / "app" / "routes"
    if routes_dir.exists():
        routes = sorted(
            f.stem
            for f in routes_dir.iterdir()
            if f.suffix == ".py" and f.is_file() and f.stem != "__init__"
        )
        index["api_routes"] = routes

    # Shared providers
    providers_dir = PROJECT_ROOT / "backend" / "shared" / "providers"
    if providers_dir.exists():
        providers = sorted(
            d.name
            for d in providers_dir.iterdir()
            if d.is_dir() and not d.name.startswith("_")
        )
        index["shared_providers"] = providers

    # Architecture docs
    arch_dir = PROJECT_ROOT / "docs" / "architecture"
    if arch_dir.exists():
        docs = sorted(
            f.stem
            for f in arch_dir.iterdir()
            if f.suffix == ".md" and f.stem != "README"
        )
        index["architecture_docs"] = docs

    index["generated_at"] = _now_iso()
    return index


def _load_or_generate_index() -> dict:
    """Load cached project index or regenerate if stale (>1 hour old)."""
    if PROJECT_INDEX_FILE.exists():
        try:
            with open(PROJECT_INDEX_FILE) as f:
                index = json.load(f)
            generated = index.get("generated_at", "")
            if generated and _hours_since(generated) < 1:
                return index
        except (json.JSONDecodeError, OSError):
            pass

    index = _generate_project_index()
    try:
        with open(PROJECT_INDEX_FILE, "w") as f:
            json.dump(index, f, indent=2)
            f.write("\n")
    except OSError:
        pass  # Non-fatal — index is a convenience
    return index


def _run_cmd(cmd: list[str], cwd: str | None = None, timeout: int = 120) -> tuple[int, str, str]:
    """Run a command and return (returncode, stdout, stderr)."""
    result = subprocess.run(
        cmd,
        cwd=cwd or str(CONTROL_PLANE_ROOT),
        capture_output=True,
        text=True,
        timeout=timeout,
    )
    return result.returncode, result.stdout.strip(), result.stderr.strip()


def _load_env_pairs(path: Path) -> dict[str, str]:
    """Parse simple KEY=VALUE pairs from an env file without printing secrets."""
    result: dict[str, str] = {}
    if not path.exists():
        return result
    try:
        lines = path.read_text().splitlines()
    except OSError:
        return result
    for raw_line in lines:
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        result[key.strip()] = value.strip().strip('"').strip("'")
    return result


def _get_vercel_token_for_deploy_gate() -> str:
    token = os.environ.get("VERCEL_TOKEN", "")
    if token:
        return token
    return _load_env_pairs(ENV_FILE).get("VERCEL_TOKEN", "")


def _load_web_app_vercel_project_config() -> tuple[str, str]:
    project_json = CONTROL_PLANE_ROOT / "frontend" / "apps" / "web_app" / ".vercel" / "project.json"
    try:
        data = json.loads(project_json.read_text())
    except FileNotFoundError as exc:
        raise RuntimeError(f"Vercel project config missing: {project_json}") from exc
    except (json.JSONDecodeError, OSError) as exc:
        raise RuntimeError(f"Could not read Vercel project config: {exc}") from exc

    team_id = str(data.get("orgId") or "")
    project_id = str(data.get("projectId") or "")
    if not team_id or not project_id:
        raise RuntimeError("Vercel project config must include orgId and projectId")
    return team_id, project_id


def _extract_vercel_build_machine(project: dict) -> tuple[str, str]:
    resource_config = project.get("resourceConfig") or {}
    build_machine_type = str(resource_config.get("buildMachineType") or "").lower()
    build_machine_selection = str(resource_config.get("buildMachineSelection") or "").lower()
    return build_machine_type, build_machine_selection


def _extract_vercel_node_version(project: dict) -> str:
    return str(project.get("nodeVersion") or "")


def _fetch_vercel_project_settings(token: str, team_id: str, project_id: str) -> dict:
    url = f"https://api.vercel.com/v9/projects/{project_id}?teamId={team_id}"
    request = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}"})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")[:300]
        raise RuntimeError(f"Vercel project API returned HTTP {exc.code}: {body}") from exc
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
        raise RuntimeError(f"Could not query Vercel project settings: {exc}") from exc


def _enforce_vercel_standard_build_machine() -> None:
    """Hard gate deploys so a push cannot trigger paid Turbo/Elastic builds."""
    token = _get_vercel_token_for_deploy_gate()
    if not token:
        raise RuntimeError("VERCEL_TOKEN is required to verify the web app build machine before deploy")

    team_id, project_id = _load_web_app_vercel_project_config()
    project = _fetch_vercel_project_settings(token, team_id, project_id)
    build_machine_type, build_machine_selection = _extract_vercel_build_machine(project)
    node_version = _extract_vercel_node_version(project)

    if build_machine_type != "standard" or build_machine_selection != "fixed":
        raise RuntimeError(
            "Vercel web app build machine must be standard/fixed before deploy; "
            f"current buildMachineType={build_machine_type or '<missing>'}, "
            f"buildMachineSelection={build_machine_selection or '<missing>'}. "
            "Fix Vercel Project Settings > Build Machine before pushing."
        )

    if node_version != "24.x":
        raise RuntimeError(
            "Vercel web app Node.js version must be 24.x before deploy; "
            f"current nodeVersion={node_version or '<missing>'}. "
            "Fix Vercel Project Settings > General > Node.js Version before pushing."
        )


def _verify_vercel_build_machine_for_paths(files: list[str]) -> None:
    """Keep the paid-build gate for web changes and unknown deploy scope.

    Local Mac Apple-only deployments have no web source impact. Apple Plan
    documents are part of that scope even though generic docs trigger web CI.
    The web build cost check remains mandatory on other hosts and whenever web
    inputs change.
    """
    web_inputs = [path for path in files if not path.startswith("docs/plans/apple-")]
    if files and sys.platform == "darwin" and not ci_impact.classify_paths(web_inputs).web:
        print("Vercel build machine: SKIPPED (local Mac, no web-impacting files)")
        return
    print("Checking Vercel web app build machine...")
    _enforce_vercel_standard_build_machine()
    print("Vercel build machine: standard/fixed")


def _get_commit_url(commit_hash: str) -> str | None:
    """Build a GitHub commit URL from remote origin URL and commit hash."""
    rc, remote_url, _ = _run_cmd(["git", "config", "--get", "remote.origin.url"])
    if rc != 0 or not remote_url:
        return None

    repository = remote_url.strip()
    if repository.startswith("git@github.com:"):
        repository = repository.replace("git@github.com:", "", 1)
    elif repository.startswith("https://github.com/"):
        repository = repository.replace("https://github.com/", "", 1)
    elif repository.startswith("http://github.com/"):
        repository = repository.replace("http://github.com/", "", 1)
    else:
        return None

    if repository.endswith(".git"):
        repository = repository[:-4]

    repository = repository.strip("/")
    if not repository:
        return None
    return f"https://github.com/{repository}/commit/{commit_hash}"



def _get_dirty_files(*, checkout_root: Path | None = None, missing_ok: bool = False) -> set[str]:
    """Parse `git status --porcelain` and return set of dirty file paths.

    Handles all porcelain v1 status formats including renames/copies
    (e.g., "R  old -> new") and quoted paths.

    Uses -uall to list individual files inside untracked directories,
    so that new files tracked by a session can be matched by path.
    Without -uall, git collapses untracked dirs to "?? dir/" and
    individual file paths never appear in the dirty set.
    """
    root = checkout_root or CONTROL_PLANE_ROOT
    if not root.is_dir():
        if missing_ok:
            return set()
        raise RuntimeError(f"Cannot inspect missing checkout: {root}")
    # Call subprocess directly instead of _run_cmd to preserve leading whitespace.
    # _run_cmd calls .strip() on stdout which removes the leading space from the
    # first line's porcelain status code (e.g., " M file" becomes "M file"),
    # breaking the fixed-offset parsing at line[3:].
    result = subprocess.run(
        ["git", "status", "--porcelain", "-uall"],
        cwd=str(root),
        capture_output=True,
        text=True,
        timeout=120,
    )
    dirty = set()
    if result.returncode != 0 or not result.stdout:
        return dirty
    for line in result.stdout.splitlines():
        if len(line) < 4:
            continue
        # Porcelain v1 format: XY<space>path
        # For renames/copies: XY<space>old -> new
        path_part = line[3:]
        # Handle renames: take the NEW path (after " -> ")
        if " -> " in path_part:
            path_part = path_part.split(" -> ", 1)[1]
        # Strip quotes that git adds for paths with special chars
        path_part = path_part.strip().strip('"')
        if path_part:
            dirty.add(path_part)
    return dirty


def _get_staged_files(*, checkout_root: Path | None = None) -> set[str]:
    """Return set of file paths currently in the git index (staged for commit)."""
    rc, stdout, _ = _run_cmd(
        ["git", "diff", "--name-only", "--cached", "--no-renames"],
        cwd=str(checkout_root or CONTROL_PLANE_ROOT),
    )
    if rc != 0 or not stdout:
        return set()
    return {line.strip() for line in stdout.splitlines() if line.strip()}


def _path_has_unstaged_diff(relative_path: str, *, checkout_root: Path | None = None) -> bool:
    """Return whether a selected path has staged, unstaged, or untracked changes."""
    rc, stdout, stderr = _run_cmd(
        ["git", "status", "--porcelain", "--untracked-files=all", "--", relative_path],
        cwd=str(checkout_root or CONTROL_PLANE_ROOT),
    )
    if rc != 0:
        raise RuntimeError(f"Could not inspect deploy path status for {relative_path}: {stderr}")
    return bool(stdout.strip())


def _validate_staged_deploy_files(
    to_commit: set[str],
    *,
    context: str,
    checkout_root: Path | None = None,
) -> bool:
    """Ensure the staged index still points at exactly this deploy's file set."""
    staged_files = (
        _get_staged_files()
        if checkout_root is None
        else _get_staged_files(checkout_root=checkout_root)
    )
    missing_staged = sorted(
        relative_path
        for relative_path in to_commit - staged_files
        if _path_has_unstaged_diff(relative_path, checkout_root=checkout_root)
    )
    foreign_staged = sorted(staged_files - to_commit)
    if not missing_staged and not foreign_staged:
        return True

    print(
        f"Staged index changed {context}; aborting to avoid committing the wrong files:",
        file=sys.stderr,
    )
    if missing_staged:
        print("  Missing staged deploy file(s):", file=sys.stderr)
        for f in missing_staged:
            print(f"    - {f}", file=sys.stderr)
    if foreign_staged:
        print("  Foreign staged file(s):", file=sys.stderr)
        for f in foreign_staged:
            print(f"    - {f}", file=sys.stderr)
    print("Restage the intended files and rerun deploy.", file=sys.stderr)
    return False


def _get_recent_commits(count: int = RECENT_COMMITS_COUNT, *, checkout_root: Path | None = None) -> list[str]:
    """Return recent git commits as one-line summaries with relative timestamps."""
    rc, stdout, _ = _run_cmd([
        "git", "log", f"--max-count={count}",
        "--format=%h %ar %s",
        "--no-merges",
    ], cwd=str(checkout_root or CONTROL_PLANE_ROOT))
    if rc != 0 or not stdout:
        return []
    return stdout.splitlines()


def _get_commits_since_sha(sha: str) -> list[str]:
    """Return commits made after the given SHA (exclusive). Used for --since-last-deploy."""
    if not sha:
        return []
    rc, stdout, _ = _run_cmd([
        "git", "log", f"{sha}..HEAD",
        "--format=%h %ar %s",
        "--no-merges",
    ])
    if rc != 0 or not stdout:
        return []
    return stdout.splitlines()


def _load_last_deploy_sha() -> str:
    """Load the last-deployed commit SHA from .claude/sessions.json metadata."""
    data = _load_sessions()
    return data.get("last_deploy_sha", "")


def _save_last_deploy_sha(sha: str) -> None:
    """Persist the last-deployed commit SHA in sessions.json."""
    data = _load_sessions()
    data["last_deploy_sha"] = sha
    _save_sessions(data)


def _get_git_status_summary(*, checkout_root: Path | None = None) -> dict:
    """Return a compact git status summary for session start context."""
    result = {"branch": "unknown", "tracking": "", "uncommitted": [], "unpushed": 0}

    # Current branch
    cwd = str(checkout_root or CONTROL_PLANE_ROOT)
    rc, stdout, _ = _run_cmd(["git", "rev-parse", "--abbrev-ref", "HEAD"], cwd=cwd)
    if rc == 0:
        result["branch"] = stdout.strip()

    # Tracking status (ahead/behind)
    rc, stdout, _ = _run_cmd([
        "git", "rev-list", "--left-right", "--count", "@{upstream}...HEAD"
    ], cwd=cwd)
    if rc == 0 and stdout.strip():
        parts = stdout.strip().split()
        if len(parts) == 2:
            behind, ahead = int(parts[0]), int(parts[1])
            result["unpushed"] = ahead
            if ahead == 0 and behind == 0:
                result["tracking"] = "up to date with remote"
            else:
                parts_str = []
                if ahead:
                    parts_str.append(f"{ahead} ahead")
                if behind:
                    parts_str.append(f"{behind} behind")
                result["tracking"] = ", ".join(parts_str)

    # Uncommitted files (compact: just the paths with status)
    rc, stdout, _ = _run_cmd(["git", "status", "--porcelain"], cwd=cwd)
    if rc == 0 and stdout:
        for line in stdout.splitlines():
            if len(line) >= 4:
                status = line[:2].strip()
                path = line[3:]
                if " -> " in path:
                    path = path.split(" -> ", 1)[1]
                path = path.strip().strip('"')
                if path:
                    result["uncommitted"].append(f"{status} {path}")

    return result


def _infer_tags(task: str) -> list[str]:
    """Infer tags from a task description using keyword matching.

    Returns a deduplicated, sorted list of tag names.
    """
    if not task:
        return []
    task_lower = task.lower()
    matched = set()
    for tag, keywords in TAG_KEYWORDS.items():
        for kw in keywords:
            if kw in task_lower:
                matched.add(tag)
                break
    return sorted(matched)


def _resolve_docs_for_tags(tags: list[str], *, include_deploy: bool = False) -> list[str]:
    """Given a list of tags, return the deduplicated list of doc filenames to load.

    By default, deploy-phase docs (git-and-deployment.md) are excluded.
    Pass include_deploy=True to include them (e.g., during prepare-deploy).
    """
    docs = set()
    for tag in tags:
        for doc in TAG_TO_DOCS.get(tag, []):
            if not include_deploy and doc in DEPLOY_PHASE_DOCS:
                continue
            docs.add(doc)
    return sorted(docs)


def _load_doc_content(filename: str) -> str | None:
    """Load an instruction doc by relative path.

    Filenames use prefixed paths: 'guides/debugging.md', 'standards/frontend.md',
    or 'design-guide/settings-ui.md'.
    """
    CONTRIBUTING_DIR = PROJECT_ROOT / "docs" / "contributing"
    DOCS_DIR = PROJECT_ROOT / "docs"

    if filename.startswith("guides/") or filename.startswith("standards/"):
        path = CONTRIBUTING_DIR / filename
    elif filename.startswith("design-guide/"):
        path = DOCS_DIR / filename
    else:
        # Fallback: try contributing/guides, contributing/standards, design-guide
        for parent in (CONTRIBUTING_DIR / "guides", CONTRIBUTING_DIR / "standards", DOCS_DIR / "design-guide"):
            candidate = parent / filename
            if candidate.exists():
                path = candidate
                break
        else:
            return None

    if not path.exists():
        return None
    try:
        with open(path) as f:
            return f.read()
    except OSError:
        return None


def _get_arch_doc_index() -> list[dict]:
    """Return a compact index of available architecture docs with descriptions."""
    index = []
    if not ARCH_DOCS_DIR.exists():
        return index
    for f in sorted(ARCH_DOCS_DIR.rglob("*.md")):
        if f.stem == "README":
            continue
        rel = f.relative_to(ARCH_DOCS_DIR)
        desc = ARCH_DOC_DESCRIPTIONS.get(f.stem, "")
        index.append({"name": f.stem, "file": str(rel), "description": desc})
    return index

# ---------------------------------------------------------------------------
# Task file helpers (.claude/tasks/<id>-<slug>.yml)
# ---------------------------------------------------------------------------


def _tasks_dir() -> Path:
    """Return the tasks directory, creating it if needed."""
    TASKS_DIR.mkdir(parents=True, exist_ok=True)
    return TASKS_DIR


def _load_task_meta() -> dict:
    """Load .meta.json, returning defaults if missing."""
    _tasks_dir()
    if not TASKS_META_FILE.exists():
        return {"next_id": 1, "last_id": None}
    try:
        with open(TASKS_META_FILE) as f:
            return json.load(f)
    except Exception:
        return {"next_id": 1, "last_id": None}


def _save_task_meta(meta: dict) -> None:
    TASKS_META_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = TASKS_META_FILE.with_suffix(".tmp")
    with open(tmp, "w") as f:
        json.dump(meta, f)
    tmp.replace(TASKS_META_FILE)


def _slugify(title: str) -> str:
    """Convert title to lowercase-hyphenated slug, max 40 chars."""
    import re as _re
    slug = title.lower()
    slug = _re.sub(r"[^a-z0-9]+", "-", slug)
    slug = slug.strip("-")
    return slug[:40].rstrip("-")


def _task_id_to_path(task_id: str) -> "Path | None":
    """Glob for <task_id>-*.yml inside the tasks dir."""
    d = _tasks_dir()
    matches = list(d.glob(f"{task_id}-*.yml"))
    return matches[0] if matches else None


def _parse_task_file(path: "Path") -> dict:
    """
    Custom line-by-line YAML reader for task files.
    Handles: scalar strings, block scalars (|), and list items (- "...").
    No external dependencies. Only handles the exact schema defined in the plan.
    """
    with open(path) as f:
        lines = f.readlines()

    task: dict = {}
    i = 0
    n = len(lines)

    while i < n:
        line = lines[i].rstrip("\n")
        # Skip comments and blank lines at top level
        if line.startswith("#") or line.strip() == "":
            i += 1
            continue

        # Top-level key: value or key: |
        if ":" in line and not line.startswith(" ") and not line.startswith("-"):
            colon = line.index(":")
            key = line[:colon].strip()
            rest = line[colon + 1:].strip()

            if rest == "|":
                # Block scalar: collect indented lines
                i += 1
                block_lines = []
                while i < n:
                    bl = lines[i].rstrip("\n")
                    if bl == "" or bl.startswith("  "):
                        block_lines.append(bl[2:] if bl.startswith("  ") else "")
                        i += 1
                    else:
                        break
                # Strip trailing blank lines
                while block_lines and block_lines[-1] == "":
                    block_lines.pop()
                task[key] = "\n".join(block_lines)
            else:
                # Inline value — strip surrounding quotes
                val = rest.strip("\"'")
                task[key] = val
                i += 1
        elif line.startswith("  - ") or line.startswith("    - "):
            # List continuation — shouldn't reach here at top level; skip
            i += 1
        else:
            i += 1

        # After reading a scalar key, check if next lines are list items
        # (for keys like plan:, acceptance_criteria:, tags:, files_to_modify:, files_modified:)
        if (
            ":" in line
            and not line.startswith(" ")
            and not line.startswith("-")
        ):
            key_just_set = line.split(":")[0].strip()
            list_keys = {"plan", "acceptance_criteria", "tags", "files_to_modify", "files_modified"}
            if key_just_set in list_keys and task.get(key_just_set) == "":
                # Collect the list items
                items = []
                while i < n:
                    bl = lines[i].rstrip("\n")
                    if bl.startswith("  - "):
                        items.append(bl[4:].strip().strip("\"'"))
                        i += 1
                    elif bl.strip() == "":
                        i += 1
                        # peek ahead
                        if i < n and not lines[i].startswith("  "):
                            break
                    else:
                        break
                task[key_just_set] = items

    # Ensure list fields are always lists
    for lk in ("plan", "acceptance_criteria", "tags", "files_to_modify", "files_modified"):
        if lk not in task:
            task[lk] = []
        elif not isinstance(task[lk], list):
            task[lk] = []

    return task


def _render_task_file(task: dict) -> str:
    """Serialize task dict to YAML string with fixed field order."""
    lines = []
    lines.append(f"id: {task.get('id', '')}")
    lines.append(f"title: \"{task.get('title', '')}\"")
    lines.append(f"status: {task.get('status', 'todo')}")
    lines.append(f"mode: {task.get('mode', 'feature')}")
    # tags
    tags = task.get("tags", [])
    if tags:
        lines.append("tags:")
        for t in tags:
            lines.append(f"  - {t}")
    else:
        lines.append("tags: []")
    lines.append(f"created: \"{task.get('created', _now_iso())}\"")
    lines.append(f"updated: \"{task.get('updated', _now_iso())}\"")
    lines.append(f"session: {task.get('session', '~')}")
    # context block scalar
    ctx = task.get("context", "")
    if ctx:
        lines.append("context: |")
        for cl in ctx.split("\n"):
            lines.append(f"  {cl}")
    else:
        lines.append("context: ''")
    # plan list
    plan = task.get("plan", [])
    if plan:
        lines.append("plan:")
        for step in plan:
            lines.append(f"  - \"{step}\"")
    else:
        lines.append("plan: []")
    # acceptance_criteria list
    ac = task.get("acceptance_criteria", [])
    if ac:
        lines.append("acceptance_criteria:")
        for item in ac:
            lines.append(f"  - \"{item}\"")
    else:
        lines.append("acceptance_criteria: []")
    # files_to_modify list
    ftm = task.get("files_to_modify", [])
    if ftm:
        lines.append("files_to_modify:")
        for f in ftm:
            lines.append(f"  - \"{f}\"")
    else:
        lines.append("files_to_modify: []")
    # files_modified list
    fm = task.get("files_modified", [])
    if fm:
        lines.append("files_modified:")
        for f in fm:
            lines.append(f"  - \"{f}\"")
    else:
        lines.append("files_modified: []")
    # notes block scalar
    notes = task.get("notes", "")
    if notes:
        lines.append("notes: |")
        for nl in notes.split("\n"):
            lines.append(f"  {nl}")
    else:
        lines.append("notes: ''")
    # summary block scalar
    summary = task.get("summary", "")
    if summary:
        lines.append("summary: |")
        for sl in summary.split("\n"):
            lines.append(f"  {sl}")
    else:
        lines.append("summary: ''")
    return "\n".join(lines) + "\n"


def _load_task(task_id: str) -> "dict | None":
    """Load a task file by ID. Returns None if not found."""
    path = _task_id_to_path(task_id)
    if path is None:
        return None
    return _parse_task_file(path)


def _save_task(task: dict) -> None:
    """Set updated timestamp and write task atomically."""
    task["updated"] = _now_iso()
    task_id = task["id"]
    path = _task_id_to_path(task_id)
    if path is None:
        # New file
        slug = _slugify(task.get("title", task_id))
        path = _tasks_dir() / f"{task_id}-{slug}.yml"
    tmp = path.with_suffix(".tmp")
    with open(tmp, "w") as f:
        f.write(_render_task_file(task))
    tmp.replace(path)


# ---------------------------------------------------------------------------
# Backlog helpers
# ---------------------------------------------------------------------------




# ---------------------------------------------------------------------------
# Commands
# ---------------------------------------------------------------------------


def _prefetch_debug_context(subcommand: str, entity_id: str, label: str) -> str:
    """Run a debug.py subcommand inside the api container and return its output.

    Returns a formatted block ready to print, or an error notice if the fetch fails.
    All output is captured; nothing is printed directly.
    """
    cmd = [
        "docker", "exec", "api",
        "python", "/app/backend/scripts/debug.py",
        subcommand, entity_id,
    ]
    rc, stdout, stderr = _run_cmd(cmd, timeout=30)
    if rc != 0 or not stdout.strip():
        err = (stderr or stdout or "no output").strip()[:300]
        # Detect device-not-approved 403 specifically and give an actionable hint
        if "device" in err.lower() and ("approved" in err.lower() or "confirm" in err.lower()):
            return (
                f"[!] Production API key device not approved for {label} {entity_id}.\n"
                "    Fix: log in to production → Settings → Developers → Devices → approve the pending device.\n"
                "    Then re-run this session start command."
            )
        return f"[!] Could not fetch {label} {entity_id}: {err}\n    (Is the api container running?)"
    return stdout.strip()


def _prefetch_debug_context_summary(subcommand: str, entity_id: str, label: str) -> str:
    """Run a debug.py subcommand with --summary flag for condensed inline output.

    Falls back to full output if --summary is not supported.
    """
    cmd = [
        "docker", "exec", "api",
        "python", "/app/backend/scripts/debug.py",
        subcommand, entity_id, "--summary",
    ]
    rc, stdout, stderr = _run_cmd(cmd, timeout=30)
    if rc != 0 or not stdout.strip():
        # Fall back to full output if --summary not supported or failed
        return _prefetch_debug_context(subcommand, entity_id, label)
    return stdout.strip()


def _prefetch_logs(opts_str: str) -> str:
    """Run the OpenObserve web-app-health preset log fetch and return output.

    opts_str format: comma-separated key=value pairs, e.g. 'since=10,level=error'.
    Supported keys: since (minutes), level, preset.
    """
    # Parse opts
    opts: dict[str, str] = {}
    for part in (opts_str or "since=10").split(","):
        part = part.strip()
        if "=" in part:
            k, v = part.split("=", 1)
            opts[k.strip()] = v.strip()

    since = opts.get("since", "10")
    level = opts.get("level", "")
    preset = opts.get("preset", "web-app-health")

    cmd = [
        "docker", "exec", "api",
        "python", "/app/backend/scripts/debug.py",
        "logs", "--o2", "--preset", preset, "--since", since,
    ]
    if level:
        cmd += ["--level", level]

    rc, stdout, stderr = _run_cmd(cmd, timeout=45)
    if rc != 0 or not stdout.strip():
        err = (stderr or "no output").strip()[:200]
        return f"[!] Could not fetch logs (preset={preset}, since={since}m): {err}"
    return stdout.strip()


def _prefetch_health_check() -> str:
    """Run the debug health check and return output for session start context."""
    cmd = [
        "docker", "exec", "api",
        "python", "/app/backend/scripts/debug.py",
        "health",
    ]
    rc, stdout, stderr = _run_cmd(cmd, timeout=45)
    if rc != 0 or not stdout.strip():
        err = (stderr or stdout or "no output").strip()[:300]
        return f"[!] Could not run automatic debug health check: {err}\n    (Is the api container running?)"
    return stdout.strip()


def _prefetch_health_check_compact() -> str:
    """Run a compact health check — returns a one-liner pass/fail summary."""
    cmd = [
        "docker", "exec", "api",
        "python", "/app/backend/scripts/debug.py",
        "health", "--compact",
    ]
    rc, stdout, stderr = _run_cmd(cmd, timeout=30)
    if rc != 0 or not stdout.strip():
        return "Health: UNKNOWN (could not reach api container)"
    return stdout.strip()


def _prefetch_recent_issues(limit: int = 2) -> str:
    """Fetch the most recent unprocessed issues in compact format."""
    cmd = [
        "docker", "exec", "api",
        "python", "/app/backend/scripts/debug.py",
        "issue", "--recent", str(limit),
    ]
    rc, stdout, stderr = _run_cmd(cmd, timeout=30)
    if rc != 0 or not stdout.strip():
        return "  (could not fetch recent issues)"
    return stdout.strip()


def _is_apple_session_context(mode: str, tags: list[str], task: str | None) -> bool:
    """Return whether session startup should include Apple crash context."""
    if mode not in ("feature", "bug", "testing"):
        return False
    haystack = " ".join([task or "", *tags]).lower()
    return any(keyword in haystack for keyword in APPLE_CONTEXT_KEYWORDS)


def _prefetch_testflight_crashes(limit: int = 3) -> str:
    """Fetch a sanitized recent TestFlight crash summary via the Apple remote wrapper."""
    cmd = [
        "python3",
        str(PROJECT_ROOT / "scripts" / "apple_remote.py"),
        "testflight-crashes",
        "--limit",
        str(limit),
    ]
    rc, stdout, stderr = _run_cmd(cmd, timeout=20)
    if rc != 0 or not stdout.strip():
        detail = (stderr or stdout or "not configured or unreachable").strip().splitlines()[0]
        return f"  (could not fetch TestFlight crashes: {detail[:160]})"
    return stdout.strip()


def _prefetch_error_overview(since_minutes: int = 30) -> str:
    """Fetch a compact error/warning overview for both dev and production servers.

    Combines dev (local OpenObserve + Redis fingerprints) and prod
    (Admin Debug API /errors) into a single block.
    """
    cmd = [
        "docker", "exec", "api",
        "python", "/app/backend/scripts/debug.py",
        "errors", "--compact", "--top", "5", "--since", str(since_minutes),
    ]
    rc, stdout, stderr = _run_cmd(cmd, timeout=45)
    if rc != 0 or not stdout.strip():
        return "  (could not fetch error overview)"
    return stdout.strip()


def _prefetch_vercel_status() -> str:
    """Fetch the latest Vercel deployment status and errors/warnings.

    Runs debug_vercel.py directly (not via Docker) since it only needs
    VERCEL_TOKEN and the .vercel/project.json file from the local repo.
    """
    script = str(PROJECT_ROOT / "backend" / "scripts" / "debug_vercel.py")
    cmd = ["python3", script]
    rc, stdout, stderr = _run_cmd(cmd, timeout=30)
    if rc != 0 or not stdout.strip():
        err_hint = (stderr or "no output").strip()[:200]
        return f"  (could not fetch Vercel status: {err_hint})"
    # Strip ANSI escape codes for clean box output
    ansi_re = re.compile(r'\x1b\[[0-9;]*m')
    clean = ansi_re.sub('', stdout.strip())
    return clean


def _prefetch_vercel_status_oneliner() -> str:
    """Return a single-line Vercel deployment status for HEALTH box (bug mode).

    Returns e.g. "✓ Ready (a5449792)" or "✗ ERROR (dpl_Bh9Wcq...)" or "" on failure.
    Much faster than the full _prefetch_vercel_status since it only needs the
    latest deployment status, not the full build log.
    """
    script = str(PROJECT_ROOT / "backend" / "scripts" / "debug_vercel.py")
    if not os.path.exists(script):
        return ""
    cmd = ["python3", script, "--status-only"]
    rc, stdout, stderr = _run_cmd(cmd, timeout=15)
    if rc != 0 or not stdout.strip():
        return ""
    # Strip ANSI codes
    ansi_re = re.compile(r'\[[0-9;]*m')
    line = ansi_re.sub('', stdout.strip()).split("\n")[0].strip()

    return line


def _prefetch_user_context(email: str) -> str:
    """Fetch user data with session context (10 chats, 20 embeds)."""
    cmd = [
        "docker", "exec", "api",
        "python", "/app/backend/scripts/debug.py",
        "user", email, "--session-context",
    ]
    rc, stdout, stderr = _run_cmd(cmd, timeout=45)
    if rc != 0 or not stdout.strip():
        err = (stderr or stdout or "no output").strip()[:300]
        return f"[!] Could not fetch user data for {email}: {err}"
    return stdout.strip()


def _prefetch_debug_session_logs(debug_id: str) -> str:
    """Fetch logs tagged with a user debug session ID."""
    cmd = [
        "docker", "exec", "api",
        "python", "/app/backend/scripts/debug.py",
        "logs", "--debug-id", debug_id,
    ]
    rc, stdout, stderr = _run_cmd(cmd, timeout=45)
    if rc != 0 or not stdout.strip():
        err = (stderr or stdout or "no output").strip()[:300]
        return f"[!] Could not fetch logs for debug session {debug_id}: {err}"
    return stdout.strip()


def _prefetch_test_run(run_id: str) -> str:
    """Load context for a specific daily test run by its run ID prefix.

    Scans daily-run-*.json files for a matching run_id, then summarizes
    the run and fetches OpenObserve logs for failing specs via debug-id.
    """
    results_dir = PROJECT_ROOT / "test-results"
    if not results_dir.exists():
        return "  (test-results/ directory not found)"

    # Find matching daily run file
    matched_data = None
    for f in sorted(results_dir.glob("daily-run-*.json"), reverse=True):
        try:
            with open(f) as fh:
                data = json.load(fh)
            if data.get("run_id", "").startswith(run_id):
                matched_data = data
                break
        except (json.JSONDecodeError, OSError):
            continue

    if not matched_data:
        return f"  No daily run found matching run ID prefix: {run_id}"

    # Build summary
    lines: list[str] = []
    run_id_full = matched_data.get("run_id", "?")
    sha = str(matched_data.get("git_sha", "?"))[:9]
    duration = matched_data.get("duration_seconds", 0)
    summary = matched_data.get("summary", {})
    total = summary.get("total", 0)
    passed = summary.get("passed", 0)
    failed = summary.get("failed", 0)
    not_started = summary.get("not_started", 0)

    lines.append(f"Run: {run_id_full}  Commit: {sha}  Duration: {duration}s")
    lines.append(f"Results: {passed}/{total} passed, {failed} failed, {not_started} not started")

    # List failing tests per suite
    failed_specs: list[str] = []
    suites = matched_data.get("suites", {})
    for suite_name, suite_data in suites.items():
        # Tests can be a list (playwright, pytest) or dict (legacy)
        tests = suite_data.get("tests", suite_data.get("results", []))
        if isinstance(tests, list):
            for test_info in tests:
                status = test_info.get("status", "")
                name = test_info.get("file", test_info.get("name", "?"))
                if status in ("failed", "error"):
                    error_msg = test_info.get("error", "")
                    # First line of error for compact display
                    first_error = error_msg.split("\n")[0][:100] if error_msg else ""
                    lines.append(f"  FAIL [{suite_name}] {name}")
                    if first_error:
                        lines.append(f"       {first_error}")
                    failed_specs.append(name.replace(".spec.ts", ""))
        elif isinstance(tests, dict):
            for test_name, test_info in tests.items():
                status = test_info.get("status", "")
                if status in ("failed", "error"):
                    lines.append(f"  FAIL [{suite_name}] {test_name}")
                    failed_specs.append(test_name)

    if not failed_specs:
        lines.append("  All tests passed.")
    else:
        # Fetch OpenObserve logs for the first 3 failing specs
        lines.append("")
        lines.append("Failure logs (first 3):")
        for spec_name in failed_specs[:3]:
            debug_key = f"{run_id_full}-{spec_name}"
            cmd = [
                "docker", "exec", "api",
                "python", "/app/backend/scripts/debug.py",
                "logs", "--debug-id", debug_key, "--since", "120",
            ]
            rc, stdout, stderr = _run_cmd(cmd, timeout=20)
            if rc == 0 and stdout.strip():
                # Show first 5 lines of logs per spec
                log_lines = stdout.strip().split("\n")[:5]
                lines.append(f"  [{spec_name}]")
                for ll in log_lines:
                    lines.append(f"    {ll}")
            else:
                lines.append(f"  [{spec_name}] (no debug logs found)")

    return "\n".join(lines)


RESULTS_DIR = PROJECT_ROOT / "test-results"
E2E_SPEC_DIR = PROJECT_ROOT / "frontend" / "apps" / "web_app" / "tests"

# Filename prefix patterns → category for E2E spec inventory.
# Order matters: first match wins. Keep specific prefixes before generic ones.
E2E_SPEC_CATEGORIES: list[tuple[str, list[str]]] = [
    ("Auth & Signup", [
        "account-recovery", "backup-code", "backup-codes", "multi-session",
        "recovery-key", "signup-flow", "signup-skip",
    ]),
    ("Chat", [
        "background-chat", "chat-flow", "chat-management", "chat-scroll",
        "chat-search", "daily-inspiration", "fork-conversation", "hidden-chats",
        "import-chats", "message-sync",
    ]),
    ("Payment", [
        "buy-credits", "saved-payment", "settings-buy-credits",
    ]),
    ("Search & AI", [
        "code-generation", "focus-mode", "follow-up", "travel-search",
        "web-search",
    ]),
    ("Media & Embeds", [
        "audio-recording", "embed-", "file-attachment", "pdf-flow",
    ]),
    ("Settings & Security", [
        "api-keys", "incognito-mode", "language-settings", "location-",
        "mention-dropdown", "model-override", "pii-detection",
    ]),
    ("Infrastructure", [
        "app-load", "connection-resilience", "dev-preview", "preview-error",
        "seo-demo", "shared-chat",
    ]),
    ("Reminders", [
        "reminder-",
    ]),
]


def _prefetch_test_summary() -> str:
    """Build a compact summary of the last test run + daily trend from result JSON files.

    Reads test-results/last-run.json for the most recent run details, and the
    last 5 daily-run-*.json archives for the trend view.
    """
    lines: list[str] = []

    # ── Last run summary ───────────────────────────────────────────────────
    last_run_file = RESULTS_DIR / "last-run.json"
    if last_run_file.exists():
        try:
            with open(last_run_file) as f:
                data = json.load(f)
            run_id = data.get("run_id", "?")
            git_sha = data.get("git_sha", "?")
            git_branch = data.get("git_branch", "?")
            duration = data.get("duration_seconds", 0)
            summary = data.get("summary", {})
            total = summary.get("total", 0)
            passed = summary.get("passed", 0)
            failed = summary.get("failed", 0)
            skipped = summary.get("skipped", 0)
            not_started = summary.get("not_started", 0)

            lines.append(f"Run: {run_id}  Git: {git_sha} ({git_branch})  Duration: {duration}s")

            # Per-suite breakdown
            for suite_name in ("vitest", "pytest_unit", "pytest_integration", "playwright"):
                suite = data.get("suites", {}).get(suite_name, {})
                if not isinstance(suite, dict):
                    continue
                status = suite.get("status", "skipped")
                if status == "skipped":
                    reason = suite.get("reason", "")
                    lines.append(f"  {suite_name}: skipped ({reason})" if reason else f"  {suite_name}: skipped")
                    continue
                s_dur = suite.get("duration_seconds", 0)
                tests = suite.get("tests", [])
                s_passed = sum(1 for t in tests if t.get("status") == "passed")
                s_failed = sum(1 for t in tests if t.get("status") == "failed")
                s_not_started = sum(1 for t in tests if t.get("status") == "not_started")
                parts = [f"{s_passed} passed", f"{s_failed} failed"]
                if s_not_started:
                    parts.append(f"{s_not_started} not started")
                lines.append(f"  {suite_name}: {', '.join(parts)} ({s_dur}s)")

            lines.append(f"  Total: {total} tests, {passed} passed, {failed} failed, {skipped} skipped, {not_started} not started")

            # Failed tests
            failed_tests: list[str] = []
            for suite_name, suite_data in data.get("suites", {}).items():
                if not isinstance(suite_data, dict):
                    continue
                for t in suite_data.get("tests", []):
                    if t.get("status") == "failed":
                        name = t.get("file", t.get("name", "?"))
                        error = (t.get("error", "") or "")[:100]
                        # Strip ANSI escape codes for readability
                        error = re.sub(r"\x1b\[[0-9;]*m", "", error).strip()
                        failed_tests.append(f"    [{suite_name}] {name}: {error}")

            if failed_tests:
                lines.append(f"  Failed tests ({len(failed_tests)}):")
                for ft in failed_tests[:10]:
                    lines.append(ft)
                if len(failed_tests) > 10:
                    lines.append(f"    ... and {len(failed_tests) - 10} more")
        except (json.JSONDecodeError, OSError, KeyError) as e:
            lines.append(f"  [!] Could not parse last-run.json: {e}")
    else:
        lines.append("  No test results found (test-results/last-run.json missing)")

    # ── Daily run trend ────────────────────────────────────────────────────
    daily_files = sorted(
        RESULTS_DIR.glob("daily-run-*.json"),
        key=lambda p: p.name,
        reverse=True,
    )[:5]

    if daily_files:
        lines.append("")
        lines.append("Daily run trend (last 5):")
        for df in daily_files:
            try:
                with open(df) as f:
                    d = json.load(f)
                date = df.stem.replace("daily-run-", "")
                sha = str(d.get("git_sha", "?"))[:9]
                s = d.get("summary", {})
                total = s.get("total", 0)
                passed = s.get("passed", 0)
                failed = s.get("failed", 0)
                ns = s.get("not_started", 0)
                icon = "+" if failed == 0 else "x"
                ns_str = f", {ns} not started" if ns else ""
                lines.append(f"  {icon} {date}  {sha}  {passed}/{total} passed, {failed} failed{ns_str}")
            except (json.JSONDecodeError, OSError):
                lines.append(f"  ? {df.name}: could not parse")

    return "\n".join(lines)


def _get_skill_test_coverage() -> str:
    """Scan app skills and REST/CLI tests to show which skills lack test coverage.

    Returns a formatted string listing:
      - App skills with REST API tests
      - App skills with CLI E2E tests
      - App skills with NO tests (gap overview)

    Reads:
      - backend/apps/*/skills/ for implemented (non-stub) skills
      - backend/tests/test_rest_api_*.py for REST API test function names
      - frontend/apps/web_app/tests/cli-*.spec.ts for CLI test coverage

    Usage:
      python3 scripts/sessions.py context --doc skill-coverage
    """
    import re as _re

    apps_dir = PROJECT_ROOT / "backend" / "apps"
    backend_tests_dir = PROJECT_ROOT / "backend" / "tests"
    e2e_tests_dir = PROJECT_ROOT / "frontend" / "apps" / "web_app" / "tests"

    # --- Collect implemented skills (have a non-stub .py file with execute()) ---
    implemented: dict[str, list[str]] = {}  # app_id -> [skill_id, ...]

    def _skill_id_from_file(stem: str) -> str:
        """Convert file stem to skill ID: remove '_skill' suffix, underscores to hyphens."""
        return stem.replace("_skill", "").replace("_", "-")

    for app_dir in sorted(apps_dir.iterdir()):
        if not app_dir.is_dir() or app_dir.name.startswith("_"):
            continue
        skills_dir = app_dir / "skills"
        if not skills_dir.exists():
            continue
        skill_files = [
            f for f in skills_dir.glob("*.py")
            if f.name != "__init__.py" and not f.name.startswith("_")
        ]
        app_id = app_dir.name
        skills = []
        for sf in sorted(skill_files):
            try:
                text = sf.read_text(errors="replace")
                if "def execute(" in text or "async def execute(" in text:
                    skills.append(_skill_id_from_file(sf.stem))
            except OSError:
                pass
        if skills:
            implemented[app_id] = skills

    # --- REST API test coverage ---
    # Strategy: extract all test function names, then match app+skill substrings.
    # Also handle special cases: "lifecycle" tests cover multiple skills of an app.
    rest_tested: set[str] = set()

    # Explicit REST API skill endpoint URLs (most reliable)
    rest_endpoint_pattern = _re.compile(
        r'/v1/apps/([a-z_-]+)/skills/([a-z_-]+)'
    )

    if backend_tests_dir.exists():
        for tf in backend_tests_dir.glob("test_rest_api_*.py"):
            try:
                text = tf.read_text(errors="replace")

                # Primary: parse actual endpoint URLs called in test bodies
                for m in rest_endpoint_pattern.finditer(text):
                    app_id = m.group(1).replace("-", "_")
                    skill_id = m.group(2)
                    if app_id in implemented:
                        # Normalize skill_id to match our skill naming
                        for sk in implemented[app_id]:
                            sk_norm = sk.replace("-", "_")
                            skill_norm = skill_id.replace("-", "_")
                            if sk_norm == skill_norm or sk_norm in skill_norm or skill_norm in sk_norm:
                                rest_tested.add(f"{app_id}/{sk}")
            except OSError:
                pass

    # --- CLI E2E test coverage ---
    cli_tested_apps: set[str] = set()  # apps fully covered by CLI spec
    cli_tested: set[str] = set()       # individual "app/skill" pairs

    if e2e_tests_dir.exists():
        for sf in e2e_tests_dir.glob("cli-*.spec.ts"):
            try:
                text = sf.read_text(errors="replace")

                # Look for CLI skill invocations: apps <app> <skill>
                for app_id in implemented:
                    for sk in implemented[app_id]:
                        # Check if spec explicitly invokes this skill via CLI
                        if (f"'apps', '{app_id}'" in text or
                                ("\"apps\", \"" + app_id + "\""  in text) or
                                f"apps {app_id}" in text):
                            if (f"'{sk}'" in text or f'"{sk}"' in text or
                                    sk.replace("-", "_") in text):
                                cli_tested.add(f"{app_id}/{sk}")

                # --app-id <app> → memories/settings tests cover the whole app
                for m in _re.finditer(r'--app-id[\s,]+([a-z][a-z_-]+)', text):
                    app_id = m.group(1).replace("-", "_")
                    if app_id in implemented:
                        cli_tested_apps.add(app_id)

                # Detect app coverage from spec filename and content
                # cli-images.spec.ts → images app coverage
                spec_stem = sf.stem.replace(".spec", "")
                for app_id in implemented:
                    if app_id in spec_stem:
                        cli_tested_apps.add(app_id)

                # cli-skills-pdf.spec.ts → pdf app coverage
                if "pdf" in spec_stem:
                    cli_tested_apps.add("pdf")

            except OSError:
                pass

    # --- Build coverage table ---
    covered_lines: list[str] = []
    no_coverage: list[str] = []

    for app_id in sorted(implemented):
        for skill in implemented[app_id]:
            key = f"{app_id}/{skill}"
            has_rest = key in rest_tested
            has_cli = key in cli_tested or app_id in cli_tested_apps
            if has_rest and has_cli:
                status = "REST+CLI"
            elif has_rest:
                status = "REST"
            elif has_cli:
                status = "CLI"
            else:
                no_coverage.append(key)
                continue
            covered_lines.append(f"  {key:<42} [{status}]")

    total_skills = sum(len(v) for v in implemented.values())
    result_lines = [
        f"Implemented skills: {total_skills} across {len(implemented)} apps",
        f"With tests: {len(covered_lines)}  |  No tests: {len(no_coverage)}",
        "",
    ]

    if no_coverage:
        result_lines.append("GAPS — skills with no test coverage:")
        for key in sorted(no_coverage):
            result_lines.append(f"  {key}")
        result_lines.append("")

    if covered_lines:
        result_lines.append("Covered skills:")
        result_lines.extend(covered_lines)

    return "\n".join(result_lines)


def _get_e2e_spec_categories() -> str:
    """Scan tests/*.spec.ts and return a categorized inventory summary.

    Groups spec files by filename prefix into categories defined in
    E2E_SPEC_CATEGORIES. Specs that don't match any category go into 'Other'.
    """
    if not E2E_SPEC_DIR.exists():
        return "  E2E spec directory not found"

    spec_files = sorted(
        f.stem.replace(".spec", "")
        for f in E2E_SPEC_DIR.glob("*.spec.ts")
    )
    if not spec_files:
        return "  No E2E spec files found"

    categorized: dict[str, list[str]] = {}
    uncategorized: list[str] = []

    for spec in spec_files:
        matched = False
        for cat_name, prefixes in E2E_SPEC_CATEGORIES:
            for prefix in prefixes:
                if spec.startswith(prefix):
                    categorized.setdefault(cat_name, []).append(spec)
                    matched = True
                    break
            if matched:
                break
        if not matched:
            uncategorized.append(spec)

    lines: list[str] = []
    for cat_name, _ in E2E_SPEC_CATEGORIES:
        specs = categorized.get(cat_name, [])
        if specs:
            names = ", ".join(specs)
            lines.append(f"  {cat_name} ({len(specs)}): {names}")

    if uncategorized:
        names = ", ".join(uncategorized)
        lines.append(f"  Other ({len(uncategorized)}): {names}")

    return "\n".join(lines)


def _prefetch_test_events_o2() -> str:
    """Fetch recent test lifecycle events from OpenObserve via the test-events preset."""
    cmd = [
        "docker", "exec", "api",
        "python", "/app/backend/scripts/debug.py",
        "logs", "--o2", "--preset", "test-events", "--since", "120",
    ]
    rc, stdout, stderr = _run_cmd(cmd, timeout=30)
    if rc != 0 or not stdout.strip():
        err = (stderr or "no output").strip()[:200]
        return f"  (could not fetch test events from OpenObserve: {err})"
    return stdout.strip()


def _classify_uncommitted_files(uncommitted: list[str]) -> dict[str, list[str]]:
    """Classify uncommitted files into area buckets for compact display."""
    areas: dict[str, list[str]] = {"frontend": [], "backend": [], "docs": [], "other": []}
    for entry in uncommitted:
        # entry is like "M path/to/file" or "?? path/to/file"
        path = entry.split(" ", 1)[-1] if " " in entry else entry
        if path.startswith("frontend/"):
            areas["frontend"].append(entry)
        elif path.startswith("backend/"):
            areas["backend"].append(entry)
        elif path.startswith("docs/"):
            areas["docs"].append(entry)
        else:
            areas["other"].append(entry)
    return {k: v for k, v in areas.items() if v}


def _format_relative_time(time_str: str) -> str:
    """Convert git relative time strings to compact format: '3 hours ago' -> '3h'."""
    time_str = time_str.replace(" ago", "")
    replacements = [
        (" hours", "h"), (" hour", "h"),
        (" minutes", "m"), (" minute", "m"),
        (" seconds", "s"), (" second", "s"),
        (" days", "d"), (" day", "d"),
        (" weeks", "w"), (" week", "w"),
        (" months", "mo"), (" month", "mo"),
    ]
    for old, new in replacements:
        time_str = time_str.replace(old, new)
    return time_str



# ---------------------------------------------------------------------------
# Box-drawing section formatting
# ---------------------------------------------------------------------------

BOX_WIDTH = 72  # Total width of box-drawing sections


def _box_section(title: str, lines: list[str]) -> str:
    """Format a section with Unicode box-drawing characters for visual clarity.

    Example:
        ┌─ HEALTH ─────────────────────────────────────────────────────────┐
          OK (0% API errors, P95 42ms, queues clear, 0 app errors)
        └───────────────────────────────────────────────────────────────────┘
    """
    # Build top border: ┌─ TITLE ─...─┐
    inner_width = BOX_WIDTH - 2  # minus ┌ and ┐
    title_part = f"─ {title} "
    remaining = inner_width - len(title_part)
    top = "┌" + title_part + "─" * max(0, remaining) + "┐"
    bottom = "└" + "─" * inner_width + "┘"

    section_lines = [top]
    for line in lines:
        section_lines.append(f"  {line}")
    section_lines.append(bottom)
    return "\n".join(section_lines)


def _prefetch_recent_errors_timeline() -> str:
    """Fetch the last 10 actual error/warning log lines from OpenObserve.

    Returns formatted timeline of recent errors for bug mode auto-include.
    Queries both backend service errors and browser console errors.
    Extracts the human-readable message from JSON-structured log lines.
    """
    # Write a temp script file for docker exec to avoid quoting issues
    import tempfile
    script_content = """
import asyncio, json, sys
sys.path.insert(0, '/app/backend/scripts')
from debug_health import _openobserve_recent_errors

def extract_msg(raw):
    if not raw:
        return '?'
    raw = str(raw).strip()
    if raw.startswith('{'):
        try:
            d = json.loads(raw)
            msg = d.get('message') or d.get('msg') or d.get('error') or raw
            name = d.get('name', '')
            if name:
                parts = name.split('.')
                name = '.'.join(parts[-2:]) if len(parts) > 3 else name
                return f'[{name}] {msg}'
            return str(msg)
        except (json.JSONDecodeError, ValueError):
            pass
    return raw

async def main():
    errors = await _openobserve_recent_errors(limit=10, since_minutes=15)
    if not errors:
        print('No errors in the last 15 minutes')
        return
    from datetime import datetime
    for e in errors:
        ts_us = e.get('ts', 0) // 1000
        if ts_us > 0:
            dt = datetime.fromtimestamp(ts_us / 1_000_000)
            time_str = dt.strftime('%H:%M:%S')
        else:
            time_str = '??:??:??'
        svc = (e.get('service') or '?')[:14].ljust(14)
        msg = extract_msg(e.get('message', '?'))[:100]
        print(f'{time_str}  [{svc}] {msg}')
    print(f'-> {len(errors)} error(s) in last 15 min | Full: debug.py logs --o2 --preset top-warnings-errors')

asyncio.run(main())
"""
    tmp = tempfile.NamedTemporaryFile(
        mode='w', suffix='.py', prefix='o2_errors_',
        dir=str(PROJECT_ROOT / "backend" / "scripts"),
        delete=False,
    )
    tmp.write(script_content)
    tmp_path = tmp.name
    tmp.close()

    try:
        # Map the host path to the container path
        container_path = tmp_path.replace(str(PROJECT_ROOT), '/app')
        cmd = ["docker", "exec", "api", "python", container_path]
        rc, stdout, stderr = _run_cmd(cmd, timeout=30)
    finally:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
    if rc != 0 or not stdout.strip():
        return "(could not fetch recent errors from OpenObserve)"
    return stdout.strip()


def refresh_worktree_base_after_fast_forward(worktree: dict) -> str:
    """Align deploy metadata after a managed worktree is safely fast-forwarded."""
    worktree_path = str(worktree.get("path") or "")
    recorded_base = str(worktree.get("base_commit") or "")
    recorded_merged = str(worktree.get("merged_commit") or "")
    if not worktree_path or not recorded_base:
        return ""
    current_head = _current_git_sha(Path(worktree_path))
    if not current_head:
        return ""
    if current_head == recorded_base and (not recorded_merged or recorded_merged == current_head):
        return ""
    rc, upstream_head, stderr = _run_cmd(
        ["git", "rev-parse", "refs/remotes/origin/dev"],
        cwd=worktree_path,
    )
    if rc != 0:
        raise RuntimeError(
            "Reason: origin/dev could not be resolved while validating the managed worktree. "
            f"Next: preserve the worktree and inspect its commits before repair. {stderr}".strip()
        )
    rc, _stdout, stderr = _run_cmd(
        ["git", "merge-base", "--is-ancestor", current_head, upstream_head.strip()],
        cwd=worktree_path,
    )
    if rc != 0:
        raise RuntimeError(
            "Reason: managed worktree HEAD is not integrated in origin/dev. "
            f"Next: preserve the worktree and inspect its commits before repair. {stderr}".strip()
        )
    rc, _stdout, stderr = _run_cmd(
        ["git", "merge-base", "--is-ancestor", recorded_base, current_head],
        cwd=worktree_path,
    )
    if rc != 0:
        raise RuntimeError(
            "Reason: managed worktree HEAD diverged from its recorded base. "
            f"Next: preserve the worktree and inspect both commits before repair. {stderr}".strip()
        )
    if recorded_merged and recorded_merged != current_head:
        rc, _stdout, stderr = _run_cmd(
            ["git", "merge-base", "--is-ancestor", recorded_merged, current_head],
            cwd=worktree_path,
        )
        if rc != 0:
            raise RuntimeError(
                "Reason: managed worktree deployed baseline diverged from origin/dev. "
                f"Next: preserve the worktree and inspect both commits before repair. {stderr}".strip()
            )
        worktree["merged_commit"] = current_head
    worktree["base_commit"] = current_head
    return recorded_base if recorded_base != current_head else ""


def fast_forward_worktree_to_origin_dev(worktree_path: Path, *, merge_overlap: bool = False) -> dict:
    """Fast-forward a lane worktree to origin/dev, keeping its dirty edits.

    See scripts/worktree_fast_forward.py; generated outputs are reset and
    rebuilt; overlaps return ``blocked`` unless ``merge_overlap`` 3-way merges them.
    """
    try:
        from scripts import worktree_fast_forward
    except ModuleNotFoundError:
        import worktree_fast_forward
    return worktree_fast_forward.fast_forward_to_origin_dev(
        Path(worktree_path),
        specification=set(SPECIFICATION_GENERATED_ARTIFACTS),
        rust_migration=set(RUST_MIGRATION_GENERATED_ARTIFACTS),
        merge_overlap=merge_overlap,
    )


@_workspace_transition("refresh-base")
def refresh_session_worktree_base(session_id: str, *, rebase: bool = False) -> dict[str, str]:
    """Refresh one session's recorded base after a safe worktree fast-forward.

    With ``rebase`` the worktree is 3-way rebased onto origin/dev (see
    scripts/worktree_rebase.py); a true conflict or divergence raises.
    """
    fast_forward: dict = {}
    if rebase:
        session = _load_sessions().get("sessions", {}).get(session_id, {})
        worktree = session.get("worktree") if isinstance(session.get("worktree"), dict) else {}
        if not worktree.get("path"):
            raise RuntimeError(f"Session {session_id} has no managed worktree")
        fast_forward = fast_forward_worktree_to_origin_dev(Path(str(worktree["path"])), merge_overlap=True)
        if fast_forward["status"] == "conflicted":
            try:
                from scripts.worktree_rebase import format_conflicts
            except ModuleNotFoundError:
                from worktree_rebase import format_conflicts
            raise RuntimeError(format_conflicts(fast_forward))
        if fast_forward["status"] == "diverged":
            raise RuntimeError(
                "Reason: worktree HEAD is not an ancestor of origin/dev. "
                "Next: preserve the worktree and inspect its commits; nothing was changed."
            )
        for warning in fast_forward["warnings"]:
            print(f"Warning: {warning}", file=sys.stderr)

    def update(data: dict) -> dict[str, str]:
        resolved_session_id = _resolve_session_id(data, session_id=session_id)
        session = data["sessions"][resolved_session_id]
        worktree = session.get("worktree") if isinstance(session.get("worktree"), dict) else {}
        previous_base = refresh_worktree_base_after_fast_forward(worktree)
        if worktree.get("path") and _existing_direct_managed_worktree(worktree.get("path")):
            session["binding_mode"] = "worktree_routed"
            session["binding_updated_at"] = _now_iso()
            session["binding_failure_reason"] = ""
        if previous_base or session.get("binding_mode") == "worktree_routed":
            session["last_active"] = _now_iso()
            worktree["last_active"] = session["last_active"]
        result = {
            "session_id": resolved_session_id,
            "previous_base": previous_base,
            "base_commit": str(worktree.get("base_commit") or ""),
            "binding_mode": str(session.get("binding_mode") or ""),
            "worktree_path": str(worktree.get("path") or ""),
        }
        if rebase:
            result["fast_forward"] = str(fast_forward.get("status") or "")
            result["reset_generated"] = ",".join(fast_forward.get("reset") or [])
            result["merged"] = ",".join(fast_forward.get("merged") or [])
            result["backup"] = str(fast_forward.get("backup") or "")
        return result

    return _mutate_sessions(update)

def session_for_agent_task(
    data: dict, task_id: str, *, host: str = "", repo_id: str = ""
) -> tuple[str, dict] | None:
    """Resolve a host-scoped task without borrowing a sibling's session.

    Repository identity owns the workspace independently of mutable task titles.
    See docs/plans/codex-session-runtime-isolation/plan.yml.
    """
    if not re.fullmatch(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", task_id):
        raise ValueError("Invalid agent task ID")
    host = host or socket.gethostname()
    matches = [
        (sid, info) for sid, info in data.get("sessions", {}).items()
        if info.get("agent_task_id") == task_id
        and info.get("agent_host") == host
        and (not repo_id or _session_repo_id(info) == repo_id)
    ]
    if len(matches) > 1:
        raise RuntimeError("Agent task matches multiple repository sessions; use an explicit session")
    return matches[0] if matches else None


def bind_agent_task_session(
    session_id: str, task_id: str, *, expected_worktree: str,
    previous_owner_stopped: bool,
) -> dict:
    """Adopt reviewed stopped work without changing its files or historic lineage.

    The caller explicitly attests the previous owner stopped; process discovery
    alone cannot establish ownership across remote hosts. A conflicting agent
    binding is never stolen, even when this attestation is supplied.
    """
    if not previous_owner_stopped:
        raise ValueError("Explicit confirmation that the previous owner stopped is required")
    expected = Path(expected_worktree).resolve()
    if not expected.is_dir():
        raise ValueError("Expected worktree does not exist")
    host = socket.gethostname()

    def bind(data: dict) -> dict:
        sid = _resolve_session_id(data, session_id=session_id)
        record = data["sessions"][sid]
        current = session_for_agent_task(data, task_id, host=host, repo_id=_session_repo_id(record))
        if current and current[0] != sid:
            raise RuntimeError("Agent task already owns another repository session")
        if record.get("agent_task_id") and (
            record["agent_task_id"] != task_id or record.get("agent_host") != host
        ):
            raise RuntimeError("Session is already bound to another agent task")
        metadata = record.get("worktree") or {}
        if not metadata.get("path") or Path(metadata["path"]).resolve() != expected:
            raise RuntimeError("Expected worktree does not match preserved session")
        record.update(agent_task_id=task_id, agent_host=host, execution_owner_tool="claude-code")
        record.setdefault("agent_adopted_at", _now_iso())
        return {"session_id": sid, "agent_task_id": task_id, "host": host, "worktree": str(expected)}

    return _mutate_sessions(bind)


def release_archived_agent_bindings(chat_ids: set[str]) -> list[str]:
    """Release stopped, archived owners on this host while preserving their worktrees."""
    host = socket.gethostname()

    def release(data: dict) -> list[str]:
        released = []
        for sid, record in data.get("sessions", {}).items():
            if record.get("agent_host") != host or record.get("agent_task_id") not in chat_ids:
                continue
            record["archived_agent_task_id"] = record["agent_task_id"]
            record["agent_task_id"] = None
            record["agent_host"] = None
            released.append(sid)
        return released

    return _mutate_sessions(release)


def _session_zellij_owner(agent_task: str | None) -> str | None:
    """A shared task host is not a task-owned terminal."""
    return None if agent_task else os.environ.get("ZELLIJ_SESSION_NAME")


def _agent_task_identity() -> str:
    """Return the owning agent conversation (Claude Code session, or legacy Codex thread)."""
    # Same precedence as scripts/agent_identity.py; inlined so sessions.py stays
    # importable when copied without its sibling modules.
    for name in ("CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "CODEX_SESSION_ID"):
        value = os.environ.get(name, "").strip()
        if value:
            return value
    return ""


def register_session_record(session_record: dict) -> tuple[str, list[str], list[str], dict, bool]:
    """Atomically register a workspace, reusing an existing agent task binding."""
    def register(data):
        task = session_record.get("agent_task_id")
        if task:
            existing = session_for_agent_task(data, task, host=session_record["agent_host"],
                                         repo_id=str(session_record.get("repo_id") or ""))
            if existing:
                existing[1]["last_active"] = _now_iso()
                return existing[0], [], [], data, False
        for _ in range(10):
            sid = secrets.token_hex(2)
            if sid not in data.get("sessions", {}):
                data.setdefault("sessions", {})[sid] = dict(session_record)
                return sid, [], [], data, True
        raise RuntimeError("Could not generate a unique session ID")
    return _mutate_sessions(register)


def _refuse_new_session_when_host_overloaded() -> None:
    """New task sessions wait while the shared dev host is overloaded.

    Reusing an existing binding is allowed so in-flight work can finish; the
    thresholds and logged override live in scripts/host_load_guard.py.
    """
    try:
        from scripts import host_load_guard
    except ModuleNotFoundError:
        import host_load_guard

    message = host_load_guard.gate("starting a new task session")
    if message:
        print(message + " Override (logged): OPENMATES_IGNORE_HOST_LOAD=1.", file=sys.stderr)
        raise SystemExit(host_load_guard.EXIT_OVERLOADED)


STALE_BINDING_MAX_BEHIND = 50


def _worktree_commits_behind_dev(path: Path) -> int:
    """Commits the worktree HEAD is behind origin/dev (0 when unknown)."""
    result = subprocess.run(
        ["git", "rev-list", "--count", "HEAD..origin/dev"],
        cwd=str(path), capture_output=True, text=True, timeout=60,
    )
    try:
        return int(result.stdout.strip()) if result.returncode == 0 else 0
    except ValueError:
        return 0


def _binding_problem(record: dict, behind_fn=_worktree_commits_behind_dev) -> str:
    """Return why an existing agent binding is unusable, or "" when reusable.

    Sub-agents share the parent's conversation id, so a silently reused stale
    binding hands them a workspace nobody can deploy from.
    """
    metadata = record.get("worktree")
    if not isinstance(metadata, dict) or not metadata.get("path"):
        return ""  # not worktree-backed: nothing to validate
    path = Path(str(metadata["path"]))
    if not path.is_dir():
        return f"its worktree {path} no longer exists"
    behind = behind_fn(path)
    if behind > STALE_BINDING_MAX_BEHIND:
        return f"its worktree {path} is {behind} commits behind origin/dev (limit {STALE_BINDING_MAX_BEHIND})"
    return ""


def _requested_change_scope() -> str:
    """Scope from OPENMATES_CHANGE_SCOPE (set by claude_dispatch for AI test-user chats)."""
    try:
        from scripts import change_scope
    except ModuleNotFoundError:
        import change_scope
    value = os.environ.get("OPENMATES_CHANGE_SCOPE", "").strip()
    if value and value not in change_scope.VALID_SCOPES:
        print(f"ERROR: unknown OPENMATES_CHANGE_SCOPE {value!r}", file=sys.stderr)
        raise SystemExit(2)
    return value


def cmd_start(args: argparse.Namespace) -> None:
    """Bind a task to its workspace and emit a compact receipt."""
    repo = _repo_metadata(_resolve_repo_id(getattr(args, "repo", None)))
    _validate_session_repo(repo)
    mode = args.mode
    tags = [tag.strip() for tag in (getattr(args, "tags", "") or "").split(",") if tag.strip()]
    tags = tags or _infer_tags(args.task or "")
    task_id = _agent_task_identity()
    data = _load_sessions()
    existing = session_for_agent_task(data, task_id, repo_id=repo["repo_id"]) if task_id else None
    if not task_id:
        try:
            sid = _resolve_session_id(data)
            existing = (sid, data["sessions"][sid])
        except RuntimeError:
            pass
    force_new = bool(getattr(args, "new", False))
    ended = (data.get("ended_agent_tasks") or {}).get(task_id) if task_id else None
    if existing and force_new:
        stale_sid = existing[0]

        def detach(state):
            state["sessions"][stale_sid]["agent_task_id"] = None
        _mutate_sessions(detach)
        existing = None
    elif existing and not getattr(args, "skip_binding_guard", False):
        # Read-only/maintenance callers (debug-vercel, verification handoff)
        # set skip_binding_guard: only write-workspace starts must be fresh.
        problem = _binding_problem(existing[1])
        if problem:
            print(
                f"ERROR: this conversation is bound to session {existing[0]} but {problem}. "
                "Refusing to reuse it. Sub-agents: cd into your pre-created session worktree "
                "and pass --session <id>. Parent: run `sessions.py start --new ...` for a "
                "fresh workspace (the old binding is detached, not deleted).",
                file=sys.stderr,
            )
            raise SystemExit(2)
    if not existing and ended and not force_new:
        print(
            f"ERROR: session {ended.get('session')} of this conversation was ended at "
            f"{ended.get('ended_at')}; refusing to silently create a replacement. "
            "Pass --new to start a fresh workspace deliberately.",
            file=sys.stderr,
        )
        raise SystemExit(2)
    if existing:
        sid, record = existing
        def refresh(state):
            current = state["sessions"][sid]
            current.update(last_active=_now_iso(), mode=mode, tags=tags)
            if _requested_change_scope():
                current["change_scope"] = _requested_change_scope()  # never removed once set
            if getattr(args, "require_proof_video", False):
                current["proof_video_required"] = True
            if args.task:
                current["task"] = args.task
        _mutate_sessions(refresh)
        created = False
    else:
        _refuse_new_session_when_host_overloaded()
        record = {**repo, "task": args.task or "(pending)", "mode": mode, "tags": tags,
                  "started": _now_iso(), "last_active": _now_iso(), "modified_files": [],
                  "writing": None, "task_id": None,
                  "proof_video_required": bool(getattr(args, "require_proof_video", False)),
                  "zellij_session": _session_zellij_owner(task_id),
                  "agent_task_id": task_id or None,
                  "agent_host": socket.gethostname() if task_id else None,
                  "binding_mode": "legacy_grandfathered", "auto_integration_policy": "disabled"}
        if _requested_change_scope():
            record["change_scope"] = _requested_change_scope()
        sid, _, _, _, created = register_session_record(record)
        if ended:
            _mutate_sessions(lambda st: (st.get("ended_agent_tasks") or {}).pop(task_id, None))
    if mode != "question" and repo["repo_kind"] == "control_plane":
        ensure_session_worktree(sid)
    data = _load_sessions()
    record = data["sessions"][sid]
    if getattr(args, "json", False):
        print(json.dumps({"session_id": sid, "created": created,
                          "workspace": str(_session_checkout_root(record)),
                          "task": record.get("task", "")}))
        return
    print(f"Session {sid} ({'created' if created else 'reused'})")
    print(f"Workspace: {_session_checkout_root(record)}")
    print(f"Task: {str(record.get('task', ''))[:320]}")
    if getattr(args, "full", False):
        print(f"Tags: {', '.join(tags) or 'none'}")
        print(f"Base: {(record.get('worktree') or {}).get('base_commit', '')}")
        print("Read task-specific guidance under .claude/rules and docs/contributing.")


def cmd_end(args: argparse.Namespace) -> None:
    """End a session and clean up."""
    data = _load_sessions()
    sid = args.session

    session = data.get("sessions", {}).get(sid)
    if not session:
        print(f"Warning: Session {sid} not found in sessions.json")
        # Still do cleanup
        _prune_stale(data)
        _save_sessions(data)
        return

    modified = session.get("modified_files", [])
    ended_task = session.get("agent_task_id")

    # Check for uncommitted modified files — BLOCK unless --force
    if modified:
        dirty_files = _get_dirty_files(checkout_root=_session_checkout_root(session))
        uncommitted = [f for f in modified if f in dirty_files]
        if uncommitted:
            force = getattr(args, "force", False)
            if not force:
                print("ERROR: Cannot end session — uncommitted tracked files:")
                for f in uncommitted:
                    print(f"  - {f}")
                print()
                print("Deploy first, then end:")
                print("  python3 scripts/sessions.py deploy-docs")
                print(f"  python3 scripts/sessions.py deploy --session {sid} --title \"type: description\" --message \"body\" --end")
                print()
                print("Or force-end (skips deploy, loses tracking):")
                print(f"  python3 scripts/sessions.py end --session {sid} --force")
                sys.exit(1)
            else:
                print("== WARNING: Force-ending session with uncommitted tracked files ==")
                for f in uncommitted:
                    print(f"  - {f}")
                print()

    # Check related architecture docs
    if modified:
        related = _find_related_docs(modified) if _session_is_control_plane_repo(session) else []
        if related:
            print("== ARCHITECTURE DOCS TO VERIFY ==")
            print(
                "You modified files related to these docs — "
                "verify they are still accurate:"
            )
            for doc in related:
                print(f"  - docs/architecture/{doc}")
            print()

    if not getattr(args, "force", False) and _session_is_control_plane_repo(session):
        _enforce_visual_smoke_end_gate(
            sid,
            session,
            modified,
            skip_reason=getattr(args, "skip_visual_smoke_reason", None),
        )
        _enforce_proof_video_end_gate(sid, session, modified)

    worktree_backed = isinstance(session.get("worktree"), dict)
    if worktree_backed:
        try:
            finalize_session_worktree(sid, force=getattr(args, "force", False))
        except RuntimeError as exc:
            print(f"ERROR: Cannot end session — {exc}", file=sys.stderr)
            print("Deploy all residual worktree changes or let 48-hour reconciliation classify the stale work.", file=sys.stderr)
            sys.exit(1)

    # ── Zellij cleanup ───────────────────────────────────────────────────
    # NEVER kill the zellij session the current process is attached to —
    # that would destroy the user's own terminal. Only kill spawned sub-sessions.
    # Never close a shared agent host; only a recorded task-owned terminal may end.
    candidate_zellij_name = session.get("zellij_session")
    # Historical shared-host metadata is read only to prevent accidentally closing it.
    zellij_name = None if (
        session.get("agent_task_id") or candidate_zellij_name == "code"
    ) else candidate_zellij_name
    if zellij_name:
        current_zellij = os.environ.get("ZELLIJ_SESSION_NAME")
        if current_zellij == zellij_name:
            print(f"  Zellij: keeping session '{zellij_name}' alive (this terminal is attached to it)")
        else:
            try:
                from _zellij_utils import kill_session
                kill_session(zellij_name)
                print(f"  Zellij: session '{zellij_name}' killed")
            except Exception:
                pass

    if not worktree_backed:
        def remove_plain(current: dict) -> None:
            current.setdefault("sessions", {}).pop(sid, None)
            _prune_stale(current)
            _prune_checkpoint_lock_files(current)
        _mutate_sessions(remove_plain)

    if ended_task:
        def mark_ended(state):
            state.setdefault("ended_agent_tasks", {})[ended_task] = {
                "session": sid, "ended_at": _now_iso()}
        _mutate_sessions(mark_ended)
    print(f"Session {sid} ended and removed from sessions.json.")


def cmd_visual_smoke(args: argparse.Namespace) -> None:
    """Record deployed UI visual-smoke evidence for a session."""
    data = _load_sessions()
    sid = args.session
    session = data.get("sessions", {}).get(sid)
    if not session:
        print(f"Error: Session {sid} not found.", file=sys.stderr)
        sys.exit(1)

    status = args.result
    summary = (args.summary or "").strip()
    if status in {"passed", "failed", "blocked"} and not summary:
        print("Error: --summary is required for visual smoke records.", file=sys.stderr)
        sys.exit(1)
    if status == "passed":
        if not args.url:
            print("Error: --url is required when --result passed.", file=sys.stderr)
            sys.exit(1)
        if not (args.run_id or args.screenshot):
            print("Error: --run-id or --screenshot is required when --result passed.", file=sys.stderr)
            sys.exit(1)
        viewports = _normalize_visual_smoke_viewports(args.viewport or [])
        missing = sorted(VISUAL_SMOKE_REQUIRED_VIEWPORTS - viewports)
        if missing:
            print(
                "Error: --viewport laptop and --viewport mobile are required when --result passed.",
                file=sys.stderr,
            )
            print(f"Missing viewport(s): {', '.join(missing)}", file=sys.stderr)
            sys.exit(1)
        if not _visual_smoke_summary_has_review(summary):
            print(
                "Error: passed visual smoke summary must mention screenshot review, Defects:, and Accepted differences:.",
                file=sys.stderr,
            )
            sys.exit(1)
    if status == "skipped" and not (args.reason or summary):
        print("Error: --reason or --summary is required when --result skipped.", file=sys.stderr)
        sys.exit(1)

    commit = args.commit or _current_head()
    method = args.method or "playwright"
    record = {
        "status": status,
        "method": method,
        "urls": args.url or [],
        "viewports": sorted(_normalize_visual_smoke_viewports(args.viewport or [])),
        "run_id": args.run_id or "",
        "screenshots": args.screenshot or [],
        "summary": summary or args.reason,
        "reason": args.reason or "",
        "subject_commit": commit,
        "timestamp": _now_iso(),
    }
    if status == "passed":
        problems = _visual_smoke_pass_record_problems(record)
        if problems:
            print("Error: visual smoke evidence cannot be recorded as passed:", file=sys.stderr)
            for problem in problems:
                print(f"  - {problem}", file=sys.stderr)
            sys.exit(1)
    session.setdefault("visual_smoke", []).append(record)
    _save_sessions(data)

    print("UI visual smoke recorded:")
    print(f"  session: {sid}")
    print(f"  result: {status}")
    print(f"  method: {method}")
    if commit:
        print(f"  commit: {commit[:9]}")
    for url in record["urls"]:
        print(f"  url: {url}")


def _command_invokes_openmates_cli(argv: list[str]) -> bool:
    """Return true only when a proof command visibly executes OpenMates CLI."""

    tokens = [str(token) for token in argv if str(token).strip()]
    if not tokens:
        return False
    executable = Path(tokens[0]).name
    if executable in OPENMATES_CLI_PROOF_EXECUTABLES:
        return True
    token_names = {Path(token).name for token in tokens}
    if token_names & OPENMATES_CLI_PROOF_EXECUTABLES:
        return True
    joined = " ".join(tokens)
    if any(marker in joined for marker in OPENMATES_CLI_PROOF_SOURCE_MARKERS):
        return any(name in {"cli.ts", "cli.js", "openmates", "openmates-cli"} for name in token_names)
    return False


def _publish_proof_media(run_dir: Path, manifest: dict[str, Any]) -> dict[str, Any]:
    """Upload reviewed proof media for final agent response embedding."""
    from spec_demo import require_review_receipt_integrity, resolve_run_artifact_path

    privacy_status = manifest.get("privacy", {}).get("status")
    if privacy_status not in PROOF_VIDEO_PRIVACY_ACCEPTED_STATUSES or manifest.get("review", {}).get("status") != "passed":
        raise RuntimeError("agent response-media publication requires finalized proof privacy state and frame review")
    try:
        require_review_receipt_integrity(run_dir, manifest)
    except Exception as exc:
        raise RuntimeError(str(exc)) from exc
    audio_status = manifest.get("narration_audio", {}).get("status")
    if audio_status not in {"passed", "not_required"}:
        raise RuntimeError("agent response-media publication requires passed or intentionally disabled narration audio")
    if audio_status == "passed" and manifest.get("video_metadata", {}).get("has_audio") is not True:
        raise RuntimeError("agent response-media publication requires the requested narration audio track")

    video_path = resolve_run_artifact_path(run_dir, str(manifest.get("video_path") or ""))
    if not video_path.is_file():
        raise RuntimeError("Reviewed proof video does not exist")

    alt = f"OpenMates proof video {manifest.get('spec_id', 'session-proof')}"
    command = [
        sys.executable,
        str(PROJECT_ROOT / "scripts" / "response_media.py"),
        str(video_path),
    ]
    caption_artifact = manifest.get("caption_artifact") if isinstance(manifest.get("caption_artifact"), dict) else {}
    captions_value = str(caption_artifact.get("path") or "")
    if captions_value:
        captions_path = resolve_run_artifact_path(run_dir, captions_value)
        command.extend([
            "--captions",
            str(captions_path),
            "--captions-language",
            str(caption_artifact.get("language") or "und"),
            "--captions-label",
            str(caption_artifact.get("label") or "Captions"),
        ])
    command.extend(["--alt", alt, "--output", "json"])
    upload = subprocess.run(command, cwd=PROJECT_ROOT, check=False, capture_output=True, text=True)
    if upload.returncode != 0:
        raise RuntimeError(upload.stderr.strip() or upload.stdout.strip() or "response-media upload failed")
    try:
        result = json.loads(upload.stdout)
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"response-media upload returned invalid JSON: {exc}") from exc
    snippets = result.get("snippets") if isinstance(result, dict) else None
    if not isinstance(snippets, dict) or not snippets.get("html"):
        raise RuntimeError("response-media upload did not return an embeddable HTML snippet")
    snippet_html = str(snippets.get("html", ""))
    returned_video_url = str(result.get("url") or "")
    if (
        result.get("sha256") != (manifest.get("video_metadata") or {}).get("sha256")
        or not returned_video_url
        or html.escape(returned_video_url, quote=True) not in snippet_html
    ):
        raise RuntimeError("response-media upload did not return the reviewed video source")
    if int(manifest.get("schema_version") or 1) >= 2:
        returned_captions = result.get("captions") if isinstance(result.get("captions"), dict) else {}
        expected_caption_hash = str(caption_artifact.get("sha256") or "")
        returned_caption_url = str(returned_captions.get("url") or "")
        if (
            returned_captions.get("sha256") != expected_caption_hash
            or not returned_caption_url
            or html.escape(returned_caption_url, quote=True) not in snippet_html
            or "<track kind=\"captions\"" not in snippet_html
        ):
            raise RuntimeError("response-media upload did not return the reviewed caption track")

    publication = manifest.setdefault("publication", {})
    if not isinstance(publication, dict):
        raise RuntimeError("Manifest publication record must be a mapping")
    publication.update(
        {
            "status": "delivered",
            "delivery_kind": "response_media",
            "delivered_at": _now_iso(),
            "expires_in": result.get("expires_in"),
            "s3_key": result.get("key"),
            "snippet_html": snippets.get("html"),
            "snippet_markdown": snippets.get("markdown"),
            "url": result.get("url"),
            "captions": result.get("captions", {}),
        }
    )
    publication.pop("failure_reason", None)
    publication.pop("next_retry_at", None)
    (run_dir / "publication.json").write_text(
        json.dumps(publication, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    (run_dir / "manifest.json").write_text(
        json.dumps(manifest, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    return manifest


def _proof_video_blocker_media_record(run_dir: Path, manifest: dict[str, Any]) -> dict[str, Any]:
    """Return response-ready media metadata when a proof-video record is blocked."""

    try:
        from scripts.proof_video_workflow import proof_blocker_media
    except ModuleNotFoundError:
        from proof_video_workflow import proof_blocker_media

    review = manifest.get("review") if isinstance(manifest.get("review"), dict) else {}
    review_status = str(review.get("status") or "pending")
    return proof_blocker_media(run_dir, manifest, review_status)


def cmd_proof_video(args: argparse.Namespace) -> None:
    """Produce, review, or publish narrated CLI and Playwright proof videos."""
    from spec_demo import (
        DemonstrationError,
        produce_cli_demonstration,
        produce_playwright_demonstration,
    )
    data = _load_sessions()
    session = data.get("sessions", {}).get(args.session)
    if session is None:
        raise DemonstrationError(f"Session {args.session} not found")
    if args.proof_action == "produce":
        command_argv = args.argv[1:] if args.argv and args.argv[0] == "--" else args.argv
        if not command_argv:
            raise DemonstrationError("proof-video produce requires an explicit command after --")
        if not _command_invokes_openmates_cli(command_argv):
            raise DemonstrationError(
                "CLI proof videos are only allowed when the command visibly executes the OpenMates CLI. "
                "Use deployed Playwright, Apple, or ordinary test evidence for generic scripts and smoke helpers."
            )
        run_dir = args.run_dir or (
            PROJECT_ROOT / "test-results" / "proof-videos" / args.session / datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        )
        subject_commit = args.subject_commit or _current_git_sha(Path.cwd())
        result = produce_cli_demonstration(
            run_dir=run_dir,
            argv=command_argv,
            spec_id=args.proof_id,
            subject_commit=subject_commit,
            run_id=args.run_id or f"proof-{args.session}-{int(time.time())}",
            target_environment=args.target_environment,
            test_account_provenance=args.test_account_provenance,
            narration_id=args.narration_id,
            caption_text=args.caption,
            expected_proof=args.expected_proof,
            acceptance_criteria=args.acceptance_criterion,
            narration_audio_path=args.audio_path,
            narration_audio_provider=args.audio_provider,
            narration_audio_model=args.audio_model,
            narration_audio_voice=args.audio_voice,
            narration_audio_reused_from=args.audio_reused_from,
            timeout_seconds=getattr(args, "timeout_seconds", 120.0),
        )
        record = _upsert_proof_video_record(session, run_dir, result)
        _save_sessions(data)
        print(json.dumps({"status": "review_ready", "run_dir": str(run_dir), "privacy": result["privacy"]}, sort_keys=True))
        if record.get("problems"):
            print(json.dumps({"proof_video_pending": record["problems"]}, sort_keys=True))
        return
    if args.proof_action == "produce-playwright":
        try:
            from scripts.proof_video_workflow import (
                WorkflowError,
                approved_render_claims,
                bound_browser_tutorial_plan,
                record_contract_authorization,
                require_recorded_approval,
                resolve_deployed_run,
            )
        except ModuleNotFoundError:
            from proof_video_workflow import (
                WorkflowError,
                approved_render_claims,
                bound_browser_tutorial_plan,
                record_contract_authorization,
                require_recorded_approval,
                resolve_deployed_run,
            )
        try:
            record_contract_authorization(
                session_id=args.session,
                spec_name=args.spec_name,
                contract_path=args.contract_path,
            )
            approved_contract = require_recorded_approval(session_id=args.session, spec_name=args.spec_name, contract_path=args.contract_path)
            approved_claims = approved_render_claims(approved_contract, device_profile=args.device_profile)
            deployed_run = resolve_deployed_run(
                subject_commit=args.subject_commit,
                spec_name=args.spec_name,
                run_id=args.run_id,
                source_video=args.source_video,
            )
        except WorkflowError as exc:
            raise DemonstrationError(str(exc)) from exc
        persisted_artifact = str(deployed_run.get("artifact_path") or "")
        if not persisted_artifact or Path(persisted_artifact).resolve() != args.source_video.resolve():
            raise DemonstrationError("Playwright source video does not match the persisted deployed run artifact")
        run_dir = args.run_dir or (
            PROJECT_ROOT / "test-results" / "proof-videos" / args.session / datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        )
        source = {
            "source": str(deployed_run.get("source") or "scripts_tests"),
            "status": "passed",
            "command_or_spec": args.spec_name,
            "target": str(deployed_run.get("target") or args.target_environment),
            "deployment_reference": str(deployed_run.get("deployment_reference") or args.subject_commit),
            "run_id": args.run_id,
            "subject_commit": args.subject_commit,
            "artifact_path": str(args.source_video),
            "artifact_sha256": str(deployed_run.get("artifact_sha256") or ""),
            "test_account_provenance": args.test_account_provenance,
        }
        for timestamp_field in ("action_timestamps", "state_change_timestamps"):
            timestamps = deployed_run.get(timestamp_field)
            if isinstance(timestamps, list):
                source[timestamp_field] = timestamps
        state_change_timestamps_by_id = deployed_run.get("state_change_timestamps_by_id")
        if isinstance(state_change_timestamps_by_id, dict):
            source["state_change_timestamps_by_id"] = state_change_timestamps_by_id
        source_end_timestamp_seconds = getattr(args, "source_end_timestamp_seconds", None)
        if source_end_timestamp_seconds is None:
            source_end_timestamp_seconds = deployed_run.get("source_end_timestamp_seconds")
        if source_end_timestamp_seconds is not None:
            source["source_end_timestamp_seconds"] = float(source_end_timestamp_seconds)
        try:
            browser_tutorial_plan = bound_browser_tutorial_plan(
                deployed_run, source_video=args.source_video,
                device_profile=args.device_profile, approved_claims=approved_claims,
                narration_id=args.narration_id,
            )
        except WorkflowError as exc:
            raise DemonstrationError(str(exc)) from exc
        result = produce_playwright_demonstration(
            run_dir=run_dir,
            source_video=args.source_video,
            source=source,
            spec_id=args.proof_id,
            subject_commit=args.subject_commit,
            narration_id=args.narration_id,
            caption_text=approved_claims["caption_text"],
            expected_proof=approved_claims["expected_proof"],
            acceptance_criteria=approved_claims["acceptance_criteria"],
            proof_assertions=approved_claims["assertions"],
            proof_contract_hash=approved_claims["contract_hash"],
            proof_group_id="sha256:"
            + hashlib.sha256(
                f"{args.spec_name}\0{approved_claims['contract_hash']}".encode("utf-8")
            ).hexdigest(),
            narration_audio_path=args.audio_path,
            narration_audio_provider=args.audio_provider,
            narration_audio_model=args.audio_model,
            narration_audio_voice=args.audio_voice,
            narration_audio_reused_from=args.audio_reused_from,
            device_profile_name=args.device_profile,
            playback_rate=args.playback_rate,
            hold_last_frame_seconds=args.hold_last_frame_seconds,
            ready_timestamp_seconds=getattr(args, "ready_timestamp_seconds", None),
            demo_audio_path=args.demo_audio_path,
            browser_tutorial_plan=browser_tutorial_plan,
        )
        record = _upsert_proof_video_record(session, run_dir, result)
        _save_sessions(data)
        print(json.dumps({"status": "review_ready", "run_dir": str(run_dir), "privacy": result["privacy"]}, sort_keys=True))
        if record.get("problems"):
            print(json.dumps({"proof_video_pending": record["problems"]}, sort_keys=True))
        return
    run_dir = args.run_dir
    manifest = json.loads((run_dir / "manifest.json").read_text(encoding="utf-8"))
    try:
        result = _publish_proof_media(run_dir, manifest)
    except RuntimeError as exc:
        raise DemonstrationError(str(exc)) from exc
    _upsert_proof_video_record(session, run_dir, result)
    _save_sessions(data)
    publication = result["publication"]
    print(
        json.dumps(
            {
                "status": publication["status"],
                "delivery_kind": publication.get("delivery_kind"),
                "run_dir": str(run_dir),
                "snippet_html": publication.get("snippet_html"),
                "snippet_markdown": publication.get("snippet_markdown"),
            },
            sort_keys=True,
        )
    )


























def cmd_status(args: argparse.Namespace) -> None:
    """Read scoped durable coordination without pruning or writing shared state."""
    data = _load_sessions()
    sessions = data.get("sessions", {})
    if not getattr(args, "all", False):
        try:
            sid = _resolve_session_id(data, session_id=getattr(args, "session", "") or "")
        except RuntimeError as exc:
            print(str(exc) + "; use status --all for inventory", file=sys.stderr)
            raise SystemExit(1)
        sessions = {sid: sessions[sid]}
    locks = {key: value for key, value in data.get("locks", {}).items()
             if value.get("status") == "IN_PROGRESS"}
    leases = {key: value for key, value in data.get("edit_leases", {}).items()
              if value.get("session_id") in sessions}
    if getattr(args, "json", False):
        print(json.dumps({"sessions": sessions, "locks": locks, "edit_leases": leases}))
        return
    for sid, info in sorted(sessions.items()):
        worktree = info.get("worktree") or {}
        print(f"{sid} {worktree.get('status', info.get('mode', 'active'))}: {str(info.get('task', ''))[:320]}")
        print(f"  workspace: {_session_checkout_root(info)}")
        print(f"  tracked: {len(info.get('modified_files', []))}; writing: {info.get('writing') or 'none'}")
    for key, value in locks.items():
        print(f"lock {key}: {value.get('claimed_by', '?')}")
    for key, value in leases.items():
        print(f"lease {key}: {value.get('session_id', '?')}")


def _product_runtime_diagnostics(checkout: Path = PRODUCT_RUNTIME_CHECKOUT) -> dict[str, Any]:
    """Classify managed-runtime dirtiness without mutating the checkout."""
    if not (checkout / ".git").exists():
        return {"exists": False, "dirty_files": [], "generated_only": False}
    dirty_files = sorted(_get_dirty_files(checkout_root=checkout))
    return {
        "exists": True,
        "dirty_files": dirty_files,
        "generated_only": bool(dirty_files) and set(dirty_files) <= PRODUCT_RUNTIME_GENERATED_PATHS,
    }


def cmd_doctor(args: argparse.Namespace) -> None:
    """Diagnose deploy blockers without mutating git state."""
    data = _load_sessions()
    _prune_stale(data)
    _prune_stale_locks(data)

    sessions = data.get("sessions", {})
    session_id = getattr(args, "session", None) or ""
    focus_session = sessions.get(session_id) if session_id else None
    checkout_root = _session_checkout_root(focus_session)
    dirty_files = sorted(_get_dirty_files(checkout_root=checkout_root))
    staged_files = sorted(_get_staged_files(checkout_root=checkout_root))
    git_summary = _get_git_status_summary(checkout_root=checkout_root)

    tracked_by_file: dict[str, list[str]] = {}
    for sid, info in sessions.items():
        for path in info.get("modified_files", []):
            tracked_by_file.setdefault(path, []).append(sid)

    print("== SESSION DOCTOR ==")
    print(f"Branch: {git_summary.get('branch', 'unknown')} ({git_summary.get('tracking') or 'no upstream status'})")
    print(f"Active sessions: {len(sessions)}")
    if session_id:
        if session_id not in sessions:
            print(f"Session: {session_id} (not found)")
        else:
            print(f"Session: {session_id} — {sessions[session_id].get('task', '?')}")
            worktree_warnings = _session_worktree_warnings(session_id, sessions[session_id])
            if worktree_warnings:
                print("Worktree warnings:")
                for warning in worktree_warnings:
                    print(f"  - {warning}")
                print()
    print()

    locks = data.get("locks", {})
    active_locks = [(name, lock) for name, lock in locks.items() if lock.get("status") == "IN_PROGRESS"]
    if active_locks:
        print("Active locks:")
        for name, lock in active_locks:
            state = "active" if _is_lock_active(lock, name) else "stale"
            commit = str(lock.get("commit_sha") or "")[:9]
            commit_text = f", commit {commit}" if commit else ""
            print(
                f"  - {name}: {state}, held by {lock.get('claimed_by', '?')}"
                f"{commit_text}, phase {lock.get('phase', '?')}"
            )
        print()

    if staged_files:
        print(f"Staged files ({len(staged_files)}):")
        for path in staged_files:
            owners = tracked_by_file.get(path, [])
            owner_text = f" [tracked by: {', '.join(owners)}]" if owners else " [not tracked by a session]"
            print(f"  - {path}{owner_text}")
        print()

    if dirty_files:
        print(f"Dirty files ({len(dirty_files)}):")
        for path in dirty_files:
            owners = tracked_by_file.get(path, [])
            if session_id:
                if session_id in owners:
                    state = "tracked by this session"
                elif owners:
                    state = f"tracked by other session(s): {', '.join(owners)}"
                else:
                    state = "not tracked by any session"
            else:
                state = f"tracked by: {', '.join(owners)}" if owners else "not tracked by any session"
            print(f"  - {path} [{state}]")
        print()
    else:
        print("Dirty files: none")
        print()

    runtime_diagnostics = _product_runtime_diagnostics()
    runtime_dirty = runtime_diagnostics["dirty_files"]
    print("Product runtime:")
    print(f"  Path: {PRODUCT_RUNTIME_CHECKOUT}")
    if not runtime_diagnostics["exists"]:
        print("  State: not initialized")
    elif not runtime_dirty:
        print("  State: clean")
    else:
        print(f"  State: dirty ({len(runtime_dirty)} file(s))")
        for path in runtime_dirty:
            print(f"    - {path}")
        if runtime_diagnostics["generated_only"]:
            rendered_paths = " ".join(runtime_dirty)
            print("  Classification: generated nightly storage-audit output")
            print("  Recovery scope: these files are reproducible from retained test artifacts")
            print(
                "  Reviewed recovery: git -C "
                f"{PRODUCT_RUNTIME_CHECKOUT} restore --source=HEAD -- {rendered_paths}"
            )
        else:
            print("  Classification: unrecognized; preserve and review before recovery")
    print()

    print("Suggested next commands:")
    if session_id and session_id in sessions:
        print(f"  python3 scripts/sessions.py prepare-deploy --session {session_id}")
        print(f"  python3 scripts/sessions.py track --session {session_id} --file <path>")
        print(f"  python3 scripts/sessions.py deploy --session {session_id} --title \"type: description\" --message \"...\"")
    else:
        print("  python3 scripts/sessions.py status")
        print("  python3 scripts/sessions.py start --mode <feature|bug|docs|testing> --task \"...\"")
        print("  python3 scripts/sessions.py prepare-deploy --session <id>")
    print("== END SESSION DOCTOR ==")


def cmd_ci_source(args: argparse.Namespace) -> None:
    """Publish this session's reviewed source without deploying shared dev."""
    from ci_source import publication_lock, publish
    from heavy_slot import ci_source_slot

    session = _load_sessions().get("sessions", {}).get(args.session)
    if not session:
        raise RuntimeError("CI source requires an existing session")
    root = _session_checkout_root(session)
    if root == CONTROL_PLANE_ROOT or not is_valid_managed_worktree_path(root):
        raise RuntimeError("CI source publication requires the session's managed worktree")
    os.nice(max(0, 10 - os.nice(0)))
    with publication_lock(CONTROL_PLANE_ROOT, args.session), ci_source_slot():
        tracked = _auto_track_lane_untracked_files(args.session, root, list(session.get("modified_files", [])))
        result = publish(root, args.session, tracked,
                         base=args.base or "", resolved_patch=Path(args.resolved_patch) if args.resolved_patch else None,
                         patch_sha256=args.patch_sha256 or "")
    # Presigned candidate URLs are credentials. The dispatcher reads them from
    # the mode-0600 local manifest; never print them into chat or shell logs.
    print(json.dumps({key: value for key, value in result.items() if key != "patch_url"}, sort_keys=True))


def cmd_ci_adopt(args: argparse.Namespace) -> None:
    """Forward existing worktree dispatchers without replacing their dirty patches."""
    from ci_entrypoint import install, entrypoints

    sessions = _load_sessions().get("sessions", {})
    session = sessions.get(args.session)
    if not session:
        raise RuntimeError("CI adoption requires an existing session")
    root = _session_checkout_root(session)
    if root == CONTROL_PLANE_ROOT or not is_valid_managed_worktree_path(root):
        raise RuntimeError("CI adoption requires the preserved managed worktree")
    for path in entrypoints(root):
        conflict = _manual_write_claim_conflict(path, args.session, sessions)
        if conflict:
            raise RuntimeError(conflict)
    checkpoint = CONTROL_PLANE_ROOT / "logs/ci-coordinator/adoptions" / args.session
    checkpoint.mkdir(parents=True, exist_ok=True)
    # Retain exact preimages before the small forwarder insertion.
    for name in entrypoints(root):
        data = (root / name).read_bytes()
        digest = hashlib.sha256(data).hexdigest()
        backup_name = name.replace("/", "_")
        (checkpoint / f"{backup_name}.{digest}.before").write_bytes(data)
    result = {"session": args.session, "worktree": str(root), "files": install(root)}
    (checkpoint / "checkpoint.json").write_text(json.dumps(result, indent=2))
    print(json.dumps(result, sort_keys=True))


def cmd_update(args: argparse.Namespace) -> None:
    """Update a session's task description."""
    data = _load_sessions()
    sid = args.session

    if sid not in data.get("sessions", {}):
        print(f"Error: Session {sid} not found.", file=sys.stderr)
        sys.exit(1)

    if args.task:
        data["sessions"][sid]["task"] = args.task
    if getattr(args, "require_proof_video", False):
        data["sessions"][sid]["proof_video_required"] = True
    data["sessions"][sid]["last_active"] = _now_iso()
    _save_sessions(data)
    print(f"Session {sid} updated.")


def cmd_claim(args: argparse.Namespace) -> None:
    """Claim a file for writing (prevents concurrent edits)."""
    data = _load_sessions()
    sid = args.session

    if sid not in data.get("sessions", {}):
        print(f"Error: Session {sid} not found.", file=sys.stderr)
        sys.exit(1)

    filepath = _normalize_edit_lease_path(args.file, data["sessions"][sid]) or args.file
    _prune_stale_edit_leases(data)

    stale_claims_cleared = False
    # Check if another session is writing to this file
    for other_sid, other_info in data.get("sessions", {}).items():
        if other_sid == sid:
            continue
        if other_info.get("writing") == filepath:
            last_active = other_info.get("last_active", "")
            if last_active and _minutes_since(last_active) > STALE_LOCK_MINUTES:
                other_info["writing"] = None
                stale_claims_cleared = True
                continue
            print(_format_write_claim_conflict(filepath, other_sid, other_info), file=sys.stderr)
            sys.exit(2)

    for lease_file, lease in data.get("edit_leases", {}).items():
        if lease_file != filepath:
            continue
        if isinstance(lease, dict) and _edit_lease_is_active(lease) and not _lease_owner_matches(lease, session_id=sid):
            print(_format_edit_lease_conflict(filepath, lease, data.get("sessions", {})), file=sys.stderr)
            sys.exit(2)

    if stale_claims_cleared:
        _save_sessions(data)

    # Claim the file
    data["sessions"][sid]["writing"] = filepath
    if filepath not in data["sessions"][sid].get("modified_files", []):
        data["sessions"][sid].setdefault("modified_files", []).append(filepath)
    data["sessions"][sid]["last_active"] = _now_iso()
    _save_sessions(data)
    print(f"Claimed '{filepath}' for writing in session {sid}.")


def cmd_release(args: argparse.Namespace) -> None:
    """Release a file write claim."""
    data = _load_sessions()
    sid = args.session

    if sid not in data.get("sessions", {}):
        print(f"Error: Session {sid} not found.", file=sys.stderr)
        sys.exit(1)

    current_writing = data["sessions"][sid].get("writing")
    if current_writing == args.file or args.file is None:
        data["sessions"][sid]["writing"] = None
        data["sessions"][sid]["last_active"] = _now_iso()
        _save_sessions(data)
        released = current_writing or "(none)"
        print(f"Released write claim on '{released}' in session {sid}.")
    else:
        print(
            f"Warning: Session {sid} is writing '{current_writing}', "
            f"not '{args.file}'. Releasing anyway."
        )
        data["sessions"][sid]["writing"] = None
        _save_sessions(data)


def _resolve_session_from_zellij(sessions: dict) -> Optional[str]:
    """Resolve the current session id from $ZELLIJ_SESSION_NAME.

    Returns:
        The single session id whose `zellij_session` matches the env var.
        None if the env var is unset, no session matches, or more than one
        session matches (caller decides whether to warn or skip).

    Why this exists: the auto-track and pre-edit-guard hooks have no way to
    know *which* Claude Code instance fired them. The previous fallback
    `max(last_active)` was racy across concurrent sessions and caused
    permanent ghost ownership of files in unrelated sessions (chat 7929b948
    incident, OPE-338 follow-up). Each parallel Claude Code instance lives
    in its own Zellij tab (claude1, claude2, ...), and `ZELLIJ_SESSION_NAME`
    is exposed to every child process — including hook scripts. We capture
    it on `cmd_start` and look it up here. Deterministic, no races.
    """
    zellij = os.environ.get("ZELLIJ_SESSION_NAME")
    if not zellij:
        return None
    matches = [
        sid for sid, info in sessions.items()
        if info.get("zellij_session") == zellij
    ]
    if len(matches) == 1:
        return matches[0]
    return None  # 0 matches (no session in this tab) or >1 (ambiguous)


def _resolve_session_identity(sessions: dict) -> Optional[str]:
    """Resolve exact task/workspace identity; retain unique Claude terminal fallback."""
    try:
        return _resolve_session_id({"sessions": sessions})
    except RuntimeError:
        return None if _agent_task_identity() else _resolve_session_from_zellij(sessions)


def cmd_track(args: argparse.Namespace) -> None:
    """Track one or more files as modified by this session (without write lock).

    If --session is omitted, resolves the exact agent chat identity first and
    uses the legacy Zellij identity only when no agent identity is present.
    If no unambiguous match exists, exits silently rather than ghost-attaching a
    file to the wrong session.

    Accepts multiple file paths: --file f1 f2 f3.
    """
    data = _load_sessions()
    sessions = data.get("sessions", {})
    sid = args.session

    if not sid:
        if not sessions:
            return  # No active session — silently ignore
        sid = _resolve_session_identity(sessions)
        if sid is None:
            # Identity unresolved: env var unset, no matching session in this
            # Zellij tab, or ambiguous (multiple sessions sharing one tab).
            # Silently exit. The user can still track explicitly with
            # `track --session <id> --file <path>` if they want to.
            zellij = os.environ.get("ZELLIJ_SESSION_NAME") or "(unset)"
            ambiguous = sum(
                1 for info in sessions.values()
                if info.get("zellij_session") == os.environ.get("ZELLIJ_SESSION_NAME")
            )
            if ambiguous > 1:
                print(
                    f"WARNING: ambiguous Zellij tab '{zellij}' has {ambiguous} "
                    f"sessions.py sessions; refusing to auto-track. "
                    f"Run `sessions.py end <old_id>` to disambiguate.",
                    file=sys.stderr,
                )
            return

    if sid not in sessions:
        print(f"Error: Session {sid} not found.", file=sys.stderr)
        sys.exit(1)

    # Normalise to list (nargs="+" gives a list, but legacy single-string callers
    # might still pass a string via programmatic use)
    filepaths_raw = args.file if isinstance(args.file, list) else [args.file]

    for filepath in filepaths_raw:
        filepath = _relative_repo_path_for_session(filepath, sessions.get(sid))

        # Check for collisions with other sessions
        for other_sid, other_info in sessions.items():
            if other_sid == sid:
                continue
            if _session_repo_id(other_info) != _session_repo_id(sessions.get(sid)):
                continue
            other_files = other_info.get("modified_files", [])
            if filepath in other_files:
                other_task = other_info.get("task", "?")[:60]
                print(
                    f"ADVISORY: File '{filepath}' was also touched by session "
                    f"{other_sid} ('{other_task}'). "
                    "Re-read before editing; this does not reserve the file."
                )

        if filepath not in sessions[sid].get("modified_files", []):
            sessions[sid].setdefault("modified_files", []).append(filepath)
            print(f"Tracked '{filepath}' as modified in session {sid}.")
        else:
            print(f"File '{filepath}' already tracked in session {sid}.")

    if filepaths_raw:
        now = _now_iso()
        sessions[sid]["last_active"] = now
        worktree = sessions[sid].get("worktree")
        if isinstance(worktree, dict):
            worktree["last_active"] = now
        data["sessions"] = sessions
        _save_sessions(data)


def cmd_track_stdin(args: argparse.Namespace) -> None:
    """Track a file from PostToolUse hook (reads JSON from stdin).

    Identity resolution: prefers `--session` if given, otherwise resolves
    via `_resolve_session_from_zellij` (matches the calling Claude Code
    instance's $ZELLIJ_SESSION_NAME against the session record's
    `zellij_session` field). Silent exit on no match — better to under-track
    than to attribute the edit to the wrong session.
    """
    data = _load_sessions()

    sessions = data.get("sessions", {})
    if not sessions:
        return  # No active session, silently exit

    sid = args.session
    if not sid:
        sid = _resolve_session_identity(sessions)
        if sid is None:
            return  # Identity unresolvable; silent exit

    if sid not in sessions:
        return

    # Read tool input from stdin (hook provides JSON)
    try:
        stdin_data = json.load(sys.stdin)
    except (json.JSONDecodeError, EOFError):
        return

    # Extract file path from tool input
    tool_input = stdin_data.get("tool_input", {})
    filepath = tool_input.get("filePath") or tool_input.get("file_path", "")

    if not filepath:
        return

    filepath = _relative_repo_path_for_session(filepath, sessions.get(sid))

    if filepath not in sessions[sid].get("modified_files", []):
        sessions[sid].setdefault("modified_files", []).append(filepath)
    now = _now_iso()
    sessions[sid]["last_active"] = now
    worktree = sessions[sid].get("worktree")
    if isinstance(worktree, dict):
        worktree["last_active"] = now
    _save_sessions(data)


def cmd_lane_open(args: argparse.Namespace) -> None:
    """Let sub-agents of this conversation edit inside one pre-created session.

    Sub-agents share the parent's conversation id, so the edit gate cannot tell
    them apart from the parent. `lane_edit` marks one session worktree as an
    approved parallel lane: the gate admits edits to that worktree only.
    """
    sid = args.session
    sessions = _load_sessions().get("sessions", {})
    if sid not in sessions:
        print(f"Error: Session {sid} not found.", file=sys.stderr)
        sys.exit(1)
    if not (sessions[sid].get("worktree") or {}).get("path"):
        print(f"Error: Session {sid} has no worktree to open as a lane.", file=sys.stderr)
        sys.exit(1)

    def set_flag(state):
        state["sessions"][sid]["lane_edit"] = not args.close

    _mutate_sessions(set_flag)
    print(f"Session {sid} lane edit {'closed' if args.close else 'opened'}.")


def cmd_cleanup_orphans(args: argparse.Namespace) -> None:
    """End half-created sessions that have no worktree, changes or write claim."""
    try:
        from scripts.sessions_orphans import find_orphans, remove_orphans
    except ModuleNotFoundError:
        from sessions_orphans import find_orphans, remove_orphans
    min_age = args.min_age_seconds
    if args.dry_run:
        found = find_orphans(_load_sessions(), session_id=args.session, min_age_seconds=min_age)
        print(f"Orphan sessions (dry run): {', '.join(found) or 'none'}")
        return
    removed = _mutate_sessions(
        lambda state: remove_orphans(state, session_id=args.session, min_age_seconds=min_age)
    )
    print(f"Removed orphan sessions: {', '.join(removed) or 'none'}")


def cmd_untrack(args: argparse.Namespace) -> None:
    """Remove file(s) from a session's modified_files list.

    Two modes:
      --file <path> [<path> ...]
          Remove the listed paths from the named session's modified_files.

      --all-ghosts
          Sweep the named session for files that were almost certainly
          ghost-attached by the legacy `max(last_active)` heuristic — i.e.
          files also tracked by another session whose `zellij_session` we
          recognize. Used as a one-time cleanup after upgrading to the
          Zellij-aware identity resolver. Conservative: only removes paths
          that have a clear "real owner" elsewhere.

    Note: this is the opposite of `track`. The existing `release` command
    operates on the single-file write claim (`writing` field), not on the
    `modified_files` list — different semantics, so we use a different name.
    """
    data = _load_sessions()
    sessions = data.get("sessions", {})
    sid = args.session

    if sid not in sessions:
        print(f"Error: Session {sid} not found.", file=sys.stderr)
        sys.exit(1)

    session = sessions[sid]
    modified = session.get("modified_files", [])

    to_remove: list[str] = []

    if getattr(args, "all_ghosts", False):
        # Build the set of "recognized" sessions: any other session that has
        # a non-None zellij_session. Sessions started before the identity
        # fix have zellij_session=None and are NOT considered authoritative.
        recognized_other_files: dict[str, str] = {}
        for other_sid, other_info in sessions.items():
            if other_sid == sid:
                continue
            if not other_info.get("zellij_session"):
                continue
            for f in other_info.get("modified_files", []):
                # First-write-wins: if multiple sessions own it, just pick one
                # for the report. We only need to know SOME other session
                # recognizes it.
                recognized_other_files.setdefault(f, other_sid)
        for f in list(modified):
            owner = recognized_other_files.get(f)
            if owner:
                to_remove.append(f)
                print(
                    f"Ghost candidate: '{f}' is also tracked by session "
                    f"{owner}; removing from {sid}."
                )
    else:
        if not args.file:
            print(
                "Error: untrack requires --file <path> [<path> ...] or "
                "--all-ghosts.",
                file=sys.stderr,
            )
            sys.exit(2)
        # Normalise like cmd_track does, so user-supplied absolute paths and
        # relative paths both work consistently.
        for raw in args.file:
            filepath = _relative_repo_path_for_session(raw, session)
            if filepath in modified:
                to_remove.append(filepath)
            else:
                print(
                    f"File '{filepath}' is not tracked by session {sid}; "
                    f"nothing to remove."
                )

    if not to_remove:
        print(f"No files removed from session {sid}.")
        return

    session["modified_files"] = [f for f in modified if f not in to_remove]
    session["last_active"] = _now_iso()
    _save_sessions(data)
    print(f"Removed {len(to_remove)} file(s) from session {sid}.")


def cmd_check_write(args: argparse.Namespace) -> None:
    """Check if a file can be written (for PreToolUse hook). Exit 2 to block.

    Accepts file path via:
      --file <path>   (agent plugin passes it directly)
      stdin JSON      (Claude Code hook passes {"tool_input": {"filePath": ...}})
    """
    data = _load_sessions()

    # Prefer --file arg (agent plugin); fall back to stdin JSON (Claude Code hook)
    filepath = getattr(args, "file", None) or ""
    if not filepath:
        try:
            stdin_data = json.load(sys.stdin)
        except (json.JSONDecodeError, EOFError):
            sys.exit(0)  # Can't parse — don't block
        tool_input = stdin_data.get("tool_input", {})
        filepath = tool_input.get("filePath") or tool_input.get("file_path", "")

    if not filepath:
        sys.exit(0)

    filepath = _normalize_edit_lease_path(filepath) or filepath
    _prune_stale_edit_leases(data)

    # Check if another session is writing to this file
    sessions = data.get("sessions", {})
    for sid, info in sessions.items():
        if info.get("writing") == filepath:
            # Check if the owning session is stale
            last_active = info.get("last_active", "")
            if last_active and _minutes_since(last_active) > STALE_LOCK_MINUTES:
                continue  # Stale session — allow write
            print(_format_write_claim_conflict(filepath, sid, info), file=sys.stderr)
            sys.exit(2)  # Exit 2 = blocking error for Claude hooks

    for lease_file, lease in data.get("edit_leases", {}).items():
        if lease_file == filepath and isinstance(lease, dict) and _edit_lease_is_active(lease):
            print(_format_edit_lease_conflict(filepath, lease, sessions), file=sys.stderr)
            sys.exit(2)

    sys.exit(0)  # Allow


def cmd_edit_lease(args: argparse.Namespace) -> None:
    """Acquire or release agent edit leases around one edit tool call."""
    try:
        if args.edit_lease_action == "acquire":
            result = acquire_edit_leases(
                session_id=getattr(args, "session", None) or "",

                files=args.file or [],
            )
            print(json.dumps(result, sort_keys=True))
            return
        if args.edit_lease_action == "release":
            result = release_edit_leases(
                session_id=getattr(args, "session", None) or "",

                files=args.file or None,
            )
            print(json.dumps(result, sort_keys=True))
            return
    except RuntimeError as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(2)
    print("Error: unknown edit-lease action", file=sys.stderr)
    sys.exit(1)






def _continuation_repository_session_id(data: dict, session_reference: str) -> str:
    """Resolve repository identity without consulting retired transcript stores."""
    return session_reference if session_reference in data.get("sessions", {}) else ""
















































def _task_decision_revision(task: dict) -> str:
    """Invalidate decisions on instruction changes, not Activity/status bookkeeping."""
    subject = {
        key: task.get(key) for key in ("title", "description", "latest_instruction")
    }
    return hashlib.sha256(json.dumps(subject, sort_keys=True).encode()).hexdigest()


def _workflow_decision_context(session: dict, task: dict | None) -> list[dict]:
    """Expose only validated scoped decisions for this exact Task version."""
    matching_receipt = workflow_decisions.matching_receipt

    if not task:
        return []
    result = []
    for surface in ("task", "proof"):
        receipt = matching_receipt(
            session.get("decisions", []),
            target=str(task.get("task_id") or ""),
            surface=surface,
            revision=_task_decision_revision(task),
            preserve_stop=True,
        )
        if receipt:
            result.append(
                {
                    key: receipt[key]
                    for key in ("id", "target", "surface", "revision", "decision")
                }
            )
    return result


def cmd_decision(args: argparse.Namespace) -> None:
    """Record a scoped instruction in the owning session and optionally its Plan."""
    make_receipt = workflow_decisions.make_receipt

    data = _load_sessions()
    session_id = _continuation_repository_session_id(data, args.session)
    if not session_id:
        raise RuntimeError("Decision requires an existing owning session")
    session = data["sessions"][session_id]
    source_session = args.source_session or _agent_task_identity()
    if args.provider == "claude" and source_session != os.environ.get("CLAUDE_CODE_SESSION_ID"):
        raise RuntimeError(
            "Claude decision source must match the current CLAUDE_CODE_SESSION_ID"
        )
    if args.provider == "codex" and source_session != os.environ.get("CODEX_THREAD_ID"):
        raise RuntimeError(
            "Codex decision source must match the current CODEX_THREAD_ID"
        )
    source = {"provider": args.provider, "session_id": source_session, "message_id": args.message_id}
    if not source["message_id"]:
        if args.provider != "claude":
            raise RuntimeError("--message-id is required for Codex decision sources")
        source["message_id"] = workflow_decisions.find_user_message_id(source, args.quote)
    receipt = make_receipt(
        target=args.target,
        surface=args.surface,
        revision=args.revision,
        decision=args.decision,
        quote=args.quote,
        source=source,
    )
    plan_path = None
    if args.plan:
        import yaml

        root = Path(session["worktree"]["path"]).resolve()
        plan_path = (root / args.plan).resolve()
        if (
            not plan_path.is_relative_to(root / "docs/plans")
            or plan_path.name != "plan.yml"
        ):
            raise RuntimeError(
                "Decision Plan must be inside the owning worktree docs/plans"
            )
        plan = yaml.safe_load(plan_path.read_text())
        if (
            plan.get("id") != args.target
            or str(plan.get("implementation_state", {}).get("subject_commit") or "")
            != args.revision
        ):
            raise RuntimeError(
                "Decision target and revision must match the current Plan"
            )
        plan.setdefault("decisions", []).append(receipt)
        if args.surface == "proof" and args.decision in {"stop", "waive"}:
            plan.setdefault("demonstration", {}).setdefault("evidence", {}).update(
                status="waived", decision_id=receipt["id"]
            )
        plan_path.write_text(yaml.safe_dump(plan, sort_keys=False))

    def record(current: dict) -> dict:
        owner = current["sessions"][session_id]
        receipts = owner.setdefault("decisions", [])
        if not receipts or receipts[-1].get("id") != receipt["id"]:
            receipts.append(receipt)
        continuation = owner.get("continuation") or {}
        scope = continuation.get("decision_scope") or {}
        if args.decision in {"stop", "waive"} and scope == {
            "target": args.target,
            "surface": args.surface,
            "revision": args.revision,
        }:
            continuation["status"] = "cancelled"
            continuation["decision_id"] = receipt["id"]
        return receipt

    print(json.dumps({"decision": _mutate_sessions(record)}, sort_keys=True))




























def _normalize_lock_type(raw: str) -> str:
    """Normalize short lock type names to full names."""
    mapping = {
        "docker": "docker_rebuild",
        "docker_rebuild": "docker_rebuild",
        "vercel": "vercel_deploy",
        "vercel_deploy": "vercel_deploy",
    }
    normalized = mapping.get(raw.replace("-", "_"))
    if not normalized:
        return raw  # Return as-is; caller will validate
    return normalized


def cmd_lock(args: argparse.Namespace) -> None:
    """Acquire a lock (docker_rebuild or vercel_deploy)."""
    sid = args.session
    lock_type = _normalize_lock_type(args.type)

    if lock_type not in ("docker_rebuild", "vercel_deploy"):
        print(
            f"Error: Unknown lock type '{args.type}'. "
            f"Use 'docker' or 'vercel'.",
            file=sys.stderr,
        )
        sys.exit(1)

    try:
        _acquire_session_lock(lock_type, sid, phase="manual")
    except RuntimeError as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(1)
    print(f"Lock '{lock_type}' acquired by session {sid}.")


def cmd_unlock(args: argparse.Namespace) -> None:
    """Release a lock."""
    lock_type = _normalize_lock_type(args.type)

    if lock_type not in ("docker_rebuild", "vercel_deploy"):
        print(
            f"Error: Unknown lock type '{args.type}'.",
            file=sys.stderr,
        )
        sys.exit(1)

    _release_session_lock(lock_type, released_by=args.session)
    print(f"Lock '{lock_type}' released.")


def _read_env_values(path: Path) -> dict[str, str]:
    """Read runtime selectors without logging or mutating other environment values."""
    if not path.is_file():
        return {}
    values = {}
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip().strip('"').strip("'")
    return values


def _docker_compose_command(*args: str, checkout_root: Path = CONTROL_PLANE_ROOT) -> list[str]:
    compose_file = checkout_root / DOCKER_COMPOSE_FILE.relative_to(CONTROL_PLANE_ROOT)
    compose_override = checkout_root / DOCKER_COMPOSE_OVERRIDE.relative_to(CONTROL_PLANE_ROOT)
    command = [
        "docker",
        "compose",
        "--env-file",
        str(ENV_FILE),
        "-f",
        str(compose_file),
    ]
    if compose_override.is_file():
        command.extend(["-f", str(compose_override)])
    if _PRODUCT_TRANSLATION_SELECTION_ALLOWED.get() and checkout_root.resolve() == PRODUCT_RUNTIME_CHECKOUT.resolve():
        translation_overlay = product_runtime_translations.selected_overlay(
            checkout_root, PRODUCT_RUNTIME_TRANSLATIONS_STORE
        )
        if translation_overlay is not None:
            command.extend(["-f", str(translation_overlay)])
    runtime_env = _read_env_values(ENV_FILE)
    if runtime_env.get("OPENMATES_DEPLOYMENT_MODE") == "official_cloud":
        configured_overlay_path = runtime_env.get("OPENMATES_CLOUD_OVERLAY_PATH")
        overlay_root = Path(configured_overlay_path).expanduser().resolve() if configured_overlay_path else None
        overlay_compose_file = overlay_root / "docker-compose.openmatescloud.yml" if overlay_root else None
        overlay_ready = (
            runtime_env.get("OPENMATES_CLOUD_OVERLAY_ENABLED") == "true"
            and runtime_env.get("OPENMATES_CLOUD_OVERLAY_PACKAGE") == "OpenMatesCloud"
            and overlay_compose_file is not None
            and overlay_compose_file.is_file()
        )
        if not overlay_ready:
            raise RuntimeError(
                "official-cloud Docker restart requires the enabled OpenMatesCloud overlay and compose file"
            )
        command.extend(["-f", str(overlay_compose_file)])
    return [*command, *args]


def _translation_mount_mismatches(checkout_root: Path, overlay: Path) -> set[str]:
    """Find live consumers requiring recreation to adopt the selected artifact."""
    expected = str((overlay.parent / "locales").resolve())
    rc, stdout, stderr = _run_cmd(
        _docker_compose_command("--profile", "*", "config", "--format", "json", checkout_root=checkout_root),
        cwd=str(checkout_root),
    )
    if rc != 0:
        raise RuntimeError(f"Could not inspect translation mounts: {stderr or stdout}")
    try:
        configured = json.loads(stdout)["services"]
    except (KeyError, TypeError, json.JSONDecodeError) as exc:
        raise RuntimeError("Could not inspect translation mounts: invalid Compose JSON") from exc
    consumers = {
        name for name, config in configured.items()
        if isinstance(config, dict)
        and isinstance(config.get("environment"), dict)
        and config["environment"].get("TRANSLATIONS_DIR") == "/translations"
    }
    if consumers != product_runtime_translations.TRANSLATION_SERVICES:
        raise RuntimeError("Translation overlay service list differs from Compose consumers")
    for service in consumers:
        volumes = configured[service].get("volumes") or []
        mounted = [volume for volume in volumes if isinstance(volume, dict) and volume.get("target") == "/translations"]
        if len(mounted) != 1 or mounted[0].get("source") != expected or not mounted[0].get("read_only"):
            raise RuntimeError(f"Translation overlay did not replace /translations for {service}")
    mismatches = set()
    for service in sorted(consumers):
        rc, container_id, stderr = _run_cmd(
            _docker_compose_command("ps", "-q", service, checkout_root=checkout_root),
            cwd=str(checkout_root),
        )
        if rc != 0:
            raise RuntimeError(f"Could not inspect {service} translation container: {stderr}")
        if not container_id.strip():
            continue
        rc, mounts_json, stderr = _run_cmd(
            ["docker", "inspect", "--format", "{{json .Mounts}}", container_id.strip()],
            cwd=str(checkout_root),
        )
        if rc != 0:
            raise RuntimeError(f"Could not inspect {service} translation mount: {stderr}")
        try:
            mounts = json.loads(mounts_json)
        except json.JSONDecodeError as exc:
            raise RuntimeError(f"Invalid Docker mount data for {service}") from exc
        translation_mounts = [mount for mount in mounts if mount.get("Destination") == "/translations"]
        if len(translation_mounts) != 1 or translation_mounts[0].get("Source") != expected:
            mismatches.add(service)
    return mismatches


def available_docker_services(checkout_root: Path = CONTROL_PLANE_ROOT) -> set[str]:
    rc, stdout, stderr = _run_cmd(
        _docker_compose_command("--profile", "*", "config", "--services", checkout_root=checkout_root),
        cwd=str(checkout_root),
    )
    if rc != 0:
        raise RuntimeError(f"Could not read Docker Compose services: {stderr or stdout}")
    return {line.strip() for line in stdout.splitlines() if line.strip()} - DOCKER_NON_RESTARTABLE_SERVICES


def available_docker_setup_services(checkout_root: Path = CONTROL_PLANE_ROOT) -> set[str]:
    rc, stdout, stderr = _run_cmd(
        _docker_compose_command("config", "--services", checkout_root=checkout_root),
        cwd=str(checkout_root),
    )
    if rc != 0:
        raise RuntimeError(f"Could not read Docker Compose services: {stderr or stdout}")
    return {line.strip() for line in stdout.splitlines() if line.strip()} & DOCKER_SETUP_SERVICES


def _docker_checkout_root(session_id: str) -> Path:
    session = _load_sessions().get("sessions", {}).get(session_id)
    if not isinstance(session, dict):
        raise RuntimeError(f"Docker restart session not found: {session_id}")
    return _ensure_product_runtime_checkout(refresh=False)


def _ensure_product_runtime_checkout(*, refresh: bool, target: str | None = None) -> Path:
    """Return the one clean checkout mounted by every product-code container."""
    PRODUCT_RUNTIME_STATE_LOCK_FILE.parent.mkdir(parents=True, exist_ok=True)
    with PRODUCT_RUNTIME_STATE_LOCK_FILE.open("a+") as lock_handle:
        fcntl.flock(lock_handle, fcntl.LOCK_EX)
        try:
            checkout = PRODUCT_RUNTIME_CHECKOUT.resolve()
            if not (checkout / ".git").exists():
                checkout.parent.mkdir(parents=True, exist_ok=True)
                rc, _stdout, stderr = _run_cmd(
                    ["git", "fetch", "origin", "dev"],
                    cwd=str(CONTROL_PLANE_ROOT),
                    timeout=60,
                )
                if rc != 0:
                    raise RuntimeError(f"Could not fetch product runtime commit: {stderr}")
                rc, _stdout, stderr = _run_cmd(
                    ["git", "worktree", "add", "--detach", str(checkout), "origin/dev"],
                    cwd=str(CONTROL_PLANE_ROOT),
                    timeout=120,
                )
                if rc != 0:
                    raise RuntimeError(f"Could not create product runtime checkout: {stderr}")
            if _get_dirty_files(checkout_root=checkout):
                raise RuntimeError(f"Product runtime checkout is dirty: {checkout}")
            link_shared_worktree_resources(checkout)
            if refresh and target is None:
                rc, _stdout, stderr = _run_cmd(
                    ["git", "fetch", "origin", "dev"],
                    cwd=str(CONTROL_PLANE_ROOT),
                    timeout=60,
                )
                if rc != 0:
                    raise RuntimeError(f"Could not refresh product runtime commit: {stderr}")
            if refresh:
                rc, _stdout, stderr = _run_cmd(
                    ["git", "merge", "--ff-only", target or "origin/dev"],
                    cwd=str(checkout),
                    timeout=60,
                )
                if rc != 0:
                    raise RuntimeError(f"Could not fast-forward product runtime checkout: {stderr}")
                if target and _current_git_sha(checkout) != target:
                    raise RuntimeError("Product runtime advanced while waiting for CI images; retry on current dev")
            return checkout
        finally:
            fcntl.flock(lock_handle, fcntl.LOCK_UN)


def _load_product_runtime_state() -> dict:
    try:
        state = json.loads(PRODUCT_RUNTIME_STATE_FILE.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {"version": 1, "services": {}}
    return state if isinstance(state, dict) and isinstance(state.get("services"), dict) else {"version": 1, "services": {}}


def _running_backend_mounts(checkout_root: Path) -> dict[str, dict[str, str]]:
    rc, stdout, _stderr = _run_cmd(
        _docker_compose_command("ps", "--services", "--status", "running", checkout_root=checkout_root),
        cwd=str(checkout_root),
    )
    if rc != 0:
        return {}
    mounted: dict[str, dict[str, str]] = {}
    for service in sorted({line.strip() for line in stdout.splitlines() if line.strip()}):
        rc, container_id, _stderr = _run_cmd(
            _docker_compose_command("ps", "-q", service, checkout_root=checkout_root),
            cwd=str(checkout_root),
        )
        container_id = container_id.strip()
        if rc != 0 or not container_id:
            continue
        rc, mounts_json, _stderr = _run_cmd(
            ["docker", "inspect", "--format", "{{json .Mounts}}", container_id],
            cwd=str(CONTROL_PLANE_ROOT),
        )
        if rc != 0:
            continue
        try:
            mounts = json.loads(mounts_json)
        except json.JSONDecodeError:
            continue
        backend_mount = next(
            (item for item in mounts if isinstance(item, dict) and item.get("Destination") == "/app/backend"),
            None,
        )
        if backend_mount:
            mounted[service] = {
                "container_id": container_id,
                "source": str(backend_mount.get("Source") or ""),
            }
    return mounted


def _strict_running_backend_consumers(checkout_root: Path) -> set[str]:
    """Snapshot every live Compose consumer of the protected backend bind mount."""
    configured = _configured_backend_mount_services(checkout_root)
    rc, stdout, stderr = _run_cmd(
        _docker_compose_command("ps", "--services", "--status", "running", checkout_root=checkout_root),
        cwd=str(checkout_root),
    )
    if rc != 0:
        raise RuntimeError(f"Could not list live backend consumers: {stderr or stdout}")
    expected_source = (checkout_root / "backend").resolve()
    consumers: set[str] = set()
    for service in sorted({line.strip() for line in stdout.splitlines() if line.strip()}):
        rc, container_id, stderr = _run_cmd(
            _docker_compose_command("ps", "-q", service, checkout_root=checkout_root),
            cwd=str(checkout_root),
        )
        ids = container_id.split()
        if rc != 0 or len(ids) != 1:
            raise RuntimeError(f"Could not identify live container for {service}: {stderr or container_id}")
        rc, mounts_json, stderr = _run_cmd(
            ["docker", "inspect", "--format", "{{json .Mounts}}", ids[0]],
            cwd=str(checkout_root),
        )
        if rc != 0:
            raise RuntimeError(f"Could not inspect live mounts for {service}: {stderr}")
        try:
            mounts = json.loads(mounts_json)
            backend_mounts = [
                mount for mount in mounts
                if isinstance(mount, dict) and mount.get("Destination") == "/app/backend"
            ]
        except (TypeError, json.JSONDecodeError) as exc:
            raise RuntimeError(f"Invalid live mount data for {service}") from exc
        if service in configured or backend_mounts:
            if (
                service not in configured
                or len(backend_mounts) != 1
                or Path(str(backend_mounts[0].get("Source") or "")).resolve() != expected_source
            ):
                raise RuntimeError(f"Unexpected live backend mount for {service}")
            consumers.add(service)
    return consumers


def _configured_backend_mount_services(checkout_root: Path) -> set[str]:
    """Return Compose services that are expected to mount product backend code."""
    rc, stdout, stderr = _run_cmd(
        _docker_compose_command("--profile", "*", "config", "--format", "json", checkout_root=checkout_root),
        cwd=str(checkout_root),
    )
    if rc != 0:
        raise RuntimeError(f"Could not inspect Docker Compose backend mounts: {stderr or stdout}")
    try:
        services = json.loads(stdout).get("services") or {}
    except (AttributeError, json.JSONDecodeError) as exc:
        raise RuntimeError("Could not inspect Docker Compose backend mounts: invalid JSON") from exc
    return {
        service
        for service, config in services.items()
        if isinstance(config, dict)
        and any(
            isinstance(volume, dict) and volume.get("target") == "/app/backend"
            for volume in config.get("volumes", [])
        )
    }


def _incoherent_docker_services(checkout_root: Path, backend_tree: str) -> set[str]:
    state = _load_product_runtime_state().get("services") or {}
    expected_source = str((checkout_root / "backend").resolve())
    live_services = _running_backend_mounts(checkout_root)
    incoherent: set[str] = set()
    # A service previously managed by this runtime is incoherent when it is no
    # longer running too. This makes an interrupted Compose recreation
    # self-healing instead of silently accepting Created/stopped containers.
    for service in set(live_services) | set(state):
        live = live_services.get(service) or {}
        recorded = state.get(service) if isinstance(state.get(service), dict) else {}
        if (
            not live
            or
            Path(str(live.get("source") or "")).resolve() != Path(expected_source)
            or recorded.get("backend_tree") != backend_tree
            or recorded.get("container_id") != live.get("container_id")
        ):
            incoherent.add(service)
    return incoherent


def _coherent_docker_services(requested: list[str], checkout_root: Path, backend_tree: str) -> list[str]:
    """Expand a restart only when needed to eliminate mixed source generations."""
    return sorted(set(requested) | _incoherent_docker_services(checkout_root, backend_tree))


_DEV_SHARED_WORKER_IMAGE = "openmates-dev-celery-worker:local"
_DEV_SHARED_WORKERS = frozenset({
    "task-worker", "user-init-worker", "core-worker", "user-tasks-worker",
    "reminder-worker", "workflow-worker", "task-scheduler", "app-ai-worker",
    "app-ai-routing-worker", "app-images-worker", "app-music-worker",
    "app-videos-worker", "app-pdf-worker", "app-code-worker",
    "app-social-media-worker",
})


def _validate_dev_shared_worker_builds(checkout_root: Path) -> None:
    """Fail closed if the dev-only shared image would combine different builds."""
    override = checkout_root / DOCKER_COMPOSE_OVERRIDE.relative_to(CONTROL_PLANE_ROOT)
    if not override.is_file() or _DEV_SHARED_WORKER_IMAGE not in override.read_text():
        return
    rc, stdout, _stderr = _run_cmd(
        _docker_compose_command("config", "--format", "json", checkout_root=checkout_root),
        cwd=str(checkout_root),
    )
    if rc != 0:
        raise RuntimeError("Could not validate shared development worker image")
    try:
        services = json.loads(stdout)["services"]
        if not isinstance(services, dict) or not all(isinstance(service, dict) for service in services.values()):
            raise ValueError("invalid resolved services")
        sharing = {name for name, service in services.items()
                   if service.get("image") == _DEV_SHARED_WORKER_IMAGE}
        if sharing != _DEV_SHARED_WORKERS:
            raise ValueError("shared worker service set differs")
        identities = {
            json.dumps({"build": services[name].get("build"),
                        "platform": services[name].get("platform")}, sort_keys=True)
            for name in sharing
        }
        if len(identities) != 1 or not all(services[name].get("build") for name in sharing):
            raise ValueError("shared worker build inputs differ")
    except (KeyError, TypeError, ValueError, json.JSONDecodeError) as exc:
        raise RuntimeError("Shared development worker image has divergent build inputs") from exc


@contextmanager
def _timed_restart_phase(timings_ms: dict[str, float], phase: str):
    started = time.monotonic()
    try:
        yield
    finally:
        timings_ms[phase] = round((time.monotonic() - started) * 1000, 1)


def _record_product_runtime_services(
    services: list[str],
    checkout_root: Path,
    source_commit: str,
    backend_tree: str,
    *,
    retired: tuple[str, ...] = (),
) -> None:
    live = _running_backend_mounts(checkout_root)
    backend_services = _configured_backend_mount_services(checkout_root)
    provenance_services = sorted(set(services) & backend_services)
    expected_source = (checkout_root / "backend").resolve()
    invalid = [
        service
        for service in provenance_services
        if service not in live or Path(str(live[service].get("source") or "")).resolve() != expected_source
    ]
    if invalid:
        raise RuntimeError(
            "Docker runtime mount coherence failed for: " + ", ".join(sorted(invalid))
        )
    if still_running := set(retired) & live.keys():
        raise RuntimeError("Retired workers still running: " + ", ".join(sorted(still_running)))
    with PRODUCT_RUNTIME_STATE_LOCK_FILE.open("a+") as lock_handle:
        fcntl.flock(lock_handle, fcntl.LOCK_EX)
        try:
            state = _load_product_runtime_state()
            for service in retired:
                state["services"].pop(service, None)
            for service in provenance_services:
                if service in live:
                    state["services"][service] = {
                        "commit": source_commit,
                        "backend_tree": backend_tree,
                        "container_id": live[service]["container_id"],
                        "source": live[service]["source"],
                        "verified_at": _now_iso(),
                    }
            temporary = PRODUCT_RUNTIME_STATE_FILE.with_suffix(".tmp")
            temporary.write_text(json.dumps(state, indent=2, sort_keys=True) + "\n", encoding="utf-8")
            temporary.replace(PRODUCT_RUNTIME_STATE_FILE)
        finally:
            fcntl.flock(lock_handle, fcntl.LOCK_UN)


def _docker_service_state(service: str, checkout_root: Path = CONTROL_PLANE_ROOT) -> dict:
    rc, container_id, stderr = _run_cmd(
        _docker_compose_command("ps", "-q", service, checkout_root=checkout_root),
        cwd=str(checkout_root),
    )
    container_id = container_id.strip()
    if rc != 0 or not container_id:
        return {"running": False, "health": "missing", "error": stderr.strip()}
    rc, stdout, stderr = _run_cmd(
        ["docker", "inspect", "--format", "{{json .State}}", container_id],
        cwd=str(CONTROL_PLANE_ROOT),
    )
    if rc != 0:
        return {
            "running": False,
            "health": "inspect_failed",
            "container_id": container_id,
            "error": stderr.strip(),
        }
    try:
        state = json.loads(stdout)
    except json.JSONDecodeError:
        return {
            "running": False,
            "health": "inspect_invalid",
            "container_id": container_id,
            "error": stdout.strip(),
        }
    health = str((state.get("Health") or {}).get("Status") or "none")
    return {
        "running": bool(state.get("Running")),
        "health": health,
        "container_id": container_id[:12],
        "status": str(state.get("Status") or "unknown"),
    }


def wait_for_docker_services_healthy(
    services: list[str],
    *,
    timeout: int,
    poll: int,
    checkout_root: Path = CONTROL_PLANE_ROOT,
    heartbeat=None,
) -> dict:
    deadline = time.time() + max(0, timeout)
    poll = max(1, poll)
    states = {}
    while True:
        states = {service: _docker_service_state(service, checkout_root) for service in services}
        if all(
            state.get("running") and state.get("health") in {"healthy", "none"}
            for state in states.values()
        ):
            return states
        if heartbeat:
            heartbeat()
        if time.time() >= deadline:
            summary = ", ".join(
                f"{service}={state.get('status', 'missing')}/{state.get('health', 'unknown')}"
                for service, state in states.items()
            )
            raise RuntimeError(f"Docker health verification timed out: {summary}")
        time.sleep(min(poll, max(1, int(deadline - time.time()))))


def _run_cmd_with_heartbeat(
    command: list[str],
    *,
    cwd: str,
    timeout: int,
    heartbeat,
    interval: int = 60,
):
    stop = threading.Event()
    heartbeat_errors = []

    def renew() -> None:
        while not stop.wait(max(0.01, interval)):
            try:
                heartbeat()
            except Exception as exc:
                heartbeat_errors.append(exc)
                stop.set()

    thread = threading.Thread(target=renew, name="docker-lock-heartbeat", daemon=True)
    thread.start()
    try:
        result = _run_cmd(command, cwd=cwd, timeout=timeout)
    finally:
        stop.set()
        thread.join(timeout=2)
    if heartbeat_errors:
        raise RuntimeError(f"Docker lock heartbeat failed: {heartbeat_errors[0]}")
    return result


@contextmanager
def _recovery_backup_heartbeats(heartbeat):
    stop = threading.Event()
    errors = []

    def renew() -> None:
        while not stop.wait(60):
            try:
                heartbeat()
            except Exception as exc:
                errors.append(exc)
                stop.set()

    thread = threading.Thread(target=renew, name="recovery-backup-heartbeat", daemon=True)
    thread.start()
    try:
        yield
    finally:
        stop.set()
        thread.join(timeout=2)
    if errors:
        raise RuntimeError("Recovery backup operation heartbeat failed.")


def _recovery_backup_run(command: list[str], *, cwd: Path, timeout: int = 120, env: dict[str, str] | None = None, heartbeat=None, stdout=None) -> subprocess.CompletedProcess:
    """Run a recovery command without relaying stdout, stderr, or secret-bearing arguments."""
    run_kwargs = {"cwd": str(cwd), "text": True, "timeout": timeout, "env": env}
    if stdout is None:
        run_kwargs["capture_output"] = True
    else:
        run_kwargs.update({"stdout": stdout, "stderr": subprocess.PIPE})
    if heartbeat:
        with _recovery_backup_heartbeats(heartbeat):
            result = subprocess.run(command, **run_kwargs)
    else:
        result = subprocess.run(command, **run_kwargs)
    if result.returncode:
        raise RuntimeError("A recovery backup command failed; inspect local Docker and CLI logs directly.")
    return result


def _recovery_backup_container(service: str, checkout_root: Path) -> str:
    result = _recovery_backup_run(
        _docker_compose_command("ps", "-aq", service, checkout_root=checkout_root), cwd=checkout_root
    )
    container_id = result.stdout.strip()
    if not container_id:
        raise RuntimeError(f"Recovery backup coverage is incomplete: no container exists for {service}.")
    return container_id


def _recovery_backup_compose_mounts(checkout_root: Path) -> dict[tuple[str, str], dict[str, str]]:
    result = _recovery_backup_run(_docker_compose_command("config", "--format", "json", checkout_root=checkout_root), cwd=checkout_root)
    try:
        resolved = json.loads(result.stdout)
        services = resolved.get("services") or {}
    except json.JSONDecodeError as exc:
        raise RuntimeError("Recovery backup coverage is incomplete: resolved Compose configuration was invalid.") from exc
    mounts: dict[tuple[str, str], dict[str, str]] = {}
    for name, (service, destination) in RECOVERY_BACKUP_SOURCES.items():
        volume = next((item for item in services.get(service, {}).get("volumes", []) if item.get("target") == destination), None)
        if not isinstance(volume, dict) or volume.get("type") not in {"bind", "volume"} or not volume.get("source"):
            raise RuntimeError(f"Recovery backup coverage is incomplete: {service}:{destination} has no supported Compose mount.")
        source = str(volume["source"])
        if volume["type"] == "volume":
            source = str((resolved.get("volumes", {}).get(source) or {}).get("name") or source)
        mounts[(service, destination)] = {"type": volume["type"], "source": source}
    return mounts


def _recovery_backup_mount(container_id: str, destination: str, expected: dict[str, str], checkout_root: Path) -> dict:
    result = _recovery_backup_run(
        ["docker", "inspect", "--format", "{{json .Mounts}}", container_id], cwd=checkout_root
    )
    try:
        mounts = json.loads(result.stdout)
    except json.JSONDecodeError as exc:
        raise RuntimeError("Recovery backup coverage is incomplete: Docker mount inspection was invalid.") from exc
    mount = next((item for item in mounts if item.get("Destination") == destination), None)
    if not isinstance(mount, dict):
        raise RuntimeError(f"Recovery backup coverage is incomplete: {destination} is not mounted.")
    mount_type = str(mount.get("Type") or "")
    actual_source = str(mount.get("Name") if mount_type == "volume" else mount.get("Source") or "")
    if mount_type not in {"bind", "volume"} or not actual_source or mount_type != expected["type"]:
        raise RuntimeError(f"Recovery backup coverage is incomplete: {destination} mount type or source is invalid.")
    expected_source = expected["source"]
    if mount_type == "bind":
        expected_source = str((checkout_root / "backend" / "core" / expected_source).resolve()) if not Path(expected_source).is_absolute() else str(Path(expected_source).resolve())
        actual_source = str(Path(actual_source).resolve())
    if actual_source != expected_source:
        raise RuntimeError(f"Recovery backup coverage is incomplete: {destination} does not match resolved Compose source.")
    return {"destination": destination, "type": mount_type, "source": actual_source}


def _recovery_backup_copy(container_id: str, source: str, destination: Path, checkout_root: Path, *, heartbeat=None) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    _recovery_backup_run(["docker", "cp", f"{container_id}:{source}", str(destination)], cwd=checkout_root, timeout=600, heartbeat=heartbeat)


def _recovery_backup_image(container_id: str, checkout_root: Path) -> dict[str, str]:
    image_id = _recovery_backup_run(["docker", "inspect", "--format", "{{.Image}}", container_id], cwd=checkout_root).stdout.strip()
    if not image_id:
        raise RuntimeError("Recovery backup image inventory is missing an immutable image ID.")
    digest = _recovery_backup_run(["docker", "image", "inspect", "--format", "{{if .RepoDigests}}{{index .RepoDigests 0}}{{end}}", image_id], cwd=checkout_root).stdout.strip()
    return {"image_id": image_id, "image_digest": digest}


def _recovery_backup_vault_unseal(image_id: str, setup_mount: dict, vault_container: str, checkout_root: Path, *, preflight: bool = False, heartbeat=None) -> None:
    """Unseal with the existing key through a read-only mount; never rerun secret setup."""
    script = """import http.client, json, pathlib, time
key = pathlib.Path('/app/data/unseal.key').read_text().strip()
if not key:
    raise SystemExit('Recovery key unavailable')
"""
    if not preflight:
        script += """for attempt in range(60):
    try:
        connection = http.client.HTTPConnection('127.0.0.1', 8200, timeout=5)
        connection.request('GET', '/v1/sys/seal-status')
        status = json.loads(connection.getresponse().read())
        if not status.get('initialized'):
            raise SystemExit('Refusing to initialize Vault during recovery')
        if not status.get('sealed', True):
            break
        connection.request('POST', '/v1/sys/unseal', json.dumps({'key': key}), {'Content-Type': 'application/json'})
        status = json.loads(connection.getresponse().read())
        if not status.get('sealed', True):
            break
    except (OSError, http.client.HTTPException):
        pass
    time.sleep(1)
else:
    raise SystemExit('Vault recovery unseal failed')
"""
    _recovery_backup_run([
        "docker", "run", "--rm", "--pull=never", "--network", "none" if preflight else f"container:{vault_container}",
        "--mount", f"type={setup_mount['type']},source={setup_mount['source']},target=/app/data,readonly",
        "--entrypoint", "python", image_id, "-c", script,
    ], cwd=checkout_root, timeout=150, heartbeat=heartbeat)


def _recovery_backup_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _recovery_backup_snapshot_cache(container_id: str, checkout_root: Path, redis_env: dict[str, str], *, timeout: int, poll: int, heartbeat=None) -> None:
    """Wait for the asynchronous Dragonfly snapshot to complete before stopping cache."""
    _recovery_backup_run(["docker", "exec", "--env", "REDISCLI_AUTH", container_id, "redis-cli", "--version"], cwd=checkout_root, env=redis_env, heartbeat=heartbeat)
    before = _recovery_backup_run(["docker", "exec", "--env", "REDISCLI_AUTH", container_id, "redis-cli", "LASTSAVE"], cwd=checkout_root, env=redis_env, heartbeat=heartbeat)
    if not before.stdout.strip().isdigit():
        raise RuntimeError("Dragonfly snapshot verification failed: LASTSAVE is invalid.")
    started = _recovery_backup_run(["docker", "exec", "--env", "REDISCLI_AUTH", container_id, "redis-cli", "BGSAVE"], cwd=checkout_root, env=redis_env, heartbeat=heartbeat)
    if started.stdout.strip().lower() not in {"ok", "background saving started"}:
        raise RuntimeError("Dragonfly snapshot did not acknowledge BGSAVE.")
    baseline = int(before.stdout.strip())
    deadline = time.time() + max(1, timeout)
    while time.time() < deadline:
        saved = _recovery_backup_run(["docker", "exec", "--env", "REDISCLI_AUTH", container_id, "redis-cli", "LASTSAVE"], cwd=checkout_root, env=redis_env, heartbeat=heartbeat)
        if saved.stdout.strip().isdigit() and int(saved.stdout.strip()) > baseline:
            return
        time.sleep(max(1, poll))
    raise RuntimeError("Dragonfly snapshot did not complete before the backup timeout.")


def _recovery_backup_validate_archive_input(root: Path) -> None:
    """Refuse archive inputs that could escape or change meaning during restore."""
    for path in root.rglob("*"):
        mode = path.lstat().st_mode
        if stat.S_ISLNK(mode) or not (stat.S_ISDIR(mode) or stat.S_ISREG(mode)):
            raise RuntimeError("Recovery backup refused symlink or special-file archive input.")


def _record_recovery_backup_terminal(operation_id: str, status: str, **fields) -> None:
    for attempt in range(3):
        try:
            update_docker_operation(operation_id, status, **fields)
            return
        except Exception:
            if attempt < 2:
                time.sleep(1)
    raise RuntimeError("Recovery backup could not record its terminal operation state.")


def cmd_docker_backup(args: argparse.Namespace) -> None:
    """Create an owner-only, coordinated recovery archive without deleting restore targets."""
    checkout_root = _docker_checkout_root(args.session)
    configured = set(_recovery_backup_run(
        _docker_compose_command("config", "--services", checkout_root=checkout_root), cwd=checkout_root
    ).stdout.splitlines())
    missing = sorted(RECOVERY_BACKUP_REQUIRED_SERVICES - configured)
    if missing:
        raise RuntimeError("Recovery backup coverage is unavailable for: " + ", ".join(missing))
    output_dir = Path(args.output_dir).expanduser().resolve()
    output_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    output_dir.chmod(0o700)
    operation = request_docker_backup(args.session, sorted(RECOVERY_BACKUP_REQUIRED_SERVICES))
    lock_acquired = False
    persistent_coordination = _persistent_coordination_enabled()
    prior_running: list[str] = []
    writer_services: list[str] = []
    storage_services: list[str] = []
    writer_stop_attempted: list[str] = []
    storage_stop_attempted: list[str] = []
    restore_error: RuntimeError | None = None
    failure: BaseException | None = None
    completed: dict[str, str] = {}
    recovery_heartbeat = None
    try:
        wait_for_docker_operation_admitted(operation["id"], timeout=args.timeout, poll=args.poll)
        if not persistent_coordination:
            _wait_and_acquire_session_lock("docker_rebuild", args.session, phase="draining_tests", timeout=args.timeout, poll=args.poll,
                                           heartbeat=lambda: update_docker_operation(operation["id"], "admitted"))
            lock_acquired = True

        def heartbeat(phase: str = "draining_tests") -> None:
            if not persistent_coordination:
                _acquire_session_lock("docker_rebuild", args.session, phase=phase)
            update_docker_operation(operation["id"], phase)

        wait_for_docker_test_leases(operation["id"], timeout=args.timeout, poll=args.poll, heartbeat=heartbeat)
        containers = {service: _recovery_backup_container(service, checkout_root) for service in RECOVERY_BACKUP_REQUIRED_SERVICES}
        images = {service: _recovery_backup_image(container_id, checkout_root) for service, container_id in containers.items()}
        compose_mounts = _recovery_backup_compose_mounts(checkout_root)
        mounts = {
            name: _recovery_backup_mount(containers[service], source, compose_mounts[(service, source)], checkout_root)
            for name, (service, source) in RECOVERY_BACKUP_SOURCES.items()
        }
        _recovery_backup_vault_unseal(images["vault-setup"]["image_id"], mounts["vault-setup-data"], containers["vault"], checkout_root, preflight=True)
        running_result = _recovery_backup_run(
            _docker_compose_command("ps", "--services", "--status", "running", checkout_root=checkout_root), cwd=checkout_root
        )
        prior_running = sorted(set(running_result.stdout.splitlines()))
        active_setup = sorted(set(prior_running) & RECOVERY_BACKUP_SETUP_SERVICES)
        if active_setup:
            raise RuntimeError("Recovery backup refused active setup writer services: " + ", ".join(active_setup))
        writer_services = sorted(
            set(prior_running) - {RECOVERY_BACKUP_DATABASE_SERVICE, *RECOVERY_BACKUP_STORAGE_SERVICES}
        )
        storage_services = sorted(set(prior_running) & RECOVERY_BACKUP_STORAGE_SERVICES)
        redis_env = dict(os.environ)
        password = _read_env_values(ENV_FILE).get("DRAGONFLY_PASSWORD")
        if not password:
            raise RuntimeError("Recovery backup coverage is incomplete: Dragonfly authentication is unavailable.")
        redis_env["REDISCLI_AUTH"] = password
        # Record recovery targets before each command: a failed stop may have stopped only part of its list.
        staging = output_dir / f".recovery-backup-{operation['id']}"
        if staging.exists():
            raise RuntimeError("Recovery backup staging path already exists.")
        old_umask = os.umask(0o077)
        try:
            staging.mkdir(mode=0o700)
        finally:
            os.umask(old_umask)
        try:
            heartbeat("restarting")
            recovery_heartbeat = _recovery_backup_heartbeats(lambda: heartbeat("restarting"))
            recovery_heartbeat.__enter__()
            if writer_services:
                writer_stop_attempted = writer_services
                _recovery_backup_run(_docker_compose_command("stop", *writer_services, checkout_root=checkout_root), cwd=checkout_root, timeout=args.timeout, heartbeat=lambda: heartbeat("restarting"))
            _recovery_backup_snapshot_cache(containers["cache"], checkout_root, redis_env, timeout=args.timeout, poll=args.poll, heartbeat=lambda: heartbeat("restarting"))
            if storage_services:
                storage_stop_attempted = storage_services
                _recovery_backup_run(_docker_compose_command("stop", *storage_services, checkout_root=checkout_root), cwd=checkout_root, timeout=args.timeout, heartbeat=lambda: heartbeat("restarting"))
            dump_path = staging / "postgres.sql"
            with dump_path.open("w", encoding="utf-8") as dump:
                result = _recovery_backup_run(
                    ["docker", "exec", containers[RECOVERY_BACKUP_DATABASE_SERVICE], "sh", "-c", 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"'],
                    cwd=checkout_root, stdout=dump, timeout=600, heartbeat=lambda: heartbeat("restarting"),
                )
            if result.returncode:
                raise RuntimeError("PostgreSQL recovery dump failed; no archive was published.")
            for name, (service, source) in RECOVERY_BACKUP_SOURCES.items():
                _recovery_backup_copy(containers[service], source, staging / name, checkout_root, heartbeat=lambda: heartbeat("restarting"))
            shutil.copy2(ENV_FILE, staging / "runtime.env")
            _recovery_backup_copy(containers["vault"], "/vault/config", staging / "vault-config", checkout_root, heartbeat=lambda: heartbeat("restarting"))
            shutil.copy2(checkout_root / "backend" / "core" / "docker-compose.yml", staging / "docker-compose.yml")
            override = checkout_root / "backend" / "core" / "docker-compose.override.yml"
            if override.is_file():
                shutil.copy2(override, staging / "docker-compose.override.yml")
            resolved_config = _recovery_backup_run(_docker_compose_command("config", "--format", "json", checkout_root=checkout_root), cwd=checkout_root)
            (staging / "compose-resolved.json").write_text(resolved_config.stdout, encoding="utf-8")
            _recovery_backup_validate_archive_input(staging)
            inventory = {"version": 1, "operation": operation["id"], "services_running_before_backup": prior_running, "mounts": mounts, "images": images,
                         "files": {path.relative_to(staging).as_posix(): _recovery_backup_sha256(path) for path in staging.rglob("*") if path.is_file()}}
            (staging / "inventory.json").write_text(json.dumps(inventory, indent=2, sort_keys=True) + "\n", encoding="utf-8")
            archive = output_dir / f"recovery-backup-{datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')}-{operation['id']}.tar.gz"
            temporary_archive = archive.with_suffix(".tar.gz.tmp")
            archive_fd = os.open(temporary_archive, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(archive_fd, "wb") as archive_handle:
                with tarfile.open(fileobj=archive_handle, mode="w:gz") as tar:
                    tar.add(staging, arcname="recovery")
            checksum = _recovery_backup_sha256(temporary_archive)
            temporary_archive.replace(archive)
            checksum_path = archive.with_suffix(archive.suffix + ".sha256")
            temporary_checksum = checksum_path.with_suffix(checksum_path.suffix + ".tmp")
            temporary_checksum.write_text(f"{checksum}  {archive.name}\n", encoding="utf-8")
            temporary_checksum.chmod(0o600)
            temporary_checksum.replace(checksum_path)
            completed = {"archive": archive.name, "checksum": checksum}
        finally:
            if staging.exists():
                shutil.rmtree(staging)
    except BaseException as exc:
        failure = exc
    finally:
        if storage_stop_attempted or writer_stop_attempted:
            try:
                if storage_stop_attempted:
                    _recovery_backup_run(_docker_compose_command("restart", *storage_stop_attempted, checkout_root=checkout_root), cwd=checkout_root, timeout=args.health_timeout, heartbeat=lambda: heartbeat("verifying"))
                    if "vault" in storage_stop_attempted:
                        _recovery_backup_vault_unseal(images["vault-setup"]["image_id"], mounts["vault-setup-data"], containers["vault"], checkout_root, heartbeat=lambda: heartbeat("verifying"))
                    wait_for_docker_services_healthy(storage_stop_attempted, timeout=args.health_timeout, poll=args.poll, checkout_root=checkout_root, heartbeat=lambda: heartbeat("verifying"))
                cms = ["cms"] if "cms" in writer_stop_attempted else []
                if cms:
                    _recovery_backup_run(_docker_compose_command("restart", "cms", checkout_root=checkout_root), cwd=checkout_root, timeout=args.health_timeout, heartbeat=lambda: heartbeat("verifying"))
                    wait_for_docker_services_healthy(cms, timeout=args.health_timeout, poll=args.poll, checkout_root=checkout_root, heartbeat=lambda: heartbeat("verifying"))
                other_writers = sorted(set(writer_stop_attempted) - {"cms"})
                if other_writers:
                    _recovery_backup_run(_docker_compose_command("restart", *other_writers, checkout_root=checkout_root), cwd=checkout_root, timeout=args.health_timeout, heartbeat=lambda: heartbeat("verifying"))
                    wait_for_docker_services_healthy(other_writers, timeout=args.health_timeout, poll=args.poll, checkout_root=checkout_root, heartbeat=lambda: heartbeat("verifying"))
            except Exception:
                restore_error = RuntimeError("Recovery backup could not restore prior services; inspect local Docker and CLI logs directly.")
        if restore_error:
            failure = restore_error
        if recovery_heartbeat:
            try:
                recovery_heartbeat.__exit__(None, None, None)
            except Exception:
                failure = RuntimeError("Recovery backup operation heartbeat failed.")
        try:
            if failure:
                _record_recovery_backup_terminal(operation["id"], "failed", error=type(failure).__name__)
            else:
                _record_recovery_backup_terminal(operation["id"], "completed", **completed)
                print(f"Recovery backup completed: {completed['archive']}")
        except Exception:
            failure = RuntimeError("Recovery backup could not record its terminal operation state.")
        if lock_acquired:
            _release_session_lock("docker_rebuild", released_by=args.session)
    if failure:
        raise failure


def _dev_runtime_image_kinds(checkout: Path, services: list[str]) -> dict[str, str]:
    rc, stdout, stderr = _run_cmd(
        _docker_compose_command("--profile", "*", "config", "--format", "json", checkout_root=checkout),
        cwd=str(checkout),
    )
    if rc:
        raise RuntimeError(f"Could not inspect dev image recipes: {stderr}")
    return dev_docker_images.compose_image_kinds(json.loads(stdout), checkout, services)


def _dev_candidate_image_kinds(checkout: Path, source: str, services: list[str]) -> dict[str, str]:
    """Resolve candidate Compose recipes without changing the bind-mounted checkout."""
    if _current_git_sha(checkout) == source:
        return _dev_runtime_image_kinds(checkout, services)
    with tempfile.TemporaryDirectory(prefix="openmates-dev-compose-") as directory:
        candidate = Path(directory)
        (candidate / ".env").symlink_to(ENV_FILE)
        for compose in (DOCKER_COMPOSE_FILE, DOCKER_COMPOSE_OVERRIDE):
            relative = compose.relative_to(CONTROL_PLANE_ROOT)
            rc, stdout, stderr = _run_cmd(
                ["git", "show", f"{source}:{relative.as_posix()}"], cwd=str(checkout),
            )
            if rc:
                raise RuntimeError(f"Could not read candidate dev Compose file {relative}: {stderr}")
            path = candidate / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(stdout + "\n", encoding="utf-8")
        return _dev_runtime_image_kinds(candidate, services)


def _prestage_dev_runtime_images(
    args: argparse.Namespace, checkout: Path, services: list[str], *,
    retire: list[str] | None = None, setup: str | None = None, restart: bool = True,
) -> tuple[str | None, dict[str, str]]:
    """Build and stage the candidate without draining tests or changing live bind mounts."""
    if getattr(args, "local_build", False):
        return None, {}
    rc, _, stderr = _run_cmd(["git", "fetch", "origin", "dev"], cwd=str(CONTROL_PLANE_ROOT), timeout=60)
    if rc:
        raise RuntimeError(f"Could not fetch dev image source: {stderr}")
    rc, source, stderr = _run_cmd(["git", "rev-parse", "origin/dev"], cwd=str(checkout))
    if rc or not dev_docker_images.REVISION.fullmatch(source):
        raise RuntimeError(f"Could not resolve dev image source: {stderr}")

    targets = set(services)
    if setup:
        targets.update(_strict_running_backend_consumers(checkout))
        targets.add(setup)
    elif restart:
        rc, tree, stderr = _run_cmd(["git", "rev-parse", f"{source}:backend"], cwd=str(checkout))
        if rc:
            raise RuntimeError(f"Could not resolve dev backend image source: {stderr}")
        targets.update(_incoherent_docker_services(checkout, tree))
        targets.update(set(_running_backend_mounts(checkout)) & product_runtime_translations.TRANSLATION_SERVICES)
        targets.difference_update(retire or ())
    kinds = _dev_candidate_image_kinds(checkout, source, sorted(targets))
    dev_docker_images.prepare_images(
        source, set(kinds.values()), PRODUCT_RUNTIME_STATE_LOCK_FILE.parent / "dev-images", args.timeout,
    )
    return source, kinds


def _prepared_dev_image_kinds(
    checkout: Path, services: list[str], staged: dict[str, str],
) -> dict[str, str]:
    kinds = _dev_runtime_image_kinds(checkout, services)
    if set(kinds.items()) - set(staged.items()):
        raise RuntimeError("Dev Compose image recipes or services changed during preparation; retry the operation")
    return kinds


def _refresh_docker_source(source: str | None) -> Path:
    if source is None:
        return _ensure_product_runtime_checkout(refresh=True)
    return _ensure_product_runtime_checkout(refresh=True, target=source)


def _run_setup_gated_docker_restart(
    args: argparse.Namespace,
    operation: dict,
    checkout_root: Path,
    services: list[str],
    persistent_coordination: bool,
    image_source: str | None,
    staged: dict[str, str],
) -> None:
    """Keep all backend consumers stopped until schema and CMS are verified."""
    operation_id = operation["id"]
    old_commit = product_runtime_translations.source_commit(checkout_root)
    target_commit = image_source
    if target_commit is None:
        rc, _stdout, stderr = _run_cmd(["git", "fetch", "origin", "dev"], cwd=str(CONTROL_PLANE_ROOT), timeout=60)
        if rc != 0:
            raise RuntimeError(f"Could not preflight product runtime source: {stderr}")
        rc, target_commit, stderr = _run_cmd(["git", "rev-parse", "origin/dev"], cwd=str(checkout_root))
        if rc != 0 or not target_commit.strip():
            raise RuntimeError(f"Could not resolve product runtime target: {stderr}")
        target_commit = target_commit.strip()
    rc, _stdout, stderr = _run_cmd(
        ["git", "merge-base", "--is-ancestor", old_commit, target_commit], cwd=str(checkout_root)
    )
    if rc != 0:
        raise RuntimeError(f"Product runtime target is not a fast-forward of {old_commit}: {stderr}")
    def require_cms_healthy() -> None:
        cms_state = _docker_service_state("cms", checkout_root)
        if not cms_state.get("running") or cms_state.get("health") != "healthy":
            raise RuntimeError("CMS must be running and healthy before schema setup")

    require_cms_healthy()
    prior_running = sorted(_strict_running_backend_consumers(checkout_root))
    if "cms" in prior_running:
        raise RuntimeError("CMS cannot be stopped as a backend source consumer")
    consumer_services = sorted((set(services) - {"cms"}) | set(prior_running))
    targets = ["cms-setup", "cms", *consumer_services]
    kinds = _dev_candidate_image_kinds(checkout_root, target_commit, targets) if image_source else {}
    if set(kinds.items()) - set(staged.items()):
        raise RuntimeError("Dev Compose image recipes or services changed during preparation; retry the operation")
    update_docker_operation(
        operation_id, "restarting", action="setup-gated-restart",
        pre_stop_commit=old_commit, target_commit=target_commit,
        prior_running_services=prior_running, services=["cms", *consumer_services],
        setup_service="cms-setup", phase="preflight",
    )

    def heartbeat(phase: str) -> None:
        if not persistent_coordination:
            _acquire_session_lock("docker_rebuild", args.session, phase=phase)
        update_docker_operation(operation_id, phase, phase=phase)

    def compose_run(*compose_args: str, timeout: int | None = None, use_images: bool = False) -> None:
        selected = kinds if use_images else {}
        with dev_docker_images.compose_overlay(selected, target_commit) as overlay:
            rc, stdout, stderr = _run_cmd_with_heartbeat(
                _docker_compose_command(*overlay, *compose_args, checkout_root=checkout_root),
                cwd=str(checkout_root),
                timeout=timeout or max(120, args.timeout),
                heartbeat=lambda: heartbeat("restarting"),
            )
        if rc != 0:
            raise RuntimeError((stderr or stdout or f"Docker Compose {' '.join(compose_args)} failed").strip())

    stop_attempted = False
    refresh_complete = False
    try:
        if prior_running:
            stop_attempted = True
            compose_run(
                "stop", "--timeout", str(DOCKER_SETUP_GATED_STOP_TIMEOUT_SECONDS), *prior_running,
                timeout=max(args.timeout, DOCKER_SETUP_GATED_STOP_TIMEOUT_SECONDS + 120),
            )
        remaining = _strict_running_backend_consumers(checkout_root)
        if remaining:
            raise RuntimeError("Backend consumers remained running after stop: " + ", ".join(sorted(remaining)))
        require_cms_healthy()
        update_docker_operation(operation_id, "restarting", phase="consumers-stopped", stopped_services=prior_running)

        checkout_root = _refresh_docker_source(image_source)
        refresh_complete = True
        source_commit = product_runtime_translations.source_commit(checkout_root)
        if source_commit != target_commit:
            raise RuntimeError("Product runtime source advanced beyond the preflighted target")
        translation_overlay = product_runtime_translations.prepare_artifact(
            checkout_root, PRODUCT_RUNTIME_TRANSLATIONS_STORE
        )
        _translation_mount_mismatches(checkout_root, translation_overlay)
        rc, backend_tree, stderr = _run_cmd(["git", "rev-parse", "HEAD:backend"], cwd=str(checkout_root))
        if rc != 0 or not backend_tree.strip():
            raise RuntimeError(f"Could not resolve product backend source generation: {stderr}")
        update_docker_operation(
            operation_id, "restarting", source_commit=source_commit,
            backend_tree=backend_tree.strip(), phase="setup",
        )
        require_cms_healthy()
        if image_source:
            kinds = _prepared_dev_image_kinds(checkout_root, targets, staged)
        run_flags = ["--pull", "never"] if image_source else ["--build"]
        up_flags = ["--no-build", "--pull", "never"] if image_source else ["--build"]
        compose_run("run", "--rm", "--no-deps", *run_flags, "cms-setup", use_images=True)
        update_docker_operation(operation_id, "restarting", setup_completed=True, phase="cms")
        compose_run("up", "-d", "--no-deps", *up_flags, "cms", use_images=True)
        cms_health = wait_for_docker_services_healthy(
            ["cms"], timeout=args.health_timeout, poll=args.poll, checkout_root=checkout_root,
            heartbeat=lambda: heartbeat("restarting"),
        )
        if cms_health.get("cms", {}).get("health") != "healthy":
            raise RuntimeError("CMS must report Docker health status healthy before backend consumers start")
        require_cms_healthy()
        update_docker_operation(operation_id, "restarting", cms_health=cms_health, phase="consumers")
        if consumer_services:
            compose_run("up", "-d", "--no-deps", *up_flags, *consumer_services, use_images=True)
        consumer_health = wait_for_docker_services_healthy(
            consumer_services, timeout=args.health_timeout, poll=args.poll, checkout_root=checkout_root,
            heartbeat=lambda: heartbeat("restarting"),
        ) if consumer_services else {}
        _record_product_runtime_services(
            ["cms", *consumer_services], checkout_root, source_commit, backend_tree.strip()
        )
        completed = update_docker_operation(
            operation_id, "completed", health={**cms_health, **consumer_health},
            setup_completed=True, services=["cms", *consumer_services],
        )
        print(
            f"Setup-gated Docker restart {completed['id']} completed for "
            f"cms and {len(consumer_services)} backend consumers; all are healthy."
        )
    except BaseException as primary:
        if stop_attempted or refresh_complete:
            try:
                try:
                    unchanged_old_source = not refresh_complete and (
                        product_runtime_translations.source_commit(checkout_root) == old_commit
                    )
                except Exception:
                    unchanged_old_source = False
                if unchanged_old_source:
                    if prior_running:
                        compose_run("start", *prior_running)
                        wait_for_docker_services_healthy(
                            prior_running, timeout=args.health_timeout, poll=args.poll,
                            checkout_root=checkout_root, heartbeat=lambda: heartbeat("restarting"),
                        )
                    update_docker_operation(operation_id, "restarting", recovery="old-source-resumed")
                elif consumer_services:
                    # Cleanup must still work when artifact selection itself failed.
                    selection_token = _PRODUCT_TRANSLATION_SELECTION_ALLOWED.set(False)
                    try:
                        compose_run(
                            "stop", "--timeout", str(DOCKER_SETUP_GATED_STOP_TIMEOUT_SECONDS),
                            *consumer_services,
                            timeout=max(args.timeout, DOCKER_SETUP_GATED_STOP_TIMEOUT_SECONDS + 120),
                        )
                        remaining = _strict_running_backend_consumers(checkout_root)
                    finally:
                        _PRODUCT_TRANSLATION_SELECTION_ALLOWED.reset(selection_token)
                    if remaining:
                        raise RuntimeError("Backend consumers remained running after failure: " + ", ".join(sorted(remaining)))
                    update_docker_operation(operation_id, "restarting", recovery="new-source-consumers-stopped")
            except BaseException as recovery_error:
                primary.add_note(f"Setup-gated recovery also failed: {recovery_error}")
        raise


_DEV_WORKER_GROUPS = {
    "interactive": ("interactive-worker", ["app-ai-worker", "app-ai-routing-worker"]),
    "background": (
        "background-worker",
        ["task-worker", "user-init-worker", "core-worker", "reminder-worker", "app-social-media-worker"],
    ),
    "user-work": ("user-work-worker", ["user-tasks-worker", "workflow-worker"]),
    "heavy": (
        "heavy-worker",
        ["app-images-worker", "app-music-worker", "app-videos-worker", "app-pdf-worker", "app-docs-worker", "app-code-worker"],
    ),
}


def _verify_worker_queues(service: str, checkout_root: Path) -> None:
    probe = """
import os
import socket
import time
from backend.core.api.app.tasks.celery_config import app

destination = "celery@" + socket.gethostname()
expected = set(os.environ["CELERY_QUEUES"].split(","))
for _ in range(10):
    workers = app.control.inspect(destination=[destination], timeout=4).active_queues() or {}
    if {queue["name"] for queue in workers.get(destination, [])} == expected:
        break
    time.sleep(2)
else:
    raise SystemExit(1)
"""
    command = _docker_compose_command(
        "exec", "-T", service, "python", "-c", probe, checkout_root=checkout_root,
    )
    rc, _, _ = _run_cmd(command, cwd=str(checkout_root), timeout=80)
    if rc:
        raise RuntimeError(f"Could not verify the Celery queues on {service}; previous consumers were kept.")


def cmd_docker_restart(args: argparse.Namespace) -> None:
    """Drain dependent tests, restart allowlisted services, and verify health."""
    worker_group = getattr(args, "worker_group", None)
    retire = []
    if worker_group:
        group, layout = worker_group.split("=", 1)
        grouped, legacy = _DEV_WORKER_GROUPS[group]
        services, retire = ([grouped], legacy) if layout == "grouped" else (legacy, [grouped])
    else:
        services = sorted(set(args.service))
    checkout_root = _docker_checkout_root(args.session)
    available = available_docker_services(checkout_root)
    invalid = sorted((set(services) | set(retire)) - available)
    if invalid:
        raise RuntimeError(
            f"Services are not restartable: {', '.join(invalid)}. "
            f"Available services: {', '.join(sorted(available))}"
        )
    setup_service = getattr(args, "setup_service", None)
    if setup_service:
        if setup_service != "cms-setup" or "cms" not in services:
            raise RuntimeError("Setup-gated restart requires --setup-service cms-setup and --service cms")
        if setup_service not in available_docker_setup_services(checkout_root):
            raise RuntimeError("cms-setup is not available in the product Compose configuration")
        unsupported = sorted((set(services) - {"cms"}) - _configured_backend_mount_services(checkout_root))
        if unsupported:
            raise RuntimeError("Setup-gated restart only accepts backend consumers: " + ", ".join(unsupported))

    if setup_service and worker_group:
        raise RuntimeError("Run setup and a worker group switch as separate operations.")
    timing_started = time.monotonic()
    phase_timings_ms = {name: 0.0 for name in (
        "images", "admission", "drain", "checkout", "translation", "compose", "health",
    )}
    with _timed_restart_phase(phase_timings_ms, "images"):
        image_source, staged = _prestage_dev_runtime_images(
            args, checkout_root, services, retire=retire, setup=setup_service,
        )
    operation = request_docker_restart(args.session, sorted(set(services) | set(retire)))
    lock_acquired = False
    translation_selection_token = None
    persistent_coordination = _persistent_coordination_enabled()
    try:
        with _timed_restart_phase(phase_timings_ms, "admission"):
            wait_for_docker_operation_admitted(operation["id"], timeout=args.timeout, poll=args.poll)
            if not persistent_coordination:
                _wait_and_acquire_session_lock(
                    "docker_rebuild",
                    args.session,
                    phase="draining_tests",
                    timeout=args.timeout,
                    poll=args.poll,
                    heartbeat=lambda: update_docker_operation(operation["id"], "admitted"),
                )
                lock_acquired = True

        def heartbeat() -> None:
            if not persistent_coordination:
                _acquire_session_lock("docker_rebuild", args.session, phase="draining_tests")
            update_docker_operation(operation["id"], "draining_tests")

        with _timed_restart_phase(phase_timings_ms, "drain"):
            wait_for_docker_test_leases(
                operation["id"],
                timeout=args.timeout,
                poll=args.poll,
                heartbeat=heartbeat,
            )
        translation_selection_token = _PRODUCT_TRANSLATION_SELECTION_ALLOWED.set(True)
        if setup_service:
            _run_setup_gated_docker_restart(
                args, operation, checkout_root, services, persistent_coordination, image_source, staged,
            )
            return
        with _timed_restart_phase(phase_timings_ms, "checkout"):
            checkout_root = _refresh_docker_source(image_source)
        source_commit = _current_git_sha(checkout_root)
        translation_overlay = None
        with _timed_restart_phase(phase_timings_ms, "translation"):
            if checkout_root.resolve() == PRODUCT_RUNTIME_CHECKOUT.resolve():
                translation_overlay = product_runtime_translations.prepare_artifact(
                    checkout_root, PRODUCT_RUNTIME_TRANSLATIONS_STORE
                )
        if image_source is None:
            _validate_dev_shared_worker_builds(checkout_root)
        rc, backend_tree, stderr = _run_cmd(["git", "rev-parse", "HEAD:backend"], cwd=str(checkout_root))
        if rc != 0 or not backend_tree.strip():
            raise RuntimeError(f"Could not resolve product backend source generation: {stderr}")
        backend_tree = backend_tree.strip()
        incoherent_services = _incoherent_docker_services(checkout_root, backend_tree)
        if translation_overlay is not None:
            incoherent_services |= _translation_mount_mismatches(checkout_root, translation_overlay)
        replacements = services
        coherent_services = sorted(set(services) | (incoherent_services - set(retire)))
        added_services = sorted(set(coherent_services) - set(services))
        if added_services:
            print(
                "Expanding Docker restart to restore source and translation mounts: " + ", ".join(added_services),
                flush=True,
            )
        services = coherent_services
        invalid = sorted(set(services) - available)
        if invalid:
            raise RuntimeError(f"Runtime-coherence services are not restartable: {', '.join(invalid)}")
        update_docker_operation(
            operation["id"],
            "restarting",
            waiting_for_tests=[],
            services=services,
            source_commit=source_commit,
            backend_tree=backend_tree,
        )
        if not persistent_coordination:
            _acquire_session_lock("docker_rebuild", args.session, phase="restarting")
        kinds = _prepared_dev_image_kinds(checkout_root, services, staged) if image_source else {}
        if image_source is None:
            compose_args = ["up", "-d", "--no-deps", "--build", *services]
        elif kinds or worker_group or incoherent_services or getattr(args, "build", False):
            compose_args = ["up", "-d", "--no-deps", "--no-build", "--pull", "never",
                            "--force-recreate", *services]
        else:
            compose_args = ["restart", *services]
        with _timed_restart_phase(phase_timings_ms, "compose"):
            with dev_docker_images.compose_overlay(kinds, source_commit) as overlay:
                rc, stdout, stderr = _run_cmd_with_heartbeat(
                    _docker_compose_command(*overlay, *compose_args, checkout_root=checkout_root),
                    cwd=str(checkout_root),
                    timeout=max(120, args.timeout),
                    heartbeat=lambda: (
                        None if persistent_coordination else _acquire_session_lock("docker_rebuild", args.session, phase="restarting"),
                        update_docker_operation(operation["id"], "restarting"),
                    ),
                )
        if rc != 0:
            raise RuntimeError((stderr or stdout or "Docker Compose restart failed").strip())
        update_docker_operation(operation["id"], "verifying")
        if not persistent_coordination:
            _acquire_session_lock("docker_rebuild", args.session, phase="verifying")
        with _timed_restart_phase(phase_timings_ms, "health"):
            health = wait_for_docker_services_healthy(
                services,
                timeout=args.health_timeout,
                poll=args.poll,
                checkout_root=checkout_root,
                heartbeat=lambda: (
                    None if persistent_coordination else _acquire_session_lock("docker_rebuild", args.session, phase="verifying"),
                    update_docker_operation(operation["id"], "verifying"),
                ),
            )
        if retire:
            for service in replacements:
                _verify_worker_queues(service, checkout_root)
            rc, stdout, stderr = _run_cmd_with_heartbeat(
                _docker_compose_command(
                    "stop", "--timeout", str(DOCKER_SETUP_GATED_STOP_TIMEOUT_SECONDS),
                    *retire, checkout_root=checkout_root,
                ),
                cwd=str(checkout_root),
                timeout=DOCKER_SETUP_GATED_STOP_TIMEOUT_SECONDS + 120,
                heartbeat=lambda: (
                    None if persistent_coordination else _acquire_session_lock(
                        "docker_rebuild", args.session, phase="verifying",
                    ),
                    update_docker_operation(operation["id"], "verifying"),
                ),
            )
            if rc:
                raise RuntimeError((stderr or stdout or "Could not retire the previous worker service").strip())
        provenance = {"retired": tuple(retire)} if retire else {}
        _record_product_runtime_services(services, checkout_root, source_commit, backend_tree, **provenance)
        completed = update_docker_operation(operation["id"], "completed", health=health, retired_services=retire)
        print(
            f"Docker restart {completed['id']} completed for {', '.join(services)}; "
            "all services are running and healthy."
        )
    except BaseException as exc:
        try:
            update_docker_operation(
                operation["id"],
                "failed",
                error=str(exc) or type(exc).__name__,
            )
        except Exception:
            pass
        raise
    finally:
        try:
            print("Docker restart phase timings (ms): " + json.dumps({
                **phase_timings_ms,
                "total": round((time.monotonic() - timing_started) * 1000, 1),
            }, sort_keys=True), flush=True)
        except Exception:
            pass  # Observability cannot change restart success or failure.
        if translation_selection_token is not None:
            _PRODUCT_TRANSLATION_SELECTION_ALLOWED.reset(translation_selection_token)
        if lock_acquired:
            _release_session_lock("docker_rebuild", released_by=args.session)


def cmd_docker_run_setup(args: argparse.Namespace) -> None:
    """Drain dependent tests and run allowlisted one-shot setup services."""
    services = sorted(set(args.service))
    accountability_only = getattr(args, "accountability_only", False)
    storage_query_indexes_only = getattr(args, "storage_query_indexes_only", False)
    if accountability_only and storage_query_indexes_only:
        raise RuntimeError("--accountability-only and --storage-query-indexes-only are mutually exclusive")
    if accountability_only and (services != ["cms-setup"] or len(args.service) != 1):
        raise RuntimeError("--accountability-only requires exactly one cms-setup service")
    if storage_query_indexes_only and (services != ["cms-setup"] or len(args.service) != 1):
        raise RuntimeError("--storage-query-indexes-only requires exactly one cms-setup service")
    checkout_root = _docker_checkout_root(args.session)
    available = available_docker_setup_services(checkout_root)
    invalid = sorted(set(services) - available)
    if invalid:
        raise RuntimeError(
            f"Services are not setup-runnable: {', '.join(invalid)}. "
            f"Available setup services: {', '.join(sorted(available))}"
        )

    image_source, staged = _prestage_dev_runtime_images(args, checkout_root, services, restart=False)
    operation = request_docker_restart(args.session, services)
    lock_acquired = False
    translation_selection_token = None
    persistent_coordination = _persistent_coordination_enabled()
    try:
        wait_for_docker_operation_admitted(operation["id"], timeout=args.timeout, poll=args.poll)
        if not persistent_coordination:
            _wait_and_acquire_session_lock(
                "docker_rebuild",
                args.session,
                phase="draining_tests",
                timeout=args.timeout,
                poll=args.poll,
                heartbeat=lambda: update_docker_operation(operation["id"], "admitted"),
            )
            lock_acquired = True

        def heartbeat() -> None:
            if not persistent_coordination:
                _acquire_session_lock("docker_rebuild", args.session, phase="draining_tests")
            update_docker_operation(operation["id"], "draining_tests")

        wait_for_docker_test_leases(
            operation["id"],
            timeout=args.timeout,
            poll=args.poll,
            heartbeat=heartbeat,
        )
        translation_selection_token = _PRODUCT_TRANSLATION_SELECTION_ALLOWED.set(True)
        checkout_root = _refresh_docker_source(image_source)
        source_commit = _current_git_sha(checkout_root)
        if checkout_root.resolve() == PRODUCT_RUNTIME_CHECKOUT.resolve():
            product_runtime_translations.prepare_artifact(
                checkout_root, PRODUCT_RUNTIME_TRANSLATIONS_STORE
            )
        rc, backend_tree, stderr = _run_cmd(["git", "rev-parse", "HEAD:backend"], cwd=str(checkout_root))
        if rc != 0 or not backend_tree.strip():
            raise RuntimeError(f"Could not resolve product backend source generation: {stderr}")

        update_docker_operation(
            operation["id"],
            "restarting",
            waiting_for_tests=[],
            services=services,
            source_commit=source_commit,
            backend_tree=backend_tree.strip(),
            action="run-setup",
        )
        if not persistent_coordination:
            _acquire_session_lock("docker_rebuild", args.session, phase="restarting")

        kinds = _prepared_dev_image_kinds(checkout_root, services, staged) if image_source else {}
        for service in services:
            compose_args = ["run", "--rm"]
            compose_args.extend(["--no-deps", "--pull", "never"] if image_source else ["--build"])
            compose_args.append(service)
            if accountability_only:
                compose_args.extend(["python", "setup_schemas.py", "--accountability-only"])
            elif storage_query_indexes_only:
                compose_args.extend(["python", "setup_schemas.py", "--storage-query-indexes-only"])
            with dev_docker_images.compose_overlay(kinds, source_commit) as overlay:
                rc, stdout, stderr = _run_cmd_with_heartbeat(
                    _docker_compose_command(*overlay, *compose_args, checkout_root=checkout_root),
                    cwd=str(checkout_root),
                    timeout=max(120, args.timeout),
                    heartbeat=lambda: (
                        None if persistent_coordination else _acquire_session_lock("docker_rebuild", args.session, phase="restarting"),
                        update_docker_operation(operation["id"], "restarting"),
                    ),
                )
            if rc != 0:
                raise RuntimeError((stderr or stdout or f"Docker setup run failed for {service}").strip())

        completed = update_docker_operation(operation["id"], "completed")
        print(
            f"Docker setup run {completed['id']} completed for {', '.join(services)}."
        )
    except BaseException as exc:
        try:
            update_docker_operation(
                operation["id"],
                "failed",
                error=str(exc) or type(exc).__name__,
            )
        except Exception:
            pass
        raise
    finally:
        if translation_selection_token is not None:
            _PRODUCT_TRANSLATION_SELECTION_ALLOWED.reset(translation_selection_token)
        if lock_acquired:
            _release_session_lock("docker_rebuild", released_by=args.session)


def cmd_docker(args: argparse.Namespace) -> None:
    try:
        if args.docker_action == "restart":
            cmd_docker_restart(args)
            return
        if args.docker_action == "run-setup":
            cmd_docker_run_setup(args)
            return
        if args.docker_action == "backup":
            cmd_docker_backup(args)
            return
    except RuntimeError as exc:
        print(f"Docker operation failed: {exc}", file=sys.stderr)
        sys.exit(1)
    raise RuntimeError(f"Unknown Docker action: {args.docker_action}")












def _health_lease_key(url: str) -> str:
    return f"api-health-{_health_url_key(url)}"


def _health_owner_key(session_id: str) -> str:
    """Use a restart-stable incident owner instead of a short-lived waiter PID."""
    return f"health-session:{session_id or 'manual'}"











def _active_lock_snapshot(lock_type: str) -> dict:
    """Return the active lock snapshot, or an empty dict when available/stale."""
    if lock_type == "docker_rebuild" and _persistent_coordination_enabled():
        operation = _persistent_active_docker_operation()
        if operation:
            return {
                "status": "IN_PROGRESS",
                "claimed_by": operation.get("session_id") or operation.get("id") or "persistent-docker",
                "phase": operation.get("status") or "queued",
                "since": operation.get("requested_at") or "",
                "last_updated": operation.get("updated_at") or operation.get("started_at") or operation.get("requested_at") or "",
                "commit_sha": "",
            }
        return {}
    data = _load_sessions()
    lock = data.get("locks", {}).get(lock_type, {})
    if _is_lock_active(lock, lock_type):
        return dict(lock)
    return {}


def _set_session_resource_wait(session_id: str, lock_type: str, lock: dict) -> None:
    """Publish a renewable, privacy-minimal resource wait for status consumers."""
    if not session_id:
        return

    def update(data: dict) -> None:
        sessions = data.setdefault("sessions", {})
        repository_session_id = session_id if session_id in sessions else ""
        if not repository_session_id:
            return
        session = sessions[repository_session_id]
        session["resource_wait"] = {
            "status": "waiting",
            "resource": lock_type,
            "owner_session_id": str(lock.get("claimed_by") or ""),
            "owner_phase": str(lock.get("phase") or ""),
            "heartbeat_at": _now_iso(),
            "waiter_pid": os.getpid(),
        }
        session["last_active"] = session["resource_wait"]["heartbeat_at"]

    _mutate_sessions(update)


def _clear_session_resource_wait(session_id: str, lock_type: str) -> None:
    """Clear only the matching wait so an older waiter cannot erase a newer one."""
    if not session_id:
        return

    def update(data: dict) -> None:
        for candidate_id, session in data.setdefault("sessions", {}).items():
            if candidate_id != session_id:
                continue
            wait = session.get("resource_wait")
            if isinstance(wait, dict) and wait.get("resource") == lock_type and wait.get("waiter_pid") == os.getpid():
                session.pop("resource_wait", None)
            return

    _mutate_sessions(update)


def _prune_stale_resource_waits(data: dict) -> int:
    """Remove durable wait markers whose waiter died or stopped heartbeating."""
    removed = 0
    for session in data.get("sessions", {}).values():
        if not isinstance(session, dict):
            continue
        wait = session.get("resource_wait")
        if not isinstance(wait, dict) or wait.get("status") != "waiting":
            continue
        heartbeat_at = str(wait.get("heartbeat_at") or "")
        try:
            waiter_pid = int(wait.get("waiter_pid") or 0)
        except (TypeError, ValueError):
            waiter_pid = 0
        heartbeat_stale = not heartbeat_at or _minutes_since(heartbeat_at) > 3
        waiter_dead = waiter_pid > 0 and not _process_is_alive(waiter_pid)
        if heartbeat_stale or waiter_dead:
            session.pop("resource_wait", None)
            removed += 1
    return removed


def _health_url_key(url: str) -> str:
    """Return a compact sessions.json key for a health URL."""
    return hashlib.sha256(url.strip().encode("utf-8")).hexdigest()[:16]


def _probe_health_url(url: str, *, timeout: int = API_HEALTH_PROBE_TIMEOUT_SECONDS) -> dict:
    """Probe a shared runtime health URL without raising on 5xx/connection errors."""
    request = urllib.request.Request(
        url,
        headers={"User-Agent": "OpenMates-sessions-health-wait/1.0"},
        method="GET",
    )
    try:
        with urllib.request.urlopen(request, timeout=max(1, timeout)) as response:  # noqa: S310
            status_code = int(response.getcode() or 0)
            return {"ok": 200 <= status_code < 300, "status_code": status_code, "error": ""}
    except urllib.error.HTTPError as exc:
        return {"ok": False, "status_code": int(exc.code or 0), "error": str(exc.reason or exc)}
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        return {"ok": False, "status_code": 0, "error": str(getattr(exc, "reason", None) or exc)}


def _resource_wait_repository_session_id(data: dict, session_reference: str) -> str:
    """Resolve repository identity without consulting retired transcript stores."""
    return session_reference if session_reference in data.get("sessions", {}) else ""


def _health_incident_live(incident: dict | None) -> bool:
    """Return whether a health incident still has a live owner."""
    if not isinstance(incident, dict) or incident.get("status") != "investigating":
        return False
    heartbeat_at = str(incident.get("heartbeat_at") or "")
    heartbeat_stale = not heartbeat_at or (_minutes_since(heartbeat_at) * 60) > API_HEALTH_INCIDENT_STALE_SECONDS
    try:
        owner_pid = int(incident.get("owner_pid") or 0)
    except (TypeError, ValueError):
        owner_pid = 0
    owner_dead = (
        owner_pid > 0
        and incident.get("owner_host") == socket.gethostname()
        and not _process_is_alive(owner_pid)
    )
    return not heartbeat_stale and not owner_dead


def _claim_api_health_incident(session_id: str, url: str, probe: dict) -> dict:
    """Elect exactly one live chat to investigate a shared API health failure."""

    def mutate(data: dict) -> dict:
        incidents = _infrastructure_state(data).setdefault("health_incidents", {})
        key = _health_url_key(url)
        now = _now_iso()
        owner_session_id = _resource_wait_repository_session_id(data, session_id) or session_id or "manual"
        current = incidents.get(key)
        current_owner = str(current.get("owner_session_id") or "") if isinstance(current, dict) else ""
        same_owner = (
            isinstance(current, dict)
            and current_owner == owner_session_id
            and current.get("owner_host") == socket.gethostname()
        )
        if _health_incident_live(current) and not same_owner:
            current["last_observed_at"] = now
            current["last_status_code"] = int(probe.get("status_code") or 0)
            current["last_error"] = str(probe.get("error") or "")
            return {"owned": False, "incident": dict(current)}
        incident = {
            "status": "investigating",
            "url": url,
            "key": key,
            "owner_session_id": owner_session_id,
            "owner_pid": os.getpid(),
            "owner_host": socket.gethostname(),
            "claimed_at": str(current.get("claimed_at") or now) if isinstance(current, dict) and same_owner else now,
            "heartbeat_at": now,
            "last_status_code": int(probe.get("status_code") or 0),
            "last_error": str(probe.get("error") or ""),
        }
        incidents[key] = incident
        return {"owned": True, "incident": dict(incident)}

    return _mutate_sessions(mutate)


def _clear_api_health_incident(url: str) -> None:
    """Clear an API health incident once the shared health probe is green again."""

    def mutate(data: dict) -> None:
        incidents = _infrastructure_state(data).setdefault("health_incidents", {})
        incidents.pop(_health_url_key(url), None)

    _mutate_sessions(mutate)


def cmd_wait_lock(args: argparse.Namespace) -> None:
    """Wait for a shared lock to become available instead of verbally pausing."""
    lock_type = _normalize_lock_type(args.type)
    if lock_type not in ("docker_rebuild", "vercel_deploy"):
        print(f"Error: Unknown lock type '{args.type}'.", file=sys.stderr)
        sys.exit(1)

    follow = bool(getattr(args, "follow", False))
    timeout = args.timeout
    if timeout is None and not follow:
        timeout = _lock_stale_minutes(lock_type) * 60
    poll = max(1, args.poll)
    deadline = None if timeout is None else time.time() + max(0, timeout)
    last_report = 0.0
    last_owner_signature: tuple[str, str] | None = None

    try:
        while True:
            lock = _active_lock_snapshot(lock_type)
            if not lock:
                print(json.dumps({
                    "signal": "OPENMATES_WAIT_READY",
                    "resource": lock_type,
                    "session_id": args.session or "",
                    "operation_type": "resource_ready",
                    "operation_key": lock_type,
                    "next_action": "Continue the exact operation interrupted by this resource wait without redoing completed work.",
                }, sort_keys=True))
                print(f"Lock '{lock_type}' is available; continue the interrupted operation in this chat.")
                return

            _set_session_resource_wait(args.session or "", lock_type, lock)
            now = time.time()
            if deadline is not None and now >= deadline:
                print(_format_lock_block_message(lock_type, lock), file=sys.stderr)
                print(
                    f"Timed out after {timeout}s waiting for lock '{lock_type}'. "
                    "Do not force-unlock unless you have confirmed the other deploy/test is inactive.",
                    file=sys.stderr,
                )
                sys.exit(1)

            owner_signature = (str(lock.get("claimed_by") or ""), str(lock.get("phase") or ""))
            if owner_signature != last_owner_signature or last_report == 0.0 or now - last_report >= 60:
                commit = str(lock.get("commit_sha") or "")[:9]
                commit_text = f", commit {commit}" if commit else ""
                print(
                    f"Waiting for lock '{lock_type}' held by {lock.get('claimed_by', '?')}"
                    f"{commit_text}, phase {lock.get('phase', '?')}...",
                    flush=True,
                )
                last_report = now
                last_owner_signature = owner_signature

            sleep_for = poll if deadline is None else min(poll, max(1, int(deadline - now)))
            time.sleep(sleep_for)
    finally:
        _clear_session_resource_wait(args.session or "", lock_type)




def cmd_wait_health(args: argparse.Namespace) -> None:
    """Wait for shared API health or elect one chat to investigate a real incident."""
    url = (args.url or API_HEALTH_DEFAULT_URL).strip()
    follow = bool(getattr(args, "follow", False))
    timeout = args.timeout
    if timeout is None and not follow:
        timeout = API_HEALTH_INCIDENT_STALE_SECONDS
    poll = max(1, args.poll)
    probe_timeout = max(1, args.probe_timeout)
    deadline = None if timeout is None else time.time() + max(0, timeout)
    last_report = 0.0
    last_owner_signature: tuple[str, str] | None = None
    health_resource = "api_health"

    try:
        while True:
            probe = _probe_health_url(url, timeout=probe_timeout)
            if probe.get("ok"):
                _clear_api_health_incident(url)
                print(json.dumps({"signal": "OPENMATES_HEALTH_READY", "url": url, "session_id": args.session or ""}, sort_keys=True))
                print(f"Health URL {url} is ready; continue the interrupted operation in this chat.")
                return

            docker_lock = _active_lock_snapshot("docker_rebuild")
            if docker_lock:
                _set_session_resource_wait(args.session or "", health_resource, docker_lock)
                owner_signature = (
                    str(docker_lock.get("claimed_by") or ""),
                    str(docker_lock.get("phase") or ""),
                )
                owner_text = str(docker_lock.get("claimed_by") or "?")
                phase_text = str(docker_lock.get("phase") or "?")
                waiting_text = (
                    f"Waiting for API health {url}; Docker/runtime operation held by "
                    f"{owner_text}, phase {phase_text}. "
                    f"Last health status: {probe.get('status_code') or probe.get('error') or 'unavailable'}."
                )
            else:
                claim = _claim_api_health_incident(args.session or "", url, probe)
                incident = claim.get("incident") if isinstance(claim.get("incident"), dict) else {}
                if claim.get("owned"):
                    print(
                        json.dumps(
                            {
                                "signal": "OPENMATES_HEALTH_INVESTIGATE",
                                "url": url,
                                "session_id": incident.get("owner_session_id") or args.session or "",
                                "status_code": probe.get("status_code") or 0,
                                "error": probe.get("error") or "",
                            },
                            sort_keys=True,
                        )
                    )
                    print(
                        "No active Docker/runtime operation owns this health failure. "
                        "This chat is the single API-health investigator; diagnose or restart through "
                        "python3 scripts/sessions.py docker restart --session "
                        f"{args.session or '<repository-session-id>'} --service api [--build]. "
                        "Other chats should keep waiting for OPENMATES_HEALTH_READY.",
                    )
                    return
                _set_session_resource_wait(
                    args.session or "",
                    health_resource,
                    {
                        "claimed_by": incident.get("owner_session_id") or "api-health-investigator",
                        "phase": "health_investigating",
                    },
                )
                owner_signature = (
                    str(incident.get("owner_session_id") or ""),
                    "health_investigating",
                )
                waiting_text = (
                    f"Waiting for API health {url}; incident investigator is "
                    f"{incident.get('owner_session_id') or '?'}. "
                    f"Last health status: {probe.get('status_code') or probe.get('error') or 'unavailable'}."
                )

            now = time.time()
            if deadline is not None and now >= deadline:
                print(
                    f"Timed out after {timeout}s waiting for API health {url}. "
                    "If no Docker operation or health investigator is live, rerun wait-health so one chat can take over.",
                    file=sys.stderr,
                )
                sys.exit(1)

            if owner_signature != last_owner_signature or last_report == 0.0 or now - last_report >= 60:
                print(waiting_text, flush=True)
                last_report = now
                last_owner_signature = owner_signature

            sleep_for = poll if deadline is None else min(poll, max(1, int(deadline - now)))
            time.sleep(sleep_for)
    finally:
        _clear_session_resource_wait(args.session or "", health_resource)


def _wait_and_acquire_session_lock(
    lock_type: str,
    session_id: str,
    *,
    commit_sha: str = "",
    phase: str = "",
    timeout: int | None = None,
    poll: int = 30,
    heartbeat=None,
) -> bool:
    """Wait for a shared lock and acquire it in the same loop to avoid races."""
    if timeout is None:
        timeout = _lock_stale_minutes(lock_type) * 60
    poll = max(1, poll)
    deadline = time.time() + max(0, timeout)
    last_report = 0.0
    last_error = ""
    holder = {"holder": _lock_holder()} if lock_type == "vercel_deploy" else {}

    while True:
        try:
            return _acquire_session_lock(lock_type, session_id, commit_sha=commit_sha, phase=phase, **holder)
        except RuntimeError as exc:
            last_error = str(exc)
            if heartbeat:
                heartbeat()

        now = time.time()
        if now >= deadline:
            raise RuntimeError(
                f"{last_error}\nTimed out after {timeout}s waiting for lock '{lock_type}'. "
                "No commit was created. Do not force-unlock unless you have confirmed "
                "the other deploy/test is inactive."
            )

        if last_report == 0.0 or now - last_report >= 60:
            lock = _active_lock_snapshot(lock_type)
            if lock:
                commit = str(lock.get("commit_sha") or "")[:9]
                commit_text = f", commit {commit}" if commit else ""
                print(
                    f"Waiting for lock '{lock_type}' held by {lock.get('claimed_by', '?')}"
                    f"{commit_text}, phase {lock.get('phase', '?')}..."
                )
            last_report = now

        time.sleep(min(poll, max(1, int(deadline - now))))


LINT_TIMEOUT = 600  # svelte-check runs in E2B, about 2 min per package (TASK-1761)


def _get_lint_flags(files: list[str]) -> list[str]:
    """Determine lint_changed.sh flags based on file extensions."""
    flags = []
    exts = {os.path.splitext(f)[1] for f in files}
    if ".py" in exts:
        flags.append("--py")
    if ".ts" in exts:
        flags.append("--ts")
    if ".svelte" in exts:
        flags.append("--svelte")
    if ".yml" in exts or ".yaml" in exts:
        flags.append("--yml")
    if ".swift" in exts:
        flags.append("--swift")
    if ".css" in exts:
        flags.append("--css")
    if ".html" in exts:
        flags.append("--html")
    return flags


def _touches_rust_migration_inputs(files: list[str]) -> bool:
    """Return True when any path is an input of scripts/rust_migration_yaml.py."""
    try:
        from scripts.rust_migration_inputs import is_rust_migration_input
    except ModuleNotFoundError:
        from rust_migration_inputs import is_rust_migration_input
    return any(is_rust_migration_input(f) for f in files)


def _rust_migration_yaml_check(files: list[str], *, checkout_root: Path | None = None) -> tuple[int, str, str]:
    """Validate docs/migration/rust YAML (incl. performance-history) when Rust-migration inputs change."""
    if not _touches_rust_migration_inputs(files):
        return 0, "", ""
    root = checkout_root or CONTROL_PLANE_ROOT
    rc, out, err = _run_cmd(
        ["python3", "scripts/rust_migration_yaml.py", "--check"], cwd=str(root), timeout=120
    )
    if rc == 0:
        return 0, "Rust migration YAML: ok (rust_migration_yaml.py --check)\n", err
    hint = (
        "\nRust migration YAML check failed. Fix: edit the curated source (docs/migration/rust/*-lanes.yml, "
        "curated/spec-links, or the perf-history entry via scripts/record_perf_measurement.py), then run "
        "`python3 scripts/rust_migration_yaml.py` to regenerate and re-verify with "
        "`python3 scripts/rust_migration_yaml.py --check`. Never hand-edit generated files.\n"
    )
    return rc, out, err + hint


def _feature_overview_check(files: list[str], *, checkout_root: Path | None = None) -> tuple[int, str, str]:
    """Validate specifications/features.yml when a feature, app, flag or test input changes."""
    root = checkout_root or CONTROL_PLANE_ROOT
    script = root / "scripts" / "feature_overview.py"
    if not script.exists():
        return 0, "", ""
    if not any(_should_regenerate_specification_artifacts([path]) for path in files):
        return 0, "", ""
    # Drift is skipped: deploy rebuilds the generated view in the integration checkout.
    rc, out, err = _run_cmd([sys.executable, str(script), "--check", "--no-drift"], cwd=str(root), timeout=120)
    if rc == 0:
        return 0, "Feature overview: ok (feature_overview.py --check)\n", err
    hint = (
        "\nFeature overview check failed. Every Specification and backend app needs an entry in "
        "specifications/features.yml; surfaces hold intents (tested/live are derived from tests and CI results). "
        "Update the entry in the same commit (stub: python3 scripts/feature_overview.py suggest <spec-id|app:id>).\n"
    )
    return rc, out, err + hint


def _run_lint(files: list[str], *, checkout_root: Path | None = None) -> tuple[int, str, str]:
    """Run linter on specific files. Returns (returncode, stdout, stderr)."""
    mig_rc, mig_out, mig_err = _rust_migration_yaml_check(files, checkout_root=checkout_root)
    if mig_rc != 0:
        return mig_rc, mig_out, mig_err
    feat_rc, feat_out, feat_err = _feature_overview_check(files, checkout_root=checkout_root)
    if feat_rc != 0:
        return feat_rc, mig_out + feat_out, mig_err + feat_err
    mig_out, mig_err = mig_out + feat_out, mig_err + feat_err
    lint_flags = _get_lint_flags(files)
    if not lint_flags:
        return 0, mig_out, mig_err
    rc, out, err = _run_lint_flags(files, lint_flags, checkout_root=checkout_root)
    return rc, mig_out + out, mig_err + err


def _run_lint_flags(files: list[str], lint_flags: list[str], *, checkout_root: Path | None = None) -> tuple[int, str, str]:
    path_args: list[str] = []
    for f in files:
        path_args += ["--path", f]
    cmd = ["./scripts/lint_changed.sh"] + lint_flags + path_args
    # Large diffs (hundreds of files) legitimately need more than the base budget.
    timeout = int(os.environ.get("OPENMATES_LINT_TIMEOUT", LINT_TIMEOUT + 4 * len(files)))
    return _run_cmd(cmd, cwd=str(checkout_root or CONTROL_PLANE_ROOT), timeout=timeout)



def _has_frontend_files(files: list) -> bool:
    """Return True if any of the given file paths touch the frontend package."""
    return any(f.startswith("frontend/") for f in files)


def _visual_smoke_ui_files(files: list[str]) -> list[str]:
    """Return changed runtime UI files that may need deployed visual smoke."""
    return [
        f for f in files
        if VISUAL_SMOKE_UI_PATH_RE.search(f)
        and "/tests/" not in f
        and "/__tests__/" not in f
        and not f.endswith((".test.ts", ".spec.ts"))
    ]


def _requires_visual_smoke(files: list[str]) -> bool:
    """Return whether changed files need deployed laptop/mobile UI review."""
    ui_files = _visual_smoke_ui_files(files)
    if not ui_files:
        return False
    if any(VISUAL_SMOKE_PLAN_PATH_RE.search(f) for f in files):
        return True
    if len(ui_files) >= 2:
        return True
    return any(VISUAL_SMOKE_HIGH_RISK_RE.search(Path(f).name) for f in ui_files)


def _commit_matches(record_commit: str, expected_commit: str | None) -> bool:
    if not expected_commit:
        return True
    if not record_commit:
        return False
    return record_commit.startswith(expected_commit) or expected_commit.startswith(record_commit)


def _visual_smoke_artifact_problems(run_id: str) -> list[str]:
    """Inspect local Playwright visual-smoke summary artifacts when available."""
    if not run_id or ":" in run_id:
        return []
    summary_path = Path(run_id)
    if not summary_path.is_absolute():
        summary_path = PROJECT_ROOT / summary_path
    if not summary_path.is_file() or summary_path.name != "summary.json":
        return []
    try:
        summary = json.loads(summary_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        return [f"could not parse Playwright visual-smoke summary {run_id}: {exc}"]

    problems: list[str] = []
    if summary.get("result") != "passed":
        problems.append(f"Playwright visual-smoke artifact result is {summary.get('result')!r}")
    viewports = _normalize_visual_smoke_viewports(summary.get("viewports") or [])
    if not VISUAL_SMOKE_REQUIRED_VIEWPORTS.issubset(viewports):
        problems.append("Playwright visual-smoke artifact is missing laptop and mobile viewports")
    for index, record in enumerate(summary.get("records") or []):
        if not isinstance(record, dict):
            continue
        record_problems = record.get("problems") or []
        if record_problems:
            problems.append(f"record {index} problems: {' | '.join(str(item) for item in record_problems[:3])}")
        console_errors = record.get("consoleErrors") or []
        if console_errors:
            problems.append(f"record {index} console errors: {' | '.join(str(item) for item in console_errors[:3])}")
    return problems


def _visual_smoke_pass_record_problems(record: dict) -> list[str]:
    problems: list[str] = []
    summary = str(record.get("summary") or "").strip()
    if not summary:
        problems.append("missing summary")
    elif not _visual_smoke_summary_has_review(summary):
        problems.append("summary must state screenshot review, defects, and accepted differences")
    if not (record.get("urls") or record.get("url")):
        problems.append("missing reviewed URL")
    if not (str(record.get("run_id") or "").strip() or record.get("screenshots")):
        problems.append("missing run_id or screenshot artifact")
    if not VISUAL_SMOKE_REQUIRED_VIEWPORTS.issubset(
        _normalize_visual_smoke_viewports(record.get("viewports") or record.get("viewport"))
    ):
        problems.append("missing laptop and mobile viewports")
    problems.extend(_visual_smoke_artifact_problems(str(record.get("run_id") or "")))
    return problems


def _latest_visual_smoke_record(session: dict, expected_commit: str | None = None) -> dict | None:
    records = session.get("visual_smoke")
    if not isinstance(records, list):
        return None
    for record in reversed(records):
        if not isinstance(record, dict):
            continue
        status = str(record.get("status") or "").strip()
        if status not in VISUAL_SMOKE_PASS_STATUSES:
            continue
        if status == "skipped" and not str(record.get("reason") or record.get("summary") or "").strip():
            continue
        if status == "passed" and _visual_smoke_pass_record_problems(record):
            continue
        if _commit_matches(str(record.get("subject_commit") or ""), expected_commit):
            return record
    return None


def _record_visual_smoke_skip(session: dict, reason: str, commit_sha: str | None = None) -> None:
    session.setdefault("visual_smoke", []).append(
        {
            "status": "skipped",
            "reason": reason,
            "summary": reason,
            "subject_commit": commit_sha or _current_head(),
            "timestamp": _now_iso(),
        }
    )


def _proof_video_delivery_required() -> bool:
    return False


def _proof_video_runtime_files(files: list[str]) -> list[str]:
    has_test_recording_cleanup = any(
        f == "backend/core/api/app/routes/test_recordings.py"
        or f.startswith("frontend/apps/web_app/src/routes/tests/")
        for f in files
    )
    if has_test_recording_cleanup:
        files = [f for f in files if f not in PROOF_VIDEO_DEV_TEST_RECORDING_CLEANUP_PATHS]
    return [
        f
        for f in files
        if PROOF_VIDEO_PRODUCT_PATH_RE.search(f)
        and "/tests/" not in f
        and "/__tests__/" not in f
        and not f.endswith((".test.ts", ".spec.ts", ".md"))
    ]


def _playwright_spec_requires_proof_video(file: str) -> bool:
    try:
        text = (PROJECT_ROOT / file).read_text(encoding="utf-8")
    except OSError:
        return True
    match = PROOF_VIDEO_NOT_REQUIRED_RE.search(text)
    return not (match and match.group(1) in PROOF_VIDEO_NOT_REQUIRED_REASONS)


def _requires_proof_video(session: dict, files: list[str]) -> bool:
    """Proof videos are an explicit deliverable, never inferred from feature mode."""
    relevant = _proof_video_runtime_files(files) or any(
        PROOF_VIDEO_E2E_PATH_RE.search(path) or PROOF_VIDEO_EXAMPLE_CHAT_PATH_RE.search(path)
        for path in files
    )
    return bool(session.get("proof_video_required") and relevant)


def _proof_video_manifest_problems(
    manifest: dict,
    *,
    delivery_required: bool,
    run_dir: Path | None = None,
) -> list[str]:
    problems: list[str] = []
    if manifest.get("privacy", {}).get("status") not in PROOF_VIDEO_PRIVACY_ACCEPTED_STATUSES:
        problems.append("proof privacy state is not finalized")
    review = manifest.get("review") if isinstance(manifest.get("review"), dict) else {}
    if review.get("status") != "passed":
        problems.append("frame review has not passed")
    elif run_dir is not None:
        try:
            try:
                from scripts.spec_demo import require_review_receipt_integrity
            except ModuleNotFoundError:
                from spec_demo import require_review_receipt_integrity

            publication = manifest.get("publication") if isinstance(manifest.get("publication"), dict) else {}
            require_review_receipt_integrity(
                run_dir,
                manifest,
                verify_video=publication.get("status") != "delivered",
            )
        except Exception as exc:
            problems.append(f"invalid frame-review receipt: {exc}")
    if not isinstance(review.get("attempt_count"), int) or review.get("attempt_count", 0) < 1:
        problems.append("missing review attempt count")
    audio = manifest.get("narration_audio") if isinstance(manifest.get("narration_audio"), dict) else {}
    video_metadata = manifest.get("video_metadata") if isinstance(manifest.get("video_metadata"), dict) else {}
    audio_status = audio.get("status")
    if audio_status not in {"passed", "not_required"}:
        problems.append("narration audio must be passed or intentionally disabled")
    if audio_status == "passed":
        if audio.get("provider") != "elevenlabs" or audio.get("model") != "eleven_flash_v2_5":
            problems.append("narration audio must use ElevenLabs eleven_flash_v2_5")
        if not str(audio.get("path") or "").strip() or not str(audio.get("sha256") or "").startswith("sha256:"):
            problems.append("narration audio provenance is incomplete")
        if video_metadata.get("has_audio") is not True:
            problems.append("rendered video is missing requested narration audio")
    device_profile = str(video_metadata.get("device_profile") or "")
    if device_profile:
        expected_size = PROOF_VIDEO_DEVICE_PROFILES.get(device_profile)
        if expected_size is None:
            problems.append(f"unknown proof-video device profile: {device_profile}")
        elif (video_metadata.get("width"), video_metadata.get("height")) != expected_size:
            problems.append(f"{device_profile} proof video must be {expected_size[0]}x{expected_size[1]}")
        if video_metadata.get("target_width") != video_metadata.get("width") or video_metadata.get("target_height") != video_metadata.get("height"):
            problems.append("proof-video target dimensions do not match rendered dimensions")
        black_bar = video_metadata.get("black_bar_scan_status")
        if not isinstance(black_bar, dict) or black_bar.get("status") != "passed":
            problems.append("proof-video black-bar scan has not passed")
    captions = manifest.get("captions")
    if not isinstance(captions, list) or not captions:
        problems.append("caption evidence is missing")
    publication = manifest.get("publication") if isinstance(manifest.get("publication"), dict) else {}
    if delivery_required and publication.get("status") != "delivered":
        problems.append("agent response-media proof embed has not completed")
    return problems


def _proof_video_record_problems(record: dict, expected_commit: str | None) -> list[str]:
    problems: list[str] = []
    if record.get("status") not in PROOF_VIDEO_PASS_STATUSES:
        problems.append("record is not passed")
    if not _commit_matches(str(record.get("subject_commit") or ""), expected_commit):
        problems.append("subject commit does not match")
    manifest_value = str(record.get("manifest_path") or "").strip()
    if not manifest_value:
        problems.append("missing manifest_path")
        return problems
    manifest_path = Path(manifest_value)
    if not manifest_path.is_absolute():
        manifest_path = PROJECT_ROOT / manifest_path
    if not manifest_path.is_file():
        problems.append("manifest_path does not exist")
        return problems
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        problems.append(f"could not parse manifest: {exc}")
        return problems
    problems.extend(
        _proof_video_manifest_problems(
            manifest,
            delivery_required=_proof_video_delivery_required(),
            run_dir=manifest_path.parent,
        )
    )
    return problems


def _latest_proof_video_record(session: dict, expected_commit: str | None = None) -> dict | None:
    records = session.get("proof_videos")
    if not isinstance(records, list):
        return None
    for record in reversed(records):
        if isinstance(record, dict) and not _proof_video_record_problems(record, expected_commit):
            return record
    return None


def _pending_proof_video_records_requiring_proof(session: dict) -> list[dict]:
    records = session.get("proof_video_pending")
    if not isinstance(records, list):
        return []
    requiring_proof: list[dict] = []
    for record in records:
        if not isinstance(record, dict):
            continue
        files = record.get("files")
        if not isinstance(files, list) or not all(isinstance(file, str) for file in files):
            requiring_proof.append(record)
            continue
        if _requires_proof_video(session, files):
            requiring_proof.append(record)
    return requiring_proof


def _proof_video_manifest_record(run_dir: Path, manifest: dict[str, Any]) -> dict[str, Any]:
    review = manifest.get("review") if isinstance(manifest.get("review"), dict) else {}
    privacy = manifest.get("privacy") if isinstance(manifest.get("privacy"), dict) else {}
    publication = manifest.get("publication") if isinstance(manifest.get("publication"), dict) else {}
    audio = manifest.get("narration_audio") if isinstance(manifest.get("narration_audio"), dict) else {}
    delivery_required = _proof_video_delivery_required()
    manifest_problems = _proof_video_manifest_problems(
        manifest,
        delivery_required=delivery_required,
        run_dir=run_dir,
    )
    record = {
        "status": "passed" if not manifest_problems else "pending",
        "proof_id": manifest.get("spec_id", "session-proof"),
        "run_dir": str(run_dir),
        "manifest_path": str(run_dir / "manifest.json"),
        "subject_commit": str(manifest.get("subject_commit") or ""),
        "privacy_status": privacy.get("status", "pending"),
        "review_status": review.get("status", "pending"),
        "review_run_id": review.get("run_id", ""),
        "review_attempts": review.get("attempt_count", 0),
        "audio_status": audio.get("status", "pending"),
        "audio_provider": audio.get("provider", ""),
        "audio_model": audio.get("model", ""),
        "publication_status": publication.get("status", "pending"),
        "delivery_required": delivery_required,
        "problems": manifest_problems,
        "timestamp": _now_iso(),
    }
    blocker_media = _proof_video_blocker_media_record(run_dir, manifest)
    if blocker_media:
        record["blocker_media"] = blocker_media
    return record


def _upsert_proof_video_record(session: dict, run_dir: Path, manifest: dict[str, Any]) -> dict[str, Any]:
    record = _proof_video_manifest_record(run_dir, manifest)
    subject_commit = record.get("subject_commit")
    pending = session.get("proof_video_pending")
    if subject_commit and isinstance(pending, list):
        pending[:] = [existing for existing in pending if not isinstance(existing, dict) or existing.get("subject_commit") != subject_commit]
    records = session.setdefault("proof_videos", [])
    if not isinstance(records, list):
        session["proof_videos"] = records = []
    run_dir_text = str(run_dir)
    for index, existing in enumerate(records):
        if isinstance(existing, dict) and existing.get("run_dir") == run_dir_text:
            records[index] = record
            return record
    records.append(record)
    return record


def _enforce_proof_video_end_gate(
    sid: str,
    session: dict,
    files: list[str],
    *,
    commit_sha: str | None = None,
) -> None:
    if not _requires_proof_video(session, files):
        return
    expected_commit = commit_sha or _current_head()
    if _latest_proof_video_record(session, expected_commit):
        print("Proof video gate: PASSED")
        return
    if not _pending_proof_video_records_requiring_proof(session) and _latest_proof_video_record(session):
        print("Proof video gate: PASSED")
        return
    print("PROOF VIDEO REQUIRED — session cannot be ended yet.", file=sys.stderr)
    print("This session changed a product feature, example chat, or actively-debugged E2E proof surface.", file=sys.stderr)
    print("Create a captioned proof video with bounded frame review:", file=sys.stderr)
    print("  python3 scripts/proof_video_workflow.py start --current --spec <name>.spec.ts", file=sys.stderr)
    sys.exit(1)


def _record_proof_video_deploy_pending(
    sid: str,
    session: dict,
    files: list[str],
    *,
    commit_sha: str | None = None,
) -> None:
    if not _requires_proof_video(session, files):
        return
    expected_commit = commit_sha or _current_head()
    if _latest_proof_video_record(session, expected_commit):
        print("Proof video gate: PASSED")
        return
    record = {
        "status": "pending",
        "subject_commit": expected_commit,
        "files": sorted(files),
        "timestamp": _now_iso(),
        "next_action": "python3 scripts/proof_video_workflow.py start --current --spec <name>.spec.ts",
    }

    def update(data: dict) -> None:
        latest_session = data.get("sessions", {}).get(sid)
        if not isinstance(latest_session, dict):
            return
        records = latest_session.setdefault("proof_video_pending", [])
        if not isinstance(records, list):
            latest_session["proof_video_pending"] = records = []
        records[:] = [existing for existing in records if not isinstance(existing, dict) or existing.get("subject_commit") != expected_commit]
        records.append(record)

    _mutate_sessions(update)
    print("DEPLOYED BUT PROOF VIDEO REQUIRED — session cannot be marked complete yet.", file=sys.stderr)
    print("This deploy changed a product feature, example chat, or actively-debugged E2E proof surface.", file=sys.stderr)
    print("Create a captioned proof video with bounded frame review:", file=sys.stderr)
    print("  python3 scripts/proof_video_workflow.py start --current --spec <name>.spec.ts", file=sys.stderr)
    print("Then rerun session completion after the proof video is recorded.", file=sys.stderr)


def _enforce_visual_smoke_end_gate(
    sid: str,
    session: dict,
    files: list[str],
    *,
    skip_reason: str | None = None,
    commit_sha: str | None = None,
) -> None:
    if not _requires_visual_smoke(files):
        return
    expected_commit = commit_sha or _current_head()
    if skip_reason:
        _record_visual_smoke_skip(session, skip_reason, expected_commit)
        print(f"UI visual smoke gate: SKIPPED ({skip_reason})")
        return
    if _latest_visual_smoke_record(session, expected_commit):
        print("UI visual smoke gate: PASSED")
        return

    print("UI VISUAL SMOKE REQUIRED — session cannot be ended yet.", file=sys.stderr)
    print("This session touched larger user-visible web UI. Before ending, inspect the deployed dev URL with Playwright for:", file=sys.stderr)
    print("  - blank/error/loading-only screens, broken media/icons, raw IDs/JSON/Markdown, clipping, overlap, overflow, contrast, or covered controls", file=sys.stderr)
    print("  - implementation-related error text, console-visible failure states, slow first paint, long spinner states, or unresponsive primary interactions where practical", file=sys.stderr)
    print("Run the helper, review the screenshots, then record a pass with defects and accepted differences:", file=sys.stderr)
    print(f"  node frontend/apps/web_app/scripts/visual-smoke.mjs --url https://app.dev.openmates.org/<route> --session {sid}", file=sys.stderr)
    print(f"  python3 scripts/sessions.py visual-smoke --session {sid} --url https://app.dev.openmates.org/<route> --viewport laptop --viewport mobile --result passed --method playwright --run-id test-results/visual-smoke/<run>/summary.json --summary \"Reviewed laptop and mobile screenshots. Defects: none. Accepted differences: none.\"", file=sys.stderr)
    print("If this is truly Tier 0/non-visual, rerun with:", file=sys.stderr)
    print(f"  python3 scripts/sessions.py end --session {sid} --skip-visual-smoke \"reason\"", file=sys.stderr)
    sys.exit(1)


def _should_validate_embed_registry(files: list[str]) -> bool:
    """Return True when changed files can affect generated embed contracts."""
    return any(
        f.startswith("frontend/packages/ui/src/components/embeds/")
        or f.startswith("frontend/packages/ui/src/components/enter_message/extensions/embed_renderers/")
        or f.startswith("frontend/packages/ui/src/data/embed")
        or (f.startswith("backend/apps/") and f.endswith("/app.yml"))
        for f in files
    )


def _should_run_sdk_cleartext_gate(files: list[str]) -> bool:
    """Return True when changed files can affect public npm/pip SDK parity."""
    return any(
        f.startswith("frontend/packages/openmates-cli/src/")
        or f.startswith("packages/openmates-python/openmates/")
        or f.startswith("scripts/audit_sdk_cleartext_")
        for f in files
    )


def _get_unpushed_files() -> list[str]:
    """Return files changed by local commits that have not reached origin/dev."""
    rc, stdout, _ = _run_cmd(["git", "diff", "--name-only", "origin/dev..HEAD"])
    if rc != 0 or not stdout:
        return []
    return [line.strip() for line in stdout.splitlines() if line.strip()]


def _run_embed_registry_validation(*, checkout_root: Path | None = None) -> tuple[int, str, str]:
    """Run the generated embed registry check used by the Vercel build."""
    return _run_cmd(
        ["npm", "run", "generate-embed-registry"],
        cwd=str((checkout_root or CONTROL_PLANE_ROOT) / "frontend" / "packages" / "ui"),
        timeout=180,
    )


def _enforce_embed_registry_validation(files: list[str], *, checkout_root: Path | None = None) -> None:
    if not _should_validate_embed_registry(files):
        return
    print("Running embed registry validation (generate-embed-registry)...")
    rc, stdout, stderr = _run_embed_registry_validation(checkout_root=checkout_root)
    if rc != 0:
        print("EMBED REGISTRY VALIDATION FAILED — aborting deploy:", file=sys.stderr)
        if stdout:
            print(stdout, file=sys.stderr)
        if stderr:
            print(stderr, file=sys.stderr)
        sys.exit(1)
    print("Embed registry: PASSED")


def _should_check_generated_sdk_app_skills(files: list[str]) -> bool:
    """Return True when changed files can make generated SDK app skills stale."""
    return any(
        (f.startswith("backend/apps/") and f.endswith("/app.yml"))
        or f in {"scripts/generate_sdk_app_skills.py", "scripts/generate_rust_sdk_apps.py"}
        for f in files
    )


def _enforce_generated_sdk_app_skills(files: list[str], *, checkout_root: Path | None = None) -> None:
    """Refuse deploys whose app.yml edits leave npm/Python/Rust SDK outputs stale.

    The strict sdk-conformance gate (check_generated) fails on this drift; this
    cheap pre-deploy check catches it at the commit that introduces it.
    """
    if not _should_check_generated_sdk_app_skills(files):
        return
    root = checkout_root or CONTROL_PLANE_ROOT
    env = dict(os.environ)
    # The Rust generator formats with rustfmt; rustup installs it in ~/.cargo/bin.
    env["PATH"] = env.get("PATH", "") + os.pathsep + str(Path.home() / ".cargo" / "bin")
    print("Checking generated SDK app skills against app.yml metadata...")
    for script in ("scripts/generate_sdk_app_skills.py", "scripts/generate_rust_sdk_apps.py"):
        result = subprocess.run(
            [sys.executable, script, "--check"],
            cwd=str(root),
            env=env,
            capture_output=True,
            text=True,
            timeout=180,
        )
        if result.returncode != 0:
            print("GENERATED SDK APP SKILLS STALE — aborting deploy:", file=sys.stderr)
            print((result.stdout + result.stderr).strip(), file=sys.stderr)
            print(
                "Regenerate with: python3 scripts/generate_sdk_app_skills.py && "
                "python3 scripts/generate_rust_sdk_apps.py",
                file=sys.stderr,
            )
            sys.exit(1)
    print("Generated SDK app skills: PASSED")


def _should_check_rust_sdk_inventory(files: list[str]) -> bool:
    """Return True when changed files can alter the Rust public API inventory."""
    return any(
        (f.startswith("packages/openmates-rust/src/") and f.endswith(".rs"))
        or f in {"config/sdk-capabilities.json", "scripts/sdk_rust_inventory.py"}
        for f in files
    )


def _enforce_rust_sdk_inventory(files: list[str], *, checkout_root: Path | None = None) -> None:
    """Refuse deploys whose public Rust items are not classified in sdk-capabilities.json.

    Mirrors the strict sdk-conformance inventory-drift check without cargo/node.
    """
    if not _should_check_rust_sdk_inventory(files):
        return
    root = checkout_root or CONTROL_PLANE_ROOT
    print("Checking Rust public API inventory against config/sdk-capabilities.json...")
    result = subprocess.run(
        [sys.executable, "scripts/sdk_rust_inventory.py", "--check-matrix"],
        cwd=str(root),
        capture_output=True,
        text=True,
        timeout=120,
    )
    if result.returncode != 0:
        print("RUST SDK INVENTORY DRIFT — aborting deploy:", file=sys.stderr)
        print((result.stdout + result.stderr).strip(), file=sys.stderr)
        print(
            "Classify new names under a capability's languages.rust.api in "
            "config/sdk-capabilities.json (sorted), or remove stale ones.",
            file=sys.stderr,
        )
        sys.exit(1)
    print("Rust SDK inventory: PASSED")


def _run_sdk_cleartext_audit(
    command: list[str],
    *,
    checkout_root: Path | None = None,
) -> tuple[int, str, str]:
    return _run_cmd(command, cwd=str(checkout_root or CONTROL_PLANE_ROOT), timeout=180)


def _enforce_sdk_cleartext_gate(files: list[str], *, checkout_root: Path | None = None) -> None:
    if not _should_run_sdk_cleartext_gate(files):
        return
    checks = (
        [sys.executable, "scripts/audit_sdk_cleartext_parity.py"],
        [sys.executable, "scripts/audit_sdk_cleartext_boundary.py"],
        [sys.executable, "scripts/audit_sdk_docs_coverage.py"],
        [sys.executable, "scripts/audit_sdk_test_coverage.py"],
    )
    print("Running SDK cleartext parity/boundary audits...")
    for command in checks:
        if checkout_root is None:
            rc, stdout, stderr = _run_sdk_cleartext_audit(command)
        else:
            rc, stdout, stderr = _run_sdk_cleartext_audit(command, checkout_root=checkout_root)
        if rc != 0:
            print("SDK CLEARTEXT GATE FAILED — aborting deploy:", file=sys.stderr)
            print("  " + " ".join(command), file=sys.stderr)
            if stdout:
                print(stdout, file=sys.stderr)
            if stderr:
                print(stderr, file=sys.stderr)
            sys.exit(1)
    print("SDK cleartext gate: PASSED")


def _run_translation_validation(*, checkout_root: Path | None = None) -> tuple[int, str, str]:
    """
    Run `npm run validate:locales` inside frontend/packages/ui.
    Returns (returncode, stdout, stderr).
    Only checks that every $text() key used in source files exists in en.json —
    the fast Step 4 check that guards against the Vercel build failing.
    """
    import subprocess
    result = subprocess.run(
        ["npm", "run", "validate:locales"],
        cwd=str((checkout_root or CONTROL_PLANE_ROOT) / "frontend" / "packages" / "ui"),
        capture_output=True,
        text=True,
        timeout=120,
    )
    return result.returncode, result.stdout, result.stderr


def _run_translation_build(*, checkout_root: Path | None = None) -> tuple[int, str, str]:
    """
    Generate ignored locale JSON artifacts from YAML sources before validation.
    Returns (returncode, stdout, stderr).
    """
    import subprocess
    result = subprocess.run(
        ["npm", "run", "build:translations"],
        cwd=str((checkout_root or CONTROL_PLANE_ROOT) / "frontend" / "packages" / "ui"),
        capture_output=True,
        text=True,
        timeout=180,
    )
    return result.returncode, result.stdout, result.stderr


SPECIFICATION_GATE_MIN_TIMEOUT_SECONDS = 60
SPECIFICATION_GATE_MAX_TIMEOUT_SECONDS = 600


def _specification_gate_timeout_seconds(relevant_file_count: int) -> int:
    """Return a bounded timeout for Specification checks over large migrations."""
    return min(
        SPECIFICATION_GATE_MAX_TIMEOUT_SECONDS,
        max(SPECIFICATION_GATE_MIN_TIMEOUT_SECONDS, SPECIFICATION_GATE_MIN_TIMEOUT_SECONDS + max(0, relevant_file_count)),
    )


def _run_specification_gate(files: list[str], *, session_id: str, checkout_root: Path) -> None:
    """Block unresolved changed tests and unapproved Specification bundle hashes."""
    relevant = [
        path
        for path in files
        if path.startswith("specifications/")
        or path.startswith("docs/plans/") and Path(path).name == "plan.yml"
        or path.endswith((".spec.ts", ".test.ts", ".spec.tsx", ".test.tsx", ".spec.js", ".test.js", "Tests.swift", "_test.py"))
        or Path(path).name.startswith("test_") and path.endswith(".py")
    ]
    if not relevant:
        return
    script = checkout_root / "scripts" / "specifications.py"
    if not script.exists():
        raise RuntimeError("Specification gate unavailable: scripts/specifications.py is missing")
    cmd = [
        sys.executable,
        str(script),
        "check-changed",
        *relevant,
        "--session",
        session_id,
        "--repo-root",
        str(checkout_root),
        "--approvals-file",
        str(CONTROL_PLANE_ROOT / "scripts" / ".specifications-approvals-state.json"),
    ]
    timeout_seconds = _specification_gate_timeout_seconds(len(relevant))
    try:
        result = subprocess.run(cmd, cwd=str(checkout_root), capture_output=True, text=True, timeout=timeout_seconds)
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(
            f"SPECIFICATION GATE TIMEOUT — check-changed exceeded {timeout_seconds}s "
            f"for {len(relevant)} changed file(s)."
        ) from exc
    if result.returncode != 0:
        detail = result.stderr or result.stdout or "Specification gate failed"
        raise RuntimeError(f"SPECIFICATION GATE FAILED\n{detail.strip()}")
    print("Specification gate: PASSED")


SPECIFICATION_GENERATED_FILES = (
    "specifications/generated/registry.yml",
    "specifications/generated/assertion-index.yml",
    "specifications/generated/coverage.yml",
    "specifications/generated/features.yml",
    "specifications/generated/features.md",
)
# Non-Specification inputs of the feature overview (scripts/feature_overview.py).
FEATURE_OVERVIEW_EXTRA_INPUTS = (
    "scripts/feature_overview.py",
    "scripts/feature_overview_cells.py",
    "scripts/feature_overview_results.py",
    "frontend/packages/ui/src/data/product_features.yml",
    "frontend/packages/ui/src/i18n/sources/apps.yml",
    "backend/config/backend_config.yml",
    "backend/config/backend_config.dev.yml",
)


def _is_feature_overview_extra_input(path: str) -> bool:
    return path in FEATURE_OVERVIEW_EXTRA_INPUTS or (path.startswith("backend/apps/") and path.endswith("/app.yml"))


def _should_regenerate_specification_artifacts(files: list[str]) -> bool:
    """Return True when deploy inputs can change Specification-generated artifacts."""

    return any(
        path.startswith("specifications/")
        or path.startswith("docs/plans/") and Path(path).name == "plan.yml"
        or path.endswith((".spec.ts", ".test.ts", ".spec.tsx", ".test.tsx", ".spec.js", ".test.js", "Tests.swift", "_test.py"))
        or Path(path).name.startswith("test_") and path.endswith(".py")
        or _is_feature_overview_extra_input(path)
        for path in files
    )


def _regenerate_specification_artifacts_for_deploy(files: list[str], *, checkout_root: Path) -> list[str]:
    """Regenerate and stage Specification artifacts inside a disposable deploy checkout."""

    if not _should_regenerate_specification_artifacts(files):
        return []
    script = checkout_root / "scripts" / "specifications.py"
    if not script.exists():
        raise RuntimeError("Specification generation unavailable: scripts/specifications.py is missing")
    print("Regenerating Specification artifacts for integration checkout...")
    rc, stdout, stderr = _run_cmd(
        [sys.executable, str(script), "generate", "--repo-root", str(checkout_root)],
        cwd=str(checkout_root),
        timeout=900,  # full-repo assertion index; see worktree_fast_forward.GENERATOR_TIMEOUT_SECONDS
    )
    if rc != 0:
        detail = stderr or stdout or "Specification artifact generation failed"
        raise RuntimeError(detail)
    rc, _stdout, stderr = _run_cmd(
        ["git", "add", "--", *SPECIFICATION_GENERATED_FILES],
        cwd=str(checkout_root),
    )
    if rc != 0:
        raise RuntimeError(f"Could not stage Specification-generated artifacts: {stderr}")
    staged = _get_staged_files(checkout_root=checkout_root)
    generated = [path for path in SPECIFICATION_GENERATED_FILES if path in staged]
    if generated:
        print("Specification artifacts: REGENERATED")
    else:
        print("Specification artifacts: CURRENT")
    return generated


def _run_deploy_gates(
    files: list[str],
    *,
    checkout_root: Path,
    no_verify: bool,
    skip_tests_reason: str | None,
    require_parity: bool,
    session_id: str | None = None,
) -> None:
    """Run source-dependent deploy gates against one authoritative checkout."""
    _enforce_embed_registry_validation(files, checkout_root=checkout_root)
    _enforce_generated_sdk_app_skills(files, checkout_root=checkout_root)
    _enforce_rust_sdk_inventory(files, checkout_root=checkout_root)

    # Both only read the checkout: side by side they hold the landing queue 26 s shorter (25 Dec).
    # Leaving the block waits for the Specification gate, so its refusal still stops the deploy.
    with ThreadPoolExecutor(max_workers=1) as beside:
        specification = beside.submit(
            _run_specification_gate, files, session_id=session_id, checkout_root=checkout_root,
        ) if session_id else None
        lint_flags = _get_lint_flags(files)
        if lint_flags and not no_verify:
            print("Running linter...")
            rc, stdout, stderr = _run_lint(files, checkout_root=checkout_root)
            if rc != 0:
                print("LINT FAILED — aborting deploy:", file=sys.stderr)
                try:
                    from scripts.agent_output import diagnostic
                except ModuleNotFoundError:
                    from agent_output import diagnostic
                print(diagnostic("\n".join(part for part in (stdout, stderr) if part),
                                 CONTROL_PLANE_ROOT / ".git" / "agent-diagnostics"), file=sys.stderr)
                raise RuntimeError("lint gate failed")
            print("Lint: PASSED")
        elif lint_flags:
            print("Lint: SKIPPED (--no-verify)")
    if specification:
        specification.result()

    if _has_frontend_files(files):
        print("Generating locale JSON (build:translations)...")
        rc, stdout, stderr = _run_translation_build(checkout_root=checkout_root)
        if rc != 0:
            detail = stderr or stdout or "translation build failed"
            raise RuntimeError(detail)
        print("Translations build: PASSED")
        print("Running translation validation (validate:locales)...")
        rc, stdout, stderr = _run_translation_validation(checkout_root=checkout_root)
        if rc != 0:
            detail = stderr or stdout or "translation validation failed"
            raise RuntimeError(detail)
        print("Translations: PASSED")

    _run_test_enforcement_gate(files, skip_tests_reason, checkout_root=checkout_root)
    _enforce_sdk_cleartext_gate(files, checkout_root=checkout_root)

    if require_parity:
        print("Checking latest parity evidence...")
        rc, stdout, stderr = _run_cmd(
            [sys.executable, "scripts/verify_parity.py", "--check", "--no-skips"],
            cwd=str(checkout_root),
        )
        if rc != 0:
            detail = stderr or stdout or "parity evidence check failed"
            raise RuntimeError(detail)
        print("Parity evidence: PASSED")

    _run_pytest_gate(
        files,
        skip_reason=skip_tests_reason,
        no_verify=no_verify,
        checkout_root=checkout_root,
    )


def cmd_prepare_deploy(args: argparse.Namespace) -> None:
    """Show deployment plan: files to commit, lint status, suggested commands."""
    data = _load_sessions()
    sid = args.session

    if sid not in data.get("sessions", {}):
        print(f"Error: Session {sid} not found.", file=sys.stderr)
        sys.exit(1)

    session = data["sessions"][sid]
    modified = session.get("modified_files", [])
    exclude = set(args.exclude or [])
    checkout_root = _session_checkout_root(session)

    worktree_metadata = session.get("worktree") if isinstance(session.get("worktree"), dict) else None
    dirty_files = _get_dirty_files(checkout_root=checkout_root)
    try:
        to_commit, selector = _resolve_deploy_selection(
            session,
            exclude=exclude,
            use_staged=bool(getattr(args, "use_staged", False)),
            only=list(getattr(args, "only", None) or []),
        )
    except RuntimeError as exc:
        print(f"DEPLOY PLAN FAILED — {exc}", file=sys.stderr)
        sys.exit(1)
    manifest = _build_deploy_manifest(sid, session, to_commit, selector=selector)
    tracked_but_clean = [f for f in modified if f not in dirty_files]
    dirty_but_untracked = [f for f in dirty_files if f not in modified]
    excluded = [f for f in modified if f in exclude]

    print("== DEPLOYMENT PLAN ==")
    print(f"Session: {sid}")
    print(f"Task: {session.get('task', '?')}")
    print(f"Selector: {selector}")
    print(f"Manifest: {manifest['manifest_id']}")
    if manifest["patch_id"]:
        print(f"Patch: {manifest['patch_id']}")
    if not _session_is_control_plane_repo(session):
        print(f"Repo: {_session_repo_name(session)} ({_session_repo_branch(session)})")
        print(f"Checkout: {checkout_root}")
    if worktree_metadata:
        print(f"Worktree: {worktree_metadata.get('path')}")
    print()

    if to_commit:
        print(f"Files to commit ({len(to_commit)}):")
        for f in sorted(to_commit):
            print(f"  + {f}")
    else:
        print("No files to commit.")
    print()

    if tracked_but_clean:
        print(f"Already committed ({len(tracked_but_clean)}):")
        for f in sorted(tracked_but_clean):
            print(f"  = {f}")
        print()

    if excluded:
        print(f"Excluded from commit ({len(excluded)}):")
        for f in sorted(excluded):
            print(f"  - {f}")
        print()

    if dirty_but_untracked:
        # Session file lists are advisory and may include already-finished work.
        file_tracking: dict[str, str] = {}
        for other_sid, other_info in data.get("sessions", {}).items():
            if other_sid == sid:
                continue
            if _session_repo_id(other_info) != _session_repo_id(session):
                continue
            for of in other_info.get("modified_files", []):
                file_tracking[of] = other_sid

        print("Warning — dirty files NOT tracked by this session:")
        for f in sorted(dirty_but_untracked):
            tracked_session = file_tracking.get(f)
            tag = f"  [also tracked by: {tracked_session}; advisory]" if tracked_session else ""
            print(f"  ? {f}{tag}")
        print()

    # Deployment planning must stay a quick, non-blocking preview. The deploy
    # command and pre-commit hook run the authoritative lint gate; running the
    # same potentially multi-minute lint here caused callers with ordinary tool
    # timeouts to be killed mid-turn and left agent tool records stale.
    if to_commit:
        lint_flags = _get_lint_flags(to_commit)
        if lint_flags and _session_is_control_plane_repo(session):
            print("Lint: DEFERRED (authoritative blocking gate runs during deploy)")
        elif lint_flags:
            print(f"Lint: SKIPPED ({_session_repo_name(session)} has no OpenMates lint_changed.sh gate)")
        print()

    # Translation validation skipped here — deploy and pre-commit hook both
    # run validate:locales as blocking checks, so this was redundant and slow.

    if to_commit and _should_run_sdk_cleartext_gate(to_commit):
        print("SDK cleartext gate: REQUIRED")
        print("  python3 scripts/audit_sdk_cleartext_parity.py")
        print("  python3 scripts/audit_sdk_cleartext_boundary.py")
        print("  python3 scripts/audit_sdk_docs_coverage.py")
        print("  python3 scripts/audit_sdk_test_coverage.py")
        print()

    # Related architecture docs
    related = _find_related_docs(modified) if _session_is_control_plane_repo(session) else []
    if related:
        print("Architecture docs to verify:")
        for doc in related:
            print(f"  - docs/architecture/{doc}")
        print()

    # Test coverage check with verdicts
    source_files = [
        f for f in modified
        if any(f.endswith(ext) for ext in (".py", ".ts", ".svelte"))
        and "/tests/" not in f
        and "/__tests__/" not in f
        and not Path(f).name.startswith("test_")
        and not f.endswith(".test.ts")
        and not f.endswith(".spec.ts")
    ]
    if source_files and _session_is_control_plane_repo(session):
        verdicts = {"covered": 0, "partial": 0, "none": 0}
        all_specs: list[str] = []
        untested: list[str] = []
        for filepath in source_files:
            result = _find_tests_for_file(filepath)
            verdict = result["verdict"]
            verdicts[verdict] += 1
            for spec in result.get("e2e_specs", []):
                if spec not in all_specs:
                    all_specs.append(spec)
            if verdict == "none":
                untested.append(filepath)

        print(f"Test coverage: ✅ {verdicts['covered']}  ⚠️ {verdicts['partial']}  ❌ {verdicts['none']}")
        if untested:
            for f in untested:
                print(f"  ❌ {f}")
        if all_specs:
            print("  Related specs:")
            for spec in sorted(all_specs):
                print(f"    python3 scripts/tests.py run --spec {spec}")
        if untested:
            print("  Run: sessions.py check-tests --session <id>")
        print()

    # Suggest commands
    if to_commit:
        print("== COMMANDS ==")
        print("python3 scripts/verify_parity.py --run --web-spec <spec>.spec.ts --apple build")
        print(f'python3 scripts/sessions.py deploy --session {sid} --title "<type>: <description>" --message "..."')
        print("# To hard-gate deploy on the latest parity evidence:")
        print(f'python3 scripts/sessions.py deploy --session {sid} --title "..." --require-parity')

    print()
    print("== END DEPLOYMENT PLAN ==")


def _runtime_epoch_identity() -> str:
    """Return a non-secret product runtime identity when one is recorded."""
    try:
        payload = json.loads(PRODUCT_RUNTIME_STATE_FILE.read_text())
    except (OSError, json.JSONDecodeError):
        return ""
    for key in ("runtime_epoch", "deployed_commit", "commit", "revision"):
        value = str(payload.get(key) or "")
        if value:
            return value
    return ""


def cmd_verify_prepared(args: argparse.Namespace) -> None:
    """Run one allowlisted exact-patch profile without installing in its worktree."""
    data = _load_sessions()
    session = data.get("sessions", {}).get(args.session)
    if not isinstance(session, dict):
        raise RuntimeError(f"Session {args.session} not found")
    files, selector = _resolve_deploy_selection(
        session,
        exclude=set(),
        use_staged=bool(args.use_staged),
        only=list(args.only or []),
    )
    if not files:
        raise RuntimeError("Prepared verification requires a non-empty exact session patch")
    manifest = _build_deploy_manifest(args.session, session, files, selector=selector)
    expected_manifest = str(args.expected_manifest_id or "")
    if expected_manifest and expected_manifest != manifest["manifest_id"]:
        raise RuntimeError(
            "Prepared verification manifest changed; rerun prepare-deploy and use its current manifest ID"
        )

    if args.profile == "installed-cli-identity":
        result = {
            "status": "inspected",
            "profile": args.profile,
            "base_commit": str((session.get("worktree") or {}).get("base_commit") or ""),
            "patch_id": manifest["patch_id"],
            "manifest_id": manifest["manifest_id"],
            "lockfile_identity": _prepared_dependency_identity(_session_checkout_root(session)),
            "runtime_epoch": _runtime_epoch_identity(),
            "cli": _installed_cli_identity(
                _session_checkout_root(session),
                executable=str(args.executable or ""),
            ),
        }
        print(json.dumps(result, sort_keys=True))
        return

    profile = PREPARED_VERIFICATION_PROFILES.get(args.profile)
    if profile is None:
        raise RuntimeError(f"Unknown prepared verification profile: {args.profile}")
    metadata = session.get("worktree") if isinstance(session.get("worktree"), dict) else None
    if not metadata:
        raise RuntimeError("Prepared verification requires a managed session worktree")
    prepared_base = _fetch_origin_dev_commit()
    integration = _prepare_integration_worktree(
        args.session,
        metadata,
        files,
        manifest["patch_id"],
        prepared_base,
    )
    checkout = Path(integration["path"])
    try:
        lockfile_identity = _link_prepared_dependencies(
            checkout,
            CONTROL_PLANE_ROOT,
            list(profile["dependency_paths"]),
        )
        command = list(profile["command"])
        completed = subprocess.run(
            command,
            cwd=str(checkout),
            capture_output=True,
            text=True,
            timeout=int(profile["timeout"]),
            check=False,
            env={**os.environ, "CI": "1"},
        )
        result = {
            "status": "passed" if completed.returncode == 0 else "failed",
            "profile": args.profile,
            "base_commit": prepared_base,
            "patch_id": manifest["patch_id"],
            "manifest_id": manifest["manifest_id"],
            "lockfile_identity": lockfile_identity,
            "runtime_epoch": _runtime_epoch_identity(),
            "exit_code": completed.returncode,
            "stdout": completed.stdout[-12000:],
            "stderr": completed.stderr[-12000:],
        }
        print(json.dumps(result, sort_keys=True))
        if completed.returncode != 0:
            raise SystemExit(completed.returncode)
    finally:
        _remove_integration_worktree(integration)


def _fetch_origin_dev_commit() -> str:
    """Fetch and return the exact current origin/dev commit."""
    rc, _stdout, stderr = _run_cmd(["git", "fetch", "origin", "dev"], cwd=str(CONTROL_PLANE_ROOT))
    if rc != 0:
        raise RuntimeError(f"Could not fetch origin/dev: {stderr}")
    rc, stdout, stderr = _run_cmd(["git", "rev-parse", "origin/dev"], cwd=str(CONTROL_PLANE_ROOT))
    if rc != 0 or not stdout:
        raise RuntimeError(f"Could not resolve origin/dev: {stderr}")
    return stdout.strip()


def _required_control_plane_deploy_protocol_version(origin_ref: str) -> int:
    """Read the deploy protocol required by origin/dev, defaulting legacy refs to v1."""
    marker = CONTROL_PLANE_DEPLOY_PROTOCOL_FILE
    rc, stdout, stderr = _run_cmd(
        ["git", "show", f"{origin_ref}:{marker}"],
        cwd=str(CONTROL_PLANE_ROOT),
    )
    if rc != 0:
        marker = LEGACY_CONTROL_PLANE_DEPLOY_PROTOCOL_FILE
        rc, stdout, stderr = _run_cmd(
            ["git", "show", f"{origin_ref}:{marker}"],
            cwd=str(CONTROL_PLANE_ROOT),
        )
    if rc != 0:
        commit_rc, _commit_stdout, commit_stderr = _run_cmd(
            ["git", "cat-file", "-e", f"{origin_ref}^{{commit}}"],
            cwd=str(CONTROL_PLANE_ROOT),
        )
        if commit_rc == 0:
            return 1
        raise RuntimeError(f"Could not inspect control-plane deploy protocol at {origin_ref}: {stderr or commit_stderr}")
    try:
        version = int(stdout.strip())
    except ValueError as exc:
        raise RuntimeError(
            f"Malformed control-plane deploy protocol in {marker}: {stdout!r}"
        ) from exc
    if version < 1:
        raise RuntimeError(
            f"Malformed control-plane deploy protocol in {marker}: {stdout!r}"
        )
    return version


def _enforce_control_plane_deploy_protocol_compatible(origin_ref: str) -> None:
    required = _required_control_plane_deploy_protocol_version(origin_ref)
    if required > CONTROL_PLANE_DEPLOY_PROTOCOL_VERSION:
        raise RuntimeError(
            f"origin/dev requires control-plane deploy protocol v{required}, "
            f"but this runtime supports v{CONTROL_PLANE_DEPLOY_PROTOCOL_VERSION}. "
            "Use the current control-plane sessions.py for deployment."
        )


def _fast_forward_control_plane(commit_hash: str) -> None:
    """Advance the local dev checkout after a successful integration push."""
    if not commit_hash:
        raise RuntimeError("Cannot fast-forward the control plane without a commit hash")
    current = _current_git_sha(CONTROL_PLANE_ROOT)
    if current == commit_hash:
        return
    rc, _stdout, stderr = _run_cmd(
        ["git", "merge", "--ff-only", commit_hash],
        cwd=str(CONTROL_PLANE_ROOT),
        timeout=300,
    )
    if rc != 0 or _current_git_sha(CONTROL_PLANE_ROOT) != commit_hash:
        raise RuntimeError(
            "Integration pushed successfully, but the local control-plane checkout could not fast-forward: "
            f"{stderr or 'HEAD did not reach the pushed commit'}"
        )


def _generated_locale_path(path: str) -> bool:
    return bool(re.fullmatch(r"frontend/packages/ui/src/i18n/locales/[a-z]{2}(?:-[A-Za-z0-9]+)?\.json", path))


def _disposable_deploy_output(path: str) -> bool:
    return (_generated_locale_path(path) or path in SPECIFICATION_GENERATED_ARTIFACTS
            or path in RUST_MIGRATION_GENERATED_ARTIFACTS or path == "AGENTS.md")


def _save_and_reset_generated_root(dirty: str) -> bool:
    """Preserve and clear deploy-generated files only, while holding the deploy lock."""
    lines = dirty.splitlines()
    if not lines or any(not re.match(r"^[ MD]{2} ", line) for line in lines):
        return False
    paths = [line[3:] for line in lines]
    if not all(_disposable_deploy_output(path) for path in paths):
        return False
    root = CONTROL_PLANE_ROOT
    recovery = root / ".git" / "generated-deploy-recovery"
    recovery.mkdir(mode=0o700, parents=True, exist_ok=True)
    folder = Path(tempfile.mkdtemp(prefix="generated-", dir=recovery))
    for path in paths:
        source = root / path
        if source.is_symlink() or (source.exists() and not source.is_file()):
            return False
        if source.is_file():
            destination = folder / "files" / path
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, destination)
    for name, revisions in (("worktree", ["HEAD"]), ("index", ["--cached"])):
        result = subprocess.run(["git", "diff", "--binary", *revisions, "--", *paths],
                                cwd=root, capture_output=True, check=True, timeout=30)
        (folder / f"{name}.patch").write_bytes(result.stdout)
    (folder / "status.txt").write_text(dirty, encoding="utf-8")
    for path in paths:
        source, saved = root / path, folder / "files" / path
        if source.is_file() != saved.is_file() or (saved.is_file() and _file_sha256(source) != _file_sha256(saved)):
            return False
    rc, _, stderr = _run_cmd(["git", "restore", "--source=HEAD", "--staged", "--worktree", "--", *paths],
                             cwd=str(root), timeout=30)
    if rc:
        raise RuntimeError(f"Could not restore generated outputs after saving them at {folder}: {stderr}")
    print(f"Saved and reset {len(paths)} generated outputs. Recovery copy: {folder}")
    return True


def _stage_generated_locales(checkout: Path) -> dict[str, str]:
    """Stage locale bytes after the translation build and validation have passed."""
    rc, output, stderr = _run_cmd(["git", "diff", "HEAD", "--name-only", "--",
                                   "frontend/packages/ui/src/i18n/locales"], cwd=str(checkout))
    if rc:
        raise RuntimeError(f"Could not inspect generated locales: {stderr}")
    files = [path for path in output.splitlines() if _generated_locale_path(path)]
    if not files:
        return {}
    rc, _, stderr = _run_cmd(["git", "add", "--", *files], cwd=str(checkout))
    if rc:
        raise RuntimeError(f"Could not stage generated locales: {stderr}")
    staged = {}
    for path in files:
        rc, oid, stderr = _run_cmd(["git", "rev-parse", f":{path}"], cwd=str(checkout))
        if rc:
            raise RuntimeError(f"Could not verify staged locale {path}: {stderr}")
        staged[path] = oid.strip()
    return staged


def _enforce_control_plane_sync_ready(expected_base: str) -> None:
    """Make canonical dev a clean tracked mirror of the locked deploy base."""
    rc, branch, stderr = _run_cmd(
        ["git", "branch", "--show-current"],
        cwd=str(CONTROL_PLANE_ROOT),
    )
    if rc != 0 or branch.strip() != "dev":
        raise RuntimeError(
            "Canonical checkout must have local dev checked out before deploy: "
            f"{stderr or branch or 'branch could not be resolved'}"
        )
    status = subprocess.run(
        ["git", "status", "--porcelain", "--untracked-files=no"],
        cwd=CONTROL_PLANE_ROOT, capture_output=True, text=True, timeout=30,
    )
    if status.returncode != 0:
        raise RuntimeError(f"Could not validate canonical checkout cleanliness: {status.stderr.strip()}")
    dirty = status.stdout
    if dirty.strip() and not _save_and_reset_generated_root(dirty):
        raise RuntimeError(
            "Canonical checkout has tracked changes, so local dev cannot be kept synchronized safely. "
            "Recover or import those root changes before retrying the deploy."
        )
    current = _current_git_sha(CONTROL_PLANE_ROOT)
    if current == expected_base:
        return
    rc, _stdout, stderr = _run_cmd(
        ["git", "merge-base", "--is-ancestor", current, expected_base],
        cwd=str(CONTROL_PLANE_ROOT),
    )
    if rc != 0:
        raise RuntimeError(
            "Canonical dev cannot be fast-forwarded to origin/dev safely: "
            f"local={current or '<unknown>'} origin={expected_base}. "
            f"{stderr or 'local dev is not an ancestor of origin/dev'}"
        )
    rc, _stdout, stderr = _run_cmd(
        ["git", "merge", "--ff-only", expected_base],
        cwd=str(CONTROL_PLANE_ROOT),
        timeout=300,
    )
    if rc != 0 or _current_git_sha(CONTROL_PLANE_ROOT) != expected_base:
        raise RuntimeError(
            "Canonical dev could not be fast-forwarded to origin/dev safely: "
            f"local={current or '<unknown>'} origin={expected_base}. "
            f"{stderr or 'HEAD did not reach origin/dev'}"
        )


def _integration_commit_message(args: argparse.Namespace, session: dict) -> str:
    """Build the existing deploy commit message without checkout side effects."""
    commit_msg = str(getattr(args, "title", "") or "")
    message = str(getattr(args, "message", "") or "")
    if message:
        commit_msg += "\n\n" + message
    linked_task_id = session.get("task_id")
    if linked_task_id:
        linked_task = _load_task(linked_task_id)
        if linked_task:
            task_summary = linked_task.get("summary", "").strip()
            if task_summary:
                commit_msg += "\n\n" + task_summary
    trailers = list(getattr(args, "trailer", None) or [])
    invalid = [trailer for trailer in trailers if not trailer.strip() or "\n" in trailer or "\r" in trailer]
    if invalid:
        raise RuntimeError("--trailer values must each be one non-empty line")
    if trailers:
        commit_msg += "\n\n" + "\n".join(trailer.strip() for trailer in trailers)
    return commit_msg


def _validate_specification_commit_message(files: list[str], message: str) -> None:
    governed = [
        path
        for path in files
        if path.startswith("specifications/") and Path(path).name in {"specification.yml", "examples.yml"}
    ]
    if not governed:
        return
    missing = [
        trailer
        for trailer in ("Specifications:", "Assertions:", "Plan:", "Specification-Impact:")
        if trailer not in message
    ]
    if missing:
        raise RuntimeError(
            "Specification-governed commit is missing required trailers: "
            + ", ".join(missing)
            + ". Changed bundles: "
            + ", ".join(sorted({str(Path(path).parent.relative_to("specifications")) for path in governed}))
            + '. Use repeatable one-line arguments such as --trailer "Specifications: feature.example@1" '
            + '--trailer "Assertions: example.behavior" --trailer "Plan: example" '
            + '--trailer "Specification-Impact: implementation-only"; do not use ANSI-C shell quoting.'
        )


def _validate_shell_logic_guard(session: dict, files: list[str], message: str) -> None:
    """Refuse guarded shell logic edits without a Rust change or `shell-only:` line."""
    try:
        from scripts import shell_logic_guard
    except ModuleNotFoundError:
        import shell_logic_guard
    root = _session_checkout_root(session)
    changes = [("M" if (root / path).exists() else "D", path) for path in files]
    errors, warnings = shell_logic_guard.check(changes, message)
    for warning in warnings:
        print(warning)
    if errors and shell_logic_guard.is_blocking():
        raise RuntimeError("Shell logic guard: " + " ".join(errors))
    for error in errors:
        print(f"Shell logic guard (warn-only until {shell_logic_guard.BLOCKING_FROM.isoformat()}): {error}")


def _change_scope_stats(session: dict, files: list[str]) -> tuple[list[tuple[str, int, int, bool]], list[str]]:
    """Per-file (path, added, removed, is_new) plus files that add API route decorators."""
    try:
        from scripts import change_scope
    except ModuleNotFoundError:
        import change_scope
    metadata = session.get("worktree") if isinstance(session.get("worktree"), dict) else {}
    root = str(_session_checkout_root(session))
    base = str(metadata.get("base_commit") or "HEAD")
    new_files = _worktree_new_files(metadata, set(files)) if metadata else set()
    untracked = _worktree_untracked_files(metadata) if metadata else set()
    changes: list[tuple[str, int, int, bool]] = []
    route_paths: list[str] = []
    for path in files:
        if path in untracked:
            text = (Path(root) / path).read_text(encoding="utf-8", errors="replace") if (Path(root) / path).is_file() else ""
            added_lines = text.splitlines()
            changes.append((path, len(added_lines), 0, True))
        else:
            rc, out, err = _run_cmd(["git", "diff", "-U0", base, "--", path], cwd=root)
            if rc != 0:
                raise RuntimeError(f"Failed to inspect diff of {path}: {err}")
            added_lines = [ln[1:] for ln in out.splitlines() if ln.startswith("+") and not ln.startswith("+++")]
            removed = sum(1 for ln in out.splitlines() if ln.startswith("-") and not ln.startswith("---"))
            changes.append((path, len(added_lines), removed, path in new_files))
        if change_scope.has_new_route_decorator(added_lines):
            route_paths.append(path)
    return changes, route_paths


def _enforce_change_scope(session: dict, files: list[str]) -> None:
    """Refuse deploys that exceed the session's change scope (AI test-user reports)."""
    scope = str(session.get("change_scope") or "")
    if not scope:
        return
    try:
        from scripts import change_scope
    except ModuleNotFoundError:
        import change_scope
    changes, route_paths = _change_scope_stats(session, files)
    reasons = change_scope.check_small_fix(changes, route_paths)
    if reasons:
        print(f"ERROR: {change_scope.REFUSAL}\nReasons: " + "; ".join(reasons), file=sys.stderr)
        raise SystemExit(2)


def _preflight_deploy_commit_message(args: argparse.Namespace, session: dict, files: list[str]) -> str:
    """Reject deterministic commit-message errors before expensive deploy gates."""
    _enforce_change_scope(session, files)
    message = _integration_commit_message(args, session)
    _validate_specification_commit_message(files, message)
    _validate_shell_logic_guard(session, files, message)
    _validate_ui_approval_guard(session, files, message)
    return message


def _validate_ui_approval_guard(session: dict, files: list[str], message: str) -> None:
    """Refuse new or restyled product UI without the owner's verified approval (owner rule, 6 Dec)."""
    try:
        from scripts import ui_approval_guard
    except ModuleNotFoundError:
        import ui_approval_guard
    metadata = session.get("worktree") if isinstance(session.get("worktree"), dict) else {}
    base = str(metadata.get("base_commit") or "HEAD")
    findings = ui_approval_guard.worktree_findings(_session_checkout_root(session), base, files)
    errors = ui_approval_guard.evaluate(findings, message, files)
    if findings and not errors:
        errors = ui_approval_guard.verify_receipts(message, ui_approval_guard.owner_verify)
        waiver = ui_approval_guard.parse_markers(message).waiver
        if not errors and waiver and not ui_approval_guard.parse_markers(message).receipts:
            print(f"UI approval guard: shipping a look-unchanged waiver: {waiver}")
    if errors:
        raise RuntimeError("UI approval guard: " + "\n".join(errors))


def _bootstrap_integration_for_files(checkout_root: Path, files: list[str]) -> None:
    """Provide cached dependencies and generated prerequisites when selected files need them."""
    exports_only_manifests = frozenset(
        Path(file) for file in files
        if (file == "package.json" or file.endswith("/package.json"))
        and _manifest_differs_only_in_exports(checkout_root / file, CONTROL_PLANE_ROOT / file)
    )
    dependency_inputs_changed = any(
        file in {"pnpm-lock.yaml", "pnpm-workspace.yaml", ".npmrc", ".pnpmfile.cjs"}
        or ((file == "package.json" or file.endswith("/package.json"))
            and Path(file) not in exports_only_manifests)
        or file.startswith("patches/")
        for file in files
    )
    # The CSS lint parses with the installed Prettier, so CSS outside frontend/
    # (e.g. the built Apple card bundle) needs the dependencies too.
    lints_css = any(file.endswith(".css") for file in files)
    if not (_has_frontend_files(files) or _should_validate_embed_registry(files) or lints_css
            or dependency_inputs_changed or exports_only_manifests):
        return
    if not dependency_inputs_changed:
        if exports_only_manifests:
            _reuse_prepared_dependencies(
                checkout_root, CONTROL_PLANE_ROOT, exports_only_manifests=exports_only_manifests,
            )
        else:
            _reuse_prepared_dependencies(checkout_root, CONTROL_PLANE_ROOT)
    result = bootstrap_session_worktree(
        checkout_root,
        dependencies_prepared=not dependency_inputs_changed,
    )
    if result.get("status") != "ready":
        raise RuntimeError(
            f"Integration bootstrap failed ({result.get('reason', 'unknown')}): "
            f"{result.get('message', 'no detail')}"
        )


def _sync_deployed_files_to_source(
    source_metadata: dict,
    checkout_root: Path,
    files: list[str],
    patch_files: list[str],
    expected_patch_id: str,
) -> str:
    """Copy deployed paths and advance the source base when remaining work is independent."""
    source_root = Path(str(source_metadata.get("path") or ""))
    try:
        if _worktree_patch_id(source_metadata, patch_files) != expected_patch_id:
            return "Source worktree changed during deploy; deployed files were not synchronized."
        source_head = _worktree_head(source_root)
        rc, deployed_commit, stderr = _run_cmd(
            ["git", "rev-parse", "HEAD"],
            cwd=str(checkout_root),
        )
        if rc != 0 or not deployed_commit.strip():
            return f"Deployed files were not synchronized because the deployed commit could not be resolved: {stderr}"
        deployed_commit = deployed_commit.strip()

        rc, changed_output, stderr = _run_cmd(
            ["git", "diff", "--name-only", "-z", source_head, "--"],
            cwd=str(source_root),
        )
        if rc != 0:
            return f"Deployed files were not synchronized because source changes could not be inspected: {stderr}"
        changed_before = {
            path for path in changed_output.split("\0") if path
        } | _worktree_untracked_files(source_metadata)
        selected = set(files)
        remaining = sorted(changed_before - selected)

        rc, staged_output, stderr = _run_cmd(
            ["git", "diff", "--cached", "--name-only", "-z", source_head, "--"],
            cwd=str(source_root),
        )
        if rc != 0:
            return f"Deployed files were not synchronized because staged source changes could not be inspected: {stderr}"
        staged_remaining = {path for path in staged_output.split("\0") if path} - selected

        can_advance = not staged_remaining
        if can_advance:
            rc, _stdout, _stderr = _run_cmd(
                ["git", "merge-base", "--is-ancestor", source_head, deployed_commit],
                cwd=str(source_root),
            )
            can_advance = rc == 0
        if can_advance and remaining:
            can_advance = not _selected_paths_changed_between_refs(
                source_root,
                source_head,
                deployed_commit,
                remaining,
            )

        for relative_path in files:
            deployed_path = checkout_root / relative_path
            source_path = source_root / relative_path
            if deployed_path.is_file():
                source_path.parent.mkdir(parents=True, exist_ok=True)
                temporary = source_path.with_name(f".{source_path.name}.{os.getpid()}.deploy-sync")
                shutil.copy2(deployed_path, temporary)
                temporary.replace(source_path)
            elif source_path.exists() or source_path.is_symlink():
                source_path.unlink()
        # A partial deploy can advance too when no remaining path changed in the
        # deployed ancestry. The mixed reset preserves the undeployed bytes, and
        # the targeted restore refreshes only paths that were clean beforehand.
        if can_advance:
            rc, upstream_output, stderr = _run_cmd(
                ["git", "diff", "--name-only", "-z", source_head, deployed_commit, "--"],
                cwd=str(source_root),
            )
            if rc != 0:
                return f"Deployed files were synchronized, but upstream paths could not be inspected: {stderr}"
            refresh_paths = sorted(
                {path for path in upstream_output.split("\0") if path} - set(remaining)
            )
            rc, _stdout, stderr = _run_cmd(
                ["git", "reset", "--mixed", deployed_commit],
                cwd=str(source_root),
                timeout=120,
            )
            if rc != 0:
                return (
                    "Deployed files were synchronized, but the source worktree could not be advanced safely: "
                    f"{stderr}"
                )
            restore_paths = []
            deleted_paths = []
            for relative_path in refresh_paths:
                rc, _stdout, _stderr = _run_cmd(
                    ["git", "cat-file", "-e", f"{deployed_commit}:{relative_path}"],
                    cwd=str(source_root),
                )
                (restore_paths if rc == 0 else deleted_paths).append(relative_path)
            if restore_paths:
                rc, _stdout, stderr = _run_cmd(
                    [
                        "git",
                        "restore",
                        "--source=HEAD",
                        "--worktree",
                        "--",
                        *(f":(literal){path}" for path in restore_paths),
                    ],
                    cwd=str(source_root),
                    timeout=120,
                )
                if rc != 0:
                    return (
                        "The source worktree base advanced, but clean upstream paths could not be refreshed: "
                        f"{stderr}"
                    )
            for relative_path in deleted_paths:
                stale_path = source_root / relative_path
                if stale_path.is_file() or stale_path.is_symlink():
                    stale_path.unlink()
                elif stale_path.exists():
                    return (
                        "The source worktree base advanced, but an upstream-deleted path is not a file: "
                        f"{relative_path}"
                    )
    except (OSError, RuntimeError) as exc:
        return f"Could not synchronize deployed files into the source worktree: {exc}"
    return ""


def _content_checks_before_the_queue(sid: str, worktree_metadata: dict, to_commit: list[str], patch_id: str,
                                     *, skip_tests_reason: str | None) -> None:
    """Run the checks that only read the files, on today's dev, before the landing takes its place.

    On 25 Dec 2026 a landing waited an hour and was then refused for a missing header line in two
    test files. These checks do not depend on who lands first, so a refusal comes at once and the
    place in the queue is never taken. The landing runs every check again in its turn; a checkout
    that cannot be prepared here is left to the landing as well.
    """
    rc, base, _stderr = _run_cmd(["git", "rev-parse", "--verify", "refs/remotes/origin/dev"],
                                 cwd=str(CONTROL_PLANE_ROOT))
    if rc != 0 or not base.strip():
        return
    try:
        integration = _prepare_integration_worktree(sid, worktree_metadata, to_commit, patch_id, base.strip())
    except (RuntimeError, ValueError, OSError, subprocess.SubprocessError) as error:
        print(f"Content checks before the queue skipped: {str(error)[:200]}")
        return
    try:
        checkout_root = Path(integration["path"])
        try:
            _bootstrap_integration_for_files(checkout_root, to_commit)
            files = sorted(set(to_commit).union(
                _regenerate_specification_artifacts_for_deploy(to_commit, checkout_root=checkout_root),
                _regenerate_rust_migration_artifacts(checkout_root, to_commit),
                _regenerate_agents_md(checkout_root),
            ))
        except (RuntimeError, ValueError, OSError, subprocess.SubprocessError) as error:
            print(f"Content checks before the queue skipped: {str(error)[:200]}")
            return
        print("Others are landing: running the content checks before taking a place in the queue...")
        _enforce_embed_registry_validation(files, checkout_root=checkout_root)
        _enforce_generated_sdk_app_skills(files, checkout_root=checkout_root)
        _enforce_rust_sdk_inventory(files, checkout_root=checkout_root)
        _run_specification_gate(files, session_id=sid, checkout_root=checkout_root)
        _run_test_enforcement_gate(files, skip_tests_reason, checkout_root=checkout_root)
        _enforce_sdk_cleartext_gate(files, checkout_root=checkout_root)
        _check_public_tree(checkout_root)
        print("Content checks before the queue: PASSED")
    finally:
        try:
            _remove_integration_worktree(integration)
        except RuntimeError as cleanup_error:
            print(f"Integration cleanup warning: {cleanup_error}", file=sys.stderr)


def _landing_precheck(sid: str, worktree_metadata: dict, to_commit: list[str], patch_id: str,
                      admission_path: Path, landing, checkpoint_commit: str):
    """Start the type checks of a waiting landing on the code it expects to land, or None.

    The checkout is prepared with the same steps as the landing's own, so the same code gives the
    same content and the landing finds the result (scripts/deploy_admission.py, lint_changed.sh).
    """
    flags = [flag for flag in _get_lint_flags(to_commit) if flag in ("--ts", "--svelte")]
    if not flags or not landing.precheck_on(CONTROL_PLANE_ROOT):
        return None

    def build(base: str) -> dict:
        integration = _prepare_integration_worktree(
            sid, worktree_metadata, to_commit, patch_id, base, checkpoint_commit=checkpoint_commit,
        )
        try:
            checkout_root = Path(integration["path"])
            _bootstrap_integration_for_files(checkout_root, to_commit)
            _regenerate_specification_artifacts_for_deploy(to_commit, checkout_root=checkout_root)
            _regenerate_rust_migration_artifacts(checkout_root, to_commit)
            _regenerate_agents_md(checkout_root)
        except BaseException:
            _remove_integration_worktree(integration)
            raise
        return integration

    def check(integration: dict) -> subprocess.Popen:
        paths = [argument for path in to_commit for argument in ("--path", path)]
        return subprocess.Popen(
            ["./scripts/lint_changed.sh", "--types-only", *flags, *paths], cwd=str(integration["path"]),
            env={**os.environ, "OPENMATES_TYPE_CHECK_CACHE": "1"},
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True,
        )

    precheck = landing.Precheck(CONTROL_PLANE_ROOT, admission_path, sid, build, check,
                                _remove_integration_worktree)
    precheck.start()
    return precheck


def _deploy_native_worktree(
    args: argparse.Namespace,
    session: dict,
    worktree_metadata: dict,
    to_commit: list[str],
    patch_id: str,
) -> None:
    """Validate and push one native session patch without modifying root."""
    sid = args.session
    no_verify = getattr(args, "no_verify", False)
    skip_tests_reason = getattr(args, "skip_tests_reason", None)
    require_parity = getattr(args, "require_parity", False)
    integration: dict | None = None
    deploy_lock_held = False
    admission = None
    precheck = None
    running_published = False
    commit_hash_full = ""
    source_sync_warning = ""

    review = worktree_metadata.get("reviewed_deploy")
    if review:
        try:
            from scripts import reviewed_deploy
        except ModuleNotFoundError:
            import reviewed_deploy
    try:
        try:
            from scripts import deploy_admission as landing
        except ModuleNotFoundError:
            import deploy_admission as landing
        admission_path = CONTROL_PLANE_ROOT / ".git" / "openmates-deploy-admission.lock"
        admission = landing.admission_lock(admission_path, timeout=getattr(args, "lock_timeout", None) or 900,
                                           session=sid)
        if landing.others_wait(admission_path) and landing.precheck_on(CONTROL_PLANE_ROOT):
            _content_checks_before_the_queue(sid, worktree_metadata, to_commit, patch_id,
                                             skip_tests_reason=skip_tests_reason)
        precheck = _landing_precheck(sid, worktree_metadata, to_commit, patch_id, admission_path, landing,
                                     review["candidate"] if review else _usable_supplied_checkpoint(
                                         str(getattr(args, "expected_checkpoint_commit", "") or ""),
                                         worktree_metadata))
        admission.__enter__()
        if precheck is not None:
            precheck.has_turn.set()
        # The landing's own type checks look for a result of exactly this code (scripts/lint_changed.sh).
        os.environ["OPENMATES_TYPE_CHECK_CACHE"] = "1"
        prepared_base = _fetch_origin_dev_commit()
        if review:
            reviewed_deploy.verify_current_base(CONTROL_PLANE_ROOT, review, prepared_base)
            reviewed_deploy.verify_source(Path(worktree_metadata["path"]), review)
        _enforce_control_plane_deploy_protocol_compatible(prepared_base)
        prepare_args = (
            sid,
            worktree_metadata,
            to_commit,
            patch_id,
            prepared_base,
        )
        checkpoint_commit = review["candidate"] if review else _usable_supplied_checkpoint(
            str(getattr(args, "expected_checkpoint_commit", "") or ""),
            worktree_metadata,
        )
        if not checkpoint_commit:
            checkpoint_commit = _create_worktree_checkpoint_commit(
                sid,
                worktree_metadata,
                to_commit,
                patch_id,
            )
        integration = _prepare_integration_worktree(*prepare_args, checkpoint_commit=checkpoint_commit)

        rebuilds = 0
        while True:
            checkout_root = Path(integration["path"])
            _bootstrap_integration_for_files(checkout_root, to_commit)
            generated_specification_files = _regenerate_specification_artifacts_for_deploy(
                to_commit,
                checkout_root=checkout_root,
            )
            generated_rust_migration_files = _regenerate_rust_migration_artifacts(checkout_root, to_commit)
            generated_agents_files = _regenerate_agents_md(checkout_root)
            commit_files = sorted(
                set(to_commit).union(generated_specification_files, generated_rust_migration_files,
                                     generated_agents_files)
            )
            # The next landings in line build on this code while its checks run.
            running_published = landing.publish(
                CONTROL_PLANE_ROOT, landing.RUNNING_REF + sid, checkout_root, integration["prepared_base"],
            ) or running_published
            _run_deploy_gates(
                commit_files,
                checkout_root=checkout_root,
                no_verify=no_verify,
                skip_tests_reason=skip_tests_reason,
                require_parity=require_parity,
                session_id=sid,
            )
            generated_locales = _stage_generated_locales(checkout_root) if _has_frontend_files(commit_files) else {}
            commit_files = sorted(set(commit_files) | generated_locales.keys())

            _wait_and_acquire_session_lock(
                "vercel_deploy",
                sid,
                phase="finalizing_integration_worktree",
                timeout=getattr(args, "lock_timeout", None),
                poll=getattr(args, "lock_poll", 30),
            )
            deploy_lock_held = True
            final_base = _fetch_origin_dev_commit()
            _enforce_control_plane_deploy_protocol_compatible(final_base)
            if review:
                reviewed_deploy.verify_current_base(CONTROL_PLANE_ROOT, review, final_base)
                reviewed_deploy.verify_source(Path(worktree_metadata["path"]), review)
            if final_base != integration["prepared_base"]:
                rebuilds += 1
                if rebuilds > 2:
                    raise RuntimeError("External dev updates invalidated three preparations; retry after the other deployment finishes")
                _release_session_lock("vercel_deploy", released_by=sid)
                deploy_lock_held = False
                print(
                    f"origin/dev advanced from {integration['prepared_base'][:9]} to {final_base[:9]}; "
                    "rebuilding and rerunning gates."
                )
                integration = _rebuild_integration_worktree(
                    integration,
                    worktree_metadata,
                    to_commit,
                    final_base,
                )
                continue

            _enforce_control_plane_sync_ready(final_base)
            _verify_vercel_build_machine_for_paths(commit_files)
            if not _validate_staged_deploy_files(
                set(commit_files),
                context="before integration commit",
                checkout_root=checkout_root,
            ):
                raise RuntimeError("Integration staged-file validation failed")

            if review:
                reviewed_deploy.verify_staged(checkout_root, review)
            commit_message = _preflight_deploy_commit_message(args, session, commit_files)
            _refuse_chat_links(commit_message, "commit message", check_name=True)
            _check_public_tree(checkout_root)
            commit_cmd = ["git", "commit", "-m", commit_message]
            if no_verify:
                commit_cmd.append("--no-verify")
            os.environ["OPENMATES_SKIP_PRECOMMIT_LOCALES"] = "1"
            if generated_locales:
                os.environ["OPENMATES_DEPLOY_GENERATED_LOCALES"] = json.dumps(generated_locales)
            try:
                rc, _stdout, stderr = _run_cmd(commit_cmd, cwd=str(checkout_root), timeout=300)
            finally:
                os.environ.pop("OPENMATES_SKIP_PRECOMMIT_LOCALES", None)
                os.environ.pop("OPENMATES_DEPLOY_GENERATED_LOCALES", None)
            if rc != 0:
                raise RuntimeError(f"git commit failed in integration worktree: {stderr}")

            rc, commit_hash_full, stderr = _run_cmd(
                ["git", "rev-parse", "HEAD"],
                cwd=str(checkout_root),
            )
            commit_hash_full = commit_hash_full.strip()
            if rc != 0 or not commit_hash_full:
                raise RuntimeError(f"Could not resolve integration commit: {stderr}")

            print("Pushing integration commit to origin dev...")
            rc, _stdout, stderr = _run_cmd(
                ["git", "push", "origin", "HEAD:refs/heads/dev"],
                cwd=str(checkout_root),
                timeout=300,
            )
            if rc != 0:
                raise RuntimeError(f"git push failed: {stderr}")
            print("Fast-forwarding local dev checkout to the deployed commit...")
            _fast_forward_control_plane(commit_hash_full)
            source_sync_warning = "" if review else _sync_deployed_files_to_source(
                worktree_metadata,
                checkout_root,
                commit_files,
                to_commit,
                patch_id,
            )
            _release_session_lock("vercel_deploy", commit_sha=commit_hash_full, released_by=sid)
            deploy_lock_held = False
            break
    except IntegrationConflict as exc:
        item = enqueue_worktree_deploy(
            sid,
            args.title,
            patch_id,
            reason=str(exc),
            integration=integration,
            final_base=exc.final_base,
        )
        print(f"WORKTREE INTEGRATION BLOCKED — {item['id']}: {exc}", file=sys.stderr)
        sys.exit(1)
    except RuntimeError as exc:
        print(f"WORKTREE DEPLOY FAILED — {exc}", file=sys.stderr)
        sys.exit(1)
    finally:
        if admission is not None:
            admission.__exit__(None, None, None)
        if running_published:
            landing.unpublish(CONTROL_PLANE_ROOT, landing.RUNNING_REF + sid)
        if precheck is not None:
            precheck.finish()
        if deploy_lock_held:
            _release_session_lock("vercel_deploy", released_by=sid)
        if integration:
            try:
                _remove_integration_worktree(integration)
            except RuntimeError as cleanup_error:
                print(f"Integration cleanup warning: {cleanup_error}", file=sys.stderr)

    _save_last_deploy_sha(commit_hash_full)
    _mark_worktree_deployed(sid, patch_id, commit_hash_full, integration=integration)
    if source_sync_warning:
        print(source_sync_warning, file=sys.stderr)
    commit_hash = commit_hash_full[:7]
    print()
    print("== DEPLOYED ==")
    print(f"Commit: {commit_hash}")
    print(f"Files: {len(to_commit)}")
    if getattr(args, "full", False):
        for relative_path in sorted(to_commit):
            print(f"  {relative_path}")
    print("Branch: dev")
    _print_deployed_commit_handoff(commit_hash_full)

    related = _find_related_docs(to_commit)
    if related:
        print()
        print("Verify these architecture docs are still accurate:")
        for doc in related:
            print(f"  - docs/architecture/{doc}")

    if getattr(args, "end_session", False):
        latest_data = _load_sessions()
        latest_session = latest_data.get("sessions", {}).get(sid, session)
        _enforce_visual_smoke_end_gate(
            sid,
            latest_session,
            to_commit,
            skip_reason=getattr(args, "skip_visual_smoke_reason", None),
            commit_sha=commit_hash_full,
        )
        _enforce_proof_video_end_gate(sid, latest_session, to_commit, commit_sha=commit_hash_full)
        try:
            finalize_session_worktree(sid, target_ref=commit_hash_full)
        except RuntimeError as exc:
            print(f"DEPLOYED BUT SESSION FINALIZATION BLOCKED — {exc}", file=sys.stderr)
            print(f"Retry after resolving residual work: python3 scripts/sessions.py end --session {sid}", file=sys.stderr)
            sys.exit(1)
        print(f"\nSession {sid} ended.")
    else:
        latest_data = _load_sessions()
        latest_session = latest_data.get("sessions", {}).get(sid, session)
        _record_proof_video_deploy_pending(
            sid,
            latest_session,
            to_commit,
            commit_sha=commit_hash_full,
        )


def _run_openmatescloud_deploy_gates(files: list[str], *, checkout_root: Path, no_verify: bool) -> None:
    """Run the lightweight gate that belongs to the private cloud overlay repo."""
    relevant = any(
        path == "docker-compose.openmatescloud.yml"
        or path == "backend/tests/test_overlay_compose.py"
        or path.startswith("backend/openmatescloud/")
        for path in files
    )
    if not relevant:
        return
    if no_verify:
        print("OpenMatesCloud overlay pytest: SKIPPED (--no-verify)")
        return
    test_path = checkout_root / "backend" / "tests" / "test_overlay_compose.py"
    if not test_path.is_file():
        raise RuntimeError(f"OpenMatesCloud overlay pytest is missing: {test_path}")
    print("Running OpenMatesCloud overlay pytest...")
    rc, stdout, stderr = _run_cmd(
        [sys.executable, "-m", "pytest", "backend/tests/test_overlay_compose.py"],
        cwd=str(checkout_root),
        timeout=120,
    )
    if rc != 0:
        detail = stderr or stdout or "pytest failed"
        raise RuntimeError(f"OpenMatesCloud overlay pytest failed: {detail}")
    print("OpenMatesCloud overlay pytest: PASSED")


def _run_external_repo_deploy_gates(session: dict, files: list[str], *, checkout_root: Path, no_verify: bool) -> None:
    if _session_repo_id(session) == OPENMATESCLOUD_REPO_ID:
        _run_openmatescloud_deploy_gates(files, checkout_root=checkout_root, no_verify=no_verify)


def _deploy_external_repo(args: argparse.Namespace, session: dict, to_commit: list[str], dirty_but_untracked: list[str]) -> None:
    """Commit selected files in an allowlisted sibling checkout and push its branch."""
    sid = args.session
    repo = _session_repo_metadata(session)
    lock_type = f"{repo['repo_id']}_deploy"
    acquired_lock = _wait_and_acquire_session_lock(
        lock_type,
        sid,
        phase="deploying_sibling_repo",
        timeout=getattr(args, "lock_timeout", None),
        poll=getattr(args, "lock_poll", 30),
    )
    if not acquired_lock:
        raise RuntimeError(f"{repo['repo_name']} deploy lock is already held by session {sid}")
    try:
        return _deploy_external_repo_locked(args, session, to_commit, dirty_but_untracked, repo=repo)
    finally:
        _release_session_lock(lock_type, released_by=sid)


def _deploy_external_repo_locked(
    args: argparse.Namespace,
    session: dict,
    to_commit: list[str],
    dirty_but_untracked: list[str],
    *,
    repo: dict[str, str],
) -> None:
    """Run a sibling checkout deploy while the repo-scoped deploy lock is held."""
    _validate_session_repo(repo)
    checkout_root = Path(repo["repo_root"]).resolve()
    branch = repo["repo_branch"]
    remote = repo["repo_remote"]
    no_verify = getattr(args, "no_verify", False)
    use_staged = getattr(args, "use_staged", False)

    if dirty_but_untracked:
        print("Warning — dirty files NOT tracked by this session (will not be committed):")
        for f in sorted(dirty_but_untracked):
            print(f"  ? {f}")
        print()

    if not to_commit:
        git_summary = _get_git_status_summary(checkout_root=checkout_root)
        if git_summary.get("unpushed", 0) > 0:
            rc, commit_hash_full, stderr = _run_cmd(["git", "rev-parse", "HEAD"], cwd=str(checkout_root))
            if rc != 0:
                raise RuntimeError(f"Could not resolve {_session_repo_name(session)} HEAD: {stderr}")
            commit_hash_full = commit_hash_full.strip()
            commit_hash = commit_hash_full[:7]
            print(f"No files to commit; pushing {git_summary['unpushed']} existing commit(s) to {remote} {branch}...")
            _validate_session_repo(repo)
            rc, _stdout, stderr = _run_cmd(
                ["git", "push", remote, f"HEAD:refs/heads/{branch}"],
                cwd=str(checkout_root),
                timeout=300,
            )
            if rc != 0:
                raise RuntimeError(f"git push failed: {stderr}")
            print()
            print("== DEPLOYED ==")
            print(f"Repo: {_session_repo_name(session)}")
            print(f"Commit: {commit_hash}")
            print("Files: 0 (resumed previous deploy push)")
            print(f"Branch: {branch}")
            return
        raise RuntimeError("No files to commit.")

    _run_external_repo_deploy_gates(session, to_commit, checkout_root=checkout_root, no_verify=no_verify)
    _validate_session_repo(repo)

    staged_files = _get_staged_files(checkout_root=checkout_root)
    foreign_staged = [f for f in staged_files if f not in to_commit]
    if foreign_staged:
        raise RuntimeError(
            "staged files outside this session; aborting to preserve the shared index: "
            + ", ".join(sorted(foreign_staged))
        )

    if use_staged:
        staged_files = _get_staged_files(checkout_root=checkout_root)
        missing_staged = [f for f in to_commit if f not in staged_files]
        if missing_staged:
            raise RuntimeError("--use-staged requires staged changes for: " + ", ".join(sorted(missing_staged)))
        print(f"Using pre-staged changes for {len(to_commit)} tracked file(s)")
    else:
        files_to_add = [f for f in to_commit if (checkout_root / f).exists()]
        deleted_files = [f for f in to_commit if not (checkout_root / f).exists()]
        if deleted_files:
            print(f"Staging {len(deleted_files)} deleted file(s)...")
            rc, _stdout, stderr = _run_cmd(
                ["git", "rm", "--cached", "--ignore-unmatch", "--", *deleted_files],
                cwd=str(checkout_root),
            )
            if rc != 0:
                raise RuntimeError(f"git rm failed: {stderr}")
        if files_to_add:
            print(f"Adding {len(files_to_add)} file(s)...")
            rc, _stdout, stderr = _run_cmd(["git", "add", "--", *files_to_add], cwd=str(checkout_root))
            if rc != 0:
                raise RuntimeError(f"git add failed: {stderr}")
        print(f"Staging complete: {len(files_to_add)} added, {len(deleted_files)} deleted")

    if not _validate_staged_deploy_files(set(to_commit), context="before external repo commit", checkout_root=checkout_root):
        raise RuntimeError("staged-file validation failed")

    _validate_session_repo(repo)
    commit_msg = _integration_commit_message(args, session)
    _refuse_chat_links(commit_msg, "commit message")
    commit_cmd = ["git", "commit", "-m", commit_msg]
    if no_verify:
        commit_cmd.append("--no-verify")
    print(f"Committing {_session_repo_name(session)}: {args.title}")
    rc, _stdout, stderr = _run_cmd(commit_cmd, cwd=str(checkout_root), timeout=300)
    if rc != 0:
        raise RuntimeError(f"git commit failed: {stderr}")

    rc, commit_hash_full, stderr = _run_cmd(["git", "rev-parse", "HEAD"], cwd=str(checkout_root))
    commit_hash_full = commit_hash_full.strip()
    if rc != 0 or not commit_hash_full:
        raise RuntimeError(f"Could not resolve commit hash: {stderr}")

    _validate_session_repo(repo)
    print(f"Pushing to {remote} {branch}...")
    rc, _stdout, stderr = _run_cmd(
        ["git", "push", remote, f"HEAD:refs/heads/{branch}"],
        cwd=str(checkout_root),
        timeout=300,
    )
    if rc != 0:
        raise RuntimeError(f"git push failed: {stderr}")

    print()
    print("== DEPLOYED ==")
    print(f"Repo: {_session_repo_name(session)}")
    print(f"Commit: {commit_hash_full[:7]}")
    print(f"Files: {len(to_commit)}")
    for f in sorted(to_commit):
        print(f"  {f}")
    print(f"Branch: {branch}")


def _auto_track_only_files(
    sid: str, session: dict, selector: str, to_commit: list[str], modified: list[str], file_tracking: dict[str, str]
) -> list[str]:
    """Record files named in ``--only`` as tracked by the deploying session.

    Returns the updated tracked list. Files other sessions also track keep a
    non-blocking advisory; unrelated dirty files are still checked by the caller.
    """
    try:
        from scripts.lane_ci_source import plan_only_tracking
    except ModuleNotFoundError:
        from lane_ci_source import plan_only_tracking
    newly, advisories = plan_only_tracking(selector, to_commit, modified, file_tracking)
    for line in advisories:
        print(f"Advisory — --only file also tracked by another session:\n{line}", file=sys.stderr)
    return _record_session_tracked_files(sid, modified, newly, "--only file(s)")


def _record_session_tracked_files(sid: str, modified: list[str], newly: list[str], label: str) -> list[str]:
    """Persist ``newly`` into the session's tracked files; return the merged list."""
    if not newly:
        return modified

    def record(data: dict) -> None:
        stored = data.get("sessions", {}).get(sid)
        if stored is not None:
            known = stored.setdefault("modified_files", [])
            known.extend(path for path in newly if path not in known)

    _mutate_sessions(record)
    print(f"Tracked {len(newly)} {label} for session {sid}: " + ", ".join(newly), file=sys.stderr)
    return [*modified, *newly]


def _auto_track_lane_untracked_files(sid: str, root: Path, modified: list[str]) -> list[str]:
    """Track new Git-untracked files the lane created in its own managed worktree."""
    try:
        from scripts.lane_deploy_scope import new_untracked_files
    except ModuleNotFoundError:
        from lane_deploy_scope import new_untracked_files
    newly = new_untracked_files(root, modified)
    return _record_session_tracked_files(sid, modified, newly, "new lane worktree file(s)")


def _auto_track_worktree_dirty_files(
    sid: str, root: Path, dirty: set[str], modified: list[str], exclude: set[str]
) -> list[str]:
    """Track every dirty file of the session's own managed worktree (Bash and sub-agent edits too)."""
    try:
        from scripts.lane_deploy_scope import dirty_session_worktree_files
    except ModuleNotFoundError:
        from lane_deploy_scope import dirty_session_worktree_files
    newly = [path for path in dirty_session_worktree_files(root, dirty, modified) if path not in exclude]
    return _record_session_tracked_files(sid, modified, newly, "dirty worktree file(s)")


def _require_tracked_deploy_files(dirty_but_untracked, file_tracking, allow_untracked: bool) -> None:
    """Stop a deploy that would silently leave dirty files out of the commit.

    A wired hook shipped without its script is the failure this prevents.
    ``--allow-untracked`` leaves them out on purpose.
    """
    if not dirty_but_untracked:
        return
    print("Dirty files NOT tracked by this session (they would not be committed):", file=sys.stderr)
    for f in sorted(dirty_but_untracked):
        tracked_session = file_tracking.get(f)
        tag = f"  [also tracked by: {tracked_session}; advisory]" if tracked_session else ""
        print(f"  ? {f}{tag}", file=sys.stderr)
    if not allow_untracked:
        print(
            "DEPLOY BLOCKED — track them with: sessions.py track --session <ID> --file <path>, "
            "or rerun with --allow-untracked to leave them out on purpose.",
            file=sys.stderr,
        )
        sys.exit(1)
    print("--allow-untracked: leaving them out of this deploy.", file=sys.stderr)


def _auto_fast_forward_worktree_for_deploy(sid: str, args: argparse.Namespace, worktree_metadata: dict) -> dict | None:
    """Fast-forward a stale lane before its checkpoint; return the refreshed session.

    Skipped when the caller pinned an exact patch, checkpoint or manifest, since
    moving the base would invalidate that pin. On overlap the worktree is left
    unchanged and deploy continues on its recorded base, where the existing
    3-way replay and deletion-amplification gates decide.
    """
    if any(
        getattr(args, name, None)
        for name in ("expected_patch_id", "expected_checkpoint_commit", "expected_manifest_id")
    ):
        return None
    worktree_path = Path(str(worktree_metadata.get("path") or ""))
    if not worktree_path.is_dir():
        return None
    try:
        outcome = fast_forward_worktree_to_origin_dev(worktree_path)
    except RuntimeError as exc:
        print(f"Auto fast-forward skipped: {exc}", file=sys.stderr)
        return None
    if outcome["status"] == "blocked":
        print(
            "Auto fast-forward skipped: origin/dev also changed "
            + ", ".join(outcome["overlap"])
            + ". Deploying on the recorded base; if integration blocks, reconcile those files "
            "against origin/dev and run `sessions.py worktree refresh-base --rebase`.",
            file=sys.stderr,
        )
        return None
    if outcome["status"] != "fast_forwarded":
        return None
    for warning in outcome["warnings"]:
        print(f"Warning: {warning}", file=sys.stderr)
    print(f"Auto fast-forwarded lane worktree {outcome['previous_head'][:9]} -> {outcome['head'][:9]}.")
    try:
        refresh_session_worktree_base(sid)
    except RuntimeError as exc:
        # The worktree already moved; deploying against the old recorded base
        # would misread upstream changes as lane edits, so stop here.
        print(f"WORKTREE DEPLOY FAILED — fast-forward succeeded but base refresh failed: {exc}", file=sys.stderr)
        sys.exit(1)
    return _load_sessions().get("sessions", {}).get(sid)


def _refuse_chat_links(text: str, where: str, *, check_name: bool = False) -> None:
    """Apply the public text policy before creating the commit."""
    try:
        from scripts import public_link_guard
    except ModuleNotFoundError:
        import public_link_guard
    try:
        public_link_guard.refuse(text, where, check_name=check_name)
    except public_link_guard.ChatLinkError as error:
        raise RuntimeError(str(error)) from error


def _check_public_tree(checkout_root: Path) -> None:
    """Apply the repository naming rule even when local Git hooks are skipped."""
    guard = checkout_root / "scripts/public_link_guard.py"
    if guard.is_file():
        rc, _, stderr = _run_cmd([sys.executable, str(guard), "tree"], cwd=str(checkout_root))
        if rc:
            raise RuntimeError(stderr.strip() or "Repository naming policy check failed")


def _deploy_main_reconciliation(args: argparse.Namespace, session: dict, checkout: Path) -> None:
    """Publish an exact-tree main reconciliation through the ordinary dev locks."""
    sid = args.session
    main = args.reconcile_main
    if not re.fullmatch(r"[0-9a-f]{40}", main):
        raise RuntimeError("Main reconciliation requires a full reviewed origin/main SHA.")
    if any(getattr(args, option, None) for option in (
        "reviewed_candidate", "reviewed_base", "only", "exclude", "use_staged",
        "no_verify", "end_session", "expected_manifest_id",
    )):
        raise RuntimeError("Main reconciliation cannot be combined with patch deployment options.")
    validate_worktree_binding_mode(session)
    if not is_valid_managed_worktree_path(checkout):
        raise RuntimeError("Main reconciliation requires this session's isolated worktree.")

    def git(*argv: str) -> str:
        rc, stdout, stderr = _run_cmd(["git", *argv], cwd=str(checkout), timeout=300)
        if rc:
            raise RuntimeError(f"Main reconciliation could not run git {argv[0]}: {stderr or stdout}")
        return stdout

    try:
        from scripts.deploy_admission import admission_lock
    except ModuleNotFoundError:
        from deploy_admission import admission_lock

    timeout = getattr(args, "lock_timeout", None)
    with admission_lock(CONTROL_PLANE_ROOT / ".git" / "openmates-deploy-admission.lock", timeout=timeout or 900,
                        session=sid):
        _wait_and_acquire_session_lock(
            "vercel_deploy", sid, phase="reconciling_main_into_dev", timeout=timeout,
            poll=getattr(args, "lock_poll", 30),
        )
        published = ""
        try:
            git("fetch", "origin", "main")
            dev = _fetch_origin_dev_commit()
            _enforce_control_plane_deploy_protocol_compatible(dev)
            if git("rev-parse", "origin/main") != main:
                raise RuntimeError("origin/main moved after review. Resolve again against current main.")
            dev_tree = git("rev-parse", f"{dev}^{{tree}}")
            if git("status", "--porcelain") or git("rev-parse", "HEAD^{tree}") != dev_tree:
                raise RuntimeError("Resolve and stage the merge with the exact current dev tree before publishing.")
            head = git("rev-parse", "HEAD")
            if head == dev:
                if git("rev-parse", "MERGE_HEAD") != main:
                    raise RuntimeError("The staged merge does not use the reviewed origin/main commit.")
                message = _integration_commit_message(args, session)
                _refuse_chat_links(message, "merge message", check_name=True)
                _check_public_tree(checkout)
                git("commit", "-m", message)
                head = git("rev-parse", "HEAD")
            if git("show", "-s", "--format=%P", head).split() != [dev, main]:
                raise RuntimeError("Expected exactly the current dev and reviewed main parents.")
            if git("rev-parse", "HEAD^{tree}") != dev_tree:
                raise RuntimeError("The merge changed the dev tree. Deploy content changes separately.")
            _enforce_control_plane_sync_ready(dev)
            git("push", "origin", "HEAD:refs/heads/dev")
            published = head
            _fast_forward_control_plane(head)
        finally:
            _release_session_lock("vercel_deploy", commit_sha=published, released_by=sid)
    _save_last_deploy_sha(published)
    _mark_worktree_deployed(sid, "", published)
    _print_deployed_commit_handoff(published)


def cmd_deploy(args: argparse.Namespace) -> None:
    """Execute deployment: lint, git add, commit, push."""
    _refuse_chat_links(f"{getattr(args, 'title', '') or ''}\n{getattr(args, 'message', '') or ''}",
                       "deploy --title/--message")
    try:  # a dev deploy freeze set by the owner refuses every deploy first (scripts/deploy_freeze.py)
        from scripts import deploy_freeze
    except ModuleNotFoundError:
        import deploy_freeze
    deploy_freeze.refuse_if_frozen()
    data = _load_sessions()
    sid = args.session

    if sid not in data.get("sessions", {}):
        print(f"Error: Session {sid} not found.", file=sys.stderr)
        sys.exit(1)

    session = data["sessions"][sid]
    modified = session.get("modified_files", [])
    exclude = set(args.exclude or [])
    is_control_plane_repo = _session_is_control_plane_repo(session)
    worktree_metadata = session.get("worktree") if is_control_plane_repo and isinstance(session.get("worktree"), dict) else None
    checkout_root = _session_checkout_root(session)

    if getattr(args, "reconcile_main", None):
        if not worktree_metadata:
            raise RuntimeError("Main reconciliation requires an OpenMates worktree.")
        _deploy_main_reconciliation(args, session, checkout_root)
        return

    reviewed_candidate = str(getattr(args, "reviewed_candidate", "") or "")
    reviewed_base = str(getattr(args, "reviewed_base", "") or "")
    if reviewed_candidate or reviewed_base:
        try:
            from scripts import reviewed_deploy
        except ModuleNotFoundError:
            import reviewed_deploy
        if (not worktree_metadata or args.exclude or getattr(args, "use_staged", False)
                or getattr(args, "no_verify", False) or getattr(args, "end_session", False)
                or getattr(args, "expected_manifest_id", None)):
            raise RuntimeError("Reviewed deployment requires an existing worktree, exact --only paths and normal gates; source finalization is forbidden")
        validate_worktree_binding_mode(session)
        review = reviewed_deploy.validate(
            checkout_root, sid, reviewed_candidate, reviewed_base,
            list(getattr(args, "only", None) or []),
        )
        validate_product_session_deploy_paths(review["paths"], session=session)
        _preflight_deploy_commit_message(args, session, review["paths"])
        metadata = {**worktree_metadata, "base_commit": reviewed_base,
                    "merged_commit": reviewed_base, "reviewed_deploy": review}
        print(json.dumps({"reviewed_deploy": review}, sort_keys=True))
        _deploy_native_worktree(args, session, metadata, review["paths"], review["patch_id"])
        return

    use_staged = bool(getattr(args, "use_staged", False))
    if worktree_metadata and not use_staged:
        refreshed = _auto_fast_forward_worktree_for_deploy(sid, args, worktree_metadata)
        if refreshed is not None:
            session = refreshed
            modified = session.get("modified_files", [])
            worktree_metadata = session.get("worktree") if isinstance(session.get("worktree"), dict) else None
    dirty_files = _get_dirty_files(checkout_root=checkout_root)
    if (worktree_metadata and not use_staged and not getattr(args, "only", None)
            and is_valid_managed_worktree_path(checkout_root)):
        modified = _auto_track_worktree_dirty_files(sid, checkout_root, dirty_files, modified, exclude)
        session = {**session, "modified_files": modified}
    try:
        to_commit, selector = _resolve_deploy_selection(
            session,
            exclude=exclude,
            use_staged=use_staged,
            only=list(getattr(args, "only", None) or []),
        )
    except RuntimeError as exc:
        print(f"{_session_repo_name(session).upper()} DEPLOY FAILED — {exc}", file=sys.stderr)
        sys.exit(1)
    try:
        validate_product_session_deploy_paths(to_commit, session=session)
    except RuntimeError as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(1)
    # Deterministic problems are collected and reported together, so one retry fixes all of them.
    preflight_problems: list[str] = []
    try:
        _preflight_deploy_commit_message(args, session, to_commit)
    except RuntimeError as exc:
        preflight_problems.append(str(exc))
    manifest = _build_deploy_manifest(sid, session, to_commit, selector=selector)
    expected_manifest_id = str(getattr(args, "expected_manifest_id", "") or "")
    if expected_manifest_id and manifest["manifest_id"] != expected_manifest_id:
        print(
            "WORKTREE DEPLOY BLOCKED — deploy manifest changed after preview. "
            "Run prepare-deploy again and retry with its new manifest ID.",
            file=sys.stderr,
        )
        sys.exit(1)
    print(f"Deploy manifest: {manifest['manifest_id']} ({selector}, {len(to_commit)} source file(s))")
    worktree_patch_id = _worktree_patch_id(worktree_metadata, to_commit) if worktree_metadata and to_commit else ""
    expected_patch_id = str(getattr(args, "expected_patch_id", "") or "")
    if expected_patch_id and worktree_patch_id != expected_patch_id:
        print(
            "WORKTREE DEPLOY BLOCKED — checkpoint patch changed before integration. "
            "Create a new checkpoint and retry.",
            file=sys.stderr,
        )
        sys.exit(1)
    pending_worktree_commit = _pending_worktree_push_commit(
        sid,
        worktree_patch_id,
        to_commit,
        dirty_files,
    ) if worktree_patch_id else ""

    # Session file lists are advisory and may include already-finished work.
    file_tracking: dict[str, str] = {}
    for other_sid, other_info in data.get("sessions", {}).items():
        if other_sid == sid:
            continue
        if _session_repo_id(other_info) != _session_repo_id(session):
            continue
        for of in other_info.get("modified_files", []):
            file_tracking[of] = other_sid

    modified = _auto_track_only_files(sid, session, selector, to_commit, modified, file_tracking)
    if selector == "only" and worktree_metadata and is_valid_managed_worktree_path(checkout_root):
        modified = _auto_track_lane_untracked_files(sid, checkout_root, modified)
    try:
        from scripts.lane_deploy_scope import omitted_only_files, omitted_only_message
    except ModuleNotFoundError:
        from lane_deploy_scope import omitted_only_files, omitted_only_message
    omitted = omitted_only_files(selector, to_commit, dirty_files, modified, exclude)
    if omitted:
        preflight_problems.append(omitted_only_message(sid, omitted))
    dirty_but_untracked = [f for f in dirty_files if f not in modified and f not in exclude]
    if (preflight_problems and dirty_but_untracked and to_commit and is_control_plane_repo
            and not getattr(args, "allow_untracked", False)):
        preflight_problems.append(
            "Dirty files NOT tracked by this session (they would not be committed): "
            + ", ".join(sorted(dirty_but_untracked))
            + ". Track them (sessions.py track --session <ID> --file <path>) or pass --allow-untracked."
        )
    if preflight_problems:
        print(
            f"WORKTREE DEPLOY FAILED — {len(preflight_problems)} problem(s); fix all of them, then retry once:",
            file=sys.stderr,
        )
        for number, problem in enumerate(preflight_problems, 1):
            print(f"{number}. {problem}", file=sys.stderr)
        sys.exit(1)

    if not is_control_plane_repo:
        try:
            _deploy_external_repo(args, session, to_commit, dirty_but_untracked)
        except RuntimeError as exc:
            print(f"{_session_repo_name(session).upper()} DEPLOY FAILED — {exc}", file=sys.stderr)
            sys.exit(1)
        if getattr(args, "end_session", False):
            cmd_end(argparse.Namespace(
                session=sid,
                force=False,
                skip_visual_smoke_reason=getattr(args, "skip_visual_smoke_reason", None),
            ))
        return

    if not to_commit or pending_worktree_commit:
        git_summary = _get_git_status_summary()
        if git_summary.get("unpushed", 0) > 0:
            rc, commit_hash_full, _ = _run_cmd(["git", "rev-parse", "HEAD"])
            commit_hash_full = (commit_hash_full or "").strip() if rc == 0 else ""
            commit_hash = commit_hash_full[:7] if commit_hash_full else "unknown"

            unpushed_files = _get_unpushed_files()
            _enforce_embed_registry_validation(unpushed_files)

            deploy_lock_held = False
            try:
                _wait_and_acquire_session_lock(
                    "vercel_deploy",
                    sid,
                    phase="pushing_existing_commit",
                    timeout=getattr(args, "lock_timeout", None),
                    poll=getattr(args, "lock_poll", 30),
                )
                deploy_lock_held = True
            except RuntimeError as exc:
                print(str(exc), file=sys.stderr)
                sys.exit(1)
            print(f"Dev deploy push lock acquired for commit {commit_hash}.")

            try:
                _verify_vercel_build_machine_for_paths(unpushed_files)
            except RuntimeError as exc:
                if deploy_lock_held:
                    _release_session_lock("vercel_deploy", released_by=sid)
                print(f"VERCEL BUILD MACHINE GATE FAILED — {exc}", file=sys.stderr)
                sys.exit(1)
            try:
                _enforce_control_plane_deploy_protocol_compatible(_fetch_origin_dev_commit())
            except RuntimeError as exc:
                if deploy_lock_held:
                    _release_session_lock("vercel_deploy", released_by=sid)
                print(f"CONTROL-PLANE DEPLOY PROTOCOL GATE FAILED — {exc}", file=sys.stderr)
                sys.exit(1)

            print(f"No files to commit; pushing {git_summary['unpushed']} existing commit(s) to origin dev...")
            rc, stdout, stderr = _run_cmd(["git", "push", "origin", "dev"])
            if rc != 0:
                if deploy_lock_held:
                    _release_session_lock("vercel_deploy", released_by=sid)
                print(f"git push failed: {stderr}", file=sys.stderr)
                print("Existing local commit(s) were not pushed.")
                sys.exit(1)
            if deploy_lock_held:
                _release_session_lock("vercel_deploy", released_by=sid)

            if commit_hash_full:
                _save_last_deploy_sha(commit_hash_full)
            if pending_worktree_commit:
                _mark_worktree_deployed(sid, worktree_patch_id, commit_hash_full)

            print()
            print("== DEPLOYED ==")
            print(f"Commit: {commit_hash}")
            print("Files: 0 (resumed previous deploy push)")
            print("Branch: dev")
            _print_deployed_commit_handoff(commit_hash_full)
            _maybe_start_verification_session(args, sid, commit_hash_full)

            if getattr(args, "end_session", False):
                latest_data = _load_sessions()
                latest_session = latest_data.get("sessions", {}).get(sid, session)
                _enforce_visual_smoke_end_gate(
                    sid,
                    latest_session,
                    modified or _get_unpushed_files(),
                    skip_reason=getattr(args, "skip_visual_smoke_reason", None),
                    commit_sha=commit_hash_full,
                )
                _enforce_proof_video_end_gate(
                    sid,
                    latest_session,
                    modified or _get_unpushed_files(),
                    commit_sha=commit_hash_full,
                )
                try:
                    finalize_session_worktree(sid, target_ref=commit_hash_full)
                except RuntimeError as exc:
                    print(f"DEPLOYED BUT SESSION FINALIZATION BLOCKED — {exc}", file=sys.stderr)
                    print(f"Retry after resolving residual work: python3 scripts/sessions.py end --session {sid}", file=sys.stderr)
                    sys.exit(1)
                print(f"Session {sid} ended.")
            else:
                latest_data = _load_sessions()
                latest_session = latest_data.get("sessions", {}).get(sid, session)
                _record_proof_video_deploy_pending(
                    sid,
                    latest_session,
                    modified or _get_unpushed_files(),
                    commit_sha=commit_hash_full,
                )
            sys.exit(0)

        # Surface untracked dirty files so the caller knows why nothing was committed
        if dirty_but_untracked:
            print("No tracked files to commit, but these dirty files are NOT tracked by this session:", file=sys.stderr)
            for f in sorted(dirty_but_untracked):
                tracked_session = file_tracking.get(f)
                tag = f"  [also tracked by: {tracked_session}; advisory]" if tracked_session else ""
                print(f"  ? {f}{tag}", file=sys.stderr)
            print("Run: sessions.py track --session <ID> --file <path>  to include them.", file=sys.stderr)
        else:
            print("No files to commit.")
        sys.exit(2)

    _require_tracked_deploy_files(dirty_but_untracked, file_tracking, getattr(args, "allow_untracked", False))

    if worktree_metadata and to_commit:
        validate_worktree_binding_mode(session)
        _deploy_native_worktree(args, session, worktree_metadata, to_commit, worktree_patch_id)
        return

    # Contract/test traceability is never bypassed by --skip-tests or --no-verify.
    _run_specification_gate(to_commit, session_id=sid, checkout_root=PROJECT_ROOT)

    _enforce_embed_registry_validation(to_commit)
    _enforce_generated_sdk_app_skills(to_commit)
    _enforce_rust_sdk_inventory(to_commit)

    # 1. Run linter (with CSS/HTML support and longer timeout)
    no_verify = getattr(args, "no_verify", False)
    lint_flags = _get_lint_flags(to_commit)
    if lint_flags and not no_verify:
        print("Running linter...")
        rc, stdout, stderr = _run_lint(to_commit)
        if rc != 0:
            print("LINT FAILED — aborting deploy:", file=sys.stderr)
            if stdout:
                print(stdout, file=sys.stderr)
            if stderr:
                print(stderr, file=sys.stderr)
            sys.exit(1)
        print("Lint: PASSED")
    elif lint_flags and no_verify:
        print("Lint: SKIPPED (--no-verify)")

    # 1b. Translation build + validation — generated JSON is ignored by git but
    # required at runtime, so deploy must refresh it before validation/restart.
    if _has_frontend_files(to_commit):
        print("Generating locale JSON (build:translations)...")
        rc, stdout, stderr = _run_translation_build()
        if rc != 0:
            print("TRANSLATION BUILD FAILED — aborting deploy:", file=sys.stderr)
            if stdout:
                print(stdout, file=sys.stderr)
            if stderr:
                print(stderr, file=sys.stderr)
            sys.exit(1)
        print("Translations build: PASSED")

        print("Running translation validation (validate:locales)...")
        rc, stdout, stderr = _run_translation_validation()
        if rc != 0:
            print("TRANSLATION VALIDATION FAILED — aborting deploy:", file=sys.stderr)
            if stdout:
                print(stdout, file=sys.stderr)
            if stderr:
                print(stderr, file=sys.stderr)
            print("", file=sys.stderr)
            print("Fix: update the relevant YAML source under", file=sys.stderr)
            print("  frontend/packages/ui/src/i18n/sources/", file=sys.stderr)
            print("Then run: cd frontend/packages/ui && npm run build:translations && npm run validate:locales", file=sys.stderr)
            sys.exit(1)
        else:
            print("Translations: PASSED")

    # 1c. Test enforcement gate — warn if related specs exist but weren't run
    skip_tests_reason = getattr(args, "skip_tests_reason", None)
    _run_test_enforcement_gate(to_commit, skip_tests_reason)

    # 1d. Public SDK changes must keep npm/pip feature parity and hide crypto
    # details behind cleartext APIs before any commit reaches dev.
    _enforce_sdk_cleartext_gate(to_commit)

    if getattr(args, "require_parity", False):
        print("Checking latest parity evidence...")
        rc, stdout, stderr = _run_cmd([sys.executable, "scripts/verify_parity.py", "--check", "--no-skips"])
        if rc != 0:
            print("PARITY GATE FAILED — run python3 scripts/verify_parity.py --run before deploying.", file=sys.stderr)
            if stdout:
                print(stdout, file=sys.stderr)
            if stderr:
                print(stderr, file=sys.stderr)
            sys.exit(1)
        print("Parity evidence: PASSED")

    # 1e. Pytest gate — hard-block on failing related pytest unit tests
    _run_pytest_gate(to_commit, skip_reason=skip_tests_reason, no_verify=no_verify)

    try:
        _verify_vercel_build_machine_for_paths(to_commit)
    except RuntimeError as exc:
        print(f"VERCEL BUILD MACHINE GATE FAILED — {exc}", file=sys.stderr)
        sys.exit(1)
    deploy_lock_held = False
    try:
        _wait_and_acquire_session_lock(
            "vercel_deploy",
            sid,
            phase="preparing_commit",
            timeout=getattr(args, "lock_timeout", None),
            poll=getattr(args, "lock_poll", 30),
        )
        deploy_lock_held = True
    except RuntimeError as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(1)
    print("Dev deploy push lock acquired for commit preparation.")

    try:
        _enforce_control_plane_deploy_protocol_compatible(_fetch_origin_dev_commit())
    except RuntimeError as exc:
        if deploy_lock_held:
            _release_session_lock("vercel_deploy", released_by=sid)
        print(f"CONTROL-PLANE DEPLOY PROTOCOL GATE FAILED — {exc}", file=sys.stderr)
        sys.exit(1)

    # 2. Git add — reset any staged files not belonging to this session first,
    # to prevent index bleed from concurrent sessions that already ran git add.
    staged_files = _get_staged_files()
    foreign_staged = [f for f in staged_files if f not in to_commit]
    if foreign_staged:
        if use_staged:
            print("--use-staged found staged files outside this session; aborting to avoid index bleed:", file=sys.stderr)
            for f in sorted(foreign_staged):
                print(f"  - {f}", file=sys.stderr)
            if deploy_lock_held:
                _release_session_lock("vercel_deploy", released_by=sid)
            sys.exit(1)
        print(f"Unstaging {len(foreign_staged)} file(s) staged by another session...")
        rc, _, stderr = _run_cmd(["git", "reset", "HEAD"] + foreign_staged)
        if rc != 0:
            print(f"git reset failed: {stderr}", file=sys.stderr)
            if deploy_lock_held:
                _release_session_lock("vercel_deploy", released_by=sid)
            sys.exit(1)

    if use_staged:
        # The authoritative exact-set check immediately before commit covers
        # both missing and foreign staged paths. Avoid a second partial check
        # here that can race with another session and report the wrong cause.
        print(f"Using pre-staged changes for {len(to_commit)} tracked file(s)")
    else:
        # Separate existing files from deleted files — git add fails on deleted files,
        # but they may already be staged via git rm. Only add files that exist on disk.
        files_to_add = [f for f in to_commit if (CONTROL_PLANE_ROOT / f).exists()]
        deleted_files = [f for f in to_commit if not (CONTROL_PLANE_ROOT / f).exists()]

        if deleted_files:
            # Ensure deleted files are staged (git rm --cached is safe even if already staged)
            print(f"Staging {len(deleted_files)} deleted file(s)...")
            rc, _, stderr = _run_cmd(["git", "rm", "--cached", "--ignore-unmatch"] + deleted_files)
            if rc != 0:
                print(f"git rm failed: {stderr}", file=sys.stderr)
                if deploy_lock_held:
                    _release_session_lock("vercel_deploy", released_by=sid)
                sys.exit(1)

        if files_to_add:
            print(f"Adding {len(files_to_add)} file(s)...")
            rc, _, stderr = _run_cmd(["git", "add"] + files_to_add)
            if rc != 0:
                print(f"git add failed: {stderr}", file=sys.stderr)
                if deploy_lock_held:
                    _release_session_lock("vercel_deploy", released_by=sid)
                sys.exit(1)

        print(f"Staging complete: {len(files_to_add)} added, {len(deleted_files)} deleted")

    try:
        _verify_vercel_build_machine_for_paths(to_commit)
    except RuntimeError as exc:
        if deploy_lock_held:
            _release_session_lock("vercel_deploy", released_by=sid)
        print(f"VERCEL BUILD MACHINE GATE FAILED — {exc}", file=sys.stderr)
        print("No commit was created.", file=sys.stderr)
        sys.exit(1)
    if not _validate_staged_deploy_files(
        set(to_commit),
        context="before commit",
    ):
        if deploy_lock_held:
            _release_session_lock("vercel_deploy", released_by=sid)
        sys.exit(1)

    # 3. Git commit
    commit_msg = args.title
    if args.message:
        commit_msg += "\n\n" + args.message

    # Append task summary into the commit description if session has a linked task
    linked_task_id = session.get("task_id")
    if linked_task_id:
        linked_task = _load_task(linked_task_id)
        if linked_task:
            task_summary = linked_task.get("summary", "").strip()
            if task_summary:
                commit_msg += "\n\n" + task_summary

    _validate_specification_commit_message(to_commit, commit_msg)
    try:
        _refuse_chat_links(commit_msg, "commit message", check_name=True)
        _check_public_tree(CONTROL_PLANE_ROOT)
    except RuntimeError:
        if deploy_lock_held:
            _release_session_lock("vercel_deploy", released_by=sid)
        raise

    no_verify = getattr(args, "no_verify", False)
    if no_verify:
        print(
            "WARNING: committing without pre-commit hooks (--no-verify).",
            file=sys.stderr,
        )
    commit_cmd = ["git", "commit", "-m", commit_msg]
    if no_verify:
        commit_cmd.append("--no-verify")
    # Skip pre-commit locale validation — sessions.py already ran it above.
    os.environ["OPENMATES_SKIP_PRECOMMIT_LOCALES"] = "1"
    print(f"Committing: {args.title}")
    rc, stdout, stderr = _run_cmd(commit_cmd)
    os.environ.pop("OPENMATES_SKIP_PRECOMMIT_LOCALES", None)
    if rc != 0:
        if deploy_lock_held:
            _release_session_lock("vercel_deploy", released_by=sid)
        print(f"git commit failed: {stderr}", file=sys.stderr)
        sys.exit(1)

    # Extract commit hash — one rev-parse call, slice for short form
    rc, commit_hash_full, _ = _run_cmd(["git", "rev-parse", "HEAD"])
    commit_hash_full = (commit_hash_full or "").strip()
    commit_hash = commit_hash_full[:7] if commit_hash_full else "unknown"
    if worktree_metadata:
        _record_worktree_pending_commit(sid, worktree_patch_id, commit_hash_full)

    # 4. Git push. Vercel/test readiness is commit-scoped via
    # --expected-commit, so this mutex must not outlive the push.
    try:
        _enforce_control_plane_deploy_protocol_compatible(_fetch_origin_dev_commit())
    except RuntimeError as exc:
        if deploy_lock_held:
            _release_session_lock("vercel_deploy", released_by=sid)
        print(f"CONTROL-PLANE DEPLOY PROTOCOL GATE FAILED — {exc}", file=sys.stderr)
        print("Commit was created locally but not pushed.", file=sys.stderr)
        sys.exit(1)
    print("Pushing to origin dev...")
    rc, stdout, stderr = _run_cmd(["git", "push", "origin", "dev"])
    if rc != 0:
        if deploy_lock_held:
            _release_session_lock("vercel_deploy", released_by=sid)
        print(f"git push failed: {stderr}", file=sys.stderr)
        print("Commit was created locally but not pushed.")
        sys.exit(1)
    if deploy_lock_held:
        _release_session_lock("vercel_deploy", released_by=sid)

    # Persist last deploy SHA for --since-last-deploy
    if commit_hash_full:
        _save_last_deploy_sha(commit_hash_full.strip())

    print()
    print("== DEPLOYED ==")
    print(f"Commit: {commit_hash}")
    print(f"Files: {len(to_commit)}")
    for f in sorted(to_commit):
        print(f"  {f}")
    print("Branch: dev")
    _print_deployed_commit_handoff(commit_hash_full)
    _maybe_start_verification_session(args, sid, commit_hash_full)

    if worktree_metadata:
        _mark_worktree_deployed(sid, worktree_patch_id, commit_hash_full)

    # Check related architecture docs
    related = _find_related_docs(to_commit)
    if related:
        print()
        print("Verify these architecture docs are still accurate:")
        for doc in related:
            print(f"  - docs/architecture/{doc}")

    # Auto-end session if --end flag is set
    if getattr(args, "end_session", False):
        latest_data = _load_sessions()
        latest_session = latest_data.get("sessions", {}).get(sid, session)
        _enforce_visual_smoke_end_gate(
            sid,
            latest_session,
            to_commit,
            skip_reason=getattr(args, "skip_visual_smoke_reason", None),
            commit_sha=commit_hash_full,
        )
        _enforce_proof_video_end_gate(sid, latest_session, to_commit, commit_sha=commit_hash_full)
        try:
            finalize_session_worktree(sid, target_ref=commit_hash_full)
        except RuntimeError as exc:
            print(f"DEPLOYED BUT SESSION FINALIZATION BLOCKED — {exc}", file=sys.stderr)
            print(f"Retry after resolving residual work: python3 scripts/sessions.py end --session {sid}", file=sys.stderr)
            sys.exit(1)
        print(f"\nSession {sid} ended.")
    else:
        latest_data = _load_sessions()
        latest_session = latest_data.get("sessions", {}).get(sid, session)
        _record_proof_video_deploy_pending(
            sid,
            latest_session,
            to_commit,
            commit_sha=commit_hash_full,
        )


def cmd_worktree(args: argparse.Namespace) -> None:
    """Manage automatic local session worktrees."""
    if args.worktree_action in {"bind-task", "bind-codex"}:
        try:
            result = bind_agent_task_session(
                args.session, args.agent_task, expected_worktree=args.expected_worktree,
                previous_owner_stopped=args.previous_owner_stopped,
            )
        except (OSError, RuntimeError, ValueError) as exc:
            print(f"Error: {exc}", file=sys.stderr)
            sys.exit(2)
        print(json.dumps(result, sort_keys=True))
        return
    if args.worktree_action == "root-dirty":
        try:
            result = list_root_dirty_files(path_prefix=args.path_prefix or "")
        except (OSError, RuntimeError, ValueError) as exc:
            print(f"Error: {exc}", file=sys.stderr)
            sys.exit(2)
        print(json.dumps(result, indent=2, sort_keys=True))
        return
    if args.worktree_action == "import-root":
        try:
            result = import_root_dirty_file(
                args.file,
                session_id=args.session or "",

            )
        except (OSError, RuntimeError, ValueError) as exc:
            print(f"Error: {exc}", file=sys.stderr)
            sys.exit(2)
        print(json.dumps(result, sort_keys=True))
        return
    if args.worktree_action == "ensure":
        try:
            metadata = ensure_session_worktree(args.session)
        except (RuntimeError, OSError, ValueError) as exc:
            print(f"Error: {exc}", file=sys.stderr)
            sys.exit(1)
        print("== SESSION WORKTREE ==")
        print(f"Session: {args.session}")
        print(f"Path: {metadata['path']}")
        print(f"Base: {metadata.get('base_commit', '')[:9]}")
        print(f"Status: {metadata.get('status', 'active')}")
        print("Use this path as the working directory for source edits.")
        return
    if args.worktree_action == "refresh-base":
        try:
            if getattr(args, "rebase", False):
                result = refresh_session_worktree_base(args.session, rebase=True)
            else:
                result = refresh_session_worktree_base(args.session)
        except (RuntimeError, ValueError) as exc:
            print(f"Error: {exc}", file=sys.stderr)
            sys.exit(2)
        print(json.dumps(result, sort_keys=True))
        return
    if args.worktree_action == "restore-archive":
        policy = _expiry_policy()
        archive = args.archive or ""
        if not archive:
            manifest = policy.find_recovery_record(_load_sessions(), session_id=getattr(args, "session", "") or "")
            archive = str((manifest or {}).get("recovery_archive") or "")
        if not archive:
            print("Error: no recovery archive recorded for this session (pass --session or --archive)", file=sys.stderr)
            sys.exit(1)
        date = policy.archive_deletion_date(Path(archive), WORKTREE_EXPIRY_ARCHIVE_RETENTION_HOURS)
        if date is None:
            print(f"Error: archive {archive} no longer exists (deleted after "
                  f"{WORKTREE_EXPIRY_ARCHIVE_RETENTION_HOURS // 24} days)", file=sys.stderr)
            sys.exit(1)
        print(f"Recovery archive: {archive}\nDeleted automatically on: {date}\nRestore steps:")
        for number, step in enumerate(policy.restore_steps(archive), 1):
            print(f"  {number}. {step}")
        return
    if args.worktree_action == "expire":
        try:
            report = expire_managed_worktrees(
                max_age_hours=args.max_age_hours, dry_run=getattr(args, "dry_run", False),
                preserve_unfinished=getattr(args, "preserve_unfinished", False),
            )
        except (OSError, RuntimeError, ValueError) as exc:
            print(f"Error: {exc}", file=sys.stderr)
            sys.exit(1)
        if args.format == "json":
            print(json.dumps(report, indent=2, sort_keys=True))
        else:
            print("== WORKTREE HARD EXPIRY ==")
            print(f"Maximum age: {report['max_age_hours']} hours")
            print(f"Inspected: {report['inspected']}")
            if report.get("dry_run"):
                print("DRY RUN: nothing was archived, deleted or pruned")
                print(f"Would delete: {len(report['would_delete'])}")
                print(f"Archive required: {len(report['archive_required'])}")
                print(f"Would prune archives: {len(report['would_prune_archives'])}")
            print(f"Deleted: {len(report['deleted'])}")
            print(f"Retained: {len(report['retained'])}")
            for name in report.get("pruned_archives", []):
                print(f"  pruned archive: {name}")
            if report.get("queued"):
                print("Cleanup queued for the elected disk coordinator.")
            for failure in report["failures"]:
                print(f"  ! {failure['path']}: {failure['error']}")
        if report["failures"]:
            sys.exit(1)
        return
    if args.worktree_action == "cleanup":
        if args.idle_hours < WORKTREE_CLEANUP_IDLE_HOURS:
            print(
                f"Error: --idle-hours below {WORKTREE_CLEANUP_IDLE_HOURS} is not allowed for worktree cleanup",
                file=sys.stderr,
            )
            sys.exit(2)
        deleted = cleanup_session_worktrees(idle_hours=args.idle_hours)
        print(f"Deleted safely classified stale worktrees: {len(deleted)}")
        for session_id in deleted:
            print(f"  - {session_id}")
        return
    if args.worktree_action == "reconcile":
        requested_classes = set(args.only_class) if getattr(args, "only_class", None) else None
        idle_floor = _reconcile_idle_threshold(None, requested_classes)
        if args.idle_hours is not None and args.idle_hours < idle_floor and not args.only:
            print(
                f"Error: --idle-hours below {idle_floor} requires at least one --only SESSION_ID",
                file=sys.stderr,
            )
            sys.exit(2)
        approved_obsolete = set(args.approve_obsolete or [])
        only_session_ids = set(args.only or [])
        unscoped_approvals = sorted(approved_obsolete - only_session_ids)
        if unscoped_approvals:
            required_scope = " ".join(f"--only {session_id}" for session_id in unscoped_approvals)
            print(
                f"Error: every --approve-obsolete ID requires matching scope: {required_scope}",
                file=sys.stderr,
            )
            sys.exit(2)
        persist_scheduler_health = args.apply_safe and not only_session_ids
        try:
            if persist_scheduler_health:
                _write_worktree_reconciliation_started(args.target)
            report = reconcile_session_worktrees(
                target_ref=args.target,
                idle_hours=args.idle_hours,
                apply_safe=args.apply_safe,
                approved_obsolete=approved_obsolete,
                only_session_ids=only_session_ids,
                only_classes=set(args.only_class) if getattr(args, "only_class", None) else None,
            )
            if persist_scheduler_health:
                _write_worktree_reconciliation_report(report)
        except (OSError, RuntimeError, ValueError) as exc:
            print(f"Error: {exc}", file=sys.stderr)
            sys.exit(1)
        if args.format == "json":
            print(json.dumps(report, indent=2, sort_keys=True))
        else:
            counts: dict[str, int] = {}
            for item in report["items"]:
                classification = str(item.get("classification") or "unknown")
                counts[classification] = counts.get(classification, 0) + 1
            print("== WORKTREE RECONCILIATION ==")
            print(f"Target: {report['target_ref']} ({report['target_commit'][:10]})")
            print(f"Inspected: {len(report['items'])}")
            print(f"Deleted: {len(report['deleted'])}")
            print(f"Unresolved: {len(report['unresolved'])}")
            for classification, count in sorted(counts.items()):
                print(f"  {classification}: {count}")
            for item in report["unresolved"]:
                print(f"  ! {item.get('session_id')}: {item.get('classification')} ({item.get('reason_code', '')})")
        return
    if args.worktree_action == "release-readiness":
        try:
            report = worktree_release_readiness(
                target_ref=args.target,
                excluded_active=set(args.exclude_active or []),
            )
        except (OSError, RuntimeError, ValueError) as exc:
            print(f"Error: {exc}", file=sys.stderr)
            sys.exit(1)
        if args.format == "json":
            print(json.dumps(report, indent=2, sort_keys=True))
        else:
            print("== WORKTREE RELEASE READINESS ==")
            print(f"Target: {report['target_ref']} ({report['target_commit'][:10]})")
            print(f"Ready: {'yes' if report['ready'] else 'no'}")
            if report["excluded_active"]:
                print("Explicitly excluded recent work: " + ", ".join(report["excluded_active"]))
            if report["parked_worktrees"]:
                print("Parked (preserved, owner recorded why it waits): " + ", ".join(report["parked_worktrees"]))
            if report["blocking_worktrees"]:
                print("Blocking worktrees: " + ", ".join(report["blocking_worktrees"]))
                for item in report["items"]:
                    if item.get("readiness") == "blocking":
                        session = item.get("session") if isinstance(item.get("session"), dict) else {}
                        print(f"  ! {item.get('session_id')}: {item.get('classification')} "
                              f"({item.get('reason_code', '')}), chat {str(session.get('agent_task_id') or '?')[:8]}, "
                              f"{len(item.get('changed_files') or [])} files")
                print("Owners finish or park their work: python3 scripts/worktree_wip.py list")
            if report["blocked_deploys"]:
                print("Blocked deploys: " + ", ".join(report["blocked_deploys"]))
            if not report["ready"]:
                print(f"Inspect: python3 scripts/sessions.py worktree reconcile --target {args.target}")
                print(
                    "Delete proven stale work: python3 scripts/sessions.py worktree reconcile "
                    f"--target {args.target} --idle-hours {WORKTREE_CLEANUP_IDLE_HOURS} --apply-safe"
                )
                print("Exclude only user-confirmed recent work with repeated --exclude-active <SESSION_ID> flags.")
        if not report["ready"]:
            sys.exit(1)
        return
    print("Error: unknown worktree action", file=sys.stderr)
    sys.exit(1)


def cmd_specification(args: argparse.Namespace) -> None:
    """Run current Specification workflow tooling against one routed worktree."""
    if args.specification_action in {"export-prompt-waiver", "import-prompt-waiver"}:
        try:
            try:
                from scripts import specification_prompt_waiver as waiver
            except ModuleNotFoundError:
                import specification_prompt_waiver as waiver
            data = _load_sessions()
            session_id = _resolve_session_id(data, session_id=args.session)
            session = data["sessions"][session_id]
            root = _session_checkout_root(session).resolve()
            if args.specification_action == "export-prompt-waiver":
                output = Path(args.output).resolve()
                if not (output.is_relative_to(root / ".runtime") or output.is_relative_to(CONTROL_PLANE_ROOT / "logs")):
                    raise ValueError("Human evidence export must stay in private runtime/log storage")
                source = {"provider": args.provider, "session_id": args.source_session,
                          "message_id": args.message_id}
                if not source["message_id"]:
                    if args.provider != "claude":
                        raise ValueError("--message-id is required for Codex waiver sources")
                    source["message_id"] = waiver.decisions.find_user_message_id(source, args.quote)
                value = waiver.build_export(root, session_id, session, plan=args.plan,
                    specifications=args.specification, source=source, quote=args.quote)
                encoded = (json.dumps(value, indent=2, sort_keys=True) + "\n").encode()
                waiver.write_private(output, encoded)
                print(json.dumps({"waiver_export": str(output), "sha256": hashlib.sha256(encoded).hexdigest(),
                    "task_id": value["scope"]["task_id"], "approval_recorded": False}))
            else:
                binding = waiver.import_export(CONTROL_PLANE_ROOT, Path(args.evidence), args.sha256, session_id, session)
                def record(current: dict) -> dict:
                    owner = current["sessions"][session_id]
                    if waiver.task_id(owner) != binding["task_id"]:
                        raise ValueError("Owning Task changed before waiver import")
                    receipts = owner.setdefault(waiver.STATE_KEY, [])
                    if not any(row.get("binding_id") == binding["binding_id"] for row in receipts):
                        receipts.append(binding)
                    return binding
                print(json.dumps({"prompt_waiver": _mutate_sessions(record), "approval_recorded": False}))
        except (OSError, RuntimeError, ValueError, TypeError, KeyError) as exc:
            print(f"Error: {exc}", file=sys.stderr)
            sys.exit(2)
        return
    if args.specification_action != "approval-pdf":
        print(f"Unknown Specification action: {args.specification_action}", file=sys.stderr)
        sys.exit(2)
    try:
        data = _load_sessions()
        session_id = _resolve_session_id(data, session_id=args.session)
        checkout_root = _session_checkout_root(data["sessions"][session_id]).resolve()
        if Path(args.bundle).is_absolute():
            raise ValueError("Specification bundle must be a repository-relative path")
        relative_bundle = _canonical_stored_repo_path(args.bundle)
        bundle = (checkout_root / relative_bundle).resolve()
        bundle.relative_to(checkout_root)

        # Import from the immutable current control plane, but bind all source
        # and Git-baseline reads to the selected session checkout.
        from scripts import specification_approval_pdf

        original_specification_root = specification_approval_pdf.specifications.REPO_ROOT
        original_module_root = specification_approval_pdf.REPO_ROOT
        specification_approval_pdf.specifications.REPO_ROOT = checkout_root
        specification_approval_pdf.REPO_ROOT = checkout_root
        command = [str(bundle), "--baseline-ref", args.baseline_ref]
        if args.new_specification:
            command.append("--new-specification")
        if args.no_upload:
            command.append("--no-upload")
        if args.dry_run_upload:
            command.append("--dry-run-upload")
        if args.json:
            command.append("--json")
        try:
            result = specification_approval_pdf.main(command)
        finally:
            specification_approval_pdf.specifications.REPO_ROOT = original_specification_root
            specification_approval_pdf.REPO_ROOT = original_module_root
    except (OSError, RuntimeError, ValueError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        sys.exit(2)
    if result:
        sys.exit(result)



def cmd_context(args: argparse.Namespace) -> None:
    """Load and print a specific doc on demand (instruction doc or architecture doc)."""

    # ── --list: show all available docs ───────────────────────────────────
    if getattr(args, "list", False):
        # Build reverse map: doc filename -> which tags auto-load it
        doc_to_tags: dict[str, list[str]] = {}
        for tag, docs in TAG_TO_DOCS.items():
            for doc_filename in docs:
                doc_to_tags.setdefault(doc_filename, []).append(tag)

        print("== AVAILABLE INSTRUCTION DOCS (docs/contributing/ & docs/design-guide/) ==")
        print()
        rows = []
        for search_dir, prefix in [
            (CONTRIBUTING_GUIDES_DIR, "guides/"),
            (CONTRIBUTING_STANDARDS_DIR, "standards/"),
            (DESIGN_GUIDE_DIR, "design-guide/"),
        ]:
            if not search_dir.exists():
                continue
            for f in sorted(search_dir.iterdir()):
                if f.suffix != ".md":
                    continue
                rel_key = prefix + f.name
                try:
                    lines = sum(1 for _ in open(f))
                except OSError:
                    lines = 0
                tags_that_load = doc_to_tags.get(rel_key, [])
                is_deploy = rel_key in DEPLOY_PHASE_DOCS
                tag_str = f"auto: {', '.join(tags_that_load)}" if tags_that_load else (
                    "deploy-phase" if is_deploy else "manual only")
                rows.append((rel_key, lines, tag_str))
        if rows:
            max_name = max(len(r[0]) for r in rows)
            print(f"  {'Name':<{max_name}}  {'Lines':>5}  Tags")
            print(f"  {'-' * max_name}  {'-----':>5}  ----")
            for name, lines, tag_str in rows:
                print(f"  {name:<{max_name}}  {lines:>5}  {tag_str}")
        print()
        print("== AVAILABLE ARCHITECTURE DOCS (docs/architecture/) ==")
        print()
        if ARCH_DOCS_DIR.exists():
            arch_rows = []
            for f in sorted(ARCH_DOCS_DIR.rglob("*.md")):
                if f.stem == "README":
                    continue
                try:
                    lines = sum(1 for _ in open(f))
                except OSError:
                    lines = 0
                rel = str(f.relative_to(ARCH_DOCS_DIR))
                desc = ARCH_DOC_DESCRIPTIONS.get(f.stem, "")
                arch_rows.append((rel, lines, desc))
            max_arch = max(len(r[0]) for r in arch_rows) if arch_rows else 10
            print(f"  {'Name':<{max_arch}}  {'Lines':>5}  Description")
            print(f"  {'-' * max_arch}  {'-----':>5}  -----------")
            for name, lines, desc in arch_rows:
                print(f"  {name:<{max_arch}}  {lines:>5}  {desc}")
        print()
        print("Load with: sessions.py context --doc <name>")
        return

    doc_name = args.doc
    if not doc_name:
        print("Error: provide --doc <name> or --list.", file=sys.stderr)
        sys.exit(1)

    # Built-in virtual doc: skill-coverage
    if doc_name in ("skill-coverage", "skill-test-coverage"):
        coverage = _get_skill_test_coverage()
        print("== SKILL TEST COVERAGE ==")
        print(coverage)
        print("== END SKILL TEST COVERAGE ==")
        return

    # Try instruction doc first (contributing/guides, contributing/standards, design-guide)
    # Allow with or without .md extension
    if not doc_name.endswith(".md"):
        doc_name_md = doc_name + ".md"
    else:
        doc_name_md = doc_name
        doc_name = doc_name[:-3]

    # Search contributing/guides/, contributing/standards/, design-guide/ by filename
    instruction_dirs = [
        ("contributing/guides", CONTRIBUTING_GUIDES_DIR),
        ("contributing/standards", CONTRIBUTING_STANDARDS_DIR),
        ("design-guide", DESIGN_GUIDE_DIR),
    ]
    for label, search_dir in instruction_dirs:
        candidate = search_dir / doc_name_md
        if candidate.exists():
            with open(candidate) as f:
                content = f.read()
            print(f"== docs/{label}/{doc_name_md} ==")
            print(content.rstrip())
            print(f"\n== END {doc_name_md} ==")
            return

    # Check docs/architecture/ (search subdirectories too)
    arch_path = ARCH_DOCS_DIR / doc_name_md
    if arch_path.exists():
        with open(arch_path) as f:
            content = f.read()
        print(f"== docs/architecture/{doc_name_md} ==")
        print(content.rstrip())
        print(f"\n== END {doc_name_md} ==")
        return
    # Search subdirectories by filename
    if ARCH_DOCS_DIR.exists():
        for candidate in ARCH_DOCS_DIR.rglob(doc_name_md):
            if candidate.is_file():
                rel = candidate.relative_to(ARCH_DOCS_DIR)
                with open(candidate) as f:
                    content = f.read()
                print(f"== docs/architecture/{rel} ==")
                print(content.rstrip())
                print(f"\n== END {rel} ==")
                return

    # Not found — show available docs
    print(f"Error: Document '{doc_name}' not found.", file=sys.stderr)
    print("\nAvailable instruction docs (docs/contributing/ & docs/design-guide/):", file=sys.stderr)
    for label, search_dir in instruction_dirs:
        if search_dir.exists():
            for f in sorted(search_dir.iterdir()):
                if f.suffix == ".md":
                    print(f"  {label}/{f.stem}", file=sys.stderr)
    print("\nAvailable architecture docs (docs/architecture/):", file=sys.stderr)
    if ARCH_DOCS_DIR.exists():
        for f in sorted(ARCH_DOCS_DIR.rglob("*.md")):
            if f.stem != "README":
                print(f"  {f.stem}", file=sys.stderr)
    sys.exit(1)


def cmd_summary(args: argparse.Namespace) -> None:
    """Print a compact session summary for handoff to another session."""
    data = _load_sessions()
    sid = args.session

    session = data.get("sessions", {}).get(sid)
    if not session:
        print(f"Error: Session {sid} not found.", file=sys.stderr)
        sys.exit(1)

    modified = session.get("modified_files", [])
    tags = session.get("tags", [])

    print("== SESSION SUMMARY ==")
    print(f"Session ID: {sid}")
    print(f"Task: {session.get('task', '?')}")
    print(f"Tags: {', '.join(tags) if tags else '(none)'}")
    print(f"Started: {session.get('started', '?')}")
    print(f"Last active: {session.get('last_active', '?')}")
    print(f"Workspace state: {session.get('workspace_state', 'unknown')}")
    auto_integration = session.get("auto_integration")
    if isinstance(auto_integration, dict) and auto_integration.get("status"):
        print(f"Auto-integration: {auto_integration.get('status')}")
        if auto_integration.get("block_reason"):
            print(f"Auto-integration reason: {auto_integration.get('block_reason')}")
    print()

    if modified:
        print(f"Modified files ({len(modified)}):")
        for f in sorted(modified):
            print(f"  {f}")
        print()

        # Related architecture docs
        related = _find_related_docs(modified)
        if related:
            print("Related architecture docs:")
            for doc in related:
                print(f"  docs/architecture/{doc}")
            print()

    writing = session.get("writing")
    if writing:
        print(f"Currently writing: {writing}")
        print()

    # Deploy status — show clearly whether files are committed or pending
    if modified:
        if isinstance(session.get("worktree"), dict):
            uncommitted = _session_deploy_files(session, set())
        else:
            dirty_files = _get_dirty_files(checkout_root=_session_checkout_root(session))
            uncommitted = [f for f in modified if f in dirty_files]
        committed = [f for f in modified if f not in set(uncommitted)]

        if uncommitted:
            print(f"Deploy status: PENDING ({len(uncommitted)} file(s) not yet committed)")
            for f in sorted(uncommitted):
                print(f"  ! {f}")
            print()
            print("  Deploy command:")
            print(f"    python3 scripts/sessions.py deploy --session {sid} --title \"type: description\" --message \"body\" --end")
        elif committed:
            # Try to get the most recent commit SHA that touched any of these files
            rc, sha, _ = _run_cmd(["git", "log", "-1", "--format=%h", "--"] + committed, cwd=str(_session_checkout_root(session)))
            sha_str = sha.strip() if rc == 0 and sha.strip() else "unknown"
            print(f"Deploy status: DEPLOYED (commit {sha_str})")
            for f in sorted(committed):
                print(f"  = {f}")
        else:
            print("Deploy status: no tracked files")
    else:
        print("Deploy status: no tracked files")

    print("== END SUMMARY ==")


def cmd_lint(args: argparse.Namespace) -> None:
    """Run linter on tracked files without deploying (for mid-session checks)."""
    data = _load_sessions()
    sid = args.session

    if sid not in data.get("sessions", {}):
        print(f"Error: Session {sid} not found.", file=sys.stderr)
        sys.exit(1)

    session = data["sessions"][sid]
    modified = session.get("modified_files", [])

    if not modified:
        print("No tracked files to lint.")
        return

    print(f"Linting {len(modified)} tracked files...")
    lint_flags = _get_lint_flags(modified)
    if not lint_flags:
        print("No lintable file types found.")
        return
    if not _session_is_control_plane_repo(session):
        print(f"Lint: SKIPPED ({_session_repo_name(session)} has no OpenMates lint_changed.sh gate)")
        return

    rc, stdout, stderr = _run_lint(modified, checkout_root=_session_checkout_root(session))
    if rc != 0:
        print("LINT ERRORS:")
        if stdout:
            print(stdout)
        if stderr:
            print(stderr)
        sys.exit(1)
    else:
        print("Lint: ALL PASSED")


def cmd_deploy_docs(args: argparse.Namespace) -> None:
    """List deployment references; expand them only on explicit request."""
    print("Deployment workflow: .claude/rules/deployment.md")
    for doc_name in sorted(DEPLOY_PHASE_DOCS):
        print(f"docs/contributing/{doc_name}")
        if getattr(args, "full", False):
            content = _load_doc_content(doc_name)
            if content:
                print(content.rstrip())


# ---------------------------------------------------------------------------
# Test and Documentation Coverage Commands
# ---------------------------------------------------------------------------

# Test location patterns (aligned with docs/contributing/guides/testing.md)
_TEST_LOCATIONS = {
    # Python unit/integration tests
    ".py": [
        "{parent}/tests/test_{stem}.py",
        "backend/tests/test_{stem}.py",
        "backend/tests/test_rest_api_{stem}.py",
        "backend/apps/{app}/tests/test_{stem}.py",
        "backend/core/api/app/utils/__tests__/test_{stem}.py",
        "backend/core/api/app/services/test_{stem}.py",
    ],
    # TypeScript unit tests
    ".ts": [
        "{parent}/__tests__/{stem}.test.ts",
        "{parent}/__tests__/{stem}.spec.ts",
    ],
    # Svelte component tests
    ".svelte": [
        "{parent}/__tests__/{stem}.test.ts",
        "{parent}/__tests__/{stem}.spec.ts",
    ],
}

# E2E spec directory
_E2E_SPEC_DIR = PROJECT_ROOT / "frontend" / "apps" / "web_app" / "tests"

# Documentation search directories
_DOCS_DIRS = {
    "architecture": PROJECT_ROOT / "docs" / "architecture",
    "user-guide": PROJECT_ROOT / "docs" / "user-guide",
    "apps": PROJECT_ROOT / "docs" / "apps",
}


def _find_tests_for_file(filepath: str, *, checkout_root: Path | None = None) -> dict:
    """
    Search for existing unit and E2E tests related to a source file.

    Returns dict with 'unit_tests', 'e2e_tests', 'e2e_specs' (spec filenames
    for run_tests.py), 'verdict' (covered/partial/none), and 'suggestions'.
    """
    root = checkout_root or PROJECT_ROOT
    path = Path(filepath)
    stem = path.stem  # e.g., "chatStore" from "chatStore.ts"
    suffix = path.suffix  # e.g., ".ts"
    parent = str(path.parent)  # e.g., "frontend/packages/ui/src/stores"
    result = {
        "unit_tests": [],
        "e2e_tests": [],
        "e2e_specs": [],
        "verdict": "none",
        "suggestions": [],
    }

    # --- Search for unit tests ---
    patterns = _TEST_LOCATIONS.get(suffix, [])

    # Infer app name for Python files
    app = ""
    parts = Path(filepath).parts
    if "apps" in parts:
        idx = list(parts).index("apps")
        if idx + 1 < len(parts):
            app = parts[idx + 1]

    for pattern in patterns:
        try:
            candidate = pattern.format(stem=stem, parent=parent, app=app)
        except (KeyError, IndexError):
            continue
        full_path = root / candidate
        if full_path.exists():
            result["unit_tests"].append(candidate)

    # Infrastructure modules sometimes share a behavioral contract test whose
    # filename cannot be inferred from the source stem. Keep that relationship
    # explicit and reviewable instead of falling back to a broad name match.
    source_path = root / filepath
    if suffix == ".py" and source_path.is_file():
        try:
            source_header = "\n".join(source_path.read_text(encoding="utf-8").splitlines()[:40])
        except OSError:
            source_header = ""
        for declared in re.findall(r"^# test-file:\s*(\S+)\s*$", source_header, flags=re.MULTILINE):
            declared_path = Path(declared)
            if ".." in declared_path.parts or declared_path.is_absolute():
                continue
            if (root / declared_path).is_file() and declared not in result["unit_tests"]:
                result["unit_tests"].append(declared)

    # Also search for any test file containing the stem name. Prune generated
    # and managed-worktree roots before descending: Path.glob("**/...") walks
    # every session checkout and made this deploy gate scale by worktree count.
    test_glob_patterns = [
        f"**/__tests__/*{stem}*",
        f"**/test_{stem}*",
        f"**/*{stem}*.test.*",
        f"**/*{stem}*.spec.*",
    ]
    excluded_test_roots = {
        ".agent-worktrees",
        ".git",
        ".openmates-agent-worktrees",
        ".svelte-kit",
        ".venv",
        "build",
        "dist",
        "node_modules",
        "test-results",
    }
    # Exact sibling/directive matches are authoritative for Python. A global
    # substring scan for generic stems such as api.py otherwise pulls unrelated
    # product suites (for example api_key_scopes) into a control-plane deploy.
    if suffix != ".py" or not result["unit_tests"]:
        for current, directories, names in os.walk(root):
            directories[:] = [name for name in directories if name not in excluded_test_roots]
            current_path = Path(current)
            for name in names:
                match = current_path / name
                relative = match.relative_to(root)
                if not any(relative.match(pattern) for pattern in test_glob_patterns):
                    continue
                rel = str(match.relative_to(root))
                if rel not in result["unit_tests"]:
                    result["unit_tests"].append(rel)

    # --- Search for E2E tests referencing this file/component ---
    e2e_spec_dir = root / "frontend" / "apps" / "web_app" / "tests"
    if e2e_spec_dir.exists():
        # Build search terms: stem, kebab-case, parent directory context
        search_terms = [stem]

        # kebab-case version of camelCase names
        kebab = ""
        for i, c in enumerate(stem):
            if c.isupper() and i > 0:
                kebab += "-"
            kebab += c.lower()
        if kebab != stem.lower():
            search_terms.append(kebab)

        # Add contextual terms from the file path for filename matching
        # (e.g., "events" from backend/apps/events/ matches skill-events-*.spec.ts)
        filename_terms = _extract_context_terms(filepath)

        for spec_file in sorted(e2e_spec_dir.glob("*.spec.ts")):
            try:
                spec_name_lower = spec_file.stem.replace(".spec", "").lower()

                # 1. Check spec filename for app/domain terms (high precision)
                filename_match = any(
                    term in spec_name_lower for term in filename_terms
                )

                # 2. Check spec content for stem/kebab terms (exact component ref)
                content_match = False
                if not filename_match:
                    content = spec_file.read_text(errors="replace")
                    content_lower = content.lower()
                    for term in search_terms:
                        if term.lower() in content_lower:
                            content_match = True
                            break

                if filename_match or content_match:
                    rel = str(spec_file.relative_to(root))
                    spec_name = spec_file.name
                    if rel not in result["e2e_tests"]:
                        result["e2e_tests"].append(rel)
                    if spec_name not in result["e2e_specs"]:
                        result["e2e_specs"].append(spec_name)
            except OSError:
                pass

    # --- Compute verdict ---
    has_unit = bool(result["unit_tests"])
    has_e2e = bool(result["e2e_tests"])
    if has_unit and has_e2e:
        result["verdict"] = "covered"
    elif has_unit or has_e2e:
        result["verdict"] = "partial"
    else:
        result["verdict"] = "none"

    # --- Build suggestions ---
    if not result["unit_tests"]:
        if suffix == ".py":
            suggested_path = f"backend/tests/test_{stem}.py" if not app else f"backend/apps/{app}/tests/test_{stem}.py"
            result["suggestions"].append(
                f"CREATE unit test: {suggested_path}\n"
                "    Follow testing.md Rule 2 (test behavior, not implementation, AAA pattern)"
            )
        elif suffix in (".ts", ".svelte"):
            suggested_path = f"{parent}/__tests__/{stem}.test.ts"
            result["suggestions"].append(
                f"CREATE unit test: {suggested_path}\n"
                "    Follow testing.md Rule 2 (test behavior, not implementation, AAA pattern)"
            )

    if not result["e2e_tests"] and suffix in (".svelte", ".ts"):
        result["suggestions"].append(
            "No E2E test references found for this component.\n"
            "    If new user-facing behavior was added, propose E2E test per testing.md Rule 7.\n"
            "    Check if an existing spec should be extended before creating a new one."
        )

    if result["unit_tests"]:
        result["suggestions"].append(
            "UPDATE existing tests to cover any new/changed behavior.\n"
            "    Run tests to verify: see testing.md 'What to Run After Changes' table."
        )

    return result


def _extract_context_terms(filepath: str) -> list:
    """Extract meaningful context terms from a file path for E2E spec matching.

    Splits camelCase/snake_case stems and parent directory names into domain
    keywords (e.g., 'chatSyncService' -> ['chat', 'sync']).  Short or generic
    terms are filtered out.
    """
    import re

    path = Path(filepath)
    stem = path.stem
    terms = []

    _GENERIC_TERMS = {
        "service", "services", "store", "stores", "utils", "util",
        "helper", "helpers", "handler", "handlers", "component",
        "components", "index", "main", "base", "app", "core", "api",
        "src", "routes", "models", "schemas", "types", "mixin",
        "skill", "skills", "search", "embed", "embeds", "flow",
        "settings", "config", "data", "test", "tests", "chat",
        "message", "messages", "user", "users", "event", "events",
        "task", "tasks", "list", "item", "items", "view",
    }

    # Split camelCase and snake_case from stem
    parts = re.findall(r"[A-Z]?[a-z]+|[A-Z]+(?=[A-Z][a-z]|\b)", stem)
    parts += stem.split("_")

    for part in parts:
        part_lower = part.lower()
        # Require >= 5 chars to avoid overly broad matches
        if len(part_lower) >= 5 and part_lower not in _GENERIC_TERMS:
            if part_lower not in terms:
                terms.append(part_lower)

    # Always add the app name from the path (e.g., "events" from
    # backend/apps/events/) — this bypasses the generic filter because
    # app names are strong signals for spec filename matching.
    path_parts = path.parts
    if "apps" in path_parts:
        idx = list(path_parts).index("apps")
        if idx + 1 < len(path_parts):
            app_name = path_parts[idx + 1].lower()
            if app_name not in terms and len(app_name) >= 3:
                terms.append(app_name)

    return terms


def _find_docs_for_file(filepath: str) -> dict:
    """
    Search for architecture, user-guide, and app docs related to a source file.
    Returns dict with 'found_docs', 'stale_docs', and 'suggestions'.
    """
    path = Path(filepath)
    stem = path.stem
    result = {"found_docs": [], "stale_docs": [], "suggestions": []}

    # --- Check code-mapping.yml for mapped architecture docs ---
    code_mapping = _parse_code_mapping()
    file_mtime = 0
    full_path = PROJECT_ROOT / filepath
    if full_path.exists():
        file_mtime = os.path.getmtime(str(full_path))

    for doc_name, patterns in code_mapping.items():
        for pat in patterns:
            if fnmatch.fnmatch(filepath, pat):
                doc_path = ARCH_DOCS_DIR / doc_name
                rel = f"docs/architecture/{doc_name}"
                if doc_path.exists():
                    doc_mtime = os.path.getmtime(str(doc_path))
                    is_stale = file_mtime > doc_mtime + (STALE_DOC_HOURS * 3600)
                    entry = {"path": rel, "stale": is_stale}
                    result["found_docs"].append(entry)
                    if is_stale:
                        result["stale_docs"].append(rel)
                break

    # --- Search docs/ directories for mentions of the file/module name ---
    # Use the stem (filename without extension) as the primary search term.
    # Skip overly generic parent directory names that would match too broadly.
    _generic_dirs = {
        "services", "utils", "components", "routes", "tasks", "stores",
        "models", "schemas", "helpers", "app", "core", "api", "src",
        "email_tasks", "auth_routes", "tests", "__tests__",
    }
    search_terms = [stem]
    # Add the full filename (with extension) for more specific matching
    search_terms.append(path.name)

    for doc_category, doc_dir in _DOCS_DIRS.items():
        if not doc_dir.exists():
            continue
        for doc_file in sorted(doc_dir.glob("*.md")):
            if doc_file.name == "README.md":
                continue
            try:
                content = doc_file.read_text(errors="replace").lower()
                for term in search_terms:
                    # Use word-boundary matching for short terms to avoid false matches
                    term_lower = term.lower()
                    if len(term_lower) < 5:
                        continue  # Skip very short terms
                    if term_lower in content:
                        rel = f"docs/{doc_category}/{doc_file.name}"
                        # Avoid duplicates
                        if not any(d.get("path") == rel for d in result["found_docs"]):
                            doc_mtime = os.path.getmtime(str(doc_file))
                            is_stale = file_mtime > doc_mtime + (STALE_DOC_HOURS * 3600)
                            result["found_docs"].append({"path": rel, "stale": is_stale})
                            if is_stale:
                                result["stale_docs"].append(rel)
                        break
            except OSError:
                pass

    # --- Build suggestions ---
    if result["stale_docs"]:
        for doc in result["stale_docs"]:
            result["suggestions"].append(
                f"UPDATE (stale): {doc}\n"
                "    Code has changed more recently than this doc. Review and update."
            )

    if not result["found_docs"]:
        result["suggestions"].append(
            "No documentation found for this file/module.\n"
            "    If this is a new feature or significant module, consider creating:\n"
            f"    - docs/architecture/{stem}.md (architecture decision doc)\n"
            "    Follow logging-and-docs.md documentation standards."
        )
    elif not result["stale_docs"]:
        result["suggestions"].append(
            "All related docs appear up to date.\n"
            "    Verify content accuracy if behavior changed significantly."
        )

    return result


def _run_test_enforcement_gate(
    files_to_commit: list[str],
    skip_reason: str | None = None,
    *,
    checkout_root: Path | None = None,
) -> None:
    """Check test coverage for files being deployed and warn if specs exist but
    weren't verified.  Called from cmd_deploy.

    This is a WARNING gate, not a hard block — it prints actionable info and
    continues.  Use --skip-tests "reason" to suppress the warning entirely.
    """
    if skip_reason:
        print(f"Test gate: SKIPPED ({skip_reason})")
        return

    # Filter to source files only (skip tests, configs, docs, etc.)
    source_files = [
        f for f in files_to_commit
        if any(f.endswith(ext) for ext in (".py", ".ts", ".svelte"))
        and "/tests/" not in f
        and "/__tests__/" not in f
        and not Path(f).name.startswith("test_")
        and not f.endswith(".test.ts")
        and not f.endswith(".spec.ts")
    ]

    if not source_files:
        return

    # Exempt file patterns (docs-only, i18n, config — no spec needed)
    _EXEMPT_PATTERNS = (
        "i18n/sources/", "docs/", ".md", "Caddyfile",
        "docker-compose", ".yml", ".yaml", ".json",
    )
    non_exempt = [
        f for f in source_files
        if not any(pat in f for pat in _EXEMPT_PATTERNS)
    ]
    if not non_exempt:
        return

    all_specs: list[str] = []
    uncovered: list[str] = []

    for filepath in non_exempt:
        result = _find_tests_for_file(filepath, checkout_root=checkout_root)
        for spec in result.get("e2e_specs", []):
            if spec not in all_specs:
                all_specs.append(spec)
        if result["verdict"] == "none":
            uncovered.append(filepath)

    # Check if any related specs were run in the current session
    # by looking at test-results/last-run.json
    specs_run_recently: set[str] = set()
    last_run_path = CONTROL_PLANE_ROOT / "test-results" / "last-run.json"
    if last_run_path.exists():
        try:
            import json as _json
            last_run = _json.loads(last_run_path.read_text())
            pw_tests = last_run.get("suites", {}).get("playwright", {}).get("tests", [])
            if isinstance(pw_tests, list):
                for t in pw_tests:
                    name = t.get("name") or t.get("file") or ""
                    if name:
                        specs_run_recently.add(name)
        except (OSError, ValueError):
            pass

    unrun_specs = [s for s in all_specs if s not in specs_run_recently]

    # Print gate results
    if not unrun_specs and not uncovered:
        print("Test gate: PASSED")
        return

    print("── TEST ENFORCEMENT GATE ──")
    if uncovered:
        print(f"  ⚠️  {len(uncovered)} file(s) with NO test coverage:")
        for f in uncovered[:5]:
            print(f"      {f}")
        if len(uncovered) > 5:
            print(f"      ... and {len(uncovered) - 5} more")

    if unrun_specs:
        print(f"  ⚠️  {len(unrun_specs)} related spec(s) not run this session:")
        for spec in sorted(unrun_specs)[:5]:
            print(f"      python3 scripts/tests.py run --spec {spec}")
        if len(unrun_specs) > 5:
            print(f"      ... and {len(unrun_specs) - 5} more")

    print("  To suppress: deploy --skip-tests \"reason\"")
    print("── END TEST GATE ──")
    print()


# Pytest test files that must be excluded from the deploy gate — these match
# the ignore list used by run_tests.py:run_pytest() so the deploy gate stays
# consistent with the daily pytest suite.
_PYTEST_GATE_IGNORE_EXACT: set[str] = {
    "backend/tests/test_encryption_service.py",
    "backend/tests/test_integration_encryption.py",
}
_PYTEST_GATE_IGNORE_PREFIX: tuple[str, ...] = (
    "backend/tests/fixtures/",
)
_PYTEST_GATE_IGNORE_NAME_PREFIX: tuple[str, ...] = (
    "test_model_comparison_",
)
# Hard timeout for the pytest gate — deploys should stay fast; if a targeted
# test run exceeds this, the fix is to scope the tests better, not to wait.
_PYTEST_GATE_TIMEOUT_SECONDS: int = 180


def _is_backend_py(path: str) -> bool:
    return path.startswith("backend/") and path.endswith(".py")


def _is_pytest_gate_ignored(path: str) -> bool:
    if path in _PYTEST_GATE_IGNORE_EXACT:
        return True
    if any(path.startswith(p) for p in _PYTEST_GATE_IGNORE_PREFIX):
        return True
    name = Path(path).name
    return any(name.startswith(g) for g in _PYTEST_GATE_IGNORE_NAME_PREFIX)


def _is_pytest_test_file(path: str) -> bool:
    """True if the file is itself a pytest test module under backend/."""
    if not _is_backend_py(path):
        return False
    name = Path(path).name
    if not name.startswith("test_"):
        return False
    # Must live under a tests/ directory (backend/tests/ or backend/apps/*/tests/)
    return "/tests/" in path


def _resolve_pytest_venv() -> Path | None:
    """Return a usable python interpreter for pytest, matching run_tests.py."""
    candidates = [
        CONTROL_PLANE_ROOT / "backend" / ".venv" / "bin" / "python3",
        Path("/OpenMates/.venv/bin/python3"),
    ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


def _collect_pytest_targets(
    files_to_commit: list[str],
    *,
    checkout_root: Path | None = None,
) -> list[str]:
    """Return a deduplicated, filtered list of pytest test files related to
    the backend Python files in the current commit.
    """
    root = checkout_root or PROJECT_ROOT
    targets: list[str] = []
    seen: set[str] = set()

    for filepath in files_to_commit:
        if not _is_backend_py(filepath):
            continue

        candidates: list[str] = []

        if _is_pytest_test_file(filepath):
            candidates.append(filepath)
        else:
            result = _find_tests_for_file(filepath, checkout_root=root)
            for unit_test in result.get("unit_tests", []):
                if _is_backend_py(unit_test) and _is_pytest_test_file(unit_test):
                    candidates.append(unit_test)

        for candidate in candidates:
            if candidate in seen:
                continue
            if _is_pytest_gate_ignored(candidate):
                continue
            if not (root / candidate).is_file():
                continue
            seen.add(candidate)
            targets.append(candidate)

    return targets


def _run_pytest_gate(
    files_to_commit: list[str],
    *,
    skip_reason: str | None = None,
    no_verify: bool = False,
    checkout_root: Path | None = None,
) -> None:
    """Hard-block deploy if related pytest unit tests fail.

    Only runs when the commit touches backend/**/*.py files. Uses the local
    backend venv and runs only the test files related to the changed sources
    (resolved via _find_tests_for_file). On failure, prints pytest output and
    aborts the deploy. Honors --skip-tests "reason" and --no-verify.
    """
    if no_verify:
        print("Pytest gate: SKIPPED (--no-verify)")
        return
    if skip_reason:
        print(f"Pytest gate: SKIPPED ({skip_reason})")
        return

    backend_py = [f for f in files_to_commit if _is_backend_py(f)]
    if not backend_py:
        print("Pytest gate: SKIPPED (no backend python files changed)")
        return

    root = checkout_root or PROJECT_ROOT
    targets = _collect_pytest_targets(files_to_commit, checkout_root=root)
    if not targets:
        print("Pytest gate: SKIPPED (no related pytest tests found)")
        return

    venv_python = _resolve_pytest_venv()
    if venv_python is None:
        print("Pytest gate: SKIPPED (backend venv not found)", file=sys.stderr)
        return

    print(f"Running pytest gate ({len(targets)} test file(s))...")
    for t in targets:
        print(f"  • {t}")

    cmd = [
        str(venv_python), "-m", "pytest",
        *targets,
        "-m", "not integration and not benchmark",
        "--tb=short", "--color=no", "-q",
    ]

    start = time.time()
    try:
        result = subprocess.run(
            cmd,
            cwd=str(root),
            capture_output=True,
            text=True,
            timeout=_PYTEST_GATE_TIMEOUT_SECONDS,
        )
    except subprocess.TimeoutExpired:
        print(
            f"PYTEST GATE FAILED — timed out after {_PYTEST_GATE_TIMEOUT_SECONDS}s",
            file=sys.stderr,
        )
        print("  Bypass with: deploy --skip-tests \"reason\"", file=sys.stderr)
        sys.exit(1)

    elapsed = time.time() - start

    if result.returncode == 0:
        print(f"Pytest gate: PASSED ({len(targets)} file(s) in {elapsed:.1f}s)")
        return

    print("PYTEST GATE FAILED — aborting deploy:", file=sys.stderr)
    if result.stdout:
        print(result.stdout, file=sys.stderr)
    if result.stderr:
        print(result.stderr, file=sys.stderr)
    print(
        "  Bypass with: deploy --skip-tests \"reason\"  (requires explicit justification)",
        file=sys.stderr,
    )
    sys.exit(1)


def cmd_check_tests(args: argparse.Namespace) -> None:
    """Search for existing unit and E2E tests related to session files or a specific file."""
    files_to_check = []

    if hasattr(args, "file") and args.file:
        files_to_check = [args.file]
    elif hasattr(args, "session") and args.session:
        data = _load_sessions()
        session = data.get("sessions", {}).get(args.session)
        if not session:
            print(f"Error: Session {args.session} not found.", file=sys.stderr)
            sys.exit(1)
        files_to_check = session.get("modified_files", [])
    else:
        print("Error: Provide --session or --file.", file=sys.stderr)
        sys.exit(1)

    if not files_to_check:
        print("No files to check.")
        return

    print("== TEST COVERAGE CHECK ==")
    print()

    # Track verdicts and all related specs for summary
    verdicts = {"covered": 0, "partial": 0, "none": 0}
    all_e2e_specs: list[str] = []
    checked_count = 0

    for filepath in sorted(files_to_check):
        # Skip test files themselves and non-source files
        if "/tests/" in filepath or "/__tests__/" in filepath or filepath.startswith("test_"):
            continue
        if not any(filepath.endswith(ext) for ext in (".py", ".ts", ".svelte")):
            continue

        checked_count += 1
        result = _find_tests_for_file(filepath)
        verdict = result["verdict"]
        verdicts[verdict] += 1

        # Collect unique spec names for the run command suggestion
        for spec in result.get("e2e_specs", []):
            if spec not in all_e2e_specs:
                all_e2e_specs.append(spec)

        verdict_icon = {"covered": "✅", "partial": "⚠️", "none": "❌"}[verdict]
        print(f"{verdict_icon} [{verdict.upper()}] {filepath}")

        if result["unit_tests"]:
            for t in result["unit_tests"]:
                print(f"    Unit: {t}")

        if result["e2e_tests"]:
            for t in result["e2e_tests"]:
                print(f"    E2E:  {t}")

        if verdict == "none":
            if result["suggestions"]:
                for s in result["suggestions"]:
                    lines = s.split("\n")
                    print(f"    → {lines[0]}")
                    for line in lines[1:]:
                        print(f"    {line}")

        print()

    # --- Summary ---
    print("── SUMMARY ──")
    print(f"  Files checked: {checked_count}")
    print(f"  Covered: {verdicts['covered']}  Partial: {verdicts['partial']}  None: {verdicts['none']}")

    if all_e2e_specs:
        print()
        print("  Related E2E specs to run:")
        for spec in sorted(all_e2e_specs):
            print(f"    python3 scripts/tests.py run --spec {spec}")

    if verdicts["none"] > 0:
        print()
        print("  ⚠️  Test-first enforcement: propose E2E tests for uncovered files")
        print("     before deploying. See testing.md 'Test-First Enforcement'.")

    print()
    print("== END TEST COVERAGE CHECK ==")


def cmd_check_docs(args: argparse.Namespace) -> None:
    """Search for architecture and user guide docs related to session files or a specific file."""
    files_to_check = []

    if hasattr(args, "file") and args.file:
        files_to_check = [args.file]
    elif hasattr(args, "session") and args.session:
        data = _load_sessions()
        session = data.get("sessions", {}).get(args.session)
        if not session:
            print(f"Error: Session {args.session} not found.", file=sys.stderr)
            sys.exit(1)
        files_to_check = session.get("modified_files", [])
    else:
        print("Error: Provide --session or --file.", file=sys.stderr)
        sys.exit(1)

    if not files_to_check:
        print("No files to check.")
        return

    print("== DOCUMENTATION CHECK ==")
    print()

    for filepath in sorted(files_to_check):
        # Skip docs files themselves, test files, and config files
        if filepath.startswith("docs/") or "/tests/" in filepath or "/__tests__/" in filepath:
            continue
        if not any(filepath.endswith(ext) for ext in (".py", ".ts", ".svelte", ".yml", ".yaml")):
            continue

        result = _find_docs_for_file(filepath)
        print(f"📁 {filepath}")

        if result["found_docs"]:
            for d in result["found_docs"]:
                status = "⚠️  STALE" if d["stale"] else "✅"
                print(f"  {status} {d['path']}")
        else:
            print("  ❌ No documentation found")

        if result["suggestions"]:
            for s in result["suggestions"]:
                lines = s.split("\n")
                print(f"  → INSTRUCTION: {lines[0]}")
                for line in lines[1:]:
                    print(f"  {line}")

        print()

    print("== END DOCUMENTATION CHECK ==")


def cmd_code_quality(args: argparse.Namespace) -> None:
    """Find the largest source files relevant to the current context for refactoring review."""
    # Determine which directories to scan based on tags
    tags = []
    if hasattr(args, "tags") and args.tags:
        tags = [t.strip() for t in args.tags.split(",") if t.strip()]
    elif hasattr(args, "session") and args.session:
        data = _load_sessions()
        session = data.get("sessions", {}).get(args.session)
        if session:
            tags = session.get("tags", [])

    min_lines = getattr(args, "min_lines", 200) or 200
    scan_dirs: list[tuple[str, str]] = []
    if not tags or any(t in tags for t in ("frontend", "embed", "figma", "i18n")):
        scan_dirs.append(("frontend/", "frontend"))
    if not tags or any(t in tags for t in ("backend", "api", "security", "debug")):
        scan_dirs.append(("backend/", "backend"))

    print(f"== CODE QUALITY (min {min_lines} lines, tags: {', '.join(tags) or 'all'}) ==")
    print()

    # Collect file sizes
    file_sizes: list[tuple[int, str]] = []
    extensions = {".py", ".ts", ".svelte", ".css"}

    for scan_prefix, label in scan_dirs:
        scan_path = PROJECT_ROOT / scan_prefix
        if not scan_path.exists():
            continue
        for root, dirs, files in os.walk(scan_path):
            # Skip common non-source directories
            dirs[:] = [d for d in dirs if d not in (
                "node_modules", "__pycache__", ".git", "coverage", "dist",
                "build", ".svelte-kit", "test-results",
            )]
            for f in files:
                if not any(f.endswith(ext) for ext in extensions):
                    continue
                full_path = os.path.join(root, f)
                try:
                    with open(full_path) as fh:
                        line_count = sum(1 for _ in fh)
                    if line_count >= min_lines:
                        rel_path = os.path.relpath(full_path, PROJECT_ROOT)
                        file_sizes.append((line_count, rel_path))
                except OSError:
                    continue

    file_sizes.sort(reverse=True)

    if file_sizes:
        print(f"Largest files (>{min_lines} lines, top 15):")
        for line_count, path in file_sizes[:15]:
            print(f"  {line_count:>5} lines  {path}")
    else:
        print(f"No files over {min_lines} lines found in scanned directories.")

    print()
    print("== END CODE QUALITY ==")


def cmd_find_redundancy(args: argparse.Namespace) -> None:
    """Find duplicated CSS classes, function names, and similar files."""
    tags = []
    if hasattr(args, "tags") and args.tags:
        tags = [t.strip() for t in args.tags.split(",") if t.strip()]

    scan_path = getattr(args, "path", None)
    if not scan_path:
        if any(t in tags for t in ("frontend", "embed", "figma")):
            scan_path = "frontend/"
        elif any(t in tags for t in ("backend", "api", "security")):
            scan_path = "backend/"
        else:
            scan_path = "."

    full_scan = PROJECT_ROOT / scan_path

    print(f"== REDUNDANCY SCAN ({scan_path}) ==")
    print()

    # 1. CSS class duplication (classes defined in multiple .svelte/.css files)
    css_classes: dict[str, list[str]] = {}
    css_extensions = {".svelte", ".css"}
    class_pattern = re.compile(r'\.([a-zA-Z_][\w-]*)\s*\{')

    for root, dirs, files in os.walk(full_scan):
        dirs[:] = [d for d in dirs if d not in (
            "node_modules", "__pycache__", ".git", "coverage", "dist",
            "build", ".svelte-kit", ".vercel", "test-results",
        )]
        for f in files:
            if not any(f.endswith(ext) for ext in css_extensions):
                continue
            full_path = os.path.join(root, f)
            try:
                with open(full_path, errors="replace") as fh:
                    content = fh.read()
                # For .svelte files, only look inside <style> blocks
                if f.endswith(".svelte"):
                    style_match = re.search(r'<style[^>]*>(.*?)</style>', content, re.DOTALL)
                    if not style_match:
                        continue
                    content = style_match.group(1)
                found_classes = set(class_pattern.findall(content))
                rel_path = os.path.relpath(full_path, PROJECT_ROOT)
                for cls in found_classes:
                    css_classes.setdefault(cls, []).append(rel_path)
            except OSError:
                continue

    # Filter to classes defined in 3+ files
    duplicated_css = {cls: files for cls, files in css_classes.items() if len(files) >= 3}
    if duplicated_css:
        sorted_css = sorted(duplicated_css.items(), key=lambda x: -len(x[1]))[:10]
        print("Duplicate CSS classes (defined in 3+ files, top 10):")
        for cls, files in sorted_css:
            print(f"  .{cls} — {len(files)} files")
            for fp in files[:3]:
                print(f"    {fp}")
            if len(files) > 3:
                print(f"    ... and {len(files) - 3} more")
    else:
        print("No CSS classes duplicated across 3+ files.")

    print()

    # 2. Duplicate exported function/const names across files
    export_pattern = re.compile(r'export\s+(?:function|const|let|class)\s+(\w+)')
    def_pattern = re.compile(r'^def\s+(\w+)\s*\(', re.MULTILINE)

    exports: dict[str, list[str]] = {}
    code_extensions = {".ts", ".py"}

    for root, dirs, files in os.walk(full_scan):
        dirs[:] = [d for d in dirs if d not in (
            "node_modules", "__pycache__", ".git", "coverage", "dist",
            "build", ".svelte-kit", ".vercel", "__tests__", "tests",
            "test-results",
        )]
        for f in files:
            if not any(f.endswith(ext) for ext in code_extensions):
                continue
            full_path = os.path.join(root, f)
            try:
                with open(full_path, errors="replace") as fh:
                    content = fh.read()
                rel_path = os.path.relpath(full_path, PROJECT_ROOT)
                if f.endswith(".ts"):
                    names = export_pattern.findall(content)
                else:
                    names = def_pattern.findall(content)
                for name in names:
                    if name.startswith("_"):
                        continue  # Skip private functions
                    exports.setdefault(name, []).append(rel_path)
            except OSError:
                continue

    # Filter to names exported from 3+ files (likely duplicates worth consolidating)
    dup_exports = {name: files for name, files in exports.items()
                   if len(files) >= 3 and len(name) > 3}
    if dup_exports:
        sorted_exports = sorted(dup_exports.items(), key=lambda x: -len(x[1]))[:10]
        print("Duplicate function/export names (3+ files, top 10):")
        for name, files in sorted_exports:
            print(f"  {name}() — {len(files)} files")
            for fp in files[:3]:
                print(f"    {fp}")
            if len(files) > 3:
                print(f"    ... and {len(files) - 3} more")
    else:
        print("No duplicate function/export names found across 3+ files.")

    print()
    print("== END REDUNDANCY SCAN ==")


def cmd_stale_docs(args: argparse.Namespace) -> None:
    """Show stale architecture docs, optionally filtered by tags."""
    tags = []
    if hasattr(args, "tags") and args.tags:
        tags = [t.strip() for t in args.tags.split(",") if t.strip()]

    stale = _check_stale_docs()
    if tags:
        stale = [
            s for s in stale
            if any(tag in ARCH_DOC_DESCRIPTIONS.get(s["doc"].replace(".md", ""), "").lower()
                   or tag in s["doc"].replace(".md", "")
                   for tag in tags)
        ]

    if not stale:
        print("No stale architecture docs found" + (f" for tags: {', '.join(tags)}" if tags else "") + ".")
        return

    print(f"== STALE ARCHITECTURE DOCS ({len(stale)}) ==")
    print()
    for s in stale:
        doc_stem = s["doc"].replace(".md", "")
        desc = ARCH_DOC_DESCRIPTIONS.get(doc_stem, "")
        days_stale = max(1, int(
            (datetime.strptime(s["code_modified"], "%Y-%m-%d") -
             datetime.strptime(s["doc_modified"], "%Y-%m-%d")).days
        ))
        print(f"  {s['doc']} ({days_stale}d stale)")
        if desc:
            print(f"    {desc}")
        print(f"    Doc: {s['doc_modified']}  Code changed: {s['code_modified']}  ({s['code_file']})")
        print()

    print("Load with: sessions.py context --doc <name>")
    print("== END STALE DOCS ==")


























def cmd_trigger_tests(args: argparse.Namespace) -> None:
    """Trigger tests via the unified tests.py control plane."""
    suite = getattr(args, "suite", "all") or "all"
    env = getattr(args, "env", "development") or "development"

    tests_script = PROJECT_ROOT / "scripts" / "tests.py"
    if not tests_script.is_file():
        print("ERROR: scripts/tests.py not found.", file=sys.stderr)
        sys.exit(1)

    cmd = [sys.executable, str(tests_script), "run"]
    if suite != "all":
        cmd += ["--suite", suite]
    if env != "development":
        cmd += ["--environment", env]

    print(f"Running tests via tests.py (suite={suite}, environment={env})...")
    rc = subprocess.call(cmd, cwd=str(PROJECT_ROOT))
    sys.exit(rc)


def cmd_debug_vercel(args: argparse.Namespace) -> None:
    """Start a session and print Vercel build logs via the REST API (works for ERROR deployments)."""
    # Auto-start a session
    start_args = argparse.Namespace(
        mode="bug",
        task="debug Vercel deployment failure",
        tags="debug",
        issue=None,
        chat=None,
        embed=None,
        logs=None,
        user=None,
        debug_id=None,
        error_since=7,
        vercel=False,
        run_id=None,
        since_last_deploy=False,
        task_id=None,
        skip_binding_guard=True,
    )
    cmd_start(start_args)

    print()
    # Delegate to debug_vercel.py which uses the Vercel REST API.
    # This works for both READY and ERROR deployments, unlike `vercel logs`.
    debug_vercel_script = PROJECT_ROOT / "backend" / "scripts" / "debug_vercel.py"
    rc, stdout, stderr = _run_cmd(
        [sys.executable, str(debug_vercel_script)],
        cwd=str(PROJECT_ROOT),
    )
    if stdout:
        print(stdout)
    if stderr:
        print(stderr, file=sys.stderr)
    if rc != 0:
        sys.exit(rc)


# ---------------------------------------------------------------------------
# spawn-chat
# ---------------------------------------------------------------------------


def _print_deployed_commit_handoff(commit_sha: str) -> None:
    print(f"Deployed: {commit_sha}")
    print(f"Deployment status: python3 scripts/sessions.py wait-deploy --commit {commit_sha}")


def _maybe_start_verification_session(args: argparse.Namespace, source_session_id: str, commit_sha: str) -> None:
    """Start a fresh verification session after deploy when explicitly requested."""

    if not getattr(args, "start_verification_session", False):
        return
    short_commit = commit_sha[:9] if commit_sha else "unknown"
    task = f"Verify deploy {short_commit} from session {source_session_id}"
    print()
    print("== VERIFICATION HANDOFF ==")
    print(f"Expected commit: {commit_sha or 'unknown'}")
    print(f"Starting verification session for follow-up Docker/test evidence: {task}")
    cmd_start(argparse.Namespace(
        mode="testing",
        task=task,
        issue=None,
        chat=None,
        embed=None,
        logs=None,
        user=None,
        debug_id=None,
        vercel=False,
        run_id=None,
        since_last_deploy=False,
        task_id=None,
        skip_binding_guard=True,
    ))
    print(f"Next test commands should use --expected-commit {commit_sha or '<commit>'}.")


# ---------------------------------------------------------------------------
# Git activity statistics
# ---------------------------------------------------------------------------


def cmd_git_stats(args: argparse.Namespace) -> None:
    """Delegate to scripts/git_stats.py for commit-activity and quality analytics."""
    script = Path(__file__).parent / "git_stats.py"
    cmd = [sys.executable, str(script), "--since", args.since, "--hotspots", str(args.hotspots)]
    if args.author:
        cmd += ["--author", args.author]
    if args.json:
        cmd += ["--json"]
    os.execvp(cmd[0], cmd)


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def cmd_wait_deploy(args: argparse.Namespace) -> None:
    try:
        from scripts.deployment_wait import wait_deploy
    except ModuleNotFoundError:
        from deployment_wait import wait_deploy
    result = wait_deploy(PROJECT_ROOT, args.commit, timeout=args.timeout, poll=args.poll)
    print(json.dumps(result) if args.json else f"{result['commit']} {result['state']} {result.get('url', '')}")
    raise SystemExit(0 if result["state"] == "success" else 1)


def main() -> None:
    parser = argparse.ArgumentParser(
        description="OpenMates agent session lifecycle manager"
    )
    sub = parser.add_subparsers(dest="command", required=True)

    # start
    p_start = sub.add_parser("start", help="Start a new session")
    p_start.add_argument(
        "--mode", "-m",
        required=True,
        choices=(*VALID_MODES, *MODE_ALIASES),
        type=lambda value: MODE_ALIASES.get(value, value),
        help="Session mode: 'feature' (new functionality), 'bug' (debugging), "
        "'docs' (documentation), 'question' (codebase questions). "
        "Controls which context sections are shown.",
    )
    p_start.add_argument("--require-proof-video", action="store_true", help="Record a user-requested proof deliverable")
    p_start.add_argument("--new", action="store_true", help="Deliberately start a fresh workspace, detaching a stale or ended binding")
    p_start.add_argument("--json", action="store_true", help="Emit a compact machine receipt")
    p_start.add_argument("--full", action="store_true", help="Include diagnostic and documentation context")
    p_start.add_argument("--task", "-t", help="Task description")
    p_start.add_argument(
        "--repo",
        default=DEFAULT_REPO_ID,
        choices=sorted(REPO_ALIASES),
        help="Repository to work in (default: openmates; use openmatescloud for the private sibling overlay repo).",
    )
    p_start.add_argument(
        "--tags",
        help="Comma-separated tags (e.g., 'frontend,debug'). "
        "Auto-inferred from --task if omitted. "
        "Valid: frontend, backend, debug, test, i18n, figma, embed, "
        "api, planning, feature, logging, concurrent, security",
    )

    # end
    p_end = sub.add_parser("end", help="End a session")
    p_end.add_argument("--session", "-s", help="Session ID")
    p_end.add_argument(
        "--force",
        "-f",
        action="store_true",
        help="Force-end even if there are uncommitted tracked files (skips deploy gate)",
    )
    p_end.add_argument(
        "--skip-visual-smoke",
        dest="skip_visual_smoke_reason",
        metavar="REASON",
        help="Skip the deployed visual-smoke end gate with an explicit reason.",
    )

    # visual-smoke
    p_visual_smoke = sub.add_parser(
        "visual-smoke",
        help="Record deployed UI visual-smoke evidence for a session",
    )
    p_visual_smoke.add_argument("--session", "-s", help="Session ID")
    p_visual_smoke.add_argument(
        "--url",
        action="append",
        help="Deployed app.dev.openmates.org URL inspected; repeat for multiple routes/viewports.",
    )
    p_visual_smoke.add_argument(
        "--viewport",
        action="append",
        choices=["laptop", "mobile"],
        help="Viewport class inspected. Passed smoke requires both: --viewport laptop --viewport mobile.",
    )
    p_visual_smoke.add_argument(
        "--result",
        required=True,
        choices=["passed", "failed", "blocked", "skipped"],
        help="Visual-smoke result.",
    )
    p_visual_smoke.add_argument(
        "--method",
        default="playwright",
        choices=["playwright", "firecrawl", "manual", "other"],
        help="Evidence method. Use playwright by default; firecrawl is an explicit fallback.",
    )
    p_visual_smoke.add_argument("--run-id", help="Playwright report path, Firecrawl job ID, screenshot ID, or other artifact ID.")
    p_visual_smoke.add_argument(
        "--screenshot",
        action="append",
        help="Screenshot artifact ID/path; repeat when useful.",
    )
    p_visual_smoke.add_argument(
        "--summary",
        help="Must include screenshot review, Defects:, and Accepted differences: for passed evidence.",
    )
    p_visual_smoke.add_argument("--reason", help="Required when result is skipped; optional context otherwise.")
    p_visual_smoke.add_argument("--commit", help="Subject commit SHA. Defaults to current HEAD.")

    # proof-video
    p_proof_video = sub.add_parser(
        "proof-video",
        help="Produce, review, and upload exact proof videos for agent response embedding",
    )
    proof_actions = p_proof_video.add_subparsers(dest="proof_action", required=True)
    p_proof_produce = proof_actions.add_parser("produce", help="Capture and render an exact CLI command")
    p_proof_produce.add_argument("--session", "-s", help="Session ID")
    p_proof_produce.add_argument("--run-dir", type=Path)
    p_proof_produce.add_argument("--proof-id", default="session-proof")
    p_proof_produce.add_argument("--subject-commit")
    p_proof_produce.add_argument("--run-id")
    p_proof_produce.add_argument("--target-environment", default="OpenMates dev API")
    p_proof_produce.add_argument(
        "--test-account-provenance",
        default="OpenMates CLI stored session; authentication credentials are not rendered",
    )
    p_proof_produce.add_argument("--narration-id", default="NARR-1")
    p_proof_produce.add_argument("--caption", required=True)
    p_proof_produce.add_argument("--expected-proof", required=True)
    p_proof_produce.add_argument("--acceptance-criterion", action="append", required=True)
    p_proof_produce.add_argument("--audio-path", type=Path, help="Optional ElevenLabs narration audio file")
    p_proof_produce.add_argument("--audio-provider", default="elevenlabs")
    p_proof_produce.add_argument("--audio-model", default="eleven_flash_v2_5")
    p_proof_produce.add_argument("--audio-voice", default="warm_neutral")
    p_proof_produce.add_argument("--audio-reused-from", default="")
    p_proof_produce.add_argument("--timeout-seconds", type=float, default=120.0)
    p_proof_produce.add_argument("argv", nargs=argparse.REMAINDER)
    p_proof_playwright = proof_actions.add_parser(
        "produce-playwright",
        help="Narrate a passing deployed Playwright test recording",
    )
    p_proof_playwright.add_argument("--session", "-s", help="Session ID")
    p_proof_playwright.add_argument("--run-dir", type=Path)
    p_proof_playwright.add_argument("--source-video", type=Path, required=True)
    p_proof_playwright.add_argument("--proof-id", default="playwright-proof")
    p_proof_playwright.add_argument("--subject-commit", required=True)
    p_proof_playwright.add_argument("--run-id", required=True)
    p_proof_playwright.add_argument("--spec-name", required=True)
    p_proof_playwright.add_argument("--contract-path", type=Path, required=True)
    p_proof_playwright.add_argument("--target-environment", required=True)
    p_proof_playwright.add_argument("--test-account-provenance", required=True)
    p_proof_playwright.add_argument("--narration-id", default="NARR-1")
    p_proof_playwright.add_argument("--caption", required=True)
    p_proof_playwright.add_argument("--expected-proof", required=True)
    p_proof_playwright.add_argument("--acceptance-criterion", action="append", required=True)
    p_proof_playwright.add_argument("--audio-path", type=Path, help="Optional ElevenLabs narration audio file")
    p_proof_playwright.add_argument("--audio-provider", default="elevenlabs")
    p_proof_playwright.add_argument("--audio-model", default="eleven_flash_v2_5")
    p_proof_playwright.add_argument("--audio-voice", default="warm_neutral")
    p_proof_playwright.add_argument("--audio-reused-from", default="")
    p_proof_playwright.add_argument(
        "--device-profile",
        choices=["cli-terminal", "web-phone", "web-laptop", "apple-iphone-portrait", "apple-ipad-landscape"],
        help="Require exact source and output dimensions for this proof-video surface.",
    )
    p_proof_playwright.add_argument(
        "--playback-rate",
        type=float,
        default=1.0,
        help="Retiming factor for the visible Playwright recording; values below 1 slow the flow down.",
    )
    p_proof_playwright.add_argument(
        "--hold-last-frame-seconds",
        type=float,
        default=0.0,
        help="Clone the final frame for a readable end-state hold before review.",
    )
    p_proof_playwright.add_argument(
        "--ready-timestamp-seconds",
        type=float,
        help="Trim the Playwright recording from this explicit capture-ready timestamp minus the fixed lead.",
    )
    p_proof_playwright.add_argument(
        "--source-end-timestamp-seconds",
        type=float,
        help="Trim the Playwright recording at this explicit source timestamp after the proof-relevant state.",
    )
    p_proof_playwright.add_argument(
        "--demo-audio-path",
        type=Path,
        help="Optional product audio fixture to preserve playback audio when it is part of the proof.",
    )
    p_proof_publish = proof_actions.add_parser("publish", help="Upload a passed proof for agent response embedding")
    p_proof_publish.add_argument("--session", "-s", help="Session ID")
    p_proof_publish.add_argument("--run-dir", type=Path, required=True)

    # status
    p_status = sub.add_parser("status", help="Show current session state")
    p_status.add_argument(
        "--json",
        action="store_true",
        help="Output raw JSON (for machine consumers, e.g. automation)",
    )
    p_status.add_argument("--all", action="store_true", help="Include durable and historical repository sessions")
    p_status.add_argument("--conflicts", action="store_true", help="Show only relevant active path and task conflicts")
    p_status.add_argument("--session", help="Show one repository/agent identity chain")

    # doctor
    p_doctor = sub.add_parser(
        "doctor",
        help="Diagnose dirty-tree, staging, session tracking, and deploy-lock blockers",
    )
    p_doctor.add_argument(
        "--session", "-s", help="Session ID to focus the diagnosis on"
    )

    # update
    p_update = sub.add_parser("update", help="Update session task")
    p_update.add_argument(
        "--session", "-s", help="Session ID"
    )
    p_update.add_argument("--task", "-t", help="New task description")
    p_update.add_argument("--require-proof-video", action="store_true", help="Record a user-requested proof deliverable")

    # claim
    p_claim = sub.add_parser("claim", help="Claim a file for writing")
    p_claim.add_argument(
        "--session", "-s", help="Session ID"
    )
    p_claim.add_argument("--file", "-f", required=True, help="File path")

    # release
    p_release = sub.add_parser("release", help="Release write claim")
    p_release.add_argument(
        "--session", "-s", help="Session ID"
    )
    p_release.add_argument("--file", "-f", help="File path (optional)")

    p_ci_source = sub.add_parser("ci-source", help="Publish immutable source for isolated GitHub CI")
    p_ci_source.add_argument("--session", required=True)
    p_ci_source.add_argument("--base", help="Exact reviewed base for a resolved candidate patch")
    p_ci_source.add_argument("--resolved-patch", help="Reviewed patch; applied only to a temporary index")
    p_ci_source.add_argument("--patch-sha256", help="Required exact digest of the reviewed resolved patch")
    p_ci_adopt = sub.add_parser("ci-adopt", help="Install canonical CI forwarding in an existing session worktree")
    p_ci_adopt.add_argument("--session", required=True)

    p_disk = sub.add_parser("disk", help="Inventory managed disk use or apply reviewed disposable cleanup")
    disk_actions = p_disk.add_subparsers(dest="disk_action", required=True)
    p_disk_inventory = disk_actions.add_parser("inventory", help="Print dry-run inventory and cleanup manifest")
    p_disk_inventory.add_argument("--output", type=Path, help="Write the exact dry-run manifest to a new file")
    p_disk_cleanup = disk_actions.add_parser("cleanup", help="Apply only eligible paths in an existing manifest")
    p_disk_cleanup.add_argument("--manifest", type=Path, required=True)
    p_disk_enable = disk_actions.add_parser("enable", help="Opt in after reviewing a fresh dry-run manifest")
    p_disk_enable.add_argument("--manifest", type=Path, required=True)
    disk_actions.add_parser("disable", help="Disable admission-triggered disposable cleanup")

    # track
    p_track = sub.add_parser("track", help="Track a file as modified")
    p_track.add_argument(
        "--session", "-s",
        help="Session ID (omit to resolve from $ZELLIJ_SESSION_NAME)",
    )
    p_track.add_argument("--file", "-f", required=True, nargs="+", help="File path(s)")

    # track-stdin (for hooks)
    p_track_stdin = sub.add_parser(
        "track-stdin", help="Track file from hook stdin"
    )
    p_track_stdin.add_argument("--session", "-s", help="Session ID")

    p_lane_open = sub.add_parser(
        "lane-open",
        help="Admit sub-agents' edits inside this session's worktree (parallel lane)",
    )
    p_lane_open.add_argument("--session", "-s", required=True, help="Pre-created session ID")
    p_lane_open.add_argument("--close", action="store_true", help="Revoke the lane flag")

    p_orphans = sub.add_parser(
        "cleanup-orphans",
        help="Remove sessions with no worktree, modified files or write claim",
    )
    p_orphans.add_argument("--session", "-s", help="Only consider this session")
    p_orphans.add_argument("--min-age-seconds", type=float, default=300,
                           help="Skip sessions active more recently than this (default 300)")
    p_orphans.add_argument("--dry-run", action="store_true", help="List without removing")

    # untrack — remove files from a session's modified_files list
    p_untrack = sub.add_parser(
        "untrack",
        help="Remove file(s) from a session's modified_files list "
             "(opposite of track; cleans up ghost ownership)",
    )
    p_untrack.add_argument(
        "--session", "-s", help="Session ID to remove from"
    )
    p_untrack.add_argument(
        "--file", "-f", nargs="+",
        help="One or more file paths to untrack",
    )
    p_untrack.add_argument(
        "--all-ghosts", action="store_true",
        help="Remove every file currently in this session that is also "
             "tracked by another session whose zellij_session is recognized "
             "(one-time scrub for pre-fix ghost ownership)",
    )

    # check-write (for PreToolUse hook)
    p_check_write = sub.add_parser(
        "check-write", help="Check if file write is allowed (for hooks)"
    )
    p_check_write.add_argument(
        "--file", "-f", help="File path (optional; falls back to stdin JSON)"
    )

    p_edit_lease = sub.add_parser("edit-lease", help="Manage agent multi-file edit leases")
    p_edit_lease_sub = p_edit_lease.add_subparsers(dest="edit_lease_action", required=True)
    p_edit_lease_acquire = p_edit_lease_sub.add_parser("acquire", help="Acquire edit leases before an edit tool call")
    p_edit_lease_acquire.add_argument("--session", "-s", help="Short sessions.py ID")
    p_edit_lease_acquire.add_argument("--file", "-f", nargs="+", required=True, help="File path(s) to lease")
    p_edit_lease_release = p_edit_lease_sub.add_parser("release", help="Release edit leases after an edit tool call")
    p_edit_lease_release.add_argument("--session", "-s", help="Short sessions.py ID")
    p_edit_lease_release.add_argument("--file", "-f", nargs="+", help="File path(s) to release; omit to release all held leases")








    p_decision = sub.add_parser("decision", help="Record exact scoped user acceptance, stop or waiver")
    p_decision.add_argument("--session", required=True)
    p_decision.add_argument("--provider", choices=["claude", "codex"], default="claude",
                            help="Transcript provider; codex only for historical Codex threads")
    p_decision.add_argument("--source-session", default="")
    p_decision.add_argument("--message-id", default="",
                            help="Original user-message id (Claude turn uuid); Claude defaults to the newest message containing --quote")
    p_decision.add_argument("--quote", required=True, help="Exact original user text; not persisted")
    p_decision.add_argument("--target", required=True, help="Exact Task or Plan id")
    p_decision.add_argument("--surface", choices=["appearance", "proof", "task"], required=True)
    p_decision.add_argument("--revision", required=True, help="Task decision_revision from context or Plan subject commit")
    p_decision.add_argument("--decision", choices=["accept", "stop", "waive", "resume"], required=True)
    p_decision.add_argument("--plan", default="", help="Owning worktree Plan path, if applicable")



    p_docker = sub.add_parser("docker", help="Run coordinated Docker operations")
    p_docker_sub = p_docker.add_subparsers(dest="docker_action", required=True)
    p_docker_restart = p_docker_sub.add_parser("restart", help="Drain dependent tests and restart services")
    p_docker_restart.add_argument("--session", "-s", help="Requesting sessions.py ID")
    p_restart_targets = p_docker_restart.add_mutually_exclusive_group(required=True)
    p_restart_targets.add_argument(
        "--service",
        action="append",
        help="Compose service to restart; repeat for multiple services",
    )
    p_restart_targets.add_argument(
        "--worker-group",
        choices=[f"{group}={layout}" for group in _DEV_WORKER_GROUPS for layout in ("grouped", "legacy")],
        help="Verify and switch one dev worker group while draining its previous consumers",
    )
    p_docker_restart.add_argument(
        "--build",
        action="store_true",
        help="Recreate services from CI images (compatibility alias)",
    )
    p_docker_restart.add_argument(
        "--local-build", action="store_true", help="Emergency override: build on the dev host",
    )
    p_docker_restart.add_argument(
        "--setup-service",
        choices=["cms-setup"],
        help="Stop backend consumers before source refresh; run cms-setup before recreating them",
    )
    p_docker_restart.add_argument(
        "--timeout",
        type=int,
        default=DOCKER_RESTART_DEFAULT_TIMEOUT_SECONDS,
        help="Seconds to wait for the Docker lock and dependent tests",
    )
    p_docker_restart.add_argument("--poll", type=int, default=5, help="Seconds between lease and health checks")
    p_docker_restart.add_argument(
        "--health-timeout",
        type=int,
        default=DOCKER_HEALTH_DEFAULT_TIMEOUT_SECONDS,
        help="Seconds to wait for restarted services to become healthy",
    )
    p_docker_setup = p_docker_sub.add_parser("run-setup", help="Drain dependent tests and run setup services")
    p_docker_setup.add_argument("--session", "-s", help="Requesting sessions.py ID")
    p_docker_setup.add_argument(
        "--service",
        action="append",
        required=True,
        help="Setup service to run; repeat for multiple services",
    )
    p_docker_setup.add_argument(
        "--build",
        action="store_true",
        help="Use the exact commit CI image (compatibility alias)",
    )
    p_docker_setup.add_argument(
        "--local-build", action="store_true", help="Emergency override: build on the dev host",
    )
    setup_modes = p_docker_setup.add_mutually_exclusive_group()
    setup_modes.add_argument(
        "--accountability-only",
        action="store_true",
        help="Run only reviewed accountability metadata reconciliation; requires cms-setup",
    )
    setup_modes.add_argument(
        "--storage-query-indexes-only",
        action="store_true",
        help="Run only nine reviewed nonunique query indexes; requires cms-setup and a fresh image",
    )
    p_docker_setup.add_argument(
        "--timeout",
        type=int,
        default=DOCKER_RESTART_DEFAULT_TIMEOUT_SECONDS,
        help="Seconds to wait for the Docker lock and dependent tests",
    )
    p_docker_setup.add_argument("--poll", type=int, default=5, help="Seconds between lease checks")
    p_docker_backup = p_docker_sub.add_parser("backup", help="Create a coordinated, owner-only recovery backup archive")
    p_docker_backup.add_argument("--session", "-s", help="Requesting sessions.py ID")
    p_docker_backup.add_argument("--output-dir", required=True, help="Existing or new owner-controlled archive directory")
    p_docker_backup.add_argument("--timeout", type=int, default=DOCKER_RESTART_DEFAULT_TIMEOUT_SECONDS)
    p_docker_backup.add_argument("--poll", type=int, default=5, help="Seconds between lease checks")
    p_docker_backup.add_argument("--health-timeout", type=int, default=DOCKER_HEALTH_DEFAULT_TIMEOUT_SECONDS)

    p_worktree = sub.add_parser("worktree", help="Manage automatic local session worktrees")
    p_worktree_sub = p_worktree.add_subparsers(dest="worktree_action", required=True)
    # "bind-codex" and "--codex-task" remain as undocumented legacy spellings.
    for bind_action, bind_help in (
        ("bind-task", {"help": "Adopt a reviewed stopped session without replacing its worktree"}),
        ("bind-codex", {}),
    ):
        p_task_bind = p_worktree_sub.add_parser(bind_action, **bind_help)
        p_task_bind.add_argument("--session", required=True)
        bind_task = p_task_bind.add_mutually_exclusive_group(required=True)
        bind_task.add_argument("--agent-task", dest="agent_task", help="Agent conversation (Claude Code session) ID")
        bind_task.add_argument("--codex-task", dest="agent_task", help=argparse.SUPPRESS)
        p_task_bind.add_argument("--expected-worktree", required=True)
        p_task_bind.add_argument("--previous-owner-stopped", action="store_true", help="Attest the previous execution owner has stopped")
    p_worktree_root_dirty = p_worktree_sub.add_parser(
        "root-dirty", help="List safe dirty files in the canonical root without exposing contents"
    )
    p_worktree_root_dirty.add_argument("--path-prefix", default="", help="Optional repository-relative prefix")
    p_worktree_import_root = p_worktree_sub.add_parser(
        "import-root", help="Import one explicitly selected dirty root file into a clean session path"
    )
    import_identity = p_worktree_import_root.add_mutually_exclusive_group(required=True)
    import_identity.add_argument("--session", "-s", help="sessions.py session ID")
    p_worktree_import_root.add_argument("--file", required=True, help="Exact repository-relative dirty root file")
    p_worktree_ensure = p_worktree_sub.add_parser("ensure", help="Create or show this session's worktree")
    p_worktree_ensure.add_argument("--session", "-s", help="Session ID")
    p_worktree_refresh_base = p_worktree_sub.add_parser(
        "refresh-base",
        help="Refresh recorded base after a managed worktree was safely fast-forwarded to origin/dev",
    )
    p_worktree_refresh_base.add_argument("--session", "-s", help="Session ID")
    p_worktree_refresh_base.add_argument(
        "--rebase",
        action="store_true",
        help=(
            "Fetch and fast-forward the worktree to origin/dev first, resetting and rebuilding "
            "generated Specification/Rust-migration files; refuses when dirty edits overlap"
        ),
    )
    p_worktree_expire = p_worktree_sub.add_parser(
        "expire", help="Unconditionally delete managed worktrees at the hard maximum age"
    )
    p_worktree_expire.add_argument(
        "--max-age-hours",
        type=int,
        default=WORKTREE_HARD_MAX_AGE_HOURS,
        help=(
            f"Inactivity window in hours for session, worktree and chat "
            f"(minimum: {WORKTREE_INACTIVE_EXPIRY_HOURS}, default: {WORKTREE_HARD_MAX_AGE_HOURS})"
        ),
    )
    p_worktree_expire.add_argument("--dry-run", action="store_true", help="Report only; archive, delete and prune nothing")
    p_worktree_expire.add_argument("--preserve-unfinished", action="store_true",
                                   help="Keep worktrees with changes or files that are not integrated")
    p_worktree_expire.add_argument("--format", choices=["text", "json"], default="text")
    p_worktree_restore = p_worktree_sub.add_parser(
        "restore-archive", help="Show the recovery archive of an expired worktree and how to restore it"
    )
    p_worktree_restore.add_argument("--session", "-s", help="Expired session ID")
    p_worktree_restore.add_argument("--archive", help="Explicit archive path (default: from the deletion manifest)")
    p_worktree_cleanup = p_worktree_sub.add_parser("cleanup", help="Delete safely classified stale worktrees")
    p_worktree_cleanup.add_argument(
        "--idle-hours",
        type=int,
        default=WORKTREE_CLEANUP_IDLE_HOURS,
        help="Hours before safely classified stale worktrees may be deleted (default: 48)",
    )
    p_worktree_reconcile = p_worktree_sub.add_parser("reconcile", help="Report or safely reconcile all worktrees")
    p_worktree_reconcile.add_argument("--target", default="origin/dev", help="Exact integration ref (default: origin/dev)")
    p_worktree_reconcile.add_argument(
        "--idle-hours", type=int, default=None,
        help=f"Default {WORKTREE_CLEANUP_IDLE_HOURS}; {WORKTREE_INTEGRATED_IDLE_HOURS} when only reclaimable classes are requested",
    )
    p_worktree_reconcile.add_argument(
        "--only-class",
        action="append",
        choices=sorted(LIFECYCLE_RECLAIMABLE_CLASSES),
        help="With --apply-safe, delete only these classifications (repeatable)",
    )
    p_worktree_reconcile.add_argument("--apply-safe", action="store_true", help="Delete only eligible safe classifications")
    p_worktree_reconcile.add_argument(
        "--approve-obsolete",
        action="append",
        default=[],
        metavar="SESSION_ID",
        help="Mark reviewed work obsolete; immediate cleanup also requires matching --only and --idle-hours 0",
    )
    p_worktree_reconcile.add_argument(
        "--only",
        action="append",
        default=[],
        metavar="SESSION_ID",
        help="Limit reconciliation to an explicit session ID; required before lowering --idle-hours",
    )
    p_worktree_reconcile.add_argument("--format", choices=["text", "json"], default="text")
    p_worktree_readiness = p_worktree_sub.add_parser(
        "release-readiness", help="Check worktree state before a dev-to-main pull request"
    )
    p_worktree_readiness.add_argument("--target", default="origin/dev", help="Exact release ref (default: origin/dev)")
    p_worktree_readiness.add_argument(
        "--exclude-active",
        action="append",
        default=[],
        metavar="SESSION_ID",
        help="Explicitly exclude one recent active worktree; repeat for multiple IDs",
    )
    p_worktree_readiness.add_argument("--format", choices=["text", "json"], default="text")

    p_specification = sub.add_parser("specification", help="Run current Specification tooling against a session worktree")
    p_specification_sub = p_specification.add_subparsers(dest="specification_action", required=True)
    p_specification_approval = p_specification_sub.add_parser(
        "approval-pdf",
        help="Render and publish an exact-fingerprint approval PDF from current tooling",
    )
    p_specification_approval.add_argument("--session", "-s", help="sessions.py session ID")
    p_specification_approval.add_argument("--bundle", required=True, help="Repository-relative Specification bundle")
    p_specification_approval.add_argument("--baseline-ref", default="HEAD", help="Worktree Git ref used to highlight changes")
    p_specification_approval.add_argument("--new-specification", action="store_true", help="Allow a bundle absent from the baseline")
    p_specification_approval.add_argument("--no-upload", action="store_true", help="Generate without publishing")
    p_specification_approval.add_argument("--dry-run-upload", action="store_true", help="Use a fake media upload")
    p_specification_approval.add_argument("--json", action="store_true", help="Print structured output")

    p_waiver_export = p_specification_sub.add_parser("export-prompt-waiver", help="Privately export an existing scoped human instruction; never approve fingerprints")
    p_waiver_export.add_argument("--session", required=True)
    p_waiver_export.add_argument("--plan", required=True)
    p_waiver_export.add_argument("--specification", action="append", required=True, help="Exact referenced Specification id; repeat to scope")
    p_waiver_export.add_argument("--provider", choices=["claude", "codex"], default="claude",
                                 help="Transcript provider; codex only for historical Codex threads")
    p_waiver_export.add_argument("--source-session", required=True, help="Original bound human agent session (Claude Code session ID)")
    p_waiver_export.add_argument("--message-id", default="", help="Existing original user-message identity; Claude defaults to the newest message containing --quote")
    p_waiver_export.add_argument("--quote", required=True, help="Exact existing instruction; retained only in private evidence")
    p_waiver_export.add_argument("--output", required=True, help="Private runtime/log evidence artifact")
    p_waiver_import = p_specification_sub.add_parser("import-prompt-waiver", help="Carry verified private evidence into the same Task's explicit session")
    p_waiver_import.add_argument("--session", required=True)
    p_waiver_import.add_argument("--evidence", required=True)
    p_waiver_import.add_argument("--sha256", required=True, help="Exact digest of the verified source export")

    # lock
    p_lock = sub.add_parser("lock", help="Acquire a lock")
    p_lock.add_argument(
        "--session", "-s", help="Session ID"
    )
    p_lock.add_argument(
        "--type",
        "-t",
        required=True,
        choices=["docker", "vercel", "docker_rebuild", "vercel_deploy"],
        help="Lock type",
    )

    # unlock
    p_unlock = sub.add_parser("unlock", help="Release a lock")
    p_unlock.add_argument(
        "--session", "-s", help="Session ID"
    )
    p_unlock.add_argument(
        "--type",
        "-t",
        required=True,
        choices=["docker", "vercel", "docker_rebuild", "vercel_deploy"],
        help="Lock type",
    )

    # wait-lock
    p_wait_lock = sub.add_parser(
        "wait-lock",
        help="Wait until a shared Docker/Vercel lock is available",
    )
    p_wait_lock.add_argument(
        "--session", "-s", help="Session ID waiting for the lock"
    )
    p_wait_lock.add_argument(
        "--type",
        "-t",
        required=True,
        choices=["docker", "vercel", "docker_rebuild", "vercel_deploy"],
        help="Lock type",
    )
    p_wait_lock.add_argument(
        "--timeout",
        type=int,
        help="Seconds to wait before failing (default: lock stale timeout)",
    )
    p_wait_lock.add_argument(
        "--follow",
        action="store_true",
        help="Keep following owner transitions until release (no default timeout)",
    )
    p_wait_lock.add_argument(
        "--poll",
        type=int,
        default=30,
        help="Seconds between checks (default: 30)",
    )

    # wait-health
    p_wait_health = sub.add_parser(
        "wait-health",
        help="Wait for shared API health or elect one incident investigator",
    )
    p_wait_health.add_argument(
        "--session", "-s", help="Session ID waiting for API health"
    )
    p_wait_health.add_argument(
        "--url",
        default=os.getenv("OPENMATES_API_HEALTH_URL", API_HEALTH_DEFAULT_URL),
        help=f"Health URL to probe (default: {API_HEALTH_DEFAULT_URL})",
    )
    p_wait_health.add_argument(
        "--timeout",
        type=int,
        help="Seconds to wait before failing (default: health incident stale timeout)",
    )
    p_wait_health.add_argument(
        "--follow",
        action="store_true",
        help="Keep following Docker/incident owner transitions until health is ready",
    )
    p_wait_health.add_argument(
        "--poll",
        type=int,
        default=30,
        help="Seconds between checks (default: 30)",
    )
    p_wait_health.add_argument(
        "--probe-timeout",
        type=int,
        default=API_HEALTH_PROBE_TIMEOUT_SECONDS,
        help=f"Seconds for each HTTP health probe (default: {API_HEALTH_PROBE_TIMEOUT_SECONDS})",
    )

    # prepare-deploy
    p_prep = sub.add_parser(
        "prepare-deploy", help="Show deployment plan"
    )
    p_prep.add_argument(
        "--session", "-s", help="Session ID"
    )
    p_prep.add_argument(
        "--exclude",
        "-e",
        nargs="*",
        action="extend",
        help="File paths to exclude from commit (repeatable)",
    )
    p_prep.add_argument(
        "--use-staged",
        action="store_true",
        dest="use_staged",
        help="Use exactly the staged session file set for the deployment plan.",
    )
    p_prep.add_argument(
        "--only",
        nargs="+",
        action="extend",
        help="Use exactly these tracked dirty session files for the deployment plan (repeatable).",
    )

    p_verify_prepared = sub.add_parser(
        "verify-prepared",
        help="Run an allowlisted exact-patch check using shared lockfile-compatible dependencies",
    )
    p_verify_prepared.add_argument("--session", "-s", help="Session ID")
    p_verify_prepared.add_argument(
        "--profile",
        required=True,
        choices=[*sorted(PREPARED_VERIFICATION_PROFILES), "installed-cli-identity"],
        help="Fixed validation command or read-only installed CLI inspection",
    )
    p_verify_prepared.add_argument(
        "--only", nargs="+", action="extend", help="Verify exactly these tracked dirty files (repeatable)"
    )
    p_verify_prepared.add_argument(
        "--use-staged", action="store_true", help="Verify exactly the staged session file set"
    )
    p_verify_prepared.add_argument(
        "--expected-manifest-id", help="Require the immutable manifest printed by prepare-deploy"
    )
    p_verify_prepared.add_argument(
        "--executable", help="Installed CLI executable to inspect (identity profile only)"
    )

    # deploy
    p_deploy = sub.add_parser(
        "deploy", help="Execute lint + commit + push"
    )
    p_deploy.add_argument("--full", action="store_true", help="Include the deployed file inventory")
    p_deploy.add_argument("--reviewed-candidate", help="Exact session CI candidate to deploy without changing its source worktree")
    p_deploy.add_argument("--reviewed-base", help="Exact reviewed candidate parent; selected upstream drift blocks deployment")
    p_deploy.add_argument(
        "--reconcile-main", metavar="MAIN_SHA",
        help="Publish a resolved main-to-dev merge whose tree equals current origin/dev",
    )
    p_deploy.add_argument(
        "--session", "-s", help="Session ID"
    )
    p_deploy.add_argument(
        "--title", required=True, help="Commit title"
    )
    p_deploy.add_argument(
        "--message", "-m", help="Commit body (optional)"
    )
    p_deploy.add_argument(
        "--trailer",
        action="append",
        default=[],
        help="Append one safe single-line commit trailer; repeat for contract provenance",
    )
    p_deploy.add_argument(
        "--exclude",
        "-e",
        nargs="*",
        action="extend",
        help="File paths to leave out on purpose (repeatable)",
    )
    p_deploy.add_argument(
        "--only",
        nargs="+",
        action="extend",
        help="Deploy exactly these session files; repeat the flag or list several paths. "
        "Refuses when dirty session files are left out (use --exclude for intended omissions). "
        "Mutually exclusive with --use-staged.",
    )
    p_deploy.add_argument(
        "--end",
        action="store_true",
        dest="end_session",
        help="End the session after successful deploy",
    )
    p_deploy.add_argument(
        "--no-verify",
        action="store_true",
        dest="no_verify",
        help="Bypass pre-commit hooks (git commit --no-verify). Use only when a "
        "pre-existing hook bug prevents deploy. WARNING printed to stderr.",
    )
    p_deploy.add_argument(
        "--use-staged",
        action="store_true",
        dest="use_staged",
        help="Use exactly the already staged tracked session file set. The source "
        "worktree file contents are applied in isolated integration.",
    )
    p_deploy.add_argument(
        "--skip-tests",
        dest="skip_tests_reason",
        metavar="REASON",
        help="Skip test enforcement gate with an explicit reason "
        "(e.g., 'hotfix, will add test in follow-up'). Reason is logged.",
    )
    p_deploy.add_argument(
        "--skip-visual-smoke",
        dest="skip_visual_smoke_reason",
        metavar="REASON",
        help="Skip the deployed visual-smoke end gate with an explicit reason. Only applies with --end.",
    )
    p_deploy.add_argument(
        "--allow-untracked",
        action="store_true",
        dest="allow_untracked",
        help="Deploy even though dirty files are not tracked by the session (they stay out of the commit).",
    )
    p_deploy.add_argument(
        "--require-parity",
        action="store_true",
        dest="require_parity",
        help="Require a fresh no-skip scripts/verify_parity.py summary before deploy.",
    )
    p_deploy.add_argument(
        "--expected-patch-id",
        dest="expected_patch_id",
        help=argparse.SUPPRESS,
    )
    p_deploy.add_argument(
        "--expected-manifest-id",
        dest="expected_manifest_id",
        help="Require the immutable manifest printed by prepare-deploy.",
    )
    p_deploy.add_argument(
        "--expected-checkpoint-commit",
        dest="expected_checkpoint_commit",
        help=argparse.SUPPRESS,
    )
    p_deploy.add_argument(
        "--lock-timeout",
        type=int,
        dest="lock_timeout",
        help="Seconds to wait for the dev deploy push lock before committing "
        "(default: lock stale timeout).",
    )
    p_deploy.add_argument(
        "--lock-poll",
        type=int,
        default=30,
        dest="lock_poll",
        help="Seconds between dev deploy push lock checks (default: 30).",
    )
    p_deploy.add_argument(
        "--start-verification-session",
        action="store_true",
        dest="start_verification_session",
        help="After a successful deploy, start a fresh testing session for commit-bound Docker/test evidence.",
    )

    # lint (run linter on tracked files without deploying)
    p_lint = sub.add_parser(
        "lint", help="Run linter on tracked files (no commit/push)"
    )
    p_lint.add_argument(
        "--session", "-s", help="Session ID"
    )

    # context (on-demand doc loading)
    p_context = sub.add_parser(
        "context", help="Load a doc on demand (instruction or architecture)"
    )
    p_context.add_argument(
        "--doc", "-d",
        help="Document name (e.g., 'debugging', 'sync', 'embed-types')",
    )
    p_context.add_argument(
        "--list", "-l",
        action="store_true",
        help="List all available docs with line counts and which tags auto-load them.",
    )

    # summary (session handoff)
    p_summary = sub.add_parser(
        "summary", help="Print session summary for handoff"
    )
    p_summary.add_argument(
        "--session", "-s", help="Session ID"
    )

    # deploy-docs (load deferred deployment docs)
    p_deploy_docs = sub.add_parser("deploy-docs", help="List deployment references")
    p_deploy_docs.add_argument("--full", action="store_true", help="Print full document contents")

    # check-tests
    p_check_tests = sub.add_parser(
        "check-tests",
        help="Search for existing unit and E2E tests related to modified files",
    )
    p_check_tests.add_argument(
        "--session", "-s",
        help="Session ID (checks session's modified_files)",
    )
    p_check_tests.add_argument(
        "--file", "-f",
        help="Specific file path to check test coverage for",
    )

    # check-docs
    p_check_docs = sub.add_parser(
        "check-docs",
        help="Search for architecture and user guide docs related to modified files",
    )
    p_check_docs.add_argument(
        "--session", "-s",
        help="Session ID (checks session's modified_files)",
    )
    p_check_docs.add_argument(
        "--file", "-f",
        help="Specific file path to check documentation for",
    )

    # trigger-tests
    p_trigger_tests = sub.add_parser(
        "trigger-tests",
        help="Trigger the GitHub Actions daily test workflow",
    )
    p_trigger_tests.add_argument(
        "--suite",
        choices=["all", "playwright", "pytest", "vitest"],
        default="all",
        help="Test suite to run (default: all)",
    )
    p_trigger_tests.add_argument(
        "--env",
        choices=["development", "production"],
        default="development",
        help="Target environment (default: development)",
    )
    p_trigger_tests.add_argument(
        "--watch", "-w",
        action="store_true",
        help="Stream live status after triggering",
    )

    p_wait_deploy = sub.add_parser("wait-deploy", help="Wait for Vercel status on an exact commit")
    p_wait_deploy.add_argument("--commit", required=True)
    p_wait_deploy.add_argument("--session", "-s", help="Accepted for symmetry with deploy; the commit alone selects the deployment")
    p_wait_deploy.add_argument("--timeout", type=float, default=600)
    p_wait_deploy.add_argument("--poll", type=float, default=15)
    p_wait_deploy.add_argument("--json", action="store_true")

    # debug-vercel
    sub.add_parser(
        "debug-vercel",
        help="Auto-start a session and print Vercel deployment logs for the web app",
    )

    # code-quality
    p_code_quality = sub.add_parser(
        "code-quality",
        help="Find largest source files for refactoring review",
    )
    p_code_quality.add_argument(
        "--session", "-s",
        help="Session ID (uses session tags to filter scan scope)",
    )
    p_code_quality.add_argument(
        "--tags",
        help="Comma-separated tags to filter scan scope (e.g., 'frontend')",
    )
    p_code_quality.add_argument(
        "--min-lines",
        type=int,
        default=200,
        help="Minimum line count threshold (default: 200)",
    )

    # find-redundancy
    p_find_redundancy = sub.add_parser(
        "find-redundancy",
        help="Find duplicated CSS classes, function names, and similar files",
    )
    p_find_redundancy.add_argument(
        "--path",
        help="Directory path to scan (default: auto from tags or '.')",
    )
    p_find_redundancy.add_argument(
        "--tags",
        help="Comma-separated tags to filter scan scope",
    )

    # stale-docs
    p_stale_docs = sub.add_parser(
        "stale-docs",
        help="Show stale architecture docs, optionally filtered by tags",
    )
    p_stale_docs.add_argument(
        "--tags",
        help="Comma-separated tags to filter results",
    )

    # task-create

    # task-step

    # task-ac

    # task-show

    # task-list

    # task-update

    # task-track

    p_git_stats = sub.add_parser(
        "git-stats",
        help="Show per-week commit activity, churn hotspots, and quality signals",
    )
    p_git_stats.add_argument("--since", default="6 months ago",
                             help="git log --since value (default: '6 months ago')")
    p_git_stats.add_argument("--author", default=None, help="Restrict to one author")
    p_git_stats.add_argument("--hotspots", type=int, default=20,
                             help="Number of churn hotspot files to show (default: 20)")
    p_git_stats.add_argument("--json", action="store_true",
                             help="Emit JSON instead of tables")

    args = parser.parse_args()
    inferred_commands = {"end", "visual-smoke", "proof-video", "update", "claim", "release",
                         "ci-source", "ci-adopt", "untrack", "lock", "unlock",
                         "prepare-deploy", "verify-prepared", "deploy", "lint", "summary"}
    if args.command in inferred_commands and not getattr(args, "session", None):
        try:
            args.session = _resolve_session_id(_load_sessions())
        except RuntimeError as exc:
            parser.error(str(exc))

    commands = {
        "start": cmd_start,
        "end": cmd_end,
        "visual-smoke": cmd_visual_smoke,
        "proof-video": cmd_proof_video,
        "status": cmd_status,
        "doctor": cmd_doctor,
        "update": cmd_update,
        "claim": cmd_claim,
        "release": cmd_release,
        "ci-source": cmd_ci_source,
        "ci-adopt": cmd_ci_adopt,
        "disk": cmd_disk,
        "track": cmd_track,
        "track-stdin": cmd_track_stdin,
        "untrack": cmd_untrack,
        "lane-open": cmd_lane_open,
        "cleanup-orphans": cmd_cleanup_orphans,
        "check-write": cmd_check_write,
        "edit-lease": cmd_edit_lease,
        "decision": cmd_decision,
        "docker": cmd_docker,
        "worktree": cmd_worktree,
        "specification": cmd_specification,
        "lock": cmd_lock,
        "unlock": cmd_unlock,
        "wait-lock": cmd_wait_lock,
        "wait-health": cmd_wait_health,
        "prepare-deploy": cmd_prepare_deploy,
        "verify-prepared": cmd_verify_prepared,
        "deploy": cmd_deploy,
        "lint": cmd_lint,
        "context": cmd_context,
        "summary": cmd_summary,
        "deploy-docs": cmd_deploy_docs,
        "check-tests": cmd_check_tests,
        "check-docs": cmd_check_docs,
        "trigger-tests": cmd_trigger_tests,
        "debug-vercel": cmd_debug_vercel,
        "wait-deploy": cmd_wait_deploy,
        "code-quality": cmd_code_quality,
        "find-redundancy": cmd_find_redundancy,
        "stale-docs": cmd_stale_docs,
        "git-stats": cmd_git_stats,
    }

    cmd_func = commands.get(args.command)
    if cmd_func:
        cmd_func(args)
    else:
        parser.print_help()
        sys.exit(1)


if __name__ == "__main__":
    main()
