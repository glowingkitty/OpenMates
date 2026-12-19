# backend/apps/events/providers/pretalx.py
#
# pretalx/C3VOC conference schedule provider for Chaos events.
#
# Fetches public schedule exports, caches them briefly, and searches locally.
# This is intentionally scoped to known conference schedules, not generic city
# event discovery. The public export includes enough metadata for event cards
# without requiring authenticated pretalx API access or per-result enrichment.

import logging
import re
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

import httpx

from backend.apps.events.providers.ical_feed import parse_ical_sessions
from backend.shared.testing.caching_http_transport import create_http_client

logger = logging.getLogger(__name__)

_HTTP_TIMEOUT = 20.0
_CACHE_TTL_SECONDS = 2 * 60 * 60
# Self-organised sessions change often while a conference runs, so the schedule is
# refreshed this often from a day before it starts until a day after it ends.
_LIVE_CACHE_TTL_SECONDS = 15 * 60
_LIVE_WINDOW = timedelta(days=1)
_MAX_DESCRIPTION_CHARS = 2000
_LOCAL_TZ = ZoneInfo("Europe/Berlin")


# Optional per-conference keys (a new conference with a standard schedule feed is added here):
#   ical_url         official iCal feed with sessions missing from the schedule export
#   start / end      conference dates, used for the short refresh window
#   ticket_required  shown in each result; False/absent states nothing about tickets
#   attribution      credit line shown with every result
CONFERENCES: Dict[str, Dict[str, Any]] = {
    "40c3": {
        "title": "40C3",
        "location": "Hamburg, Germany",
        # Merged official programme plus self-organised sessions, published by the organizers
        # (https://events.ccc.de/congress/2026/hub/en/wiki/schedule/).
        "schedule_url": "https://fahrplan.events.ccc.de/congress/2026/schedules/schedule.json",
        "ical_url": "https://api.events.ccc.de/congress/2026/ical/events/",
        "start": "2026-12-27",
        "end": "2026-12-30",
        "ticket_required": True,
        "attribution": "Schedule data: Chaos Computer Club e.V., 40C3 Fahrplan and Congress Hub (events.ccc.de)",
        "aliases": {"40c3", "40th chaos communication congress", "ccc congress", "chaos congress",
                    "chaos communication congress", "congress hamburg"},
    },
    "gpn24": {
        "title": "GPN24",
        "location": "Karlsruhe, Germany",
        "schedule_url": "https://cfp.gulas.ch/gpn24/schedule/export/schedule.json",
        "aliases": {"gpn", "gpn24", "gulasch", "gulaschprogrammiernacht"},
    },
    "39c3": {
        "title": "39C3",
        "location": "Hamburg, Germany",
        "schedule_url": "https://cfp.cccv.de/39c3/schedule/export/schedule.json",
        "aliases": {"39c3"},
    },
    "38c3": {
        "title": "38C3",
        "location": "Hamburg, Germany",
        "schedule_url": "https://cfp.cccv.de/38c3/schedule/export/schedule.json",
        "aliases": {"38c3"},
    },
    "37c3": {
        "title": "37C3",
        "location": "Hamburg, Germany",
        "schedule_url": "https://pretalx.com/37c3/schedule/export/schedule.json",
        "aliases": {"37c3"},
    },
}

_ALIAS_TO_CONFERENCE: Dict[str, str] = {
    alias: key
    for key, conference in CONFERENCES.items()
    for alias in conference["aliases"] | {key}
}

_SCHEDULE_CACHE: Dict[str, Tuple[float, List[Dict[str, Any]]]] = {}


def resolve_conference(value: Optional[str], query: str = "", location: str = "") -> Optional[str]:
    """Resolve a conference key from explicit input, query text, or location."""
    candidates = [value or "", query or "", location or ""]
    for candidate in candidates:
        normalized = candidate.lower().replace("-", " ").replace("_", " ")
        compact = normalized.replace(" ", "")
        if compact in _ALIAS_TO_CONFERENCE:
            return _ALIAS_TO_CONFERENCE[compact]
        for alias, conference_key in _ALIAS_TO_CONFERENCE.items():
            if alias in normalized or alias.replace(" ", "") in compact:
                return conference_key
    return None


