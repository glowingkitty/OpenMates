"""Push content-preference route: merges booleans and never touches other keys."""
import asyncio
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from backend.core.api.app.routes.push import PushPreferencesRequest, update_push_preferences
from backend.core.api.app.services.notification_email_preferences import (
    quiet_hours_hold_push, quiet_hours_reminder_key, saved_quiet_hours_preferences,
)


def _run(stored, value, field="includeChatTitle"):
    directus = SimpleNamespace(
        get_user_fields_direct=AsyncMock(return_value={"push_notification_preferences": stored}),
        update_user=AsyncMock(return_value=True),
    )
    cache = SimpleNamespace(update_user=AsyncMock(return_value=True))
    user = SimpleNamespace(id="synthetic-user")
    result = asyncio.run(update_push_preferences(PushPreferencesRequest(**{field: value}), user, directus, cache))
    return result, directus, cache


@pytest.mark.parametrize("stored,value,expected", [
    (None, False, {"includeChatTitle": False}),
    ({"aiResponses": True}, False, {"aiResponses": True, "includeChatTitle": False}),
    ('{"aiResponses": false}', True, {"aiResponses": False, "includeChatTitle": True}),
])
# contract-test: supporting surface=gui.apple assertions=apple-notifications.payload.privacy-safe
def test_preference_is_merged_and_cached(stored, value, expected):
    result, directus, cache = _run(stored, value)
    assert result.success is True
    directus.update_user.assert_awaited_once_with("synthetic-user", {"push_notification_preferences": expected})
    cache.update_user.assert_awaited_once_with("synthetic-user", {"push_notification_preferences": expected})


# contract-test: supporting surface=gui.apple assertions=apple-notifications.payload.privacy-safe
def test_preview_preference_is_merged_independently():
    _, directus, _ = _run({"includeChatTitle": False}, True, field="includeAnswerText")
    directus.update_user.assert_awaited_once_with(
        "synthetic-user", {"push_notification_preferences": {"includeChatTitle": False, "includeAnswerText": True}})

# contract-test: supporting surface=gui.apple assertions=apple-notifications.payload.privacy-safe
def test_preference_rejects_non_boolean_values_and_empty_requests():
    with pytest.raises(ValidationError):
        PushPreferencesRequest(includeChatTitle="false")
    with pytest.raises(ValidationError):
        PushPreferencesRequest(includeAnswerText=1)
    with pytest.raises(HTTPException):
        asyncio.run(update_push_preferences(PushPreferencesRequest(), SimpleNamespace(id="u"), SimpleNamespace(), SimpleNamespace()))


NIGHT = {"on": True, "from": "22:30", "until": "07:30", "days": [0, 1, 2, 3, 4, 5, 6], "allow": ["reminders"]}
BERLIN = {"timezone": "Europe/Berlin"}


def _held(quiet, utc, *, profile=BERLIN, **kwargs):
    now = datetime.fromisoformat(utc).replace(tzinfo=timezone.utc)
    return asyncio.run(quiet_hours_hold_push(
        {"quietHours": quiet}, "synthetic-user", profile=profile, directus=kwargs.pop("directus", None), now=now, **kwargs))


# contract-test: supporting surface=rest_api assertions=notifications.quiet-hours.push-held
def test_quiet_hours_are_saved_as_a_whole_beside_the_other_choices():
    _, directus, cache = _run({"aiResponses": True, "quietHours": {**NIGHT, "on": False}}, NIGHT, field="quietHours")
    expected = {"push_notification_preferences": {"aiResponses": True, "quietHours": NIGHT}}
    directus.update_user.assert_awaited_once_with("synthetic-user", expected)
    cache.update_user.assert_awaited_once_with("synthetic-user", expected)


