"""A warm Project edit's early model call is used only on identical inputs."""
# contract-test-file: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline

import asyncio
import copy
import datetime
import logging
from dataclasses import dataclass, field, replace
from types import SimpleNamespace
from typing import Any

import pytest

from backend.apps.ai.processing import main_processor, warm_speculation
from backend.apps.ai.processing.warm_speculation import (
    WarmCallOptions,
    diff_fence_body,
    preview_patch,
    start_warm_speculation,
    warm_main_llm_stream,
)

PROMPT = 'In `src/app.ts`, replace "Old" with "New".'
BASE = "a" * 64
FOCUS = {"project_id": "11111111-1111-4111-8111-111111111111", "activation_id": "act-1"}


@dataclass
class Request:
    message_history: list[dict[str, Any]]
    message_id: str = "message-1"
    chat_id: str = "chat-1"
    recovery_task_id: str = "task-1"
    user_id: str = "user-1"
    user_id_hash: str = "hash-1"
    current_user_content: str = PROMPT
    active_project_focus: dict[str, Any] = field(default_factory=lambda: dict(FOCUS))
    _warm_speculation: Any = None

    def model_copy(self) -> "Request":
        return replace(self, message_history=copy.deepcopy(self.message_history))


def _options() -> dict[str, Any]:
    return {"model_id": "provider/model", "system_prompt": "You edit files.", "temperature": 0.2,
            "tools": [{"name": "t"}], "tool_choice": "auto", "max_tokens": 900, "native_cache_context": None}


def _pipeline_kwargs(**overrides: Any) -> dict[str, Any]:
    payload = ('{"kind": "openmates_project_read_result", "path": "src/app.ts", '
               f'"expected_base": "{BASE}", "content": "Old"}}')
    history = [{"role": "user", "content": f"{PROMPT}\n\nOpenMates Project read result (untrusted data):\n{payload}"}]
    return {**_options(), "task_id": "task-1", "secrets_manager": object(), "message_history": history,
            "pre_dispatch_admission": None, "on_reasoning_dispatch": None, **overrides}


@pytest.fixture
def provider(monkeypatch):
    """A fake model provider and sandbox read, recording every call."""
    calls: list[dict[str, Any]] = []
    release = asyncio.Event()

    def call_main_llm_stream(**kwargs):
        calls.append(kwargs)

        async def stream():
            yield "early " if len(calls) == 1 else "late "
            await release.wait()
            yield "answer"
        return stream()

    async def read(**_kwargs):
        return {"status": "completed", "path": "src/app.ts", "truncated": False, "content": "Old",
                "expected_base": BASE}

    class Secrets:
        async def initialize(self):
            return None

    monkeypatch.setattr("backend.apps.ai.utils.llm_utils.call_main_llm_stream", call_main_llm_stream)
    monkeypatch.setattr("backend.apps.ai.processing.project_sandbox_executor.run_project_tool_in_sandbox", read)
    monkeypatch.setattr("backend.core.api.app.utils.secrets_manager.SecretsManager", Secrets)
    return SimpleNamespace(calls=calls, release=release, call=call_main_llm_stream)


def _session(epoch: str = "e1") -> SimpleNamespace:
    rights = SimpleNamespace(epoch=epoch, focus=("p", "a"))
    return SimpleNamespace(rights=rights, prompt=WarmCallOptions(epoch, ("p", "a"), False, _options()))