def is_conference_query(query: str, location: str = "") -> bool:
    """Return true if the text explicitly references a known conference."""
    return resolve_conference(None, query=query, location=location) is not None


async def search_events_async(
    query: str,
    conference: Optional[str] = None,
    location: str = "",
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    count: int = 10,
    past_events: bool = False,
    now: Optional[datetime] = None,
) -> Tuple[List[Dict[str, Any]], int]:
    """Search a known pretalx/C3VOC schedule export."""
    conference_key = resolve_conference(conference, query=query, location=location)
    if not conference_key:
        raise ValueError("Missing or unknown conference. Try 40C3, GPN24, 39C3, 38C3, or 37C3.")

    count = max(1, min(count, 50))
    events = await _get_schedule_events(conference_key)
    current_time = now or datetime.now(timezone.utc)
    normalized = [
        _normalize_event(raw, conference_key)
        for raw in events
    ]

    if not start_date and not end_date:
        start_date, end_date = _relative_day_window(query, current_time)
    kinds = _session_kinds(query)
    filtered = [
        event
        for event in normalized
        if _passes_date_filters(event, start_date, end_date, past_events, current_time)
        and (not kinds or _matches_kind(event, kinds))
    ]
    ranked = _rank_events(filtered, query=query, conference_key=conference_key)
    return ranked[:count], len(ranked)


async def _get_schedule_events(conference_key: str) -> List[Dict[str, Any]]:
    cached = _SCHEDULE_CACHE.get(conference_key)
    now_monotonic = time.monotonic()
    if cached and now_monotonic - cached[0] < cache_ttl_seconds(conference_key):
        return cached[1]

    conference = CONFERENCES[conference_key]
    headers = {"User-Agent": "OpenMates event search"}
    try:
        async with create_http_client("pretalx", timeout=_HTTP_TIMEOUT, follow_redirects=True) as client:
            response = await client.get(conference["schedule_url"], headers=headers)
            response.raise_for_status()
            events = _extract_schedule_events(response.json())
            if conference.get("ical_url"):
                ical = await client.get(conference["ical_url"], headers=headers)
                ical.raise_for_status()
                events = _merge_sessions(events, parse_ical_sessions(ical.text, "Europe/Berlin"))
        _SCHEDULE_CACHE[conference_key] = (now_monotonic, events)
        logger.info("Loaded %d pretalx events for %s", len(events), conference_key)
        return events
    except (httpx.HTTPError, ValueError, KeyError) as exc:
        if cached:
            logger.warning(
                "Failed to refresh pretalx schedule for %s; returning stale cache: %s",
                conference_key,
                exc,
            )
            return cached[1]
        raise RuntimeError(f"Failed to load pretalx schedule for {conference_key}: {exc}") from exc


def cache_ttl_seconds(conference_key: str, now: Optional[datetime] = None) -> int:
    """Refresh every 15 minutes while the conference is on (or about to start), else every 2 hours."""
    conference = CONFERENCES[conference_key]
    begins, ends = _parse_datetime(conference.get("start")), _parse_datetime(conference.get("end"))
    if begins and ends:
        current = (now or datetime.now(timezone.utc)).astimezone(_LOCAL_TZ)
        if begins - _LIVE_WINDOW <= current <= ends + timedelta(days=1) + _LIVE_WINDOW:
            return _LIVE_CACHE_TTL_SECONDS
    return _CACHE_TTL_SECONDS


