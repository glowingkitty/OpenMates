# backend/tests/test_pretalx_events_provider.py
#
# Tests for the pretalx/C3VOC conference schedule events provider.
#
# The provider fetches public conference schedule JSON and searches it locally.
# These tests use synthetic cached schedules so they are deterministic and do
# not depend on GPN or CCC endpoints being reachable during unit test runs.

from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from backend.apps.events.providers import pretalx

pytestmark = pytest.mark.anyio


BERLIN = ZoneInfo("Europe/Berlin")


@pytest.fixture(autouse=True)
def clear_pretalx_cache() -> None:
    pretalx._SCHEDULE_CACHE.clear()


def _cache_schedule(conference: str) -> None:
    pretalx._SCHEDULE_CACHE[conference] = (
        999999999.0,
        [
            {
                "guid": "past-guid",
                "code": "PAST01",
                "date": "2026-06-04T10:00:00+02:00",
                "duration": "01:00",
                "room": "ZKM Kubus",
                "url": "https://example.test/past",
                "title": "Past privacy session",
                "track": "Politics, Society and Ethics",
                "type": "Talk",
                "language": "en",
                "abstract": "A privacy talk that already ended.",
                "description": "",
                "persons": [{"public_name": "Past Speaker"}],
            },
            {
                "guid": "future-guid",
                "code": "FUTURE01",
                "date": "2026-06-04T18:45:00+02:00",
                "duration": "01:00",
                "room": "ZKM Medientheater",
                "url": "https://example.test/future",
                "title": "Evaluating machine learning models",
                "track": "Science",
                "type": "Talk",
                "language": "en",
                "abstract": "An introduction to machine learning model evaluation.",
                "description": "",
                "persons": [{"public_name": "äN"}],
            },
        ],
    )


# contract-test: direct surface=rest_api assertions=events-search.conference.supported
async def test_search_gpn_current_and_upcoming_excludes_past_by_default() -> None:
    _cache_schedule("gpn24")

    events, total = await pretalx.search_events_async(
        query="GPN24 machine learning privacy",
        conference="GPN24",
        now=datetime(2026, 6, 4, 12, 0, tzinfo=BERLIN),
    )

    assert total == 1
    assert events[0]["title"] == "Evaluating machine learning models"
    assert events[0]["conference"] == "gpn24"
    assert events[0]["provider"] == "gpn24"


# contract-test: direct surface=rest_api assertions=events-search.conference.supported
async def test_search_gpn_past_events_includes_completed_sessions() -> None:
    _cache_schedule("gpn24")

    events, total = await pretalx.search_events_async(
        query="GPN24 privacy",
        conference="GPN24",
        past_events=True,
        now=datetime(2026, 6, 4, 12, 0, tzinfo=BERLIN),
    )

    assert total == 1
    assert events[0]["title"] == "Past privacy session"


# contract-test: direct surface=rest_api assertions=events-search.conference.supported
def test_generic_congress_names_resolve_to_the_current_congress() -> None:
    assert pretalx.resolve_conference(None, query="Chaos Communication Congress talks") == "40c3"
    assert pretalx.resolve_conference("CCC congress") == "40c3"


# contract-test: direct surface=rest_api assertions=events-search.conference.supported
async def test_search_39c3_explicit_name_resolves_to_39c3() -> None:
    _cache_schedule("39c3")

    events, total = await pretalx.search_events_async(
        query="39C3 machine learning",
        now=datetime(2025, 12, 27, 9, 0, tzinfo=BERLIN),
    )

    assert total == 1
    assert events[0]["conference"] == "39c3"
    assert events[0]["provider"] == "39c3"
    assert events[0]["location"].endswith("39C3, Hamburg, Germany")


# --- 40C3 (Chaos Communication Congress): merged schedule, Hub iCal, labels, freshness -------------

from backend.apps.events.providers.ical_feed import parse_ical_sessions  # noqa: E402

_HUB_ICS = """BEGIN:VCALENDAR
BEGIN:VEVENT
SUMMARY:Lockpicking village workshop
DTSTART:20261228T100000Z
DTEND:20261228T120000Z
UID:hub-lock
CATEGORIES:
DESCRIPTION:Full details: https://events.ccc.de/congress/2026/hub/en/event/lock/\\n\\nDescription:\\nLearn to
  pick locks\\, safely.\\n
LOCATION:
URL:https://events.ccc.de/congress/2026/hub/en/event/lock/
END:VEVENT
BEGIN:VEVENT
SUMMARY:Software Defined Radio CTF
DTSTART:20261227T103000Z
DTEND:20261230T160000Z
UID:hub-online
CATEGORIES:official
DESCRIPTION:Online project\\n
LOCATION:online -  https://example.org
URL:https://events.ccc.de/congress/2026/hub/en/event/sdr/
END:VEVENT
END:VCALENDAR
"""


def _cache_congress() -> None:
    schedule = [
        {"guid": "main-embedded", "code": "AAA", "date": "2026-12-28T11:00:00+01:00", "duration": "00:40", "room": "fork",
         "url": "https://events.ccc.de/congress/2026/hub/event/embedded/", "title": "Embedded firmware reversing",
         "track": "Hardware", "type": "Talk", "abstract": "Dumping flash on embedded devices.", "persons": [{"public_name": "Ada"}]},
        {"guid": "main-workshop", "date": "2026-12-28T14:00:00+01:00", "duration": "02:00", "room": "Hexenhaus",
         "url": "https://events.ccc.de/congress/2026/hub/event/solder/", "title": "Soldering for embedded fun",
         "type": "Workshop 120 minutes", "abstract": "Bring a board.", "persons": []},
    ]
    events = pretalx._merge_sessions(schedule, parse_ical_sessions(_HUB_ICS, "Europe/Berlin"))
    pretalx._SCHEDULE_CACHE["40c3"] = (999999999.0, events)


