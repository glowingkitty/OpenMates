"""Read an official conference iCal feed into schedule-export style session dicts.

Some conference hubs publish self-organised sessions (including sessions that have no
room yet) only in an iCal feed, next to the pretalx/frab schedule export. The rows
returned here use the same keys as that export so one normaliser handles both.
"""
from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Any, Dict, List
from zoneinfo import ZoneInfo

_ONLINE = re.compile(r"^\s*online\b", re.IGNORECASE)
_NO_ROOM = {"", "tba", "tbd", "n/a"}


def _unfold(text: str) -> List[str]:
    lines: List[str] = []
    for raw in text.replace("\r\n", "\n").split("\n"):
        if raw[:1] in (" ", "\t") and lines:
            lines[-1] += raw[1:]
        else:
            lines.append(raw)
    return lines


def _unescape(value: str) -> str:
    return re.sub(r"\\([nN,;\\])", lambda m: "\n" if m[1] in "nN" else m[1], value)


def _parse_time(value: str, tz: ZoneInfo) -> datetime | None:
    try:
        if value.endswith("Z"):
            return datetime.strptime(value, "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc).astimezone(tz)
        return datetime.strptime(value, "%Y%m%dT%H%M%S").replace(tzinfo=tz)
    except ValueError:
        return None


def parse_ical_sessions(text: str, time_zone: str) -> List[Dict[str, Any]]:
    """Return one session dict per VEVENT with a title and a start time."""
    tz = ZoneInfo(time_zone)
    sessions: List[Dict[str, Any]] = []
    current: Dict[str, str] | None = None
    for line in _unfold(text):
        if line == "BEGIN:VEVENT":
            current = {}
        elif line == "END:VEVENT" and current is not None:
            session = _session(current, tz)
            if session:
                sessions.append(session)
            current = None
        elif current is not None and ":" in line:
            name, _, value = line.partition(":")
            current.setdefault(name.split(";", 1)[0].upper(), value)
    return sessions


def _session(fields: Dict[str, str], tz: ZoneInfo) -> Dict[str, Any] | None:
    title = _unescape(fields.get("SUMMARY", "")).strip()
    start = _parse_time(fields.get("DTSTART", ""), tz)
    end = _parse_time(fields.get("DTEND", ""), tz)
    if not title or start is None:
        return None
    minutes = int((end - start).total_seconds() // 60) if end and end > start else 0
    description = _unescape(fields.get("DESCRIPTION", ""))
    # The feed starts each description with a "Full details" link and a "Description:" label.
    description = re.sub(r"^Full details:\s*\S+\s*", "", description)
    description = re.sub(r"^Description:\s*", "", description).strip()
    location = _unescape(fields.get("LOCATION", "")).strip()
    online = bool(_ONLINE.match(location))
    categories = [c.strip() for c in re.split(r"(?<!\\),", fields.get("CATEGORIES", "")) if c.strip()]
    return {
        "guid": fields.get("UID") or None,
        "date": start.isoformat(),
        "duration": f"{minutes // 60:02d}:{minutes % 60:02d}" if minutes else None,
        "room": "" if online or location.lower() in _NO_ROOM else location,
        "online": online,
        "url": fields.get("URL", "").strip(),
        "title": title,
        "description": description,
        "track": next((c.replace("\\,", ",") for c in categories if c != "official"), None),
        "type": None,
        "persons": [],
    }
