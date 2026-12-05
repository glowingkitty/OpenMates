"""A server-issued embed reference never ends up glued to the model's sentence."""

from backend.apps.ai.tasks.stream_consumer import (
    _should_process_chunk_as_code_block,
    start_reference_on_own_line,
)

REFERENCE = '```json\n{"type":"app_skill_use","embed_id":"e1","app_id":"projects","skill_id":"read"}\n```\n\n'


# contract-test: supporting surface=rest_api assertions=projects.agentic.files-as-code-embeds
def test_reference_after_mid_line_text_starts_its_own_paragraph():
    chunks = ["I'll read the key files", " next."]
    start_reference_on_own_line(REFERENCE, chunks)
    assert "".join(chunks) == "I'll read the key files next.\n\n"
    # The reference chunk itself still starts with its fence, so it stays an embed reference.
    assert not _should_process_chunk_as_code_block(REFERENCE, "".join(chunks), False)


# contract-test: supporting surface=rest_api assertions=projects.agentic.files-as-code-embeds
def test_line_ends_and_model_fence_tokens_are_left_alone():
    chunks = ["Done.\n"]
    start_reference_on_own_line(REFERENCE, chunks)
    assert chunks == ["Done.\n"]
    chunks = ["Here it is:"]
    start_reference_on_own_line("```json\n", chunks)
    assert chunks == ["Here it is:"]
