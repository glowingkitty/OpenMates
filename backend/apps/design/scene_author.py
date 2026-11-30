"""Dedicated model and bounded visual review loop for Design scenes."""

from __future__ import annotations

import asyncio
import json
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

from backend.apps.ai.utils.llm_utils import AllServersFailedError, call_main_llm_stream
from backend.apps.design.scene import MAX_SCENE_BYTES, DesignEdits, DesignScene, parse_draft
from backend.apps.design.scene_layout import insert_qr_codes, scene_issues
from backend.apps.design.scene_review import missing_copy, review_preview
from backend.apps.images.vector_author import (
    VECTOR_AUTHOR_MAX_OUTPUT_TOKENS,
    VECTOR_AUTHOR_MODELS,
    VECTOR_AUTHOR_TEMPERATURE,
    VectorUsage,
    normalize_requirements,
    review_with_jev,
)
from backend.shared.python_utils.internal_llm_policy import DEFAULT_POLICY, InternalLlmPolicy
from backend.shared.python_utils.llm_stream_usage import stream_usage_tokens

MAX_AUTHOR_ATTEMPTS = 3
AUTHOR_TIMEOUT_SECONDS = 240
# Layout needs planning (grid, type scale, free space); LOW reasoning produced crowded,
# overlapping drafts. MEDIUM stays within the timeout for single and few-page designs.
DESIGN_AUTHOR_REASONING = "MEDIUM"
REVIEW_CHECKS = (
    "All of the brief's required copy is visible and complete on the appropriate page.",
    "The text has enough room inside its boxes, with no clipped words or obscured lines.",
    "There is one clear focal point and an obvious reading order from headline to details.",
    "Elements are aligned to a consistent grid with even spacing, and nothing overlaps by accident.",
    "The design looks professional and follows the brief, including its colours and style.",
    "Every statement on it comes from the brief or its guidelines: no invented features, claims or slogans.",
)
DESIGN_RULES = """
Units: 1 unit = 1 CSS px at 96 dpi. Print sizes (portrait): A6 397x559, A5 559x794, A4 794x1123,
A3 1123x1587, A2 1587x2245, US Letter 816x1056. Slides and screens: 1920x1080. Instagram post
1080x1350. Use exactly these sizes when the brief names one.
Layout: work on a grid. Print margin at least 38 units (10 mm) on A5/A4 and 57 on A3 and larger;
nothing except backgrounds and decorative shapes may come within 19 units (5 mm) of the edge.
Background colour blocks that reach the page edge must run past it by 12 units (bleed).
Use a 12-column or 6-column grid, align left edges of related text, keep equal gaps (multiples of 8).
Hierarchy: one dominant headline (A4: 64-110 units, bold 700-800), a subline (28-40), body and
details (18-24), small print at least 14. Never more than three type sizes besides small print.
Short lines: at most about 45 characters per line in body text. Line height is fixed at 1.13 x the
font size: the text box height must be at least font size x (1 + 1.13 x (lines - 1)) + 0.2 x font size.
Estimate widths: an average character is 0.55 x font size wide in Sans regular, 0.6 bold, 0.6 Mono.
Give every text box 10 percent spare width. Leave at least 24 units between separate text blocks.
Colour: at most one background, one text colour and two accents; text needs contrast of at least
4.5:1 against what is behind it (3:1 for text 24 units or larger). Put text on calm areas, never on
busy patterns. Decorative paths and shapes go behind text in layer order and never cross words.
Free space is part of the design: at least a quarter of the page stays empty.
Facts (date, time, place, duration, what to bring) are easiest to scan as a short labelled list.
QR codes: when qrCodes are given, reserve each as a square shape layer with id qr-1, qr-2 in that
order, at least 132 units (35 mm) on A4 print, inside the margin, with a short label text next to it
saying where it leads. The square becomes a real QR code automatically; do not draw modules yourself.
Do not invent logos, sponsor marks or facts that the brief does not give. No placeholder or filler text
(such as "logo space", bracketed labels or decorative jargon): every line says something the reader needs.
"""
Progress = Callable[[str, int], Awaitable[None]]


@dataclass(frozen=True)
class DesignAuthorResult:
    scene: DesignScene | None
    model_id: str | None
    attempts: int
    usage: tuple[VectorUsage, ...]
    elapsed_ms: int
    error: str | None = None
    issues: tuple[str, ...] = ()


def _system_prompt(source: DesignScene | None) -> str:
    output = DesignEdits if source is not None else DesignScene
    return (
        "You are a senior graphic designer who authors editable, print-ready visual designs. "
        "Return one JSON object matching the schema. "
        "No markup, external URLs, scripts or Markdown. Layer order is back to front. "
        "Use exact required copy in visible text layers. Choose text boxes with enough height "
        "for the complete line and its descenders, and enough space around dates and captions. "
        "Use only absolute path commands M L H V C Q Z, separated from operands by spaces. "
        + (
            "Edit the supplied base with targeted operations using its page and layer IDs. Retain unrelated content. "
            if source is not None
            else "Create the page count and artboard sizes the brief needs. Use shape and path layers for graphic elements. "
        )
        + "When the request has a palette, use only those colours, in their stated roles. "
        + DESIGN_RULES
        + "Schema: " + json.dumps(output.model_json_schema(), separators=(",", ":"))
    )


