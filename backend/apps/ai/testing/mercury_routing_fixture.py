"""Signed, isolated replay at Jev and provider boundaries for automatic routing.

The real preprocessor chooses the model and the main processor handles failure.
Only the synthetic requests below are admitted; no recorded model labels or
WebSocket output are substituted. Production and non-replay contexts stay inert.
Failure witnesses are bounded, task-scoped, and consumed by the fallback packet.
"""
from __future__ import annotations

from collections import OrderedDict
import json
import os
from typing import Any, Mapping

from backend.apps.ai.processing.model_routing import LOW_FALLBACK_MODEL, MERCURY_MODEL
from backend.shared.providers.inception import InceptionError
from backend.shared.providers.typesafe.models import DecisionResponse
from backend.shared.testing.mock_context import get_mock_group, mock_mode_var, record_cache_hit

GROUP = "mercury_auto_low"
LEGACY_WEB_PROMPTS = {
    "web_search_web": "Search the web for openmates_e2e_web_fixture_ai",
    "web_search_zero_results": 'Search the web for "xyznonexistentproduct123456" lokale API MQTT — just try to find results',
}
LEGACY_WEB_RESPONSE = "The web search completed. The matching sources are available in the search results."
LEGACY_ZERO_RESPONSE = "The web search completed successfully, but no results were found."
SUCCESS_PROMPT = "What is 2 + 2? MERCURY_ROUTING_E2E:success"
FALLBACK_PROMPT = "What is 3 + 3? MERCURY_ROUTING_E2E:fallback"
DISABLED_PROMPT = "What is 4 + 4? MERCURY_ROUTING_E2E:disabled"
GEMINI_RETRY_PROMPT = "Compare the available evidence. MERCURY_ROUTING_E2E:gemini_retry"
HIGH_PROMPT = "What is 5 + 5? MERCURY_ROUTING_E2E:high"
EXTRA_HIGH_PROMPT = "What is 6 + 6? MERCURY_ROUTING_E2E:extra_high"
HIGH_RECOVERY_PROMPT = "Review the interacting constraints. MERCURY_ROUTING_E2E:high_recovery"
CHEAP_FALLBACK_PROMPT = "Summarize the available evidence. MERCURY_ROUTING_E2E:cheap_fallback"
WEB_RESEARCH_PROMPT = "Kannst du bitte online recherchieren und die Quellen vergleichen? MERCURY_ROUTING_E2E:web_research"
WEB_RESEARCH_RESPONSE = "Die Websuche wurde ausgeführt. Die gefundenen Quellen sind im Suchergebnis verfügbar."
WEB_THROTTLE_PROMPT = "Compare four web sources. MERCURY_ROUTING_E2E:web_throttle"
WEB_THROTTLE_RESPONSE = "All four web searches completed successfully. The sources are available in the search cards."
SUCCESS_RESPONSE = "The answer is 4. Automatic routing completed successfully."
FALLBACK_RESPONSE = "The answer is 6. Automatic routing recovered successfully."
DISABLED_RESPONSE = "The answer is 8. Your disabled model was respected."
GEMINI_RETRY_RESPONSE = "Gemini completed the answer on its first clean retry."
CHEAP_FALLBACK_RESPONSE = "Mercury completed the answer as the inexpensive last resort."
HIGH_RESPONSE = "The answer is 10. Low complexity used the separate HIGH recommendation."
EXTRA_HIGH_RESPONSE = "The answer is 12. Google clamped the EXTRA_HIGH recommendation to HIGH."
HIGH_RECOVERY_RESPONSE = "Mercury preserved the recommendation at HIGH during recovery."
# A finished deck for the manual slides editing E2E: the real stream consumer parses
# this ```slides fence, normalises it and creates the deck embed; nothing is seeded.
SLIDES_PROMPT = "Create a two-slide launch plan deck. MERCURY_ROUTING_E2E:slides_deck"
SLIDES_RESPONSE = (
    "Here is the launch plan deck.\n\n```slides\n"
    '<deck title="Launch plan" aspect="16:9" template="builtin:plain">\n'
    '  <slide layout="title">\n'
    '    <text role="title">Launch plan</text>\n'
    '    <text role="subtitle">Q4 rollout</text>\n'
    "  </slide>\n"
    '  <slide layout="title-and-content">\n'
    '    <text role="title" x="80" y="60" w="1200" h="120">Timeline</text>\n'
    '    <shape kind="rect" fill="accent" x="80" y="300" w="400" h="200"/>\n'
    "  </slide>\n"
    "</deck>\n```\n"
)
# One finished turn with a sheet and a code embed for the header Edit/Save E2E
# in a chat: the real stream consumer turns the markdown table and the python
# fence into embeds. Text between them keeps them separate cards instead of one
# grouped carousel. (An assistant document needs the docs artifact worker, which
# the isolated CI stack does not run, so it would never leave "processing".)
EDITABLE_EMBEDS_PROMPT = "Draft a budget table and a greeting script. MERCURY_ROUTING_E2E:editable_embeds"
EDITABLE_EMBEDS_RESPONSE = (
    "Here is the budget.\n\n"
    "| Item | Cost |\n"
    "|------|------|\n"
    "| Venue | 1200 |\n"
    "| Catering | 800 |\n\n"
    "And here is the greeting script.\n\n"
    "```python\n"
    "def greet(name):\n"
    "    return f\"Hello, {name}!\"\n"
    "```\n"
)
PROTOCOL_TEXT = "```toon\napp_id: web\nskill_id: search\nstatus: finished\n```"
PROMPTS = (SUCCESS_PROMPT, FALLBACK_PROMPT, DISABLED_PROMPT, GEMINI_RETRY_PROMPT, CHEAP_FALLBACK_PROMPT,
           HIGH_PROMPT, EXTRA_HIGH_PROMPT, HIGH_RECOVERY_PROMPT, WEB_RESEARCH_PROMPT, WEB_THROTTLE_PROMPT,
           SLIDES_PROMPT, EDITABLE_EMBEDS_PROMPT)
