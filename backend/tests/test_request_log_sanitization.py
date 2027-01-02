"""The log line of a received question holds no words of the person who asked."""

from backend.apps.ai.skills.ask_skill import AskSkillRequest
from backend.core.api.app.utils.log_sanitization import sanitize_request_data_for_logging

WORDS = "my very own words"


# contract-test: supporting surface=rest_api assertions=issue-reporting.logs.role-aware-forwarding
def test_current_question_is_described_by_its_length() -> None:
    logged = sanitize_request_data_for_logging(
        {"chat_id": "chat-1", "current_user_content": WORDS, "is_incognito": True, "queue_revision": 2}
    )
    assert logged == {
        "chat_id": "chat-1", "current_user_content": {"length": len(WORDS)}, "is_incognito": True, "queue_revision": 2,
    }


# contract-test: supporting surface=rest_api assertions=issue-reporting.logs.role-aware-forwarding
def test_no_field_of_a_request_prints_words() -> None:
    """Also a field added later: words in any field that is no id, hash or fixed word stay out."""
    plain = {"queue_mode", "live_mock_mode", "live_mock_group", "team_workspace_type"}
    names = [name for name in AskSkillRequest.model_fields if name not in plain and not name.endswith(("_id", "_hash"))]
    assert "current_user_content" in names and "mentioned_settings_memories_cleartext" in names
    for value in (WORDS, [WORDS], {"text": WORDS}, [{"content": WORDS, "title": WORDS}], {WORDS: "x"}):
        assert WORDS not in str(sanitize_request_data_for_logging({name: value for name in names})), type(value)
    assert WORDS not in str(sanitize_request_data_for_logging({"field_of_tomorrow": WORDS}))
