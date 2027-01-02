"""Disposable OpenMates application stack for GitHub-hosted test jobs.

The GitHub VM supplies isolation. Images use cached dependencies and the exact
checkout supplies source; no dev-server environment or database is loaded.
Credentials are generated per environment and never returned in status output.
The scoped Codex lanes seed dev-only provider values through pinned Vault.
Reviewed backend code reads these values at runtime through its Vault policy.
Source approval is required because the runner and its builds share Docker
authority. The disposable network and restricted gateway bound later egress.
See docs/plans/isolated-github-tests/plan.yml.
"""

from __future__ import annotations

from copy import deepcopy
from datetime import datetime
import hashlib
from itertools import islice
import math
import secrets
import shutil
import json
import os
import re
from pathlib import Path
import subprocess
import sys
import time
import signal
import urllib.parse

try:
    from scripts import ci_worker_benchmark as benchmark
except ModuleNotFoundError:
    import ci_worker_benchmark as benchmark

MIB = 1024**2
GIB = 1024**3
TARGET_SLOTS = 500
TARGET_SLOTS_PER_WORKER = 4
TARGET_OPERATIONS = 1_700_000
STORAGE_CAPACITY_SPECS = frozenset(
    {
        "storage-capacity-replay.spec.ts",
        "storage-capacity-calibration.spec.ts",
        "storage-message-embed-bundle.spec.ts",
        "storage-team-portability.spec.ts",
        "storage-archive-lifecycle.spec.ts",
        "storage-capacity-target.spec.ts",
        "storage-capacity-target-smoke.spec.ts",
        "storage-recovery-replay.spec.ts",
        "storage-recovery-canonical-receipts.spec.ts",
        "storage-detached-producer.spec.ts",
        "wiki-learning-flow.spec.ts",
    }
)
DIRECT_CHAT_SPECS = frozenset(
    {
        "teams-direct-chat.spec.ts",
        "cli-tui-team-direct-chat.spec.ts",
        "teams-key-rotation-mixed-fleet.spec.ts",
        "teams-key-rotation-old-client-first.spec.ts",
        "cli-post-quantum-flow-timing.spec.ts",
        "teams-direct-chat-pq-timing.spec.ts",
    }
)


def configure_written_pictures(profile: dict, selected: list[str]) -> None:
    """Name the address where the spec's stand-in for the timeline service will listen."""
    if not selected or not WRITTEN_PICTURE_SPECS.issuperset(selected):
        return
    token = secrets.token_hex(32)
    for name in ("api", "ai-worker"):
        profile["services"][name]["environment"].update(
            OPENMATES_TIMELINE_SERVICE_URL="http://api:8095", OPENMATES_TIMELINE_SERVICE_TOKEN=token,
        )


def configure_formula_sheet_worker(profile: dict, selected: list[str]) -> None:
    """Run the real restricted evaluator for the exact signed-authoring proof."""
    if selected != ["formula-sheet-editing.spec.ts"]:
        if "formula-sheet-editing.spec.ts" in selected:
            raise RuntimeError("Formula calculation requires a separate batch")
        return
    services = profile.get("services", {})
    api = services.get("api", {})
    environment = api.get("environment", {})
    if not (
        environment.get("CI") == "true"
        and environment.get("OPENMATES_CI_ISOLATED") == "1"
        and environment.get("OPENMATES_CI_AI_FIXTURES") == "1"
        and environment.get("MOCK_EXTERNAL_APIS") == "true"
        and environment.get("SERVER_ENVIRONMENT") == "development"
    ):
        raise RuntimeError(
            "Formula sheet proof requires isolated signed source authoring"
        )
    source_identity = api.get("labels", {}).get("org.openmates.source")
    if not source_identity:
        raise RuntimeError("Formula worker requires the verified runtime source identity")
    profile.setdefault("networks", {})["formula-calculation"] = {"internal": True}
    for name in ("api", "ai-worker"):
        service = services.get(name)
        if service is None:
            continue
        environment = service.get("environment", {})
        environment["FORMULA_SHEETS_WORKER_URL"] = "http://formula-worker:8020"
        networks = service.setdefault("networks", ["default"])
        if isinstance(networks, dict):
            networks["formula-calculation"] = {}
        elif "formula-calculation" not in networks:
            networks.append("formula-calculation")
    services["formula-worker"] = {
        "image": "openmates-ci-formula-worker:local",
        "user": "65532:65532",
        "read_only": True,
        "cap_drop": ["ALL"],
        "security_opt": ["no-new-privileges:true"],
        "mem_limit": 384 * MIB,
        "cpus": 1.0,
        "pids_limit": 32,
        "networks": ["formula-calculation"],
        # The runtime identity gate verifies every required private service,
        # including this worker, against the exact verified candidate source.
        "labels": {"org.openmates.source": source_identity},
        "healthcheck": {
            "test": [
                "CMD",
                "python",
                "-c",
                "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8020/health', timeout=2).read()",
            ],
            "interval": "5s",
            "timeout": "3s",
            "retries": 12,
        },
    }


# Authenticated native CLI/TUI preparation requires a private backend without
# enabling unrelated AI replay, storage, mail or Workflow fixtures. This trusted
# harness selector only strengthens network isolation; it grants no execution.
PRIVATE_BACKEND_SPECS = frozenset(
    {
        "cli-rust-request-performance.spec.ts",
        "cli-memory-readiness.spec.ts",
        "cli-rust-cli-performance.spec.ts",
        "cli-rust-tui-performance.spec.ts",
        "cli-rust-tui-proof.spec.ts",
        "cli-native-bounded-saved-read.spec.ts",
        "cli-rust-native-keyring.spec.ts",
        "cli-rust-core-essential.spec.ts",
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
    }
)
ACCOUNTABILITY_SPEC = "storage-accountability-integration.spec.ts"
BILLING_STORAGE_PROFILES = {
    "billing-storage-legacy.spec.ts": "legacy",
    "billing-storage-logical.spec.ts": "logical",
}
CAPACITY_WORKLOAD_SPECS = frozenset(
    {
        "storage-capacity-replay.spec.ts",
        "storage-capacity-calibration.spec.ts",
        "storage-capacity-target.spec.ts",
        "storage-capacity-target-smoke.spec.ts",
    }
)
SOURCE = os.environ.get(
    "OPENMATES_CI_SOURCE_ROOT", str(Path(__file__).resolve().parent.parent)
)
SHARED_DEV_SINK = "192.0.2.254"


VOICE_CALL_SPEC = re.compile(r"voice-call(-[a-z0-9-]+)?\.spec\.ts")


def selects_voice_call_stack(specs: list[str] | set[str]) -> bool:
    """Every voice-call*.spec.ts needs the speech worker and voice fixtures."""
    return any(VOICE_CALL_SPEC.fullmatch(spec) for spec in specs)


def browser_account_slots(spec: str) -> int:
    """Reserve actors only where the fixed selector provisions accounts."""
    if spec == "cli-memory-readiness.spec.ts":
        return 0
    return 3 if spec in DIRECT_CHAT_SPECS else 2


def browser_account_count(specs: list[str]) -> int:
    """Keep runner allowlist indices aligned with per-spec provisioning."""
    return sum(browser_account_slots(spec) for spec in specs)


def mail_capture_specs(harness_manifest: dict, candidate_root: Path) -> set[str]:
    """Add candidate mail dependencies without changing harness-owned CI gates."""
    candidate_manifest = json.loads(
        (candidate_root / "scripts/ci_coverage_manifest.json").read_text()
    )
    harness_specs = (
        harness_manifest["groups"].get("local_email_signup", {}).get("specs", [])
    )
    candidate_specs = (
        candidate_manifest["groups"].get("local_email_signup", {}).get("specs", [])
    )
    if any(
        not isinstance(specs, list) or not all(isinstance(spec, str) for spec in specs)
        for specs in (harness_specs, candidate_specs)
    ):
        raise RuntimeError("Invalid local_email_signup specs in CI coverage manifest")
    return set(harness_specs) | set(candidate_specs)


def private_cloud_specs(harness_manifest: dict, candidate_root: Path) -> set[str]:
    """Specs that need the official-cloud billing overlay in the disposable stack."""
    candidate_manifest = json.loads(
        (candidate_root / "scripts/ci_coverage_manifest.json").read_text()
    )
    harness_specs = (
        harness_manifest["groups"].get("private_cloud_journeys", {}).get("specs", [])
    )
    candidate_specs = (
        candidate_manifest["groups"].get("private_cloud_journeys", {}).get("specs", [])
    )
    if any(
        not isinstance(specs, list) or not all(isinstance(spec, str) for spec in specs)
        for specs in (harness_specs, candidate_specs)
    ):
        raise RuntimeError("Invalid private_cloud_journeys specs in CI coverage manifest")
    return set(harness_specs) | set(candidate_specs)


def upload_specs(harness_manifest: dict, candidate_root: Path) -> set[str]:
    """Include candidate upload dependencies without removing harness requirements."""
    candidate_manifest = json.loads(
        (candidate_root / "scripts/ci_coverage_manifest.json").read_text()
    )
    harness_specs = harness_manifest["groups"].get("uploads", {}).get("specs", [])
    candidate_specs = candidate_manifest["groups"].get("uploads", {}).get("specs", [])
    if any(
        not isinstance(specs, list) or not all(isinstance(spec, str) for spec in specs)
        for specs in (harness_specs, candidate_specs)
    ):
        raise RuntimeError("Invalid uploads specs in CI coverage manifest")
    return set(harness_specs) | set(candidate_specs)


def ai_fixture_specs(harness_manifest: dict, candidate_root: Path) -> set[str]:
    """Add candidate replay dependencies while retaining harness requirements."""
    candidate_manifest = json.loads(
        (candidate_root / "scripts/ci_coverage_manifest.json").read_text()
    )
    required: set[str] = set()
    for group in (
        "ai_committed_fixtures",
        "ai_cached_pipeline",
        "ai_cached_public_provider",
    ):
        harness_specs = harness_manifest["groups"].get(group, {}).get("specs", [])
        candidate_specs = candidate_manifest["groups"].get(group, {}).get("specs", [])
        if any(
            not isinstance(specs, list)
            or not all(isinstance(spec, str) for spec in specs)
            for specs in (harness_specs, candidate_specs)
        ):
            raise RuntimeError(f"Invalid {group} specs in CI coverage manifest")
        required.update(harness_specs)
        required.update(candidate_specs)
    return required


def workflow_specs(
    harness_manifest: dict, candidate_root: Path, group: str = "workflow_weather"
) -> set[str]:
    """Add candidate Workflow dependencies without removing trusted harness gates."""
    if group not in {"workflow_weather", "workflow_core"}:
        raise ValueError("Unknown Workflow runtime dependency group")
    candidate_manifest = json.loads(
        (candidate_root / "scripts/ci_coverage_manifest.json").read_text()
    )
    harness_specs = harness_manifest["groups"].get(group, {}).get("specs", [])
    candidate_specs = candidate_manifest["groups"].get(group, {}).get("specs", [])
    if any(
        not isinstance(specs, list) or not all(isinstance(spec, str) for spec in specs)
        for specs in (harness_specs, candidate_specs)
    ):
        raise RuntimeError(f"Invalid {group} specs in CI coverage manifest")
    return set(harness_specs) | set(candidate_specs)


def workflow_core_specs(harness_manifest: dict, candidate_root: Path) -> set[str]:
    """Add candidate internal Workflow runtime dependencies without removing harness gates."""
    return workflow_specs(harness_manifest, candidate_root, "workflow_core")


QUEUES = "persistence,health_check,server_stats,user_init,user_tasks,email,push"
# Real-inference runs (TASK-5616): Vault provider -> (field, job env name). The
# values come only from the protected `real-inference` GitHub environment
# (dev-only keys) and are passed to compose by name, never written to the profile.
REAL_INFERENCE_PROVIDERS = {
    "google_ai_studio": ("api_key", "OPENMATES_REAL_GOOGLE_AI_STUDIO_API_KEY"),
    "mistral_ai": ("api_key", "OPENMATES_REAL_MISTRAL_AI_API_KEY"),
    "brave": ("api_key", "OPENMATES_REAL_BRAVE_API_KEY"),
    # Jev decides routing and the fail-closed answer-safety check of every reply.
    "typesafe": ("api_key", "OPENMATES_REAL_TYPESAFE_API_KEY"),
    # Anthropic direct is the first choice for test inference (Haiku/Sonnet).
    "anthropic": ("api_key", "OPENMATES_REAL_ANTHROPIC_API_KEY"),
    # The hosted Project agent runs its files in an E2B Project sandbox.
    "e2b": ("api_key", "OPENMATES_REAL_E2B_API_KEY"),
}
# Not a credential: the E2B template id of the Project sandbox. Passed by name
# to the services that create sandboxes, from the protected environment.
REAL_INFERENCE_SANDBOX_TEMPLATE = "OPENMATES_REAL_E2B_PROJECT_SANDBOX_TEMPLATE"
CODEX_REAL_INFERENCE_SPECS = frozenset({
    "real-inference-tui-chat-processing.spec.ts",
    "real-inference-tui-artifact-steering.spec.ts",
})
CODEX_REAL_INFERENCE_PROVIDERS = {
    "inception_labs": ("api_key", "OPENMATES_CODEX_REAL_INCEPTION_LABS_API_KEY"),
    "typesafe": ("api_key", "OPENMATES_CODEX_REAL_TYPESAFE_API_KEY"),
}
CODEX_WEB_VOICE_SPEC = "real-inference-web-voice-processing.spec.ts"
SCOPED_PLAYWRIGHT_OUTPUT = Path("frontend/apps/web_app/test-results/ci-0")
SCOPED_RECIPE_SPEC = "real-inference-tui-artifact-steering.spec.ts"
SCOPED_RECIPE_PROGRESS = "real-tui-artifact-steering-progress.json"
SCOPED_RECIPE_PHASES = frozenset({
    "started", "prerequisites_passed", "build_started", "build_ready",
    "pairing_started", "pairing_offer_ready", "browser_pin_ready", "pairing_pin_submitted",
    "pairing_completed", "initial_history_read", "terminal_started", "composer_ready",
    "original_sent", "original_streaming", "original_card_visible", "red_sent",
    "red_step_completed", "font_sent", "font_preview_visible", "one_chat", "all_three_user_turns",
    "mercury_replies", "one_matching_card", "latest_source_read", "latest_header_red",
    "latest_font_lexend", "latest_source_verified", "previous_source_read", "previous_source_verified",
    "terminal_exit_verified", "input_plan_verified", "revised_source_visible", "passed",
    "original_raw_html_seen", "original_code_label_seen", "original_application_label_seen",
    "original_durable_code", "original_durable_application", "original_durable_other_reply",
    "original_durable_reply_missing", "original_durable_read_unavailable",
})
SCOPED_WEB_VOICE_PROGRESS = "real-web-voice-progress.json"
SCOPED_WEB_VOICE_PHASES = frozenset({
    "started", "runtime_verified", "fixture_verified", "frontend_version_verified",
    "sign_in_started", "signed_in", "second_tab_open", "capture_ready",
    "microphone_adapter_ready", "chat_ready", "model_saved", "call_start_clicked",
    "privacy_prompt_seen", "privacy_prompt_accepted", "listening", "mic_injection_started",
    "mic_injection_complete", "audio_stream_end_sent", "final_transcript_visible",
    "model_first_token", "model_error_reply", "model_reply_final", "first_speech_audio_frame",
    "voice_call_error", "voice_call_server_ended", "reply_absent", "reply_without_expected_text",
    "reply_visible", "reply_identity_verified",
    "pcm_input_measured", "pcm_owned_prose_start", "pcm_owned_prose_chunk",
    "pcm_owned_media_append", "pcm_owned_non_silent_playback", "pcm_observer_error", "pcm_owned_prose_error",
    "pcm_verified", "call_ended", "typed_sent",
    "typed_model_first_token", "typed_model_error_reply", "typed_model_reply_final",
    "typed_reply_absent", "typed_reply_without_expected_text", "typed_reply_received",
    "typed_user_message_verified", "typed_model_name_verified", "typed_same_chat_link_verified",
    "typed_reply_visible", "encrypted_rows_http_error", "encrypted_rows_row_count_mismatch",
    "encrypted_rows_identity_mismatch", "encrypted_rows_not_encrypted", "reloaded_chat_ready",
    "reloaded_identities_verified", "reloaded_spoken_turn_verified",
    "reloaded_voice_question_missing", "reloaded_voice_question_duplicated", "reloaded_voice_answer_missing", "reloaded_voice_answer_duplicated", "reloaded_typed_question_missing", "reloaded_typed_question_duplicated", "reloaded_typed_answer_missing", "reloaded_typed_answer_duplicated",
    "encrypted_rows_verified", "reloaded_chat_verified", "timing_written", "mux_started",
    "mux_finished", "passed",
})
# Optional per-step latency in the web voice receipt: measured audio durations
# (fixed names) and server turn-timeline stage marks as offsets from the test
# start (names by rule, the spec filters with the same pattern).
SCOPED_WEB_VOICE_MEASURES = frozenset({"last_voiced_to_cue_ms", "last_voiced_to_answer_audio_ms"})
SCOPED_WEB_VOICE_SERVER_PHASE = re.compile(
    r"^((voice|api|worker|model|stream|warm|speculative)_[a-z0-9_]{1,52}"
    r"|preprocessing_start|preprocess_prefetch_started)$"
)
SCOPED_WEB_VOICE_MAX_SERVER_PHASES = 192
SCOPED_PROOF_FILES = {
    "real-inference-tui-chat-processing.spec.ts": (
        "rust-terminal-real-chat-processing/raw-terminal.mp4",
    ),
    SCOPED_RECIPE_SPEC: (
        "rust-terminal-artifact-steering/raw-terminal.mp4",
        "rust-terminal-artifact-revised-source/raw-terminal.mp4",
    ),
    CODEX_WEB_VOICE_SPEC: ("signed-in-voice-with-audio.webm", "real-web-voice-timing.json"),
}
CODEX_WEB_VOICE_PROVIDERS = {
    "assemblyai": ("api_key", "OPENMATES_CODEX_WEB_VOICE_ASSEMBLYAI_API_KEY"),
    # The `simple` test-model tier (Claude Haiku on the Anthropic API directly).
    "anthropic": ("api_key", "OPENMATES_CODEX_WEB_VOICE_ANTHROPIC_API_KEY"),
    "typesafe": ("api_key", "OPENMATES_CODEX_WEB_VOICE_TYPESAFE_API_KEY"),
    "mistral_ai": ("api_key", "OPENMATES_CODEX_WEB_VOICE_MISTRAL_AI_API_KEY"),
    "elevenlabs": ("api_key", "OPENMATES_CODEX_WEB_VOICE_ELEVENLABS_API_KEY"),
    # The default model of voice calls (GPT-6 Luna), only asked by the voice engine cases.
    "openai": ("api_key", "OPENMATES_CODEX_WEB_VOICE_OPENAI_API_KEY"),
}
CODEX_WEB_VOICE_POLICY = "codex-web-voice"
CODEX_WEB_VOICE_PROFILE = "codex-real-web-voice"
SCOPED_CODEX_VAULT_IMAGE = (
    "mirror.gcr.io/hashicorp/vault:1.19@sha256:"
    "c4298db7f9b2ea8cab452cbff5877749087913aa035fcae62026cf16132929f5"
)
# Official-cloud billing journeys: provider test-mode values enter the
# disposable Vault only from job environment aliases
# OPENMATES_CI_CLOUD_<PROVIDER>_<FIELD>. Vault path: kv/data/providers/<provider>;
# fields mirror what the backend payment/invoice services read.
PRIVATE_CLOUD_ALIAS_PREFIX = "OPENMATES_CI_CLOUD_"
PRIVATE_CLOUD_PROVIDERS = {
    "stripe": {
        "required": ("sandbox_secret_key", "sandbox_webhook_secret"),
        "optional": ("sandbox_public_key",),
        "alias": "STRIPE",
    },
    "revolut_business": {
        "required": ("sandbox_iban", "sandbox_bic", "sandbox_account_holder_name"),
        "optional": (
            "sandbox_webhook_secret", "sandbox_account_id", "sandbox_client_id",
            "sandbox_refresh_token", "sandbox_private_key_pem", "sandbox_client_assertion",
            "sandbox_account_holder_address_line1", "sandbox_account_holder_address_line2",
            "sandbox_account_holder_postal_code", "sandbox_account_holder_city",
            "sandbox_account_holder_country",
        ),
        "alias": "REVOLUT_BUSINESS",
    },
    "invoice_ninja": {
        "required": ("url", "sandbox_api_key"),
        "optional": (),
        "alias": "INVOICE_NINJA",
    },
}
PRIVATE_CLOUD_ALIASES = {
    f"{PRIVATE_CLOUD_ALIAS_PREFIX}{spec['alias']}_{field.upper()}": (provider, field)
    for provider, spec in PRIVATE_CLOUD_PROVIDERS.items()
    for field in (*spec["required"], *spec["optional"])
}
PRIVATE_CLOUD_OVERLAY_RELATIVE = "test-results/ci-private/cloud-overlay/backend/openmatescloud"
PRIVATE_CLOUD_OVERLAY_ENV = {
    "OPENMATES_CLOUD_OVERLAY_PACKAGE": "OpenMatesCloud",
    "OPENMATES_CLOUD_OVERLAY_ENABLED": "true",
    "OPENMATES_DEPLOYMENT_MODE": "official_cloud",
}
# Dev and production (official cloud) run signed-in calls on the fast voice
# path; the self-hosted CI stack would otherwise time the legacy path. The
# opening route uses the simple test-model tier, never another provider.
REAL_WEB_VOICE_FAST_PATH = {
    "OPENMATES_FAST_VOICE_ENABLED": "1", "OPENMATES_FAST_VOICE_MODEL": "haiku",
    "OPENMATES_FAST_VOICE_EARLY_OPENING": "1",
}
PRIVATE_CLOUD_FRONTEND_URLS = "http://localhost:5173,https://app.dev.openmates.org"
PROVIDER_KEY_ALIASES = frozenset(
    {
        alias for providers in (
            REAL_INFERENCE_PROVIDERS, CODEX_REAL_INFERENCE_PROVIDERS, CODEX_WEB_VOICE_PROVIDERS
        ) for _field, alias in providers.values()
    } | set(PRIVATE_CLOUD_ALIASES)
)
REAL_INFERENCE_SPEC_PREFIX = "real-inference-"
# The single release journey that needs the billing edition and live replies.
BILLING_LIVE_INFERENCE_SPECS = frozenset({"real-inference-release-usage-token-breakdown.spec.ts"})
REAL_INFERENCE_AI_QUEUES = "app_ai,app_ai_routing"
# Image skills and Code Run sandbox jobs: both are awaited by a paused AI turn.
REAL_INFERENCE_IMAGE_QUEUES = "app_images,app_code"
# Typed questions whose model also writes the data of its picture. The spec starts a stand-in for the
# timeline service inside the API's container, so no picture is ever made or paid here.
WRITTEN_PICTURE_SPECS = frozenset({
    "real-inference-timeline-answer-visuals.spec.ts",
    "real-inference-timeline-typed-answer.spec.ts",
})
CATALOG_SOURCE_SPEC = "real-inference-release-catalog-sources.spec.ts"
STACK_START_RETRY_DELAYS = (5, 15)