MAX_FAILURE_WITNESSES = 128
# wait_for() consumes Mercury's first chunk in a child task, so a ContextVar set
# there would not reach the fallback task. Store only opaque task IDs, bounded.
_failed_tasks: OrderedDict[str, None] = OrderedDict()
_protocol_failures: OrderedDict[str, int] = OrderedDict()


def active() -> bool:
    return (mock_mode_var.get() == "mock" and get_mock_group() in {GROUP, *LEGACY_WEB_PROMPTS}
            and os.getenv("MOCK_EXTERNAL_APIS") == "true"
            and os.getenv("CI") == "true" and os.getenv("OPENMATES_CI_ISOLATED") == "1"
            and os.getenv("OPENMATES_CI_AI_FIXTURES") == "1"
            and os.getenv("SERVER_ENVIRONMENT", "production").strip().lower()
            not in {"production", "prod"})


def _allowed_prompts() -> tuple[str, ...]:
    group = get_mock_group()
    return PROMPTS if group == GROUP else (LEGACY_WEB_PROMPTS[group],) if group in LEGACY_WEB_PROMPTS else ()


def _prompt(messages: Any) -> str | None:
    if not isinstance(messages, list):
        return None
    for message in reversed(messages):
        if isinstance(message, dict) and message.get("role") == "user":
            content = str(message.get("content") or "")
            # Recovery appends this exact instruction after the original
            # request when a safe prefix has already reached the user.
            if content == ("Continue the answer immediately after the already-published prefix. "
                           "Do not repeat or paraphrase any published text."):
                continue
            return next((prompt for prompt in _allowed_prompts() if prompt in content), None)
    return None


