"""Alert maintenance window during planned production updates (owner, 1 Dec 2026)."""

# contract-test-file: infrastructure

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

from scripts import prod_email_health as email
from scripts import prod_maintenance_window as window
from scripts import prod_tls_health as tls
from scripts.production_uptime import Observation, store_for

NOW = datetime(2026, 12, 1, 12, 0, tzinfo=timezone.utc)


def _marker(minutes_ago: float) -> dict:
    return {"started_at": (NOW - timedelta(minutes=minutes_ago)).isoformat(), "reason": "release"}


def test_window_opens_with_marker_and_closes_after_grace():
    assert window.window_active(_marker(0), NOW) is True
    assert window.window_active(_marker(14.9), NOW) is True
    assert window.window_active(_marker(15), NOW) is False
    assert window.window_active(_marker(120), NOW) is False


def test_no_marker_means_no_window(tmp_path):
    assert window.window_active(None, NOW) is False
    assert window.active(NOW, tmp_path / "absent") is False


def test_marker_removed_by_end_closes_window(tmp_path):
    path = tmp_path / "marker"
    path.write_text(json.dumps(_marker(1)))
    assert window.active(NOW, path) is True
    path.unlink()
    assert window.active(NOW, path) is False


def test_malformed_marker_fails_open_to_alerting_and_logs(tmp_path, capsys):
    path = tmp_path / "marker"
    for content in ("not json", "[]", json.dumps({"reason": "x"}), json.dumps({"started_at": "yesterday"}),
                    json.dumps({"started_at": "2026-12-01T11:59:00"})):
        path.write_text(content)
        assert window.active(NOW, path) is False
    assert window.window_active(_marker(-30), NOW) is False
    assert capsys.readouterr().err.count("alerting normally") == 6


def _tls_failing(monkeypatch, ok: bool = False):
    monkeypatch.setattr(tls, "evaluate", lambda now: {
        "ok": ok, "checked_at": NOW.isoformat(),
        "checks": {"example.org": {"ok": ok, "reason": "" if ok else "example.org: TLS handshake failed."}}})


def test_tls_failure_in_window_is_silent_and_leaves_no_spurious_recovery(monkeypatch, tmp_path):
    posts = []
    monkeypatch.setenv("DISCORD_WEBHOOK_PROD_SMOKE", "https://example.org/hook")
    monkeypatch.setattr(tls, "post_discord", lambda url, content: posts.append(content) or True)
    state = tmp_path / "state.json"
    _tls_failing(monkeypatch)
    assert tls.run(state_path=state, in_maintenance=lambda: True) == 1
    assert posts == []
    assert json.loads(state.read_text())["ok"] is True
    _tls_failing(monkeypatch, ok=True)
    tls.run(state_path=state, in_maintenance=lambda: False)
    assert posts == []


def test_tls_failure_persisting_after_window_alerts_normally(monkeypatch, tmp_path):
    posts = []
    monkeypatch.setenv("DISCORD_WEBHOOK_PROD_SMOKE", "https://example.org/hook")
    monkeypatch.setattr(tls, "post_discord", lambda url, content: posts.append(content) or True)
    state = tmp_path / "state.json"
    _tls_failing(monkeypatch)
    tls.run(state_path=state, in_maintenance=lambda: True)
    tls.run(state_path=state, in_maintenance=lambda: False)
    assert len(posts) == 1 and "Prod TLS failing" in posts[0]
    _tls_failing(monkeypatch, ok=True)
    tls.run(state_path=state, in_maintenance=lambda: False)
    assert len(posts) == 2 and "recovered" in posts[1]


def test_tls_recovery_of_pre_window_failure_still_posts(monkeypatch, tmp_path):
    posts = []
    monkeypatch.setenv("DISCORD_WEBHOOK_PROD_SMOKE", "https://example.org/hook")
    monkeypatch.setattr(tls, "post_discord", lambda url, content: posts.append(content) or True)
    state = tmp_path / "state.json"
    state.write_text(json.dumps({"ok": False, "last_alert_ts": 1}))
    _tls_failing(monkeypatch)
    tls.run(state_path=state, in_maintenance=lambda: True)
    assert posts == [] and json.loads(state.read_text())["ok"] is False
    _tls_failing(monkeypatch, ok=True)
    tls.run(state_path=state, in_maintenance=lambda: True)
    assert len(posts) == 1 and "recovered" in posts[0]


def test_email_failure_in_window_is_silent_then_alerts_after(monkeypatch, tmp_path):
    posts = []
    monkeypatch.setenv("DISCORD_WEBHOOK_PROD_SMOKE", "https://example.org/hook")
    monkeypatch.setattr(email, "post_discord", lambda url, content: posts.append(content) or True)
    monkeypatch.setattr(email, "evaluate", lambda key, now: {
        "ok": False, "checked_at": NOW.isoformat(),
        "checks": {"prod_status": {"ok": False, "reason": "Production status unreachable."}}})
    state = tmp_path / "state.json"
    email.run(state_path=state, in_maintenance=lambda: True)
    assert posts == [] and json.loads(state.read_text())["ok"] is True
    email.run(state_path=state, in_maintenance=lambda: False)
    assert len(posts) == 1 and "Prod email failing" in posts[0]


def test_down_observations_in_window_open_no_incident(tmp_path):
    in_window = {"open": True}
    store = store_for(tmp_path, in_maintenance=lambda: in_window["open"])
    posts: list[str] = []
    start = NOW.timestamp()
    for minute in range(0, 15):
        items = [Observation("Production TLS (example.org)", "TLS handshake", start + minute * 60, "down", "x")]
        store.record(items, start + minute * 60, lambda m: posts.append(m) or True)
    in_window["open"] = False
    store.record([Observation("Production TLS (example.org)", "TLS handshake", start + 960, "up")],
                 start + 960, lambda m: posts.append(m) or True)
    assert posts == [] and store.active_services() == set()


def test_failure_after_window_opens_incident(tmp_path):
    store = store_for(tmp_path, in_maintenance=lambda: False)
    posts: list[str] = []
    start = NOW.timestamp()
    for minute in range(0, 15):
        items = [Observation("Production TLS (example.org)", "TLS handshake", start + minute * 60, "down", "x")]
        store.record(items, start + minute * 60, lambda m: posts.append(m) or True)
    assert store.active_services() == {"Production TLS (example.org)"}


def test_without_down_passes_everything_outside_window():
    items = [Observation("s", "c", 1.0, "down", "x"), Observation("s", "c", 2.0, "up")]
    assert window.without_down(items, False) == items
    assert [i.outcome for i in window.without_down(items, True)] == ["up"]