def selects_codex_real_inference(selected: list[str], real_specs: set[str], environ) -> bool:
    """Admit exactly one reviewed terminal spec in its dedicated workflow lane."""
    enabled = environ.get("CI_CODEX_REAL_INFERENCE") == "1"
    if not enabled and not CODEX_REAL_INFERENCE_SPECS.intersection(selected):
        return False
    if (
        not enabled or environ.get("CI_TEST_MODE") != "e2e"
        or len(selected) != 1 or selected[0] not in CODEX_REAL_INFERENCE_SPECS
        or selected[0] not in real_specs
    ):
        raise RuntimeError("Codex real inference requires one exact trusted terminal spec")
    return True


def selects_codex_web_voice(selected: list[str], real_specs: set[str], environ) -> bool:
    """Admit only the reviewed signed-in voice proof under its own workflow flag."""
    enabled = environ.get("CI_CODEX_WEB_VOICE") == "1"
    if not enabled and CODEX_WEB_VOICE_SPEC not in selected:
        return False
    if (
        not enabled or environ.get("CI_TEST_MODE") != "e2e"
        or selected != [CODEX_WEB_VOICE_SPEC] or CODEX_WEB_VOICE_SPEC not in real_specs
        or environ.get("CI_CODEX_REAL_INFERENCE") == "1"
    ):
        raise RuntimeError("Codex web voice requires one exact trusted signed-in spec")
    return True


def selected_worker_benchmark(environ) -> str | None:
    title = environ.get("CI_CASE_TITLE", "")
    mode = benchmark.CASES.get(title) or benchmark.TEXT_CASES.get(title)
    if mode and (
        environ.get("CI_CODEX_WEB_VOICE") != "1"
        or environ.get("RUNNER_ENVIRONMENT") != "self-hosted"
        or not environ.get("RUNNER_NAME", "").startswith("openmates-e2b-")
    ):
        raise RuntimeError("Worker benchmarks require the protected voice lane on E2B")
    return mode


def verify_web_voice_services(services: dict, mode: str | None = None) -> bool:
    """Limit the WSS opt-in to the API and workers that synthesize live speech."""
    speech = benchmark.speech_worker(mode)
    required = {"api", speech}
    # Live calls synthesize inside the inference task, so the AI worker needs the
    # tunnel both without a benchmark layout and in the baseline one.
    if mode in (None, "baseline"):
        required.add("ai-worker")
    if mode:
        split = "0" if mode == "baseline" else "1"
        if services["api"]["environment"].get("CELERY_INTERACTIVE_SPEECH") != split:
            return False
        for name, (queues, slots, limit) in benchmark.layout(mode).items():
            service = services.get(name, {})
            environment = service.get("environment", {})
            command = service.get("command", [])
            if (
                environment.get("CELERY_QUEUES") != queues
                or environment.get("CELERY_INTERACTIVE_SPEECH") != split
                or service.get("mem_limit") != limit * MIB
                or not {"--pool=prefork", f"--queues={queues}", f"--concurrency={slots}"}.issubset(command)
            ):
                return False
    observed = {name for name, service in services.items()
                if service.get("environment", {}).get("OPENMATES_CI_REAL_WEB_VOICE") == "1"}
    return required == observed and all(
        services[name]["environment"].get("CI") == "true"
        and services[name]["environment"].get("OPENMATES_CI_ISOLATED") == "1"
        and services[name]["environment"].get("SERVER_ENVIRONMENT") == "development"
        and services[name]["environment"].get("OPENMATES_CI_REAL_INFERENCE") == "1"
        and services[name]["environment"].get("OPENMATES_CI_AI_FIXTURES") != "1"
        for name in required
    ) and (
        mode in {"lite", "standard"}
        or services[speech]["environment"].get("CELERY_QUEUES") == "app_music"
    )


def scoped_codex_run() -> bool:
    return os.environ.get("CI_CODEX_REAL_INFERENCE") == "1" or os.environ.get("CI_CODEX_WEB_VOICE") == "1"


def validate_real_inference_start(
    profile: dict, environ, real_specs: set[str], *, check_credentials: bool = True,
) -> None:
    """Fail before Compose can load credentials for a missing or mismatched lane."""
    selected = json.loads(environ.get("CI_SPECS_JSON", "[]"))
    codex = selects_codex_real_inference(selected, real_specs, environ)
    web_voice = selects_codex_web_voice(selected, real_specs, environ)
    worker_benchmark = selected_worker_benchmark(environ)
    services = profile["services"]
    proxy = services.get("runner-gateway", {}).get("environment", {})
    vault = services.get("vault-init", {}).get("environment", {})
    real = services["api"]["environment"].get("OPENMATES_CI_REAL_INFERENCE") == "1"
    providers = (CODEX_WEB_VOICE_PROVIDERS if web_voice else
                 CODEX_REAL_INFERENCE_PROVIDERS if codex else REAL_INFERENCE_PROVIDERS)
    if codex or web_voice:
        policy = CODEX_WEB_VOICE_POLICY if web_voice else "codex"
        vault_service = services.get("vault", {})
        vault_env = vault_service.get("environment", {})
        vault_token = vault_env.get("VAULT_DEV_ROOT_TOKEN_ID", "")
        if (
            not real or profile.get("name") != "openmates-ci"
            or set(profile) != {"name", "networks", "services", "volumes"}
            or proxy.get("OPENMATES_CI_REAL_INFERENCE_PROXY") != policy
            or (web_voice and not verify_web_voice_services(services, worker_benchmark))
            or proxy.get("OPENMATES_CI_PUBLIC_PROVIDER_PROXY") == "1"
            or profile["networks"] != {"default": {"internal": True}, "ingress": {}}
            or any(service.get("network_mode") or set(service.get("networks", ["default"])) != {"default"}
                   for name, service in services.items() if name != "runner-gateway")
            or vault.get("CI_CODEX_VAULT_PRESEEDED") != "1"
            or "CI_REAL_INFERENCE" in vault or "CI_REAL_INFERENCE_PROVIDERS" in vault
            or any(PROVIDER_KEY_ALIASES.intersection(service.get("environment", {}))
                   for service in services.values())
            or not isinstance(vault_token, str) or not re.fullmatch("[a-f0-9]{48}", vault_token)
            or vault_token != vault.get("VAULT_TOKEN")
            or vault_env != {
                "VAULT_DEV_ROOT_TOKEN_ID": vault_token,
                "GOMEMLIMIT": "384MiB",
                "VAULT_DEV_LISTEN_ADDRESS": "0.0.0.0:8200",
                "VAULT_ADDR": "http://127.0.0.1:8200",
                "VAULT_TOKEN": vault_token,
            }
            # Reject environment files, mounted configs/secrets, lifecycle hooks
            # and any other service-level option that could affect Vault startup.
            or set(vault_service) != {
                "image", "mem_limit", "environment", "command", "cap_add",
                "healthcheck", "labels", "extra_hosts", "restart", "pids_limit", "logging",
            }
            or vault_service.get("healthcheck") != {
                "test": ["CMD", "wget", "-q", "--spider", "http://127.0.0.1:8200/v1/sys/health"],
                "interval": "3s", "timeout": "3s", "retries": 30,
            }
            or vault_service.get("cap_add") != ["IPC_LOCK"]
            or vault_service.get("image") != SCOPED_CODEX_VAULT_IMAGE
            or vault_service.get("command") != ["server", "-dev", "-log-level=warn"]
        ):
            raise RuntimeError("Codex real inference requires the dedicated isolated provider profile")
    elif proxy.get("OPENMATES_CI_REAL_INFERENCE_PROXY") in {"codex", CODEX_WEB_VOICE_POLICY}:
        raise RuntimeError("Codex real inference profile cannot run outside its exact lane")

    if real and check_credentials:
        missing = [name for _field, name in providers.values() if not environ.get(name, "").strip()]
        if missing:
            protected = (CODEX_WEB_VOICE_POLICY if web_voice else
                         "codex-real-inference" if codex else "real-inference")
            raise RuntimeError(f"Real-inference keys absent (protected {protected} environment): " + ", ".join(missing))

TRANSIENT_REGISTRY_FAILURE = re.compile(
    r"connection reset by peer|tls handshake timeout|i/o timeout|"
    r"timeout awaiting response headers|unexpected eof|temporary failure|"
    r"too many requests",
    re.IGNORECASE,
)
PREPARED_SCHEMA_ADMIN_PASSWORD = "openmates-ci-prepared-schema-admin-v1"
# These values are part of the prepared-schema compatibility contract. Bump the
# bundle format when the carrier contents change, and the restore semantics when
# a consumer interprets or activates those contents differently.
SCHEMA_BUNDLE_FORMAT = "openmates-postgres-plain-gzip-v3"
SCHEMA_RESTORE_SEMANTICS = "fresh-volume-directus-credential-rotation-v2"
POSTGRES_IMAGE = (
    "postgres:13-alpine@sha256:"
    "fb9065b6e3e213bdc07edd372a5b2a26245840b7fb65d1fd8b6700106d51805c"
)
MAILPIT_IMAGE = "axllent/mailpit:v1.27.4@sha256:df6c2541907e1be6fac21f509927cf6ed771617a1f4b361ef66d97bd05593d2d"
VAULT_INITIALIZE = """import asyncio, json, os, pathlib, requests
from backend.core.vault.setup.vault_setup.policies import PolicyManager
from backend.core.api.app.utils.vault_token_check import validate_token_file
url='http://vault:8200/v1/'
token=os.environ['VAULT_TOKEN']
headers={'X-Vault-Token':token}
mounts=[('transit',{'type':'transit'})]
if os.environ.get('CI_CODEX_VAULT_PRESEEDED') != '1':
    mounts.insert(0,('kv',{'type':'kv','options':{'version':'2'}}))
for mount,body in mounts:
    response=requests.post(url+'sys/mounts/'+mount,headers=headers,json=body,timeout=15)
    if response.status_code != 204: response.raise_for_status()
data={'admin_log_api_key':os.environ['INTERNAL_API_SHARED_TOKEN']}
response=requests.post(url+'kv/data/providers/core_server',headers=headers,json={'data':data},timeout=15)
response.raise_for_status()
if os.environ.get('CI_STORAGE_ACCESS_KEY'):
    data={'s3_access_key':os.environ['CI_STORAGE_ACCESS_KEY'],'s3_secret_key':os.environ['CI_STORAGE_SECRET_KEY'],'s3_region_name':'nbg1'}
    response=requests.post(url+'kv/data/providers/hetzner',headers=headers,json={'data':data},timeout=15)
    response.raise_for_status()
if os.environ.get('CI_VAULT_SEED_VAPID') == '1':
    # Normal API startup needs VAPID signing keys. Generate them within this
    # disposable Vault bootstrap; these are local keys, not inference secrets.
    import base64
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
    vapid=ec.generate_private_key(ec.SECP256R1())
    data={'public_key':base64.urlsafe_b64encode(vapid.public_key().public_bytes(Encoding.X962,PublicFormat.UncompressedPoint)).decode().rstrip('='),
          'private_key':base64.urlsafe_b64encode(vapid.private_numbers().private_value.to_bytes(32,'big')).decode().rstrip('=')}
    response=requests.post(url+'kv/data/providers/vapid',headers=headers,json={'data':data},timeout=15)
    response.raise_for_status()
if os.environ.get('CI_REAL_INFERENCE') == '1':
    for provider,(field,name) in json.loads(os.environ['CI_REAL_INFERENCE_PROVIDERS']).items():
        value=os.environ.get(name,'')
        assert value.strip(), 'Real-inference key missing: '+name
        response=requests.post(url+'kv/data/providers/'+provider,headers=headers,json={'data':{field:value}},timeout=15)
        response.raise_for_status()
class Client:
    async def vault_request(self, method, path, data):
        response=requests.request(method, url+path, headers=headers, json=data, timeout=15)
        response.raise_for_status()
async def policies():
    manager=PolicyManager(Client())
    assert await manager.create_api_policy(), 'API service policy setup failed'
    assert await manager.create_api_encryption_policy(), 'API encryption policy setup failed'
asyncio.run(policies())
response=requests.post(url+'auth/token/create',headers=headers,json={'policies':['api-service','api-encryption'],'ttl':'2h','renewable':True},timeout=15)
response.raise_for_status()
api_token=pathlib.Path('/vault-data/api.token')
api_uid=int(os.environ['CI_API_UID'])
api_gid=int(os.environ['CI_API_GID'])
api_token.write_text(response.json()['auth']['client_token'])
api_token.chmod(0o600)
os.chown(api_token, api_uid, api_gid)
api_token.parent.chmod(0o710)
os.chown(api_token.parent, 0, api_gid)
validation=asyncio.run(validate_token_file('http://vault:8200',str(api_token)))
assert validation.valid, 'Synthetic API token failed canonical startup validation: '+validation.reason
pathlib.Path('/vault-data/token.ready').write_text('synthetic runtime')
if os.environ.get('CI_UPLOADS') == '1':
    import httpx
    from backend.upload.vault import setup_vault
    from backend.upload.vault.token_maintenance import renew_api_token
    async def upload_token():
        async with httpx.AsyncClient(timeout=15) as client:
            await setup_vault.create_policy(client, token)
            await setup_vault.create_or_reuse_api_token(client, token)
            await renew_api_token(client, 'http://vault:8200', setup_vault.API_TOKEN_FILE)
            # The upload app reads this scoped handoff through a read-only mount.
            handoff = pathlib.Path(setup_vault.API_TOKEN_FILE)
            os.chown(handoff, 10003, 10003)
            handoff.parent.chmod(0o700)
            os.chown(handoff.parent, 10003, 10003)
    asyncio.run(upload_token())
"""


ISOLATED_VAULT_PROVIDER_CHECK = """import json, os, sys
stage='import'; status=None; missing=None; unexpected=None
try:
    import requests
    headers={'X-Vault-Token':os.environ['VAULT_TOKEN']}
    stage='auth'
    response=requests.get('http://vault:8200/v1/auth/token/lookup-self',headers=headers,timeout=10)
    status=response.status_code
    response.raise_for_status()
    assert 'root' in response.json().get('data',{}).get('policies',[]), 'Disposable initializer root scope required'
    stage='list'
    response=requests.request('LIST','http://vault:8200/v1/kv/metadata/providers',headers=headers,timeout=10)
    status=response.status_code
    response.raise_for_status()
    stage='namespace'
    keys=response.json().get('data',{}).get('keys',[])
    assert isinstance(keys,list) and all(isinstance(key,str) for key in keys), 'Invalid provider namespace'
    expected=['core_server']
    if os.environ.get('CI_STORAGE_ACCESS_KEY'):
        expected.append('hetzner')
    if os.environ.get('CI_VAULT_SEED_VAPID') == '1':
        expected.append('vapid')
    if os.environ.get('CI_REAL_INFERENCE') == '1':
        expected=sorted(expected+list(json.loads(os.environ['CI_REAL_INFERENCE_PROVIDERS'])))
    missing=len(set(expected)-set(keys)); unexpected=sum(key not in expected for key in keys)
    assert sorted(keys) == expected, 'Unexpected provider key namespace in isolated Vault'
except Exception as error:
    # No exception message, request headers, response body or secret values.
    print(json.dumps({'stage':stage,'error_class':type(error).__name__,'http_status':status,
                      'missing_count':missing,'unexpected_count':unexpected}))
    sys.exit(1)
"""


def verify_isolated_vault_provider_namespace() -> None:
    """Inspect only the authenticated disposable initializer's provider names."""
    try:
        compose(
            "run",
            "--rm",
            "--no-deps",
            "vault-init",
            "python",
            "-c",
            ISOLATED_VAULT_PROVIDER_CHECK,
        )
    except subprocess.CalledProcessError as error:
        summary = f"exit={error.returncode}"
        output = error.stdout or b""
        if isinstance(output, bytes):
            output = output.decode("utf-8", "replace")
        if len(output) <= 2048:
            try:
                details = json.loads(output.strip())
            except (ValueError, TypeError):
                details = None
            if isinstance(details, dict):
                stage = details.get("stage")
                if isinstance(stage, str) and stage in {
                    "import",
                    "auth",
                    "list",
                    "namespace",
                }:
                    summary += f"; stage={stage}"
                error_class = details.get("error_class")
                if isinstance(error_class, str) and error_class in {
                    "AssertionError",
                    "HTTPError",
                    "ConnectionError",
                    "Timeout",
                    "ConnectTimeout",
                    "ReadTimeout",
                    "SSLError",
                    "JSONDecodeError",
                    "ModuleNotFoundError",
                    "ImportError",
                    "KeyError",
                    "ValueError",
                    "TypeError",
                    "AttributeError",
                }:
                    summary += f"; class={error_class}"
                for field in ("http_status", "missing_count", "unexpected_count"):
                    value = details.get(field)
                    if type(value) is int and 0 <= value <= 1000:
                        summary += f"; {field}={value}"
        raise RuntimeError(
            "Isolated storage Vault provider namespace is unverified (" + summary + ")"
        ) from None


CAPACITY_STARTUP_REASONS = frozenset(
    {
        "runtime_inventory_unverified",
        "runtime_inventory_bootstrap_failed",
        "runtime_inventory_publish_failed",
        "runtime_inventory_json_invalid",
        "runtime_inventory_subprocess_failed",
        "api_container_inventory_unavailable",
        "api_container_identity_invalid",
        "api_process_inventory_unavailable",
        "api_worker_count_unverified",
        "unexpected_api_worker_process",
        "api_worker_inventory_incomplete",
        "api_process_inventory_ambiguous",
        "api_source_provenance_unavailable",
        "api_instance_identity_invalid",
        "api_deployment_inventory_incomplete",
        "api_deployment_source_mismatch",
        "api_deployment_inspection_invalid",
        "api_deployment_inventory_ambiguous",
        "api_deployment_publisher_source_mismatch",
        "api_process_inventory_exceeds_bound",
        "api_deployment_publish_unverified",
        "api_deployment_inventory_exceeds_bound",
    }
)


def record_capacity_startup(diagnostic_path, facts):
    if diagnostic_path is None:
        return
    path = Path(diagnostic_path)
    previous = (
        json.loads(path.read_text())
        if path.exists()
        else {"schema": "agentic-storage-capacity-startup-v1", "checks": []}
    )
    previous["checks"].append(facts)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(previous, sort_keys=True) + "\n")
    path.chmod(0o600)


def run_capacity_startup_guard(
    stage, runner, *, expected_status, source_commit, diagnostic_path=None
):
    """Require a typed success; expose only bounded, allowlisted failure facts."""
    if stage not in {"inventory_refresh", "fixture_setup"}:
        raise ValueError("Unknown capacity startup guard")
    try:
        result = runner()
    except subprocess.CalledProcessError as error:
        result = error
    except subprocess.TimeoutExpired:
        record_capacity_startup(
            diagnostic_path,
            {"stage": stage, "admitted": False, "error_class": "TimeoutExpired"},
        )
        raise RuntimeError(
            f"Isolated capacity startup is unverified (stage={stage}; timeout)"
        ) from None
    raw = result.stdout or ""
    details = None
    if isinstance(raw, str) and len(raw) <= 65536:
        try:
            details = json.loads(raw)
        except (TypeError, ValueError):
            pass
    valid = (
        isinstance(details, dict)
        and result.returncode == 0
        and details.get("status") == expected_status
        and details.get("source_commit") == source_commit
    )
    if stage == "inventory_refresh":
        valid = (
            valid
            and type(details.get("api_processes")) is int
            and 1 <= details["api_processes"] <= 128
            and details.get("expires_in_seconds") == 180
        )
    elif valid:
        valid = (
            type(details.get("collections_count")) is int
            and 1 <= details["collections_count"] <= 128
        )
    facts = {
        "stage": stage,
        "admitted": bool(valid),
        "exit_code": result.returncode,
        "expected_source": source_commit,
    }
    summary = f"stage={stage}; exit={result.returncode}"
    if isinstance(details, dict):
        status = details.get("status")
        if isinstance(status, str) and status in {
            "published",
            "ready",
            "paused",
            "failed",
        }:
            summary += f"; status={status}"
            facts["status"] = status
        reason = details.get("reason")
        if isinstance(reason, str) and reason in CAPACITY_STARTUP_REASONS:
            summary += f"; reason={reason}"
            facts["reason"] = reason
        failure_stage = details.get("stage")
        if isinstance(failure_stage, str) and failure_stage in {
            "compose",
            "inspect",
            "cohort",
            "publish",
            "bootstrap",
            "rollout",
        }:
            summary += f"; failed_stage={failure_stage}"
            facts["failed_stage"] = failure_stage
        error_class = details.get("error_class")
        if isinstance(error_class, str) and error_class in {
            "ValueError",
            "TypeError",
            "KeyError",
            "AttributeError",
            "ImportError",
            "ModuleNotFoundError",
            "RuntimeError",
            "CalledProcessError",
            "TimeoutExpired",
            "JSONDecodeError",
            "ConnectionError",
        }:
            summary += f"; class={error_class}"
            facts["error_class"] = error_class
        for field in (
            "container_count",
            "api_processes",
            "exit_code",
            "collections_count",
            "expires_in_seconds",
        ):
            value = details.get(field)
            if type(value) is int and 0 <= value <= (
                180 if field == "expires_in_seconds" else 128
            ):
                summary += f"; {field}={value}"
                facts["remote_" + field if field == "exit_code" else field] = value
        source = details.get("source_commit")
        if isinstance(source, str) and re.fullmatch(r"[a-f0-9]{40}", source):
            summary += f"; source={source}"
            facts["source_commit"] = source
    record_capacity_startup(diagnostic_path, facts)
    if valid:
        return details
    raise RuntimeError(
        "Isolated capacity startup is unverified (" + summary + ")"
    ) from None


