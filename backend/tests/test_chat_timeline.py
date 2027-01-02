"""Bounded identity discovery and the existing first-party/share boundaries."""
import asyncio
import hashlib
import json
import logging
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi import HTTPException, Response

from backend.core.api.app.routes.handlers.websocket_handlers.chat_model_preference_lane import ChatModelPreferenceLane
from backend.core.api.app.services import chat_timeline
from backend.core.api.app.services.chat_timeline import answer_timeline_card, timeline_page, written_picture
from backend.core.api.app.services.directus.chat_methods import ChatMethods
from backend.core.api.app.routes import chats, share


def row(identity, timestamp, role="user", **extra):
    return {"id": f"db-{identity}", "client_message_id": identity, "chat_id": "chat-1",
            "created_at": timestamp, "role": role, **extra}

def reader(rows):
    return SimpleNamespace(chat=SimpleNamespace(get_message_timeline_metadata=AsyncMock(return_value=rows)))


# contract-test: supporting surface=gui.web assertions=chat-message-timeline.full-history-loading,chat-message-timeline.access-and-lifecycle
@pytest.mark.anyio
async def test_internal_metadata_reader_preserves_legacy_ids_and_uses_the_fixed_projection(monkeypatch):
    monkeypatch.setenv("INTERNAL_API_SHARED_TOKEN", "isolated-unit-token")
    response = SimpleNamespace(status_code=200, json=lambda: {"data": {"messages": [
        {"id": "legacy-id", "client_message_id": None, "chat_id": "chat-1", "created_at": 10, "role": "user"}]}})
    directus = SimpleNamespace(base_url="http://isolated.invalid", _make_api_request=AsyncMock(return_value=response))
    result = await ChatMethods(directus).get_message_timeline_metadata(
        "chat-1", before_timestamp=10, before_message_id="same-time-user", limit=999)
    assert result[0]["message_id"] == "legacy-id"
    directus._make_api_request.assert_awaited_once_with(
        "POST", "http://isolated.invalid/chat-archive-transaction", headers={"X-Internal-Service-Token": "isolated-unit-token"},
        json={"operation": "hot_message_timeline", "data": {"chat_id": "chat-1", "direction": "before", "limit": 201,
            "cursor_timestamp": 10, "cursor_message_id": "same-time-user", "lower_bound_timestamp": None}})


# contract-test: supporting surface=gui.web assertions=chat-message-timeline.full-history-loading,chat-message-timeline.access-and-lifecycle
@pytest.mark.anyio
async def test_catalogue_uses_metadata_only_and_keeps_a_stable_tie_cursor():
    directus = reader([
        row("d", 10, encrypted_content="must-not-leak"), row("c", 10, "assistant", user_message_id="b"), row("b", 10),
    ])
    result = await timeline_page(directus=directus, s3=None, chat_id="chat-1", archived=False,
                                 before_timestamp=11, before_message_id="a", limit=2)
    assert [item["message_id"] for item in result["entries"]] == ["c", "d"]
    assert result["before"] == {"created_at": 10, "message_id": "c"}
    assert result["has_more"] is True
    assert "encrypted_content" not in str(result)
    directus.chat.get_message_timeline_metadata.assert_awaited_once_with(
        "chat-1", before_timestamp=11, before_message_id="a", limit=3)


# contract-test: supporting surface=gui.web assertions=chat-message-timeline.full-history-loading,chat-message-timeline.compression-history
@pytest.mark.anyio
async def test_cold_and_hot_overlap_is_deduplicated_without_a_full_history_read(monkeypatch):
    archive = SimpleNamespace(read_before=AsyncMock(return_value={
        "messages": [row("a", 1), row("b", 2, "assistant")], "has_more_before": False,
    }), hydrate_records=AsyncMock())
    monkeypatch.setattr("backend.core.api.app.services.chat_timeline.ChatMessageArchiveService", lambda **kwargs: archive)
    directus = reader([row("b", 2, "assistant"), row("c", 3)])
    result = await timeline_page(directus=directus, s3=None, chat_id="chat-1", archived=True,
                                 before_timestamp=None, before_message_id=None)
    assert [item["message_id"] for item in result["entries"]] == ["a", "b", "c"]
    assert result["has_more"] is False
    archive.read_before.assert_awaited_once_with(chat_id="chat-1", before=None, limit=20)
    archive.hydrate_records.assert_not_awaited()


