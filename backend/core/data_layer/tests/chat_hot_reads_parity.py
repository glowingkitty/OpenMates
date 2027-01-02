"""Compare the Rust chat hot reads with the Directus extensions on one database.

Both services read the same seeded rows: `hot_message_window` / `hot_message_timeline`
(chat-archive-transaction) and the chat-sync routes changes, clock, overview, opened
and recent-modified. Responses must match exactly (unordered SQL results are sorted by
id first), ciphertext digests must match, and the same inputs must be refused.
Scenarios follow chat-sync/test/db_scenarios.mjs plus paging, ties and Team scopes.
Directus rows are created through /items so the sync triggers record the change log.
"""

import asyncio
import base64
import hashlib
import os
import uuid

import httpx

WINDOW_PATH = "/internal/v1/chat-message-window/read"
SYNC_PATH = "/internal/v1/chat-sync-feed/"
MESSAGE_COUNT = 130
# More concurrent reads than the message-window workload has connections (4).
BURST_READS = 24
BASE_TIME = 1_767_398_400
CIPHER_FIELDS = (
    "encrypted_content", "encrypted_title", "encrypted_chat_key", "encrypted_item_json",
    "encrypted_sender_name", "encrypted_category",
)


def sha(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def cipher(label: str) -> str:
    """Synthetic base64 ciphertext, deterministic per label."""
    return base64.b64encode(hashlib.sha256(label.encode()).digest() * 2).decode()


def digests(value, path: str = "$") -> dict[str, str]:
    """SHA-256 of every ciphertext field in a response, keyed by its JSON path.

    Keyed by path, not document order: JSON object key order carries no meaning
    (RFC 8259), while every ciphertext must still sit at the same place with the
    same bytes. List positions stay part of the path, so row order still counts.
    """
    found: dict[str, str] = {}
    if isinstance(value, dict):
        for key, item in value.items():
            if key in CIPHER_FIELDS and isinstance(item, str):
                found[f"{path}.{key}"] = hashlib.sha256(item.encode()).hexdigest()
            else:
                found.update(digests(item, f"{path}.{key}"))
    elif isinstance(value, list):
        for index, item in enumerate(value):
            found.update(digests(item, f"{path}[{index}]"))
    return found


class Harness:
    """Issue each request against both services and compare the exact outcome."""

    def __init__(self, directus: httpx.AsyncClient, data: httpx.AsyncClient, internal: str, tokens: dict):
        self.directus, self.data, self.internal, self.tokens = directus, data, internal, tokens
        self.compared = 0

    async def window(self, operation: str, data: dict, expect: int = 200):
        body = {"operation": operation, "data": data}
        old = await self.directus.post("/chat-archive-transaction", json=body, headers={"X-Internal-Service-Token": self.internal})
        new = await self.data.post(WINDOW_PATH, json=body, headers={"Authorization": f"Bearer {self.tokens['window']}"})
        return self._same(old, new, expect, f"{operation} {data}")

    async def sync(self, name: str, body: dict, expect: int = 200):
        old = await self.directus.post(f"/chat-sync/{name}", json=body, headers={"X-Internal-Service-Token": self.internal})
        new = await self.data.post(SYNC_PATH + name, json=body, headers={"Authorization": f"Bearer {self.tokens['sync']}"})
        return self._same(old, new, expect, f"{name} {body}", ordered=name in {"opened", "recent-modified"})

    def _same(self, old: httpx.Response, new: httpx.Response, expect: int, label: str, ordered: bool = False):
        assert old.status_code == new.status_code == expect, (label, old.status_code, old.text[:300], new.status_code, new.text[:300])
        old_json, new_json = old.json(), new.json()
        if expect == 200:
            old_json, new_json = normalize(old_json, ordered), normalize(new_json, ordered)
        assert old_json == new_json, (label, old_json, new_json)
        assert digests(old_json) == digests(new_json), (label, "ciphertext digests differ")
        self.compared += 1
        return new_json.get("data")


def normalize(payload, ordered: bool = False):
    """Sort the lists whose SQL has no ORDER BY so the comparison is exact otherwise."""
    data = payload.get("data") if isinstance(payload, dict) else None
    if isinstance(data, dict):
        for key, sort_key in (("chats", "id"), ("drafts", "chat_id")):
            if isinstance(data.get(key), list) and not (ordered and key == "chats"):
                data[key] = sorted(data[key], key=lambda row: str(row.get(sort_key)))
        if isinstance(data.get("existing_chat_ids"), list):
            data["existing_chat_ids"] = sorted(data["existing_chat_ids"])
        if isinstance(data.get("saved_items"), list):
            data["saved_items"] = sorted(data["saved_items"], key=lambda row: row["id"])
    return payload


async def seed(admin: httpx.AsyncClient, collection: str, rows: list[dict]) -> None:
    for start in range(0, len(rows), 50):
        response = await admin.post(f"/items/{collection}", json=rows[start:start + 50])
        response.raise_for_status()


def chat_row(chat_id: str, owner: str, title: str, edited: int, **extra) -> dict:
    return {
        "id": chat_id, "hashed_user_id": owner, "encrypted_title": cipher(title),
        "encrypted_chat_key": cipher(f"key-{title}"), "messages_v": 1, "title_v": 1, "metadata_v": 1,
        "last_edited_overall_timestamp": edited, "created_at": edited - 10, "updated_at": edited,
        "pinned": False, **extra,
    }


async def verify_windows(h: Harness, admin: httpx.AsyncClient, chat: str, other_chat: str) -> None:
    messages = []
    for index in range(MESSAGE_COUNT):
        legacy = index == 7
        messages.append({
            "id": str(uuid.UUID(int=0xBBBB0000 + index)),
            "client_message_id": "" if legacy else f"m-{index:04d}",
            "chat_id": chat, "hashed_user_id": sha("owner-a"), "role": "user" if index % 2 == 0 else "assistant",
            "encrypted_content": cipher(f"message-{index}"), "encrypted_sender_name": cipher(f"sender-{index}"),
            # Pairs share a timestamp so the client-id tie-break decides the order.
            "created_at": BASE_TIME + index // 2, "has_thinking": index % 9 == 0, "queue_revision": index,
            "user_message_id": f"m-{index - 1:04d}" if index % 2 else None,
        })
    await seed(admin, "messages", messages)
    await seed(admin, "messages", [{**messages[0], "id": str(uuid.UUID(int=0xCCCC0001)), "client_message_id": "z-other",
                                    "chat_id": other_chat, "encrypted_content": cipher("other chat")}])
    for operation, maximum in (("hot_message_window", 101), ("hot_message_timeline", 201)):
        for limit in (1, 30, maximum):
            data = await h.window(operation, {"chat_id": chat, "direction": "latest", "limit": limit})
            assert len(data["messages"]) == min(limit, MESSAGE_COUNT)
        # Page backwards through every tie with (timestamp, client id) cursors.
        seen, cursor = [], None
        while True:
            request = {"chat_id": chat, "direction": "latest" if cursor is None else "before", "limit": 17}
            if cursor:
                request.update(cursor_timestamp=cursor[0], cursor_message_id=cursor[1])
            page = (await h.window(operation, request))["messages"]
            seen.extend(row["id"] for row in page)
            if len(page) < 17:
                break
            cursor = (page[-1]["created_at"], page[-1]["client_message_id"] or page[-1]["id"])
        assert len(seen) == len(set(seen)) == MESSAGE_COUNT
        forward = await h.window(operation, {"chat_id": chat, "direction": "after", "limit": 40,
                                             "cursor_timestamp": BASE_TIME + 10, "cursor_message_id": "m-0020"})
        assert forward["messages"] and all(row["created_at"] >= BASE_TIME + 10 for row in forward["messages"])
        await h.window(operation, {"chat_id": chat, "direction": "after", "limit": 5, "cursor_timestamp": BASE_TIME + 3})
        await h.window(operation, {"chat_id": chat, "direction": "before", "limit": 5, "cursor_timestamp": BASE_TIME + 3})
        await h.window(operation, {"chat_id": chat, "direction": "before", "limit": 50,
                                   "cursor_timestamp": BASE_TIME + 60, "lower_bound_timestamp": BASE_TIME + 30})
        await h.window(operation, {"chat_id": chat, "direction": "latest", "limit": 5, "cursor_message_id": None})
        for invalid in (
            {"chat_id": chat, "direction": "latest", "limit": maximum + 1},
            {"chat_id": chat, "direction": "latest", "limit": 0},
            {"chat_id": chat, "direction": "latest", "limit": 5, "cursor_timestamp": 1},
            {"chat_id": chat, "direction": "before", "limit": 5},
            {"chat_id": chat, "direction": "around", "limit": 5},
            {"chat_id": chat, "direction": "latest", "limit": 5, "fields": ["id"]},
            {"chat_id": chat, "direction": "before", "limit": 5, "cursor_timestamp": 1.5},
        ):
            await h.window(operation, invalid, expect=400)
        await h.window(operation, {"chat_id": str(uuid.uuid4()), "direction": "latest", "limit": 5}, expect=404)
        await h.window(operation, {"chat_id": "", "direction": "latest", "limit": 5}, expect=400)
    first = await h.window("hot_message_window", {"chat_id": other_chat, "direction": "latest", "limit": 5})
    assert [row["chat_id"] for row in first["messages"]] == [other_chat]
    bad = await h.data.post(WINDOW_PATH, json={"operation": "hot_message_window", "data": {}},
                            headers={"Authorization": "Bearer " + "0" * 64})
    assert bad.status_code == 401


async def verify_sync(h: Harness, admin: httpx.AsyncClient, user_id: str) -> dict:
    user, team = sha(user_id), sha("team-" + user_id)
    personal = {"scope": f"personal:{user}", "user_scope": f"user:{user}"}
    team_scope = {"scope": f"team:{team}", "user_scope": f"user:{user}"}
    cold = (await h.sync("clock", personal))["cursor"]
    team_cold = (await h.sync("clock", team_scope))["cursor"]
    chats = [str(uuid.uuid4()) for _ in range(8)]
    rows = [chat_row(chat, user, f"chat-{index}", 100 + index // 2) for index, chat in enumerate(chats)]
    rows[5]["storage_state"] = "deleting"
    team_visible, team_direct_in, team_direct_out = (str(uuid.uuid4()) for _ in range(3))
    rows += [
        {**chat_row(team_visible, None, "team", 300), "hashed_team_id": team, "chat_visibility": "team"},
        {**chat_row(team_direct_in, None, "direct in", 301), "hashed_team_id": team, "chat_visibility": "direct",
         "participant_user_hashes": [user], "participant_key_envelopes": {user: cipher("envelope")}},
        {**chat_row(team_direct_out, None, "direct out", 302), "hashed_team_id": team, "chat_visibility": "direct",
         "participant_user_hashes": [sha("someone-else")], "participant_key_envelopes": {sha("someone-else"): cipher("x")}},
        chat_row(str(uuid.uuid4()), sha("owner-b"), "foreign owner", 400),
    ]
    await seed(admin, "chats", rows)
    await seed(admin, "drafts", [
        {"id": str(uuid.uuid4()), "chat_id": chats[1], "hashed_user_id": user, "encrypted_content": cipher("draft-1"), "version": 3},
        {"id": str(uuid.uuid4()), "chat_id": chats[2], "hashed_user_id": user, "encrypted_content": cipher("draft-2"), "version": 1},
        {"id": str(uuid.uuid4()), "chat_id": chats[2], "hashed_user_id": sha("owner-b"), "encrypted_content": cipher("foreign"), "version": 9},
    ])
    wrappers = [{"id": str(uuid.UUID(int=0xDDDD0000 + index)), "hashed_chat_id": sha(chats[2]), "hashed_user_id": user,
                 "key_type": "master", "encrypted_chat_key": cipher(f"wrapper-{index}"), "wrapper_version": index}
                for index in range(24)]
    wrappers.append({**wrappers[0], "id": str(uuid.uuid4()), "hashed_user_id": sha("owner-b")})
    wrappers.append({"id": str(uuid.uuid4()), "hashed_chat_id": sha(team_visible), "hashed_team_id": team,
                     "key_type": "team", "team_key_epoch": 1, "encrypted_chat_key": cipher("team wrapper")})
    await seed(admin, "chat_key_wrappers", wrappers)
    await seed(admin, "user_app_settings_and_memories", [
        {"id": str(uuid.uuid4()), "hashed_user_id": user, "app_id": app, "item_type": kind, "item_key": f"k{index}",
         "encrypted_item_json": cipher(f"item-{index}"), "updated_at": index // 2}
        for index, (app, kind) in enumerate([("events", "saved_events"), ("travel", "saved_stays"),
                                             ("health", "appointments"), ("events", "other"), ("home", "saved_listings")])
    ])
    for chat in (chats[0], chats[3]):
        (await admin.patch(f"/users/{user_id}", json={"last_opened": f"/chat/{chat}"})).raise_for_status()
    # Page the personal feed from the cold cursor, then the Team feed.
    for scope, start, label in ((personal, cold, "personal"), (team_scope, team_cold, "team")):
        cursor, pages = start, 0
        while pages < 30:
            page = await h.sync("changes", {**scope, "cursor": cursor, "limit": 4})
            pages += 1
            assert page["reset"] is False
            if not page["has_more"]:
                break
            cursor = page["next_cursor"]
        assert pages > 1 or label == "team", "paging must span several pages"
        await h.sync("changes", {**scope, "cursor": cursor, "limit": 500})
        await h.sync("changes", {**scope, "cursor": cold, "limit": 1000})
        await h.sync("changes", {**scope, "cursor": start})
    final = (await h.sync("changes", {**personal, "cursor": cold, "limit": 200}))
    assert final["wrappers"] and final["drafts"] and final["saved_items"] is not None
    # Stale, foreign and malformed cursors reset on both sides.
    scope_part, user_part = cold.split("|")
    foreign = f"{uuid.uuid4()}:0|{user_part}"
    for cursor in (foreign, f"{scope_part.split(':')[0]}:999999999|{user_part}", "garbage", scope_part, None, f"{scope_part}|{user_part}|x"):
        reset = await h.sync("changes", {**personal, "cursor": cursor})
        assert reset["reset"] is True and reset["changes"] == []
    # Move one chat to the Team, delete another, and replay from a caught-up cursor.
    caught_up = (await h.sync("changes", {**personal, "cursor": cold, "limit": 200}))["next_cursor"]
    (await admin.patch(f"/items/chats/{chats[4]}", json={"hashed_team_id": team})).raise_for_status()
    (await admin.delete(f"/items/chats/{chats[0]}")).raise_for_status()
    after = await h.sync("changes", {**personal, "cursor": caught_up, "limit": 50})
    assert all(row["id"] != chats[4] for row in after["chats"])
    await h.sync("changes", {**team_scope, "cursor": team_cold, "limit": 50})
    for body in (personal, team_scope):
        await h.sync("opened", body)
        await h.sync("overview", {**body, "last_opened_chat_id": chats[3]})
        await h.sync("overview", {**body, "last_opened_chat_id": chats[3].upper()})
        await h.sync("overview", {**body, "last_opened_chat_id": "not-a-uuid"})
        await h.sync("overview", body)
        total, offset = None, 0
        while True:
            page = await h.sync("recent-modified", {**body, "limit": 3, "offset": offset})
            total = page["total_count"]
            offset += 3
            if offset >= total:
                break
    opened = await h.sync("opened", personal)
    assert [row["id"] for row in opened["chats"]][:1] == [chats[3]]
    return {"personal": personal, "team": team_scope, "team_visible": team_visible}


async def verify_burst(h: Harness, chat: str) -> None:
    """A burst above the pool size queues like Directus does; no read is refused with 503."""
    body = {"operation": "hot_message_window", "data": {"chat_id": chat, "direction": "latest", "limit": 101}}
    headers = {"Authorization": f"Bearer {h.tokens['window']}"}
    responses = await asyncio.gather(*(h.data.post(WINDOW_PATH, json=body, headers=headers) for _ in range(BURST_READS)))
    assert [r.status_code for r in responses] == [200] * BURST_READS, [r.text[:200] for r in responses if r.status_code != 200]
    first = responses[0].json()
    assert all(r.json() == first for r in responses), "burst reads returned different pages"
    h.compared += 1


async def verify_message_deletions(h: Harness, admin: httpx.AsyncClient, scopes: dict) -> None:
    """Both paths name the same deleted messages, in pages, and only the caller's own."""
    personal, team = scopes["personal"], scopes["team"]
    owner, other = personal["scope"].split(":")[1], sha("owner-b")
    chat, foreign_chat = str(uuid.uuid4()), str(uuid.uuid4())

    def entry(index: int, **extra) -> dict:
        return {"id": str(uuid.uuid4()), "hashed_user_id": owner, "chat_id": chat, "scope": "message",
                "hashed_message_id": sha(f"deleted-{index}"), "fenced_at": f"2026-01-0{1 + index // 3}T10:00:00", **extra}

    await seed(admin, "chat_recovery_chat_deletion_fences", [
        *(entry(index) for index in range(7)),
        entry(7, hashed_user_id=other, chat_id=foreign_chat),
        entry(8, scope="chat", hashed_message_id=None),
        entry(9, hashed_team_id=team["scope"].split(":")[1]),
    ])
    seen, cursor, pages = [], None, 0
    while pages < 10:
        page = await h.sync("message-deletions", {**personal, "cursor": cursor, "limit": 3})
        seen += page["deletions"]
        cursor, pages = page["next_cursor"], pages + 1
        if not page["has_more"]:
            break
    assert pages == 3
    assert sorted(row["hashed_message_id"] for row in seen) == sorted(sha(f"deleted-{index}") for index in range(7))
    assert all(set(row) == {"chat_id", "hashed_message_id"} and row["chat_id"] == chat for row in seen)
    # The caught-up cursor stays a little behind, so a late commit is read again.
    again = await h.sync("message-deletions", {**personal, "cursor": cursor, "limit": 200})
    assert [row["hashed_message_id"] for row in again["deletions"]] == [sha("deleted-6")]
    for bad in ("garbage", "12:x", "-1:" + chat, 5):
        full = await h.sync("message-deletions", {**personal, "cursor": bad, "limit": 200})
        assert len(full["deletions"]) == 7
    second = await h.sync("message-deletions", {"scope": f"personal:{other}", "user_scope": f"user:{other}", "limit": 200})
    assert [row["chat_id"] for row in second["deletions"]] == [foreign_chat]
    assert (await h.sync("message-deletions", {**team, "limit": 200}))["deletions"] == []


async def verify_refusals(h: Harness, scopes: dict) -> None:
    personal, team = scopes["personal"], scopes["team"]
    foreign_user = {"scope": personal["scope"], "user_scope": "user:" + sha("someone-else")}
    for name in ("changes", "clock", "overview", "opened", "recent-modified", "message-deletions"):
        body = {"limit": 5, "offset": 0}
        for bad in ({}, {"scope": "personal:xyz", "user_scope": personal["user_scope"]}, foreign_user,
                    {"scope": "other:" + sha("a"), "user_scope": personal["user_scope"]},
                    {"scope": personal["scope"].upper(), "user_scope": personal["user_scope"]}):
            await h.sync(name, {**bad, **body}, expect=400)
        denied = await h.data.post(SYNC_PATH + name, json={**personal, **body}, headers={"Authorization": "Bearer " + "0" * 64})
        assert denied.status_code == 401
        denied = await h.directus.post(f"/chat-sync/{name}", json={**personal, **body}, headers={"X-Internal-Service-Token": "wrong"})
        assert denied.status_code == 401
    for bad in ({"limit": 0, "offset": 0}, {"limit": 101, "offset": 0}, {"limit": 5, "offset": -1}, {"limit": 5}, {"limit": "5", "offset": 0}):
        await h.sync("recent-modified", {**team, **bad}, expect=400)


async def verify_chat_hot_reads(directus_url: str, internal_token: str, data_url: str, tokens: dict,
                                admin_token: str | None = None) -> int:
    """Seed realistic chats and prove the Rust reads match the Directus extensions.

    `tokens` holds the 64-hex workload tokens as {"window": ..., "sync": ...}. Rows are
    created through the Directus items API with `admin_token` (default OM_PARITY_DIRECTUS_TOKEN).
    Returns the number of exactly compared response pairs.
    """
    admin_token = admin_token or os.environ["OM_PARITY_DIRECTUS_TOKEN"]
    user_id = str(uuid.uuid4())
    async with httpx.AsyncClient(base_url=directus_url, timeout=30, trust_env=False) as directus, \
            httpx.AsyncClient(base_url=data_url, timeout=30, trust_env=False) as data, \
            httpx.AsyncClient(base_url=directus_url, timeout=60, trust_env=False,
                              headers={"Authorization": f"Bearer {admin_token}"}) as admin:
        (await admin.post("/users", json={"id": user_id, "email": f"{user_id}@example.org",
                                          "password": uuid.uuid4().hex, "last_opened": "/chat/new"})).raise_for_status()
        h = Harness(directus, data, internal_token, tokens)
        chat, other = str(uuid.uuid4()), str(uuid.uuid4())
        await seed(admin, "chats", [chat_row(chat, sha("owner-a"), "window chat", 50),
                                    chat_row(other, sha("owner-c"), "other window chat", 51)])
        await verify_windows(h, admin, chat, other)
        await verify_burst(h, chat)
        scopes = await verify_sync(h, admin, user_id)
        await verify_message_deletions(h, admin, scopes)
        await verify_refusals(h, scopes)
        return h.compared