CAPACITY_FIXTURE_SETUP = """import asyncio, contextlib, json, os, sys
stage='bootstrap'
async def run():
    global stage
    from backend.core.api.app.tasks.base_task import BaseServiceTask
    from backend.core.api.app.tasks.celery_config import app
    from scripts.storage_rollout import COLLECTIONS, write_rollout
    task=BaseServiceTask()
    try:
        task.bind(app)
        await task.initialize_core_services()
        source=os.environ['BUILD_COMMIT_SHA']
        receipt='ci-storage-capacity:'+source
        stage='rollout'
        for name in COLLECTIONS:
            await write_rollout(task.directus_service,name,{'read_enabled':True,'pruning_enabled':True,'initial_cohort':False,'compatibility_verified':True,'reader_receipt':receipt,'validation_receipt':receipt,'failure_code':None})
        return {'status':'ready','source_commit':source,'collections_count':len(COLLECTIONS)}
    finally:
        await task.cleanup_services()
try:
    with contextlib.redirect_stdout(sys.stderr):
        result=asyncio.run(run())
except Exception as error:
    error_class=type(error).__name__
    allowed={'ValueError','TypeError','KeyError','AttributeError','ImportError','ModuleNotFoundError','RuntimeError','ConnectionError'}
    print(json.dumps({'status':'failed','stage':stage,'error_class':error_class if error_class in allowed else 'OtherError'}))
    raise SystemExit(1)
print(json.dumps(result,sort_keys=True))
"""


STORAGE_VERIFY = """import os, pathlib, requests, boto3
from botocore.config import Config
token=pathlib.Path('/vault-data/api.token').read_text().strip()
response=requests.get('http://vault:8200/v1/kv/data/providers/hetzner',headers={'X-Vault-Token':token},timeout=10)
response.raise_for_status()
keys=response.json()['data']['data']
client=boto3.client('s3',endpoint_url=os.environ['S3_ENDPOINT_URL'],region_name='nbg1',aws_access_key_id=keys['s3_access_key'],aws_secret_access_key=keys['s3_secret_key'],config=Config(signature_version='s3v4',s3={'addressing_style':'path'},connect_timeout=5,read_timeout=10))
bucket='ci-probe'; key='protocol-proof'; content=b'isolated-s3-roundtrip'
try:
    client.put_object(Bucket=bucket,Key=key,Body=content)
    assert client.get_object(Bucket=bucket,Key=key)['Body'].read()==content
    client.put_bucket_cors(Bucket=bucket,CORSConfiguration={'CORSRules':[{'AllowedOrigins':['http://localhost:5173'],'AllowedMethods':['GET'],'AllowedHeaders':['*']}]})
    assert client.get_bucket_cors(Bucket=bucket)['CORSRules'][0]['AllowedOrigins']==['http://localhost:5173']
    signed=client.generate_presigned_url('get_object',Params={'Bucket':bucket,'Key':key},ExpiresIn=60)
    assert requests.get(signed,timeout=10).content==content
    assert requests.get(os.environ['S3_ENDPOINT_URL']+'/'+bucket+'/'+key,timeout=10).status_code==403
finally:
    client.delete_object(Bucket=bucket,Key=key)
print('authenticated-roundtrip-cors-presigned-and-private-access-passed')
"""


WORKFLOW_SCHEDULER = """from backend.core.api.app.tasks.celery_config import app
# Keep only the existing workflow scanner and its original interval. Never
# schedule user AI assignments, provider probes, email campaigns or other cron.
schedule={name:entry for name,entry in app.conf.beat_schedule.items() if entry.get('task')=='workflows.scan_due_triggers'}
assert len(schedule)==1, 'Canonical workflow scanner schedule is missing or ambiguous'
app.conf.beat_schedule=schedule
app.start(['beat','--loglevel=warning','--schedule=/tmp/ci-workflows-schedule','--pidfile=/tmp/ci-workflows.pid'])
"""


def admit_target_capacity(
    calibration: dict,
    *,
    source_commit: str,
    runner_environment: str,
    profile: str,
    available_memory_bytes: int,
    available_disk_bytes: int,
    job_timeout_seconds: int,
) -> dict:
    """Calculate a target gate from same-source, measured aggregate peaks.

    A trusted CI producer must supply this schema; hand-authored values are not
    an admission receipt. The final acceptance still needs 500 overlapping
    server task intervals on the isolated host.
    """
    if runner_environment != "self-hosted":
        raise RuntimeError(
            "Full capacity target requires a dedicated self-hosted runner"
        )
    if not isinstance(calibration, dict):
        raise RuntimeError("Full capacity calibration must be a JSON object")
    if (
        type(calibration.get("schema")) is not int
        or calibration["schema"] != 2
        or calibration.get("source_commit") != source_commit
        or calibration.get("pilot_passed") is not True
    ):
        raise RuntimeError(
            "Full capacity target needs passing same-source measured calibration v2"
        )
    if (
        calibration.get("worker_container_peak_metric")
        not in {"cgroup_v2_memory_peak", "cgroup_v1_max_usage"}
        or calibration.get("driver_peak_metric") != "process_rss_peak"
        or calibration.get("fixed_stack_peak_metric") != "sum_cgroup_memory_peak"
        or type(calibration.get("observed_worker_slots")) is not int
        or calibration["observed_worker_slots"] != TARGET_SLOTS_PER_WORKER
        or type(calibration.get("observed_worker_task_receipts")) is not int
        or calibration["observed_worker_task_receipts"] < 16
        or type(calibration.get("driver_sample_threads")) is not int
        or calibration["driver_sample_threads"] < 2
    ):
        raise RuntimeError(
            "Full capacity calibration lacks four-slot cgroup and driver sampling provenance"
        )
    fields = (
        "worker_container_peak_bytes",
        "driver_idle_peak_bytes",
        "driver_sample_peak_bytes",
        "fixed_stack_peak_bytes",
        "disk_bytes_per_operation",
        "measured_operations_per_second",
    )
    if any(
        type(calibration.get(field)) not in (int, float)
        or not 0 < calibration[field] <= 2**63 - 1
        or not math.isfinite(calibration[field])
        for field in fields
    ):
        raise RuntimeError(
            "Full capacity calibration lacks finite measured resource values"
        )
    if calibration["driver_sample_peak_bytes"] <= calibration["driver_idle_peak_bytes"]:
        raise RuntimeError(
            "Full capacity driver sample must exceed its measured idle baseline"
        )
    if any(
        type(value) is not int or value <= 0
        for value in (available_memory_bytes, available_disk_bytes, job_timeout_seconds)
    ):
        raise RuntimeError(
            "Full capacity target resource measurements must be positive integers"
        )
    worker_limit = 1536 * MIB  # A ceiling for each replica, not a RAM reservation.
    replicas = TARGET_SLOTS // TARGET_SLOTS_PER_WORKER
    worker_peak = calibration["worker_container_peak_bytes"]
    headroom = 1.5
    if worker_peak * headroom > worker_limit:
        raise RuntimeError(
            "Measured four-slot worker cannot fit its container ceiling with headroom"
        )
    driver_increment_per_thread = (
        calibration["driver_sample_peak_bytes"] - calibration["driver_idle_peak_bytes"]
    ) / calibration["driver_sample_threads"]
    projected_driver_peak = (
        calibration["driver_idle_peak_bytes"]
        + TARGET_SLOTS * driver_increment_per_thread
    )
    memory_required = math.ceil(
        headroom
        * (
            replicas * worker_peak
            + projected_driver_peak
            + calibration["fixed_stack_peak_bytes"]
        )
    )
    disk_required = math.ceil(
        max(20 * GIB, 2 * TARGET_OPERATIONS * calibration["disk_bytes_per_operation"])
    )
    # Pilot rate is only a planning bound; actual target throughput is measured.
    time_required = max(
        7200,
        math.ceil(
            2 * TARGET_OPERATIONS / calibration["measured_operations_per_second"]
        ),
    )
    if profile not in {"accelerated", "burst", "sustained"}:
        raise RuntimeError("Unsupported target rate profile")
    if available_memory_bytes < memory_required:
        raise RuntimeError(
            "Full capacity target has insufficient measured available memory"
        )
    if available_disk_bytes < disk_required:
        raise RuntimeError("Full capacity target has insufficient measured free disk")
    if job_timeout_seconds < time_required:
        raise RuntimeError(
            "Full capacity target job timeout is shorter than measured workload allowance"
        )
    return {
        "worker_slots": TARGET_SLOTS,
        "worker_replicas": replicas,
        "memory_required_bytes": memory_required,
        "disk_required_bytes": disk_required,
        "job_timeout_required_seconds": time_required,
        "profile": profile,
        "source_commit": source_commit,
        "worker_container_peak_bytes": worker_peak,
        "worker_container_peak_metric": calibration["worker_container_peak_metric"],
    }


def _available_target_memory_bytes() -> int:
    try:
        available = next(
            int(line.split()[1]) * 1024
            for line in Path("/proc/meminfo").read_text().splitlines()
            if line.startswith("MemAvailable:")
        )
    except (OSError, ValueError, StopIteration) as exc:
        raise RuntimeError(
            "Cannot measure available host memory for target admission"
        ) from exc
    cgroup = Path("/sys/fs/cgroup")
    v2_limit = cgroup / "memory.max"
    v1_limit = cgroup / "memory/memory.limit_in_bytes"
    try:
        if v2_limit.exists():
            limit_text = v2_limit.read_text().strip()
            if limit_text != "max":
                remaining = int(limit_text) - int(
                    (cgroup / "memory.current").read_text().strip()
                )
                available = min(available, max(0, remaining))
        elif v1_limit.exists():
            limit = int(v1_limit.read_text().strip())
            if limit < 2**60:  # v1's enormous sentinel denotes no memory limit.
                remaining = limit - int(
                    (cgroup / "memory/memory.usage_in_bytes").read_text().strip()
                )
                available = min(available, max(0, remaining))
        else:
            raise RuntimeError("Cannot identify memory cgroup for target admission")
    except (OSError, ValueError) as exc:
        raise RuntimeError("Cannot measure memory cgroup for target admission") from exc
    return available


def require_target_admission(source_commit: str) -> dict:
    # A dedicated workflow stages the prior isolated calibration job's three
    # exact artifacts privately. The normal 60-minute runner cannot opt in.
    private = Path(SOURCE) / "test-results/ci-private"
    names = (
        "capacity-target-calibration.json",
        "capacity-target-pilot-report.json",
        "capacity-target-ci-environment.json",
    )
    raw = {}
    try:
        for name in names:
            path = private / name
            if (
                path.is_symlink()
                or not path.is_file()
                or path.stat().st_mode & 0o077
                or path.stat().st_size > 1_000_000
            ):
                raise RuntimeError(
                    "Full capacity target needs three private calibration artifacts"
                )
            raw[name] = path.read_bytes()
        calibration, pilot, pilot_environment = (
            json.loads(raw[name]) for name in names
        )
        timeout = int(os.environ["CI_STORAGE_CAPACITY_JOB_TIMEOUT_SECONDS"])
    except (OSError, ValueError, KeyError, UnicodeError, TypeError) as exc:
        raise RuntimeError(
            "Full capacity target lacks measured calibration or declared dedicated timeout"
        ) from exc
    if any(
        not isinstance(value, dict) for value in (calibration, pilot, pilot_environment)
    ):
        raise RuntimeError(
            "Full capacity target calibration artifacts must be JSON objects"
        )
    run_id = os.environ.get("CI_STORAGE_CAPACITY_CALIBRATION_RUN_ID", "")
    harness = os.environ.get("CI_HARNESS_COMMIT", "")
    if (
        not run_id.isdecimal()
        or int(run_id) <= 0
        or not re.fullmatch(r"[a-f0-9]{40}", harness)
        or any(
            entry.get("source_commit") != source_commit
            for entry in (calibration, pilot_environment)
        )
        or any(
            entry.get("harness_commit") != harness
            for entry in (calibration, pilot_environment)
        )
        or any(
            str(entry.get("run_id")) != run_id
            for entry in (calibration, pilot_environment)
        )
        or calibration.get("pilot_report_sha256")
        != hashlib.sha256(raw[names[1]]).hexdigest()
        or calibration.get("ci_environment_sha256")
        != hashlib.sha256(raw[names[2]]).hexdigest()
    ):
        raise RuntimeError(
            "Full capacity calibration source, harness, run or report digest differs"
        )
    capacity = pilot_environment.get("storage_capacity") or {}
    counts = pilot.get("counts") or {}
    provider = pilot.get("provider") or {}
    hardware = pilot.get("hardware") or {}
    if (
        not all(
            isinstance(value, dict) for value in (capacity, counts, provider, hardware)
        )
        or pilot.get("passed") is not True
        or pilot.get("validation_level") != "pilot"
        or counts != {"round": 240, "embed": 32, "version": 32}
        or type(pilot.get("server_task_peak_concurrency")) is not int
        or pilot["server_task_peak_concurrency"] < 4
        or type(pilot.get("task_receipt_count")) is not int
        or pilot["task_receipt_count"] < 16
        or capacity.get("provider_credentials") != "absent"
        or capacity.get("provider_network") != "internal"
        or capacity.get("observed_worker_processes") != 4
        or capacity.get("worker_replicas") != 1
        or any(
            provider.get(name) != 0
            for name in (
                "real_provider_calls",
                "blocked_provider_calls",
                "cache_misses",
            )
        )
        or type(provider.get("cache_hits")) is not int
        or provider["cache_hits"] <= 0
        or hardware.get("worker_threads") != 4
        or hardware.get("driver_idle_peak_bytes")
        != calibration.get("driver_idle_peak_bytes")
        or hardware.get("driver_sample_peak_bytes")
        != calibration.get("driver_sample_peak_bytes")
        or hardware.get("driver_peak_metric") != calibration.get("driver_peak_metric")
        or pilot.get("task_receipt_count")
        != calibration.get("observed_worker_task_receipts")
    ):
        raise RuntimeError(
            "Full capacity target lacks a verified zero-provider four-slot calibration pilot"
        )
    try:
        docker_root = docker_output(
            ["docker", "info", "--format", "{{.DockerRootDir}}"],
            text=True,
            timeout=10,
        ).strip()
        if not docker_root or not Path(docker_root).is_dir():
            raise RuntimeError("Cannot measure Docker volume disk for target admission")
        available_disk = min(
            shutil.disk_usage(SOURCE).free, shutil.disk_usage(docker_root).free
        )
    except (OSError, subprocess.SubprocessError) as exc:
        raise RuntimeError(
            "Cannot measure Docker volume disk for target admission"
        ) from exc
    return admit_target_capacity(
        calibration,
        source_commit=source_commit,
        runner_environment=os.environ.get("RUNNER_ENVIRONMENT", ""),
        profile=os.environ.get("CI_STORAGE_CAPACITY_PROFILE", "accelerated"),
        available_memory_bytes=_available_target_memory_bytes(),
        available_disk_bytes=available_disk,
        job_timeout_seconds=timeout,
    )


def has_team_storage_billing_schema(source_root: str | Path) -> bool:
    """Select Team fixture capability from the verified frozen subject source."""
    return (
        Path(source_root) / "backend/core/directus/schemas/team_storage_billing.yml"
    ).is_file()


def web_read_fixture_selected(specs: list[str]) -> bool:
    """The controlled-origin reader contract owns an exclusive runtime batch."""
    if "web-read-public-page.spec.ts" not in specs:
        return False
    if specs != ["web-read-public-page.spec.ts"]:
        raise ValueError("Public-page reader fixture requires its own standalone batch")
    return True


DIRECTUS_PROCESSES_DEFAULT = re.compile(r"PM2_INSTANCES:\s*['\"]?\$\{DIRECTUS_PROCESSES:-(\d+)\}")


def directus_processes(source: str | Path | None = None) -> int:
    """Run the candidate's Directus process count, read from its own compose file.

    The stack tooling comes from the deployed harness, so the count follows the
    source under test: a source that has not changed it keeps one process.
    """
    compose_file = Path(source or SOURCE) / "backend/core/docker-compose.yml"
    if not compose_file.is_file():
        return 1
    match = DIRECTUS_PROCESSES_DEFAULT.search(compose_file.read_text(encoding="utf-8"))
    return max(1, int(match.group(1))) if match else 1


def directus_process_environment(processes: int, cache_password: str) -> dict[str, str]:
    """Several Directus processes share their bus, locks and schema invalidation through Redis."""
    if processes <= 1:
        return {}
    return {
        "PM2_INSTANCES": str(processes),
        "REDIS_HOST": "cache",
        "REDIS_PORT": "6379",
        "REDIS_PASSWORD": cache_password,
    }


def private_cloud_overlay_path() -> str:
    """Fail closed unless the staged overlay is a real directory tree, no symlinks."""
    base = Path(SOURCE)
    overlay = base / PRIVATE_CLOUD_OVERLAY_RELATIVE
    current = base
    for part in Path(PRIVATE_CLOUD_OVERLAY_RELATIVE).parts:
        current = current / part
        if current.is_symlink():
            raise ValueError("Private-cloud overlay path cannot contain a symlink")
    if not overlay.is_dir():
        raise ValueError(
            "Private-cloud profile requires the staged overlay at "
            f"{PRIVATE_CLOUD_OVERLAY_RELATIVE}"
        )
    return str(overlay)


def private_cloud_seed_values(environ) -> dict[str, dict[str, str]]:
    """Validate and collect provider test-mode values from allowlisted aliases."""
    if environ.get("CI_PRIVATE_CLOUD") != "1":
        raise RuntimeError("Private-cloud seeding requires CI_PRIVATE_CLOUD=1")
    if environ.get("GITHUB_REF") != "refs/heads/dev":
        raise RuntimeError("Private-cloud seeding is limited to the dev branch")
    unknown = [
        name for name in environ
        if name.startswith(PRIVATE_CLOUD_ALIAS_PREFIX) and name not in PRIVATE_CLOUD_ALIASES
    ]
    if unknown:
        raise RuntimeError("Private-cloud alias is not on the allowlist")
    values: dict[str, dict[str, str]] = {}
    for alias, (provider, field) in PRIVATE_CLOUD_ALIASES.items():
        value = environ.get(alias)
        if not value:
            continue
        if not (field.startswith("sandbox_") or field == "url"):
            raise RuntimeError("Private-cloud seeding accepts test-mode fields only")
        values.setdefault(provider, {})[field] = value
    for provider, fields in values.items():
        if any(field not in fields for field in PRIVATE_CLOUD_PROVIDERS[provider]["required"]):
            raise RuntimeError(f"Private-cloud provider {provider} lacks required test-mode fields")
    if not values:
        raise RuntimeError("Private-cloud seeding found no provider values")
    url = values.get("invoice_ninja", {}).get("url")
    if url is not None:
        if __package__:
            from .ci_tcp_gateway import PRIVATE_CLOUD_HOSTS
        else:
            from ci_tcp_gateway import PRIVATE_CLOUD_HOSTS
        host = urllib.parse.urlsplit(url)
        if host.scheme != "https" or host.hostname not in PRIVATE_CLOUD_HOSTS:
            raise RuntimeError("Invoice provider URL is not an allowlisted https host")
    return values