# contract-test: supporting surface=gui.web assertions=chat-message-timeline.full-history-loading,chat-message-timeline.compression-history
@pytest.mark.anyio
async def test_legacy_archive_catalogue_has_a_fixed_metadata_page_budget(monkeypatch):
    pages = [{"messages": [row(str(value), value) for value in range(200 - i * 20, 220 - i * 20)],
              "has_more_before": True} for i in range(10)]
    archive = SimpleNamespace(read_before=AsyncMock(side_effect=pages), hydrate_records=AsyncMock())
    monkeypatch.setattr("backend.core.api.app.services.chat_timeline.ChatMessageArchiveService", lambda **kwargs: archive)
    directus = reader([])
    result = await timeline_page(directus=directus, s3=None, chat_id="chat-1", archived=True,
                                 before_timestamp=None, before_message_id=None)
    assert len(result["entries"]) == 200 and result["has_more"] is True
    assert archive.read_before.await_count == 10
    assert all(call.kwargs["limit"] == 20 for call in archive.read_before.await_args_list)


# contract-test: supporting surface=gui.web assertions=chat-message-timeline.full-history-loading,chat-message-timeline.compression-history
@pytest.mark.anyio
async def test_multiple_large_archived_messages_advance_without_exceeding_the_byte_budget(monkeypatch):
    def stub(identity, timestamp):
        return {"id": f"db-{identity}", "client_message_id": identity, "chat_id": "chat-1", "created_at": timestamp,
                "large_payload": {"size_bytes": 1500000}}
    oldest, newest = stub("a", 1), stub("c", 3)
    archive = SimpleNamespace(read_before=AsyncMock(side_effect=[
        {"messages": [oldest, row("b", 2), newest, row("d", 4)], "has_more_before": False},
        {"messages": [oldest], "has_more_before": False},
    ]), hydrate_records=AsyncMock(side_effect=lambda rows: [{**value, "role": "user"} for value in rows]))
    monkeypatch.setattr("backend.core.api.app.services.chat_timeline.ChatMessageArchiveService", lambda **kwargs: archive)
    directus = reader([])
    first = await timeline_page(directus=directus, s3=None, chat_id="chat-1", archived=True,
                                before_timestamp=None, before_message_id=None)
    assert [value["message_id"] for value in first["entries"]] == ["b", "c", "d"]
    assert first["has_more"] and first["before"] == {"created_at": 2, "message_id": "b"}
    second = await timeline_page(directus=directus, s3=None, chat_id="chat-1", archived=True,
                                 before_timestamp=2, before_message_id="b")
    assert [value["message_id"] for value in second["entries"]] == ["a"]
    assert second["has_more"] is False
    assert archive.hydrate_records.await_count == 2
    assert all(len(call.args[0]) == 1 for call in archive.hydrate_records.await_args_list)


# contract-test: supporting surface=gui.web assertions=chat-message-timeline.access-and-lifecycle
@pytest.mark.anyio
async def test_foreign_catalogue_rows_fail_closed():
    directus = reader([row("a", 1, chat_id="foreign-chat")])
    with pytest.raises(ValueError, match="TIMELINE_IDENTITY_UNAVAILABLE"):
        await timeline_page(directus=directus, s3=None, chat_id="chat-1", archived=False,
                            before_timestamp=None, before_message_id=None)


# contract-test: supporting surface=gui.web assertions=chat-message-timeline.access-and-lifecycle
@pytest.mark.anyio
async def test_private_route_checks_access_before_catalogue(monkeypatch):
    denied = AsyncMock(side_effect=HTTPException(status_code=404, detail="Chat not found"))
    catalogue = AsyncMock()
    monkeypatch.setattr(chats, "_require_chat_read_access", denied)
    monkeypatch.setattr(chats, "timeline_page", catalogue)
    with pytest.raises(HTTPException) as error:
        await chats.get_chat_timeline.__wrapped__(request=SimpleNamespace(), chat_id="chat-1", response=Response(),
            before_timestamp=None, before_message_id=None, team_id="team-1", current_user=SimpleNamespace(id="viewer"))
    assert error.value.status_code == 404
    denied.assert_awaited_once()
    catalogue.assert_not_awaited()


