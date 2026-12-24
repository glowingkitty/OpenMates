"""Write differential for the items gateway: the same mutation runs against Directus and the gateway.

Each scenario runs twice on identical, tag-separated row sets (tag ``d`` for Directus, ``g`` for the
gateway) so neither side sees the other's rows. Payloads are derived from the live ``/fields`` metadata
of each chat collection. Responses and the rows left behind are compared after normalising what Directus
itself generates at write time (uuids and timestamps), so ids and ``now()`` values may differ while every
other byte, status and error envelope must match.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import time
import uuid
from concurrent.futures import ThreadPoolExecutor

import httpx

WRITE_COLLECTIONS = (
    "chats", "messages", "drafts", "embeds", "embed_keys", "chat_key_wrappers", "new_chat_suggestions",
    "usage", "usage_monthly_api_key_summaries", "usage_monthly_app_summaries", "usage_monthly_chat_summaries",
    "usage_daily_api_key_summaries", "usage_daily_app_summaries", "usage_daily_chat_summaries",
    # Voice area: assistant speech metadata (manifests and segments).
    "assistant_speech_manifests", "assistant_speech_segments",
    # File-processing area: upload records and image enhancement jobs.
    "upload_files", "image_enhance_jobs",
    # Everyday area: the other tables the backend writes (billing and admin stay on Directus).
    "projects", "project_commits", "project_folders", "project_items", "project_settings",
    "project_sources", "chat_message_archive_rollout",
    "storage_region_health", "browser_sessions", "storage_deletion_tombstones",
    "daily_inspiration_pool", "user_chat_preferences", "user_tasks", "web_analytics_daily",
    "session_security_states", "connected_accounts", "workspace_change_sets",
    "workspace_change_entries", "user_task_activity", "server_stats_global_monthly",
    "server_stats_global_daily", "account_contact_emails", "storage_replication_jobs",
    "email_deliveries", "browser_pool", "browser_pool_claims", "account_chat_keys",
    "api_key_devices", "api_keys",
    "connected_account_operation_journal", "encryption_keys", "health_events", "ignored_emails",
    "issues", "live_item_updates", "onboarding_usecases", "pair_session_deadlines",
    "project_key_wrappers",
    "reminders", "team_access_requests", "team_invites",
    "team_key_wrappers", "team_memberships", "teams", "team_usage_events", "usage_period_rollups",
    "user_app_settings_and_memories", "user_passkeys", "user_plan_acceptance_criteria",
    "user_plan_assumptions", "user_plan_check_links", "user_plan_execution_contexts",
    "user_plan_key_wrappers", "user_plan_learnings", "user_plan_reference_patterns",
    "user_plan_revisions", "user_plans", "user_plan_verification_runs", "user_plan_verifications",
    "user_task_execution_contexts", "user_task_key_wrappers", "user_work_dependencies", "webhooks",
    "workspace_change_archives",
    # Daily signup funnel counters and workflow chat deliveries.
    "signup_funnel_daily", "workflow_chat_deliveries", "daily_inspiration_defaults",
    # Migration 0097: the last everyday tables written through Directus REST.
    "account_imports", "browser_runs", "cold_archive_manifests", "cold_archive_parts", "embed_diffs",
    "live_item_snapshots", "team_data_exports", "user_task_archives",
    # Migration 0107: invite codes, newsletters, safety audit log. Its fourth table,
    # newsletter_deliveries, has no schema in this repository (it exists only where it was
    # added by hand, for a manual backfill script), so a fresh Directus cannot be compared.
    "invite_codes", "newsletter_subscribers", "safety_audit_log",
    # Workflow repository and notification outbox item mutations.
    "workflow_assistant_proposals", "workflow_chat_notifications", "workflow_encrypted_blobs", "workflow_input_events",
    "workflow_input_mutations", "workflow_input_sessions", "workflow_runs",
    "workflow_template_projections", "workflow_triggers",
)
_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
_STAMP = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?")
CIPHERTEXT = base64.b64encode(hashlib.sha256(b"ciphertext-fixture").digest() * 4096).decode()


def sample(field: dict, tag: str, index: int = 0):
    """A valid value for one field of ``/fields`` metadata."""
    kind = field["type"]
    if kind == "uuid":
        return str(uuid.uuid4())
    if kind in ("integer", "bigInteger"):
        return 1 + index
    if kind in ("float", "decimal"):
        return 1.5
    if kind == "boolean":
        return False
    if kind in ("timestamp", "dateTime"):
        return "2026-01-02T03:04:05.000Z"
    if kind == "json":
        return {"b": 1, "a": [1, 2]}
    return f"{field['field']}-{tag}-{index}"


def minimal_row(fields: dict[str, dict], tag: str, index: int = 0, **overrides) -> dict:
    """Row with every required (non-null, no default) column filled."""
    row = {}
    for name, field in fields.items():
        schema = field.get("schema") or {}
        if schema.get("is_primary_key") and "uuid" in (field.get("meta") or {}).get("special", []) or []:
            continue
        if schema.get("is_nullable", True) or schema.get("default_value") is not None or schema.get("has_auto_increment"):
            continue
        if (field.get("meta") or {}).get("special") and "date-created" in field["meta"]["special"]:
            continue
        row[name] = sample(field, tag, index)
    row.update(overrides)
    return row


def normalise(text: str, tag: str) -> str:
    """Hide generated uuids/timestamps and the side's tag."""
    return _STAMP.sub("<TS>", _UUID.sub("<UUID>", text.replace(f"-{tag}-", "-<TAG>-")))


