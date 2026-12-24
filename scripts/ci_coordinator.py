"""Durable admission and GitHub dispatch for isolated OpenMates test jobs.

All tasks share one SQLite queue in the canonical checkout. A single flocked
reconciler owns network calls; status readers never poll GitHub independently.
Dispatch intent is committed before sending and uncertain sends are reconciled,
never blindly repeated. See docs/plans/isolated-github-tests/plan.yml.
"""

from __future__ import annotations

import argparse
import base64
import binascii
from datetime import datetime, timedelta, timezone
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import time
import uuid

try:
    from scripts import host_load_guard
except ImportError:
    import host_load_guard

try:
    from scripts.ci_worker_benchmark import BENCHMARK_CASES
except ModuleNotFoundError:
    from ci_worker_benchmark import BENCHMARK_CASES

POLL_SECONDS = 30
MAX_ACTIVE = 20  # Confirmed GitHub Free hosted-job entitlement.
MAX_SELFHOSTED = 1
DAILY_OWNER = "daily"
DAILY_MAX_ACTIVE = 6  # Hosted slots the daily batch may hold at once (daytime).
# Overnight the batch may use more of the 20 slots so ~600 jobs finish before
# the noon digest; at 6 slots the 03:00 batch ran into the next working day.
DAILY_NIGHT_MAX_ACTIVE = 14
DAILY_NIGHT_HOURS_UTC = range(3, 7)  # 03:00-06:59 UTC
OCCUPANCY_CACHE_SECONDS = 180
# The scan needs one request per repository plus additional pages for active
# jobs. Sixty active repositories can exceed 80 during ordinary parallel CI.
MAX_OCCUPANCY_REQUESTS = 128
ACTIVE_RUN_LOOKBACK_DAYS = 70
LIGHTWEIGHT_MODES = frozenset({"component", "pytest", "vitest", "codex", "rust-check"})
APPLE_MODES = frozenset({"apple-core", "apple-build", "apple-unit", "apple-ui"})  # macos-26 runners, never lightweight
# GitHub Free runs at most 5 macOS jobs at once (docs.github.com/en/actions/reference/limits).
# Apple jobs beyond it wait here, undispatched, so owner fairness applies to them
# and they hold no Linux slot.
MAX_MACOS = 5
APPLE_BUILD_MODES = frozenset({"apple-build", "apple-unit", "apple-ui"})
# Build once, test many: one owner's apple-unit/apple-ui jobs on one source test the build
# products of that source's first Xcode job (the producer) instead of compiling it again.
APPLE_SHARE_MODES = frozenset({"apple-unit", "apple-ui"})
APPLE_SHARED_BUILD = "apple-shared-build"  # ci_speedups switch for the coordinator side
APPLE_PRODUCTS = "apple-products"  # workflow input flag and artifact name of the producer
APPLE_SHARE_WAIT_SECONDS = 75 * 60  # a producer without products by then releases its consumers
# A chat submits a round's unit and UI jobs in separate calls; a new Xcode job waits this
# long for its siblings before it is dispatched, so one of them builds for all.
APPLE_ROUND_WINDOW_SECONDS = 60
RATE_RESERVE = 100
ERROR_BACKOFF = 60
UNCERTAIN_SECONDS = 600
# Far beyond GitHub dispatch visibility delay: an attention job with no remote run
# after this long never dispatched, so it is released (never re-dispatched).
ATTENTION_RELEASE_SECONDS = 6 * 3600
RELEASED_ERROR = "dispatch never became visible; released after remote reconciliation"
WORKFLOW = "isolated-tests.yml"
ACTIVE = ("dispatching", "submitted", "running", "attention")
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
TERMINAL = ("success", "failure", "cancelled")


E2B_FORCE_MODES = frozenset({"component", "pytest", "e2e"})
E2B_TIMEOUT_MINUTES = 60  # isolated-tests.yml timeout for component/pytest/e2e.
E2B_RUST_CORE_TIMEOUT_MINUTES = 90  # the workflow's timeout when the web Rust core is built.


# Modes whose isolated-tests.yml job timeout is 120 minutes; the update rehearsal alone
# (seed, old-release install, update, rollback, update again) runs well past 60.
E2B_LONG_TIMEOUT_MINUTES = 120
E2B_LONG_MODES = frozenset({"selfhost", "sdk-conformance", "rust-wasm", "rust-native-dev", "rust-check"})


def e2b_timeout_minutes(job: dict) -> int:
    """The E2B runner must outlive the job's own workflow timeout."""
    if job.get("mode") in E2B_LONG_MODES:
        return E2B_LONG_TIMEOUT_MINUTES
    return E2B_RUST_CORE_TIMEOUT_MINUTES if job.get("web_rust_core") else E2B_TIMEOUT_MINUTES


def e2b_module():
    """Import the E2B runner helper lazily, with the repo-script fallbacks."""
    try:
        from scripts import ci_e2b_runner
    except ImportError:
        import ci_e2b_runner
    return ci_e2b_runner


def e2b_registration(job: dict) -> dict | None:
    """Return the stored E2B runner registration of a queue row, if any."""
    raw = job.get("e2b_runner")
    return json.loads(raw) if raw else None


# Named exception to the E2B-only rule: prepare produces the sanitized schema bundle, which
# ci_schema_bundle.require_runner() allows only on GitHub-hosted runners (a deliberate trust check).
GITHUB_HOSTED_MODES = frozenset({"prepare"})
E2B_WAIT_PHASE = "waiting for an E2B runner (GitHub-hosted Linux is off: owner rule, 23 Dec 2026)"


def hosted_linux_allowed() -> bool:
    """GitHub-hosted Linux runners are off (owner, 23 Dec 2026: everything that needs no Mac runs on
    E2B). Only the coordinator's own legacy tests switch them back on."""
    return os.environ.get("OPENMATES_CI_ALLOW_HOSTED_LINUX") == "1"


def runner_class(job: dict) -> str:
    # This must match isolated-tests.yml's runs-on expression.
    if job.get("e2b_runner"):
        return "e2b"
    return (
        "selfhosted"
        if "storage-capacity-target.spec.ts" in json.loads(job["specs"])
        else "hosted"
    )


APPLE_STARTUP_PROFILE_PREFIX = "apple-startup:"
APPLE_DEV_VOICE_PROFILE_PREFIX = "apple-dev-voice:"
APPLE_ISOLATED_VOICE_PROFILE_PREFIX = "apple-isolated-voice:"
APPLE_ISOLATED_VOICE_SPEC = (
    "OpenMatesUITests/NativeVoiceCallControlsUITests/testIsolatedSignedInCallPlaysSpokenReply"
)
APPLE_DEV_WATCH_PROFILE_PREFIX = "apple-dev-watch:"
APPLE_STARTUP_CERTIFICATE = re.compile(
    rb"-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----\r?\n?"
)


def apple_startup_profile(recipient: Path, prefix: str = APPLE_STARTUP_PROFILE_PREFIX) -> str:
    """Encode only a public PEM certificate, never a private evidence key."""
    with recipient.open("rb") as source:
        certificate = source.read(8193)
    if len(certificate) > 8192 or not APPLE_STARTUP_CERTIFICATE.fullmatch(certificate):
        raise ValueError("Private Apple evidence requires a single public PEM certificate")
    valid = subprocess.run(
        ["openssl", "x509", "-checkend", "0", "-noout"],
        input=certificate,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )
    if valid.returncode != 0:
        raise ValueError("Private Apple evidence recipient is invalid or expired")
    return prefix + base64.b64encode(certificate).decode("ascii")


def valid_apple_evidence_profile(profile: str, mode: str, prefix: str) -> bool:
    if mode != "apple-ui" or not profile.startswith(prefix) or len(profile) > 11000:
        return False
    try:
        certificate = base64.b64decode(profile.removeprefix(prefix), validate=True)
    except (binascii.Error, ValueError):
        return False
    return APPLE_STARTUP_CERTIFICATE.fullmatch(certificate) is not None


def valid_apple_startup_profile(profile: str, mode: str, specs: list[str]) -> bool:
    try:
        from scripts.ci_apple import startup_benchmark_platform
    except ModuleNotFoundError:
        from ci_apple import startup_benchmark_platform
    return (
        valid_apple_evidence_profile(profile, mode, APPLE_STARTUP_PROFILE_PREFIX)
        and startup_benchmark_platform(specs) is not None
    )


def valid_apple_dev_voice_profile(profile: str, mode: str, specs: list[str]) -> bool:
    try:
        from scripts.ci_apple import LIVE_DEV_VOICE_SPEC
    except ModuleNotFoundError:
        from ci_apple import LIVE_DEV_VOICE_SPEC
    return specs == [LIVE_DEV_VOICE_SPEC] and valid_apple_evidence_profile(profile, mode, APPLE_DEV_VOICE_PROFILE_PREFIX)


def require_owner_receipt(receipt: str) -> None:
    """Require the owner's authenticated receipt for private Apple evidence profiles."""
    import owner_message

    if not receipt:
        raise SystemExit("Private Apple evidence requires --owner-receipt")
    chat = os.environ.get("CLAUDE_CODE_SESSION_ID", "")
    try:
        verified, text = owner_message.check(owner_message.ask_broker(receipt), chat)
    except (OSError, ValueError) as err:
        raise SystemExit(f"owner receipt not verified: {err}")
    if not verified:
        raise SystemExit(text)


def valid_apple_dev_watch_profile(profile: str, mode: str, specs: list[str]) -> bool:
    try:
        from scripts.ci_apple import LIVE_DEV_WATCH_SPEC
    except ModuleNotFoundError:
        from ci_apple import LIVE_DEV_WATCH_SPEC
    return specs == [LIVE_DEV_WATCH_SPEC] and valid_apple_evidence_profile(profile, mode, APPLE_DEV_WATCH_PROFILE_PREFIX)


def canonical_root(root: Path) -> Path:
    common = subprocess.check_output(
        ["git", "rev-parse", "--git-common-dir"], cwd=root, text=True
    ).strip()
    return (root / common).resolve().parent


# Modes whose web app can be built or served with the Rust client core on: E2E
# builds it, the Vite-only component profile serves it from `vite dev`.
WEB_RUST_CORE_MODES = ("e2e", "component")


def harness_commit(root: Path) -> str:
    """Resolve the deployed harness, with HEAD for isolated repository fixtures."""
    for ref in ("refs/heads/dev^{commit}", "HEAD^{commit}"):
        result = subprocess.run(
            ["git", "rev-parse", "--verify", ref],
            cwd=root,
            text=True,
            capture_output=True,
        )
        if result.returncode == 0:
            return result.stdout.strip()
    raise ValueError("Could not resolve an immutable CI harness commit")


def source_coverage_manifest(source: str, source_root: Path) -> dict:
    """Load and validate the submitted source's coverage policy, not local HEAD."""
    try:
        payload = subprocess.check_output(
            ["git", "show", f"{source}:scripts/ci_coverage_manifest.json"],
            cwd=source_root,
            text=True,
            stderr=subprocess.DEVNULL,
            timeout=10,
        )
        manifest = json.loads(payload)
        if not isinstance(manifest, dict) or not isinstance(
            manifest.get("groups"), dict
        ):
            raise ValueError("Invalid coverage groups")
        for group in manifest["groups"].values():
            if (
                not isinstance(group, dict)
                or not isinstance(group.get("specs"), list)
                or not all(isinstance(spec, str) for spec in group["specs"])
                or (
                    group.get("execution") is not None
                    and not isinstance(group["execution"], str)
                )
            ):
                raise ValueError("Invalid coverage group")
        holds = manifest.get("holds", {})
        if not isinstance(holds, dict) or not all(
            isinstance(hold, dict) for hold in holds.values()
        ):
            raise ValueError("Invalid coverage holds")
    except (
        OSError,
        subprocess.CalledProcessError,
        subprocess.TimeoutExpired,
        TypeError,
        ValueError,
    ):
        raise RuntimeError(
            "Source coverage manifest unavailable or malformed"
        ) from None
    return manifest


def partition_source_specs(specs: list[str], source: str, source_root: Path):
    try:
        from scripts.ci_coverage import partition
    except ModuleNotFoundError:
        from ci_coverage import partition
    return partition(specs, manifest=source_coverage_manifest(source, source_root))


DATA_LAYER_RUST = "data-layer-rust"  # e2e stack option carried in the ci_speedups input
PREPARED_RUST_CORE = "prepared-rust-core"


def prepared_web_rust_core(job: dict) -> bool:
    """True when the job's stored preparation key carries the web Rust core bit.

    Derived from the stored key (never from the switch) so a switch change
    between submit and dispatch cannot mismatch the key the workflow rebuilds.
    """
    key = str(job.get("preparation_key") or "")
    if not key or not job.get("web_rust_core"):
        return False
    try:
        from scripts.ci_artifacts import preparation_key
    except ModuleNotFoundError:
        from ci_artifacts import preparation_key
    cli, upload = bool(job.get("prepare_cli")), bool(job.get("prepare_upload"))
    for native in (False, True):
        if native and (not cli or upload):
            continue
        try:
            candidate = preparation_key(
                job["source"],
                include_cli=cli,
                include_upload=upload,
                include_native_cli=native,
                include_web_rust_core=True,
            )
        except ValueError:
            return False
        if candidate == key:
            return True
    return False