@pytest.mark.parametrize("wrong", [
    {"from": "24:00"}, {"until": "7:30"}, {"until": "07:30\n"}, {"days": [7]}, {"days": [True]}, {"days": [0] * 8},
    {"allow": ["calls"]}, {"on": 1}, {"note": "text"},
])
# contract-test: supporting surface=rest_api assertions=notifications.quiet-hours.push-held
def test_quiet_hours_refuse_anything_else(wrong):
    with pytest.raises(ValidationError):
        PushPreferencesRequest(quietHours={**NIGHT, **wrong})


# 24 December 2026 is a Thursday; Berlin is one hour ahead of UTC in winter and two in summer.
@pytest.mark.parametrize("quiet,utc,held", [
    (NIGHT, "2026-12-24T21:29", False), (NIGHT, "2026-12-24T21:30", True),
    (NIGHT, "2026-12-25T06:29", True), (NIGHT, "2026-12-25T06:30", False),
    (NIGHT, "2026-07-01T20:30", True), (NIGHT, "2026-07-01T05:30", False),
    ({**NIGHT, "days": [4]}, "2026-12-25T01:00", True), ({**NIGHT, "days": [4]}, "2026-12-24T01:00", False),
    ({**NIGHT, "from": "12:00", "until": "14:00"}, "2026-12-24T12:00", True),
    ({**NIGHT, "from": "12:00", "until": "14:00"}, "2026-12-24T13:00", False),
    ({**NIGHT, "until": "22:30"}, "2026-12-24T21:30", False),
    ({**NIGHT, "on": False}, "2026-12-24T23:00", False),
])
# contract-test: supporting surface=rest_api assertions=notifications.quiet-hours.push-held
def test_quiet_hours_hold_in_the_time_zone_of_the_user_and_across_midnight(quiet, utc, held):
    assert _held(quiet, utc) is held


# contract-test: supporting surface=rest_api assertions=notifications.quiet-hours.push-held
def test_without_saved_quiet_hours_nothing_is_looked_up_and_nothing_is_held():
    directus, cache = SimpleNamespace(get_user_fields_direct=AsyncMock()), SimpleNamespace(get=AsyncMock())
    for preferences in (None, {}, "", '{"aiResponses": true}', {"aiResponses": True}, "not json"):
        assert asyncio.run(quiet_hours_hold_push(
            preferences, "synthetic-user", profile={}, directus=directus, cache=cache, task_id="task")) is False
        assert saved_quiet_hours_preferences(preferences) is None
    directus.get_user_fields_direct.assert_not_awaited()
    cache.get.assert_not_awaited()


# contract-test: supporting surface=rest_api assertions=notifications.quiet-hours.push-held
def test_time_zone_is_read_when_the_profile_lacks_it_and_an_unknown_one_holds_nothing():
    directus = SimpleNamespace(get_user_fields_direct=AsyncMock(return_value={"timezone": "Europe/Berlin"}))
    assert _held(NIGHT, "2026-12-24T23:00", profile={}, directus=directus) is True
    directus.get_user_fields_direct.assert_awaited_once_with("synthetic-user", ["timezone"])
    assert _held(NIGHT, "2026-12-24T23:00", profile={}) is False
    assert _held(NIGHT, "2026-12-24T23:00", profile={"timezone": "Nowhere/Town"}) is False


# contract-test: supporting surface=rest_api assertions=notifications.quiet-hours.push-held
def test_a_timed_reminder_comes_through_only_when_allowed():
    async def marked(key):
        return True if key == quiet_hours_reminder_key("reminder-task") else None

    cache = SimpleNamespace(get=marked)
    night = "2026-12-24T23:00"
    assert _held(NIGHT, night, cache=cache, task_id="reminder-task") is False
    assert _held(NIGHT, night, cache=cache, task_id="other-task") is True
    assert _held({**NIGHT, "allow": []}, night, cache=cache, task_id="reminder-task") is True


# contract-test: supporting surface=rest_api assertions=notifications.quiet-hours.push-held
def test_session_answers_with_the_preferences_once_quiet_hours_are_saved():
    preferences = {"aiResponses": True, "quietHours": NIGHT}
    assert saved_quiet_hours_preferences(preferences) == preferences