def scenarios(collection: str, fields: dict[str, dict], tag: str) -> list[tuple[str, list[tuple[str, str, dict]]]]:
    """Named request sequences ``(method, path, kwargs)``; ``{id}`` is filled from the first created row."""
    base = f"/items/{collection}"
    # Rows these scenarios leave behind stay valid for the global storage reference
    # inventory: an upload record without an object-shaped files_metadata makes it ambiguous.
    valid_defaults = {"files_metadata": {}} if collection == "upload_files" else {}
    row = lambda i=0, **o: minimal_row(fields, tag, i, **{**valid_defaults, **o})  # noqa: E731
    text_field = next((n for n, f in fields.items() if f["type"] == "string" and not (f.get("schema") or {}).get("is_nullable", True)
                       and not (f.get("schema") or {}).get("is_primary_key")), None)
    update = {text_field: f"changed-{tag}"} if text_field else {}
    seq = [
        ("create_without_pk", [("POST", base, {"json": row(), "params": {"fields": "*"}})]),
        ("create_many", [("POST", base, {"json": [row(1), row(2)], "params": {"fields": "*"}})]),
        ("duplicate_pk", [("POST", base, {"json": row(), "params": {"fields": "*"}}), ("POST", base, {"json": "{reuse}"})]),
        ("update_by_id", [("POST", base, {"json": row()}), ("PATCH", base + "/{id}", {"json": update, "params": {"fields": "*"}})]),
        ("update_by_keys", [("POST", base, {"json": row()}), ("PATCH", base, {"json": {"keys": ["{id}"], "data": update}, "params": {"fields": "*"}})]),
        ("update_by_query", [("POST", base, {"json": row()}), ("PATCH", base, {"json": {"query": {"filter": {"id": {"_eq": "{id}"}}}, "data": update}})]),
        ("update_if_version_shape", [("POST", base, {"json": row()}), ("PATCH", base, {"json": {"keys": ["{id}"], "data": update},
                                                                                          "params": {"filter[id][_eq]": "{id}", "limit": 1, "fields": "*"}})]),
        ("update_missing_id", [("PATCH", base + "/00000000-0000-4000-8000-000000000000", {"json": update})]),
        ("delete_by_id", [("POST", base, {"json": row()}), ("DELETE", base + "/{id}", {})]),
        ("delete_by_keys", [("POST", base, {"json": row()}), ("DELETE", base, {"json": ["{id}"]})]),
        ("delete_by_keys_body", [
            ("POST", base, {"json": row()}),
            ("DELETE", base, {"json": {"keys": ["{id}"]}}),
            ("PATCH", base + "/{id}", {"json": update, "params": {"fields": "*"}}),
        ]),
        ("delete_by_query", [("POST", base, {"json": row()}), ("DELETE", base, {"json": {"query": {"filter": {"id": {"_eq": "{id}"}}}}})]),
        ("null_violation", [("POST", base, {"json": row(**{text_field: None})})] if text_field else []),
        ("ciphertext_round_trip", [("POST", base, {"json": row(**{text_field: CIPHERTEXT}), "params": {"fields": "*"}})] if text_field else []),
    ]
    if collection == "workflow_assistant_proposals":
        # The proposal repository never deletes. Its dedicated parity case
        # verifies that the private writer cannot delete a terminal record.
        seq = [scenario for scenario in seq if not scenario[0].startswith("delete_")]
    if collection == "workflow_encrypted_blobs":
        blob = row(ref=f"parity-{tag}-blob", hashed_user_id="a" * 64, kind="workflow_graph",
                   ciphertext=f"vault:v1:{CIPHERTEXT}", checksum="b" * 64,
                   vault_key_ref="parity-workflow-key", key_version="1", created_at=1)
        seq.append(("workflow_ciphertext_and_key_metadata", [
            ("POST", base, {"json": [blob], "params": {"fields": "*"}}),
            ("PATCH", base + "/{id}", {"json": {"expires_at": 2}, "params": {"fields": "*"}}),
        ]))
    if collection == "workflow_chat_notifications":
        notification = row(notification_id=f"parity-{tag}-notification", delivery_id=str(uuid.uuid4()),
                           owner_user_id=str(uuid.uuid4()), workflow_id=str(uuid.uuid4()),
                           run_id=str(uuid.uuid4()), chat_id=str(uuid.uuid4()), message_id=str(uuid.uuid4()))
        seq.append(("workflow_notification_target_states", [
            ("POST", base, {"json": notification, "params": {"fields": "*"}}),
            ("PATCH", base + "/{id}", {"json": {"push_target_states": {"a" * 64: "accepted"},
                                                "push_state": "sent"}, "params": {"fields": "*"}}),
        ]))
    return [item for item in seq if item[1]]