def _merge_sessions(schedule: List[Dict[str, Any]], extra: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Add feed sessions the schedule export lacks (e.g. sessions without a room yet)."""
    known = {str(item.get("guid")) for item in schedule if item.get("guid")}
    return schedule + [item for item in extra if str(item.get("guid")) not in known]


def _extract_schedule_events(payload: Dict[str, Any]) -> List[Dict[str, Any]]:
    days = payload.get("schedule", {}).get("conference", {}).get("days", [])
    events: List[Dict[str, Any]] = []
    for day in days:
        for talks in (day.get("rooms") or {}).values():
            events.extend(talk for talk in talks if isinstance(talk, dict))
    return events


def _normalize_event(raw: Dict[str, Any], conference_key: str) -> Dict[str, Any]:
    conference = CONFERENCES[conference_key]
    date_start = raw.get("date") or None
    date_end = _derive_end(date_start, raw.get("duration"))
    speakers = [
        person.get("public_name") or person.get("name") or ""
        for person in raw.get("persons") or []
        if isinstance(person, dict)
    ]
    description = raw.get("abstract") or raw.get("description") or ""
    if len(description) > _MAX_DESCRIPTION_CHARS:
        description = description[:_MAX_DESCRIPTION_CHARS] + "..."

    room = raw.get("room") or ""
    location = f"{room}, {conference['title']}, {conference['location']}" if room else f"{conference['title']}, {conference['location']}"
    online = bool(raw.get("online"))
    ticket_required = bool(conference.get("ticket_required")) and not online
    source_label = _source_label(conference["title"], ticket_required, online)
    when_where = "online" if online else (f"Room: {room}" if room else "Room to be announced")
    description = f"{source_label}. {when_where}.\n\n{description}".strip()

    return {
        "id": raw.get("guid") or raw.get("id") or raw.get("code"),
        "provider": conference_key,
        "title": raw.get("title") or "",
        "description": description,
        "url": raw.get("url") or raw.get("origin_url") or "",
        "date_start": date_start,
        "date_end": date_end,
        "timezone": "Europe/Berlin",
        "event_type": "PHYSICAL",
        "location": location,
        "venue": {
            "name": room or conference["title"],
            "address": conference["location"],
            "city": conference["location"].split(",", 1)[0],
            "state": None,
            "country": "Germany",
            "lat": None,
            "lon": None,
        },
        "organizer": {"name": conference["title"]},
        "rsvp_count": None,
        "is_paid": None,
        "fee": None,
        "image_url": raw.get("logo"),
        "source": f"{conference['title']} official schedule",
        "source_label": source_label,
        "ticket_required": ticket_required if conference.get("ticket_required") else None,
        "attribution": conference.get("attribution"),
        "room_label": room or ("online" if online else "room to be announced"),
        "conference": conference_key,
        "conference_title": conference["title"],
        "code": raw.get("code"),
        "track": raw.get("track"),
        "session_type": raw.get("type"),
        "language": raw.get("language"),
        "speakers": speakers,
        "duration": raw.get("duration"),
        "room": room,
    }


def _source_label(title: str, ticket_required: bool, online: bool) -> str:
    if online:
        return f"At {title} · online, no ticket needed"
    return f"At {title} · ticket required" if ticket_required else f"At {title}"


def _derive_end(date_start: Optional[str], duration: Optional[str]) -> Optional[str]:
    if not date_start or not duration:
        return None
    try:
        start = datetime.fromisoformat(date_start.replace("Z", "+00:00"))
        hours, minutes = [int(part) for part in str(duration).split(":")[:2]]
        return (start + timedelta(hours=hours, minutes=minutes)).isoformat()
    except (TypeError, ValueError):
        return None


def _passes_date_filters(
    event: Dict[str, Any],
    start_date: Optional[str],
    end_date: Optional[str],
    past_events: bool,
    now: datetime,
) -> bool:
    event_start = _parse_datetime(event.get("date_start"))
    event_end = _parse_datetime(event.get("date_end")) or event_start
    if not event_start:
        return True

    now_local = now.astimezone(_LOCAL_TZ) if now.tzinfo else now.replace(tzinfo=_LOCAL_TZ)
    if not past_events and event_end and event_end < now_local:
        return False

    requested_start = _parse_datetime(start_date)
    if requested_start and event_end and event_end < requested_start:
        return False

    requested_end = _parse_datetime(end_date)
    if requested_end and event_start > requested_end:
        return False

    return True


def _parse_datetime(value: Optional[str]) -> Optional[datetime]:
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            return parsed.replace(tzinfo=_LOCAL_TZ)
        return parsed.astimezone(_LOCAL_TZ)
    except (TypeError, ValueError):
        return None


_KIND_WORDS = {
    "workshop": "workshop", "workshops": "workshop",
    "meetup": "meetup", "meetups": "meetup",
    "talk": "talk", "talks": "talk", "lecture": "talk", "lectures": "talk",
}


def _relative_day_window(query: str, now: datetime) -> Tuple[Optional[str], Optional[str]]:
    """Turn "today" / "tomorrow" in the query into that whole day (conference local time)."""
    words = set(re.findall(r"[a-z]+", (query or "").lower()))
    local = now.astimezone(_LOCAL_TZ) if now.tzinfo else now.replace(tzinfo=_LOCAL_TZ)
    offset = 1 if "tomorrow" in words else 0 if "today" in words else None
    if offset is None:
        return None, None
    day = (local + timedelta(days=offset)).date().isoformat()
    return f"{day}T00:00:00", f"{day}T23:59:59"


def _session_kinds(query: str) -> set:
    return {_KIND_WORDS[w] for w in re.findall(r"[a-z]+", (query or "").lower()) if w in _KIND_WORDS}


def _matches_kind(event: Dict[str, Any], kinds: set) -> bool:
    text = " ".join([event.get("session_type") or "", event.get("title") or "", event.get("description") or ""]).lower()
    return any(kind in text for kind in kinds)


def _rank_events(events: List[Dict[str, Any]], query: str, conference_key: str) -> List[Dict[str, Any]]:
    terms = _search_terms(query, conference_key)
    if not terms:
        return sorted(events, key=lambda event: event.get("date_start") or "9999")

    scored: List[Tuple[int, Dict[str, Any]]] = []
    for event in events:
        score = _score_event(event, terms)
        if score > 0:
            scored.append((score, event))

    scored.sort(key=lambda item: (-item[0], item[1].get("date_start") or "9999"))
    return [event for _, event in scored]


def _search_terms(query: str, conference_key: str) -> List[str]:
    aliases = CONFERENCES[conference_key]["aliases"] | {conference_key}
    text = (query or "").lower()
    # Drop multi-word names ("chaos communication congress") before splitting into terms.
    for alias in sorted(aliases, key=len, reverse=True):
        text = text.replace(alias, " ")
    terms = [term for term in re.findall(r"[\w+#.-]+", text) if len(term) > 1]
    stopwords = {
        "at", "in", "on", "for", "the", "and", "or", "of", "to",
        "event", "events", "talk", "talks", "workshop", "workshops", "schedule",
        "meetup", "meetups", "lecture", "lectures", "today", "tomorrow", "tonight", "about", "any", "find",
    }
    return [term for term in terms if term not in aliases and term not in stopwords]


def _score_event(event: Dict[str, Any], terms: List[str]) -> int:
    fields = [
        (event.get("title") or "", 5),
        (event.get("description") or "", 3),
        (event.get("track") or "", 2),
        (event.get("session_type") or "", 2),
        (" ".join(event.get("speakers") or []), 2),
        (event.get("room") or "", 1),
    ]
    score = 0
    for text, weight in fields:
        text_lower = text.lower()
        for term in terms:
            if len(term) <= 2 and re.search(rf"\b{re.escape(term)}\b", text_lower):
                score += weight
            elif len(term) > 2 and term in text_lower:
                score += weight
    return score
