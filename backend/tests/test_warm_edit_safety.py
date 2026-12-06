"""Warm Project edits: sticky routing never skips the turn's own safety verdict."""
# contract-test-file: infrastructure

import asyncio
from types import SimpleNamespace

import pytest

from backend.apps.ai.processing import main_processor, warm_edit_safety


def _request(message_id: str = "m1", activation: str | None = "act-1"):
    focus = {"activation_id": activation, "project_id": "p1", "team_id": None, "focus_id": "f1"} if activation else None
    return SimpleNamespace(user_id="u1", chat_id="c1", message_id=message_id, active_project_focus=focus)


@pytest.fixture(autouse=True)
def _clean_state():
    warm_edit_safety._sticky.clear()
    warm_edit_safety._pending.clear()
    warm_edit_safety._write_gates.clear()
    yield
    warm_edit_safety._sticky.clear()
    warm_edit_safety._pending.clear()
    warm_edit_safety._write_gates.clear()


def test_sticky_decision_is_bound_to_activation_model_and_ttl(monkeypatch):
    warm_edit_safety.remember(_request(), None, {"category": "coding", "wellbeing_scores": {"x": 0.9}})
    assert warm_edit_safety.recall(_request("m2"), None) == {"category": "coding"}
    assert warm_edit_safety.recall(_request("m2"), "other-model") is None
    assert warm_edit_safety.recall(_request("m2", activation="act-2"), None) is None
    assert warm_edit_safety.recall(_request("m2", activation=None), None) is None
    clock = warm_edit_safety.time.monotonic() + warm_edit_safety.STICKY_DECISION_TTL_SECONDS + 1
    monkeypatch.setattr(warm_edit_safety.time, "monotonic", lambda: clock)
    assert warm_edit_safety.recall(_request("m2"), None) is None


# contract-test: supporting surface=rest_api assertions=chat-request-safety.confirm-before-block,chat-request-safety.block-clear-facilitation
@pytest.mark.asyncio
async def test_blocked_verdict_stops_main_processing_before_any_model_call():
    async def decision():
        return {"harmful_or_illegal": 9}

    async def evaluate(arguments):
        assert arguments["harmful_or_illegal"] == 9
        return warm_edit_safety.WarmSafetyVerdict(blocked_text="I can't help with that request.")

    request = _request()
    warm_edit_safety.start_gate(request, decision(), evaluate)
    reply, instruction = await main_processor._warm_safety_block(request, SimpleNamespace(), "[t]")
    assert reply == "I can't help with that request."
    assert instruction is None
    # The verdict is consumed once; a later call finds no gate.
    assert await main_processor._warm_safety_block(request, SimpleNamespace(), "[t]") == (None, None)


# contract-test: supporting surface=rest_api assertions=chat-request-safety.confirm-before-block,chat-request-safety.block-clear-facilitation
@pytest.mark.asyncio
async def test_unavailable_decision_fails_closed_and_forgets_sticky_routing():
    request = _request()
    warm_edit_safety.remember(request, None, {"category": "coding"})

    async def decision():
        raise TimeoutError("jev down")

    async def evaluate(_arguments):
        raise AssertionError("not evaluated")

    warm_edit_safety.start_gate(request, decision(), evaluate)
    reply, _ = await main_processor._warm_safety_block(request, SimpleNamespace(), "[t]")
    assert reply == main_processor.STANDARDIZED_USER_ERROR_MESSAGE
    assert warm_edit_safety.recall(_request("m2"), None) is None


@pytest.mark.asyncio
async def test_allowed_verdict_applies_this_turns_wellbeing(monkeypatch):
    started = asyncio.Event()

    async def decision():
        started.set()
        return {}

    async def evaluate(_arguments):
        return warm_edit_safety.WarmSafetyVerdict(blocked_text=None, wellbeing_scores={"distress": 0.8})

    monkeypatch.setattr(main_processor, "wellbeing_assess", lambda _req, results: results.wellbeing_scores)
    monkeypatch.setattr(main_processor, "wellbeing_instruction_for",
                        lambda scores: "Be gentle." if scores else None)
    request = _request()
    results = SimpleNamespace(wellbeing_scores=None)
    warm_edit_safety.start_gate(request, decision(), evaluate)
    reply, instruction = await main_processor._warm_safety_block(request, results, "[t]")
    assert started.is_set()
    assert reply is None
    assert instruction == "Be gentle."
    assert results.wellbeing_scores == {"distress": 0.8}


def test_related_work_pick_carries_to_the_next_sticky_turn_of_the_same_activation():
    request = _request()
    warm_edit_safety.remember(request, None, {"category": "coding", "relevant_related_work": None})
    warm_edit_safety.remember_related(request, [{"id": "t1", "kind": "task", "revision": "r1", "extra": "x"}])
    assert warm_edit_safety.recall(_request("m2"), None)["relevant_related_work"] == [
        {"id": "t1", "kind": "task", "revision": "r1"}]
    # The next turn's fresh decision has no related-work pick; the kept one survives.
    warm_edit_safety.remember(_request("m2"), None, {"category": "coding", "relevant_related_work": None})
    assert warm_edit_safety.recall(_request("m3"), None)["relevant_related_work"][0]["id"] == "t1"
    # Another activation never receives it.
    warm_edit_safety.remember_related(_request("m4", activation="act-2"), [])
    assert warm_edit_safety.recall(_request("m5"), None)["relevant_related_work"][0]["id"] == "t1"


