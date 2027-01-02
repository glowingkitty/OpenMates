"""One short rule for every generated chat title, and titles a person wrote stay theirs."""
import asyncio
import re
from pathlib import Path

import pytest
import yaml

from backend.apps.ai.processing.metadata_language import CHAT_TITLE_RULE
from backend.shared.python_utils import chat_metadata_recovery

AI = Path(__file__).resolve().parents[1] / "apps/ai"
CHAT_TITLE_PROMPTS = (
    "base_instructions.yml", "processing/early_chat_metadata.py", "processing/postprocessor.py",
)


# contract-test: supporting surface=rest_api assertions=chats.title.short
def test_every_title_prompt_carries_the_same_short_rule():
    prompts = yaml.safe_load((AI / "base_instructions.yml").read_text(encoding="utf-8"))
    for tool, field in (
        ("fast_preprocess_request_tool", "title"),
        ("preprocess_request_tool", "title"),
        ("postprocess_response_tool", "updated_chat_title"),
    ):
        properties = prompts[tool]["function"]["parameters"]["properties"]
        assert CHAT_TITLE_RULE in properties[field]["description"], tool
    for name in CHAT_TITLE_PROMPTS[1:]:
        assert "{CHAT_TITLE_RULE}" in (AI / name).read_text(encoding="utf-8")


# contract-test: supporting surface=rest_api assertions=chats.title.short
@pytest.mark.parametrize("name", CHAT_TITLE_PROMPTS)
def test_no_title_prompt_still_asks_for_a_longer_title(name):
    for line in (AI / name).read_text(encoding="utf-8").splitlines():
        if "title" in line.lower():
            assert not re.search(r"\b\d+-\d+[ -]words?\b", line.replace("aim for 8-15 words", "")), line


class _Chat:
    def __init__(self, row):
        self.row, self.fields = row, None

    async def get_chat_metadata(self, _chat_id, admin_required=False, fields=None):
        assert admin_required
        self.fields = fields
        return self.row


class _Directus:
    def __init__(self, row):
        self.chat, self.closed = _Chat(row), False

    async def close(self):
        self.closed = True


@pytest.mark.parametrize(("row", "kept"), [
    ({"id": "chat", "title_is_manual": True}, True),
    ({"id": "chat", "title_is_manual": False}, False),
    ({"id": "chat", "title_is_manual": None}, False),
    (None, True),  # unreadable: nobody knows who wrote it, so leave it alone
])
# contract-test: supporting surface=rest_api assertions=chats.title.person-wins
def test_only_the_yes_no_mark_decides_whose_title_it_is(monkeypatch, row, kept):
    import backend.core.api.app.services.directus as directus_module

    directus = _Directus(row)
    monkeypatch.setattr(directus_module, "DirectusService", lambda: directus)
    assert asyncio.run(chat_metadata_recovery.title_belongs_to_person("chat")) is kept
    assert directus.chat.fields == "id,title_is_manual"
    assert directus.closed


# contract-test: supporting surface=rest_api assertions=chats.title.person-wins
@pytest.mark.parametrize(("row", "kept"), [
    (None, False),  # not stored yet: the first title may still be written
    ({"id": "chat", "title_is_manual": True}, True),  # named while the first answer ran
])
def test_a_first_answer_respects_a_name_given_meanwhile(monkeypatch, row, kept):
    import backend.core.api.app.services.directus as directus_module

    monkeypatch.setattr(directus_module, "DirectusService", lambda: _Directus(row))
    assert asyncio.run(chat_metadata_recovery.title_belongs_to_person("chat", unknown=False)) is kept
