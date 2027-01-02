"""A short fenced output (a run result like ``5050``) stays readable text in the reply.

Spec: code-run (assistant reply after a run shows the real output).
"""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from backend.apps.ai.processing.preprocessor import PreprocessingResult
from backend.apps.ai.skills.ask_skill import AskSkillRequest
from backend.apps.ai.tasks import stream_consumer
from backend.apps.ai.utils.stream_utils import PROGRESSIVE_CODE_LANGUAGES, aggregate_paragraphs
from backend.core.api.app.services.embed_service import EmbedService


def _run(tokens: list[str], monkeypatch) -> str:
    async def main_stream(**_kwargs):
        async def raw():
            for token in tokens:
                yield token

        async for chunk in aggregate_paragraphs(
            raw(), progressive_code_languages=PROGRESSIVE_CODE_LANGUAGES, progressive_code_interval=0,
        ):
            yield chunk

    class FakeEmbedService(EmbedService):
        create_code_embed_placeholder = AsyncMock(return_value={
            "embed_id": "code-1", "embed_reference": '{"type":"code","embed_id":"code-1"}',
        })
        update_code_embed_content = AsyncMock(return_value=True)

        def __init__(self, *_args):
            pass

    monkeypatch.setattr(stream_consumer, "handle_main_processing", main_stream)
    monkeypatch.setattr(stream_consumer.celery_config.app, "AsyncResult",
                        lambda _: SimpleNamespace(state="STARTED"))
    monkeypatch.setattr("backend.core.api.app.services.embed_service.EmbedService", FakeEmbedService)
    request = AskSkillRequest(
        chat_id="chat-1", message_id="message-1", user_id="user-1",
        user_id_hash="hash-1", message_history=[], is_incognito=True,
    )
    response, *_ = asyncio.run(stream_consumer._consume_main_processing_stream(
        task_id="task-1", request_data=request,
        preprocessing_result=PreprocessingResult(can_proceed=True),
        base_instructions={}, directus_service=SimpleNamespace(),
        encryption_service=SimpleNamespace(), user_vault_key_id="vault-1",
        all_mates_configs=[], discovered_apps_metadata={}, cache_service=None,
    ))
    return response


@pytest.mark.parametrize("tokens", [
    ["The output of the code is:\n\n```\n5050\n```\n\nThis uses the formula."],
    ["The output of the code is:\n\n", "```", "\n5050\n", "```", "\n\nThis uses the formula."],
    ["The output of the code is:\n\n```", "\n", "5050", "\n```\n\nThis uses the formula."],
    ["The output of the code is:\n\n```text\n5050\n```\n\nThis uses the formula."],
])
# contract-test: direct surface=rest_api assertions=code-run.execution.stream-status-visible
def test_short_fenced_run_output_keeps_its_content(tokens, monkeypatch) -> None:
    response = _run(tokens, monkeypatch)
    assert "5050" in response, response
    # No orphan fence: every opening fence has its closing fence.
    assert response.count("```") % 2 == 0, response
    assert "This uses the formula." in response