def _speedups_input(job: dict) -> dict:
    """`ci_speedups` workflow input for this job's owner (scripts/ci_speedups.py); none when all are off.

    `prepared-rust-core` is set exactly when the job's preparation key carries the
    web Rust core bit (whatever the switch says now), so workflow and key always agree.
    """
    try:
        from scripts import ci_speedups
    except ModuleNotFoundError:
        import ci_speedups
    names = set(ci_speedups.enabled(str(job.get("owner") or "")))
    # The stored key decides alone: a switch read elsewhere or changed after submit
    # must never make the workflow build something other than what the key promises.
    names.discard(PREPARED_RUST_CORE)
    if prepared_web_rust_core(job):
        names.add(PREPARED_RUST_CORE)
    # Coordinator-side switch only; the workflow sees whether this job publishes products.
    names.discard(APPLE_SHARED_BUILD)
    if job.get("apple_producer") == "self":
        names.add(APPLE_PRODUCTS)
    # Not a speedup: the e2e stack option rides in this input because GitHub caps
    # workflow_dispatch at 25 inputs. It comes only from the stored job.
    names.discard(DATA_LAYER_RUST)
    if job.get("data_layer_rust"):
        names.add(DATA_LAYER_RUST)
    value = ",".join(sorted(names))
    return {"ci_speedups": value} if value else {}


def _apple_shared_build_enabled(owner: str) -> bool:
    """Whether this owner's Apple rounds build once and test many (ci_speedups switch)."""
    try:
        from scripts import ci_speedups
    except ModuleNotFoundError:
        import ci_speedups
    return APPLE_SHARED_BUILD in ci_speedups.enabled(str(owner or ""))


MAX_MAC_DROPS = 6


def dropped_before_start(github, job, run) -> bool:
    """True when GitHub cancelled every macOS job of a finished Apple run before any step ran.

    Stopgap in the existing Python coordinator until its Rust replacement (owner, 23 Dec 2026:
    dropped Mac jobs are resubmitted automatically, priority kept).
    """
    if (job["mode"] not in APPLE_MODES or run.get("status") != "completed"
            or run.get("conclusion") == "success" or (job.get("mac_drops") or 0) >= MAX_MAC_DROPS
            or not hasattr(github, "request")):
        return False
    try:
        jobs = github.request(f"repos/{github.repo}/actions/runs/{run['id']}/jobs?per_page=100").get("jobs", [])
    except Exception:  # noqa: BLE001 - unknown: let the normal result stand
        return False
    mac = [j for j in jobs if any(str(label).startswith("macos") for label in j.get("labels", []))
           and j.get("conclusion") != "skipped"]
    return bool(mac) and all(
        j.get("conclusion") == "cancelled" and not j.get("runner_name")
        and not any(step.get("conclusion") not in (None, "skipped") for step in j.get("steps", []))
        for j in mac)


class GitHubError(RuntimeError):
    def __init__(self, message: str, retry_at: float):
        super().__init__(message)
        self.retry_at = retry_at


class GitHub:
    def __init__(self, root: Path):
        self.root = root
        self.repo = subprocess.check_output(
            ["gh", "repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"],
            cwd=root,
            text=True,
        ).strip()

    def request(self, endpoint: str, payload: dict | None = None):
        command = ["gh", "api", "--include", endpoint]
        if payload is not None:
            command += ["--method", "POST", "--input", "-"]
        result = subprocess.run(
            command,
            input=json.dumps(payload) if payload is not None else None,
            cwd=self.root,
            text=True,
            capture_output=True,
            timeout=45,
        )
        headers, _, body = result.stdout.replace("\r\n", "\n").partition("\n\n")
        if result.returncode:
            delay = re.search(r"(?im)^retry-after:\s*(\d+)", headers)
            reset = re.search(r"(?im)^x-ratelimit-reset:\s*(\d+)", headers)
            retry_at = time.time() + (int(delay[1]) if delay else ERROR_BACKOFF)
            if reset and re.search(r"(?im)^x-ratelimit-remaining:\s*0\s*$", headers):
                retry_at = max(retry_at, int(reset[1]) + 1)
            raise GitHubError(
                "GitHub request failed; queued work retained (see authenticated gh diagnostics).",
                retry_at,
            )
        return json.loads(body) if body.strip() else {}

    def budget(self):
        return self.request("rate_limit")["resources"]["core"]

    def runs(self):
        return self.request(
            f"repos/{self.repo}/actions/workflows/{WORKFLOW}/runs?event=workflow_dispatch&per_page=100"
        )["workflow_runs"]

    def account_occupancy(self, managed_tokens: set[str]) -> dict[str, int]:
        """Count other active Actions jobs across this owner, bounded and fail closed.

        A run may contain several simultaneous jobs, so counting runs alone can
        over-admit. Unknown labels and runs whose jobs have not appeared yet are
        charged to hosted capacity. The dedicated runner is identified by label.
        """
        owner = self.repo.split("/", 1)[0]
        account = self.request(f"users/{owner}")
        endpoints = (
            f"orgs/{owner}/repos?type=all&per_page=100&page=1"
            if account["type"] == "Organization"
            else "user/repos?affiliation=owner&per_page=100&page=1"
        )
        requests = 1

        def bounded(endpoint):
            nonlocal requests
            requests += 1
            if requests > MAX_OCCUPANCY_REQUESTS:
                raise ValueError("Owner-wide CI occupancy exceeds bounded query budget")
            return self.request(endpoint)

        repos = bounded(endpoints)
        if len(repos) == 100:
            raise ValueError(
                "Owner has at least 100 repositories; CI occupancy cannot be bounded"
            )
        if self.repo not in {repo["full_name"] for repo in repos}:
            raise ValueError("Current repository absent from owner-wide CI occupancy")
        occupancy = {"hosted": 0, "selfhosted": 0}
        # GitHub permits reruns for 30 days and a run can execute for 35 days.
        # A 70-day created window therefore contains every potentially active
        # run, including a late rerun. Most owner repos need only one request.
        since = (
            datetime.now(timezone.utc) - timedelta(days=ACTIVE_RUN_LOOKBACK_DAYS)
        ).strftime("%Y-%m-%d")
        for repo in repos:
            if repo.get("archived") or repo.get("disabled"):
                continue
            name = repo["full_name"]
            listing = bounded(
                f"repos/{name}/actions/runs?created=%3E%3D{since}&per_page=100"
            )
            if listing["total_count"] <= 100:
                active_runs = [
                    run
                    for run in listing["workflow_runs"]
                    if run["status"] != "completed"
                ]
            else:
                # A busy repo can hide an older active run behind 100 newer
                # completed runs. Query every active status rather than guess.
                active_runs = []
                for status in (
                    "in_progress",
                    "queued",
                    "waiting",
                    "pending",
                    "requested",
                ):
                    filtered = bounded(
                        f"repos/{name}/actions/runs?status={status}&per_page=100"
                    )
                    if filtered["total_count"] > 100:
                        raise ValueError(
                            "Too many active Actions runs for bounded occupancy"
                        )
                    active_runs.extend(filtered["workflow_runs"])
            for run in active_runs:
                if name == self.repo and any(
                    token in run.get("display_title", "") for token in managed_tokens
                ):
                    continue
                jobs = bounded(
                    f"repos/{name}/actions/runs/{run['id']}/jobs?per_page=100"
                )
                if jobs["total_count"] > 100:
                    raise ValueError("Too many jobs in active Actions run")
                active = [job for job in jobs["jobs"] if job["status"] != "completed"]
                if not active:
                    # GitHub can expose a queued run before creating its jobs.
                    occupancy["hosted"] += 1
                for job in active:
                    labels = set(job.get("labels") or ())
                    if "openmates-e2b" in labels:
                        # Single-use E2B runners are governed by the dev E2B
                        # cap (ci_e2b_runner.available), not hosted capacity.
                        continue
                    if "openmates-capacity" in labels:
                        occupancy["selfhosted"] += 1
                    elif "self-hosted" not in labels:
                        # Every macOS job is counted here; admission subtracts the
                        # ones beyond GitHub's macOS limit, which wait and hold no
                        # Linux slot (waiting_macos in tick).
                        occupancy["hosted"] += 1
                        if any(str(label).startswith("macos") for label in labels):
                            occupancy["macos"] = occupancy.get("macos", 0) + 1
        return occupancy

    def has_artifact(self, run_id: int, name: str) -> bool:
        """True when the run holds an unexpired artifact of that name (also while it runs)."""
        listing = self.request(
            f"repos/{self.repo}/actions/runs/{int(run_id)}/artifacts?name={name}&per_page=10"
        )
        return any(not item.get("expired") for item in listing.get("artifacts", []))

    def require_isolated_apple_voice_workflow(self) -> None:
        """Refuse dispatch until the private workflow advertises its evidence contract."""
        content = self.request(f"repos/{self.repo}/contents/.github/workflows/{WORKFLOW}?ref=dev")
        import yaml

        workflow = yaml.safe_load(base64.b64decode(content["content"]))
        env = workflow["jobs"]["apple"]["env"]
        if (env.get("APPLE_ISOLATED_VOICE_CONTRACT") != "1"
                or APPLE_ISOLATED_VOICE_PROFILE_PREFIX not in env.get("CI_APPLE_PUBLIC_EVIDENCE", "")):
            raise ValueError("The workflow has not enabled private isolated Apple voice evidence")

    def prepare_dispatch(self, job: dict) -> dict:
        """Resolve private capabilities before recording any remote send intent."""
        prepared = dict(job)
        if job.get("proof_profile", "").startswith(APPLE_ISOLATED_VOICE_PROFILE_PREFIX):
            connector = Path.home() / "projects/openmates-dev-mcp/apple_ci_queue.py"
            if not connector.is_file():
                raise ValueError("Isolated Apple voice requires shared macOS admission")
            self.require_isolated_apple_voice_workflow()
            prepared["_isolated_apple_voice_ready"] = True
        if job.get("mode") == "rust-native-dev":
            try:
                from scripts.ci_native_dev import dispatch_ticket
            except ModuleNotFoundError:
                from ci_native_dev import dispatch_ticket
            prepared["_native_dev_transport"] = dispatch_ticket(self.root, job)
        if job.get("preparation_key"):
            try:
                from scripts.ci_preparation_transport import dispatch_ticket
            except ModuleNotFoundError:
                from ci_preparation_transport import dispatch_ticket
            # Capability URLs live only in an owner-readable ticket, never in
            # queue status/results. Consumers receive read-only capabilities.
            prepared["_preparation_transport"] = dispatch_ticket(self.root, job)
        if job.get("runtime_seed"):
            if job.get("mode") not in {"backend-probe", "e2e"} or job.get(
                "preparation_key"
            ):
                raise ValueError(
                    "Runtime seed requires an unprepared backend-probe or E2E"
                )
            try:
                from scripts.ci_preparation_transport import dispatch_ticket
            except ModuleNotFoundError:
                from ci_preparation_transport import dispatch_ticket
            seed = json.loads(job["runtime_seed"])
            ticket = dispatch_ticket(
                self.root,
                {
                    "mode": job["mode"],
                    "source": seed["source"],
                    "preparation_key": seed["preparation_key"],
                    "preparation_id": seed["producer_id"],
                },
            )
            prepared["_runtime_seed_transport"] = json.dumps(
                {"seed": seed, "ticket": json.loads(ticket)}, separators=(",", ":")
            )
        return prepared

    def dispatch(self, job: dict):
        if (
            job.get("candidate_expires")
            and float(job["candidate_expires"]) <= time.time()
        ):
            raise ValueError(
                "CI candidate artifact expired before dispatch; publish again"
            )
        if (
            (
                job.get("mode") == "rust-native-dev"
                and "_native_dev_transport" not in job
            )
            or (job.get("preparation_key") and "_preparation_transport" not in job)
            or (job.get("runtime_seed") and "_runtime_seed_transport" not in job)
            or (job.get("proof_profile", "").startswith(APPLE_ISOLATED_VOICE_PROFILE_PREFIX)
                and not job.get("_isolated_apple_voice_ready"))
        ):
            job = self.prepare_dispatch(job)
        payload = {
            "ref": "dev",
            "inputs": {
                "checkout_ref": job.get("candidate_base") or job["source"],
                "source_commit": job["source"],
                "candidate_tree": job.get("candidate_tree", ""),
                "candidate_owner": job.get("candidate_owner", ""),
                "candidate_patch_sha256": job.get("candidate_patch_sha256", ""),
                "candidate_patch_url": job.get("candidate_patch_url", ""),
                "specs_json": job["specs"],
                "case_title": job.get("case_title", ""),
                "mode": job["mode"],
                **(
                    {
                        "runtime_seed": job["_runtime_seed_transport"],
                        **({"prepare_cli": "true"} if job["mode"] == "e2e" else {}),
                    }
                    if job.get("runtime_seed")
                    else {}
                ),
                "dispatch_token": job["token"],
                **(
                    {"runner_label": e2b_registration(job)["label"]}
                    if job.get("e2b_runner")
                    else {}
                ),
                **(
                    {"native_dev_transport": job["_native_dev_transport"]}
                    if job.get("mode") == "rust-native-dev"
                    else {}
                ),
                "proof_video_profile": job.get("proof_profile", ""),
                **(
                    {"prepared_run_id": str(job["prepared_run_id"])}
                    if job["mode"] in APPLE_SHARE_MODES and job.get("prepared_run_id")
                    else {}
                ),
                **_speedups_input(job),
                **(
                    {"web_rust_core": "true"}
                    if job.get("web_rust_core")
                    else {}
                ),
                **(
                    {"capacity_configuration": job["capacity_configuration"]}
                    if job.get("capacity_configuration")
                    else {}
                ),
                **(
                    {
                        "preparation_key": job["preparation_key"],
                        "harness_commit": job["preparation_harness_commit"],
                        "prepared_run_id": str(job.get("prepared_run_id") or ""),
                        "prepare_cli": "true"
                        if job.get("prepare_cli")
                        else "false",
                        "prepare_upload": "true"
                        if job.get("prepare_upload")
                        else "false",
                        "preparation_transport": job.get(
                            "_preparation_transport", ""
                        ),
                    }
                    if job.get("preparation_key")
                    else {}
                ),
            },
        }
        connector = Path.home() / "projects/openmates-dev-mcp/apple_ci_queue.py"
        if job["mode"] in APPLE_MODES:
            if not connector.is_file() or job.get("e2b_runner"):
                raise GitHubError("Apple CI requires the shared macOS queue", time.time() + POLL_SECONDS)
            result = subprocess.run(
                [sys.executable, str(connector), "dispatch-exact", "openmates"],
                input=json.dumps(payload), text=True, capture_output=True, timeout=180, check=False,
            )
            if result.returncode == 75:
                return False
            if result.returncode:
                raise GitHubError("Shared Apple CI dispatcher did not confirm admission", time.time() + POLL_SECONDS)
            return True
        self.request(f"repos/{self.repo}/actions/workflows/{WORKFLOW}/dispatches", payload)
        return True

    def supports_runner_label(self) -> bool:
        """True when the dispatched workflow declares the runner_label input."""
        content = self.request(
            f"repos/{self.repo}/contents/.github/workflows/{WORKFLOW}?ref=dev"
        )
        import base64

        text = base64.b64decode(content.get("content", "")).decode("utf-8", "replace")
        return re.search(r"(?m)^\s+runner_label:", text) is not None

    def delete_runner(self, runner_id) -> None:
        subprocess.run(
            [
                "gh",
                "api",
                "--method",
                "DELETE",
                f"repos/{self.repo}/actions/runners/{int(runner_id)}",
            ],
            cwd=self.root,
            capture_output=True,
            timeout=45,
        )

    def run(self, run_id):
        return self.request(f"repos/{self.repo}/actions/runs/{run_id}")

    def phase(self, run_id):
        jobs = self.request(
            f"repos/{self.repo}/actions/runs/{run_id}/jobs?per_page=100"
        )["jobs"]
        for job in jobs:
            for step in job.get("steps", []):
                if step.get("status") == "in_progress":
                    return step["name"]
        return "GitHub runner setup" if jobs else "GitHub runner queue"


