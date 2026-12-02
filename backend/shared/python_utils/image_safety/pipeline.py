# backend/shared/python_utils/image_safety/pipeline.py
#
# Image safety pipeline orchestrator — Steps 0-5 from the architecture doc.
#
# Architecture: docs/architecture/image-safety-pipeline.md §2, §3
#
# Two entry points:
#   validate_input(...)  → runs Step 1 + Step 2 on a reference image before
#                          we pay the generation provider
#   validate_output(...) → runs Step 4 on the provider's result before we
#                          store it in S3
#
# Both return a PipelineDecision. On block, the caller:
#   1. Writes the audit log entry (via write_audit_entry)
#   2. Records the strike (via StrikeCounter.record_strike)
#   3. Marks the assistant_response_id as rejected (handled by the caller —
#      see generate_task.py integration)
#   4. Returns the structured tool response to the LLM

import logging
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

from backend.core.api.app.utils.secrets_manager import SecretsManager
from .jev_signals import jev_image_review, jev_prompt_verdict
from .messages import build_rejection_payload, category_info
from .policy import get_policy_markdown

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Public types
# ---------------------------------------------------------------------------

@dataclass
class SafetyRejection:
    """A structured rejection returned by the pipeline."""

    category: str
    severity: str
    reason: str  # short machine-readable reason (for audit log)
    user_facing_message: str
    tool_response: Dict[str, Any]
    stage: str  # "input" | "output"
    sightengine_audit: Dict[str, Any] = field(default_factory=dict)
    vlm_audit: Dict[str, Any] = field(default_factory=dict)
    safeguard_audit: Dict[str, Any] = field(default_factory=dict)


@dataclass
class PipelineDecision:
    """Result of validate_input / validate_output."""

    allowed: bool
    rejection: Optional[SafetyRejection] = None
    # Kept for audit logging on the allow path
    sightengine_audit: Dict[str, Any] = field(default_factory=dict)
    vlm_audit: Dict[str, Any] = field(default_factory=dict)
    safeguard_audit: Dict[str, Any] = field(default_factory=dict)


# ---------------------------------------------------------------------------
# Pipeline
# ---------------------------------------------------------------------------

class ImageSafetyPipeline:
    """Run typed decisions on image generation prompts, references and results."""

    # -----------------------------------------------------------------------
    # Input stage — called before provider generation
    # -----------------------------------------------------------------------

    async def validate_input(
        self,
        *,
        prompt: str,
        reference_images: List[Tuple[bytes, str]],  # [(bytes, mime_type), ...]
        secrets_manager: SecretsManager,
    ) -> PipelineDecision:
        """Check the prompt alone, or inspect each reference image with the prompt."""
        if not reference_images:
            return await self._validate_text_to_image(
                prompt=prompt, secrets_manager=secrets_manager
            )

        for image_bytes, _ in reference_images:
            decision = await self._validate_single_image(
                prompt=prompt,
                image_bytes=image_bytes,
                stage="input",
                secrets_manager=secrets_manager,
            )
            if not decision.allowed:
                return decision

        # All images passed — final allow decision
        return PipelineDecision(allowed=True)

    async def _validate_text_to_image(
        self,
        *,
        prompt: str,
        secrets_manager: SecretsManager,
    ) -> PipelineDecision:
        verdict = await jev_prompt_verdict(
            prompt=prompt, policy_markdown=get_policy_markdown(), secrets_manager=secrets_manager,
        )
        if verdict is not None and verdict.decision == "allow":
            return PipelineDecision(allowed=True, safeguard_audit=verdict.to_audit_dict())
        return self._rejection(
            stage="input",
            category=verdict.category if verdict else "safeguard_not_configured",
            reason="policy:block" if verdict else "policy:unavailable",
            verdict_audit=verdict.to_audit_dict() if verdict else {},
        )

    async def _validate_single_image(
        self, *, prompt: str, image_bytes: bytes, stage: str, secrets_manager: SecretsManager,
    ) -> PipelineDecision:
        review = await jev_image_review(
            image_bytes=image_bytes, prompt=prompt, stage=stage,
            policy_markdown=get_policy_markdown(), secrets_manager=secrets_manager,
        )
        if review is None:
            return self._rejection(stage=stage, category="safeguard_not_configured", reason="policy:unavailable")
        findings, verdict = review
        findings_audit = findings.to_audit_dict()
        if findings.hard_block:
            return self._rejection(
                stage=stage, category=findings.category_hint or "unknown",
                reason=f"{findings.classifier}:{findings.hard_block_reason}", findings_audit=findings_audit,
            )
        if verdict is not None and verdict.decision == "allow":
            return PipelineDecision(
                allowed=True, sightengine_audit=findings_audit, safeguard_audit=verdict.to_audit_dict(),
            )
        return self._rejection(
            stage=stage, category=verdict.category if verdict else "safeguard_not_configured",
            reason="policy:block" if verdict else "policy:unavailable", findings_audit=findings_audit,
            verdict_audit=verdict.to_audit_dict() if verdict else {},
        )

    @staticmethod
    def _rejection(
        *, stage: str, category: str, reason: str,
        findings_audit: Dict[str, Any] | None = None, verdict_audit: Dict[str, Any] | None = None,
    ) -> PipelineDecision:
        info = category_info(category)
        findings_audit = findings_audit or {}
        verdict_audit = verdict_audit or {}
        return PipelineDecision(
            allowed=False,
            sightengine_audit=findings_audit,
            safeguard_audit=verdict_audit,
            rejection=SafetyRejection(
                category=category, severity=info["severity"], reason=reason,
                user_facing_message=info["message"], tool_response=build_rejection_payload(category),
                stage=stage, sightengine_audit=findings_audit, safeguard_audit=verdict_audit,
            ),
        )

    # -----------------------------------------------------------------------
    # Output stage — called after provider generation, before S3 write
    # -----------------------------------------------------------------------

    async def validate_output(
        self,
        *,
        prompt: str,
        image_bytes: bytes,
        mime_type: str,
        secrets_manager: SecretsManager,
    ) -> PipelineDecision:
        """Run Step 4 (output stage) on a single generated image."""
        return await self._validate_single_image(
            prompt=prompt,
            image_bytes=image_bytes,
            stage="output",
            secrets_manager=secrets_manager,
        )


_singleton: Optional[ImageSafetyPipeline] = None


def get_pipeline() -> ImageSafetyPipeline:
    """Return the process-wide pipeline singleton."""
    global _singleton
    if _singleton is None:
        _singleton = ImageSafetyPipeline()
    return _singleton
