"""Seed every Directus collection of the full OpenMates schema with synthetic rows.

Rows go through Directus POST so Directus applies its specials; only rows Directus
refuses fall back to SQL (when OM_PARITY_DATABASE_URL is set). All values are synthetic
(example.org, no real names). Each collection gets two fully populated rows and one row
with nulls in every nullable column. A hot-path fixture then adds the rows the backend's
real query shapes filter on.
"""

from __future__ import annotations

import hashlib
import json
import os
import uuid
from typing import Any

import httpx

USER_ID = "00000000-0000-4000-8000-0000000000a1"
OTHER_USER_ID = "00000000-0000-4000-8000-0000000000a2"
TEAM_ID = "team-example-org-alpha"
CHAT_IDS = [f"11111111-0000-4000-8000-{i:012d}" for i in range(1, 7)]
LONG_CHAT = CHAT_IDS[0]
TEAM_CHAT = CHAT_IDS[4]
OTHER_CHAT = CHAT_IDS[5]
LONG_CHAT_MESSAGES = 130
SKIP_SPECIALS = {"date-created", "date-updated", "user-created", "user-updated", "alias", "no-data", "group"}
PRIVATE_OPERATIONAL_TABLES = ("openmates_data_audit_identity", "openmates_chat_sync_retention")
SQL_FALLBACKS: list[str] = []
SQL_REJECTIONS: list[str] = []