def run_side(client: httpx.Client, steps: list[tuple[str, str, dict]]) -> list[str]:
    """Run one scenario on one service; returns ``status body`` lines."""
    created: str | None = None
    first_body: dict | None = None
    lines = []
    for method, path, kwargs in steps:
        kwargs = json.loads(json.dumps(kwargs).replace("{id}", created or "{id}"))
        if kwargs.get("json") == "{reuse}":
            kwargs["json"] = first_body
        response = client.request(method, path.replace("{id}", created or "{id}"), **kwargs)
        lines.append(f"{response.status_code} {response.text}")
        try:
            data = response.json().get("data")
        except ValueError:
            data = None
        record = data[0] if isinstance(data, list) and data else data
        if method == "POST" and isinstance(record, dict) and "id" in record and created is None:
            created = str(record["id"])
            first_body = {k: v for k, v in kwargs["json"].items()} if isinstance(kwargs.get("json"), dict) else None
            if first_body is not None:
                first_body["id"] = created
    return lines


def step_difference(directus: list[str], gateway: list[str]) -> str | None:
    """Name the first differing step and the JSON path inside it, or None when all steps match."""
    from items_gateway_support import align_database_rejection, align_insert_column_order, first_difference

    left, right = comparable(directus), comparable(gateway)
    if left == right:
        return None
    if len(left) != len(right):
        return f"step count {len(left)} != {len(right)}: {directus!r:.300} != {gateway!r:.300}"
    for index, ((d_status, d_body), (g_status, g_body)) in enumerate(zip(left, right)):
        if d_status != g_status:
            return f"step {index}: status {d_status} != {g_status}: directus={directus[index][:400]} gateway={gateway[index][:400]}"
        if d_status == "500":
            d_body = align_database_rejection(d_body, g_body)
            g_body = align_insert_column_order(d_body, g_body)
        problem = first_difference(d_body, g_body)
        if problem:
            return f"step {index} ({d_status}): {problem}"
    # Every step's status and body matched strictly (after aligning only a database
    # rejection's SQL prefix and Directus' unordered insert column list), so the
    # scenario matches.
    return None


def comparable(lines: list[str]) -> list[tuple[str, object]]:
    """Each response as (status, parsed body); bodies that are not JSON stay text."""
    parsed = []
    for line in lines:
        status, _, body = line.partition(" ")
        try:
            parsed.append((status, json.loads(body) if body else None))
        except ValueError:
            parsed.append((status, body))
    return parsed


def run_write_cases(directus: httpx.Client, gateway: httpx.Client, collections: list[str] | None = None) -> list[dict]:
    """Differential over every routed write collection (chat, voice and file processing); the gateway client must carry the write token."""
    results = []
    for collection in collections or list(WRITE_COLLECTIONS):
        fields = {f["field"]: f for f in directus.get(f"/fields/{collection}").json().get("data", [])}
        if not fields:
            raise RuntimeError(f"No Directus fields found for write parity collection {collection}")
        for name, _ in scenarios(collection, fields, "d"):
            outcomes = {}
            for tag, client in (("d", directus), ("g", gateway)):
                steps = dict(scenarios(collection, fields, tag))[name]
                outcomes[tag] = [normalise(line, tag) for line in run_side(client, steps)]
            # Status and body must match; object key order is not part of the
            # contract (Directus' own re-read order follows Postgres plan order).
            problem = step_difference(outcomes["d"], outcomes["g"])
            results.append({"name": f"write:{collection}:{name}", "group": "write", "ok": problem is None, "difference": problem})
            print(f"{'PASS' if problem is None else 'FAIL'} [write] {collection}:{name}" + (f": {problem}" if problem else ""))
    return results


def write_token_configured() -> bool:
    return bool(os.environ.get("OPENMATES_DATA_ITEMS_WRITE_TOKEN"))