def compose_profile(
    source_hash: str,
    *,
    ai_fixtures: bool = False,
    voice_camera: bool = False,
    object_storage: bool = False,
    uploads: bool = False,
    public_provider: bool = False,
    workflows: bool = False,
    workflow_runtime: bool = False,
    account_emails: list[str] | None = None,
    offline_preview: bool = False,
    mail_capture: bool = False,
    public_website_newsletter: bool = False,
    credential_overrides: dict[str, str] | None = None,
    storage_capacity: bool = False,
    detached_docs: bool = False,
    storage_accountability: bool = False,
    capacity_concurrency: int = 2,
    capacity_target: bool = False,
    capacity_run_id: str | None = None,
    billing_profile: str | None = None,
    telemetry_proxy: bool = False,
    private_backend: bool = False,
    web_read_fixture: bool = False,
    rust_owned_send_gate: bool = False,
    real_inference: bool = False,
    catalog_video: bool = False,
    codex_real_inference: bool = False,
    codex_web_voice: bool = False,
    worker_benchmark: str | None = None,
    private_cloud: bool = False,
) -> dict:
    """Return an independent profile; never interpolate the operator environment."""
    if private_cloud:
        if (
            codex_real_inference
            or codex_web_voice
            or ai_fixtures
            or public_provider
            or storage_capacity
            or billing_profile is not None
            or voice_camera
            or workflows
            or workflow_runtime
            or web_read_fixture
            or offline_preview
            or storage_accountability
            or rust_owned_send_gate
            or object_storage
            or uploads
            or telemetry_proxy
            or detached_docs
            or worker_benchmark
        ):
            raise ValueError(
                "Private-cloud runs use their own profile, never mixed with replay, "
                "real-inference or storage profiles"
            )
        overlay = private_cloud_overlay_path()
        # The payment specs read confirmation emails from the capture service.
        mail_capture = True
        # Purchase invoices are stored as PDFs in object storage before the
        # confirmation email is sent; a disposable store stands in for it.
        object_storage = True
    if worker_benchmark and not codex_web_voice:
        raise ValueError("Worker benchmarks require the isolated web voice profile")
    if (codex_real_inference or codex_web_voice) and not real_inference:
        raise ValueError("Codex real inference requires an isolated real-inference profile")
    if codex_real_inference and codex_web_voice:
        raise ValueError("Terminal and web voice provider profiles are mutually exclusive")
    if catalog_video and (
        not real_inference or not object_storage or private_cloud or codex_real_inference or codex_web_voice
    ):
        raise ValueError("Catalog video capture requires protected inference and disposable object storage")
    # Real inference may run the internal Workflow runtime (no outside egress),
    # never the credential-free weather workflows, whose egress is open.
    if real_inference and (
        ai_fixtures
        or public_provider
        or storage_capacity
        or billing_profile is not None
        or voice_camera
        or workflows
        or web_read_fixture
        or offline_preview
        or storage_accountability
        or rust_owned_send_gate
    ):
        raise ValueError(
            "Real-inference runs use their own profile, never mixed with replay fixtures"
        )
    if web_read_fixture and public_provider:
        raise ValueError("Public-page reader fixture cannot enable a provider proxy")
    if billing_profile not in (None, "legacy", "logical"):
        raise ValueError("Unknown isolated storage billing profile")
    storage_capacity = storage_capacity or billing_profile is not None
    ai_fixtures = ai_fixtures or public_provider or storage_capacity
    if rust_owned_send_gate and not ai_fixtures:
        raise ValueError(
            "Owned-send replay gate requires the existing isolated AI fixture profile"
        )
    if rust_owned_send_gate and (
        public_provider
        or storage_capacity
        or workflows
        or workflow_runtime
        or voice_camera
    ):
        raise ValueError(
            "Owned-send gate requires the saved-session isolated replay profile"
        )
    object_storage = object_storage or uploads or storage_capacity
    if voice_camera and not (ai_fixtures and uploads):
        raise ValueError(
            "Voice camera fixture requires isolated AI fixtures and real uploads"
        )
    if storage_accountability and (
        ai_fixtures
        or object_storage
        or uploads
        or public_provider
        or workflows
        or workflow_runtime
    ):
        raise ValueError(
            "Storage accountability requires its standalone zero-provider profile"
        )
    if storage_accountability and (
        not 1000 <= os.getuid() <= 60000 or not 1 <= os.getgid() <= 60000
    ):
        raise ValueError(
            "Storage accountability requires a nonroot isolated runner owner"
        )
    if storage_capacity and public_provider:
        raise ValueError("Storage capacity cannot enable public-provider proxy")
    if detached_docs and not storage_capacity:
        raise ValueError(
            "Detached Docs worker requires isolated storage capacity profile"
        )
    if storage_capacity and not 1 <= capacity_concurrency <= 500:
        raise ValueError("Capacity worker concurrency must be 1..500")
    if capacity_target and (
        not storage_capacity or capacity_concurrency != TARGET_SLOTS
    ):
        raise ValueError("Target profile requires exactly 500 isolated worker slots")
    if workflow_runtime and (
        workflows
        or ai_fixtures
        or object_storage
        or offline_preview
        or storage_accountability
        or detached_docs
    ):
        raise ValueError(
            "Internal Workflow runtime cannot mix with weather or provider/storage profiles"
        )
    isolate_backend = (
        web_read_fixture
        or private_backend
        or ai_fixtures
        or object_storage
        or offline_preview
        or mail_capture
        or storage_accountability
        or workflow_runtime
        or telemetry_proxy
        or real_inference
        or private_cloud
    )
    if workflows and isolate_backend:
        raise ValueError(
            "Credential-free weather workflows require a separate batch from offline replay/storage"
        )
    credentials = {
        name: secrets.token_hex(24)
        for name in (
            "database",
            "directus",
            "key",
            "cache",
            "internal",
            "admin",
            "vault",
            "storage_key",
            "storage_secret",
            "signup_cleanup",
        )
    }
    credentials.update(credential_overrides or {})
    fresh_emails = account_emails or []
    if len(set(fresh_emails)) != len(fresh_emails) or any(
        not email.endswith("@example.com") or not email.startswith("ci-")
        for email in fresh_emails
    ):
        raise ValueError(
            "CI account allowlist requires unique generated example.com identities"
        )
    common = {
        **{
            f"OPENMATES_TEST_ACCOUNT_CI_{index}_EMAIL": email
            for index, email in enumerate(fresh_emails)
        },
        "PYTHONPATH": "/app",
        "BACKEND_CONFIG_FILE": "/app/backend/config/backend_config.dev.yml",
        # Off on every real server; the isolated stack tests it with fake agents.
        "OPENMATES_ENABLED_FEATURES": "platform:local-agents",
        "BUILD_COMMIT_SHA": source_hash,
        "PYTHONDONTWRITEBYTECODE": "1",
        "CMS_URL": "http://cms:8055",
        "DIRECTUS_TOKEN": credentials["directus"],
        "DATABASE_ADMIN_EMAIL": "runtime@example.com",
        "DATABASE_ADMIN_PASSWORD": credentials["admin"],
        "DRAGONFLY_URL": "cache:6379",
        "DRAGONFLY_PASSWORD": credentials["cache"],
        "VAULT_URL": "http://vault:8200",
        "APPS_RECOMMENDATIONS_DIR": "/app/data/apps-recommendations",
        "INTERNAL_API_SHARED_TOKEN": credentials["internal"],
        "SERVER_ENVIRONMENT": "development",
        "OPENMATES_DEPLOYMENT_MODE": "self_host",
        "MOCK_EXTERNAL_APIS": "true",
        # Hard per-run cap on real Brave answers (the stack's cache is per run);
        # only real-inference lanes carry a Brave key, and never a paid one.
        "BRAVE_DAILY_REQUEST_LIMIT": "40",
        "SIGNUP_TEST_EMAIL_DOMAINS": "example.com",
        "SELF_HOST_SIGNUP_MODE": "invite_only",
        "TRANSLATIONS_DIR": "/translations",
        "APPLICATION_PREVIEW_ORIGIN": "http://localhost:5173",
        "FRONTEND_URL": "http://localhost:5173",
        "FRONTEND_URLS": "http://localhost:5173",
        "PRODUCTION_URL": "http://localhost:5173",
        "E2E_TEST_DEV_ENABLED": "false",
        "E2E_TEST_PROD_ENABLED": "false",
        "CELERY_AUTOSCALE_MAX": "1",
    }
    if private_backend:
        # The exact trusted private-backend selector admits this isolated
        # no-inference profile. Native runtime guards require these markers;
        # no AI/mail/storage/provider replay fixture is enabled by them.
        common.update(CI="true", OPENMATES_CI_ISOLATED="1")
    if mail_capture:
        common.update(
            CI="true",
            OPENMATES_CI_ISOLATED="1",
            OPENMATES_CI_MAIL_CAPTURE="1",
            OPENMATES_TEST_ACCOUNT_API_KEY=credentials["signup_cleanup"],
            SELF_HOST_SIGNUP_MODE="invite_and_domain",
        )
    if public_website_newsletter:
        if not mail_capture:
            raise ValueError(
                "Public website newsletter verification requires isolated mail capture"
            )
        common["NEWSLETTER_PUBLIC_WEBSITE_ORIGIN"] = "http://127.0.0.1:5180"
    if object_storage:
        common.update(S3_ENDPOINT_URL="http://storage.ci.test:9000", S3_REGIONS="nbg1")
    if storage_capacity:
        common.update(
            OPENMATES_CI_ISOLATED="1",
            OPENMATES_STORAGE_CAPACITY_FIXTURES="true",
            OPENMATES_CAPACITY_RECEIPT_ROOT="/app/capacity-receipts",
            CHAT_MESSAGE_ARCHIVE_COPY_ENABLED="1",
            CHAT_MESSAGE_ARCHIVE_READS_ENABLED="1",
        )
        if capacity_run_id is not None:
            if not re.fullmatch(r"[1-9][0-9]{0,19}:[1-9][0-9]{0,5}", capacity_run_id):
                raise ValueError("Capacity run identity invalid")
            common["OPENMATES_CAPACITY_RUN_ID"] = capacity_run_id
    team_billing_flag = None
    if storage_capacity and has_team_storage_billing_schema(SOURCE):
        team_billing_flag = "0" if billing_profile == "legacy" else "1"
        common["TEAM_STORAGE_BILLING_ENABLED"] = team_billing_flag
    # Probe only the CMS Team financial guard. API/workers retain valid
    # self-host mode; this does not claim a full cloud API deployment.
    team_legacy_cms_guard = team_billing_flag == "0" and billing_profile == "legacy"
    source_mounts = [
        f"{SOURCE}/backend:/app/backend:ro",
        f"{SOURCE}/shared:/shared:ro",
        # Runtime images may predate candidate assets; the module-root event
        # loader must read this exact candidate registry rather than image COPY.
        f"{SOURCE}/shared/events/openmates_events.yml:/app/shared/events/openmates_events.yml:ro",
        f"{SOURCE}/scripts:/app/scripts:ro",
        f"{SOURCE}/config:/app/config:ro",
        f"{SOURCE}/backend/config:/config:ro",
        f"{SOURCE}/frontend/apps/web_app/static:/app/frontend/apps/web_app/static:ro",
        f"{SOURCE}/frontend/packages/ui/src/i18n/locales:/translations:ro",
        f"{SOURCE}/frontend/packages/ui/src/i18n:/app/frontend/packages/ui/src/i18n:ro",
        "api-logs:/app/logs",
        "backend-logs:/app/backend/core/api/logs",
        "api-cache:/app/backend/apps/ai/testing/api_cache",
        "vault-tokens:/vault-data",
        "apps-recommendations-data:/app/data/apps-recommendations",
    ]
    if storage_capacity:
        source_mounts.append(
            f"{SOURCE}/test-results/ci-private/capacity-receipts:/app/capacity-receipts"
        )
        source_mounts.append(
            f"{SOURCE}/test-results/ci-private/storage-isolation:/app/ci-storage-isolation:ro"
        )
    if storage_accountability:
        source_mounts.append(
            f"{SOURCE}/test-results/ci-private/accountability:/app/ci-accountability"
        )
    # Private fixture binds belong to the runner and retain their owner-only modes.
    private_binds = storage_capacity or storage_accountability
    api_uid = os.getuid() if private_binds else 1000
    api_gid = os.getgid() if private_binds else 1000
    api_user = f"{api_uid}:{api_gid}"
    api = {
        "build": {"context": SOURCE, "dockerfile": "backend/core/api/Dockerfile"},
        "image": "openmates-ci-api:local",
        "user": api_user,
        "environment": {**common, "HOME": "/tmp"},
        "volumes": source_mounts,
        "command": ["sh", "/app/backend/core/api/wait-for-vault.sh"],
        "ports": ["8000:8000"],
        "mem_limit": 1536 * MIB,
        "depends_on": {
            "cms-setup": {"condition": "service_completed_successfully"},
            "vault-init": {"condition": "service_completed_successfully"},
            "fixture-init": {"condition": "service_completed_successfully"},
        },
        "healthcheck": {
            "test": ["CMD", "curl", "-f", "http://localhost:8000/health"],
            "interval": "5s",
            "timeout": "5s",
            "retries": 24,
        },
    }
    worker = deepcopy(api)
    if billing_profile is not None:
        api["environment"] = {
            **api["environment"],
            "STORAGE_LOGICAL_S3_BILLING_ENABLED": "1"
            if billing_profile == "logical"
            else "0",
        }
        api["volumes"].append(
            f"{SOURCE}/test-results/ci-private/storage-billing:/app/ci-storage-billing"
        )
    worker.pop("build")
    worker.pop("ports")
    worker.pop("healthcheck")
    worker["environment"] = {**common, "CELERY_QUEUES": QUEUES}
    worker["command"] = [
        "python",
        "-m",
        "celery",
        "-A",
        "backend.core.api.app.tasks.celery_config",
        "worker",
        "--loglevel=warning",
        f"--queues={QUEUES}",
        "--concurrency=1",
        "--max-tasks-per-child=50",
    ]
    worker["mem_limit"] = 1536 * MIB
    services = {
        "api": api,
        "core-worker": worker,
        "cms-database": {
            "image": POSTGRES_IMAGE,
            "mem_limit": 512 * MIB,
            "environment": {
                "POSTGRES_DB": "openmates",
                "POSTGRES_USER": "openmates",
                "POSTGRES_PASSWORD": credentials["database"],
            },
            # Fresh database volumes inherit the image's empty, Postgres-owned data directory.
            "volumes": [{
                "type": "volume",
                "source": "postgres",
                "target": "/var/lib/postgresql/data",
                "volume": {"nocopy": False},
            }],
            "healthcheck": {
                "test": [
                    "CMD",
                    "pg_isready",
                    "-h",
                    "127.0.0.1",
                    "-U",
                    "openmates",
                ],
                "interval": "3s",
                "timeout": "3s",
                "retries": 30,
            },
        },
        "cache": {
            "image": "redis:7-alpine",
            "mem_limit": 384 * MIB,
            "command": [
                "redis-server",
                "--requirepass",
                credentials["cache"],
                "--maxmemory",
                "256mb",
                "--maxmemory-policy",
                "noeviction",
            ],
            "volumes": ["redis:/data"],
            "healthcheck": {
                "test": ["CMD", "redis-cli", "-a", credentials["cache"], "ping"],
                "interval": "3s",
                "timeout": "3s",
                "retries": 30,
            },
        },
        "cms": {
            "build": {"context": f"{SOURCE}/backend/core/directus"},
            "image": "openmates-ci-cms:local",
            # Each further Directus process gets its own Node heap headroom.
            "mem_limit": (768 + 384 * (directus_processes() - 1)) * MIB,
            "environment": {
                "KEY": credentials["key"],
                "SECRET": credentials["key"],
                "ADMIN_EMAIL": "runtime@example.com",
                "ADMIN_PASSWORD": credentials["admin"],
                "DB_CLIENT": "pg",
                "DB_HOST": "cms-database",
                "DB_PORT": "5432",
                "DB_DATABASE": "openmates",
                "DB_USER": "openmates",
                "DB_PASSWORD": credentials["database"],
                "INTERNAL_API_SHARED_TOKEN": credentials["internal"],
                **(
                    {"TEAM_STORAGE_BILLING_ENABLED": team_billing_flag}
                    if team_billing_flag is not None
                    else {}
                ),
                **(
                    {"OPENMATES_DEPLOYMENT_MODE": "official_cloud"}
                    if team_legacy_cms_guard
                    else {}
                ),
                "PUBLIC_URL": "http://localhost:8055",
                "CACHE_ENABLED": "false",
                "TELEMETRY": "false",
                **directus_process_environment(directus_processes(), credentials["cache"]),
            },
            "volumes": ["uploads:/directus/uploads"],
            "ports": ["8055:8055"],
            "depends_on": {
                "cms-database": {"condition": "service_healthy"},
                **({"cache": {"condition": "service_healthy"}} if directus_processes() > 1 else {}),
            },
        },
        "cms-setup": {
            "build": {"context": f"{SOURCE}/backend/core/directus/setup"},
            "image": "openmates-ci-setup:local",
            "mem_limit": 512 * MIB,
            "environment": {
                "DATABASE_ADMIN_EMAIL": "runtime@example.com",
                "DATABASE_ADMIN_PASSWORD": credentials["admin"],
                "ADMIN_EMAIL": "runtime@example.com",
                "ADMIN_PASSWORD": credentials["admin"],
                "DIRECTUS_TOKEN": credentials["directus"],
                "INTERNAL_API_SHARED_TOKEN": credentials["internal"],
                "SCHEMAS_DIR": "/usr/src/app/schemas",
                "DB_HOST": "cms-database",
                "DB_DATABASE": "openmates",
                "DB_USER": "openmates",
                "DB_PASSWORD": credentials["database"],
                "CI_FAST_SCHEMA_SETUP": "1",
            },
            "volumes": [
                f"{SOURCE}/backend/core/directus/schemas:/usr/src/app/schemas:ro",
                f"{SOURCE}/backend/core/directus/setup:/usr/src/app/migrations:ro",
                f"{SOURCE}/backend/core/directus/setup/setup_schemas.py:/usr/src/app/setup_schemas.py:ro",
                f"{SOURCE}/backend/core/directus/setup/accountability_policy.py:/usr/src/app/accountability_policy.py:ro",
            ],
            "depends_on": {"cms": {"condition": "service_started"}},
        },
        "vault": {
            "image": SCOPED_CODEX_VAULT_IMAGE,
            "mem_limit": 512 * MIB,
            "environment": {
                "VAULT_DEV_ROOT_TOKEN_ID": credentials["vault"],
                "GOMEMLIMIT": "384MiB",
                "VAULT_DEV_LISTEN_ADDRESS": "0.0.0.0:8200",
            },
            "command": ["server", "-dev", "-log-level=warn"],
            "cap_add": ["IPC_LOCK"],
            "healthcheck": {
                "test": [
                    "CMD",
                    "wget",
                    "-q",
                    "--spider",
                    "http://127.0.0.1:8200/v1/sys/health",
                ],
                "interval": "3s",
                "timeout": "3s",
                "retries": 30,
            },
        },
        "vault-init": {
            "image": "openmates-ci-api:local",
            # This one-shot job prepares handoffs for the core and upload UIDs.
            "user": "0:0",
            "mem_limit": 128 * MIB,
            "command": ["python", "-c", VAULT_INITIALIZE],
            "environment": {
                "VAULT_TOKEN": credentials["vault"],
                "INTERNAL_API_SHARED_TOKEN": credentials["internal"],
                "CI_API_UID": str(api_uid),
                "CI_API_GID": str(api_gid),
            },
            "volumes": ["vault-tokens:/vault-data"],
            "depends_on": {"vault": {"condition": "service_healthy"}},
        },
    }
    if mail_capture:
        services["mailpit"] = {
            "image": MAILPIT_IMAGE,
            "mem_limit": 128 * MIB,
            "environment": {"MP_MAX_MESSAGES": "1000"},
        }
        for name in ("api", "core-worker"):
            services[name]["depends_on"]["mailpit"] = {"condition": "service_started"}
    if object_storage or codex_real_inference or codex_web_voice:
        # Bootstrap the local push fixture before API startup so the exact
        # provider inventory does not depend on the API creating it at runtime.
        services["vault-init"]["environment"]["CI_VAULT_SEED_VAPID"] = "1"
    if object_storage:
        # Real S3 SDK operations hit a disposable store, never shared buckets.
        services["object-storage"] = {
            "image": "chrislusf/seaweedfs@sha256:0a94aac557ead0a6b3350df86b2d4fea0a5793590e1fbf5f35d41cac0dc22b40",
            "command": ["mini", "-dir=/data", "-s3.port=9000"],
            "environment": {
                "AWS_ACCESS_KEY_ID": credentials["storage_key"],
                "AWS_SECRET_ACCESS_KEY": credentials["storage_secret"],
                "S3_BUCKET": "ci-probe",
            },
            "volumes": ["object-storage:/data"],
            "ports": ["127.0.0.1:9000:9000"],
            "networks": {"default": {"aliases": ["storage.ci.test"]}},
            "mem_limit": 512 * MIB,
            "healthcheck": {
                "test": [
                    "CMD-SHELL",
                    "curl -sS -o /dev/null -w '%{http_code}' http://localhost:9000/ | grep -q '^403$'",
                ],
                "interval": "3s",
                "timeout": "3s",
                "retries": 30,
            },
        }
        for name in ("api", "core-worker"):
            services[name]["depends_on"]["object-storage"] = {
                "condition": "service_healthy"
            }
        services["vault-init"]["environment"].update(
            CI_STORAGE_ACCESS_KEY=credentials["storage_key"],
            CI_STORAGE_SECRET_KEY=credentials["storage_secret"],
        )
    if uploads:
        services["vault-init"]["environment"]["CI_UPLOADS"] = "1"
        # The API image may be reused when only upload code changes. The init
        # script must import the candidate's token setup and renewal modules.
        services["vault-init"]["volumes"].append(f"{SOURCE}/backend:/app/backend:ro")
        services["vault-init"]["volumes"].append("upload-vault-token:/app/app-data")
        services["clamav"] = {
            "image": "clamav/clamav-debian@sha256:5037bae34bf7566052d18f30be1e351155bfce845a583f0c08027f9fcaa44b5d",
            "environment": {
                "CLAMAV_NO_FRESHCLAMD": "false",
                "CLAMAV_NO_CLAMD": "false",
                "CLAMAV_NO_MILTERD": "true",
            },
            "volumes": ["clamav-db:/var/lib/clamav"],
            "mem_limit": 2048 * MIB,
            "healthcheck": {
                "test": ["CMD", "/usr/local/bin/clamdcheck.sh"],
                "interval": "10s",
                "timeout": "10s",
                "retries": 30,
                "start_period": "120s",
            },
        }
        services["uploads"] = {
            "image": "openmates-ci-upload:local",
            "build": {"context": SOURCE, "dockerfile": "backend/upload/Dockerfile"},
            "environment": {
                **common,
                "CLAMAV_HOST": "clamav",
                "CLAMAV_PORT": "3310",
                "UPLOADS_APP_INTERNAL_PORT": "8000",
                "DEV_CORE_API_URL": "http://api:8000",
                "PROD_CORE_API_URL": "http://api:8000",
                "DEV_INTERNAL_API_SHARED_TOKEN": credentials["internal"],
                "PROD_INTERNAL_API_SHARED_TOKEN": credentials["internal"],
            },
            "volumes": [
                f"{SOURCE}/backend:/app/backend:ro",
                f"{SOURCE}/backend/apps/base_app.py:/app/apps/base_app.py:ro",
                f"{SOURCE}/backend/apps/base_skill.py:/app/apps/base_skill.py:ro",
                f"{SOURCE}/backend/shared/python_schemas:/app/backend_shared/python_schemas:ro",
                f"{SOURCE}/backend/shared/python_utils:/app/backend_shared/python_utils:ro",
                f"{SOURCE}/config/media_encryption_rollout.yml:/app/config/media_encryption_rollout.yml:ro",
                f"{SOURCE}/backend/upload/vault/wait-for-vault.sh:/app/wait-for-vault.sh:ro",
                {
                    "type": "volume",
                    "source": "upload-vault-token",
                    "target": "/vault-data",
                    "read_only": True,
                    "volume": {"nocopy": True},
                },
            ],
            "ports": ["127.0.0.1:8001:8000"],
            "mem_limit": 1024 * MIB,
            "depends_on": {
                "clamav": {"condition": "service_healthy"},
                "object-storage": {"condition": "service_healthy"},
                "vault-init": {"condition": "service_completed_successfully"},
                "api": {"condition": "service_healthy"},
            },
            "healthcheck": {
                "test": ["CMD", "curl", "-f", "http://localhost:8000/health"],
                "interval": "5s",
                "timeout": "5s",
                "retries": 30,
            },
        }
    if storage_accountability:
        api["environment"].update(
            CI="true",
            OPENMATES_CI_ISOLATED="1",
            OPENMATES_CI_STORAGE_ACCOUNTABILITY="1",
            DB_HOST="cms-database",
            DB_DATABASE="openmates",
            DB_USER="openmates",
            OPENMATES_CI_PRIVATE_HOST_UID=str(os.getuid()),
            OPENMATES_CI_PRIVATE_HOST_GID=str(os.getgid()),
        )
    if ai_fixtures:
        # The real status API must advertise the installed replay engine; no
        # fake provider key or browser response interception is needed.
        api["environment"].update(
            CI="true", OPENMATES_CI_ISOLATED="1", OPENMATES_CI_AI_FIXTURES="1"
        )
        # Existing committed TEST_MOCK fixtures still traverse the real API/worker.
        # The internal network prevents paid providers or shared-server egress.
        ai_worker = deepcopy(worker)
        # Video work stays on the guarded fixture worker. Speech gets its own
        # worker below so audio can begin while the single AI slot is streaming.
        ai_queues = "app_ai,app_ai_routing" + (",app_videos" if voice_camera else "")
        ai_worker["environment"].update(
            CI="true",
            OPENMATES_CI_ISOLATED="1",
            OPENMATES_CI_AI_FIXTURES="1",
            CELERY_QUEUES=ai_queues,
        )
        if rust_owned_send_gate:
            # Runner-private Redis controls only; no public route or provider access.
            ai_worker["environment"]["OPENMATES_CI_RUST_OWNED_SEND_GATE"] = "1"
        ai_worker["command"] = [
            part.replace(f"--queues={QUEUES}", f"--queues={ai_queues}")
            for part in worker["command"]
        ]
        ai_worker["mem_limit"] = 1536 * MIB
        services["ai-worker"] = ai_worker
        if voice_camera:
            speech_worker = deepcopy(ai_worker)
            speech_worker["environment"]["CELERY_QUEUES"] = "app_music"
            speech_worker["command"] = [
                part.replace(f"--queues={ai_queues}", "--queues=app_music")
                for part in ai_worker["command"]
            ]
            services["speech-worker"] = speech_worker
        if storage_capacity:
            ai_worker["command"] = [
                part.replace(
                    "--concurrency=1",
                    f"--concurrency={TARGET_SLOTS_PER_WORKER if capacity_target else capacity_concurrency}",
                )
                for part in ai_worker["command"]
            ]
            if capacity_target:
                for index in range(1, TARGET_SLOTS // TARGET_SLOTS_PER_WORKER):
                    services[f"ai-worker-{index:03d}"] = deepcopy(ai_worker)
    if detached_docs:
        # The signed recovery scenario dispatches the actual local DOCX worker.
        # It generates no paid provider output and uses the isolated Vault/S3.
        docs_queues = f"{QUEUES},app_docs"
        worker["environment"]["CELERY_QUEUES"] = docs_queues
        worker["command"] = [
            part.replace(f"--queues={QUEUES}", f"--queues={docs_queues}")
            for part in worker["command"]
        ]
    if isolate_backend:
        api.pop("ports")
        services["cms"].pop("ports")
        services["runner-gateway"] = {
            "image": "openmates-ci-api:local",
            "user": "1000:1000",
            "command": ["python", "/ci_tcp_gateway.py"],
            "environment": {"OPENMATES_CI_GATEWAY": "github-isolated"},
            "volumes": [
                str(Path(__file__).with_name("ci_tcp_gateway.py").resolve())
                + ":/ci_tcp_gateway.py:ro"
            ],
            "ports": ["127.0.0.1:8000:8000", "127.0.0.1:8055:8055"],
            "networks": ["default", "ingress"],
            "mem_limit": 64 * MIB,
        }
        if mail_capture:
            services["runner-gateway"]["ports"].append("127.0.0.1:8025:8025")
            services["runner-gateway"]["environment"]["OPENMATES_CI_MAIL_CAPTURE"] = "1"

    if public_provider:
        services["runner-gateway"]["environment"][
            "OPENMATES_CI_PUBLIC_PROVIDER_PROXY"
        ] = "1"
        for service in (api, worker, services["ai-worker"]):
            service["environment"]["HTTPS_PROXY"] = "http://runner-gateway:3128"
        # Port3128 is internal only. All other provider authorities are denied;
        # API/AI workers still cannot use direct outbound network connections.

    if real_inference:
        # Real providers, dev-only keys (TASK-5616). The AI worker has no replay
        # fixtures; every HTTPS request leaves only through the gateway's
        # allowlist of the providers whose keys the throwaway Vault holds.
        ai_worker = deepcopy(worker)
        ai_worker["environment"]["CELERY_QUEUES"] = REAL_INFERENCE_AI_QUEUES
        ai_worker["command"] = [
            part.replace(f"--queues={QUEUES}", f"--queues={REAL_INFERENCE_AI_QUEUES}")
            for part in worker["command"]
        ]
        ai_worker["mem_limit"] = 1536 * MIB
        services["ai-worker"] = ai_worker
        provider_services = [api, worker, ai_worker]
        if worker_benchmark:
            benchmark.configure_workers(services, worker, worker_benchmark, MIB)
            speech = services[benchmark.speech_worker(worker_benchmark)]
            provider_services = [api, services["ai-worker"], services["core-worker"]]
            if worker_benchmark == "baseline":
                provider_services.extend((speech, services["routing-worker"]))
            # Realtime voice calls synthesize inside the inference task. The
            # baseline also needs the separate consumer for queued speech.
            for service in (api, services["ai-worker"], speech):
                service["environment"].update(
                    CI="true", OPENMATES_CI_ISOLATED="1", OPENMATES_CI_REAL_WEB_VOICE="1",
                    **REAL_WEB_VOICE_FAST_PATH,
                )
        elif codex_web_voice:
            speech_worker = deepcopy(ai_worker)
            speech_worker["environment"]["CELERY_QUEUES"] = "app_music"
            speech_worker["command"] = [
                part.replace(f"--queues={REAL_INFERENCE_AI_QUEUES}", "--queues=app_music")
                for part in speech_worker["command"]
            ]
            services["speech-worker"] = speech_worker
            provider_services.append(speech_worker)
            # Live-call speech is synthesized inside the inference task.
            for service in (api, speech_worker, services["ai-worker"]):
                service["environment"].update(
                    CI="true", OPENMATES_CI_ISOLATED="1", OPENMATES_CI_REAL_WEB_VOICE="1",
                    **REAL_WEB_VOICE_FAST_PATH,
                )
                if os.environ.get("CI_CASE_TITLE") in benchmark.PRODUCTION_PATH_CASES:
                    service["environment"]["OPENMATES_DEV_WARM_PROJECT_TRANSPORT"] = "false"
                if os.environ.get("CI_CASE_TITLE") in benchmark.VOICE_ENGINE_CASES:
                    service["environment"]["OPENMATES_FAST_VOICE_DIRECT_ANSWER"] = "1"
                    # The case starts a stand-in there, so the call model also writes pictures.
                    service["environment"].update(
                        OPENMATES_TIMELINE_SERVICE_URL="http://127.0.0.1:8095",
                        OPENMATES_TIMELINE_SERVICE_TOKEN=secrets.token_hex(32),
                    )
        elif not codex_real_inference:
            # Image skills and Code Run jobs (a Project turn's test run) run on
            # a separate worker so the AI worker can wait for their same-turn
            # outcome. Terminal text tests do not use it.
            images_worker = deepcopy(ai_worker)
            media_queues = f"{REAL_INFERENCE_IMAGE_QUEUES},app_videos" if catalog_video else REAL_INFERENCE_IMAGE_QUEUES
            images_worker["environment"]["CELERY_QUEUES"] = media_queues
            images_worker["command"] = [
                part.replace(
                    f"--queues={REAL_INFERENCE_AI_QUEUES}",
                    f"--queues={media_queues}",
                )
                for part in ai_worker["command"]
            ]
            services["images-worker"] = images_worker
            provider_services.append(images_worker)
        services["runner-gateway"]["environment"]["OPENMATES_CI_REAL_INFERENCE_PROXY"] = (
            CODEX_WEB_VOICE_POLICY if codex_web_voice else "codex" if codex_real_inference else "1"
        )
        for service in provider_services:
            service["environment"]["HTTPS_PROXY"] = "http://runner-gateway:3128"
            service["environment"]["OPENMATES_CI_REAL_INFERENCE"] = "1"
            # Same test-model tiers as the specs (backend/shared/testing/real_inference_models.json):
            # the backend pins them to their host; an empty override means the file.
            service["environment"]["OPENMATES_TEST_MODELS"] = "${OPENMATES_TEST_MODELS:-}"
            if not (codex_real_inference or codex_web_voice):
                # Resolved from the start step by name, like the provider keys.
                service["environment"]["E2B_PROJECT_SANDBOX_TEMPLATE"] = (
                    "${" + REAL_INFERENCE_SANDBOX_TEMPLATE + ":-}"
                )
        vault_init = services["vault-init"]["environment"]
        if codex_real_inference or codex_web_voice:
            vault_init["CI_CODEX_VAULT_PRESEEDED"] = "1"
            services["vault"]["environment"].update(
                VAULT_ADDR="http://127.0.0.1:8200",
                VAULT_TOKEN=credentials["vault"],
            )
        elif not private_cloud:
            # The combined billing journey (private cloud + live replies) seeds the
            # keyed providers into the disposable Vault in the protected seed step,
            # like the sandbox payment values, so no key name enters the profile.
            vault_init["CI_REAL_INFERENCE"] = "1"
            vault_init["CI_REAL_INFERENCE_PROVIDERS"] = json.dumps(REAL_INFERENCE_PROVIDERS)
            for _field, name in REAL_INFERENCE_PROVIDERS.values():
                # The frozen generic lane loads its provider environment by name.
                vault_init[name] = None

    if private_cloud:
        services["runner-gateway"]["environment"]["OPENMATES_CI_PRIVATE_CLOUD_PROXY"] = "1"
        overlay_mount = f"{overlay}:/app/openmatescloud:ro"
        for name, service in services.items():
            if f"{SOURCE}/backend:/app/backend:ro" not in service.get("volumes", []):
                continue
            service["volumes"] = [*service["volumes"], overlay_mount]
            service["environment"] = {
                **service["environment"],
                **PRIVATE_CLOUD_OVERLAY_ENV,
                # Official-cloud billing needs the runtime witnesses to agree: the
                # hosting domain (first non-local frontend URL) must be an official
                # development subdomain. The address is only a configuration value in
                # this isolated stack; nothing resolves or is exposed through it.
                "FRONTEND_URLS": PRIVATE_CLOUD_FRONTEND_URLS,
                "CI": "true",
                "OPENMATES_CI_ISOLATED": "1",
                "OPENMATES_CI_PRIVATE_CLOUD": "1",
                "HTTPS_PROXY": "http://runner-gateway:3128",
            }
        # Provider values are seeded into the disposable Vault by the protected
        # seed step and then loaded from it; the start step carries none.
        services["vault-init"]["environment"]["CI_CODEX_VAULT_PRESEEDED"] = "1"
        services["vault"]["environment"].update(
            VAULT_ADDR="http://127.0.0.1:8200",
            VAULT_TOKEN=credentials["vault"],
        )
        if __package__:
            from .ci_rust_billing import configure_rust_billing
        else:
            from ci_rust_billing import configure_rust_billing
        configure_rust_billing(services, Path(SOURCE), credentials["database"])

    if workflows or workflow_runtime:
        workflow_queues = QUEUES + ",workflow"
        worker["environment"]["CELERY_QUEUES"] = workflow_queues
        worker["command"] = [
            part.replace(f"--queues={QUEUES}", f"--queues={workflow_queues}")
            for part in worker["command"]
        ]
        scheduler = deepcopy(worker)
        scheduler["command"] = ["python", "-c", WORKFLOW_SCHEDULER]
        # Celery beat imports celery_config and the task modules (the worker needs
        # ~360 MiB); 128 MiB was OOM-killed seconds after a restart with the Rust
        # data layer environment, which surfaced as "private service is missing".
        scheduler["mem_limit"] = 384 * MIB
        services["workflow-scheduler"] = scheduler
    services["fixture-init"] = {
        "image": "openmates-ci-api:local",
        "user": "0:0",
        "environment": {"CI_API_USER": api_user},
        "mem_limit": 128 * MIB,
        "command": [
            "sh",
            "-ec",
            'cp -a /candidate-fixtures/. /fixtures/ && '
            'chown -hR "$$CI_API_USER" /fixtures && '
            'chown "$$CI_API_USER" /runtime-logs /backend-logs /recommendations',
        ],
        # Runtime images can be reused while the candidate adds replay cassettes.
        # Seed from the verified checkout, keeping the shared writable volume.
        "volumes": [
            "api-cache:/fixtures",
            "api-logs:/runtime-logs",
            "backend-logs:/backend-logs",
            "apps-recommendations-data:/recommendations",
            f"{SOURCE}/backend/apps/ai/testing/api_cache:/candidate-fixtures:ro",
        ],
    }
    volumes = {}
    for service in services.values():
        service.update(
            labels={"org.openmates.source": source_hash},
            extra_hosts={
                "api.dev.openmates.org": SHARED_DEV_SINK,
                "app.dev.openmates.org": SHARED_DEV_SINK,
            },
            restart="no",
            pids_limit=512,
            logging={
                "driver": "json-file",
                "options": {"max-size": "5m", "max-file": "2"},
            },
        )
        mounts = []
        for mount in service.get("volumes", []):
            if isinstance(mount, dict):
                volumes[mount["source"]] = {}
                mounts.append(mount)
            elif not mount.startswith("/"):
                name, target = mount.split(":", 1)
                volumes[name] = {}
                mounts.append(
                    {
                        "type": "volume",
                        "source": name,
                        "target": target,
                        "volume": {"nocopy": True},
                    }
                )
            else:
                mounts.append(mount)
        if mounts:
            service["volumes"] = mounts
    volumes["apps-recommendations-data"]["labels"] = {
        "openmates.backup.exclude": "true"
    }
    if telemetry_proxy:
        # Only the telemetry boundary spec needs to reach the proxy body read.
        # The absent collector stays inside the disposable network; no operator
        # credentials are loaded, and normal unreachable-backend handling applies.
        api["environment"] = {
            **api["environment"],
            "OPENOBSERVE_ROOT_EMAIL": "telemetry-fixture@example.com",
            "OPENOBSERVE_ROOT_PASSWORD": secrets.token_hex(24),
        }
    profile = {"name": "openmates-ci", "services": services, "volumes": volumes}
    if isolate_backend and object_storage:
        services["object-storage"]["networks"]["ingress"] = {}
    if isolate_backend and uploads:
        for name in ("uploads", "clamav"):
            services[name]["networks"] = ["default", "ingress"]
    if isolate_backend:
        profile["networks"] = {"default": {"internal": True}, "ingress": {}}
    if web_read_fixture:
        # Only this opt-in spec may reach the controlled HTTPS origin. Its
        # public-shaped subnet is wholly internal: no external route or proxy.
        if __package__:
            from .ci_web_read_fixture import ADDRESS, HOSTNAME, SUBNET
        else:
            from ci_web_read_fixture import ADDRESS, HOSTNAME, SUBNET
        fixture_dir = str(Path(SOURCE) / "test-results/ci-private/web-read-tls")
        profile["networks"]["web-read-fixture"] = {
            "internal": True,
            "ipam": {"config": [{"subnet": SUBNET}]},
        }
        api["networks"] = ["default", "web-read-fixture"]
        api["extra_hosts"][HOSTNAME] = ADDRESS
        api["environment"]["SSL_CERT_FILE"] = "/ci-web-read/ca.pem"
        api["volumes"].append(f"{fixture_dir}/ca.pem:/ci-web-read/ca.pem:ro")
        api["depends_on"]["web-read-origin"] = {"condition": "service_healthy"}
        services["web-read-origin"] = {
            "image": "openmates-ci-api:local",
            "user": f"{os.getuid()}:{os.getgid()}",
            "command": ["python", "/ci_web_read_fixture.py", "serve", "/tls"],
            "environment": {"OPENMATES_CI_WEB_READ_FIXTURE": "github-isolated"},
            "volumes": [
                f"{Path(__file__).with_name('ci_web_read_fixture.py').resolve()}:/ci_web_read_fixture.py:ro",
                f"{fixture_dir}:/tls:ro",
            ],
            "networks": {"web-read-fixture": {"ipv4_address": ADDRESS}},
            "ports": ["127.0.0.1:8443:443"],
            "mem_limit": 96 * MIB,
            "pids_limit": 64,
            "restart": "no",
            "healthcheck": {
                "test": [
                    "CMD",
                    "python",
                    "-c",
                    "import ssl,urllib.request; c=ssl.create_default_context(cafile='/tls/ca.pem'); "
                    "r=urllib.request.urlopen('https://read-page.ci.test/__health',context=c,timeout=3); assert r.status==200",
                ],
                "interval": "2s",
                "timeout": "5s",
                "retries": 20,
            },
            "extra_hosts": {HOSTNAME: ADDRESS},
            "labels": {"org.openmates.source": source_hash},
        }
    return profile


COMPOSE_PATH = Path(SOURCE) / "test-results/ci-private/compose.json"


def require_runner():
    dedicated_capacity = (
        os.environ.get("RUNNER_ENVIRONMENT") == "self-hosted"
        and os.environ.get("OPENMATES_CI_CAPACITY_DEDICATED") == "1"
        and json.loads(os.environ.get("CI_SPECS_JSON", "[]"))
        == ["storage-capacity-target.spec.ts"]
    )
    # A single-use E2B overflow runner (scripts/ci_e2b_runner.py) is a disposable
    # sandbox like a hosted runner; ci_results admits its evidence only when
    # GitHub's job record names the runner the coordinator registered.
    e2b_overflow = os.environ.get(
        "RUNNER_ENVIRONMENT"
    ) == "self-hosted" and os.environ.get("RUNNER_NAME", "").startswith("openmates-e2b-")
    if os.environ.get("GITHUB_ACTIONS") != "true" or (
        os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted"
        and not dedicated_capacity
        and not e2b_overflow
    ):
        raise RuntimeError(
            "Isolated stacks require GitHub-hosted, dedicated capacity or E2B overflow runners"
        )


def container_memory_peak(container_id: str) -> int | None:
    """Peak bytes of one container's cgroup (v2), when the runner exposes it."""
    for scope in (f"system.slice/docker-{container_id}.scope", f"docker/{container_id}"):
        peak = Path("/sys/fs/cgroup") / scope / "memory.peak"
        if peak.is_file():
            return int(peak.read_text(encoding="ascii").strip())
    return None


def record_container_memory(path: Path) -> None:
    """Write each service's current and peak memory before the stack stops.

    Only service names and byte counts are written. A runner that cannot read
    them leaves the file out; the stop itself never depends on it.
    """
    docker = (["/usr/bin/docker", "--host", "unix:///var/run/docker.sock"]
              if scoped_codex_run() else ["docker"])
    try:
        listed = compose("ps", "-q", capture=True, timeout=20)
        ids = listed.stdout.split() if listed is not None else []
        if not ids:
            return
        listing = subprocess.run(
            [*docker, "inspect", "--format",
             '{{.Id}} {{index .Config.Labels "com.docker.compose.service"}}', *ids],
            check=True, text=True, capture_output=True, timeout=20,
        ).stdout
        stats = subprocess.run(
            [*docker, "stats", "--no-stream", "--no-trunc", "--format", "{{.ID}} {{.MemUsage}}", *ids],
            check=True, text=True, capture_output=True, timeout=60,
        ).stdout
    except (subprocess.SubprocessError, OSError):
        return
    current = {line.split(" ", 1)[0]: line.split(" ", 1)[1].split(" / ")[0].strip()
               for line in stats.splitlines() if " " in line}
    services = {}
    for line in listing.splitlines():
        container_id, _, service = line.partition(" ")
        try:
            peak = container_memory_peak(container_id)
        except (OSError, ValueError):
            peak = None
        services[service or container_id[:12]] = {"current": current.get(container_id), "peak_bytes": peak}
    path.write_text(json.dumps({"services": services}, indent=2, sort_keys=True), encoding="utf-8")


def compose(*args, capture=False, timeout=90, input_text=None):
    require_runner()
    scoped = scoped_codex_run()
    command = ["docker", "compose"]
    if scoped:
        command = [
            "/usr/bin/docker", "--host", "unix:///var/run/docker.sock", "compose",
            "--env-file", "/dev/null", "--project-name", "openmates-ci",
        ]
    return subprocess.run(
        [*command, "-f", str(COMPOSE_PATH), *args],
        cwd=COMPOSE_PATH.parent if scoped else SOURCE,
        check=True,
        text=True,
        capture_output=capture or scoped,
        timeout=timeout,
        input=input_text,
    )


def data_layer_sql(sql: str, single_transaction: bool) -> str:
    """Run SQL from stdin as the database owner of the isolated stack."""
    flags = ["--single-transaction"] if single_transaction else []
    return compose(
        "exec", "-T", "cms-database", "psql", "-X", "-At", "-v", "ON_ERROR_STOP=1",
        *flags, "-U", "openmates", "-d", "openmates", "-f", "-",
        capture=True, timeout=300, input_text=sql,
    ).stdout


def load_data_layer_module():
    try:
        from scripts import ci_data_layer
    except ModuleNotFoundError:
        import ci_data_layer
    return ci_data_layer


def enable_data_layer() -> None:
    """Opt-in: route the isolated backend's data access to the Rust data layer."""
    ci_data_layer = load_data_layer_module()
    ci_data_layer.enable(
        json.loads(COMPOSE_PATH.read_text()), SOURCE,
        compose=compose,
        write_profile=lambda profile: (COMPOSE_PATH.write_text(json.dumps(profile)), COMPOSE_PATH.chmod(0o600)),
        run_sql=data_layer_sql, environ=os.environ,
    )


def docker_output(args, **kwargs):
    if scoped_codex_run():
        args = ["/usr/bin/docker", "--host", "unix:///var/run/docker.sock", *args[1:]]
        kwargs["stderr"] = subprocess.PIPE
    return subprocess.check_output(args, **kwargs)


def scoped_vault_container() -> str:
    container = compose("ps", "-q", "vault", capture=True, timeout=20).stdout.strip()
    if not re.fullmatch("[a-f0-9]{12,64}", container):
        raise RuntimeError("Pinned disposable Vault container is absent")
    reported = docker_output(
        ["docker", "inspect", "--format",
         "{{.Image}} {{.Config.Image}} {{.State.Running}}", container],
        text=True, timeout=20,
    ).strip()
    image_id = docker_output(
        ["docker", "image", "inspect", "--format", "{{.Id}}", SCOPED_CODEX_VAULT_IMAGE],
        text=True, timeout=20,
    ).strip()
    if not re.fullmatch("sha256:[a-f0-9]{64}", image_id) or reported != (
        f"{image_id} {SCOPED_CODEX_VAULT_IMAGE} true"
    ):
        raise RuntimeError("Disposable Vault is not running the pinned image")
    return container


def scoped_vault_command(container: str, *args: str, payload: dict | None = None) -> str:
    # Only the digest-pinned Vault CLI receives provider data. Its stdin is
    # transient; Docker arguments, inspection metadata and Compose are keyless.
    command = ["/usr/bin/docker", "--host", "unix:///var/run/docker.sock", "exec"]
    if payload is not None:
        command.append("-i")
    result = subprocess.run(
        [*command, container, "vault", *args],
        input=json.dumps(payload) if payload is not None else None,
        stdin=subprocess.DEVNULL if payload is None else None,
        capture_output=True, text=True, check=True, timeout=25,
    )
    return result.stdout


def seed_scoped_vault(provider_values: dict[str, dict[str, str]]) -> None:
    compose("up", "-d", "--no-build", "--wait", "--wait-timeout", "120", "vault", timeout=180)
    container = scoped_vault_container()
    scoped_vault_command(container, "write", "sys/mounts/kv", "-", payload={
        "type": "kv", "options": {"version": "2"},
    })
    for provider, fields in provider_values.items():
        scoped_vault_command(container, "write", f"kv/data/providers/{provider}", "-",
                             payload={"data": fields})


def verify_scoped_vault_provider_namespace(providers: dict, *, seeded_only: bool = False) -> None:
    container = scoped_vault_container()
    names = json.loads(scoped_vault_command(container, "list", "-format=json", "kv/metadata/providers"))
    expected = set(providers)
    if not seeded_only:
        expected.update(("core_server", "vapid"))
    if not isinstance(names, list) or any(not isinstance(item, str) for item in names):
        raise RuntimeError("Disposable Vault provider inventory is invalid")
    if sorted(names) != sorted(expected):
        raise RuntimeError("Disposable Vault provider inventory does not match the scoped profile")


def start_stack(*, compose_runner=None, sleep=time.sleep, retain_output=True):
    """Start once, retrying only bounded registry/network pull failures."""
    compose_runner = compose if compose_runner is None else compose_runner
    attempts = len(STACK_START_RETRY_DELAYS) + 1
    for attempt in range(attempts):
        try:
            result = compose_runner(
                "up",
                "-d",
                "--no-build",
                "--wait",
                "--wait-timeout",
                "600",
                capture=True,
                timeout=720,
            )
        except subprocess.CalledProcessError as exc:
            stdout = exc.stdout or exc.output or ""
            stderr = exc.stderr or ""
            if retain_output and stdout:
                sys.stdout.write(stdout)
            if retain_output and stderr:
                sys.stderr.write(stderr)
            combined = stdout + "\n" + stderr
            if attempt >= len(
                STACK_START_RETRY_DELAYS
            ) or not TRANSIENT_REGISTRY_FAILURE.search(combined):
                raise
            delay = STACK_START_RETRY_DELAYS[attempt]
            print(
                f"Transient container registry failure; retrying isolated stack start "
                f"in {delay}s ({attempt + 2}/{attempts}).",
                file=sys.stderr,
            )
            sleep(delay)
            continue
        if retain_output and result.stdout:
            sys.stdout.write(result.stdout)
        if retain_output and result.stderr:
            sys.stderr.write(result.stderr)
        return result
    raise AssertionError("unreachable")


def apply_prepared_schema(profile: dict, runtime_evidence: dict) -> bool:
    """Select the compatible schema image without sharing a database or volume."""
    schema_image = next(
        (
            image
            for image in runtime_evidence.get("images", [])
            if image.get("kind") == "schema" and image.get("reused") is True
        ),
        None,
    )
    if not schema_image:
        return False
    if (
        schema_image.get("bundle_format") != SCHEMA_BUNDLE_FORMAT
        or schema_image.get("restore_semantics") != SCHEMA_RESTORE_SEMANTICS
    ):
        return False
    services = profile["services"]
    services["cms-database"]["image"] = "openmates-ci-database:local"
    services["cms-setup"]["environment"].update(
        CI_PREPARED_SCHEMA="1",
        CI_PREPARED_SCHEMA_ADMIN_PASSWORD=PREPARED_SCHEMA_ADMIN_PASSWORD,
    )
    return True


def select_runtime_profile() -> bool:
    evidence_path = Path(SOURCE) / "test-results/ci-runtime-images.json"
    if not evidence_path.is_file() or not COMPOSE_PATH.is_file():
        return False
    profile = json.loads(COMPOSE_PATH.read_text())
    evidence = json.loads(evidence_path.read_text())
    if not apply_prepared_schema(profile, evidence):
        return False
    COMPOSE_PATH.write_text(json.dumps(profile))
    COMPOSE_PATH.chmod(0o600)
    return True


def startup_service_timings(started_at: float) -> list[dict]:
    """Collect bounded state metadata, excluding environment and health output."""
    containers = compose("ps", "-aq", capture=True, timeout=20).stdout.split()
    if not containers:
        return []
    if len(containers) > 256 or any(
        not re.fullmatch(r"[0-9a-f]{12,64}", item) for item in containers
    ):
        raise RuntimeError("Unexpected isolated container inventory")
    template = (
        '{"service":{{json (index .Config.Labels "com.docker.compose.service")}},'
        '"started":{{json .State.StartedAt}},"finished":{{json .State.FinishedAt}},'
        '"status":{{json .State.Status}},"exit_code":{{json .State.ExitCode}},'
        '"health":{{if .State.Health}}{{json .State.Health.Status}}{{else}}null{{end}}}'
    )
    output = docker_output(
        ["docker", "inspect", "--format", template, *containers], text=True, timeout=20
    )
    allowed = set(json.loads(COMPOSE_PATH.read_text())["services"])
    result = []
    for line in output.splitlines():
        state = json.loads(line)
        if state["service"] not in allowed:
            raise RuntimeError("Unexpected service in isolated container inventory")
        item = {key: state[key] for key in ("service", "status", "exit_code", "health")}
        if scoped_codex_run() and (
            item["status"] not in {"created", "running", "paused", "restarting", "removing", "exited", "dead"}
            or item["health"] not in {None, "starting", "healthy", "unhealthy"}
            or type(item["exit_code"]) is not int or not 0 <= item["exit_code"] <= 255
        ):
            raise ValueError("Unexpected isolated container status")
        timestamps = {}
        for field in ("started", "finished"):
            value = datetime.fromisoformat(
                state[field].replace("Z", "+00:00")
            ).timestamp()
            if value >= started_at:
                timestamps[field] = value
                item[field + "_after_stack_seconds"] = round(value - started_at, 3)
        if "started" in timestamps and "finished" in timestamps:
            item["execution_seconds"] = round(
                timestamps["finished"] - timestamps["started"], 3
            )
        result.append(item)
    return sorted(result, key=lambda item: item["service"])


def start_with_evidence(scoped_providers=None):
    """Retain useful phase timings even when a disposable bootstrap fails."""
    begin = time.time()
    selected = select_runtime_profile()
    selected_at = time.time()
    report = {
        "format_version": 1,
        "schema_mode": "prepared" if selected else "cold",
        "profile_selection_seconds": round(selected_at - begin, 3),
        "run_id": os.environ.get("GITHUB_RUN_ID"),
        "harness_commit": os.environ.get("CI_HARNESS_COMMIT"),
        "outcome": "failed",
    }
    try:
        if scoped_providers is None:
            result = start_stack()
        else:
            report["phase"] = "vault"
            verify_scoped_vault_provider_namespace(scoped_providers, seeded_only=True)
            report["phase"] = "services"
            result = start_stack(retain_output=False)
        report["outcome"] = "ready"
        return result
    finally:
        report["compose_wait_seconds"] = round(time.time() - selected_at, 3)
        try:
            report["services"] = startup_service_timings(selected_at)
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as exc:
            # Timing collection must never replace the actual startup result.
            report["timing_collection_error"] = type(exc).__name__
        destination = Path(SOURCE) / "test-results/ci-startup-phases.json"
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_text(json.dumps(report, indent=2))


def redact_real_inference_logs(output: str, profile: dict, environ) -> str:
    """Keep dev-only provider keys out of uploaded stack logs (TASK-5616).

    The keyed values are replaced when this step has them; per-spec log
    collection runs without them, so real-inference runs also drop outgoing
    request lines and key-shaped tokens and query parameters.
    """
    for _field, name in (
        *REAL_INFERENCE_PROVIDERS.values(), *CODEX_REAL_INFERENCE_PROVIDERS.values(),
        *CODEX_WEB_VOICE_PROVIDERS.values(),
    ):
        value = environ.get(name, "")
        if len(value) > 8:
            output = output.replace(value, "<REDACTED>")
    if profile["services"]["api"]["environment"].get("OPENMATES_CI_REAL_INFERENCE") != "1":
        return output
    output = "\n".join(
        line for line in output.splitlines() if '"name": "httpx"' not in line
    )
    output = re.sub(r"AIza[0-9A-Za-z_\-]{35}", "<REDACTED>", output)
    output = re.sub(r"(?i)([?&](?:key|api_key|apikey)=)[^&\s\"']+", r"\1<REDACTED>", output)
    return re.sub(
        r"(?i)(x-goog-api-key|x-subscription-token|authorization)([\"']?\s*[:=]\s*[\"']?)(bearer\s+)?[^\s\"',}]+",
        r"\1\2<REDACTED>",
        output,
    )


def validate_ai_worker_queues(
    command: list[str], environment_queues: str, *, voice_camera: bool
) -> list[str]:
    """Compare actual worker inputs, retaining only validated queue names."""

    def parse(value: str) -> set[str]:
        if not isinstance(value, str) or not value or len(value) > 1024:
            raise RuntimeError("Isolated AI worker queues are invalid")
        values = value.split(",")
        if any(not re.fullmatch(r"[a-z][a-z0-9_]{0,63}", name) for name in values):
            raise RuntimeError("Isolated AI worker queues are invalid")
        return set(values)

    if not isinstance(command, list) or not all(
        isinstance(part, str) for part in command
    ):
        raise RuntimeError("Isolated AI worker command is invalid")
    declared = []
    for index, part in enumerate(command):
        if part.startswith("--queues="):
            declared.append(part.partition("=")[2])
        elif part in {"--queues", "-Q"}:
            declared.append(command[index + 1] if index + 1 < len(command) else "")
    if len(declared) != 1:
        raise RuntimeError("Isolated AI worker must declare one explicit queue list")
    actual = parse(declared[0])
    if actual != parse(environment_queues):
        raise RuntimeError("Isolated AI worker command and CELERY_QUEUES disagree")
    if voice_camera and not {"app_ai", "app_ai_routing", "app_videos"}.issubset(actual):
        raise RuntimeError(
            "Voice camera fixture worker lacks required AI and video queues"
        )
    return sorted(actual)


def verify_codex_provider_egress(*, web_voice: bool = False) -> None:
    """Confirm the running narrow gateway rejects broader provider authorities."""
    forbidden = (
        "generativelanguage.googleapis.com", "api.search.brave.com",
        *(("openrouter.ai",) if web_voice else ("api.openai.com", "api.mistral.ai", "api.elevenlabs.io")),
    )
    compose(
        "exec", "-T", "api", "python", "-c",
        "import socket\n"
        f"for host in {forbidden!r}:\n"
        "    with socket.create_connection(('runner-gateway', 3128), timeout=3) as conn:\n"
        "        conn.sendall(f'CONNECT {host}:443 HTTP/1.1\\r\\n\\r\\n'.encode())\n"
        "        assert b'403 Forbidden' in conn.recv(256), 'Unexpected provider authority'\n",
        capture=True, timeout=15,
    )


def inspect_ai_worker_queues(container: str, *, voice_camera: bool) -> list[str]:
    """Read only the command and named queue variable, never emit environment."""
    template = (
        "{{json .Config.Cmd}}\n{{range .Config.Env}}"
        '{{if eq (index (split . "=") 0) "CELERY_QUEUES"}}{{println .}}{{end}}{{end}}'
    )
    raw = docker_output(
        ["docker", "inspect", "--format", template, container],
        text=True,
        timeout=10,
    )
    output = [line for line in raw.splitlines() if line]
    if len(output) != 2 or not output[1].startswith("CELERY_QUEUES="):
        raise RuntimeError("Isolated AI worker requires one CELERY_QUEUES value")
    try:
        command = json.loads(output[0])
    except ValueError:
        raise RuntimeError("Isolated AI worker command is invalid") from None
    return validate_ai_worker_queues(
        command, output[1].partition("=")[2], voice_camera=voice_camera
    )


def inspect_speech_worker_queues(container: str) -> list[str]:
    """Prove speech has an independent consumer without the busy AI queue."""
    queues = inspect_ai_worker_queues(container, voice_camera=False)
    if queues != ["app_music"]:
        raise RuntimeError(
            "Voice fixture requires an independent shared-speech queue consumer"
        )
    return queues


def _bounded_scoped_receipt(receipt: Path, max_bytes: int = 2048) -> dict:
    def unique_object(pairs):
        result = dict(pairs)
        if len(result) != len(pairs):
            raise ValueError("Scoped receipt has duplicate fields")
        return result

    with receipt.open("rb") as handle:
        content = handle.read(max_bytes + 1)
    if len(content) > max_bytes:
        raise ValueError("Scoped receipt exceeds its size bound")
    values = json.loads(content, object_pairs_hook=unique_object)
    if not isinstance(values, dict):
        raise ValueError("Scoped receipt has an invalid shape")
    return values


def verify_scoped_timing(receipt: Path, source_commit: str, mode: str | None = None) -> None:
    """Accept only the speech proof's numeric timing schema and exact source."""
    required = {
        "sourceCommit", "lastVoicedToCueMs", "lastVoicedToSubstantiveMs",
        "sampleRate", "sameEncryptedChat",
    }
    milestones = {
        "lastVoicedToFinalTranscriptMs", "lastVoicedToAdmissionMs",
        "lastVoicedToAdmissionAckMs", "lastVoicedToProseStartMs",
        "lastVoicedToMatchingAudioBytesMs", "lastVoicedToPlaybackMs",
        # Browser playback milestones the speech proof records when observed.
        "lastVoicedToVerifiedSilenceMs", "lastVoicedToMediaAppendMs",
        "lastVoicedToMediaPlayingMs", "lastVoicedToPlaybackEndMs",
    }
    if mode:
        required |= {"workerProfile", "concurrentTextFirstTokenMs", "followUpFirstTokenMs", "requests", "errors"}
    values = _bounded_scoped_receipt(receipt)
    if (
        not required <= values.keys() <= required | milestones
        or not re.fullmatch("[a-f0-9]{40}", source_commit)
        or values["sourceCommit"] != source_commit or values["sameEncryptedChat"] is not True
        or type(values["sampleRate"]) is not int or not 8000 <= values["sampleRate"] <= 192000
    ):
        raise ValueError("Scoped voice timing receipt has an invalid identity or shape")

    def elapsed(value):
        return type(value) in (int, float) and 0 <= value <= 45000

    if mode and (
        values["workerProfile"] != mode
        or type(values["requests"]) is not int or values["requests"] != 3
        or type(values["errors"]) is not int or values["errors"] not in (0, 1)
        or not elapsed(values["followUpFirstTokenMs"])
        or (values["concurrentTextFirstTokenMs"] is None and values["errors"] != 1)
        or (values["concurrentTextFirstTokenMs"] is not None
            and (values["errors"] != 0 or not elapsed(values["concurrentTextFirstTokenMs"])))
    ):
        raise ValueError("Scoped worker benchmark receipt has invalid measurements")

    substantive = values["lastVoicedToSubstantiveMs"]
    cue = values["lastVoicedToCueMs"]
    if (
        not elapsed(substantive) or (cue is not None and (not elapsed(cue) or cue > substantive))
        or any(values[field] is not None and not elapsed(values[field])
               for field in milestones & values.keys())
        or ("lastVoicedToPlaybackMs" in values and values["lastVoicedToPlaybackMs"] != substantive)
    ):
        raise ValueError("Scoped voice timing receipt has invalid measurements")


def _scoped_playwright_cases(source: Path, *, allow_missing: bool = False) -> list[Path]:
    output = source
    for part in SCOPED_PLAYWRIGHT_OUTPUT.parts:
        output /= part
        if allow_missing and not output.exists() and not output.is_symlink():
            return []
        if output.is_symlink() or not output.is_dir():
            raise ValueError("Scoped Playwright output directory was not produced")
    entries = tuple(islice(output.iterdir(), 65))
    if len(entries) > 64:
        raise ValueError("Scoped Playwright output directory exceeds its entry bound")
    return [entry for entry in entries if not entry.is_symlink() and entry.is_dir()
            and re.fullmatch("[A-Za-z0-9_-]{1,180}", entry.name)]


def _scoped_proof_file(cases: list[Path], name: str, *, allow_missing: bool = False):
    relative = Path(name)
    matches = [case for case in cases
               if (case / relative).exists() or (case / relative).is_symlink()]
    if not matches and allow_missing:
        return None, None
    if len(matches) != 1:
        raise ValueError("Expected one scoped proof file for each approved name")
    case = matches[0]
    path = case
    for part in relative.parts:
        path /= part
        if path.is_symlink():
            raise ValueError("Scoped proof file must have regular parent paths")
    if not path.is_file() or not 0 < path.stat().st_size <= 256 * MIB:
        raise ValueError("Scoped proof file is empty or exceeds its size bound")
    return case, path


QUALITY_ANSWERS = "quality-answers.json"
QUALITY_ANSWER_FIELDS = {"id": 40, "path": 16, "heard": 600, "firstSpoken": 2000, "answer": 6000, "model": 200}
CREDENTIAL_SHAPE = re.compile(r"sk-|sk_|Bearer |eyJ|hvs\.|AKIA|gh[pousr]_|-----BEGIN|[A-Za-z0-9+_=]{40,}")


def verify_quality_answers(path: Path, source: Path) -> None:
    """Admit answers to the fixed synthetic questions only: known ids, bounded text, nothing shaped like a key."""
    asked = json.loads((source / "scripts/fixtures/quality-questions/questions.json").read_text())["questions"]
    known = {question["id"] for question in asked if question["testable"] == "yes"}
    values = _bounded_scoped_receipt(path, 262_144)
    rows = values.get("answers")
    if values.keys() != {"schemaVersion", "answers"} or values["schemaVersion"] != 1 or not isinstance(rows, list):
        raise ValueError("Quality answers have an invalid shape")
    if not 0 < len(rows) <= len(known):
        raise ValueError("Quality answers have an invalid count")
    for row in rows:
        if (
            not isinstance(row, dict) or row.keys() != QUALITY_ANSWER_FIELDS.keys() or row["id"] not in known
            or row["path"] not in ("engine", "handed over", "ordinary", "typed")
        ):
            raise ValueError("Quality answer has an invalid identity")
        for field, limit in QUALITY_ANSWER_FIELDS.items():
            text = row[field]
            if text is None and field in ("firstSpoken", "model"):
                continue
            if not isinstance(text, str) or len(text) > limit or CREDENTIAL_SHAPE.search(text):
                raise ValueError("Quality answer has an invalid field")


CONVERSATIONS_RECORD = "voice-conversations.json"
CONVERSATION_TURN_FIELDS = {"scene": 80, "turn": 2, "question": 300, "heard": 600, "answer": 6000,
                            "firstSoundMs": None, "substantiveMs": None, "stored": None, "charges": None, "ok": None,
                            "path": 11, "left": 60, "answerMs": None}
TURN_MARK = re.compile(r"[a-z][a-z0-9_]{0,79}")
# The server keeps at most this many of one turn (MAX_MARKS in turn_timeline.py, and the one that exceeds it).
TURN_MARKS = 225


def verify_voice_conversations(path: Path) -> None:
    """Admit the synthetic questions, what was heard and the answers of the conversation scenes: bounded, nothing shaped like a key."""
    values = _bounded_scoped_receipt(path, 262_144)
    turns, failures = values.get("turns"), values.get("failures")
    if values.keys() != {"schemaVersion", "turns", "failures"} or values["schemaVersion"] != 1 \
            or not isinstance(turns, list) or not 0 < len(turns) <= 64 or not isinstance(failures, list) or len(failures) > 16:
        raise ValueError("Voice conversations have an invalid shape")
    for text in failures:
        if not isinstance(text, str) or len(text) > 600 or CREDENTIAL_SHAPE.search(text):
            raise ValueError("Voice conversations have an invalid failure text")
    for row in turns:
        if not isinstance(row, dict) or row.keys() != {*CONVERSATION_TURN_FIELDS, "marks"}:
            raise ValueError("Voice conversation turn has an invalid shape")
        marks = row["marks"]
        if not isinstance(marks, dict) or len(marks) > TURN_MARKS:
            raise ValueError("Voice conversation turn has too many server marks")
        if not all(TURN_MARK.fullmatch(mark) for mark in marks):
            raise ValueError("Voice conversation turn has an invalid name of a server mark")
        if not all(type(at) is int and abs(at) <= 3_600_000 for at in marks.values()):
            raise ValueError("Voice conversation turn has an invalid time of a server mark")
        for field, limit in CONVERSATION_TURN_FIELDS.items():
            value = row[field]
            if limit is None:
                if value is not None and (type(value) is not int or not -1 <= value <= 3_600_000):
                    raise ValueError(f"Voice conversation turn has an invalid number: {field}")
            elif field == "turn":
                if type(value) is not int or not 1 <= value <= 12:
                    raise ValueError(f"Voice conversation turn has an invalid number: {field}")
            elif not isinstance(value, str) or len(value) > limit or CREDENTIAL_SHAPE.search(value):
                raise ValueError(f"Voice conversation turn has an invalid text: {field}")


def scoped_proof_paths(source: Path, spec: str, source_commit: str) -> list[Path]:
    """Find the exact approved files in the sole successful Playwright case."""
    cases = _scoped_playwright_cases(source)
    paths = []
    case_dirs = set()
    text_mode = benchmark.TEXT_CASES.get(os.environ.get("CI_CASE_TITLE", ""))
    proof_files = ("worker-text.webm", "worker-text-timing.json") if text_mode else SCOPED_PROOF_FILES[spec]
    title = os.environ.get("CI_CASE_TITLE", "")
    if spec == CODEX_WEB_VOICE_SPEC and title in benchmark.QUALITY_CASES:
        proof_files = (QUALITY_ANSWERS,) if title == benchmark.QUALITY_TYPED_CASE else (*proof_files, QUALITY_ANSWERS)
    if spec == CODEX_WEB_VOICE_SPEC and title in benchmark.CONVERSATION_CASES:
        # Safari's engine is measured at the loudspeaker in the page; its recording has no sound track.
        proof_files = (("safari-calls.webm",) if title == benchmark.SAFARI_CASE else proof_files) + (CONVERSATIONS_RECORD,)
    for name in proof_files:
        case, path = _scoped_proof_file(cases, name)
        if name == "worker-text-timing.json":
            benchmark.verify_text_measurements(_bounded_scoped_receipt(path), source_commit, text_mode)
        elif name == QUALITY_ANSWERS:
            verify_quality_answers(path, source)
        elif name == CONVERSATIONS_RECORD:
            verify_voice_conversations(path)
        elif path.suffix == ".json":
            verify_scoped_timing(path, source_commit, selected_worker_benchmark(os.environ))
        paths.append(path.relative_to(source))
        case_dirs.add(case)
    if len(case_dirs) != 1:
        raise ValueError("Scoped proof files must belong to the same Playwright case")
    return paths


def _scoped_phase_progress_path(
    source: Path, file_name: str, allowed_phases: frozenset[str], error: str,
    *, required: bool, max_elapsed_ms: int = 3_600_000, require_zero_origin: bool = False,
    measures: frozenset[str] = frozenset(), server_phase: re.Pattern[str] | None = None,
) -> Path | None:
    """Return only a closed phase receipt, including when its test failed."""
    cases = _scoped_playwright_cases(source, allow_missing=not required)
    _, receipt = _scoped_proof_file(cases, file_name, allow_missing=not required)
    if receipt is None:
        return None
    # Server stage marks make the web voice receipt larger than a phase list.
    values = _bounded_scoped_receipt(receipt, 12_288 if server_phase is not None else 2048)
    phases = values.get("phases")
    optional = {"measures"} if measures else set()
    if server_phase is not None:
        optional.add("serverPhases")

    def bounded(values: object, names) -> bool:
        return isinstance(values, dict) and bool(values) and all(
            names(name) and type(ms) is int and 0 <= ms <= max_elapsed_ms for name, ms in values.items()
        )

    if (
        not {"schemaVersion", "phases"} <= values.keys() <= {"schemaVersion", "phases", *optional}
        or ("measures" in values and not bounded(values["measures"], measures.__contains__))
        or ("serverPhases" in values and (
            not bounded(values["serverPhases"], lambda name: bool(server_phase.fullmatch(name)))
            or len(values["serverPhases"]) > SCOPED_WEB_VOICE_MAX_SERVER_PHASES
        ))
        or type(values["schemaVersion"]) is not int or values["schemaVersion"] != 1
        or not isinstance(phases, dict) or "started" not in phases
        or (require_zero_origin and phases["started"] != 0)
        or not phases.keys() <= allowed_phases
        or any(type(ms) is not int or not 0 <= ms <= max_elapsed_ms for ms in phases.values())
        or (required and "passed" not in phases)
    ):
        raise ValueError(error)
    return receipt.relative_to(source)

def scoped_recipe_progress_path(source: Path, *, required: bool) -> Path | None:
    return _scoped_phase_progress_path(
        source, SCOPED_RECIPE_PROGRESS, SCOPED_RECIPE_PHASES,
        "Scoped recipe progress receipt has an invalid phase or timing", required=required,
    )


def scoped_web_voice_progress_path(source: Path, *, required: bool) -> Path | None:
    return _scoped_phase_progress_path(
        source, SCOPED_WEB_VOICE_PROGRESS, SCOPED_WEB_VOICE_PHASES,
        "Scoped web voice progress receipt has an invalid phase or timing",
        required=required, max_elapsed_ms=180_000, require_zero_origin=True,
        measures=SCOPED_WEB_VOICE_MEASURES, server_phase=SCOPED_WEB_VOICE_SERVER_PHASE,
    )


def run_action(action: str):
    require_runner()
    if action == "prepare":
        source = subprocess.check_output(
            ["git", "rev-parse", "HEAD"], cwd=SOURCE, text=True
        ).strip()
        manifest = json.loads(
            Path(__file__).with_name("ci_coverage_manifest.json").read_text()
        )
        fixture_specs = ai_fixture_specs(manifest, Path(SOURCE))
        selected = json.loads(os.environ.get("CI_SPECS_JSON", "[]"))
        billing_selected = [
            BILLING_STORAGE_PROFILES[spec]
            for spec in selected
            if spec in BILLING_STORAGE_PROFILES
        ]
        if len(billing_selected) > 1 or (billing_selected and len(selected) != 1):
            raise RuntimeError(
                "Storage billing profiles require separate exact-selector batches"
            )
        billing_profile = billing_selected[0] if billing_selected else None
        if not (Path(SOURCE) / "backend/config/backend_config.dev.yml").is_file():
            raise RuntimeError(
                "Candidate lacks committed development feature configuration"
            )
        offline_preview = os.environ.get("CI_TEST_MODE") == "visual-smoke"
        if offline_preview:
            from ci_visual_smoke import validate_targets

            validate_targets(selected)
        storage_capacity = (
            bool(STORAGE_CAPACITY_SPECS.intersection(selected))
            or billing_profile is not None
        )
        storage_accountability = ACCOUNTABILITY_SPEC in selected
        if storage_accountability and selected != [ACCOUNTABILITY_SPEC]:
            raise RuntimeError(
                "Storage accountability requires its exact standalone selector"
            )
        capacity_target = "storage-capacity-target.spec.ts" in selected
        target_smoke = "storage-capacity-target-smoke.spec.ts" in selected
        full_target = capacity_target
        capacity_calibration = "storage-capacity-calibration.spec.ts" in selected
        if capacity_calibration and selected != [
            "storage-capacity-calibration.spec.ts"
        ]:
            raise RuntimeError(
                "Capacity calibration requires its exact standalone selector"
            )
        if (capacity_target or target_smoke) and (len(selected) != 1):
            raise RuntimeError(
                "Capacity target and target smoke require separate isolated batches"
            )
        if capacity_target and "storage-capacity-replay.spec.ts" in selected:
            raise RuntimeError(
                "Capacity pilot and target require separate isolated batches"
            )
        target_admission = require_target_admission(source) if full_target else None
        requested_capacity_slots = (
            int(os.environ.get("CI_STORAGE_CAPACITY_TARGET_SMOKE_CONCURRENCY", "2"))
            if target_smoke
            else int(
                os.environ.get(
                    "CI_STORAGE_CAPACITY_CONCURRENCY",
                    "500" if full_target else "4" if capacity_calibration else "2",
                )
            )
        )
        if capacity_calibration and requested_capacity_slots != 4:
            raise RuntimeError(
                "Capacity calibration requires exactly four worker slots"
            )
        if full_target and requested_capacity_slots != TARGET_SLOTS:
            raise RuntimeError(
                "Full capacity target must request exactly 500 worker slots"
            )
        if (
            not full_target
            and storage_capacity
            and not 1 <= requested_capacity_slots <= 4
        ):
            raise RuntimeError(
                "Pilot/recovery capacity profile supports only 1..4 worker slots"
            )
        capacity_workload = bool(CAPACITY_WORKLOAD_SPECS.intersection(selected))
        capacity_users = (
            (
                int(os.environ.get("CI_STORAGE_CAPACITY_TARGET_SMOKE_USERS", "2"))
                if target_smoke
                else int(
                    os.environ.get(
                        "CI_STORAGE_CAPACITY_USERS",
                        "1000" if full_target else "8" if capacity_calibration else "2",
                    )
                )
            )
            if capacity_workload
            else 0
        )
        if target_smoke and not 1 <= capacity_users <= 8:
            raise RuntimeError("Target-path smoke supports only 1..8 disposable users")
        if target_smoke and requested_capacity_slots > capacity_users:
            raise RuntimeError("Target-path smoke slots exceed disposable users")
        if capacity_calibration and capacity_users != 8:
            raise RuntimeError(
                "Capacity calibration requires exactly eight disposable users"
            )
        if capacity_workload and not 1 <= capacity_users <= 1000:
            raise RuntimeError("Capacity user count must be 1..1000")
        account_count = (
            0
            if storage_accountability
            else capacity_users
            if target_smoke
            else browser_account_count(selected) + capacity_users
        )
        account_emails = (
            []
            if offline_preview
            else [
                f"ci-{secrets.token_hex(16)}@example.com" for _ in range(account_count)
            ]
        )
        storage_specs = set(
            manifest["groups"].get("object_storage", {}).get("specs", [])
        )
        declared_upload_specs = upload_specs(manifest, Path(SOURCE))
        needs_uploads = bool(declared_upload_specs.intersection(selected))
        public_specs = set(
            manifest["groups"].get("ai_cached_public_provider", {}).get("specs", [])
        )
        mail_specs = mail_capture_specs(manifest, Path(SOURCE))
        needs_public_provider = bool(public_specs.intersection(selected))
        cloud_specs = private_cloud_specs(manifest, Path(SOURCE))
        needs_private_cloud = bool(cloud_specs.intersection(selected))
        if needs_private_cloud and not set(selected).issubset(cloud_specs):
            raise RuntimeError("Private-cloud journeys run in their own batch")
        # Trusted harness list only: a candidate cannot add itself to the keyed group.
        real_specs = set(manifest["groups"].get("real_inference", {}).get("specs", []))
        if needs_private_cloud and real_specs.intersection(selected) and set(selected) != BILLING_LIVE_INFERENCE_SPECS:
            raise RuntimeError("Only the billing live-inference journey mixes private cloud with real inference")
        codex_real_inference = selects_codex_real_inference(selected, real_specs, os.environ)
        codex_web_voice = selects_codex_web_voice(selected, real_specs, os.environ)
        needs_real_inference = bool(real_specs.intersection(selected))
        if needs_real_inference and not (
            set(selected).issubset(real_specs)
            and all(spec.startswith(REAL_INFERENCE_SPEC_PREFIX) for spec in selected)
        ):
            raise RuntimeError(
                "Real-inference specs run in their own batch and carry the real-inference- prefix"
            )
        declared_workflow_specs = workflow_specs(manifest, Path(SOURCE))
        declared_workflow_core_specs = workflow_core_specs(manifest, Path(SOURCE))
        needs_workflows = bool(declared_workflow_specs.intersection(selected))
        needs_workflow_core = bool(declared_workflow_core_specs.intersection(selected))
        if needs_workflows and not set(selected).issubset(declared_workflow_specs):
            raise RuntimeError(
                "Credential-free weather workflows require their own batch"
            )
        if needs_workflow_core and not set(selected).issubset(
            declared_workflow_core_specs
        ):
            raise RuntimeError("Internal Workflow runtime requires its own batch")
        catalog_video = selected == [CATALOG_SOURCE_SPEC] and needs_real_inference
        needs_storage = (
            bool(storage_specs.intersection(selected))
            or needs_uploads
            or storage_capacity
            or catalog_video
        )
        if needs_storage:
            for relative in (
                "backend/core/api/app/services/s3/service.py",
                "backend/upload/services/s3_upload.py",
            ):
                if "S3_ENDPOINT_URL" not in (Path(SOURCE) / relative).read_text():
                    raise RuntimeError(
                        "Candidate lacks isolated storage endpoint support; publish reviewed current-base integration before testing"
                    )
        capacity_run_id = (
            f"{os.environ['GITHUB_RUN_ID']}:{os.environ.get('GITHUB_RUN_ATTEMPT', '1')}"
            if capacity_target or target_smoke
            else None
        )
        data = compose_profile(
            source,
            ai_fixtures=bool(fixture_specs.intersection(selected))
            or selects_voice_call_stack(selected),
            voice_camera=selects_voice_call_stack(selected),
            object_storage=needs_storage,
            uploads=needs_uploads,
            public_provider=needs_public_provider,
            private_cloud=needs_private_cloud,
            real_inference=needs_real_inference,
            catalog_video=catalog_video,
            codex_real_inference=codex_real_inference,
            codex_web_voice=codex_web_voice,
            worker_benchmark=selected_worker_benchmark(os.environ),
            workflows=needs_workflows,
            workflow_runtime=needs_workflow_core,
            account_emails=account_emails,
            offline_preview=offline_preview,
            mail_capture=bool(mail_specs.intersection(selected)) and not needs_private_cloud,
            public_website_newsletter="website-newsletter-delivery.spec.ts" in selected,
            storage_capacity=storage_capacity,
            detached_docs="storage-detached-producer.spec.ts" in selected,
            storage_accountability=storage_accountability,
            capacity_concurrency=requested_capacity_slots,
            capacity_target=full_target,
            capacity_run_id=capacity_run_id,
            billing_profile=billing_profile,
            telemetry_proxy="telemetry-proxy-api.spec.ts" in selected,
            private_backend=bool(PRIVATE_BACKEND_SPECS.intersection(selected)),
            web_read_fixture=web_read_fixture_selected(selected),
            rust_owned_send_gate=(
                "rust-core-production-saved-session.spec.ts" in selected
                or selected == ["rust-core-activechat-send.spec.ts"]
                or selected == ["rust-core-new-chat-send.spec.ts"]
            ),
        )
        configure_formula_sheet_worker(data, selected)
        configure_written_pictures(data, selected)
        if os.environ.get("GITHUB_OUTPUT"):
            with Path(os.environ["GITHUB_OUTPUT"]).open("a") as output:
                output.write(f"uploads={'true' if needs_uploads else 'false'}\n")
        # Docker cannot create nested mountpoints inside a read-only bind.
        # These ignored directories contain only runner-local runtime output.
        for relative in ("backend/core/api/logs", "backend/apps/ai/testing/api_cache"):
            (Path(SOURCE) / relative).mkdir(parents=True, exist_ok=True)
        COMPOSE_PATH.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        if storage_capacity:
            (COMPOSE_PATH.parent / "capacity-receipts").mkdir(
                parents=True, exist_ok=True, mode=0o700
            )
            isolation_private = COMPOSE_PATH.parent / "storage-isolation"
            isolation_private.mkdir(parents=True, exist_ok=True, mode=0o700)
            if isolation_private.is_symlink():
                raise RuntimeError("Storage isolation proof bind cannot be a symlink")
            isolation_private.chmod(0o700)
        if storage_accountability:
            private = COMPOSE_PATH.parent / "accountability"
            private.mkdir(parents=True, exist_ok=True, mode=0o700)
            if private.is_symlink():
                raise RuntimeError(
                    "Accountability fixture directory must not be a symlink"
                )
            private.chmod(0o700)
        if billing_profile is not None:
            billing_private = COMPOSE_PATH.parent / "storage-billing"
            billing_private.mkdir(parents=True, exist_ok=True, mode=0o700)
            if billing_private.is_symlink():
                raise RuntimeError("Storage billing private mount cannot be a symlink")
            billing_private.chmod(0o700)
        if "web-read-public-page.spec.ts" in selected:
            if __package__:
                from .ci_web_read_fixture import prepare_tls
            else:
                from ci_web_read_fixture import prepare_tls
            prepare_tls(COMPOSE_PATH.parent / "web-read-tls")
        COMPOSE_PATH.write_text(json.dumps(data))
        COMPOSE_PATH.chmod(0o600)
        evidence = {
            "source_commit": source,
            "target_capacity_admission": target_admission,
            "run_id": os.environ["GITHUB_RUN_ID"],
            "environment": "github-isolated",
            "harness_commit": os.environ.get("CI_HARNESS_COMMIT"),
        }
        (Path(SOURCE) / "test-results/ci-environment.json").write_text(
            json.dumps(evidence)
        )
    elif action == "recipe-progress":
        selected = json.loads(os.environ["CI_SPECS_JSON"])
        if (selected != [SCOPED_RECIPE_SPEC] or os.environ.get("CI_CODEX_WEB_VOICE") == "1"
                or not selects_codex_real_inference(selected, CODEX_REAL_INFERENCE_SPECS, os.environ)):
            raise RuntimeError("Scoped recipe progress requires the exact terminal recipe spec")
        progress = scoped_recipe_progress_path(
            Path(SOURCE), required=os.environ.get("CI_SCOPED_PROOF_PASSED") == "1",
        )
        if progress is not None:
            with Path(os.environ["GITHUB_OUTPUT"]).open("a") as output:
                output.write(f"path=subject/{progress.as_posix()}\n")
    elif action == "web-voice-progress":
        selected = json.loads(os.environ["CI_SPECS_JSON"])
        manifest = json.loads(Path(__file__).with_name("ci_coverage_manifest.json").read_text())
        real_specs = set(manifest["groups"].get("real_inference", {}).get("specs", []))
        if not selects_codex_web_voice(selected, real_specs, os.environ):
            raise RuntimeError("Scoped web voice progress requires the exact signed-in spec")
        progress = scoped_web_voice_progress_path(
            Path(SOURCE), required=os.environ.get("CI_SCOPED_PROOF_PASSED") == "1",
        )
        if progress is not None:
            with Path(os.environ["GITHUB_OUTPUT"]).open("a") as output:
                output.write(f"path=subject/{progress.as_posix()}\n")
    elif action == "proof":
        selected = json.loads(os.environ["CI_SPECS_JSON"])
        manifest = json.loads(Path(__file__).with_name("ci_coverage_manifest.json").read_text())
        real_specs = set(manifest["groups"].get("real_inference", {}).get("specs", []))
        terminal = selects_codex_real_inference(selected, real_specs, os.environ)
        web_voice = selects_codex_web_voice(selected, real_specs, os.environ)
        if terminal == web_voice:
            raise RuntimeError("Proof upload requires one exact scoped Codex lane")
        paths = scoped_proof_paths(Path(SOURCE), selected[0], os.environ["BUILD_COMMIT_SHA"])
        with Path(os.environ["GITHUB_OUTPUT"]).open("a") as output:
            output.write("paths<<OPENMATES_SCOPED_PROOF\n")
            for path in paths:
                output.write(f"subject/{path.as_posix()}\n")
            output.write("OPENMATES_SCOPED_PROOF\n")
    elif action in {"seed", "start"} and os.environ.get("CI_PRIVATE_CLOUD") == "1":
        profile = json.loads(COMPOSE_PATH.read_text())
        full_rust = action == "start" and os.environ.get("CI_DATA_LAYER") == "rust"
        if full_rust:
            # The prepared profile carries the billing-only Rust workloads; the full
            # data layer replaces them after startup (enable_data_layer below).
            if __package__:
                from .ci_rust_billing import remove_rust_billing
            else:
                from ci_rust_billing import remove_rust_billing
            remove_rust_billing(profile["services"])
            COMPOSE_PATH.write_text(json.dumps(profile))
            COMPOSE_PATH.chmod(0o600)
        if (
            profile["services"]["api"]["environment"].get("OPENMATES_CI_PRIVATE_CLOUD") != "1"
            or any(
                PROVIDER_KEY_ALIASES.intersection(service.get("environment", {}))
                for service in profile["services"].values()
            )
        ):
            raise RuntimeError("Private-cloud run requires the private-cloud profile without keys")
        report_path = Path(SOURCE) / "test-results/ci-vault-seed.json"
        if action == "seed":
            values = private_cloud_seed_values(os.environ)
            if profile["services"]["api"]["environment"].get("OPENMATES_CI_REAL_INFERENCE") == "1":
                for provider, (field, alias) in REAL_INFERENCE_PROVIDERS.items():
                    if not os.environ.get(alias, "").strip():
                        raise RuntimeError("Live-inference journey lacks a configured provider key")
                    values[provider] = {field: os.environ[alias]}
            for alias in PROVIDER_KEY_ALIASES:
                os.environ.pop(alias, None)
            report = {"outcome": "failed"}
            try:
                seed_scoped_vault(values)
                report = {"outcome": "ready", "providers": sorted(values)}
            finally:
                values.clear()
                report_path.write_text(json.dumps(report))
        else:
            if os.environ.get("GITHUB_REF") != "refs/heads/dev":
                raise RuntimeError("Private-cloud start is limited to the dev branch")
            # Ordinary job steps pass the real-inference aliases by name, empty; only a value is a key.
            # The protected environment also carries the live-inference keys; they were
            # consumed by the seed step and never reach this profile, so drop them here.
            for _field, alias in REAL_INFERENCE_PROVIDERS.values():
                os.environ.pop(alias, None)
            if any(os.environ.get(alias) for alias in PROVIDER_KEY_ALIASES):
                raise RuntimeError("Provider aliases are forbidden during candidate startup")
            seeded = json.loads(report_path.read_text())
            if seeded.get("outcome") != "ready" or not set(seeded.get("providers", [])) <= (
                set(PRIVATE_CLOUD_PROVIDERS) | set(REAL_INFERENCE_PROVIDERS)
            ):
                raise RuntimeError("Private-cloud Vault seed did not complete")
            if "data-layer" in profile["services"]:
                compose("build", "data-layer", timeout=600)
            start_with_evidence({name: {} for name in seeded["providers"]})
            if full_rust:
                enable_data_layer()
    elif action in {"seed", "start"}:
        scoped = scoped_codex_run()
        if action == "seed" and not scoped:
            raise RuntimeError("Protected Vault seeding requires a scoped Codex lane")
        profile = json.loads(COMPOSE_PATH.read_text())
        manifest = json.loads(Path(__file__).with_name("ci_coverage_manifest.json").read_text())
        real_specs = set(manifest["groups"].get("real_inference", {}).get("specs", []))
        validate_real_inference_start(profile, os.environ, real_specs, check_credentials=not scoped or action == "seed")
        if scoped:
            providers = (CODEX_WEB_VOICE_PROVIDERS if os.environ.get("CI_CODEX_WEB_VOICE") == "1"
                         else CODEX_REAL_INFERENCE_PROVIDERS)
            if action == "seed":
                values = {provider: {field: os.environ[alias]} for provider, (field, alias) in providers.items()}
                for alias in PROVIDER_KEY_ALIASES:
                    os.environ.pop(alias, None)
                report = {"outcome": "failed"}
                try:
                    seed_scoped_vault(values)
                    report["outcome"] = "ready"
                finally:
                    values.clear()
                    (Path(SOURCE) / "test-results/ci-vault-seed.json").write_text(json.dumps(report))
            else:
                if PROVIDER_KEY_ALIASES.intersection(os.environ):
                    raise RuntimeError("Provider aliases are forbidden during candidate startup")
                start_with_evidence(providers)
        else:
            # Compose's wait limit may not bound one-shot dependency startup.
            start_with_evidence()
        if action == "start" and os.environ.get("CI_DATA_LAYER") == "rust":
            enable_data_layer()
    elif action == "verify":
        import socket
        import urllib.request

        evidence_path = Path(SOURCE) / "test-results/ci-environment.json"
        evidence = json.loads(evidence_path.read_text())
        runtime_images = Path(SOURCE) / "test-results/ci-runtime-images.json"
        if runtime_images.is_file():
            evidence["runtime_images"] = json.loads(runtime_images.read_text())[
                "images"
            ]
        for host in ("api.dev.openmates.org", "app.dev.openmates.org"):
            addresses = {
                item[4][0]
                for item in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
            }
            if addresses != {SHARED_DEV_SINK}:
                raise RuntimeError("Shared dev DNS isolation was not installed")
            try:
                connection = socket.create_connection((host, 443), timeout=2)
            except OSError:
                pass
            else:
                connection.close()
                raise RuntimeError("Shared dev HTTPS egress was unexpectedly reachable")
        with urllib.request.urlopen(
            "http://localhost:8000/health", timeout=10
        ) as response:
            if response.status != 200:
                raise RuntimeError("Runner-local API is not healthy")
        identities = {}
        profile = json.loads(COMPOSE_PATH.read_text())
        voice_camera = selects_voice_call_stack(
            json.loads(os.environ.get("CI_SPECS_JSON", "[]"))
        )
        if voice_camera and not {"ai-worker", "speech-worker"}.issubset(
            profile["services"]
        ):
            raise RuntimeError(
                "Voice camera fixture requires independent AI and speech workers"
            )
        required = ["api", "core-worker", "cms", "cms-database", "cache", "vault"]
        if os.environ.get("CI_DATA_LAYER") == "rust":
            ci_data_layer = load_data_layer_module()
            ci_data_layer.verify(compose)
            # Directus is stopped on purpose in this run (verify refuses it
            # running); the Rust data layer is the required store instead.
            required = [name for name in required if name != "cms"] + [ci_data_layer.SERVICE]
        worker_benchmark = selected_worker_benchmark(os.environ)
        benchmark_workers = benchmark.layout(worker_benchmark) if worker_benchmark else {}
        if worker_benchmark:
            evidence["worker_benchmark_profile"] = worker_benchmark
            required.extend(benchmark_workers)
        if "formula-worker" in profile["services"]:
            required.append("formula-worker")
            formula = profile["services"]["formula-worker"]
            if (
                any(
                    formula.get(field)
                    for field in ("environment", "env_file", "volumes", "ports")
                )
                or formula.get("read_only") is not True
                or formula.get("cap_drop") != ["ALL"]
                or formula.get("networks") != ["formula-calculation"]
            ):
                raise RuntimeError(
                    "Formula worker lost its isolated secret-free runtime"
                )
            network = json.loads(
                docker_output(
                    [
                        "docker",
                        "network",
                        "inspect",
                        "openmates-ci_formula-calculation",
                    ],
                    text=True,
                )
            )[0]
            if network.get("Internal") is not True:
                raise RuntimeError("Formula worker requires an internal network")
            evidence["formula_calculation"] = {
                "engine": "ironcalc==0.9.1",
                "execution": "real-restricted-worker",
                "provider_credentials": "absent",
                "ai_authoring": "signed-fixture-only",
                "execution_credits": 0,
            }
        if voice_camera or "speech-worker" in profile["services"]:
            required.append("speech-worker")
        if "workflow-scheduler" in profile["services"]:
            required.append("workflow-scheduler")
            evidence["workflow_scheduler"] = {
                "task": "workflows.scan_due_triggers",
                "other_periodic_tasks": "excluded",
                "providers": ["Bright Sky / DWD", "Open-Meteo", "JobTech"],
                "paid_provider_credentials": "absent",
            }
        if "uploads" in profile["services"]:
            required.extend(["uploads", "clamav"])
        if "object-storage" in profile["services"]:
            required.append("object-storage")
        if "mailpit" in profile["services"]:
            required.append("mailpit")
            network = json.loads(
                docker_output(
                    ["docker", "network", "inspect", "openmates-ci_default"], text=True
                )
            )[0]
            if network.get("Internal") is not True:
                raise RuntimeError(
                    "Runner-local mail capture requires an internal network"
                )
            with urllib.request.urlopen(
                "http://127.0.0.1:8025/api/v1/messages", timeout=10
            ) as response:
                if response.status != 200 or not isinstance(
                    json.load(response).get("messages"), list
                ):
                    raise RuntimeError("Runner-local mail capture is not ready")
            if (
                profile["services"]["api"]["environment"].get(
                    "OPENMATES_CI_MAIL_CAPTURE"
                )
                != "1"
            ):
                raise RuntimeError(
                    "Mail capture profile must bind the API to local delivery"
                )
            evidence["email_capture"] = {
                "provider": "mailpit",
                "api": "runner-local",
                "external_delivery": False,
            }
        if "ai-worker" in profile["services"]:
            required.extend(["ai-worker", "runner-gateway"])
            required.extend(
                sorted(
                    name
                    for name in profile["services"]
                    if name.startswith("ai-worker-")
                )
            )
            network = json.loads(
                docker_output(
                    ["docker", "network", "inspect", "openmates-ci_default"], text=True
                )
            )[0]
            if network.get("Internal") is not True:
                raise RuntimeError(
                    "Fixture AI profile must reject external network access"
                )
            evidence["provider_egress"] = "rejected-internal-network"
            if profile["services"]["api"]["environment"].get("OPENMATES_CI_REAL_INFERENCE") == "1":
                # Names only: which dev-only keys this run's Vault holds and the
                # only hosts its gateway lets through.
                evidence["provider_egress"] = "real-inference-allowlist"
                gateway = profile["services"]["runner-gateway"]["environment"]
                policy = gateway.get("OPENMATES_CI_REAL_INFERENCE_PROXY")
                web_voice = policy == CODEX_WEB_VOICE_POLICY
                codex = policy == "codex"
                providers = (CODEX_WEB_VOICE_PROVIDERS if web_voice else
                             CODEX_REAL_INFERENCE_PROVIDERS if codex else REAL_INFERENCE_PROVIDERS)
                evidence["real_inference_providers"] = sorted(providers)
                if codex or web_voice:
                    if web_voice and not verify_web_voice_services(profile["services"], worker_benchmark):
                        raise RuntimeError("The real web voice speech services are unverified")
                    verify_scoped_vault_provider_namespace(providers)
                    verify_codex_provider_egress(web_voice=web_voice)
                    evidence["real_inference_profile"] = CODEX_WEB_VOICE_PROFILE if web_voice else "codex-real-inference"
        if (
            profile["services"]["api"]["environment"].get(
                "OPENMATES_STORAGE_CAPACITY_FIXTURES"
            )
            == "true"
        ):
            forbidden = {
                "OPENAI_API_KEY",
                "ANTHROPIC_API_KEY",
                "GOOGLE_API_KEY",
                "GEMINI_API_KEY",
                "OPENROUTER_API_KEY",
                "GROQ_API_KEY",
                "CEREBRAS_API_KEY",
                "TOGETHER_API_KEY",
            }
            for name in ("api", "core-worker", "ai-worker"):
                if forbidden.intersection(profile["services"][name]["environment"]):
                    raise RuntimeError("Capacity profile contains provider credentials")
            if evidence.get("provider_egress") != "rejected-internal-network":
                raise RuntimeError(
                    "Capacity profile has no independent provider network block"
                )
            worker_names = [
                name
                for name in profile["services"]
                if name == "ai-worker" or name.startswith("ai-worker-")
            ]
            worker_slots = sum(
                int(
                    next(
                        part.split("=", 1)[1]
                        for part in profile["services"][name]["command"]
                        if part.startswith("--concurrency=")
                    )
                )
                for name in worker_names
            )
            admission = evidence.get("target_capacity_admission")
            if admission and (
                worker_slots != TARGET_SLOTS
                or len(worker_names) != TARGET_SLOTS // TARGET_SLOTS_PER_WORKER
            ):
                raise RuntimeError(
                    "Full capacity target configured worker slots differ from admission"
                )
            evidence["storage_capacity"] = {
                "provider_credentials": "absent",
                "provider_network": "internal",
                "fixture_mode": "replay-only",
                "worker_slots": worker_slots,
                "worker_replicas": len(worker_names),
            }
        calibration_active = json.loads(os.environ.get("CI_SPECS_JSON", "[]")) == [
            "storage-capacity-calibration.spec.ts"
        ]
        observed_worker_slots = 0
        for service in dict.fromkeys(required):
            container = compose("ps", "-q", service, capture=True).stdout.strip()
            if not container:
                raise RuntimeError("Required private service is missing: " + service)
            raw = docker_output(["docker", "inspect", container], text=True)
            info = json.loads(raw)[0]
            if evidence.get("storage_capacity") and (
                service in {"api", "core-worker"} or service.startswith("ai-worker")
            ):
                runtime_names = {
                    entry.split("=", 1)[0] for entry in info["Config"].get("Env", [])
                }
                forbidden = {
                    "OPENAI_API_KEY",
                    "ANTHROPIC_API_KEY",
                    "GOOGLE_API_KEY",
                    "GEMINI_API_KEY",
                    "OPENROUTER_API_KEY",
                    "GROQ_API_KEY",
                    "CEREBRAS_API_KEY",
                    "TOGETHER_API_KEY",
                }
                runtime_source = next(
                    (
                        entry.partition("=")[2]
                        for entry in info["Config"].get("Env", [])
                        if entry.startswith("BUILD_COMMIT_SHA=")
                    ),
                    "",
                )
                if runtime_source != evidence["source_commit"]:
                    raise RuntimeError(
                        "Mounted candidate runtime source differs from verified source"
                    )
                if runtime_names.intersection(forbidden) or any(
                    name.startswith("SECRET__")
                    and any(
                        provider in name.upper()
                        for provider in (
                            "OPENAI",
                            "ANTHROPIC",
                            "GOOGLE",
                            "GEMINI",
                            "OPENROUTER",
                            "GROQ",
                            "CEREBRAS",
                            "TOGETHER",
                            "MISTRAL",
                        )
                    )
                    for name in runtime_names
                ):
                    raise RuntimeError(
                        "Capacity container has live inference credentials"
                    )
            if (
                info["Config"]["Labels"].get("org.openmates.source")
                != evidence["source_commit"]
            ):
                raise RuntimeError("Runtime source identity mismatch")
            identities[service] = {
                "container": container,
                "image": info["Image"],
                "running": info["State"]["Running"],
            }
            if not info["State"]["Running"]:
                raise RuntimeError("Private service exited: " + service)
            if service in benchmark_workers:
                queues, slots, limit = benchmark_workers[service]
                actual = inspect_ai_worker_queues(container, voice_camera=False)
                if (
                    actual != sorted(queues.split(","))
                    or info["HostConfig"]["Memory"] != limit * MIB
                    or not {"--pool=prefork", f"--concurrency={slots}"}.issubset(info["Config"]["Cmd"])
                ):
                    raise RuntimeError("Running benchmark worker differs from the admitted layout")
                identities[service]["queues"] = actual
            elif service == "speech-worker":
                identities[service]["queues"] = inspect_speech_worker_queues(container)
            elif service == "ai-worker" or service.startswith("ai-worker-"):
                identities[service]["queues"] = inspect_ai_worker_queues(
                    container, voice_camera=voice_camera
                )
            if (evidence.get("target_capacity_admission") or calibration_active) and (
                service == "ai-worker" or service.startswith("ai-worker-")
            ):
                configured = profile["services"][service]["command"]
                if "--concurrency=4" not in configured or "--concurrency=4" not in info[
                    "Config"
                ].get("Cmd", []):
                    raise RuntimeError(
                        "Target worker command differs from admitted four-slot profile"
                    )
                children = docker_output(
                    [
                        "docker",
                        "exec",
                        container,
                        "python",
                        "-c",
                        "from pathlib import Path; print(len(Path('/proc/1/task/1/children').read_text().split()))",
                    ],
                    text=True,
                    timeout=10,
                ).strip()
                if not children.isdecimal() or int(children) < TARGET_SLOTS_PER_WORKER:
                    raise RuntimeError(
                        "Target worker has fewer live prefork processes than admitted"
                    )
                observed_worker_slots += TARGET_SLOTS_PER_WORKER
            if service in (
                "api",
                "core-worker",
                "speech-worker",
                "uploads",
                "workflow-scheduler",
            ) or service.startswith("ai-worker") or service in benchmark_workers:
                mounts = [
                    mount
                    for mount in info["Mounts"]
                    if mount["Destination"] == "/app/backend"
                ]
                if (
                    len(mounts) != 1
                    or Path(mounts[0]["Source"]).resolve()
                    != Path(SOURCE, "backend").resolve()
                    or mounts[0]["RW"]
                ):
                    raise RuntimeError(
                        "Backend must mount the exact candidate source read-only"
                    )
                identities[service]["backend_source"] = mounts[0]["Source"]
        if evidence.get("target_capacity_admission") or calibration_active:
            expected_slots = 4 if calibration_active else TARGET_SLOTS
            if observed_worker_slots != expected_slots:
                raise RuntimeError(
                    "Capacity profile lacks its expected live prefork worker slots"
                )
            evidence["storage_capacity"]["observed_worker_processes"] = (
                observed_worker_slots
            )
        if (
            profile["services"]
            .get("runner-gateway", {})
            .get("environment", {})
            .get("OPENMATES_CI_PUBLIC_PROVIDER_PROXY")
            == "1"
        ):
            compose(
                "exec",
                "-T",
                "api",
                "python",
                "-c",
                "import socket; s=socket.create_connection(('runner-gateway',3128),timeout=5); s.sendall(b'CONNECT api.openai.com:443 HTTP/1.1\\r\\n\\r\\n'); assert b'403 Forbidden' in s.recv(256); s.close()",
                capture=True,
                timeout=10,
            )
            evidence["public_provider_proxy"] = {
                "allowed_https_hosts": [],
                "paid_provider_authority": "rejected before upstream connection",
                "direct_backend_egress": "internal Docker network",
                "tls": "end-to-end, no interception",
            }
        if "object-storage" in profile["services"]:
            if socket.gethostbyname("storage.ci.test") != "127.0.0.1":
                raise RuntimeError("Object storage must resolve on this runner")
            compose(
                "exec",
                "-T",
                "api",
                "python",
                "-c",
                STORAGE_VERIFY,
                capture=True,
                timeout=60,
            )
            evidence["object_storage"] = {
                "endpoint": "http://storage.ci.test:9000",
                "provider": "SeaweedFS",
                "protocol_probe": "authenticated-roundtrip-cors-presigned-and-private-access-passed",
                "region_scope": "single disposable region; Hetzner failover not covered",
            }
        evidence.update(
            services=identities,
            api_url="http://localhost:8000",
            web_url="http://localhost:5173",
            shared_dev_dns="rejected",
            shared_dev_https="rejected",
            runner_environment=os.environ["RUNNER_ENVIRONMENT"],
        )
        if evidence.get("storage_capacity"):
            # Reuse the verified network/source/runtime checks above. Vault
            # inspection returns only the provider key names, never values.
            # Reuse the disposable initializer's already authenticated root
            # scope. No production/API policy is broadened for this inspection.
            verify_isolated_vault_provider_namespace()
            proof = {
                "schema": "agentic-storage-ci-isolation-v1",
                "source_commit": evidence["source_commit"],
                "harness_commit": evidence["harness_commit"],
                "run_id": str(evidence["run_id"]),
                "environment": "github-isolated",
                "observed_at": int(time.time()),
                "expires_at": int(time.time()) + 90000,
                "provider_network": "internal",
                "provider_credentials": "absent",
                "vault_provider_keys": ["core_server", "hetzner", "vapid"],
                "vapid_credentials": "generated_disposable_fixture",
                "source_mount": "read_only_exact_candidate",
                "shared_dev_dns": "rejected",
                "shared_dev_https": "rejected",
                "object_storage": "authenticated_disposable_roundtrip",
            }
            proof_path = COMPOSE_PATH.parent / "storage-isolation/proof.json"
            temporary_proof = proof_path.with_suffix(".tmp")
            temporary_proof.write_text(
                json.dumps(proof, sort_keys=True), encoding="utf-8"
            )
            temporary_proof.chmod(0o444)
            temporary_proof.replace(proof_path)
            run_capacity_startup_guard(
                "inventory_refresh",
                lambda: subprocess.run(
                    [
                        sys.executable,
                        str(Path(SOURCE) / "scripts/storage_runtime_inventory.py"),
                        "refresh",
                        "--compose-file",
                        str(COMPOSE_PATH),
                    ],
                    capture_output=True,
                    text=True,
                    timeout=90,
                ),
                expected_status="published",
                source_commit=evidence["source_commit"],
                diagnostic_path=Path(SOURCE) / "test-results/ci-capacity-startup.json",
            )
            # CI does not install host systemd services. Its disposable runner
            # refreshes the same actual-process inventory throughout the job.
            inventory_log = COMPOSE_PATH.parent / "storage-inventory.log"
            with inventory_log.open("ab") as output:
                inventory_process = subprocess.Popen(
                    [
                        sys.executable,
                        str(Path(SOURCE) / "scripts/storage_runtime_inventory.py"),
                        "refresh",
                        "--compose-file",
                        str(COMPOSE_PATH),
                        "--loop",
                    ],
                    stdout=output,
                    stderr=output,
                    start_new_session=True,
                )
            inventory_pid = COMPOSE_PATH.parent / "storage-inventory.pid"
            inventory_pid.write_text(str(inventory_process.pid), encoding="ascii")
            inventory_pid.chmod(0o600)
            # Fixture gates are source-bound and remain usable only while the
            # independent isolation proof and real API runtime guard are live.
            run_capacity_startup_guard(
                "fixture_setup",
                lambda: compose(
                    "exec",
                    "-T",
                    "api",
                    "python",
                    "-c",
                    CAPACITY_FIXTURE_SETUP,
                    capture=True,
                    timeout=60,
                ),
                expected_status="ready",
                source_commit=evidence["source_commit"],
                diagnostic_path=Path(SOURCE) / "test-results/ci-capacity-startup.json",
            )
            evidence["storage_isolation_proof"] = {
                "source_bound": True,
                "read_only_bind": True,
                "vault_provider_namespace": "disposable_only",
            }
        evidence_path.write_text(json.dumps(evidence, indent=2))
    elif action == "stop":
        if COMPOSE_PATH.exists():
            inventory_pid = COMPOSE_PATH.parent / "storage-inventory.pid"
            if inventory_pid.is_file():
                try:
                    pid = int(inventory_pid.read_text())
                    args = (
                        Path(f"/proc/{pid}/cmdline").read_bytes().decode().split("\0")
                    )
                    if (
                        str(Path(SOURCE) / "scripts/storage_runtime_inventory.py")
                        in args
                        and str(COMPOSE_PATH) in args
                        and "--loop" in args
                    ):
                        os.kill(pid, signal.SIGTERM)
                except (OSError, ValueError, UnicodeError):
                    pass
            record_container_memory(Path(SOURCE) / "test-results/ci-container-memory.json")
            compose("down", "--volumes", "--remove-orphans", "--timeout", "20")
            for kind, command in (
                ("containers", ["docker", "ps", "-aq"]),
                ("volumes", ["docker", "volume", "ls", "-q"]),
            ):
                remaining = docker_output(
                    [
                        *command,
                        "--filter",
                        "label=com.docker.compose.project=openmates-ci",
                    ],
                    text=True,
                ).strip()
                if remaining:
                    raise RuntimeError("Disposable runtime cleanup left " + kind)
            private = COMPOSE_PATH.parent.resolve()
            expected = (Path(SOURCE) / "test-results/ci-private").resolve()
            if private != expected or private == Path(SOURCE).resolve():
                raise RuntimeError(
                    "Refusing cleanup outside the runner-private account directory"
                )
            profile = json.loads(COMPOSE_PATH.read_text())
            allowed_accounts = sum(
                bool(re.fullmatch(r"OPENMATES_TEST_ACCOUNT_CI_[0-9]+_EMAIL", key))
                for key in profile.get("services", {})
                .get("api", {})
                .get("environment", {})
            )
            shutil.rmtree(private)
            (Path(SOURCE) / "test-results/ci-cleanup.json").write_text(
                json.dumps(
                    {
                        "run_id": os.environ["GITHUB_RUN_ID"],
                        "harness_commit": os.environ.get("CI_HARNESS_COMMIT"),
                        "containers_remaining": 0,
                        "volumes_remaining": 0,
                        "private_account_files_removed": True,
                        "account_allowlist_identities_removed": allowed_accounts,
                    }
                )
            )
    elif action == "logs":
        if not COMPOSE_PATH.exists():
            return
        label = os.environ.get("CI_DIAGNOSTIC_LABEL", "")
        if label and not re.fullmatch(r"spec-[0-9]{1,3}", label):
            raise ValueError("Invalid bounded diagnostic label")
        filename = f"ci-stack-{label}.log" if label else "ci-stack.log"
        destination = Path(SOURCE) / "test-results" / filename
        if scoped_codex_run():
            # Later diagnostic steps intentionally have no protected keys to
            # redact. Never collect free-form logs or Docker health output.
            try:
                receipt = {"services": startup_service_timings(time.time())}
            except (OSError, ValueError, RuntimeError, subprocess.SubprocessError):
                receipt = {"error": "stack_status_unavailable"}
            destination.write_text(json.dumps(receipt))
        else:
            result = compose("logs", "--no-color", "--tail", "150", capture=True)
            # Generated secrets are replaced before logs become uploaded artifacts.
            profile = json.loads(COMPOSE_PATH.read_text())
            output = result.stdout
            # 150 lines cover only the last seconds of a spec. API and CMS keep
            # a longer bounded tail so a stall early in the run stays visible.
            # HTTP client request lines dominate the API log; without them the
            # same bound covers the whole spec instead of its last minute.
            # The AI worker gets it too: real-inference specs fail on a model
            # round minutes before the end, which a 150-line tail drops.
            for service in ("api", "cms", "ai-worker", "runner-gateway"):
                if service in profile["services"]:
                    longer = compose("logs", "--no-color", service, capture=True)
                    kept = [line for line in longer.stdout.splitlines()
                            if '"name": "httpx"' not in line and "openobserve" not in line][-6000:]
                    output += f"\n==== {service} (last 6000 lines, httpx omitted) ====\n" + "\n".join(kept)
            containers = compose("ps", "-aq", capture=True).stdout.split()
            for container in containers:
                state = docker_output(
                    ["docker", "inspect", "--format", "{{json .State}}", container],
                    text=True,
                    timeout=20,
                )
                output += "\nContainer " + container + " state: " + state
            for service in profile["services"].values():
                for key, value in service.get("environment", {}).items():
                    if (
                        any(
                            word in key
                            for word in ("TOKEN", "PASSWORD", "SECRET", "KEY")
                        )
                        and len(str(value)) > 8
                    ):
                        output = output.replace(str(value), "<REDACTED>")
            output = redact_real_inference_logs(output, profile, os.environ)
            destination.write_text(output)
    else:
        raise ValueError("Unknown CI environment action")


def main():
    action = sys.argv[1]
    if not scoped_codex_run() or action == "prepare":
        run_action(action)
        return
    # Keep provider errors, subprocess output and exception chains out of the
    # Actions console. The startup and status receipts retain bounded facts.
    try:
        if action != "seed":
            for alias in PROVIDER_KEY_ALIASES:
                os.environ.pop(alias, None)
        run_action(action)
    except Exception as error:
        if action == "proof":
            print("Scoped CI proof requires its approved recordings and timing receipt.", file=sys.stderr)
            # These sentences are fixed in verify_voice_conversations and carry nothing from the record.
            if type(error) is ValueError and str(error).startswith("Voice conversation"):
                print(error, file=sys.stderr)
        elif action == "recipe-progress":
            print("Scoped CI recipe progress receipt is missing or invalid.", file=sys.stderr)
        elif action == "web-voice-progress":
            print("Scoped CI web voice progress receipt is missing or invalid.", file=sys.stderr)
        else:
            phase = action if action in {"seed", "start", "verify", "logs", "stop"} else "unknown"
            print(f"Scoped CI {phase} failed; see the structured stack receipts.", file=sys.stderr)
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
