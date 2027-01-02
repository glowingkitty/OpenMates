"""Usage-based work chat routing and Claude weekly usage status."""

from datetime import datetime, timedelta, timezone

import pytest

import scripts.claude_weekly_model as weekly

NOW = datetime(2026, 11, 22, 18, 0, tzinfo=timezone.utc)
RESETS = NOW + timedelta(days=5)  # outside the last 3 days: the full 10% reserve


@pytest.fixture(autouse=True)
def state(tmp_path, monkeypatch):
    monkeypatch.setenv("OPENMATES_USAGE_GUARD_DIR", str(tmp_path))
    monkeypatch.setattr(weekly, "current", lambda **_: weekly.load())
    monkeypatch.setattr(weekly, "codex_used_up", lambda now=None: "")  # never the host's own Codex reading
    monkeypatch.setattr(weekly, "_codex_usage", lambda: {"known": False})
    monkeypatch.setattr(weekly, "SAVING", tmp_path / "saving.json")  # never the host's own file; absent = Codex on
    return tmp_path


def _pushes():
    sent = []
    return sent, lambda text: sent.append(text) or ""


# contract-test: tooling
@pytest.mark.parametrize("window", ["weekly", "five_hour"])
def test_codex_at_handover_floor_selects_claude(window):
    reading = {"known": True, window: {"used_percent": 99}}
    assert weekly.route("claude-sonnet-5-5", codex_reading=reading) == ("claude", "claude-sonnet-5-5")
    assert weekly.route("claude-opus-5-6", codex_reading=reading) == ("claude", "claude-opus-5-6")


# contract-test: tooling
def test_below_the_threshold_new_chats_keep_their_model():
    sent, notify = _pushes()
    assert weekly.update(69.9, RESETS, NOW, notify) == ""
    assert weekly.new_chat_model("claude-opus-5-6", now=NOW) == "claude-opus-5-6"
    assert sent == []


# contract-test: tooling
def test_switch_turns_on_once_at_70_percent_with_one_push():
    sent, notify = _pushes()
    assert weekly.update(70.0, RESETS, NOW, notify) == "on"
    assert weekly.update(74.0, RESETS, NOW + timedelta(minutes=5), notify) == ""
    assert len(sent) == 1 and "70%" in sent[0] and "Claude" in sent[0] and len(sent[0]) < 140
    assert weekly.route("claude-opus-5-6", text="Fix the settings layout", now=NOW) == ("codex", "gpt-6.2-sol")
    assert weekly.new_chat_model("claude-opus-5-6", now=NOW) == "claude-opus-5-6", "no Sonnet switch any more"


# contract-test: tooling
def test_owner_named_model_is_kept_while_the_switch_is_on():
    _, notify = _pushes()
    weekly.update(80.0, RESETS, NOW, notify)
    assert weekly.new_chat_model("claude-opus-5-6", explicit_model=True, now=NOW) == "claude-opus-5-6"


# contract-test: tooling
def test_switch_ends_at_the_reset_with_one_push():
    sent, notify = _pushes()
    weekly.update(75.0, RESETS, NOW, notify)
    after = RESETS + timedelta(minutes=3)
    assert weekly.new_chat_model("claude-opus-5-6", now=after) == "claude-opus-5-6", "off at the reset time"
    assert weekly.update(2.0, after + timedelta(days=7), after, notify) == "off"
    assert weekly.update(3.0, after + timedelta(days=7), after + timedelta(minutes=5), notify) == ""
    assert len(sent) == 2 and "Claude" in sent[1] and len(sent[1]) < 110
    assert weekly.route("claude-opus-5-6", text="anything", now=after) == ("codex", weekly.CODEX_MODEL)


# contract-test: tooling
def test_next_week_can_switch_on_again():
    sent, notify = _pushes()
    weekly.update(75.0, RESETS, NOW, notify)
    later = RESETS + timedelta(days=5)
    weekly.update(10.0, RESETS + timedelta(days=7), RESETS + timedelta(minutes=1), notify)
    assert weekly.update(71.0, RESETS + timedelta(days=7), later, notify) == "on"
    assert len(sent) == 3


# contract-test: tooling
def test_failed_push_is_recorded_not_raised(state):
    weekly.update(90.0, RESETS, NOW, lambda text: "webhook down")
    assert weekly.load()["push_error"] == "webhook down"
    assert weekly.sonnet_active(NOW)