def verify_workflow_blob_switch(directus: httpx.Client, reader: httpx.Client, writer: httpx.Client) -> None:
    """Prove the writers share a row, audit history and an atomic revision check."""
    import psycopg

    collection = "/items/workflow_encrypted_blobs"
    item_id = str(uuid.uuid4())
    item = f"{collection}/{item_id}"
    params = {"fields": "id,ref,hashed_user_id,ciphertext,checksum,vault_key_ref,key_version,expires_at"}
    expected = {
        "id": item_id,
        "ref": f"parity-workflow-{item_id}",
        "hashed_user_id": "a" * 64,
        "ciphertext": f"vault:v1:{CIPHERTEXT}",
        "checksum": "b" * 64,
        "vault_key_ref": "parity-workflow-key",
        "key_version": "1",
        "expires_at": 1,
    }

    def assert_row(client: httpx.Client) -> None:
        response = client.get(item, params=params)
        assert response.status_code == 200 and response.json().get("data") == expected, (
            "Workflow blob bytes, metadata or identity changed"
        )

    response = directus.post(collection, json={**expected, "kind": "workflow_graph", "created_at": 1})
    assert response.status_code == 200, f"Directus fixture create returned {response.status_code}"
    assert_row(reader)
    assert reader.patch(item, json={"expires_at": 2}).status_code == 401
    assert_row(directus)
    response = writer.patch(item, json={"expires_at": 2})
    assert response.status_code == 200, f"Rust fixture update returned {response.status_code}"
    expected["expires_at"] = 2
    assert_row(directus)
    response = directus.patch(item, json={"expires_at": 3})
    assert response.status_code == 200, f"Directus fixture update after rollback returned {response.status_code}"
    expected["expires_at"] = 3
    assert_row(reader)

    expected["expires_at"] = verify_atomic_workflow_blob_claim(writer, item_id, expected["hashed_user_id"])
    assert_row(reader)
    assert_row(directus)
    assert writer.delete(item).status_code == 204
    assert directus.get(item).status_code == 403
    with psycopg.connect(os.environ["OM_PARITY_DATABASE_URL"]) as db:
        history = db.execute(
            """
            SELECT a.action, a."user", r.data, r.delta FROM directus_activity AS a
            LEFT JOIN directus_revisions AS r ON r.activity = a.id
            WHERE a.collection = 'workflow_encrypted_blobs' AND a.item = %s
            ORDER BY a.id
            """,
            (item_id,),
        ).fetchall()
    assert [entry[0] for entry in history] == ["create", "update", "update", "update", "delete"]
    assert history[0][1] and all(entry[1] == history[0][1] for entry in history)
    for entry, expiry in zip(history[1:4], (2, 3, expected["expires_at"]), strict=True):
        stored, delta = entry[2:]
        assert stored["ciphertext"] == expected["ciphertext"] and stored["expires_at"] == expiry
        assert delta == {"expires_at": expiry}
    assert history[-1][2:] == (None, None)


def verify_atomic_workflow_blob_claim(writer: httpx.Client, item_id: str, owner_hash: str) -> int:
    """Make two writes contend on one row, proving stale predicates cannot commit."""
    import psycopg

    def claim(expiry: int) -> list[dict]:
        response = writer.patch("/items/workflow_encrypted_blobs", params={"fields": "expires_at"}, json={
            "query": {"filter": {"id": {"_eq": item_id}, "hashed_user_id": {"_eq": owner_hash},
                                  "expires_at": {"_eq": 3}}, "limit": 1},
            "data": {"expires_at": expiry},
        })
        assert response.status_code == 200
        return response.json()["data"]

    database_url = os.environ["OM_PARITY_DATABASE_URL"]
    with (
        psycopg.connect(database_url, autocommit=True) as db,
        psycopg.connect(database_url, autocommit=True) as observer,
        ThreadPoolExecutor(max_workers=2) as pool,
    ):
        with db.transaction():
            db.execute("SELECT id FROM public.workflow_encrypted_blobs WHERE id = %s FOR UPDATE", (item_id,))
            contenders = [pool.submit(claim, expiry) for expiry in (4, 5)]
            deadline = time.monotonic() + 2.0
            while True:
                waiting = observer.execute(
                    """SELECT count(*) FROM pg_stat_activity
                       WHERE application_name = 'openmates-data-layer'
                         AND wait_event_type = 'Lock' AND position('workflow_encrypted_blobs' in query) > 0"""
                ).fetchone()
                if waiting and waiting[0] == 2:
                    break
                assert time.monotonic() < deadline, "Both workflow writes must reach the locked fixture row"
                time.sleep(0.02)
        winners = [row for result in contenders for row in result.result()]
    assert len(winners) == 1, "Exactly one concurrent workflow mutation may use the same expected revision"
    expiry = winners[0]["expires_at"]
    assert expiry in (4, 5)
    assert claim(6) == [], "A stale expected revision must cause no write"
    return expiry