def sha(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


HASHED_USER, HASHED_OTHER, HASHED_TEAM = sha(USER_ID), sha(OTHER_USER_ID), sha(TEAM_ID)
HASHED_CHAT = sha(LONG_CHAT)


def exposed_collections(client: httpx.Client) -> list[dict]:
    """Collections that hold a table and that the gateway must serve."""
    collections = client.get("/collections").json()["data"]
    return [c for c in collections if c["schema"] and not (c["meta"] or {}).get("singleton")
            and c["collection"] not in PRIVATE_OPERATIONAL_TABLES
            and (not c["collection"].startswith("directus_") or c["collection"] == "directus_users")]


class Schema:
    """Field and relation metadata of the running Directus."""

    def __init__(self, client: httpx.Client):
        self.fields: dict[str, dict[str, dict]] = {}
        for item in client.get("/fields").json()["data"]:
            self.fields.setdefault(item["collection"], {})[item["field"]] = item
        self.parent: dict[tuple[str, str], str] = {}
        for rel in client.get("/relations").json()["data"]:
            if rel.get("related_collection") and rel.get("schema"):
                self.parent[(rel["collection"], rel["field"])] = rel["related_collection"]

    def column_fields(self, collection: str) -> dict[str, dict]:
        return {name: f for name, f in self.fields.get(collection, {}).items() if f.get("schema")}


def scalar(field: dict, row_number: int, text: str) -> Any:
    """Realistic non-null value for the Directus field type."""
    kind = field["type"]
    schema = field["schema"]
    if kind in ("string", "text", "hash"):
        limit = schema.get("max_length") or 10_000
        return (text if limit >= len(text) else str(row_number * 17 + 3))[:limit]
    if kind == "uuid":
        return str(uuid.uuid5(uuid.NAMESPACE_URL, f"https://example.org/{text}"))
    if kind in ("integer", "bigInteger"):
        return 1_767_398_400 + row_number * 11 if kind == "bigInteger" else 100 + row_number * 7
    if kind in ("float", "decimal"):
        return 1234.5 + row_number
    if kind == "boolean":
        return row_number % 2 == 1
    if kind == "json":
        return {"example": "org", "n": row_number, "nested": {"list": [1, 2, row_number], "flag": True}}
    if kind == "csv":
        return ["alpha", f"beta{row_number}"]
    if kind == "timestamp":
        return f"2026-01-0{row_number + 1}T03:04:05.{row_number:03d}Z"
    if kind == "dateTime":
        return f"2026-02-0{row_number + 1}T10:11:12"
    if kind == "date":
        return f"2026-03-0{row_number + 1}"
    if kind == "time":
        return f"0{row_number + 1}:15:30"
    return None


def build_row(schema: Schema, collection: str, row_number: int, ids: dict[str, list]) -> dict | None:
    """One row; row_number 2 is the null row. None when a required parent is not yet seeded."""
    row: dict[str, Any] = {}
    for name, field in schema.column_fields(collection).items():
        meta, column = field.get("meta") or {}, field["schema"]
        specials = set(meta.get("special") or [])
        if column.get("is_generated") or specials & SKIP_SPECIALS or field["type"] in ("geometry", "binary"):
            continue
        if column.get("is_primary_key") and column.get("has_auto_increment"):
            continue
        if collection == "directus_users" and meta.get("system") and name not in ("email", "password"):
            continue
        parent = schema.parent.get((collection, name))
        nullable = column.get("is_nullable", True) and not column.get("is_primary_key")
        if parent and parent != collection:
            available = ids.get(parent)
            if available:
                row[name] = available[min(row_number, len(available) - 1)]
                continue
            if not nullable:
                return None
            row[name] = None
            continue
        if row_number == 2 and nullable:
            row[name] = None
            continue
        row[name] = scalar(field, row_number, f"example.org {collection} {name} {row_number}")
    if collection == "directus_users":
        row["email"] = f"fixture-{row_number}@example.org"
        row["password"] = "synthetic-fixture-password"
    return row


def post(client: httpx.Client, collection: str, rows: list[dict]) -> tuple[list[dict], list[str]]:
    """POST rows one by one; return (created rows, error descriptions)."""
    created, errors = [], []
    base = "/users" if collection == "directus_users" else f"/items/{collection}"
    for row in rows:
        response = client.post(base, json=row)
        if response.status_code == 200:
            created.append(response.json()["data"])
        else:
            errors.append(f"{collection}: {response.status_code} {response.text[:200]}")
    return created, errors


def sql_insert(collection: str, row: dict) -> bool:
    """Fallback insert for a row Directus refuses; JSON values as json, lists as csv.

    A row the table's own constraints reject (e.g. an owner check needing a
    real owner) is recorded in SQL_REJECTIONS and skipped: both backends then
    read the same, smaller table, so the comparison itself is unchanged.
    """
    url = os.environ.get("OM_PARITY_DATABASE_URL")
    if not url:
        return False
    import psycopg
    from psycopg.types.json import Jsonb

    values = {key: (Jsonb(value) if isinstance(value, dict) else ",".join(map(str, value)) if isinstance(value, list) else value)
              for key, value in row.items()}
    columns = ", ".join(f'"{key}"' for key in values)
    marks = ", ".join(["%s"] * len(values))
    with psycopg.connect(url, autocommit=True) as connection:
        statement = (f'INSERT INTO "{collection}" ({columns}) VALUES ({marks})' if values
                     else f'INSERT INTO "{collection}" DEFAULT VALUES')
        try:
            connection.execute(statement, list(values.values()))
        except (psycopg.errors.IntegrityError, psycopg.errors.DataError) as error:
            SQL_REJECTIONS.append(f"{collection}: {error.diag.constraint_name or type(error).__name__}")
            return False
    SQL_FALLBACKS.append(collection)
    return True


def seed_schema_sweep(client: httpx.Client, schema: Schema, collections: list[dict]) -> dict:
    """Seed every collection (3 rows) in dependency passes; returns counts and errors."""
    ids: dict[str, list] = {}
    pending = [c["collection"] for c in collections]
    errors: dict[str, list[str]] = {}
    for _ in range(4):
        later = []
        for name in pending:
            pk = next((n for n, f in schema.column_fields(name).items() if f["schema"].get("is_primary_key")), None)
            rows = [build_row(schema, name, number, ids) for number in range(3)]
            if any(row is None for row in rows):
                later.append(name)
                continue
            created, failures = post(client, name, rows)
            if failures and len(created) < len(rows):
                for row in rows[len(created):]:
                    if not sql_insert(name, row):
                        break
            errors[name] = failures
            ids[name] = [item.get(pk) for item in created if pk and item.get(pk) is not None]
        pending = later
        if not pending:
            break
    return {"errors": {k: v for k, v in errors.items() if v}, "unseeded": pending, "sql_fallbacks": SQL_FALLBACKS,
            "sql_rejections": SQL_REJECTIONS}


def hot_rows(schema: Schema) -> dict[str, list[dict]]:
    """Rows for the backend's real filters, with sort ties, >100 messages and team scope."""
    chats = []
    for index, chat_id in enumerate(CHAT_IDS):
        chats.append({
            "id": chat_id, "hashed_user_id": HASHED_OTHER if chat_id == OTHER_CHAT else HASHED_USER,
            "hashed_team_id": HASHED_TEAM if chat_id == TEAM_CHAT else None,
            "pinned": index % 2 == 0, "last_edited_overall_timestamp": 1_767_400_000 - (index // 2) * 100,
        })
    messages = [{
        "chat_id": LONG_CHAT, "hashed_user_id": HASHED_USER, "client_message_id": f"client-msg-{i:04d}",
        "created_at": 1_767_400_000 + (i // 10) * 5, "role": "user" if i % 2 else "assistant",
    } for i in range(LONG_CHAT_MESSAGES)]
    messages += [{"chat_id": CHAT_IDS[1], "hashed_user_id": HASHED_USER, "client_message_id": f"other-msg-{i}",
                  "created_at": 1_767_400_100 + i} for i in range(3)]
    embeds = [{"embed_id": f"embed-example-{i}", "hashed_embed_id": sha(f"embed-example-{i}"), "hashed_chat_id": HASHED_CHAT,
               "hashed_user_id": HASHED_USER, "created_at": 1_767_400_000 + (i // 2)} for i in range(5)]
    keys = [{"hashed_embed_id": sha(f"embed-example-{i}"), "key_type": "chat" if i < 3 else "master",
             "hashed_chat_id": HASHED_CHAT if i < 3 else None, "hashed_user_id": HASHED_USER} for i in range(5)]
    return {
        "chats": chats, "messages": messages, "embeds": embeds, "embed_keys": keys,
        "drafts": [{"chat_id": CHAT_IDS[i], "hashed_user_id": HASHED_USER} for i in range(2)],
        "new_chat_suggestions": [{"hashed_user_id": HASHED_USER, "chat_id": CHAT_IDS[i]} for i in range(3)],
        "usage_daily_chat_summaries": [{"user_id_hash": HASHED_USER, "chat_id": CHAT_IDS[0],
                                        "date": f"2026-03-0{i}"} for i in range(1, 4)],
        "usage": [{"user_id_hash": HASHED_USER, "created_at": 1_767_400_000 + i} for i in range(3)],
        "teams": [{"team_id": TEAM_ID, "hashed_team_id": HASHED_TEAM, "status": "active"}],
        "team_memberships": [{"hashed_team_id": HASHED_TEAM, "hashed_user_id": hash_, "status": "active",
                              "role": role} for hash_, role in ((HASHED_USER, "owner"), (HASHED_OTHER, "member"))],
    }


def seed_hot_path(client: httpx.Client, schema: Schema) -> dict:
    """Insert hot-path rows over generated bases, dropping overrides for unknown columns."""
    summary: dict[str, Any] = {"inserted": {}, "errors": []}
    for collection, overrides in hot_rows(schema).items():
        known = schema.column_fields(collection)
        if not known:
            summary["errors"].append(f"{collection}: collection missing")
            continue
        created = 0
        for number, override in enumerate(overrides):
            base = build_row(schema, collection, 0, {}) or {}
            row = {**base, **{k: v for k, v in override.items() if k in known}}
            pk = next((n for n, f in known.items() if f["schema"].get("is_primary_key")), None)
            if pk and pk not in override and known[pk]["type"] == "uuid":
                row[pk] = str(uuid.uuid5(uuid.NAMESPACE_URL, f"https://example.org/hot/{collection}/{number}"))
            done, failures = post(client, collection, [row])
            created += len(done)
            summary["errors"] += failures[:1]
        summary["inserted"][collection] = created
    profile = {"id": USER_ID, "email": "billing-fixture@example.org", "password": "synthetic-fixture-password",
               "vault_key_id": "vault-key-example", "encrypted_credit_balance": "Y2lwaGVydGV4dC1leGFtcGxl"}
    known = schema.column_fields("directus_users")
    _, failures = post(client, "directus_users", [{k: v for k, v in profile.items() if k in known}])
    summary["errors"] += failures
    return summary


def dump_summary(path: str, payload: dict) -> None:
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(payload, handle, indent=2, sort_keys=True)