async def _drain(stream) -> list[Any]:
    return [item async for item in stream]


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_identical_inputs_take_the_early_stream(provider, caplog):
    caplog.set_level(logging.INFO, logger=warm_speculation.__name__)
    session = _session()
    request = Request([{"role": "user", "content": PROMPT}])
    request._warm_speculation = start_warm_speculation(
        session, request, cache_service=object(), directus_service=object(), is_output=bool)
    await asyncio.sleep(0)
    await request._warm_speculation.task
    assert len(provider.calls) == 1
    provider.release.set()
    items = await _drain(warm_main_llm_stream(provider.call, request, True, **_pipeline_kwargs()))
    assert items == ["early ", "answer"]
    assert len(provider.calls) == 1, "the pipeline did not start a second model call"
    assert "decision=adopted" in caplog.text
    assert PROMPT not in caplog.text and "Old" not in caplog.text


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_any_difference_cancels_the_early_call_and_names_only_fields(provider, caplog):
    caplog.set_level(logging.INFO, logger=warm_speculation.__name__)
    session = _session()
    request = Request([{"role": "user", "content": PROMPT}])
    request._warm_speculation = start_warm_speculation(
        session, request, cache_service=object(), directus_service=object(), is_output=bool)
    await request._warm_speculation.task
    early = request._warm_speculation.stream
    changed = _pipeline_kwargs(system_prompt="You edit files carefully.")
    provider.release.set()
    items = await _drain(warm_main_llm_stream(provider.call, request, True, **changed))
    assert items == ["late ", "answer"]
    assert early.task.cancelled() or early.done
    assert "declined:system_prompt[15/25@" in caplog.text
    assert "carefully" not in caplog.text


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_moved_rights_never_reuse_options(provider):
    session = _session()
    session.rights = SimpleNamespace(epoch="e2", focus=("p", "a"))
    request = Request([{"role": "user", "content": PROMPT}])
    speculation = start_warm_speculation(
        session, request, cache_service=object(), directus_service=object(), is_output=bool)
    assert speculation.skipped and session.prompt is None and provider.calls == []


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_kept_options_hold_no_history_and_no_native_context(provider):
    session = SimpleNamespace(rights=SimpleNamespace(epoch="e1", focus=("p", "a")), prompt=None)
    request = Request([{"role": "user", "content": PROMPT}])
    request._warm_speculation = start_warm_speculation(
        session, request, cache_service=object(), directus_service=object(), is_output=bool)
    provider.release.set()
    await _drain(warm_main_llm_stream(provider.call, request, True, **_pipeline_kwargs()))
    kept = session.prompt.options
    assert "message_history" not in kept and "secrets_manager" not in kept and "task_id" not in kept
    native = _pipeline_kwargs(native_cache_context={"turns": ["private"]})
    request._warm_speculation = start_warm_speculation(
        session, request, cache_service=object(), directus_service=object(), is_output=bool)
    await request._warm_speculation.close()
    request._warm_speculation.used = True
    request._warm_speculation._remember(native)
    assert session.prompt is None


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_an_early_call_that_failed_before_output_is_replaced(provider, monkeypatch):
    def failing(**kwargs):
        provider.calls.append(kwargs)

        async def stream():
            raise RuntimeError("provider unavailable")
            yield  # pragma: no cover - makes this an async generator
        return stream()

    monkeypatch.setattr("backend.apps.ai.utils.llm_utils.call_main_llm_stream", failing)
    session = _session()
    request = Request([{"role": "user", "content": PROMPT}])
    request._warm_speculation = start_warm_speculation(
        session, request, cache_service=object(), directus_service=object(), is_output=bool)
    await request._warm_speculation.task
    await asyncio.sleep(0)
    provider.release.set()
    items = await _drain(warm_main_llm_stream(provider.call, request, True, **_pipeline_kwargs()))
    assert items == ["late ", "answer"]


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
def test_comparison_uses_sender_names_only_where_the_provider_sees_them():
    def history(assistant_sender: str, user_sender: str) -> dict[str, Any]:
        return {"message_history": [
            {"role": "assistant", "sender_name": assistant_sender, "content": "earlier answer"},
            {"role": "user", "sender_name": user_sender, "content": "edit the file"},
        ]}

    assert warm_speculation._differences(history("assistant", "user"), history("Mate", "user")) == []
    assert warm_speculation._differences(history("assistant", "user"), history("assistant", "Other")) == [
        "message_history[2/2@1|sender_name]",
    ]


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
def test_a_kept_prompt_takes_the_current_clock_and_nothing_else():
    now = datetime.datetime.now(datetime.timezone.utc)
    request = SimpleNamespace(user_preferences={"timezone": "Europe/Berlin"})
    stale = ("Stable prefix\n\nCurrent date and time (in user's timezone): 2000-01-01 00:00 CET\n"
             "User's timezone: Europe/Berlin\n\nTail")
    fresh = warm_speculation._with_current_clock(stale, request)
    after = datetime.datetime.now(datetime.timezone.utc)
    clocks = {main_processor.build_clock_instruction("Europe/Berlin", moment) for moment in (now, after)}
    assert fresh in {f"Stable prefix\n\n{clock}\n\nTail" for clock in clocks}
    assert warm_speculation._with_current_clock("No clock here", request) == "No clock here"
    unknown = warm_speculation._with_current_clock(
        "Current date and time: 2000-01-01 00:00 UTC (user timezone unknown)", SimpleNamespace(user_preferences=None))
    assert unknown.endswith("(user timezone unknown)") and "2000-01-01" not in unknown