class Queue:
    def __init__(
        self,
        path: Path,
        *,
        max_active=None,
        lightweight_reserve=None,
        max_selfhosted=None,
        hosted_entitlement=None,
        daily_max_active=None,
        daily_night_max_active=None,
    ):
        self.path = path
        self.daily_max_active = int(
            daily_max_active
            if daily_max_active is not None
            else os.environ.get("OPENMATES_CI_DAILY_MAX_ACTIVE", DAILY_MAX_ACTIVE)
        )
        self.daily_night_max_active = int(
            daily_night_max_active
            if daily_night_max_active is not None
            else os.environ.get("OPENMATES_CI_DAILY_NIGHT_MAX_ACTIVE", DAILY_NIGHT_MAX_ACTIVE)
        )
        if self.daily_max_active < 0 or self.daily_night_max_active < 0:
            raise ValueError("Daily CI slot cap must be nonnegative")
        self.hosted_entitlement = int(
            hosted_entitlement
            if hosted_entitlement is not None
            else os.environ.get("OPENMATES_CI_HOSTED_ENTITLEMENT", MAX_ACTIVE)
        )
        self.max_active = int(
            max_active
            if max_active is not None
            else os.environ.get("OPENMATES_CI_MAX_ACTIVE", MAX_ACTIVE)
        )
        self.lightweight_reserve = int(
            lightweight_reserve
            if lightweight_reserve is not None
            else os.environ.get(
                "OPENMATES_CI_LIGHTWEIGHT_RESERVE", min(1, self.max_active - 1)
            )
        )
        self.max_macos = int(os.environ.get("OPENMATES_CI_MAX_MACOS", MAX_MACOS))
        if not 1 <= self.max_macos <= 50:
            raise ValueError("macOS CI capacity must be between 1 and 50")
        self.max_selfhosted = int(
            max_selfhosted
            if max_selfhosted is not None
            else os.environ.get("OPENMATES_CI_MAX_SELFHOSTED", MAX_SELFHOSTED)
        )
        if (
            not 1 <= self.hosted_entitlement <= 1000
            or not 1 <= self.max_active <= self.hosted_entitlement
            or not 0 <= self.lightweight_reserve < self.max_active
            or not 1 <= self.max_selfhosted <= 1000
        ):
            raise ValueError(
                "CI capacity must fit the configured hosted entitlement with a smaller nonnegative lightweight reserve"
            )
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        with self.connect() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS jobs (
                    id TEXT PRIMARY KEY, owner TEXT NOT NULL, source TEXT NOT NULL,
                    specs TEXT NOT NULL, mode TEXT NOT NULL, token TEXT NOT NULL UNIQUE,
                    state TEXT NOT NULL, run_id INTEGER, url TEXT, created REAL NOT NULL,
                    sent REAL, updated REAL NOT NULL, error TEXT);
                CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            """)
            columns = {row[1] for row in db.execute("PRAGMA table_info(jobs)")}
            if "proof_profile" not in columns:
                try:
                    db.execute(
                        "ALTER TABLE jobs ADD COLUMN proof_profile TEXT NOT NULL DEFAULT ''"
                    )
                except sqlite3.OperationalError:
                    if "proof_profile" not in {
                        row[1] for row in db.execute("PRAGMA table_info(jobs)")
                    }:
                        raise
            candidate_columns = {
                "candidate_base": "TEXT NOT NULL DEFAULT ''",
                "candidate_tree": "TEXT NOT NULL DEFAULT ''",
                "candidate_owner": "TEXT NOT NULL DEFAULT ''",
                "candidate_patch_sha256": "TEXT NOT NULL DEFAULT ''",
                "candidate_patch_url": "TEXT NOT NULL DEFAULT ''",
                "candidate_expires": "REAL NOT NULL DEFAULT 0",
                "preparation_id": "TEXT NOT NULL DEFAULT ''",
                "preparation_key": "TEXT NOT NULL DEFAULT ''",
                "preparation_harness_commit": "TEXT NOT NULL DEFAULT ''",
                "prepared_run_id": "INTEGER",
                "prepare_cli": "INTEGER NOT NULL DEFAULT 0",
                "prepare_upload": "INTEGER NOT NULL DEFAULT 0",
                "phase": "TEXT NOT NULL DEFAULT ''",
                "phase_updated": "REAL NOT NULL DEFAULT 0",
                "ready_at": "REAL",
                "capacity_configuration": "TEXT NOT NULL DEFAULT ''",
                "case_title": "TEXT NOT NULL DEFAULT ''",
                "runtime_seed": "TEXT NOT NULL DEFAULT ''",
                "web_rust_core": "INTEGER NOT NULL DEFAULT 0",
                "e2b_runner": "TEXT NOT NULL DEFAULT ''",
                "force_e2b": "INTEGER NOT NULL DEFAULT 0",
                "data_layer_rust": "INTEGER NOT NULL DEFAULT 0",
                # '' undecided, 'self' producer, 'solo' builds itself, else the producer's id.
                "apple_producer": "TEXT NOT NULL DEFAULT ''",
                "mac_drops": "INTEGER NOT NULL DEFAULT 0",
            }
            for name, definition in candidate_columns.items():
                if name not in columns:
                    try:
                        db.execute(f"ALTER TABLE jobs ADD COLUMN {name} {definition}")
                    except sqlite3.OperationalError:
                        if name not in {
                            row[1] for row in db.execute("PRAGMA table_info(jobs)")
                        }:
                            raise
            db.execute(
                "CREATE INDEX IF NOT EXISTS preparation_reuse ON jobs(owner,source,mode,preparation_key,preparation_harness_commit,prepare_cli,prepare_upload)"
            )
        path.chmod(0o600)

    def connect(self):
        db = sqlite3.connect(self.path, timeout=30)
        db.row_factory = sqlite3.Row
        return db

    def enqueue(
        self,
        owner: str,
        source: str,
        specs: list[str],
        mode="e2e",
        nonce="",
        proof_profile="",
        candidate: dict | None = None,
        preparation: dict | None = None,
        capacity_configuration: dict | None = None,
        case_title: str = "",
        runtime_seed_job: str = "",
        web_rust_core: bool = False,
        force_e2b: bool = False,
        data_layer_rust: bool = False,
    ) -> dict:
        if data_layer_rust and mode != "e2e":
            raise ValueError("--data-layer rust requires --mode e2e")
        if web_rust_core and mode not in WEB_RUST_CORE_MODES + ("prepare",):
            raise ValueError("Web Rust core option requires --mode e2e or component")
        if force_e2b and (
            mode not in E2B_FORCE_MODES or owner == DAILY_OWNER
        ):
            raise ValueError("--runner e2b requires --mode component, pytest or e2e")
        if not owner or not re.fullmatch(r"[0-9a-f]{40}", source):
            raise ValueError("Owner and full immutable source commit are required")
        if mode not in (
            "prepare",
            "backend-probe",
            "component",
            "e2e",
            "artifact",
            "codex",
            "pytest",
            "vitest",
            "selfhost",
            "visual-smoke",
            "sdk-conformance",
            "sdk-lockfiles",
            "rust-wasm",
            "rust-native-dev",
            "rust-check",
            "apple-core",
            "apple-build",
            "apple-unit",
            "apple-ui",
        ):
            raise ValueError("Unknown CI mode")
        if proof_profile.startswith(APPLE_STARTUP_PROFILE_PREFIX):
            if not valid_apple_startup_profile(proof_profile, mode, specs):
                raise ValueError("Private Apple startup requires the exact tests and a public evidence certificate")
        elif proof_profile.startswith(APPLE_DEV_VOICE_PROFILE_PREFIX):
            if candidate or not valid_apple_dev_voice_profile(proof_profile, mode, specs):
                raise ValueError("Private Apple dev voice requires a published source, its exact test and a public evidence certificate")
        elif proof_profile.startswith(APPLE_ISOLATED_VOICE_PROFILE_PREFIX):
            if (not candidate or specs != [APPLE_ISOLATED_VOICE_SPEC]
                    or not valid_apple_evidence_profile(proof_profile, mode, APPLE_ISOLATED_VOICE_PROFILE_PREFIX)):
                raise ValueError("Isolated Apple voice requires its exact test, an unreleased candidate and a public evidence certificate")
        elif proof_profile.startswith(APPLE_DEV_WATCH_PROFILE_PREFIX):
            if candidate or not valid_apple_dev_watch_profile(proof_profile, mode, specs):
                raise ValueError("Private Apple dev Watch pairing requires a published source, its exact test and a public evidence certificate")
        elif proof_profile not in ("", "web-phone", "web-laptop") or (
            proof_profile and mode not in ("component", "e2e", "artifact")
        ):
            raise ValueError("Invalid proof video profile")
        if APPLE_ISOLATED_VOICE_SPEC in specs and not proof_profile.startswith(APPLE_ISOLATED_VOICE_PROFILE_PREFIX):
            raise ValueError("The isolated Apple voice selector requires its private profile")
        candidate = candidate or {}
        candidate_values = {
            "candidate_base": "",
            "candidate_tree": "",
            "candidate_owner": "",
            "candidate_patch_sha256": "",
            "candidate_patch_url": "",
            "candidate_expires": 0.0,
        }
        if candidate:
            try:
                from scripts.ci_candidate_artifact import validate_url
            except ModuleNotFoundError:
                from ci_candidate_artifact import validate_url
            if candidate.get("source") != source or candidate.get("session") != owner:
                raise ValueError(
                    "CI candidate identity does not match queue owner and source"
                )
            for field in ("base", "tree"):
                if not re.fullmatch(r"[0-9a-f]{40}", str(candidate.get(field, ""))):
                    raise ValueError(f"CI candidate requires a full {field} SHA")
            digest = str(candidate.get("patch_sha256", ""))
            if not re.fullmatch(r"[0-9a-f]{64}", digest):
                raise ValueError("CI candidate requires a SHA-256 patch digest")
            url = validate_url(str(candidate.get("patch_url", "")))
            expires_value = datetime.fromisoformat(
                str(candidate.get("artifact_expires_at", ""))
            )
            if expires_value.tzinfo is None:
                raise ValueError("CI candidate artifact expiry must include a timezone")
            expires = expires_value.timestamp()
            if expires <= time.time():
                raise ValueError("CI candidate artifact is expired")
            candidate_values = {
                "candidate_base": candidate["base"],
                "candidate_tree": candidate["tree"],
                "candidate_owner": candidate["session"],
                "candidate_patch_sha256": digest,
                "candidate_patch_url": url,
                "candidate_expires": expires,
            }
        if case_title and (
            mode != "e2e"
            or len(specs) != 1
            or (specs[0], case_title) not in APPROVED_RECOVERY_CASES
        ):
            raise ValueError(
                "Case filter requires the exact recovery spec and approved test title"
            )
        if mode == "rust-native-dev":
            try:
                from scripts.ci_native_dev import validate_request
            except ModuleNotFoundError:
                from ci_native_dev import validate_request
            validate_request(
                specs,
                preparation=preparation,
                runtime_seed=runtime_seed_job,
                capacity=capacity_configuration,
                case_title=case_title,
                proof_profile=proof_profile,
            )
        if mode == "rust-wasm" and specs != ["rust-wasm"]:
            raise ValueError(
                "Rust WASM compilation requires its exact unprepared target"
            )
        if mode == "sdk-lockfiles" and specs != ["sdk-lockfiles"]:
            raise ValueError(
                "SDK lock preparation requires its exact unprepared target"
            )
        if mode == "sdk-conformance" and specs != ["sdk-conformance"]:
            raise ValueError("SDK conformance requires its exact unprepared target")
        if mode == "rust-check":
            specs = _validate_rust_check(
                specs, preparation, runtime_seed_job, capacity_configuration, case_title
            )
        if mode in APPLE_MODES:
            specs = _validate_apple(
                mode, specs, preparation, runtime_seed_job, capacity_configuration, case_title
            )
        if mode == "pytest":
            try:
                from scripts.ci_pytest_targets import validate_pytest_targets
            except ModuleNotFoundError:
                from ci_pytest_targets import validate_pytest_targets
            specs = validate_pytest_targets(specs)
        specs = list(specs) if mode == "pytest" else sorted(set(specs))
        if mode in ("component", "e2e") and len(specs) > 1:
            raise ValueError("Each browser job must contain exactly one spec")
        if mode == "visual-smoke":
            try:
                from scripts.ci_visual_smoke import validate_targets
            except ModuleNotFoundError:
                from ci_visual_smoke import validate_targets
            validate_targets(specs)
        if mode == "rust-wasm":
            if (
                specs != ["rust-wasm"]
                or preparation
                or runtime_seed_job
                or capacity_configuration
                or case_title
            ):
                raise ValueError(
                    "Rust WASM compilation requires its exact unprepared target"
                )
        if mode == "sdk-lockfiles":
            if (
                specs != ["sdk-lockfiles"]
                or preparation
                or runtime_seed_job
                or capacity_configuration
                or case_title
            ):
                raise ValueError(
                    "SDK lock preparation requires its exact unprepared target"
                )
        if mode == "sdk-conformance":
            if (
                specs != ["sdk-conformance"]
                or preparation
                or runtime_seed_job
                or capacity_configuration
            ):
                raise ValueError("SDK conformance requires its exact unprepared target")
        for spec in (
            []
            if mode
            in (
                "visual-smoke",
                "pytest",
                "sdk-conformance",
                "sdk-lockfiles",
                "rust-wasm",
                "rust-native-dev",
                "rust-check",
                "apple-core",
                "apple-build",
                "apple-unit",
                "apple-ui",
                "selfhost",
            )
            else specs
        ):
            if mode == "vitest":
                allowed = bool(
                    re.fullmatch(
                        r"frontend/(?:packages/ui|apps/web_app)/src/[A-Za-z0-9_./-]+\.test\.tsx?",
                        spec,
                    )
                    or re.fullmatch(
                        r"frontend/packages/openmates-cli/tests/[A-Za-z0-9_./-]+\.test\.ts",
                        spec,
                    )
                )
            else:
                allowed = bool(re.fullmatch(r"[A-Za-z0-9_./-]+\.spec\.ts", spec))
            if not allowed or ".." in spec or spec.startswith("/"):
                raise ValueError("Invalid spec path")
        if mode in ("component", "e2e", "artifact") and not specs:
            raise ValueError("Browser requests require explicit specs")
        if mode == "backend-probe" and specs != ["cli-recovery-discovery.spec.ts"]:
            raise ValueError(
                "Backend probe requires the exact recovery fixture selector"
            )
        if mode == "selfhost" and specs != ["selfhost-smoke.spec.ts"]:
            try:
                from scripts.ci_selfhost_contract import validate_targets
            except ModuleNotFoundError:
                from ci_selfhost_contract import validate_targets
            validate_targets(specs)
        if mode == "e2e":
            try:
                from scripts.ci_coverage import validate_runtime_batch
            except ModuleNotFoundError:
                from ci_coverage import validate_runtime_batch
            validate_runtime_batch(specs)
        runtime_seed = {}
        if runtime_seed_job:
            if (
                mode not in {"backend-probe", "e2e"}
                or preparation
                or not re.fullmatch(r"[0-9a-f]{64}", runtime_seed_job)
            ):
                raise ValueError(
                    "Runtime seed requires an unprepared backend-probe or E2E and an exact producer job ID"
                )
            producers = self.status(runtime_seed_job)
            if len(producers) != 1:
                raise ValueError("Runtime seed producer unavailable")
            producer = producers[0]
            if (
                producer["owner"] != owner
                or producer["mode"] != "prepare"
                or producer["state"] != "success"
                or not isinstance(producer.get("run_id"), int)
                or producer["run_id"] <= 0
                or not re.fullmatch(
                    r"[0-9a-f]{64}", producer.get("preparation_key", "")
                )
            ):
                raise ValueError(
                    "Runtime seed requires a successful same-owner preparation"
                )
            runtime_seed = {
                "producer_id": producer["id"],
                "source": producer["source"],
                "preparation_key": producer["preparation_key"],
                "producer_run_id": str(producer["run_id"]),
            }
        encoded = json.dumps(specs, separators=(",", ":"))
        stable_candidate = {
            key: value
            for key, value in candidate_values.items()
            if key not in ("candidate_patch_url", "candidate_expires")
        }
        identity = [owner, source, specs, mode, nonce, stable_candidate]
        if runtime_seed:
            identity.append({"runtime_seed": runtime_seed})
        if specs == ["storage-capacity-target.spec.ts"] and not capacity_configuration:
            raise ValueError(
                "Target capacity requires source-bound calibration configuration"
            )
        if capacity_configuration:
            try:
                from scripts.ci_capacity_config import (
                    validate_configuration,
                    TARGET_SPEC,
                )
            except ModuleNotFoundError:
                from ci_capacity_config import validate_configuration, TARGET_SPEC
            if (
                mode != "e2e"
                or len(specs) != 1
                or specs[0]
                not in {
                    TARGET_SPEC,
                    "storage-capacity-calibration.spec.ts",
                    "storage-capacity-replay.spec.ts",
                }
            ):
                raise ValueError(
                    "Capacity configuration requires dedicated capacity E2E"
                )
            validate_configuration(
                capacity_configuration, source=source, target=specs == [TARGET_SPEC]
            )
            identity.append(capacity_configuration)
        preparation = preparation or {}
        if preparation:
            if (
                mode not in ("prepare", "e2e", "visual-smoke")
                or not re.fullmatch(r"[0-9a-f]{64}", preparation.get("key", ""))
                or not re.fullmatch(
                    r"[0-9a-f]{40}", preparation.get("harness_commit", "")
                )
            ):
                raise ValueError("Invalid preparation identity")
            identity.append(preparation)
        if proof_profile:
            identity.append(proof_profile)
        if case_title:
            identity.append({"case_title": case_title})
        if web_rust_core:
            identity.append({"web_rust_core": True})
        if force_e2b:
            identity.append({"force_e2b": True})
        if data_layer_rust:
            identity.append({"data_layer": "rust"})
        key = hashlib.sha256(json.dumps(identity).encode()).hexdigest()
        now = time.time()
        with self.connect() as db:
            if (
                mode == "prepare"
                and preparation
                and os.environ.get("OPENMATES_CI_REUSE_PREPARATION", "1") != "0"
            ):
                # One transaction owns lookup and creation across submitters.
                # Attempt identity belongs to consumers, not reusable builds.
                db.execute("BEGIN IMMEDIATE")
                matches = db.execute(
                    "SELECT * FROM jobs WHERE mode='prepare' AND owner=? AND source=? AND preparation_key=? AND preparation_harness_commit=? AND prepare_cli=? AND prepare_upload=? AND candidate_base=? AND candidate_tree=? AND candidate_owner=? AND candidate_patch_sha256=? AND state NOT IN ('failure','cancelled') ORDER BY (state='success') DESC,created DESC,id",
                    (
                        owner,
                        source,
                        preparation["key"],
                        preparation["harness_commit"],
                        bool(preparation.get("cli")),
                        bool(preparation.get("upload")),
                        candidate_values["candidate_base"],
                        candidate_values["candidate_tree"],
                        candidate_values["candidate_owner"],
                        candidate_values["candidate_patch_sha256"],
                    ),
                ).fetchall()
                for row in matches:
                    producer = dict(row)
                    reusable = (
                        producer["state"] == "queued" or producer["state"] in ACTIVE
                    )
                    if producer["state"] == "success" and producer["run_id"]:
                        try:
                            from scripts.ci_preparation_transport import reusable_ticket
                        except ModuleNotFoundError:
                            from ci_preparation_transport import reusable_ticket
                        reusable = reusable_ticket(
                            self.path.parent
                            / "preparations"
                            / f"{producer['id']}.json",
                            producer,
                            now=datetime.fromtimestamp(now, timezone.utc),
                        )
                    if not reusable:
                        continue
                    if (
                        candidate
                        and producer["state"] == "queued"
                        and producer["sent"] is None
                    ):
                        db.execute(
                            "UPDATE jobs SET candidate_patch_url=?,candidate_expires=? WHERE id=?",
                            (
                                candidate_values["candidate_patch_url"],
                                candidate_values["candidate_expires"],
                                producer["id"],
                            ),
                        )
                    return dict(
                        db.execute(
                            "SELECT * FROM jobs WHERE id=?", (producer["id"],)
                        ).fetchone()
                    )
                # Failed/expired preparation needs a new object namespace even
                # when the caller repeats the same attempt nonce. Never mutate
                # terminal history or re-send an uncertain dispatch.
                if db.execute("SELECT 1 FROM jobs WHERE id=?", (key,)).fetchone():
                    key = hashlib.sha256(
                        f"{key}:{uuid.uuid4().hex}".encode()
                    ).hexdigest()
            db.execute(
                "INSERT OR IGNORE INTO jobs(id,owner,source,specs,mode,token,state,created,updated,proof_profile,candidate_base,candidate_tree,candidate_owner,candidate_patch_sha256,candidate_patch_url,candidate_expires,case_title) VALUES(?,?,?,?,?,?,?, ?,?,?,?,?,?,?,?,?,?)",
                (
                    key,
                    owner,
                    source,
                    encoded,
                    mode,
                    "ci-" + uuid.uuid4().hex,
                    "queued",
                    now,
                    now,
                    proof_profile,
                    candidate_values["candidate_base"],
                    candidate_values["candidate_tree"],
                    candidate_values["candidate_owner"],
                    candidate_values["candidate_patch_sha256"],
                    candidate_values["candidate_patch_url"],
                    candidate_values["candidate_expires"],
                    case_title,
                ),
            )
            if preparation:
                db.execute(
                    "UPDATE jobs SET preparation_id=?,preparation_key=?,preparation_harness_commit=?,prepare_cli=?,prepare_upload=? WHERE id=? AND state='queued'",
                    (
                        preparation.get("id", ""),
                        preparation["key"],
                        preparation["harness_commit"],
                        bool(preparation.get("cli")),
                        bool(preparation.get("upload")),
                        key,
                    ),
                )
            if candidate:
                db.execute(
                    "UPDATE jobs SET candidate_patch_url=?,candidate_expires=? WHERE id=? AND state='queued'",
                    (
                        candidate_values["candidate_patch_url"],
                        candidate_values["candidate_expires"],
                        key,
                    ),
                )
            if web_rust_core:
                db.execute(
                    "UPDATE jobs SET web_rust_core=1 WHERE id=? AND state='queued'",
                    (key,),
                )
            if force_e2b:
                db.execute(
                    "UPDATE jobs SET force_e2b=1 WHERE id=? AND state='queued'",
                    (key,),
                )
            if data_layer_rust:
                db.execute(
                    "UPDATE jobs SET data_layer_rust=1 WHERE id=? AND state='queued'",
                    (key,),
                )
            if runtime_seed:
                db.execute(
                    "UPDATE jobs SET runtime_seed=? WHERE id=? AND state='queued'",
                    (json.dumps(runtime_seed, separators=(",", ":")), key),
                )
            if capacity_configuration:
                db.execute(
                    "UPDATE jobs SET capacity_configuration=? WHERE id=? AND state='queued'",
                    (json.dumps(capacity_configuration, separators=(",", ":")), key),
                )
            return dict(db.execute("SELECT * FROM jobs WHERE id=?", (key,)).fetchone())

    def supersede_pending(self, job: dict) -> int:
        """Replace only this owner's matching undispatched scope, never running work."""
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            replaced = db.execute(
                "UPDATE jobs SET state='cancelled',phase='superseded before dispatch',updated=?,error='Replaced by a newer candidate for the same owner and check' WHERE owner=? AND source<>? AND specs=? AND mode=? AND proof_profile=? AND case_title=? AND web_rust_core=? AND state='queued' AND sent IS NULL",
                (
                    time.time(),
                    job["owner"],
                    job["source"],
                    job["specs"],
                    job["mode"],
                    job["proof_profile"],
                    job["case_title"],
                    job["web_rust_core"],
                ),
            ).rowcount
            # A producer may be between creation and child attachment in another
            # submission. Do not infer that it is unused and cancel shared work.
            return replaced

    def status(self, key=None):
        with self.connect() as db:
            rows = db.execute(
                "SELECT * FROM jobs"
                + (" WHERE id=?" if key else " ORDER BY created DESC LIMIT 100"),
                (key,) if key else (),
            ).fetchall()
            result = []
            for row in rows:
                end = row["sent"] or (
                    row["updated"] if row["state"] in TERMINAL else time.time()
                )
                ready = row["ready_at"] or (
                    end if row["preparation_id"] else row["created"]
                )
                result.append(
                    {
                        **dict(row),
                        "queue_seconds": round(max(0, end - ready), 1),
                        "preparation_wait_seconds": round(
                            max(0, ready - row["created"]), 1
                        )
                        if row["preparation_id"]
                        else 0,
                    }
                )
            return result

    def metadata(self, db, key, default="0"):
        row = db.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
        return row[0] if row else default

    def set_meta(self, db, key, value):
        db.execute(
            "INSERT INTO meta VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (key, str(value)),
        )

    def cancel_owner(self, owner: str, reason: str) -> dict:
        """Cancel one owner's undispatched jobs; other owners and running jobs are untouched."""
        if not owner or not reason.strip():
            raise ValueError("An owner and an explicit reason are required")
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            cursor = db.execute(
                "UPDATE jobs SET state='cancelled',phase='cancelled by operator',updated=?,error=? WHERE owner=? AND state='queued' AND sent IS NULL",
                (time.time(), reason.strip(), owner),
            )
            running = db.execute(
                "SELECT id, run_id FROM jobs WHERE owner=? AND state NOT IN ('queued','success','failure','cancelled')",
                (owner,),
            ).fetchall()
            return {
                "owner": owner,
                "cancelled_queued": cursor.rowcount,
                "active": [dict(row) for row in running],
            }

    def release_attention(self, github, key: str, reason: str) -> dict:
        """Release one attention job only if GitHub has no run carrying its token."""
        if not reason.strip():
            raise ValueError("An explicit reason is required")
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            job = db.execute("SELECT * FROM jobs WHERE id=?", (key,)).fetchone()
            if not job or job["state"] != "attention":
                raise ValueError("Only a job in attention can be released")
            if job["run_id"]:
                raise ValueError("Job has a recorded run; reconcile it instead")
            matches = [
                run
                for run in github.runs()
                if job["token"] in run.get("display_title", "")
            ]
            if matches:
                raise ValueError(
                    "A remote run exists for this job; the tick will adopt it"
                )
            db.execute(
                "UPDATE jobs SET state='failure',updated=?,error=? WHERE id=?",
                (time.time(), f"{RELEASED_ERROR}: {reason.strip()}", key),
            )
            return {"id": key, "state": "failure", "reason": reason.strip()}

    def prioritize(self, key: str, owner: str, reason: str):
        """Admit one owned prerequisite ahead of bulk work without adding slots."""
        if not reason.strip():
            raise ValueError("An explicit prerequisite reason is required")
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            job = db.execute("SELECT * FROM jobs WHERE id=?", (key,)).fetchone()
            if not job or job["owner"] != owner or job["state"] != "queued":
                raise ValueError("Only an owned queued request can be prioritized")
            previous = self.metadata(db, "prerequisite_request", "")
            active = db.execute(
                "SELECT state FROM jobs WHERE id=?", (previous,)
            ).fetchone()
            if previous != key and active and active["state"] not in TERMINAL:
                raise ValueError("Another prerequisite is still pending")
            self.set_meta(db, "prerequisite_request", key)
            self.set_meta(db, "prerequisite_reason", reason.strip())
            return {"id": key, "reason": reason.strip(), "max_active": self.max_active}

    def result(self, github, key, root, fetch):
        """Use the same serialized rate budget for evidence and dispatch traffic."""
        with self.path.with_suffix(".lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            jobs = self.status(key)
            if not jobs:
                raise ValueError("Unknown CI request")
            receipt = root / "test-results/ci-runs" / key / "receipt.json"
            if receipt.is_file():
                # The reader upgrades and validates cached evidence locally.
                # Do not bypass new receipt invariants or spend network budget.
                return fetch(github, jobs[0], root)
            with self.connect() as db:
                now = time.time()
                if now < float(self.metadata(db, "network_retry_at")):
                    raise RuntimeError(
                        "GitHub backoff active; use cached status/health"
                    )
                try:
                    budget = github.budget()
                    if int(budget["remaining"]) < RATE_RESERVE + 5:
                        raise GitHubError(
                            "GitHub request reserve reached", int(budget["reset"]) + 1
                        )
                    return fetch(github, jobs[0], root)
                except GitHubError as exc:
                    self.set_meta(db, "network_retry_at", exc.retry_at)
                    self.set_meta(db, "next_poll", exc.retry_at)
                    self.set_meta(db, "last_error", str(exc))
                    db.commit()
                    raise

    def daily_cap(self, now: float) -> int:
        """Hosted slots the daily batch may hold at `now` (larger overnight)."""
        hour = datetime.fromtimestamp(now, timezone.utc).hour
        if hour in DAILY_NIGHT_HOURS_UTC:
            return max(self.daily_max_active, self.daily_night_max_active)
        return self.daily_max_active

    def overflow_to_e2b(
        self, db, github, pending, now, owners, priority, last_owner, every_mode=False
    ) -> set[str]:
        """Start single-use E2B runners and return the admitted jobs.

        Forced jobs (--runner e2b) always try E2B. Automatic overflow covers only
        component/pytest/e2e jobs (ci_e2b_runner.OVERFLOW_MODES) of non-daily owners
        that are ready (preparation done) and could run hosted; capacity
        is governed by ci_e2b_runner.available(). Nothing runs on the dev server;
        a refused start leaves the job queued for GitHub.
        """
        automatic = e2b_module().overflow_enabled()
        candidates = [
            job
            for job in pending
            if runner_class(job) == "hosted"
            and (
                (every_mode and job["mode"] not in APPLE_MODES | GITHUB_HOSTED_MODES)
                or job.get("force_e2b")
                or (
                    automatic
                    and job["mode"] in e2b_module().OVERFLOW_MODES
                    and job["owner"] != DAILY_OWNER
                )
            )
        ]
        candidates.sort(
            key=lambda item: (
                not item.get("force_e2b"),
                item["id"] != priority,
                owners.get(item["owner"], 0),
                item["owner"] == last_owner,
                item["created"],
                item["id"],
            )
        )
        if not candidates or not hasattr(github, "supports_runner_label"):
            return set()
        if not github.supports_runner_label():
            return set()
        e2b = e2b_module()
        admitted = set()
        for job in candidates:
            if not e2b.available():
                break
            registration = e2b.start(
                github.repo,
                job["token"],
                e2b_timeout_minutes(job),
                Path(__file__).resolve().parents[1],
                mode=job["mode"],
                specs=json.loads(job["specs"]),
                owner=str(job["owner"]),
                source=str(job["source"]),
            )
            if registration is None:
                break
            dispatch_job = {**job, "e2b_runner": json.dumps(registration)}
            db.execute(
                "UPDATE jobs SET e2b_runner=?,state='dispatching',phase='E2B runner',sent=?,updated=? WHERE id=?",
                (dispatch_job["e2b_runner"], now, now, job["id"]),
            )
            db.commit()
            try:
                if hasattr(github, "prepare_dispatch"):
                    dispatch_job = github.prepare_dispatch(dispatch_job)
                github.dispatch(dispatch_job)
            except (
                GitHubError,
                RuntimeError,
                ValueError,
                OSError,
                subprocess.TimeoutExpired,
            ):
                if hasattr(github, "delete_runner"):
                    github.delete_runner(registration["runner_id"])
                raise
            db.execute(
                "UPDATE jobs SET state='submitted',updated=? WHERE id=?",
                (now, job["id"]),
            )
            db.commit()
            admitted.add(job["id"])
            owners[job["owner"]] = owners.get(job["owner"], 0) + 1
            time.sleep(1)
        return admitted

    def hold_for_shared_apple_build(self, db, github, job, now, seen) -> bool:
        """True while this queued Apple test job waits for its round's shared build products.

        A consumer is an apple-unit/apple-ui job of the producer's owner, source and tree.
        It is dispatched with the producer's run id once that run published its products;
        when the producer fails to publish (build error, cancel, timeout) it builds itself.
        `seen` caches artifact lookups per producer run within one tick.
        """
        role = job.get("apple_producer") or ""
        if role in ("self", "solo") or job.get("prepared_run_id"):
            return False
        if role:
            producer = db.execute("SELECT * FROM jobs WHERE id=?", (role,)).fetchone()
        else:
            producer = db.execute(
                "SELECT * FROM jobs WHERE owner=? AND source=? AND candidate_tree=? AND apple_producer='self' AND proof_profile='' AND id<>? AND created>=? ORDER BY created DESC LIMIT 1",
                (job["owner"], job["source"], job["candidate_tree"], job["id"], now - APPLE_SHARE_WAIT_SECONDS),
            ).fetchone()
            if producer is None:
                return False
            db.execute("UPDATE jobs SET apple_producer=? WHERE id=?", (producer["id"], job["id"]))
            job["apple_producer"] = producer["id"]

        def build_here(reason):
            db.execute(
                "UPDATE jobs SET apple_producer='solo',phase=?,phase_updated=? WHERE id=?",
                (reason, now, job["id"]),
            )
            job["apple_producer"] = "solo"
            return False

        if producer is None:
            return build_here("shared Apple build unavailable; building itself")
        run_id = producer["run_id"]
        if run_id and producer["phase"] != "GitHub runner queue" and hasattr(github, "has_artifact"):
            if run_id not in seen:
                seen[run_id] = github.has_artifact(run_id, APPLE_PRODUCTS)
            if seen[run_id]:
                job["prepared_run_id"] = run_id
                db.execute(
                    "UPDATE jobs SET prepared_run_id=?,ready_at=COALESCE(ready_at,?) WHERE id=?",
                    (run_id, now, job["id"]),
                )
                return False
        if producer["state"] in TERMINAL or (
            producer["sent"] and now - producer["sent"] > APPLE_SHARE_WAIT_SECONDS
        ):
            return build_here("shared Apple build published no products; building itself")
        db.execute(
            "UPDATE jobs SET phase='waiting for the shared Apple build',phase_updated=? WHERE id=?",
            (now, job["id"]),
        )
        return True

    def tick(self, github, now=None):
        now = time.time() if now is None else now
        with self.path.with_suffix(".lock").open("a") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return
            with self.connect() as db:
                if now < float(self.metadata(db, "next_poll")):
                    return
                self.set_meta(db, "next_poll", now + POLL_SECONDS)
                jobs = [
                    dict(row)
                    for row in db.execute(
                        "SELECT * FROM jobs WHERE state NOT IN ('success','failure','cancelled') ORDER BY (id=?) DESC, created",
                        (self.metadata(db, "prerequisite_request", ""),),
                    )
                ]
                db.commit()
                if not jobs:
                    return
                try:
                    budget = github.budget()
                    if (
                        int(budget["remaining"])
                        < RATE_RESERVE
                        + MAX_OCCUPANCY_REQUESTS
                        + 2 * self.max_active
                        + 2
                    ):
                        self.set_meta(
                            db,
                            "network_retry_at",
                            max(now + POLL_SECONDS, int(budget["reset"]) + 1),
                        )
                        self.set_meta(
                            db,
                            "next_poll",
                            max(now + POLL_SECONDS, int(budget["reset"]) + 1),
                        )
                        self.set_meta(
                            db, "last_error", "GitHub request reserve reached"
                        )
                        return
                    runs = github.runs()
                    by_token = {
                        j["token"]: [
                            r for r in runs if j["token"] in r.get("display_title", "")
                        ]
                        for j in jobs
                    }
                    reservations = {}
                    for job in jobs:
                        matches = by_token[job["token"]]
                        if not matches and job["run_id"]:
                            # Long jobs can fall out of the newest 100 runs. Their
                            # persisted IDs provide bounded, unambiguous recovery.
                            run = github.run(job["run_id"])
                            if job["token"] not in run.get("display_title", ""):
                                raise ValueError(
                                    "Persisted GitHub run identity mismatch"
                                )
                            matches = [run]
                        if len(matches) > 1:
                            db.execute(
                                "UPDATE jobs SET state='attention',error='Duplicate remote dispatch requires reconciliation' WHERE id=?",
                                (job["id"],),
                            )
                            reservations[job["id"]] = max(
                                1,
                                sum(
                                    run.get("status") != "completed" for run in matches
                                ),
                            )
                            continue
                        if matches and dropped_before_start(github, job, matches[0]):
                            # GitHub cancelled every macOS job before a runner took it: no test
                            # ran, so queue it again with a fresh token and its original place
                            # (created time and any prerequisite priority are kept).
                            db.execute(
                                "UPDATE jobs SET state='queued',token=?,run_id=NULL,url=NULL,sent=NULL,"
                                "mac_drops=mac_drops+1,phase='GitHub dropped the Mac job before it started; queued again',"
                                "updated=?,error=NULL WHERE id=?",
                                ("ci-" + uuid.uuid4().hex, now, job["id"]),
                            )
                            continue
                        if matches:
                            run = matches[0]
                            state = (
                                "running"
                                if run["status"] != "completed"
                                else (
                                    "success"
                                    if run["conclusion"] == "success"
                                    else "cancelled"
                                    if run["conclusion"] == "cancelled"
                                    else "failure"
                                )
                            )
                            db.execute(
                                "UPDATE jobs SET state=?,run_id=?,url=?,updated=?,error=NULL WHERE id=?",
                                (state, run["id"], run["html_url"], now, job["id"]),
                            )
                            if state == "running":
                                reservations[job["id"]] = 1
                            phase = state
                            if state == "running":
                                if run["status"] in (
                                    "queued",
                                    "requested",
                                    "waiting",
                                    "pending",
                                ):
                                    phase = "GitHub runner queue"
                                elif (
                                    hasattr(github, "phase")
                                    and now - job.get("phase_updated", 0) >= 60
                                ):
                                    phase = github.phase(run["id"])
                                else:
                                    phase = (
                                        job.get("phase")
                                        or "GitHub execution (phase pending refresh)"
                                    )
                            if (
                                phase != job.get("phase")
                                or now - job.get("phase_updated", 0) >= 60
                            ):
                                db.execute(
                                    "UPDATE jobs SET phase=?,phase_updated=? WHERE id=?",
                                    (phase, now, job["id"]),
                                )
                        elif (
                            job["state"] == "attention"
                            and not job["run_id"]
                            and job["sent"]
                            and now - job["sent"] > ATTENTION_RELEASE_SECONDS
                        ):
                            # Remote reconciliation found no run for this token
                            # well past the visibility window: release the slot.
                            db.execute(
                                "UPDATE jobs SET state='failure',updated=?,error=? WHERE id=?",
                                (now, RELEASED_ERROR, job["id"]),
                            )
                        elif job["state"] in ACTIVE:
                            reservations[job["id"]] = 1
                            if job["sent"] and now - job["sent"] > UNCERTAIN_SECONDS:
                                db.execute(
                                    "UPDATE jobs SET state='attention',error='Dispatch not visible; do not resubmit without remote reconciliation' WHERE id=?",
                                    (job["id"],),
                                )
                    db.commit()
                    # Refresh after reconciliation: a completed producer can release
                    # consumers in this tick, without counting blocked consumers as slots.
                    current = [
                        dict(row)
                        for row in db.execute(
                            "SELECT * FROM jobs WHERE state NOT IN ('success','failure','cancelled') ORDER BY created,id"
                        )
                    ]
                    pending = []
                    artifacts_seen = {}
                    for job in current:
                        if job["state"] != "queued":
                            continue
                        if (
                            job.get("candidate_expires")
                            and float(job["candidate_expires"]) <= now
                        ):
                            db.execute(
                                "UPDATE jobs SET state='failure',updated=?,error='Candidate artifact expired before dispatch; publish again' WHERE id=?",
                                (now, job["id"]),
                            )
                            continue
                        if job["preparation_id"]:
                            producer = db.execute(
                                "SELECT * FROM jobs WHERE id=?",
                                (job["preparation_id"],),
                            ).fetchone()
                            if not producer or producer["state"] in (
                                "failure",
                                "cancelled",
                            ):
                                db.execute(
                                    "UPDATE jobs SET state='failure',phase='preparation failed',updated=?,error='Required preparation did not succeed; no test coverage credited' WHERE id=?",
                                    (now, job["id"]),
                                )
                                continue
                            if producer["state"] != "success" or not producer["run_id"]:
                                db.execute(
                                    "UPDATE jobs SET phase='waiting for preparation',phase_updated=? WHERE id=?",
                                    (now, job["id"]),
                                )
                                continue
                            job["prepared_run_id"] = producer["run_id"]
                            db.execute(
                                "UPDATE jobs SET prepared_run_id=?,ready_at=COALESCE(ready_at,?) WHERE id=?",
                                (producer["run_id"], now, job["id"]),
                            )
                        if (
                            job["mode"] in APPLE_SHARE_MODES
                            and not job["proof_profile"]
                            and self.hold_for_shared_apple_build(db, github, job, now, artifacts_seen)
                        ):
                            continue
                        if (
                            job["mode"] in APPLE_BUILD_MODES
                            and not job["proof_profile"]
                            and not job.get("apple_producer")
                            and not job.get("prepared_run_id")
                            and now - float(job["created"]) < APPLE_ROUND_WINDOW_SECONDS
                            and _apple_shared_build_enabled(job["owner"])
                        ):
                            db.execute(
                                "UPDATE jobs SET phase='collecting the Apple round',phase_updated=? WHERE id=?",
                                (now, job["id"]),
                            )
                            continue
                        pending.append(job)
                    db.commit()
                    if any(job["mode"] in {"component", "e2e", "visual-smoke"} for job in pending):
                        if host_load_guard.gate("dispatching CI browsers"):
                            pending = [job for job in pending if job.get("force_e2b")
                                       or job["mode"] not in {"component", "e2e", "visual-smoke"}]
                    active_jobs = [job for job in current if job["id"] in reservations]
                    local = {"hosted": 0, "selfhosted": 0, "e2b": 0}
                    for job in active_jobs:
                        local[runner_class(job)] += reservations[job["id"]]
                    macos = sum(
                        reservations[job["id"]]
                        for job in active_jobs
                        if job["mode"] in APPLE_MODES and runner_class(job) == "hosted"
                    )
                    owners = {}
                    for job in active_jobs:
                        owners[job["owner"]] = owners.get(job["owner"], 0) + reservations[job["id"]]
                    priority = self.metadata(db, "prerequisite_request", "")
                    last_owner = self.metadata(db, "last_admitted_owner", "")
                    forced = [job for job in pending if job.get("force_e2b")]
                    prefer_e2b = os.environ.get("OPENMATES_CI_PREFER_E2B") == "1" and not any(
                        job["id"] == priority and job["mode"] in APPLE_MODES for job in pending
                    )
                    e2b_only = not hosted_linux_allowed()
                    linux = [job for job in pending if job["mode"] not in APPLE_MODES | GITHUB_HOSTED_MODES
                             and runner_class(job) == "hosted"]
                    e2b_first = linux if e2b_only else (pending if prefer_e2b else forced)
                    if e2b_first:
                        admitted = self.overflow_to_e2b(db, github, e2b_first, now, owners, priority, last_owner,
                                                        every_mode=e2b_only)
                        pending = [job for job in pending if not job.get("force_e2b") and job["id"] not in admitted]
                    if (e2b_only and hasattr(e2b_module(), "reap_orphans")
                            and now - float(self.metadata(db, "e2b_reaped_at", "0") or 0) >= 300):
                        self.set_meta(db, "e2b_reaped_at", str(now))
                        finished = {
                            e2b_module().job_label(row["token"])
                            for row in db.execute(
                                "SELECT token FROM jobs WHERE e2b_runner<>'' AND state IN ('success','failure','cancelled') AND updated>?",
                                (now - 86400,),
                            )
                        }
                        if finished:
                            try:
                                e2b_module().reap_orphans(finished)
                            except Exception:  # noqa: BLE001 - housekeeping never blocks admission
                                pass
                    if e2b_only:
                        # Owner rule, 23 Dec 2026: GitHub runs only Apple jobs. A Linux job without an E2B
                        # runner waits and says so; it never falls back to a GitHub-hosted Linux runner.
                        for job in pending:
                            if (job["mode"] not in APPLE_MODES | GITHUB_HOSTED_MODES and runner_class(job) == "hosted"
                                    and job.get("phase") != E2B_WAIT_PHASE):
                                db.execute("UPDATE jobs SET phase=?,phase_updated=? WHERE id=?",
                                           (E2B_WAIT_PHASE, now, job["id"]))
                        pending = [job for job in pending
                                   if job["mode"] in APPLE_MODES | GITHUB_HOSTED_MODES or runner_class(job) != "hosted"]
                    # The shared snapshot avoids polling once per caller.
                    # A failed or stale discovery never grants new slots.
                    snapshot = json.loads(self.metadata(db, "account_occupancy", "{}"))
                    if pending and (
                        not snapshot
                        or now - snapshot.get("at", 0) >= OCCUPANCY_CACHE_SECONDS
                    ):
                        if not hasattr(github, "account_occupancy"):
                            # Only deterministic fixture transports omit discovery.
                            external = {"hosted": 0, "selfhosted": 0}
                        else:
                            external = github.account_occupancy(
                                {job["token"] for job in active_jobs}
                            )
                        if any(
                            not isinstance(external.get(kind), int)
                            or external[kind] < 0
                            for kind in ("hosted", "selfhosted")
                        ):
                            raise ValueError("Invalid owner-wide CI occupancy")
                        snapshot = {"at": now, **external}
                        self.set_meta(db, "account_occupancy", json.dumps(snapshot))
                    # With nothing ready to admit, only reconcile existing jobs.
                    # The next admission always refreshes absent/stale occupancy.
                    external = {kind: snapshot.get(kind, 0) for kind in local}
                    external_macos = int(snapshot.get("macos", 0) or 0)
                    # GitHub runs at most max_macos macOS jobs; the rest wait in
                    # GitHub's queue and hold no Linux slot. Charging them to hosted
                    # capacity starved every Linux job while a macOS backlog waited
                    # (22 Dec: 39 queued macOS jobs held all Linux CI for 80 min).
                    waiting_macos = min(external_macos, max(0, macos + external_macos - self.max_macos))
                    external["hosted"] = max(0, external["hosted"] - waiting_macos)
                    macos += external_macos
                    daily_hosted = sum(
                        reservations[job["id"]]
                        for job in active_jobs
                        if job["owner"] == DAILY_OWNER
                        and runner_class(job) == "hosted"
                    )
                    # One writer owns capacity and owner fairness across all callers.
                    while pending:
                        eligible = [
                            job
                            for job in pending
                            if local[runner_class(job)] + external[runner_class(job)]
                            < (
                                self.max_selfhosted
                                if runner_class(job) == "selfhosted"
                                else self.max_active
                            )
                            # GitHub runs at most max_macos macOS jobs; more would only queue there.
                            and not (
                                job["mode"] in APPLE_MODES
                                and runner_class(job) == "hosted"
                                and macos >= self.max_macos
                            )
                            # The daily batch is capped even when slots are idle.
                            and not (
                                job["owner"] == DAILY_OWNER
                                and runner_class(job) == "hosted"
                                and daily_hosted >= self.daily_cap(now)
                            )
                        ]
                        if not eligible:
                            break
                        # The lightweight reservation is lent when no quick job
                        # is ready; a newly ready quick job receives the next slot.
                        job = min(
                            eligible,
                            key=lambda item: (
                                item["id"] != priority,
                                runner_class(item) == "hosted"
                                and item["mode"] not in LIGHTWEIGHT_MODES,
                                owners.get(item["owner"], 0),
                                item["owner"] == last_owner,
                                item["created"],
                                item["id"],
                            ),
                        )
                        pending.remove(job)
                        if (
                            job["mode"] in APPLE_BUILD_MODES
                            and not job["proof_profile"]
                            and not job.get("apple_producer")
                            and not job.get("e2b_runner")
                        ):
                            siblings = [
                                other
                                for other in pending
                                if other["owner"] == job["owner"]
                                and other["source"] == job["source"]
                                and other["candidate_tree"] == job["candidate_tree"]
                                and other["mode"] in APPLE_SHARE_MODES
                                and not other["proof_profile"]
                                and not other.get("apple_producer")
                                and not other.get("prepared_run_id")
                            ]
                            if not _apple_shared_build_enabled(job["owner"]):
                                siblings = []
                            job["apple_producer"] = "self" if siblings else "solo"
                            db.execute(
                                "UPDATE jobs SET apple_producer=? WHERE id=?",
                                (job["apple_producer"], job["id"]),
                            )
                            for other in siblings:
                                # They test this job's products once it published them.
                                pending.remove(other)
                        dispatch_job = job
                        if hasattr(github, "prepare_dispatch"):
                            try:
                                dispatch_job = github.prepare_dispatch(job)
                            except (
                                RuntimeError,
                                ValueError,
                                OSError,
                                subprocess.TimeoutExpired,
                            ):
                                # No GitHub request has happened. Do not retain
                                # an uncertain slot or log capability-bearing errors.
                                db.execute(
                                    "UPDATE jobs SET state='failure',phase='private transport setup failed',updated=?,error='Private preparation transport could not be prepared; no GitHub dispatch occurred' WHERE id=?",
                                    (now, job["id"]),
                                )
                                db.commit()
                                continue
                        db.execute(
                            "UPDATE jobs SET state='dispatching',phase='GitHub dispatch',sent=?,updated=? WHERE id=?",
                            (now, now, job["id"]),
                        )
                        db.commit()
                        if github.dispatch(dispatch_job) is False:
                            db.execute(
                                "UPDATE jobs SET state='queued',phase='waiting for shared Apple CI',sent=NULL,updated=? WHERE id=?",
                                (now, job["id"]),
                            )
                            db.commit()
                            pending = [item for item in pending if item["mode"] not in APPLE_MODES]
                            continue
                        db.execute(
                            "UPDATE jobs SET state='submitted',updated=? WHERE id=?",
                            (now, job["id"]),
                        )
                        db.commit()
                        local[runner_class(job)] += 1
                        if job["mode"] in APPLE_MODES and runner_class(job) == "hosted":
                            macos += 1
                        owners[job["owner"]] = owners.get(job["owner"], 0) + 1
                        if job["owner"] == DAILY_OWNER and runner_class(job) == "hosted":
                            daily_hosted += 1
                        last_owner = job["owner"]
                        self.set_meta(db, "last_admitted_owner", last_owner)
                        # Respect GitHub's guidance to space mutating requests.
                        time.sleep(1)
                    if not prefer_e2b:
                        self.overflow_to_e2b(db, github, pending, now, owners, priority, last_owner)
                    self.set_meta(db, "last_error", "")
                    self.set_meta(
                        db,
                        "capacity",
                        json.dumps(
                            {
                                "total": self.max_active,
                                "lightweight_reserved": self.lightweight_reserve,
                                "active": local["hosted"],
                                "external": external["hosted"],
                                "selfhosted_total": self.max_selfhosted,
                                "selfhosted_active": local["selfhosted"],
                                "selfhosted_external": external["selfhosted"],
                            }
                        ),
                    )
                except (
                    GitHubError,
                    subprocess.TimeoutExpired,
                    ValueError,
                    KeyError,
                ) as exc:
                    self.set_meta(
                        db,
                        "next_poll",
                        max(now + ERROR_BACKOFF, getattr(exc, "retry_at", 0)),
                    )
                    self.set_meta(db, "last_error", str(exc))
                    self.set_meta(
                        db,
                        "network_retry_at",
                        max(now + ERROR_BACKOFF, getattr(exc, "retry_at", 0)),
                    )


def _validate_rust_check(specs, preparation, runtime_seed_job, capacity, case_title):
    """Rust check takes one cargo target and no preparation, seed or case filter."""
    try:
        from scripts.ci_rust_check import validate_specs
    except ModuleNotFoundError:
        from ci_rust_check import validate_specs
    if preparation or runtime_seed_job or capacity or case_title:
        raise ValueError("Rust check accepts only its cargo target")
    return validate_specs(specs)


def _validate_apple(mode, specs, preparation, runtime_seed_job, capacity, case_title):
    """Apple lanes take only their own targets and no preparation, seed or case filter."""
    try:
        from scripts.ci_apple import validate_specs
    except ModuleNotFoundError:
        from ci_apple import validate_specs
    if preparation or runtime_seed_job or capacity or case_title:
        raise ValueError("Apple lanes accept only their own targets")
    return validate_specs(mode, specs)


def enqueue_submission(
    queue: Queue,
    owner: str,
    source: str,
    specs: list[str],
    mode: str,
    nonce: str = "",
    proof_profile: str = "",
    candidate: dict | None = None,
    *,
    source_root: Path | None = None,
    supersede: bool = False,
    prepared_builds: bool = False,
    capacity_configuration: dict | None = None,
    case_title: str = "",
    runtime_seed_job: str = "",
    web_rust_core: bool = False,
    force_e2b: bool = False,
    data_layer_rust: bool = False,
) -> list[dict]:
    """Split E2Es and optionally attach exact private shared preparation."""
    if case_title and (
        mode != "e2e"
        or len(specs) != 1
        or (specs[0], case_title) not in APPROVED_RECOVERY_CASES
    ):
        raise ValueError(
            "Case filter requires the exact recovery spec and approved test title"
        )
    if web_rust_core and mode not in WEB_RUST_CORE_MODES:
        raise ValueError("Web Rust core option requires --mode e2e or component")
    if prepared_builds and (source_root is None or mode not in ("e2e", "visual-smoke")):
        raise ValueError("Prepared builds require an E2E/visual source root")
    if runtime_seed_job and (mode not in {"backend-probe", "e2e"} or prepared_builds):
        raise ValueError(
            "Runtime seed requires --no-prepared-builds for E2E and backend-probe only"
        )
    if mode == "rust-native-dev":
        try:
            from scripts.ci_native_dev import validate_request
        except ModuleNotFoundError:
            from ci_native_dev import validate_request
        validate_request(
            specs,
            preparation=prepared_builds,
            runtime_seed=runtime_seed_job,
            capacity=capacity_configuration,
            case_title=case_title,
            proof_profile=proof_profile,
        )
    if mode == "rust-wasm" and (
        specs != ["rust-wasm"]
        or prepared_builds
        or runtime_seed_job
        or capacity_configuration
        or case_title
    ):
        raise ValueError("Rust WASM compilation requires its exact unprepared target")
    if mode == "sdk-lockfiles" and (
        specs != ["sdk-lockfiles"]
        or prepared_builds
        or runtime_seed_job
        or capacity_configuration
        or case_title
    ):
        raise ValueError("SDK lock preparation requires its exact unprepared target")
    if mode == "sdk-conformance" and specs != ["sdk-conformance"]:
        raise ValueError("SDK conformance requires its exact unprepared target")
    if mode == "rust-check":
        specs = _validate_rust_check(
            specs, prepared_builds, runtime_seed_job, capacity_configuration, case_title
        )
    if mode in APPLE_MODES:
        specs = _validate_apple(
            mode, specs, prepared_builds, runtime_seed_job, capacity_configuration, case_title
        )
    selections = list(specs) if mode == "pytest" else sorted(set(specs))
    if mode in ("component", "e2e", "selfhost") and not selections:
        raise ValueError("Browser requests require explicit specs")
    batches = (
        [[spec] for spec in selections]
        if mode in ("component", "e2e", "selfhost")
        else [selections]
    )
    preparation = None
    # Public Actions artifacts must never carry unpublished build output.
    # GitHub.dispatch issues private-bucket capabilities before any preparation.
    # Preparation failure is a hard dependency failure; never silently credit a
    # consumer that did not run as successful coverage.
    if prepared_builds:
        try:
            from scripts.ci_artifacts import preparation_key
        except ModuleNotFoundError:
            from ci_artifacts import preparation_key
        manifest = source_coverage_manifest(source, source_root)
        upload_specs = set(manifest["groups"].get("uploads", {}).get("specs", []))
        include_cli = mode == "e2e"  # Real account provisioning uses the CLI, too.
        include_upload = bool(upload_specs.intersection(selections))
        try:
            from scripts.ci_native_release import SCOPES, source_eligible
        except ModuleNotFoundError:
            from ci_native_release import SCOPES, source_eligible
        include_native_cli = (
            mode == "e2e"
            and bool(selections)
            and set(selections).issubset(SCOPES)
            and not include_upload
            and source_eligible(source_root, source)
        )
        try:
            from scripts import ci_speedups
        except ModuleNotFoundError:
            import ci_speedups
        # Decided once here and frozen in the key; dispatch re-derives it from the key.
        prepared_rust_core = (
            mode == "e2e"
            and web_rust_core
            and PREPARED_RUST_CORE in ci_speedups.enabled(owner)
        )
        preparation = {
            "key": preparation_key(
                source,
                include_cli=include_cli,
                include_upload=include_upload,
                include_native_cli=include_native_cli,
                include_web_rust_core=prepared_rust_core,
            ),
            "harness_commit": harness_commit(source_root),
            "cli": include_cli,
            "upload": include_upload,
        }
        producer = queue.enqueue(
            owner,
            source,
            [],
            "prepare",
            nonce,
            candidate=candidate,
            preparation=preparation,
            web_rust_core=prepared_rust_core,
        )
        preparation = {**preparation, "id": producer["id"]}
    jobs = [
        queue.enqueue(
            owner,
            source,
            batch,
            mode,
            nonce,
            proof_profile,
            candidate,
            preparation,
            capacity_configuration,
            case_title,
            runtime_seed_job,
            web_rust_core,
            force_e2b,
            data_layer_rust,
        )
        for batch in batches
    ]
    if supersede:
        for job in jobs:
            queue.supersede_pending(job)
    return jobs


def rust_check_failures(row: dict, limit: int = 12) -> list[str]:
    """Summarize failing rust-check steps and their first failure lines."""
    report = row.get("report")
    if not isinstance(report, dict) or report.get("runtime_profile") != "rust-check":
        return []
    lines = []
    for item in report.get("results", []):
        verdict = "passed" if item.get("exit_code") == 0 else f"FAILED ({item.get('exit_code')})"
        lines.append(f"{item.get('suite')}: {verdict} in {item.get('seconds')}s")
        if item.get("exit_code") != 0:
            lines += [f"| {text}" for text in item.get("failures", [])[:limit]]
    if report.get("error"):
        lines.append(f"error: {str(report['error'])[:300]}")
    return lines


def print_receipt(value, *, as_json=False):
    """Keep machine receipts available without flooding ordinary agent calls."""
    if as_json:

        def redact(item):
            if isinstance(item, dict):
                return {
                    key: (
                        "<redacted>"
                        if key == "candidate_patch_url" and child
                        else redact(child)
                    )
                    for key, child in item.items()
                }
            if isinstance(item, list):
                return [redact(child) for child in item]
            return item

        print(json.dumps(redact(value)))
        return
    rows = value if isinstance(value, list) else [value]
    for row in rows:
        if not isinstance(row, dict):
            print(str(row))
            continue
        identity = row.get("id", row.get("request_id", "CI"))
        state = row.get("state", row.get("conclusion", row.get("status", "recorded")))
        print(f"{identity}: {state}")
        for key in (
            "phase",
            "phase_updated",
            "queue_seconds",
            "preparation_wait_seconds",
            "web_rust_core",
            "preparation_id",
            "prepared_run_id",
            "source_commit",
            "source",
            "run_id",
            "url",
            "run_url",
            "artifact_url",
            "reason",
            "error",
            "receipt_path",
            "result_command",
            "directory",
            "ci_evidence",
            "ci_evidence_command",
            # Receipts saved before the ci_evidence rename.
            "codex_evidence",
            "codex_evidence_command",
        ):
            if row.get(key):
                print(f"  {key}: {str(row[key])[:500]}")
        for line in rust_check_failures(row):
            print(f"  {line}")
        if not any(
            key in row for key in ("id", "request_id", "state", "status", "conclusion")
        ):
            for key, item in row.items():
                if key not in ("reason", "error"):
                    print(f"  {key}: {str(item)[:200]}")


def print_set_summary(keys, states, receipts, *, as_json=False):
    """One report for a waited set: a line per job, receipts of the finished ones."""
    if as_json:
        print(json.dumps(receipts, indent=2, default=str))
        return
    counts = {}
    for state in states:
        counts[state] = counts.get(state, 0) + 1
    print("CI set: " + ", ".join(f"{count} {state}" for state, count in sorted(counts.items())))
    for key, state, row in zip(keys, states, receipts):
        specs = row.get("specs") or row.get("tests") or ""
        print(f"- {key[:12]} {row.get('mode', '')} {state} {str(specs)[:120]}")
    failed = [key for key, state in zip(keys, states) if state in ("failure", "cancelled", "attention")]
    if failed:
        print("All failures with rerun arguments: python3 scripts/ci_coordinator.py failures " + " ".join(failed))
    pending = [key for key, state in zip(keys, states) if state not in TERMINAL and state != "attention"]
    if pending:
        print("Still running: python3 scripts/ci_coordinator.py wait " + " ".join(pending))
    for row in receipts:
        if row.get("state") in TERMINAL or row.get("state") == "attention":
            print_receipt(row, as_json=False)


def wait_for_job(
    queue, key, *, timeout=7200, poll=10, clock=time.monotonic, sleep=time.sleep
):
    """Read the coordinator cache; the daemon owns GitHub polling and rate limits."""
    if timeout <= 0 or poll <= 0:
        raise ValueError("Timeout and poll must be positive")
    deadline = clock() + timeout
    while True:
        rows = queue.status(key)
        if not rows:
            raise ValueError("Unknown CI request")
        row = rows[0]
        if row["state"] in TERMINAL or row["state"] == "attention":
            return row
        remaining = deadline - clock()
        if remaining <= 0:
            return {**row, "state": "timeout", "last_state": row["state"]}
        sleep(min(poll, remaining))


def wait_for_jobs(
    queue,
    keys,
    *,
    timeout=7200,
    poll=10,
    first_failure=False,
    clock=time.monotonic,
    sleep=time.sleep,
):
    """Wait for a set of jobs and return once: all final, or the first failure when asked.

    One wait per set means one notification per set for the chat that waits.
    Returns rows in the order of `keys`; unfinished rows at the deadline (or
    after an early failure return) keep their live state.
    """
    if timeout <= 0 or poll <= 0:
        raise ValueError("Timeout and poll must be positive")
    deadline = clock() + timeout
    while True:
        rows = []
        for key in keys:
            found = queue.status(key)
            if not found:
                raise ValueError(f"Unknown CI request {key}")
            rows.append(found[0])
        final = [row["state"] in TERMINAL or row["state"] == "attention" for row in rows]
        failed = any(done and row["state"] != "success" for done, row in zip(final, rows))
        if all(final) or (first_failure and failed):
            return rows
        remaining = deadline - clock()
        if remaining <= 0:
            return [
                row if done else {**row, "state": "timeout", "last_state": row["state"]}
                for done, row in zip(final, rows)
            ]
        sleep(min(poll, remaining))


def loop_brake_evidence(queue, root, owner, mode, targets):
    """Fetch the few missing receipts needed to distinguish repeats from new failures."""
    try:
        from scripts import ci_triage_gate
        from scripts.ci_results import fetch
    except ModuleNotFoundError:
        import ci_triage_gate
        from ci_results import fetch

    candidates = ci_triage_gate.evidence_candidates(queue.path, owner, mode, targets)
    for key in sorted(candidates):
        if (root / "test-results/ci-runs" / key / "receipt.json").is_file():
            continue
        row = queue.status(key)
        if row and row[0].get("run_id"):
            try:
                queue.result(GitHub(root), key, root, fetch)
            except (OSError, RuntimeError, ValueError) as error:
                print(f"Loop brake evidence for {key} is unavailable: {error}", file=sys.stderr)
    return ci_triage_gate.braked_targets(queue.path, owner, mode, targets)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    submit = sub.add_parser("submit")
    submit.add_argument("--session", required=True)
    submit.add_argument("--source", required=True)
    submit.add_argument("--spec", "--test-target", action="append", default=[])
    submit.add_argument(
        "--after-triage",
        default="",
        help="the diagnosed cause, required to run a target again after it failed twice in a row (scripts/ci_triage_gate.py)",
    )
    submit.add_argument(
        "--after-owner-answer",
        default="",
        help="dev-connector receipt of the owner's answer, required at the cost cap (10 failed attempts of a target)",
    )
    submit.add_argument(
        "--owner-receipt",
        default="",
        help="dev-connector receipt of the owner's approval; required by the Apple evidence-recipient profiles, which use dev and the personal account",
    )
    submit.add_argument(
        "--new-approach",
        default="",
        help="what you learned and the genuinely different approach, required after 3 identical failures in a row",
    )
    generations = submit.add_mutually_exclusive_group()
    generations.add_argument(
        "--keep-queued-generations",
        action="store_true",
        help="Retain older matching queued checks (the default)",
    )
    generations.add_argument(
        "--supersede-queued-generations",
        action="store_true",
        help="Cancel this owner's older matching checks that have not been dispatched",
    )
    submit.add_argument("--preview-url", action="append", default=[])
    submit.add_argument(
        "--mode",
        choices=[
            "backend-probe",
            "component",
            "e2e",
            "artifact",
            "codex",
            "pytest",
            "vitest",
            "selfhost",
            "visual-smoke",
            "sdk-conformance",
            "sdk-lockfiles",
            "rust-wasm",
            "rust-native-dev",
            "rust-check",
            "apple-core",
            "apple-build",
            "apple-unit",
            "apple-ui",
        ],
        default="e2e",
    )
    submit.add_argument("--attempt", default="")
    submit.add_argument(
        "--runtime-seed-job",
        default="",
        help="Exact successful same-session runtime seed; backend-probe or E2E with --no-prepared-builds",
    )
    submit.add_argument(
        "--case-title", default="", help="Exact approved recovery case title"
    )
    submit.add_argument("--capacity-calibration-job", default="")
    submit.add_argument(
        "--capacity-profile", choices=["accelerated", "burst", "sustained"]
    )
    submit.add_argument("--capacity-duration-seconds", type=int, default=900)
    submit.add_argument("--capacity-timeout-seconds", type=int, default=24 * 3600)
    submit.add_argument(
        "--prepared-builds",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Reuse exact private prepared builds (default); use --no-prepared-builds to build current-source web/CLI output",
    )
    evidence_profile = submit.add_mutually_exclusive_group()
    evidence_profile.add_argument(
        "--proof-video-profile", choices=["web-phone", "web-laptop"], default=""
    )
    evidence_profile.add_argument(
        "--apple-startup-evidence-recipient",
        type=Path,
        help="Public PEM certificate for the private Personal DevTest startup benchmark (signs in to dev with the personal account: needs the owner's approval, pass --owner-receipt)",
    )
    evidence_profile.add_argument(
        "--apple-dev-voice-evidence-recipient",
        type=Path,
        help="Public PEM certificate for the signed-in iPhone voice call test on dev (signs in to dev with the personal account: needs the owner's approval, pass --owner-receipt)",
    )
    evidence_profile.add_argument(
        "--apple-isolated-voice-evidence-recipient",
        type=Path,
        help="Public PEM for the isolated signed-in iPhone voice playback candidate; requires --owner-receipt",
    )
    evidence_profile.add_argument(
        "--apple-dev-watch-evidence-recipient",
        type=Path,
        help="Public PEM certificate for native iPhone and Watch pairing on dev (signs in to dev with the personal account: needs the owner's approval, pass --owner-receipt)",
    )
    submit.add_argument(
        "--web-rust-core",
        action="store_true",
        help="no-op alias: e2e and component builds already use the Rust client core (as dev and production serve it)",
    )
    submit.add_argument(
        "--no-web-rust-core",
        action="store_true",
        help="e2e or component only: build the web app with the Rust client core off (legacy configuration)",
    )
    submit.add_argument(
        "--data-layer",
        choices=["directus", "rust"],
        default="directus",
        help="e2e only: run the isolated backend on the private Rust data layer instead of Directus for data access",
    )
    submit.add_argument(
        "--runner",
        choices=["auto", "e2b"],
        default="auto",
        help="e2b: run on a single-use E2B runner regardless of hosted capacity (component, pytest, e2e)",
    )
    priority = sub.add_parser("prioritize")
    priority.add_argument("id")
    priority.add_argument("--session", required=True)
    priority.add_argument("--reason", required=True)
    cancel = sub.add_parser(
        "cancel", help="Cancel one owner's undispatched queued jobs"
    )
    cancel.add_argument("--owner", required=True)
    cancel.add_argument("--reason", required=True)
    release = sub.add_parser(
        "release-attention",
        help="Release an attention job that has no remote GitHub run",
    )
    release.add_argument("--id", required=True)
    release.add_argument("--reason", required=True)
    status = sub.add_parser("status")
    status.add_argument("id", nargs="?")
    status.add_argument(
        "--all", action="store_true", help="Include recent terminal history"
    )
    result = sub.add_parser("result")
    result.add_argument("id")
    verify = sub.add_parser("verify-pilot")
    verify.add_argument("id")
    verify.add_argument(
        "--activate",
        action="store_true",
        help="Enable only verified core coverage; other profiles remain held",
    )
    health = sub.add_parser("health")
    sub.add_parser("serve")
    sub.add_parser("tick")
    failures = sub.add_parser(
        "failures",
        help="All failures of finished jobs in one report, with a rerun of only the failed targets",
    )
    failures.add_argument("ids", nargs="+")
    wait = sub.add_parser(
        "wait", help="Wait for a cached job result without agent polling"
    )
    wait.add_argument(
        "ids", nargs="+", metavar="id",
        help="one or more job ids; several ids are waited on as one set with one report",
    )
    wait.add_argument(
        "--first-failure", action="store_true",
        help="with several ids, return as soon as one job fails (the rest keep running)",
    )
    wait.add_argument("--timeout", type=float, default=7200)
    wait.add_argument("--poll", type=float, default=10)
    for command in (submit, priority, cancel, release, status, result, verify, health, wait, failures):
        command.add_argument(
            "--json", action="store_true", help="Emit complete machine-readable data"
        )
    args = parser.parse_args()
    root = canonical_root(Path(__file__).resolve().parent.parent)
    queue = Queue(root / "logs/ci-coordinator/queue.sqlite3")
    if args.action == "submit":
        if args.mode == "visual-smoke":
            if args.spec:
                parser.error("Use --preview-url for visual-smoke")
            args.spec = args.preview_url
        elif args.preview_url:
            parser.error("--preview-url requires visual-smoke")
        if args.mode == "backend-probe":
            _, held = partition_source_specs(args.spec, args.source, root)
            if held:
                raise RuntimeError("Unsupported isolated coverage: " + json.dumps(held))
        if args.mode in ("component", "e2e", "artifact"):
            try:
                from scripts.ci_coverage import execution_mode
            except ModuleNotFoundError:
                from ci_coverage import execution_mode
            _, held = partition_source_specs(args.spec, args.source, root)
            modes = [
                execution_mode(
                    spec,
                    subprocess.check_output(
                        [
                            "git",
                            "show",
                            f"{args.source}:frontend/apps/web_app/tests/{spec}",
                        ],
                        cwd=root,
                        text=True,
                    ),
                )
                for spec in args.spec
            ]
            if any(mode != args.mode for mode in modes):
                raise RuntimeError(
                    "Selected specs require a different isolated runtime mode"
                )
            if held:
                raise RuntimeError("Unsupported isolated coverage: " + json.dumps(held))
        try:
            from scripts.ci_candidate import load as load_candidate
        except ModuleNotFoundError:
            from ci_candidate import load as load_candidate
        candidate = load_candidate(root, args.source, require_fresh=True)
        try:
            from scripts import ci_triage_gate
        except ModuleNotFoundError:
            import ci_triage_gate
        try:
            loop_brake_evidence(queue, root, args.session, args.mode, args.spec)
            ci_triage_gate.check(queue.path, args.session, args.mode, args.spec, args.after_triage,
                                 owner_answer=args.after_owner_answer, new_approach=args.new_approach,
                                 chat_id=os.environ.get("CLAUDE_CODE_SESSION_ID", ""))
        except ValueError as refusal:
            print(str(refusal), file=sys.stderr)
            return 2
        capacity_configuration = None
        if (
            args.capacity_profile
            or args.capacity_calibration_job
            or args.spec == ["storage-capacity-target.spec.ts"]
        ):
            try:
                from scripts.ci_capacity_config import configuration_for_submission
            except ModuleNotFoundError:
                from ci_capacity_config import configuration_for_submission
            capacity_configuration = configuration_for_submission(
                queue,
                source=args.source,
                specs=args.spec,
                mode=args.mode,
                calibration_job=args.capacity_calibration_job,
                profile=args.capacity_profile or "accelerated",
                duration_seconds=args.capacity_duration_seconds,
                timeout_seconds=args.capacity_timeout_seconds,
            )
        proof_profile = args.proof_video_profile
        if any(getattr(args, f"apple_{n}_evidence_recipient") is not None for n in ("startup", "dev_voice", "dev_watch", "isolated_voice")):
            require_owner_receipt(args.owner_receipt)
        if args.apple_startup_evidence_recipient is not None:
            proof_profile = apple_startup_profile(args.apple_startup_evidence_recipient)
        if args.apple_dev_voice_evidence_recipient is not None:
            proof_profile = apple_startup_profile(args.apple_dev_voice_evidence_recipient, APPLE_DEV_VOICE_PROFILE_PREFIX)
        if args.apple_isolated_voice_evidence_recipient is not None:
            proof_profile = apple_startup_profile(
                args.apple_isolated_voice_evidence_recipient, APPLE_ISOLATED_VOICE_PROFILE_PREFIX,
            )
        if args.apple_dev_watch_evidence_recipient is not None:
            proof_profile = apple_startup_profile(args.apple_dev_watch_evidence_recipient, APPLE_DEV_WATCH_PROFILE_PREFIX)
        receipts = enqueue_submission(
            queue,
            args.session,
            args.source,
            args.spec,
            args.mode,
            args.attempt,
            proof_profile,
            candidate,
            source_root=root,
            supersede=args.supersede_queued_generations,
            prepared_builds=args.prepared_builds and args.mode in {"e2e", "visual-smoke"},
            capacity_configuration=capacity_configuration,
            case_title=args.case_title,
            runtime_seed_job=args.runtime_seed_job,
            web_rust_core=args.mode in WEB_RUST_CORE_MODES
            and not args.no_web_rust_core,
            force_e2b=args.runner == "e2b",
            data_layer_rust=args.data_layer == "rust",
        )
        print_receipt(
            receipts[0] if len(receipts) == 1 else receipts, as_json=args.json
        )
    elif args.action == "prioritize":
        print_receipt(
            queue.prioritize(args.id, args.session, args.reason), as_json=args.json
        )
    elif args.action == "cancel":
        print_receipt(queue.cancel_owner(args.owner, args.reason), as_json=args.json)
    elif args.action == "status":
        rows = queue.status(args.id)
        if not args.id and not args.all:
            rows = [row for row in rows if row["state"] not in TERMINAL][:10]
        print_receipt(rows, as_json=args.json)
    elif args.action == "release-attention":
        print_receipt(
            queue.release_attention(GitHub(root), args.id, args.reason),
            as_json=args.json,
        )
    elif args.action == "health":
        with queue.connect() as db:
            print_receipt(
                dict(db.execute("SELECT key, value FROM meta")), as_json=args.json
            )
    elif args.action == "verify-pilot":
        from ci_results import fetch

        try:
            from scripts.ci_coverage import verify_pilot
        except ModuleNotFoundError:
            from ci_coverage import verify_pilot
        receipt = queue.result(GitHub(root), args.id, root, fetch)
        checkpoint = verify_pilot(receipt)
        if args.activate:
            runtime_paths = [
                ".github/workflows/isolated-tests.yml",
                "scripts/ci_environment.py",
                "scripts/ci_run_tests.py",
                "scripts/ci_static_web.py",
            ]
            drift = subprocess.check_output(
                [
                    "git",
                    "diff",
                    "--name-only",
                    receipt["harness_commit"],
                    "HEAD",
                    "--",
                    *runtime_paths,
                ],
                cwd=root,
                text=True,
            ).strip()
            if drift:
                raise RuntimeError(
                    "CI runtime changed after pilot; new live evidence is required: "
                    + drift
                )
            target = root / "logs/ci-coordinator/cutover.json"
            temporary = target.with_suffix("." + uuid.uuid4().hex + ".tmp")
            temporary.write_text(json.dumps(checkpoint, indent=2) + "\n")
            temporary.replace(target)
        print_receipt(checkpoint, as_json=args.json)
    elif args.action == "wait":
        if len(args.ids) == 1:
            rows = [wait_for_job(queue, args.ids[0], timeout=args.timeout, poll=args.poll)]
        else:
            rows = wait_for_jobs(
                queue, args.ids, timeout=args.timeout, poll=args.poll,
                first_failure=args.first_failure,
            )
        states = [row["state"] for row in rows]
        receipts = []
        for key, row in zip(args.ids, rows):
            if row["state"] == "success":
                from ci_results import fetch

                # A green workflow is not sufficient: validate exact-source artifacts once.
                row = queue.result(GitHub(root), key, root, fetch)
            elif row["state"] in ("failure", "cancelled") and row.get("run_id"):
                # Failed attempts can also have useful recordings. Keep the verdict
                # and expose retrieval without making an absent artifact hide it.
                row = {
                    **row,
                    "result_command": f"python3 scripts/ci_coordinator.py result {key}",
                }
            receipts.append(row)
        if len(receipts) == 1:
            print_receipt(receipts[0], as_json=args.json)
        else:
            print_set_summary(args.ids, states, receipts, as_json=args.json)
        try:
            from scripts import ci_triage_gate
        except ModuleNotFoundError:
            import ci_triage_gate
        brakes, capped = {}, {}
        for row in rows:
            if row["state"] == "failure":
                targets = row["specs"]
                if isinstance(targets, str):
                    targets = json.loads(targets)
                capped.update(ci_triage_gate.capped_targets(queue.path, row["owner"], row["mode"], targets))
                brakes.update(loop_brake_evidence(queue, root, row["owner"], row["mode"], targets))
        if capped:
            chat_id = os.environ.get("CLAUDE_CODE_SESSION_ID", "")
            brake = ci_triage_gate.register_brake(queue.path, chat_id, capped)
            asked = ci_triage_gate.already_asked(root, chat_id, brake)
            print(ci_triage_gate.brake_refusal(capped, asked=asked), file=sys.stderr)
        elif brakes:
            print(ci_triage_gate.switch_refusal(brakes), file=sys.stderr)
        return 0 if all(state == "success" for state in states) else 1
    elif args.action == "failures":
        from ci_failures import collect, render
        from ci_results import fetch

        github = GitHub(root)
        reports = [
            collect(queue.result(github, job_id, root, fetch)) for job_id in args.ids
        ]
        print(json.dumps(reports, indent=2) if args.json else render(reports))
        return 1 if any(report["state"] != "success" for report in reports) else 0
    elif args.action == "result":
        from ci_results import fetch

        print_receipt(
            queue.result(GitHub(root), args.id, root, fetch), as_json=args.json
        )
    else:
        github = GitHub(root)
        while True:
            queue.tick(github)
            if args.action == "tick":
                break
            time.sleep(POLL_SECONDS)
    return 0


if __name__ == "__main__":
    sys.exit(main())