# contract-test: supporting surface=gui.web assertions=chat-message-timeline.access-and-lifecycle
@pytest.mark.anyio
async def test_revoked_share_never_reads_catalogue_or_section(monkeypatch):
    monkeypatch.setattr(share, "get_shared_chat_or_dummy", AsyncMock(return_value=(None, {"messages": []})))
    directus = SimpleNamespace(chat=SimpleNamespace(get_message_timeline_metadata=AsyncMock(), get_message_window_for_chat=AsyncMock()))
    kwargs = dict(request=SimpleNamespace(), chat_id="chat-1", response=Response(), directus_service=directus)
    page = await share.get_shared_chat_timeline.__wrapped__(**kwargs, before_timestamp=None, before_message_id=None)
    section = await share.get_shared_chat_section.__wrapped__(**kwargs, message_id="message-1")
    assert page["entries"] == [] and page["has_more"] is False
    assert section["messages"] == [] and section["anchor_found"] is False
    directus.chat.get_message_timeline_metadata.assert_not_awaited()
    directus.chat.get_message_window_for_chat.assert_not_awaited()


# What the API and the timeline service say to each other; the service's own tests use the same file.
WIRE = json.loads((Path(__file__).parents[1] / "core/timeline_service/tests/data/wire.json").read_text())
CARD_USER = WIRE["question"]["account_id"]
CARD_REQUEST = WIRE["question"]["request"]
CARD_CALL = {"call_id": WIRE["finished"]["call_id"], "request": {"model_id": "test-model", "messages": []}}


class CardStage:
    """A stand-in for the timeline service and the model call that notes everything in order."""

    def __init__(self, monkeypatch, *begun, reachable=True, model=None):
        self.seen, self.begun, self.reachable, self.wanted = [], list(begun), reachable, True
        self.sent = AsyncMock(return_value=True)
        self.chat = {"id": CARD_REQUEST["chat_id"], "hashed_user_id": hashlib.sha256(CARD_USER.encode()).hexdigest(),
                     "is_shared": False, "shared_public": False}
        self.directus = SimpleNamespace(chat=SimpleNamespace(get_chat_metadata=AsyncMock(return_value=self.chat)),
                                        get_items=AsyncMock(return_value=[{"id": CARD_REQUEST["chat_id"]}]))
        result = WIRE["finished"]["result"]
        self.model = model or AsyncMock(return_value=SimpleNamespace(
            usage=SimpleNamespace(model_dump=lambda include: result["usage"]), error_message=None,
            tool_calls_made=[SimpleNamespace(function_arguments_parsed=result["arguments"])]))
        monkeypatch.setenv("OPENMATES_TIMELINE_SERVICE_URL", "http://timeline.invalid")
        monkeypatch.setenv("OPENMATES_TIMELINE_SERVICE_TOKEN", "service-token")
        # Before the client is replaced: the provider's library derives its own from the real one.
        monkeypatch.setattr("backend.apps.ai.llm_providers.anthropic_client.invoke_anthropic_chat_completions", self.call)
        real = httpx.AsyncClient
        monkeypatch.setattr(chat_timeline.httpx, "AsyncClient",
                            lambda **options: real(transport=httpx.MockTransport(self.service), **options))

    def service(self, request):
        assert request.headers["authorization"] == "Bearer service-token"
        if not self.reachable:
            raise httpx.ConnectError("private words of [NAME_1]")
        step = request.url.path.rsplit("/", 1)[1]
        self.seen.append((step, json.loads(request.content)))
        if step == "written":
            return httpx.Response(200, json={"wanted": self.wanted})
        return httpx.Response(200, json=self.begun.pop(0) if step == "begin" else {"answer": WIRE["answer"]})

    async def call(self, **options):
        self.seen.append(("model", options))
        return await self.model(**options)

    async def ask(self, payload=CARD_REQUEST, receipt=True, fresh=True, live=True, busy=False):
        await answer_timeline_card(
            manager=SimpleNamespace(send_personal_message=self.sent), directus=self.directus, secrets_manager="secrets",
            user_id=CARD_USER, device="device-1", payload=payload, receipt=receipt,
            session_is_fresh=AsyncMock(return_value=fresh), is_live=lambda: live, busy=busy)
        message, user, device = self.sent.await_args.args
        assert (message["type"], user, device) == ("timeline_card", CARD_USER, "device-1")
        return message["payload"]

    @property
    def steps(self):
        return [step for step, _ in self.seen]


def card_answer(answer):
    return {**answer, "request_id": CARD_REQUEST["request_id"], "chat_id": CARD_REQUEST["chat_id"]}