# contract-test: tooling
def test_task_topic_does_not_change_engine():
    _, notify = _pushes()
    weekly.update(85.0, RESETS, NOW, notify)
    for text in ("Security fix: rate limit login", "Chat key mismatch after sync", "decrypt fails on iOS",
                 "CVE-2026-1234 in pillow", "Encryption of drafts"):
        assert weekly.route("claude-opus-5-6", text=text, now=NOW) == ("codex", weekly.CODEX_MODEL), text
    assert weekly.route("claude-sonnet-5-5", text="Rename a button", now=NOW) == ("codex", "gpt-6.2-sol")


# contract-test: tooling
def test_explicit_choices_always_win():
    _, notify = _pushes()
    weekly.update(85.0, RESETS, NOW, notify)
    assert weekly.route("claude-opus-5-6", explicit_model=True, text="x", now=NOW) == ("claude", "claude-opus-5-6")
    assert weekly.route("claude-fable-5-2", explicit_model=True, text="x", now=NOW) == ("claude", "claude-fable-5-2")
    assert weekly.route("gpt-6.2-astra", explicit_model=True, text="x", now=NOW) == ("codex", "gpt-6.2-astra")
    weekly.update(10.0, RESETS + timedelta(days=7), RESETS + timedelta(minutes=1), notify)
    assert weekly.route("gpt-6.2-sol", explicit_model=True, text="x", now=RESETS + timedelta(minutes=2)) \
        == ("codex", "gpt-6.2-sol"), "Codex when named even with plenty of Claude usage"


# contract-test: tooling
def test_reserve_threshold_preserves_named_models_and_voice():
    _, notify = _pushes()
    weekly.update(94.9, RESETS, NOW, notify)
    assert not weekly.reserve_active(NOW)
    assert weekly.route("claude-opus-5-6", text="Review encryption", now=NOW)[0] == "codex"
    weekly.update(95, RESETS, NOW, notify)
    assert weekly.reserve_active(NOW)
    assert weekly.route("claude-opus-5-6", text="Review encryption", now=NOW)[0] == "codex"
    assert weekly.reserve_active(NOW)
    assert weekly.needs_handoff("paused", NOW)
    assert weekly.route("claude-opus-5-6", True, "Review encryption", NOW)[0] == "claude"
    assert weekly.route("claude-opus-5-6", now=NOW, live_voice=True)[0] == "claude"
    assert not weekly.needs_handoff("voice", NOW, exemption="live-voice")
    assert not weekly.needs_handoff("named", NOW, exemption="owner-model")
    assert not weekly.reserve_active(RESETS)


# contract-test: tooling
def test_a_lower_reading_of_the_same_week_never_turns_the_switch_off():
    sent, notify = _pushes()
    assert weekly.update(70.0, RESETS, NOW, notify) == "on"
    wobble = RESETS + timedelta(seconds=40)  # the statusline's reset time differs by seconds
    assert weekly.update(69.0, wobble, NOW + timedelta(minutes=10), notify) == ""
    assert weekly.switch_active(NOW + timedelta(minutes=10)) and weekly.load()["used"] == 70.0
    weekly.update(96.0, RESETS, NOW + timedelta(hours=1), notify)
    weekly.update(90.0, RESETS, NOW + timedelta(hours=2), notify)
    assert weekly.reserve_active(NOW + timedelta(hours=2)), "the reserve holds against a lower reading too"
    assert len(sent) == 1


# contract-test: tooling
def test_an_older_opus_id_runs_on_the_current_opus():
    assert weekly.current_model("claude-opus-4-1") == weekly.OPUS_MODEL == "claude-opus-5-6"
    assert weekly.new_chat_model("claude-opus-4-1") == weekly.OPUS_MODEL
    assert weekly.route("claude-opus-4-1", explicit_model=True) == ("claude", weekly.OPUS_MODEL)
    for other in ("claude-sonnet-5-5", "claude-fable-5-2", "claude-haiku-5-5", "gpt-6.2-sol"):
        assert weekly.current_model(other) == other


# contract-test: tooling
def test_without_a_codex_subscription_new_work_goes_to_claude_on_sonnet(state):
    saving = state / "saving.json"
    saving.write_text('{"codex": false}')
    assert weekly.route(weekly.CODEX_MODEL) == ("claude", weekly.SONNET_MODEL)
    assert weekly.route(weekly.OPUS_MODEL) == ("claude", weekly.SONNET_MODEL)
    assert weekly.route(weekly.OPUS_MODEL, explicit_model=True) == ("claude", weekly.OPUS_MODEL)
    assert weekly.route(weekly.CODEX_MODEL, explicit_model=True) == ("claude", weekly.SONNET_MODEL)
    saving.write_text('{"codex": true}')
    assert weekly.route(weekly.CODEX_MODEL)[0] == "codex"
    saving.unlink()
    assert weekly.codex_enabled() is True