NOW = datetime(2026, 12, 27, 12, 0, tzinfo=BERLIN)


# contract-test: direct surface=rest_api assertions=events-search.conference.live-schedule
def test_parse_ical_sessions_reads_times_room_and_description() -> None:
    sessions = parse_ical_sessions(_HUB_ICS, "Europe/Berlin")
    assert [s["guid"] for s in sessions] == ["hub-lock", "hub-online"]
    lock = sessions[0]
    assert lock["date"] == "2026-12-28T11:00:00+01:00" and lock["duration"] == "02:00"
    assert lock["room"] == "" and lock["online"] is False
    assert lock["description"] == "Learn to pick locks, safely."
    assert sessions[1]["online"] is True and sessions[1]["room"] == ""


# contract-test: direct surface=rest_api assertions=events-search.conference.live-schedule
def test_merge_sessions_keeps_schedule_rows_and_adds_missing_ones() -> None:
    merged = pretalx._merge_sessions([{"guid": "a", "title": "x"}], [{"guid": "a", "title": "dup"}, {"guid": "b", "title": "y"}])
    assert [m["title"] for m in merged] == ["x", "y"]


# contract-test: direct surface=rest_api assertions=events-search.conference.live-schedule
async def test_congress_results_state_ticket_room_link_and_attribution() -> None:
    _cache_congress()
    events, total = await pretalx.search_events_async("embedded at 40C3", now=NOW)
    assert total == 2 and events[0]["title"] == "Embedded firmware reversing"
    top = events[0]
    assert top["source_label"] == "At 40C3 · ticket required" and top["ticket_required"] is True
    assert top["description"].startswith("At 40C3 · ticket required. Room: fork.")
    assert top["url"] == "https://events.ccc.de/congress/2026/hub/event/embedded/"
    assert "Chaos Computer Club" in top["attribution"]


# contract-test: direct surface=rest_api assertions=events-search.conference.live-schedule
async def test_congress_alias_phrases_do_not_become_search_terms() -> None:
    _cache_congress()
    events, _ = await pretalx.search_events_async("lockpicking at the Chaos Communication Congress", now=NOW)
    assert [e["title"] for e in events] == ["Lockpicking village workshop"]
    assert events[0]["room_label"] == "room to be announced"
    assert "Room to be announced" in events[0]["description"]


# contract-test: direct surface=rest_api assertions=events-search.conference.live-schedule
async def test_congress_online_session_needs_no_ticket() -> None:
    _cache_congress()
    events, _ = await pretalx.search_events_async("radio 40C3", now=NOW)
    assert events[0]["source_label"] == "At 40C3 · online, no ticket needed" and events[0]["ticket_required"] is False


# contract-test: direct surface=rest_api assertions=events-search.conference.live-schedule
async def test_workshops_tomorrow_filters_kind_and_day() -> None:
    _cache_congress()
    today = datetime(2026, 12, 27, 12, 0, tzinfo=BERLIN)
    events, _ = await pretalx.search_events_async("workshops tomorrow at 40C3", now=today)
    assert {e["title"] for e in events} == {"Soldering for embedded fun", "Lockpicking village workshop"}
    none, total = await pretalx.search_events_async("workshops today at 40C3", now=today)
    assert total == 0 and none == []


# contract-test: direct surface=rest_api assertions=events-search.conference.live-schedule
def test_cache_refresh_is_short_during_the_congress_and_long_otherwise() -> None:
    during = datetime(2026, 12, 28, 12, 0, tzinfo=BERLIN)
    assert pretalx.cache_ttl_seconds("40c3", during) == 15 * 60
    assert pretalx.cache_ttl_seconds("40c3", datetime(2026, 12, 26, 20, 0, tzinfo=BERLIN)) == 15 * 60
    assert pretalx.cache_ttl_seconds("40c3", datetime(2026, 11, 1, 12, 0, tzinfo=BERLIN)) == 2 * 60 * 60
    assert pretalx.cache_ttl_seconds("gpn24", during) == 2 * 60 * 60


# contract-test: direct surface=rest_api assertions=events-search.conference.live-schedule
async def test_stale_cache_is_refetched_after_fifteen_minutes_during_the_congress(monkeypatch) -> None:
    calls = []

    class _Resp:
        def __init__(self, payload=None, text=""):
            self._payload, self.text = payload, text

        def raise_for_status(self) -> None: ...

        def json(self):
            return self._payload

    class _Client:
        async def __aenter__(self): return self

        async def __aexit__(self, *a): return False

        async def get(self, url, headers=None):
            calls.append(url)
            return _Resp({"schedule": {"conference": {"days": []}}}) if url.endswith(".json") else _Resp(text="BEGIN:VCALENDAR\nEND:VCALENDAR")

    monkeypatch.setattr(pretalx, "create_http_client", lambda *a, **k: _Client())
    monkeypatch.setattr(pretalx, "cache_ttl_seconds", lambda key, now=None: 15 * 60)
    clock = {"t": 1000.0}
    monkeypatch.setattr(pretalx.time, "monotonic", lambda: clock["t"])
    await pretalx._get_schedule_events("40c3")
    clock["t"] += 14 * 60
    await pretalx._get_schedule_events("40c3")
    assert len(calls) == 2  # one schedule + one iCal fetch; second read came from cache
    clock["t"] += 2 * 60
    await pretalx._get_schedule_events("40c3")
    assert len(calls) == 4