# contract-test: direct surface=rest_api assertions=timeline-older-chats.answer.ready,timeline-older-chats.money.limits-first,timeline-older-chats.access.own-session
@pytest.mark.anyio
async def test_a_card_is_booked_asked_once_and_finished(monkeypatch):
    stage = CardStage(monkeypatch, CARD_CALL)
    assert await stage.ask() == card_answer(WIRE["answer"])
    assert stage.steps == ["begin", "model", "finish"]
    assert stage.seen[0][1] == WIRE["question"]
    assert stage.seen[2][1] == WIRE["finished"]
    assert stage.seen[1][1] == {"task_id": f"timeline-card-{CARD_CALL['call_id']}", "secrets_manager": "secrets",
                                "single_attempt": True, "model_id": "test-model", "messages": []}


# contract-test: direct surface=rest_api assertions=timeline-older-chats.money.limits-first
@pytest.mark.anyio
@pytest.mark.parametrize("answer", [
    {"status": "stopped", "reason": "account_limit", "left": 0}, {"status": "stopped", "reason": "day_limit", "left": 0},
    {"status": "stopped", "reason": "switched_off"}, {"status": "skipped", "reason": "privacy_check"}])
async def test_without_a_booking_there_is_no_model_call(monkeypatch, answer):
    stage = CardStage(monkeypatch, {"answer": answer})
    assert await stage.ask() == card_answer(answer)
    assert stage.steps == ["begin"]


# contract-test: direct surface=rest_api assertions=timeline-older-chats.money.limits-first,timeline-older-chats.privacy.nothing-kept
@pytest.mark.anyio
async def test_an_unreachable_service_means_no_call_and_no_words_in_the_log(monkeypatch, caplog):
    caplog.set_level(logging.DEBUG)
    stage = CardStage(monkeypatch, reachable=False)
    assert await stage.ask() == card_answer({"status": "failed", "reason": "unavailable", "retry": True})
    assert stage.steps == []
    assert "ConnectError" in caplog.text and "private words" not in caplog.text


# contract-test: direct surface=rest_api assertions=timeline-older-chats.money.limits-first
@pytest.mark.anyio
async def test_a_closed_or_crowded_connection_books_nothing(monkeypatch):
    stage = CardStage(monkeypatch)
    assert await stage.ask(live=False) == card_answer({"status": "failed", "reason": "unavailable", "retry": True})
    assert await stage.ask(busy=True) == card_answer({"status": "failed", "reason": "too_many_requests", "retry": True})
    assert stage.steps == []


# contract-test: direct surface=rest_api assertions=timeline-older-chats.money.limits-first,timeline-older-chats.privacy.nothing-kept
@pytest.mark.anyio
async def test_every_kind_of_error_is_answered_without_its_words(monkeypatch, caplog):
    caplog.set_level(logging.DEBUG)
    stage = CardStage(monkeypatch, CARD_CALL, model=AsyncMock(side_effect=RuntimeError("private words of [NAME_1]")))
    await stage.ask()
    assert stage.steps == ["begin", "model", "finish"], "a call that raised still ends its booking"
    assert stage.seen[2][1]["result"] == {"usage": None, "error": "no result", "arguments": None}
    stage.directus.chat.get_chat_metadata.side_effect = RuntimeError("private words of [NAME_1]")
    assert await stage.ask() == card_answer({"status": "failed", "reason": "unavailable", "retry": True})
    assert "RuntimeError" in caplog.text and "private words" not in caplog.text


# contract-test: direct surface=rest_api assertions=timeline-older-chats.answer.written-with-the-answer,timeline-older-chats.privacy.nothing-kept
@pytest.mark.anyio
async def test_a_picture_that_came_with_the_answer_is_handed_to_the_service(monkeypatch, caplog):
    caplog.set_level(logging.DEBUG)
    stage = CardStage(monkeypatch)
    written = WIRE["written"]
    answer = {name: written[name] for name in ("answer_id", "picture")}
    assert await written_picture(CARD_USER, **answer) and await written_picture(CARD_USER)
    assert stage.seen == [("written", written), ("written", {"account_id": CARD_USER})]
    stage.wanted = False
    assert not await written_picture(CARD_USER)
    stage.reachable = False
    assert not await written_picture(CARD_USER, **answer)
    assert "ConnectError" in caplog.text and "private words" not in caplog.text and "Canberra" not in caplog.text
    monkeypatch.delenv("OPENMATES_TIMELINE_SERVICE_URL")
    assert not await written_picture(CARD_USER)