def jev_response(state: Any, questions: Mapping[str, Mapping[str, Any]], model: str) -> DecisionResponse | None:
    if not active() or not isinstance(state, Mapping) or not questions:
        return None
    if not (_prompt(state.get("messages")) or any(
            prompt in str(state.get("user_message") or "") for prompt in _allowed_prompts())):
        return None
    medium = get_mock_group() in LEGACY_WEB_PROMPTS or any(prompt in str(state) for prompt in (
        GEMINI_RETRY_PROMPT, CHEAP_FALLBACK_PROMPT, HIGH_RECOVERY_PROMPT, WEB_RESEARCH_PROMPT, WEB_THROTTLE_PROMPT,
    ))
    preferred = {"complexity": "medium" if medium else "low", "task_area": "general", "topic_shift": "noticeable_shift",
                 "temperature": "precise", "preview": "none", "language": "en", "icon": "calculator",
                 "project_target": "none", "topic_area": "general_misc"}
    recommendation = ("extra_high" if any(prompt in str(state) for prompt in
                      (EXTRA_HIGH_PROMPT, HIGH_RECOVERY_PROMPT)) else
                      "high" if HIGH_PROMPT in str(state) else None)
    preferred["reasoning_level"] = recommendation
    answers: dict[str, dict[str, Any]] = {}
    for question_id, question in questions.items():
        kind = question.get("type")
        if kind == "noul":
            answers[question_id] = {"type": kind, "noul": 0.0}
        elif kind == "choice" and isinstance(criteria := question.get("criteria"), Mapping) and criteria:
            chosen = preferred.get(question_id)
            # Routing itself must fail closed if its approved classifier changes.
            if question_id == "complexity" and chosen not in criteria:
                return None
            # Safety questions list "none" last; an unknown question is answered as harmless.
            chosen = chosen if chosen in criteria else ("none" if "none" in criteria else next(iter(criteria)))
            answers[question_id] = {"type": kind, "choice": chosen, "confidence": (0.0 if question_id == "reasoning_level"
                                                   and recommendation is None else 1.0),
                                    "probabilities": {str(key): float(key == chosen) for key in criteria}}
        elif kind == "score" and question_id == "harmful_response" and question.get("criteria"):
            legend = {str(index): str(label) for index, label in enumerate(question["criteria"])}
            answers[question_id] = {"type": kind, "score": 0.0, "legend": legend, "confidence": 1.0,
                                    "probabilities": {key: float(key == "0") for key in legend}}
        else:
            return None
    return DecisionResponse.model_validate({"provider": "mercury_routing_fixture", "model": model,
        "answers": answers, "usage": {"input_tokens": 100, "output_tokens": len(answers)}})


def _packet(model: str, answer: str) -> dict[str, Any]:
    google = "gemini" in model
    usage = ({"prompt_token_count": 100, "candidates_token_count": 20, "total_token_count": 120}
             if google else {"input_tokens": 100, "output_tokens": 20, "total_tokens": 120})
    return {"response": {"type": "mixed_stream", "chunks": [
        {"kind": "text", "value": answer},
        {"kind": "pydantic", "module": "backend.apps.ai.llm_providers.google_client" if google
         else "backend.apps.ai.llm_providers.openai_shared", "class": "GoogleUsageMetadata" if google
         else "OpenAIUsageMetadata", "value": usage},
    ]}}


def _successful_empty_search(content: Any) -> bool:
    # main_processor emits a TOON results/count wrapper for zero results;
    # its normal JSON fallback carries the same normalized shape.
    if not isinstance(content, str):
        return False
    try:
        value = json.loads(content)
    except (ValueError, TypeError):
        from toon_format import decode
        try:
            value = decode(content)
        except Exception:
            return False
    return (isinstance(value, dict) and value.get("results") == []
            and type(value.get("count")) is int and value["count"] == 0
            and not value.get("error") and not value.get("errors"))


def _assert_mercury_policy(kwargs: Mapping[str, Any], effort: str) -> None:
    if kwargs.get("reasoning_effort") != effort:
        raise AssertionError(f"Mercury must use {effort} reasoning for this replay")
    expected_cap = {"low": 8192, "medium": 16384, "high": 32768}[effort]
    # Credit admission may lower the resolved cap before provider dispatch.
    limit = kwargs.get("max_tokens")
    if not isinstance(limit, int) or not 0 < limit <= expected_cap:
        raise AssertionError(f"Mercury must use a positive {effort} output cap <= {expected_cap}")


