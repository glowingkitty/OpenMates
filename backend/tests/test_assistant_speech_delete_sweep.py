"""The sweep repeats a recorded speech deletion and leaves living chats alone."""

import hashlib
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

NOW = datetime(2026, 12, 26, 12, tzinfo=timezone.utc)
OLD = (NOW - timedelta(hours=2)).isoformat()


def sha(value):
    return hashlib.sha256(value.encode()).hexdigest()


def segment(number, chat, message, status="cancelled", user="anna"):
    return {"id": f"{number:04}", "user_id": user, "chat_id": chat, "assistant_message_id": message, "status": status}


def chat_record(chat, at=OLD, scope="chat"):
    return {"id": chat, "chat_id": chat, "scope": scope, "hashed_user_id": sha("anna"), "fenced_at": at}


def message_record(chat, message, at=OLD, user="anna"):
    return {"id": f"record-{message}", "chat_id": chat, "scope": "message", "hashed_user_id": sha(user),
            "hashed_message_id": sha(message), "fenced_at": at}


class Directus:
    def __init__(self, segments, records):
        self.rows = {"assistant_speech_segments": segments, "chat_recovery_chat_deletion_fences": records}
        self.fail = None

    async def get_items(self, collection, *, params, no_cache, raise_on_error):
        assert no_cache and raise_on_error
        if collection == self.fail:
            raise RuntimeError("read unavailable")
        rows = sorted(self.rows[collection], key=lambda row: row["id"])
        for key, value in params.items():
            if key.startswith("filter["):
                field, operation = key.removeprefix("filter[").removesuffix("]").split("][")
                allowed = value.split(",") if operation == "_in" else [value]
                rows = [row for row in rows if row.get(field) in allowed]
        rows = rows[params.get("offset", 0):]
        return rows if params["limit"] == -1 else rows[:params["limit"]]


async def find(segments, records):
    pytest.importorskip("celery")
    from backend.apps.audio.assistant_speech.delete_task import find_unfinished_speech_deletions
    return await find_unfinished_speech_deletions(Directus(segments, records), now=NOW)


# contract-test: direct surface=rest_api assertions=assistant-speech.lifecycle.disable-delete-invalidate
@pytest.mark.asyncio
async def test_only_recorded_deletions_are_repeated():
    segments = [
        segment(1, "gone", "m1"), segment(2, "gone", "m1"), segment(3, "old-gone", "m2"),
        segment(4, "living", "deleted"), segment(5, "living", "interrupted"),
        segment(6, "living", "deleted", user="ben"), segment(7, "gone", "ready", status="ready"),
    ]
    records = [chat_record("gone"), chat_record("old-gone", scope=None), message_record("living", "deleted"),
               message_record("elsewhere", "interrupted")]
    assert await find(segments, records) == [
        ("anna", "gone", "m1"), ("anna", "living", "deleted"), ("anna", "old-gone", "m2"),
    ]


# contract-test: direct surface=rest_api assertions=assistant-speech.lifecycle.disable-delete-invalidate
@pytest.mark.asyncio
async def test_a_fresh_deletion_is_left_to_its_own_job():
    fresh = (NOW - timedelta(minutes=5)).replace(tzinfo=None).isoformat()
    assert await find([segment(1, "gone", "m1"), segment(2, "living", "m2")],
                      [chat_record("gone", fresh), message_record("living", "m2", fresh)]) == []


# contract-test: direct surface=rest_api assertions=assistant-speech.lifecycle.disable-delete-invalidate
@pytest.mark.asyncio
async def test_many_interrupted_answers_do_not_hide_a_deletion():
    segments = [segment(number, "living", f"m{number}") for number in range(450)] + [segment(9000, "gone", "last")]
    assert await find(segments, [chat_record("gone")]) == [("anna", "gone", "last")]


# contract-test: direct surface=rest_api assertions=assistant-speech.lifecycle.disable-delete-invalidate
def test_the_sweep_sends_the_existing_job_and_is_scheduled(monkeypatch):
    pytest.importorskip("celery")
    from backend.apps.audio.assistant_speech import delete_task
    from backend.core.api.app.tasks.celery_config import app
    sent = []
    monkeypatch.setattr(app, "send_task", lambda name, *, kwargs, queue: sent.append((name, kwargs["arguments"], queue)))
    directus = Directus([segment(1, "gone", "m1")], [chat_record("gone", "2026-01-01T00:00:00")])
    task = SimpleNamespace(_directus_service=directus, initialize_core_services=AsyncMock(), cleanup_services=AsyncMock())
    sweep = delete_task.assistant_speech_delete_sweep_task.run.__func__
    assert sweep(task) == {"responses": 1}
    assert sent == [("apps.audio.tasks.assistant_speech_delete",
                     {"user_id": "anna", "chat_id": "gone", "assistant_message_id": "m1"}, "app_music")]
    directus.fail = "chat_recovery_chat_deletion_fences"
    with pytest.raises(RuntimeError, match="read unavailable"):
        sweep(task)
    assert len(sent) == 1 and task.cleanup_services.await_count == 2
    entry = app.conf.beat_schedule["sweep-assistant-speech-deletions"]
    assert entry["task"] == delete_task.assistant_speech_delete_sweep_task.name