# contract-test: direct surface=rest_api assertions=timeline-older-chats.access.service-stays-inside
@pytest.mark.anyio
@pytest.mark.parametrize("missing", ["URL", "TOKEN"])
async def test_it_is_off_until_the_server_names_the_service(monkeypatch, missing):
    stage = CardStage(monkeypatch)
    monkeypatch.delenv(f"OPENMATES_TIMELINE_SERVICE_{missing}")
    assert await stage.ask() == card_answer({"status": "stopped", "reason": "switched_off"})
    stage.directus.chat.get_chat_metadata.assert_not_awaited()
    assert stage.steps == []


# contract-test: direct surface=rest_api assertions=timeline-older-chats.privacy.same-check,timeline-older-chats.access.link-shared-stays-out,timeline-older-chats.access.own-session
@pytest.mark.anyio
async def test_the_service_is_told_what_the_api_itself_knows(monkeypatch):
    refused = {"answer": {"status": "skipped", "reason": "not_allowed"}}
    stage = CardStage(monkeypatch, *[refused] * 6)
    await stage.ask(receipt=False)
    await stage.ask(fresh=False)
    assert [body["privacy_checked"] for _, body in stage.seen] == [False, False]
    stage.chat["is_shared"] = None
    stage.chat["shared_with_user_hashes"] = ["someone"]
    await stage.ask()
    assert stage.seen[-1][1]["chat"] == {"personal": True, "is_shared": None, "shared_public": False, "shared_with": 1}
    stage.chat["hashed_user_id"] = "someone-else"
    await stage.ask()
    assert stage.seen[-1][1]["chat"]["personal"] is False
    stage.directus.chat.get_chat_metadata.return_value = None
    await stage.ask()
    assert stage.seen[-1][1]["chat"] is None
    assert (await stage.ask(payload="nonsense"))["request_id"] is None
    assert "model" not in stage.steps


# contract-test: direct surface=rest_api assertions=timeline-older-chats.money.newest-only
@pytest.mark.anyio
async def test_the_service_is_told_how_many_chats_are_newer(monkeypatch):
    stage = CardStage(monkeypatch, *[{"answer": {"status": "skipped", "reason": "not_newest"}}] * 3)
    stage.directus.get_items.return_value = [{"id": "newest"}, {"id": "second"}, {"id": CARD_REQUEST["chat_id"]}]
    await stage.ask()
    params = stage.directus.get_items.await_args.kwargs["params"]
    assert params["filter[hashed_user_id][_eq]"] == stage.chat["hashed_user_id"]
    assert params["sort"].startswith("-last_edited_overall_timestamp") and params["fields"] == "id"
    stage.directus.get_items.return_value = [{"id": "newest"}]
    await stage.ask()
    assert [body["chat"]["newer"] for _, body in stage.seen] == [2, None]
    stage.directus.get_items.reset_mock()
    await stage.ask(payload={**CARD_REQUEST, "answer_id": "dddddddd-0000-4000-8000-000000000001"})
    stage.directus.get_items.assert_not_awaited()
    assert "newer" not in stage.seen[-1][1]["chat"]


# contract-test: direct surface=rest_api assertions=timeline-older-chats.money.one-retry
@pytest.mark.anyio
async def test_a_connection_that_closes_in_the_middle_still_books_the_real_cost(monkeypatch):
    asked, go_on = asyncio.Event(), asyncio.Event()
    stage = CardStage(monkeypatch, CARD_CALL)
    answer = stage.model

    async def slow(**options):
        asked.set()
        await go_on.wait()
        return await answer(**options)

    stage.model = slow
    stage.sent.return_value = False  # What the manager says when the device is gone.
    lane = ChatModelPreferenceLane("Timeline card")
    waiting = []

    async def receive_loop():
        waiting.append(lane.submit(stage.ask))
        await asyncio.Event().wait()

    connection = asyncio.create_task(receive_loop())
    await asyncio.wait_for(asked.wait(), 5)
    connection.cancel()
    with pytest.raises(asyncio.CancelledError):
        await connection
    go_on.set()
    await asyncio.wait_for(waiting[0], 5)
    assert stage.steps == ["begin", "model", "finish"]


# contract-test: direct surface=rest_api assertions=timeline-older-chats.money.limits-first
@pytest.mark.anyio
async def test_two_pages_that_ask_at_once_make_one_call(monkeypatch):
    running = {"status": "skipped", "reason": "running", "left": 19}
    stage = CardStage(monkeypatch, CARD_CALL, {"answer": running})
    await asyncio.gather(stage.ask(), stage.ask())
    assert sorted(stage.steps) == ["begin", "begin", "finish", "model"]
    answers = [call.args[0]["payload"]["status"] for call in stage.sent.await_args_list]
    assert sorted(answers) == ["ready", "skipped"]