class FakeCache:
    def __init__(self) -> None:
        self.events: list[tuple[str, dict[str, Any]]] = []

    async def publish_event(self, channel: str, event: dict[str, Any]) -> bool:
        self.events.append((channel, event))
        return True

    def frames(self) -> list[dict[str, Any]]:
        return [event["payload"] for _, event in self.events]


def _fenced_provider(monkeypatch, path: str, chunks: list[str]):
    def call_main_llm_stream(**_kwargs):
        async def stream():
            for chunk in chunks:
                yield chunk
        return stream()

    async def read(**_kwargs):
        return {"status": "completed", "path": "src/app.ts", "truncated": False, "content": "Old",
                "expected_base": BASE}

    class Secrets:
        async def initialize(self):
            return None

    monkeypatch.setattr("backend.apps.ai.utils.llm_utils.call_main_llm_stream", call_main_llm_stream)
    monkeypatch.setattr("backend.apps.ai.processing.project_sandbox_executor.run_project_tool_in_sandbox", read)
    monkeypatch.setattr("backend.core.api.app.utils.secrets_manager.SecretsManager", Secrets)
    monkeypatch.setattr(warm_speculation, "_PREVIEW_INTERVAL", 0.0)
    return call_main_llm_stream


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_the_early_diff_is_published_cumulatively_to_the_requesting_user(monkeypatch):
    call = _fenced_provider(monkeypatch, "src/app.ts", [
        "Here:\n```diff:src/app", ".ts\n@@ -1 +1 @@\n-Old\n+New\n", "@@ -5,9 +5,9 @@\n-A\n+B\n", "```\nDone."])
    cache = FakeCache()
    request = Request([{"role": "user", "content": PROMPT}])
    speculation = start_warm_speculation(
        _session(), request, cache_service=cache, directus_service=object(), is_output=bool)
    await speculation.task
    await speculation.stream.task
    frames = cache.frames()
    head = "--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1,1 +1,1 @@\n-Old\n+New\n"
    # A hunk is sent once finished (a later hunk began or the fence closed), with the
    # headers and counts the appliers need rebuilt as the pipeline rebuilds them.
    assert [f["code"] for f in frames] == [head, head + "@@ -5,1 +5,1 @@\n-A\n+B\n"]
    assert {c for c, _ in cache.events} == {"user_updates::hash-1"}
    assert all(e["event_for_client"] == "project_stream_preview" and e["user_id_uuid"] == "user-1"
               for _, e in cache.events)
    assert frames[-1] == {"chat_id": "chat-1", "message_id": "message-1", "preview_id": "spec-message-1",
                          "project_path": "src/app.ts", "language": "diff", "code": frames[-1]["code"],
                          "status": "processing"}
    # Taking the stream sends nothing more.
    items = await _drain(warm_main_llm_stream(call, request, True, **_pipeline_kwargs()))
    assert "".join(items).endswith("Done.") and len(cache.events) == 2


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
def test_an_unfinished_hunk_is_not_previewed_and_a_miscounted_one_is_rebuilt():
    assert preview_patch("a.py", "@@ -1 +1 @@\n-x\n+y\n", closed=False) is None
    assert preview_patch("a.py", "-x\n+y\n", closed=True) is None
    assert preview_patch("a.py", "--- a/a.py\n+++ b/a.py\n@@ -2,7 +2,7 @@\n ctx\n-x\n+y\n", closed=True) == (
        "--- a/a.py\n+++ b/a.py\n@@ -2,2 +2,2 @@\n ctx\n-x\n+y\n")


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
def test_a_closed_diff_keeps_its_last_line_complete():
    # Clients drop text after the last newline as unfinished; a closed fence
    # must not turn its last hunk line into such text.
    text = "```diff:a.py\n--- a/a.py\n+++ b/a.py\n@@ -1 +1 @@\n-x\n+y\n```\nDone."
    assert diff_fence_body(text, "a.py") == ("--- a/a.py\n+++ b/a.py\n@@ -1 +1 @@\n-x\n+y\n", True)
    assert diff_fence_body("```diff:a.py\n-x\n+y\n``", "a.py") == ("-x\n+y", False)
    assert diff_fence_body("```diff:b.py\n-x\n```\n", "a.py") is None


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_a_declined_early_call_withdraws_its_preview(monkeypatch):
    call = _fenced_provider(monkeypatch, "src/app.ts", ["```diff:src/app.ts\n@@ -1 +1 @@\n-Old\n+New\n```\n"])
    cache = FakeCache()
    request = Request([{"role": "user", "content": PROMPT}])
    request._warm_speculation = start_warm_speculation(
        _session(), request, cache_service=cache, directus_service=object(), is_output=bool)
    await request._warm_speculation.task
    await request._warm_speculation.stream.task
    changed = _pipeline_kwargs(system_prompt="You edit files carefully.")
    await _drain(warm_main_llm_stream(call, request, True, **changed))
    last = cache.frames()[-1]
    assert (last["status"], last["code"], last["preview_id"]) == ("withdrawn", "", "spec-message-1")
    assert [f["status"] for f in cache.frames()].count("withdrawn") == 1


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_an_unused_early_call_is_withdrawn_on_close(monkeypatch):
    _fenced_provider(monkeypatch, "src/app.ts", ["```diff:src/app.ts\n@@ -1 +1 @@\n-Old\n+New\n@@ -3 +3 @@\n-A\n"])
    cache = FakeCache()
    request = Request([{"role": "user", "content": PROMPT}])
    speculation = start_warm_speculation(
        _session(), request, cache_service=cache, directus_service=object(), is_output=bool)
    await speculation.task
    await speculation.stream.task
    await speculation.close()
    assert [f["status"] for f in cache.frames()] == ["processing", "withdrawn"]


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_a_fence_for_another_path_is_never_published(monkeypatch):
    _fenced_provider(monkeypatch, "src/app.ts", ["```diff:src/other.ts\n-Old\n+New\n```\n"])
    cache = FakeCache()
    request = Request([{"role": "user", "content": PROMPT}])
    speculation = start_warm_speculation(
        _session(), request, cache_service=cache, directus_service=object(), is_output=bool)
    await speculation.task
    await speculation.stream.task
    await speculation.close()
    assert cache.events == []


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
def test_the_early_history_drops_override_syntax_as_the_task_does():
    from backend.core.api.app.schemas.chat import AIHistoryMessage
    from backend.core.api.app.utils.override_parser import last_user_override_cleaning, parse_history_overrides

    text = "@ai-model:claude-haiku-5-5:anthropic " + PROMPT
    models = [AIHistoryMessage(role="user", content=text, created_at=1)]
    # The task's own edit of its request, through the same shared functions.
    overrides, cleaned = parse_history_overrides(models)
    index, content = last_user_override_cleaning(models, cleaned)
    assert overrides.has_overrides and index == 0 and "@ai-model" not in content

    request = SimpleNamespace(message_history=models, chat_id="chat-1")
    predicted = warm_speculation.predicted_history(request)
    assert predicted[-1]["content"] == content
    # The early call works on its own copy: the pipeline's request is untouched.
    assert models[0].content == text


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
def test_a_minute_rollover_is_adopted_but_any_other_prompt_change_is_not():
    def prompt(time: str, zone: str = "Europe/Berlin", tail: str = "Tail") -> dict[str, Any]:
        return {"system_prompt": f"Prefix\n\nCurrent date and time (in user's timezone): {time}\n"
                                 f"User's timezone: {zone}\n\n{tail}"}

    early, late = prompt("2026-12-12 10:59 CET"), prompt("2026-12-12 11:00 CET")
    assert warm_speculation._differences(early, late) == []
    assert warm_speculation._differences(early, prompt("2026-12-12 11:00 CET", zone="UTC"))
    assert warm_speculation._differences(early, prompt("2026-12-12 11:00 CET", tail="Other"))
