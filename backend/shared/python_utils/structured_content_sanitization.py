# backend/shared/python_utils/structured_content_sanitization.py
#
# Bounded structured prompt-injection classification for external text units.
# The model selects a verdict and exact evidence for server-owned unit IDs.
# Provider output is validated before a caller can mutate its payload.

from __future__ import annotations

import json
import logging
import time
from dataclasses import dataclass
from typing import Any, Optional

from backend.core.api.app.utils.secrets_manager import SecretsManager
from backend.shared.providers.typesafe.client import DecisionProviderError, DecisionRequestTooLarge
from backend.shared.providers.typesafe.batching import (
    MAX_DECISION_BATCHES, DecisionRequest, pack_batches, run_bounded_batches,
)
from backend.shared.providers.typesafe.models import NoulAnswer
from backend.shared.python_utils.prompt_injection_decisions import (
    SAFE_THRESHOLD, injection_probability, injection_questions, locate_injection_spans,
)


MAX_UNIT_CHARS = 4_000
MAX_BATCH_CHARS = 50_000
JEV_SCAN_TIMEOUT_SECONDS = 1.0
SAFETY_ERROR_INVALID = "OUTPUT_SAFETY_INVALID"
SAFETY_ERROR_UNAVAILABLE = "OUTPUT_SAFETY_UNAVAILABLE"
SAFETY_ERROR_TIMEOUT = "OUTPUT_SAFETY_TIMEOUT"
SAFETY_ERROR_TOO_LARGE = "OUTPUT_SAFETY_TOO_LARGE"
logger = logging.getLogger(__name__)

JEV_INJECTION_QUESTION = injection_questions()["prompt_injection"]["instructions"]


@dataclass(frozen=True)
class TextDecision:
    """Validated verdict and character spans in the ASCII-cleaned source unit."""

    verdict: str
    spans: tuple[tuple[int, int], ...] = ()


class StructuredScanError(RuntimeError):
    """A stable scanner error without source text; the caller returns cleaned data."""


def _validate_units(units: list[dict[str, Any]]) -> None:
    ids: set[str] = set()
    for unit in units:
        if not isinstance(unit, dict):
            raise StructuredScanError(SAFETY_ERROR_INVALID)
        unit_id = unit.get("id")
        text = unit.get("text")
        path = unit.get("path")
        if not isinstance(unit_id, str) or not unit_id or unit_id in ids:
            raise StructuredScanError(SAFETY_ERROR_INVALID)
        if not isinstance(text, str) or not text or len(text) > MAX_UNIT_CHARS:
            raise StructuredScanError(SAFETY_ERROR_INVALID)
        if not isinstance(path, str) or any(
            key not in {"id", "path", "text", "context_before", "context_after"} for key in unit
        ):
            raise StructuredScanError(SAFETY_ERROR_INVALID)
        if any(not isinstance(unit.get(key, ""), str) for key in {"context_before", "context_after"}):
            raise StructuredScanError(SAFETY_ERROR_INVALID)
        ids.add(unit_id)
    if not units:
        raise StructuredScanError(SAFETY_ERROR_INVALID)
    if serialized_units_size(units) > MAX_BATCH_CHARS * MAX_DECISION_BATCHES:
        raise StructuredScanError(SAFETY_ERROR_TOO_LARGE)


def serialized_units_size(units: list[dict[str, Any]]) -> int:
    """Return the exact compact JSON character count passed to the provider."""
    return len(json.dumps({"units": units}, ensure_ascii=False, separators=(",", ":")))


async def classify_text_units(
    units: list[dict[str, Any]],
    task_id: str,
    secrets_manager: Optional[SecretsManager],
    cache_service: Optional[Any] = None,
    *,
    require_complete_scan: bool = False,
) -> dict[str, TextDecision]:
    """Scan every unit in bounded batches and return only a complete result."""
    _validate_units(units)
    try:
        batches = pack_batches(units, lambda rows: DecisionRequest(
            {"units": rows}, _jev_questions()), max_state_chars=MAX_BATCH_CHARS)
    except DecisionRequestTooLarge as exc:
        raise StructuredScanError(SAFETY_ERROR_TOO_LARGE) from exc
    except DecisionProviderError as exc:
        raise StructuredScanError(SAFETY_ERROR_UNAVAILABLE) from exc

    async def scan(batch: DecisionRequest) -> dict[str, TextDecision]:
        return await _classify_text_batch(
            batch.state["units"], task_id, secrets_manager,
            require_complete_scan=require_complete_scan,
        )

    try:
        results = await run_bounded_batches(batches, scan)
    except TimeoutError as exc:
        raise StructuredScanError(SAFETY_ERROR_TIMEOUT) from exc
    decisions = {key: value for result in results for key, value in result.items()}
    if set(decisions) != {unit["id"] for unit in units}:
        raise StructuredScanError(SAFETY_ERROR_INVALID)
    logger.info("Structured output safety coverage completed: batches=%d units=%d", len(batches), len(units))
    return decisions


async def _classify_text_batch(
    units: list[dict[str, Any]], task_id: str, secrets_manager: Optional[SecretsManager],
    *, require_complete_scan: bool,
) -> dict[str, TextDecision]:
    """Fast aggregate gate, then typed decisions for each source fragment if needed."""
    from backend.shared.python_utils.strict_output_safety import active_strict_scanner

    evaluator = active_strict_scanner.get()
    if evaluator is not None:
        response = await evaluator(state={"units": units}, questions=_jev_questions())
        answer = response.answers.get("prompt_injection")
        if (set(response.answers) != {"prompt_injection"} or not isinstance(answer, NoulAnswer)
                or answer.noul > SAFE_THRESHOLD):
            raise StructuredScanError(SAFETY_ERROR_UNAVAILABLE)
        return {unit["id"]: TextDecision("safe") for unit in units}

    started = time.monotonic()
    accounting: list[dict[str, Any]] = []
    try:
        try:
            probability = await injection_probability(
                units, secrets_manager=secrets_manager, task_id=task_id,
                timeout_seconds=JEV_SCAN_TIMEOUT_SECONDS, accounting=accounting,
            )
        except DecisionRequestTooLarge:
            raise
        except DecisionProviderError:
            probability = None
        if probability is not None and probability <= SAFE_THRESHOLD:
            return {unit["id"]: TextDecision("safe") for unit in units}
        spans, uncertain = await locate_injection_spans(
            units, secrets_manager=secrets_manager, task_id=task_id, accounting=accounting,
        )
        if probability is not None and require_complete_scan and not spans and not uncertain:
            raise StructuredScanError(SAFETY_ERROR_UNAVAILABLE)
        return {
            unit["id"]: TextDecision(
                "uncertain" if unit["id"] in uncertain else "injection" if unit["id"] in spans else "safe",
                spans.get(unit["id"], ()),
            )
            for unit in units
        }
    except DecisionRequestTooLarge as exc:
        raise StructuredScanError(SAFETY_ERROR_TOO_LARGE) from exc
    except DecisionProviderError as exc:
        raise StructuredScanError(SAFETY_ERROR_UNAVAILABLE) from exc
    finally:
        logger.info(
            "Structured output safety batch completed: units=%d duration_ms=%d model_calls=%d",
            len(units), (time.monotonic() - started) * 1000, len(accounting),
        )


def _jev_questions() -> dict[str, dict[str, Any]]:
    return injection_questions()
