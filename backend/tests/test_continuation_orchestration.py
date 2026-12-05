"""A root turn's continuation is not an orchestrated sub-chat turn."""

from types import SimpleNamespace

from backend.apps.ai.processing.main_processor import _orchestrated_ai_output_token_limit
from backend.apps.ai.sub_chat_orchestration import ensure_orchestration_envelope
from backend.apps.ai.tasks.async_skill_continuation import continuation_orchestration_id


def _request(**overrides):
    base = dict(
        chat_id="chat-1", message_id="msg-1", user_id_hash="user-hash",
        root_chat_id=None, root_user_message_id=None, root_turn_id=None,
        orchestration_id=None, orchestration_dispatch_token=None, sub_chat_depth=0,
        is_sub_chat=False, is_sub_chat_continuation=False, parent_id=None, active_focus_id=None,
    )
    base.update(overrides)
    return SimpleNamespace(**base)


# contract-test: supporting surface=rest_api assertions=projects.agentic.files-as-code-embeds
def test_root_continuation_drops_the_in_memory_orchestration_id():
    root = _request()
    ensure_orchestration_envelope(root)  # the root turn may start sub-chats
    assert root.orchestration_id
    assert continuation_orchestration_id(root) is None
    # Without an orchestration the continuation keeps the normal output allowance.
    assert _orchestrated_ai_output_token_limit("anthropic/claude-haiku-5-5", None) is None

    # Starting sub-chats later derives the same id from the kept root ids.
    continuation = _request(root_chat_id=root.root_chat_id, root_user_message_id=root.root_user_message_id,
                            root_turn_id=root.root_turn_id)
    ensure_orchestration_envelope(continuation)
    assert continuation.orchestration_id == root.orchestration_id


# contract-test: supporting surface=rest_api assertions=projects.agentic.files-as-code-embeds
def test_sub_chat_continuations_keep_their_orchestration():
    for flags in ({"is_sub_chat": True, "sub_chat_depth": 1}, {"is_sub_chat_continuation": True},
                  {"parent_id": "parent-chat"}):
        assert continuation_orchestration_id(_request(orchestration_id="orch-1", **flags)) == "orch-1"


# contract-test: supporting surface=rest_api assertions=projects.agentic.files-as-code-embeds
def test_only_continuations_of_a_turn_count_as_continuing_it():
    from backend.apps.ai.processing.project_focus_orchestration import continues_user_turn
    assert not continues_user_turn(_request())
    for flags in ({"is_focus_mode_continuation": True}, {"is_async_skill_continuation": True},
                  {"continuation_message_id": "msg-1"}):
        assert continues_user_turn(_request(**flags))
