"""Declare the runtime coverage available during the GitHub CI cutover.

The current public runner supplies core self-host services and fresh accounts.
Official-cloud and provider-backed behavior require their own verified profile.
Unknown requirements remain visible holds instead of silently changing semantics.
See docs/architecture/isolated-github-tests.md.
"""

import json
from pathlib import Path


CORE_SPECS = frozenset({
    # Infrastructure-only kernel memory probe; requires the genuine private backend.
    "cli-memory-readiness.spec.ts",
    # Exact-source paired performance only; private core auth/state, no inference.
    "cli-rust-cli-performance.spec.ts",
    "cli-rust-tui-performance.spec.ts",
    # Inactive Rust saved-view component previews use synthetic ports only; no account or inference.
    "components/rust-saved-chat-history.spec.ts",
    "components/rust-resolved-embed-body.spec.ts",
    "components/rust-saved-chat-view.spec.ts",
    # Home galleries/filters use local preview fixtures; no account or inference.
    "components/home-search-details.spec.ts",
    # Reviewed ordinary suites use core auth/state only; assertion failures are results.
    # The nightly digest preview and status route use only static fixtures and
    # mocked public status data; neither needs provider credentials.
    "components/daily-test-digest.spec.ts",
    "status-page-daily-report.spec.ts",
    # Logged-out static legal document rendering; no mail, accounts or inference.
    "legal-history-retention.spec.ts",
    "a11y-keyboard-nav.spec.ts",
    "a11y-modal-dialogs.spec.ts",
    "a11y-pages.spec.ts",
    "account-interests-settings.spec.ts",
    "language-auto-detect.spec.ts",
    "app-load-no-error-logs.spec.ts",
    "auth-back-to-demo.spec.ts",
    "language-switch-welcome-screen.spec.ts",
    "settings-apps-navigation.spec.ts",
    "guest-interest-smart-selection.spec.ts",
    "notification-stack.spec.ts",
    # The notification route uses the isolated Workflow queue; component
    # previews remain account-free. No inference or live APNs is required.
    "workflow-completion-notification-route.spec.ts",
    "components/workflow-completion-status.spec.ts",
    "components/workflow-run-exact-target.spec.ts",
    "paste-classification.spec.ts",
    # Schema/CLI metadata only; no provider credentials or AI inference.
    "skill-search-relevance-parity.spec.ts",
    "skill-audio-speech-models.spec.ts",
    # One WebSocket request_embed for a missing embed: core auth/Directus only, no inference.
    "embed-not-found-no-toast.spec.ts",

    "interface-font-settings.spec.ts",
    "language-settings-flow.spec.ts",
    "debug-logging-settings.spec.ts",
    "model-toggle-settings.spec.ts",
    "backup-code-login-flow.spec.ts",
    # PAKE pairing uses only the isolated core auth/Redis/Directus stack and
    # local browser/CLI crypto; no external email or inference provider.
    "components/pairing-components.spec.ts",
    "components/password-settings-sensitive.spec.ts",
    "components/device-verification-fallback.spec.ts",
    "components/tfa-sensitive-settings.spec.ts",
    "pair-web-receiver.spec.ts",
    "backup-codes-settings.spec.ts",
    "recovery-key-settings.spec.ts",


    "test-account-preflight.spec.ts",
    # Real core auth/chat state; share/report failures are explicit browser stubs.
    "report-issue-context-fallback.spec.ts",
    # Paired browser/CLI crypto and genuine chat/embed receipts; no inference.
    "embed-preview-backfill-replay.spec.ts",
    # Guest eligibility and stream are browser stubs; no private cloud or inference.
    "anonymous-child-embeds.spec.ts",
    # Static guest notice preview and local signup event; no server or inference.
    "components/chat-anonymous-signup-notice.spec.ts",
    "components/chat-settings-preview.spec.ts",
    # Browser media fixtures; real first-turn preflight/metadata ACKs, no TTS.
    "voice-first-preflight-order.spec.ts",
    "tasks-flow.spec.ts",
    "task-detail-fullscreen.spec.ts",
    "task-blocked-reason.spec.ts",
    "task-activity.spec.ts",
    # Manual approval Workflow run and Tasks projection use core services only.
    "tasks-workflow-run-detail.spec.ts",
})
ARTIFACT_SPECS = frozenset({"security-reporting-email-proof.spec.ts"})
COMPONENT_MARKER = "// playwright-account: not_required reason=isolated_component_preview"