async def _stream(*items, error=None):
    for item in items:
        yield item
    if error is not None:
        raise error


def _verdict_task(verdict):
    async def run():
        return verdict
    return asyncio.ensure_future(run())


def _gate(request, verdict_future, release):
    seen = warm_edit_safety.OptimisticVerdict()
    allowed = warm_edit_safety.open_write_gate(request, verdict_future, seen, release)
    return seen, allowed


# contract-test: supporting surface=rest_api assertions=chat-request-safety.confirm-before-block,chat-request-safety.block-clear-facilitation
@pytest.mark.asyncio
async def test_optimistic_output_streams_before_the_verdict_and_writes_wait_for_it():
    request = _request()
    verdict = asyncio.get_running_loop().create_future()
    seen, allowed = _gate(request, verdict, lambda v: v.blocked_text is None)
    stream = warm_edit_safety.stream_alongside_verdict(_stream("a", "b"), allowed)
    assert await anext(stream) == "a"  # shown while Jev is still deciding
    write = asyncio.ensure_future(warm_edit_safety.write_allowed(request))
    await asyncio.sleep(0)
    assert not write.done()  # no Project write before the verdict
    verdict.set_result(warm_edit_safety.WarmSafetyVerdict(blocked_text=None))
    assert [item async for item in stream] == ["b"]
    assert await write is True and seen.released and seen.decided
    warm_edit_safety.close_write_gate(request)


# contract-test: supporting surface=rest_api assertions=chat-request-safety.confirm-before-block,chat-request-safety.block-clear-facilitation
@pytest.mark.asyncio
async def test_a_blocking_verdict_stops_the_stream_at_once_and_refuses_every_write():
    request = _request()
    closed = []
    more = asyncio.Event()

    async def provider():
        try:
            yield "```diff:index.html\n"
            await more.wait()  # the model is still writing when Jev blocks
            yield "-old\n+new\n```"
        finally:
            closed.append(True)

    verdict = asyncio.get_running_loop().create_future()
    seen, allowed = _gate(request, verdict, lambda v: v.blocked_text is None)
    stream = warm_edit_safety.stream_alongside_verdict(provider(), allowed)
    assert await anext(stream) == "```diff:index.html\n"
    write = asyncio.ensure_future(warm_edit_safety.write_allowed(request))
    verdict.set_result(warm_edit_safety.WarmSafetyVerdict(blocked_text="I can't help with that request."))
    assert [item async for item in stream] == []
    assert closed == [True] and seen.decided and not seen.released
    assert await write is False


# contract-test: supporting surface=rest_api assertions=chat-request-safety.confirm-before-block,chat-request-safety.block-clear-facilitation
@pytest.mark.asyncio
async def test_a_failed_decision_or_closed_gate_refuses_writes():
    request = _request()
    verdict = _verdict_task(warm_edit_safety.WarmSafetyVerdict(blocked_text=None, failed=True))
    seen, allowed = _gate(request, verdict, lambda v: not v.failed)
    assert await warm_edit_safety.write_allowed(request) is False and not seen.released
    warm_edit_safety.close_write_gate(request)
    # A turn whose gate closed before its verdict landed refuses a late write.
    pending = asyncio.get_running_loop().create_future()
    _gate(request, pending, lambda v: True)
    write = asyncio.ensure_future(warm_edit_safety.write_allowed(request))
    await asyncio.sleep(0)
    warm_edit_safety.close_write_gate(request)
    assert await write is False
    # A turn without an optimistic verdict (Jev already ran before the model) writes normally.
    assert await warm_edit_safety.write_allowed(_request("m2")) is True


# contract-test: supporting surface=rest_api assertions=chat-request-safety.confirm-before-block,chat-request-safety.block-clear-facilitation
@pytest.mark.asyncio
async def test_a_provider_error_still_waits_for_the_verdict_decision():
    request = _request()
    verdict = _verdict_task(warm_edit_safety.WarmSafetyVerdict(blocked_text=None))
    seen, allowed = _gate(request, verdict, lambda v: True)
    with pytest.raises(RuntimeError):
        [item async for item in warm_edit_safety.stream_alongside_verdict(
            _stream(error=RuntimeError("provider")), allowed)]
    assert await warm_edit_safety.write_allowed(request) is True and seen.decided
    warm_edit_safety.close_write_gate(request)


def test_the_verdict_effect_ends_or_reruns_the_turn(monkeypatch):
    request = _request()
    failed = warm_edit_safety.WarmSafetyVerdict(blocked_text=None, failed=True)
    assert main_processor._warm_verdict_effect(failed, request, SimpleNamespace()) == (
        main_processor.STANDARDIZED_USER_ERROR_MESSAGE, None)
    blocked = warm_edit_safety.WarmSafetyVerdict(blocked_text="No.")
    assert main_processor._warm_verdict_effect(blocked, request, SimpleNamespace()) == ("No.", None)
    monkeypatch.setattr(main_processor, "wellbeing_assess", lambda *_: "level")
    monkeypatch.setattr(main_processor, "wellbeing_instruction_for", lambda level: "Be gentle.")
    calm = warm_edit_safety.WarmSafetyVerdict(blocked_text=None, wellbeing_scores={"x": 0.1})
    assert main_processor._warm_verdict_effect(calm, request, SimpleNamespace()) == (None, "Be gentle.")
