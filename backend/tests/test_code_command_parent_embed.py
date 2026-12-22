# backend/tests/test_code_command_parent_embed.py
"""The parent "Run" card of a cloud terminal command leaves "processing" when the run ends."""
import sys
from types import ModuleType

import pytest
from toon_format import decode as toon_decode

from backend.apps.code.tasks import command_parent_embed
from backend.apps.code.tasks.command_parent_embed import (
    build_command_parent_content,
    finalize_command_parent_embed,
    publish_running_command_parent,
)


def _payload(parent: str | None = "parent-1") -> dict:
    return {
        "chat_id": "chat-1", "message_id": "msg-1", "user_id": "user-1", "user_id_hash": "hash-1",
        "target_embed_id": "term-1",
        "command_run": {"argv": ["npm", "install"], "cwd": "web-app", "parent_embed_id": parent},
    }


class _RecordingEmbedService:
    calls: list[dict] = []

    def __init__(self, **_kwargs) -> None:
        pass

    async def send_embed_data_to_client(self, **kwargs) -> bool:
        _RecordingEmbedService.calls.append(kwargs)
        return True


class _Encryption:
    def __init__(self, **_kwargs) -> None:
        pass

    async def initialize(self) -> None:
        return None

    async def encrypt_with_user_key(self, plaintext: str, key_id: str) -> tuple[str, str]:
        return f"vault[{key_id}]:{plaintext}", key_id


class _Directus:
    def __init__(self, **_kwargs) -> None:
        pass

    async def get_user_fields_direct(self, user_id: str, fields: list[str]) -> dict:
        assert fields == ["vault_key_id"]
        return {"vault_key_id": f"vault-{user_id}"}


@pytest.fixture
def recorded(monkeypatch: pytest.MonkeyPatch) -> list[dict]:
    _RecordingEmbedService.calls = []
    for name, attrs in {
        "backend.core.api.app.services.embed_service": {"EmbedService": _RecordingEmbedService},
        "backend.core.api.app.services.directus": {"DirectusService": _Directus},
        "backend.core.api.app.utils.encryption": {"EncryptionService": _Encryption},
    }.items():
        module = ModuleType(name)
        for attr, value in attrs.items():
            setattr(module, attr, value)
        monkeypatch.setitem(sys.modules, name, module)
    return _RecordingEmbedService.calls


# contract-test: supporting surface=rest_api assertions=code-run.cloud.commands
def test_finished_command_card_carries_command_folder_and_exit_code() -> None:
    status, content = build_command_parent_content(_payload(), {"status": "finished", "exit_code": 0})
    assert status == "finished"
    assert content["argv"] == ["npm", "install"] and content["cwd"] == "web-app"
    assert content["exit_code"] == 0 and content["embed_ids"] == ["term-1"]


# contract-test: supporting surface=rest_api assertions=code-run.cloud.commands
def test_finished_command_card_shows_duration_and_the_guarded_output_tail() -> None:
    output = "\n".join(["> vite build", "", *[f"line {i}" for i in range(10)], "built in 143ms", ""])
    _status, content = build_command_parent_content(
        _payload(), {"status": "finished", "exit_code": 0, "duration_seconds": 4.234}, guarded_output=output)
    assert content["duration_seconds"] == 4.2
    assert content["output_tail"] == "line 8\nline 9\nbuilt in 143ms"
    _status, quiet = build_command_parent_content(_payload(), {"status": "finished", "exit_code": 0})
    assert "output_tail" not in quiet and "duration_seconds" not in quiet


# contract-test: supporting surface=rest_api assertions=code-run.cloud.commands
@pytest.mark.asyncio
async def test_run_end_finishes_the_parent_card_with_the_terminal_card_as_result(recorded: list[dict]) -> None:
    assert await finalize_command_parent_embed(_payload(), {"status": "finished", "exit_code": 0}, cache_service=object())
    (call,) = recorded
    assert call["embed_id"] == "parent-1" and call["embed_type"] == "app_skill_use"
    assert call["status"] == "finished" and call["embed_ids"] == ["term-1"]
    assert toon_decode(call["content_toon"])["argv"] == ["npm", "install"]
    # The next turn reads the model's history from the server's vault-encrypted cache:
    # it must hold the finished card, not the "processing" placeholder.
    cached = call["finished_cache_data"]
    assert cached["status"] == "finished" and cached["embed_id"] == "parent-1"
    assert cached["encrypted_content"] == f"vault[vault-user-1]:{call['content_toon']}"
    assert call["finished_cache_vault_key_id"] == "vault-user-1"


# contract-test: supporting surface=rest_api assertions=code-run.cloud.commands
@pytest.mark.asyncio
async def test_failed_run_sets_the_parent_card_to_error(recorded: list[dict]) -> None:
    assert await finalize_command_parent_embed(
        _payload(), {"status": "failed", "exit_code": 1, "error": "exit 1"}, cache_service=object(),
    )
    assert recorded[0]["status"] == "error"
    assert recorded[0]["finished_cache_data"]["status"] == "error"
    assert toon_decode(recorded[0]["content_toon"])["exit_code"] == 1


# contract-test: supporting surface=rest_api assertions=code-run.cloud.commands
@pytest.mark.asyncio
async def test_run_without_a_placeholder_touches_no_card(recorded: list[dict]) -> None:
    assert not await finalize_command_parent_embed(_payload(None), {"status": "finished"}, cache_service=object())
    assert recorded == []
    assert command_parent_embed.__doc__


# contract-test: supporting surface=rest_api assertions=code-run.cloud.commands
@pytest.mark.asyncio
async def test_running_card_shows_the_command_before_the_run_ends(recorded: list[dict]) -> None:
    assert await publish_running_command_parent(_payload(), cache_service=object())
    (call,) = recorded
    content = toon_decode(call["content_toon"])
    assert call["status"] == "processing" and call["embed_ids"] == ["term-1"]
    assert content["command"] == "$ cd web-app && npm install"
    assert "exit_code" not in content
    assert call["finished_cache_data"] is None