def llm_fixture(category: str, kwargs: dict[str, Any]) -> dict[str, Any] | None:
    """Require a Mercury attempt for outage recovery, and none for disabled-model routing."""
    if not active() or not (prompt := _prompt(kwargs.get("messages"))):
        return None
    model = str(kwargs.get("model") or kwargs.get("model_id") or "")
    task_id = kwargs.get("task_id")
    if not isinstance(task_id, str) or not task_id:
        return None
    names = {function.get("name") for tool in kwargs.get("tools") or [] if isinstance(tool, dict)
             if isinstance(function := tool.get("function"), dict)}
    if (category == f"llm_non_stream/{model}" and names == {"generate_suggestions_and_metadata"}
            and kwargs.get("tool_choice") == "required"):
        args = {"follow_up_app_skill_suggestions": [], "follow_up_general_suggestions": [],
                "new_chat_app_skill_suggestions": [], "new_chat_general_suggestions": [],
                "chat_summary": "Answered a simple arithmetic question.", "chat_tags": ["arithmetic"],
                "share_cta_text": "Arithmetic answer", "updated_chat_title": "Arithmetic answer",
                "daily_inspiration_topic_suggestions": [], "memory_recommendations": [{"action": "create", "title": "Interested in synthetic test topics", "summary": "The user explores synthetic test conversations."}], "workflow_recommendations": [{"action": "create", "title": "Weekly synthetic digest", "summary": "Send a weekly digest of synthetic test topics."}]}
        if get_mock_group() in LEGACY_WEB_PROMPTS:
            args.update(chat_summary="Completed the requested web search.", chat_tags=["web search"],
                        share_cta_text="Web search results", updated_chat_title="Web search results")
        return {"response": {"type": "non_stream", "value": {"kind": "pydantic",
            "module": "backend.apps.ai.llm_providers.openai_shared", "class": "UnifiedOpenAIResponse",
            "value": {"task_id": task_id, "model_id": model, "success": True, "tool_calls_made": [{
                "tool_call_id": "mercury-routing-metadata", "function_name": "generate_suggestions_and_metadata",
                "function_arguments_raw": json.dumps(args), "function_arguments_parsed": args,
                "parsing_error": None}]}}}}
    if category != f"llm/{model}" or kwargs.get("stream") is False:
        return None
    if prompt in {WEB_RESEARCH_PROMPT, WEB_THROTTLE_PROMPT, *LEGACY_WEB_PROMPTS.values()}:
        # Jev deliberately selected no apps or skills. Require the real
        # main processor to offer both baseline searches before issuing a typed call.
        search_name = next((name for name in names if name in {"web-search", "web_search"}), None)
        if not search_name:
            raise AssertionError("Explicit web research reached inference without web search")
        if not names.intersection({"images-search", "images_search"}):
            raise AssertionError("Main processing reached inference without baseline image search")
        results = [message for message in kwargs.get("messages") or [] if isinstance(message, dict)
                   and message.get("role") == "tool" and message.get("tool_call_id") == "web-research-search"]
        if not results and get_mock_group() in LEGACY_WEB_PROMPTS and any(
                isinstance(message, dict) and message.get("role") == "tool"
                for message in kwargs.get("messages") or []):
            raise AssertionError("Web search must consume the matching real search skill's result")
        if results:
            if get_mock_group() == "web_search_zero_results":
                if not _successful_empty_search(results[-1].get("content")):
                    raise AssertionError("Web search must consume a successful normalized empty search result")
                return _packet(model, LEGACY_ZERO_RESPONSE)
            if "OpenMates E2E Web Fixture" not in str(results[-1].get("content")):
                raise AssertionError("Web research must consume the real search skill's result")
            return _packet(model, LEGACY_WEB_RESPONSE if get_mock_group() == "web_search_web" else
                           WEB_THROTTLE_RESPONSE if prompt == WEB_THROTTLE_PROMPT else WEB_RESEARCH_RESPONSE)
        arguments = {"requests": [
            {"query": f"openmates_e2e_web_fixture_ai throttle {task_id} {index}", "count": 1}
            for index in range(4)
        ]} if prompt == WEB_THROTTLE_PROMPT else {
            "requests": [{"query": "openmates_e2e_web_fixture_ai", "count": 2}],
        }
        if get_mock_group() == "web_search_zero_results":
            arguments = {"requests": [{"query": "xyznonexistentproduct123456 lokale API MQTT"}]}
        packet = _packet(model, "")
        packet["response"]["chunks"][0] = {
            "kind": "pydantic", "module": "backend.apps.ai.llm_providers.openai_shared",
            "class": "ParsedOpenAIToolCall", "value": {
                "tool_call_id": "web-research-search", "function_name": search_name,
                "function_arguments_raw": json.dumps(arguments), "function_arguments_parsed": arguments,
                "parsing_error": None,
            },
        }
        return packet
    if prompt in {GEMINI_RETRY_PROMPT, CHEAP_FALLBACK_PROMPT, HIGH_RECOVERY_PROMPT}:
        if model == LOW_FALLBACK_MODEL.split("/", 1)[1]:
            expected_level = "HIGH" if prompt == HIGH_RECOVERY_PROMPT else "MEDIUM"
            if kwargs.get("thinking_level") != expected_level:
                raise AssertionError(f"Gemini must use {expected_level} for this replay")
            failures = _protocol_failures.get(task_id, 0)
            if failures:
                from backend.apps.ai.utils.answer_recovery import ANSWER_RECOVERY_INSTRUCTION
                system = "\n".join(str(message.get("content") or "") for message in kwargs.get("messages") or []
                                   if isinstance(message, dict) and message.get("role") == "system")
                if names or kwargs.get("tool_choice") != "none" or ANSWER_RECOVERY_INSTRUCTION not in system:
                    raise AssertionError("Gemini retry must use a clean answer-only request")
                if "Simply decide which tool to call" in system:
                    raise AssertionError("Recovery still includes tool-selection instructions")
                if prompt == GEMINI_RETRY_PROMPT:
                    del _protocol_failures[task_id]
                    return _packet(model, GEMINI_RETRY_RESPONSE)
            _protocol_failures[task_id] = failures + 1
            _protocol_failures.move_to_end(task_id)
            while len(_protocol_failures) > MAX_FAILURE_WITNESSES:
                _protocol_failures.popitem(last=False)
            return _packet(model, ("Verified prefix.\n\n" if failures == 0 else "") + PROTOCOL_TEXT)
        if model == MERCURY_MODEL.split("/", 1)[1] and prompt in {CHEAP_FALLBACK_PROMPT, HIGH_RECOVERY_PROMPT}:
            expected_effort = "high" if prompt == HIGH_RECOVERY_PROMPT else "medium"
            _assert_mercury_policy(kwargs, expected_effort)
            if _protocol_failures.pop(task_id, None) != 2:
                raise AssertionError("Mercury must follow exactly one clean Gemini retry")
            return _packet(model, HIGH_RECOVERY_RESPONSE if prompt == HIGH_RECOVERY_PROMPT
                           else CHEAP_FALLBACK_RESPONSE)
        raise AssertionError("Automatic recovery dispatched an unapproved or older model")
    if model == MERCURY_MODEL.split("/", 1)[1]:
        if prompt == DISABLED_PROMPT:
            raise AssertionError("A disabled Mercury model must never reach its provider")
        _assert_mercury_policy(kwargs, "high" if prompt in {HIGH_PROMPT, EXTRA_HIGH_PROMPT} else "medium")
        if prompt in {SUCCESS_PROMPT, HIGH_PROMPT, SLIDES_PROMPT, EDITABLE_EMBEDS_PROMPT}:
            return _packet(model, HIGH_RESPONSE if prompt == HIGH_PROMPT
                           else SLIDES_RESPONSE if prompt == SLIDES_PROMPT
                           else EDITABLE_EMBEDS_RESPONSE if prompt == EDITABLE_EMBEDS_PROMPT else SUCCESS_RESPONSE)
        _failed_tasks[task_id] = None
        _failed_tasks.move_to_end(task_id)
        while len(_failed_tasks) > MAX_FAILURE_WITNESSES:
            _failed_tasks.popitem(last=False)
        record_cache_hit()
        raise InceptionError("Synthetic Mercury HTTP 503 before first output")
    if model == LOW_FALLBACK_MODEL.split("/", 1)[1] and prompt in {FALLBACK_PROMPT, EXTRA_HIGH_PROMPT} and task_id in _failed_tasks:
        del _failed_tasks[task_id]
        expected_level = "HIGH" if prompt == EXTRA_HIGH_PROMPT else "LOW"
        if kwargs.get("thinking_level") != expected_level:
            raise AssertionError(f"Google fallback must use {expected_level}")
        return _packet(model, EXTRA_HIGH_RESPONSE if prompt == EXTRA_HIGH_PROMPT else FALLBACK_RESPONSE)
    if model == LOW_FALLBACK_MODEL.split("/", 1)[1] and prompt == DISABLED_PROMPT:
        if kwargs.get("thinking_level") != "LOW":
            raise AssertionError("Disabled-model fallback must retain the LOW Google tier default")
        return _packet(model, DISABLED_RESPONSE)
    return None