async def _draft(
    *, task_id: str, model_id: str, system_prompt: str, messages: list[dict[str, Any]],
    secrets_manager: Any, stream_options: dict[str, Any],
) -> tuple[str, VectorUsage]:
    chunks = []
    size = 0
    input_tokens = output_tokens = 0
    async for chunk in call_main_llm_stream(
        task_id=task_id, model_id=model_id, system_prompt=system_prompt, message_history=messages,
        temperature=VECTOR_AUTHOR_TEMPERATURE, secrets_manager=secrets_manager, max_tokens=VECTOR_AUTHOR_MAX_OUTPUT_TOKENS,
        requested_reasoning_level=DESIGN_AUTHOR_REASONING, private_logging=True,
        **stream_options,
    ):
        if isinstance(chunk, str):
            size += len(chunk.encode())
            if size > MAX_SCENE_BYTES:
                raise ValueError("draft is too large")
            chunks.append(chunk)
        elif (tokens := stream_usage_tokens(chunk)) is not None:
            input_tokens += tokens[0]
            output_tokens += tokens[1]
    return "".join(chunks), VectorUsage("author", model_id, input_tokens, output_tokens)


async def author_design(
    *, task_id: str, brief: str, requirements: tuple[str, ...] = (), exact_copy: tuple[str, ...] = (),
    source: DesignScene | None = None, secrets_manager: Any = None,
    policy: InternalLlmPolicy | None = None, progress: Progress | None = None,
    palette: tuple[dict[str, str], ...] = (), qr_codes: tuple[str, ...] = (),
) -> DesignAuthorResult:
    """Return a checked scene, or a stable refusal, within three author calls.

    Copy, clipping and the deterministic print checks must pass before the visual
    review. When the last attempt still has print issues but complete copy, the scene
    is returned with those issues so the assistant can name them instead of failing.
    """
    start = time.monotonic()
    policy = policy or DEFAULT_POLICY
    routes = tuple(policy.author_routes(VECTOR_AUTHOR_MODELS, required_inputs=("text",), task_id=task_id))
    checks = normalize_requirements((*REVIEW_CHECKS, *requirements))
    envelope: dict[str, Any] = {"brief": brief, "requirements": checks, "exactCopy": exact_copy}
    if palette:
        envelope["palette"] = list(palette)
    if qr_codes:
        envelope["qrCodes"] = list(qr_codes)
    if source is not None:
        envelope["source"] = source.model_dump(by_alias=True, exclude_none=True)
    request = {"role": "user", "content": json.dumps(envelope, ensure_ascii=False)}
    messages = [request]
    system_prompt = _system_prompt(source)
    usage: list[VectorUsage] = []
    index = 0
    model_id = None
    attempts = 0
    error = "design_author_unavailable"

    fallback: tuple[DesignScene, tuple[str, ...]] | None = None

    def result(scene: DesignScene | None = None, issues: tuple[str, ...] = ()) -> DesignAuthorResult:
        return DesignAuthorResult(scene, model_id, attempts, tuple(usage), round((time.monotonic() - start) * 1000),
                                  None if scene else error, issues)

    try:
        async with asyncio.timeout(AUTHOR_TIMEOUT_SECONDS):
            while attempts < MAX_AUTHOR_ATTEMPTS and index < len(routes):
                route = routes[index]
                model_id = route.model_id
                attempts += 1
                if progress is not None:
                    await progress("authoring" if attempts == 1 else "repairing", attempts)
                answer = ""
                try:
                    answer, meter = await _draft(
                        task_id=task_id, model_id=model_id, system_prompt=system_prompt, messages=messages,
                        secrets_manager=secrets_manager, stream_options=policy.stream_options(route),
                    )
                except (AllServersFailedError, ConnectionError, TimeoutError):
                    index += 1
                    continue
                except ValueError:
                    feedback = "Return a complete scene within the allowed output size."
                    error = "design_scene_invalid"
                else:
                    usage.append(meter)
                    try:
                        scene = parse_draft(answer, source)
                    except ValueError:
                        feedback = "Return one valid JSON object matching the scene or edit schema."
                        error = "design_scene_invalid"
                    else:
                        scene, qr_issues = await asyncio.to_thread(insert_qr_codes, scene, qr_codes)
                        absent_copy = missing_copy(scene, exact_copy)
                        svg, clipped = await asyncio.to_thread(review_preview, scene)
                        layout = (*qr_issues, *await asyncio.to_thread(scene_issues, scene))
                        if not absent_copy and not clipped and not qr_issues and (
                                fallback is None or len(layout) <= len(fallback[1])):
                            fallback = (scene, layout)
                        if absent_copy or clipped or layout:
                            feedback = json.dumps({"missingCopy": absent_copy, "clippedLayers": clipped,
                                                   "printIssues": layout[:24]}, ensure_ascii=False)
                            error = "design_review_rejected"
                        else:
                            if progress is not None:
                                await progress("reviewing", attempts)
                            review = await review_with_jev(
                                svg=svg, prompt=brief, requirements=checks, is_modification=source is not None,
                                secrets_manager=secrets_manager, task_id=task_id, policy=policy,
                            )
                            if review.input_tokens or review.output_tokens:
                                usage.append(VectorUsage("review", review.model_id, review.input_tokens, review.output_tokens))
                            if review.status == "accepted" and review.accepted:
                                return result(scene)
                            if review.status == "unavailable":
                                error = "design_review_unavailable"
                                return result()
                            feedback = review.feedback or "Make the complete required copy and layout readable."
                            fallback = (scene, (f"Visual review: {feedback}"[:600],))
                            error = "design_review_rejected"
                messages = [
                    request,
                    {"role": "assistant", "content": answer or "{}"},
                    {"role": "user", "content": f"Correct the draft. Validation feedback: {feedback} Return the complete JSON object."},
                ]
    except TimeoutError:
        error = "design_author_timeout"
    if fallback is not None:
        return result(*fallback)
    return result()