def execution_mode(spec: str, source_text: str = "") -> str:
    if spec in ("selfhost-smoke.spec.ts", "selfhost-source", "selfhost-image", "selfhost-legacy", "selfhost-rehearsal"):
        return "selfhost"
    if COMPONENT_MARKER in source_text:
        return "component"
    return "artifact" if spec in ARTIFACT_SPECS else "e2e"


HOLD_REASONS = {
    "anonymous-production-repair.spec.ts": "Requires official-cloud eligibility, inference and budget isolation",
    "anonymous-free-chat.spec.ts": "Browser mock coverage must retain its separate official-cloud contract; profile review pending",
}


def partition(specs: list[str], manifest: dict | None = None) -> tuple[list[str], dict[str, str]]:
    if manifest is None:
        manifest = json.loads(Path(__file__).with_name("ci_coverage_manifest.json").read_text())
    mapped = {spec: group for group in manifest["groups"].values() for spec in group["specs"]}
    supported = []
    held = {}
    for spec in specs:
        if spec in ("selfhost-source", "selfhost-image", "selfhost-legacy", "selfhost-rehearsal") or spec in CORE_SPECS or spec in ARTIFACT_SPECS or mapped.get(spec, {}).get("execution") in ("e2e", "selfhost"):
            supported.append(spec)
        else:
            held[spec] = HOLD_REASONS.get(
                spec, manifest.get("holds", {}).get(spec, {}).get("next_action")
                or mapped.get(spec, {}).get("enabling_work", "New spec requires dependency classification before dispatch")
            )
    return supported, held


def verify_pilot(receipt: dict) -> dict:
    report = receipt.get("report") or {}
    environment = receipt.get("environment") or {}
    preflight = next((item for item in report.get("results", [])
                      if item.get("spec") == "test-account-preflight.spec.ts"), {})
    stats = preflight.get("stats") or {}
    if (receipt.get("state") != "success" or report.get("success") is not True
            or preflight.get("exit_code") != 0 or stats.get("expected", 0) < 1
            or any(stats.get(key, 0) for key in ("skipped", "unexpected", "flaky"))):
        raise RuntimeError("Cutover requires a successful GitHub job and real account preflight without skipped assertions")
    required = {"api", "core-worker", "cms", "cms-database", "cache", "vault"}
    if (environment.get("runner_environment") != "github-hosted"
            or not required.issubset(environment.get("services", {}))
            or environment.get("shared_dev_https") != "rejected"
            or environment.get("frontend", {}).get("source_commit") != receipt.get("source_commit")):
        raise RuntimeError("Cutover requires verified local frontend/backend and shared-dev rejection")
    return {
        "ready": True,
        "profile": "public-self-host-core",
        "run_id": receipt["run_id"],
        "source_commit": receipt["source_commit"],
        "harness_commit": receipt["harness_commit"],
        "artifact_url": receipt["artifact_url"],
        "supported_specs": sorted(CORE_SPECS),
        "all_e2e_migrated": False,
        "held_coverage": HOLD_REASONS,
    }


def runtime_batches(specs: list[str], batch_size: int) -> list[list[str]]:
    """Keep specialized provider and restricted-worker runtimes in separate batches.

    Daily selection must not accidentally put a real weather request behind
    the offline fixture network or permit provider egress for a replay batch.
    This is one reusable capability group, not a per-spec runtime.
    """
    if batch_size < 1:
        raise ValueError("Batch size must be positive")
    manifest = json.loads(Path(__file__).with_name("ci_coverage_manifest.json").read_text())
    weather = set(manifest["groups"].get("workflow_weather", {}).get("specs", []))
    core = set(manifest["groups"].get("workflow_core", {}).get("specs", []))
    formulas = set(manifest["groups"].get("formula_calculation", {}).get("specs", []))
    groups = ([spec for spec in specs if spec not in weather and spec not in core and spec not in formulas],
              [spec for spec in specs if spec in weather],
              [spec for spec in specs if spec in core],
              [spec for spec in specs if spec in formulas])
    return [group[index:index + batch_size] for group in groups for index in range(0, len(group), batch_size)]


def validate_runtime_batch(specs: list[str]) -> None:
    if len(runtime_batches(specs, max(1, len(specs)))) > 1:
        raise ValueError("Specialized runtime tests require a separate batch; use the canonical daily/test dispatcher to partition automatically")
