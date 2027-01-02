"""Enable recovery for selected real-inference specs in disposable stacks."""

from __future__ import annotations

import json
from pathlib import Path
import subprocess
from typing import Callable

if __package__:
    from .ci_environment import CODEX_REAL_INFERENCE_SPECS, CODEX_WEB_VOICE_POLICY, CODEX_WEB_VOICE_SPEC
else:
    from ci_environment import CODEX_REAL_INFERENCE_SPECS, CODEX_WEB_VOICE_POLICY, CODEX_WEB_VOICE_SPEC

REAL_INFERENCE_RECOVERY_SPECS = CODEX_REAL_INFERENCE_SPECS | {
    "real-inference-task-inline-embeds.spec.ts",
    # Explicit-Project turns are refused on epoch zero (project_focus_admission_unavailable).
    "real-inference-warm-project-edit.spec.ts",
    "real-inference-web-reply-speed.spec.ts",
    "real-inference-cli-project-inline-context.spec.ts",
    # The coding-look recording sends from a chat with an explicit Project focus too.
    "real-inference-agentic-coding-look.spec.ts",
    "real-inference-agentic-coding-look-machine.spec.ts",
    # Metadata that waits in the sealed job exists only for turns admitted on epoch one.
    "real-inference-timeline-card-details.spec.ts",
    # The fallback visual joins the answer through the same sealed job.
    "real-inference-timeline-answer-visuals.spec.ts",
    # A typed answer may begin early only for turns admitted on epoch one.
    "real-inference-timeline-typed-answer.spec.ts",
    # Real servers run on epoch one; on epoch zero a reload sends the answered question again.
    "real-inference-local-agent-hand-over.spec.ts",
    CODEX_WEB_VOICE_SPEC,
}
FIXTURE_FLAG = "OPENMATES_CI_REAL_INFERENCE_RECOVERY_FIXTURE"
WARM_SESSIONS_RECEIPT_FLAG = "OPENMATES_CI_REPORT_WARM_CHAT_SESSIONS"
EXPECTED_ENV = {
    "OPENMATES_CI_REAL_INFERENCE": "1",
    "MOCK_EXTERNAL_APIS": "true",
    "SERVER_ENVIRONMENT": "development",
    "OPENMATES_DEPLOYMENT_MODE": "self_host",
    "CMS_URL": "http://cms:8055",
    "VAULT_URL": "http://vault:8200",
    "HTTPS_PROXY": "http://runner-gateway:3128",
}
READY = {"protocol_epoch": 1, "sends_paused": False, "legacy_in_flight": 0}

ACTIVATE = f"""
import asyncio
import json
import os
from backend.core.api.app.services.cache import CacheService
from backend.core.api.app.services.chat_recovery_cutover import ChatRecoveryCutoverController
from backend.core.api.app.services.chat_recovery_service import ChatRecoveryService
from backend.core.api.app.services.directus import DirectusService

async def activate():
    expected = {dict(EXPECTED_ENV, **{FIXTURE_FLAG: "1"})!r}
    if any(os.getenv(key) != value for key, value in expected.items()):
        raise RuntimeError("Chat recovery requires the disposable real-inference runtime")
    cache = CacheService()
    directus = DirectusService(cache_service=cache)
    try:
        service = ChatRecoveryService(directus)
        state = await service.execute("get_cutover_state", {{"protocol_version": 1}})
        if state != {READY!r}:
            if state != {{"protocol_epoch": 0, "sends_paused": False, "legacy_in_flight": 0}}:
                raise RuntimeError("Disposable Chat recovery requires an idle epoch")
            try:
                await service.execute("set_sends_paused", {{"protocol_version": 1, "sends_paused": True}})
                result = await service.execute("activate_protocol_epoch", {{"protocol_version": 1, "target_epoch": 1}})
                if result.get("activated") is not True:
                    raise RuntimeError("Disposable Chat recovery activation was refused")
            finally:
                await service.execute("set_sends_paused", {{"protocol_version": 1, "sends_paused": False}})
        controller = ChatRecoveryCutoverController(cache, directus)
        durable = await controller.get_state(authoritative=True)
        cached = await controller.get_state()
        if durable != {READY!r} or cached != durable:
            raise RuntimeError("Disposable Chat recovery is not ready")
        if os.getenv({WARM_SESSIONS_RECEIPT_FLAG!r}) == "1":
            from backend.core.api.app.utils.config_manager import ConfigManager

            flags = ConfigManager().get_backend_config().get("feature_flags") or {{}}
            durable = dict(durable, warm_sessions=flags.get("chat_reply_warm_sessions") is True)
        print(json.dumps(durable))
    finally:
        await directus.close()
        await cache.close()

asyncio.run(activate())
"""


def activate_real_inference_recovery(
    spec_name: str, *, compose_path: Path, require_runner: Callable[[], None], compose: Callable,
    report_warm_sessions: bool = False,
) -> dict:
    """Use the existing cutover transaction after checking the real-inference fixture."""
    require_runner()
    if spec_name not in REAL_INFERENCE_RECOVERY_SPECS:
        raise RuntimeError("Chat recovery requires an approved real-inference spec")
    if report_warm_sessions and spec_name != "real-inference-web-reply-speed.spec.ts":
        raise RuntimeError("Warm Chat configuration receipts require the reply speed spec")
    profile = json.loads(compose_path.read_text())
    services = profile.get("services", {})
    api = services.get("api", {})
    gateway_env = services.get("runner-gateway", {}).get("environment", {})
    proxy_policy = (
        CODEX_WEB_VOICE_POLICY if spec_name == CODEX_WEB_VOICE_SPEC else
        "codex" if spec_name in CODEX_REAL_INFERENCE_SPECS else "1"
    )
    if (
        profile.get("name") != "openmates-ci"
        or profile.get("networks", {}).get("default", {}).get("internal") is not True
        or api.get("network_mode") is not None
        or set(api.get("networks", ["default"])) != {"default"}
        or api.get("ports")
        or gateway_env.get("OPENMATES_CI_REAL_INFERENCE_PROXY") != proxy_policy
        or gateway_env.get("OPENMATES_CI_PUBLIC_PROVIDER_PROXY") == "1"
        or any(api.get("environment", {}).get(key) != value for key, value in EXPECTED_ENV.items())
    ):
        raise RuntimeError("Chat recovery requires the private real-inference profile")
    fixture_env = ["-e", f"{FIXTURE_FLAG}=1"]
    if report_warm_sessions:
        fixture_env.extend(("-e", f"{WARM_SESSIONS_RECEIPT_FLAG}=1"))
    try:
        result = compose(
            "exec", "-T", *fixture_env, "api", "python", "-c", ACTIVATE,
            capture=True, timeout=60,
        )
        receipt = json.loads(result.stdout.splitlines()[-1])
    except (IndexError, json.JSONDecodeError, subprocess.CalledProcessError):
        raise RuntimeError("Disposable Chat recovery activation omitted its receipt") from None
    expected = READY
    if report_warm_sessions and isinstance(receipt, dict) and type(receipt.get("warm_sessions")) is bool:
        expected = dict(READY, warm_sessions=receipt["warm_sessions"])
    elif report_warm_sessions:
        raise RuntimeError("Disposable Chat recovery omitted the warm session setting")
    if receipt != expected:
        raise RuntimeError("Disposable Chat recovery activation was incomplete")
    return receipt
