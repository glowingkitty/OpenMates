"""A user's own top-level turn keeps the model's output limit even after its sub-chat envelope exists."""

from __future__ import annotations

from types import SimpleNamespace

from backend.apps.ai.processing.main_processor import _is_orchestration_root


def _request(**overrides):
    base = dict(orchestration_id="orch-1", is_anonymous=False, is_sub_chat=False,
                is_sub_chat_continuation=False, parent_id=None, sub_chat_depth=0)
    base.update(overrides)
    return SimpleNamespace(**base)


# contract-test: supporting surface=rest_api assertions=projects.agentic.files-as-code-embeds
def test_root_turn_with_envelope_is_root() -> None:
    assert _is_orchestration_root(_request())


# contract-test: supporting surface=rest_api assertions=projects.agentic.files-as-code-embeds
def test_sub_chats_anonymous_and_unorchestrated_turns_are_not_root() -> None:
    assert not _is_orchestration_root(_request(orchestration_id=None))
    assert not _is_orchestration_root(_request(is_anonymous=True))
    assert not _is_orchestration_root(_request(is_sub_chat=True))
    assert not _is_orchestration_root(_request(is_sub_chat_continuation=True))
    assert not _is_orchestration_root(_request(parent_id="parent"))
    assert not _is_orchestration_root(_request(sub_chat_depth=1))
