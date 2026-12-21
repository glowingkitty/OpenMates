"""Request shapes for the items gateway differential, taken from the backend's real queries.

Each hot-path case mirrors a DirectusService call site (module and method named in
``note``). Field lists come from the adapters' own constants via ``source_constant``.
"""

from __future__ import annotations

from items_gateway_seed import (
    CHAT_IDS, HASHED_CHAT, HASHED_OTHER, HASHED_TEAM, HASHED_USER, LONG_CHAT, OTHER_CHAT,
    TEAM_CHAT, USER_ID, sha,
)
from items_gateway_support import Case, source_constant


def constant(module: str, name: str, default: str = "*") -> str:
    """Adapter field list, or ``*`` when the constant cannot be evaluated statically."""
    try:
        return source_constant(module, name)
    except (KeyError, SyntaxError):
        return default


def hot_path_cases() -> list[Case]:
    embed_fields = constant("embed_methods", "EMBED_ALL_FIELDS")
    key_fields = constant("embed_methods", "EMBED_KEY_ALL_FIELDS")
    message_fields = constant("chat_methods", "MESSAGE_ALL_FIELDS")
    warm_fields = constant("chat_methods", "CORE_CHAT_FIELDS_FOR_WARMING")
    draft_fields = constant("chat_methods", "DRAFT_FIELDS_FOR_WARMING")
    meta = constant("chat_methods", "CHAT_METADATA_FIELDS")
    metadata_sets = [
        meta, meta.replace(",title_is_manual", ""),
        constant("chat_methods", "CHAT_METADATA_FIELDS_WITHOUT_METADATA_VERSION"),
        constant("chat_methods", "CHAT_METADATA_FIELDS_WITHOUT_OPTIONAL_SHARE_FLAGS"),
        constant("chat_methods", "CHAT_METADATA_FIELDS_WITHOUT_METADATA_VERSION_OR_OPTIONAL_SHARE_FLAGS"),
        constant("chat_methods", "CHAT_METADATA_FIELDS_FALLBACK"),
    ]
    hashed_embeds = [sha(f"embed-example-{i}") for i in range(5)]
    cases: list[Case] = []

    def add(name: str, path: str, params: dict | None = None, **kwargs) -> None:
        cases.append(Case(name, "hot_path", path, params, hot=True, **kwargs))

    # embed_methods.py
    add("embed_by_id", "/items/embeds", {"filter[embed_id][_eq]": "embed-example-1", "fields": embed_fields, "limit": 1}, note="get_embed_by_id")
    add("embed_window_first", "/items/embeds", {"filter": {"hashed_chat_id": {"_eq": HASHED_CHAT}}, "fields": embed_fields,
                                               "sort": ["-created_at", "-id"], "limit": 31}, note="get_embed_window_by_hashed_chat_id")
    add("embed_by_hashed_chat_in", "/items/embeds", {"filter[hashed_chat_id][_in]": HASHED_CHAT, "fields": embed_fields, "limit": 100})
    add("embed_by_hashed_embed_in", "/items/embeds", {"filter[hashed_embed_id][_in]": ",".join(hashed_embeds), "fields": embed_fields, "limit": -1})
    add("embed_keys_chat_scope", "/items/embed_keys", {"filter[hashed_chat_id][_eq]": HASHED_CHAT, "filter[key_type][_eq]": "chat",
                                                         "fields": key_fields, "limit": -1}, note="get_embed_keys_by_hashed_chat_id")
    add("embed_keys_master_in", "/items/embed_keys", {"filter[hashed_embed_id][_in]": ",".join(hashed_embeds),
                                                       "filter[key_type][_eq]": "master", "fields": key_fields, "limit": -1})
    add("embed_keys_window_or_in", "/items/embed_keys", {"filter": {
        "hashed_embed_id": {"_in": hashed_embeds},
        "_or": [{"key_type": {"_eq": "chat"}, "hashed_chat_id": {"_eq": HASHED_CHAT}},
                {"key_type": {"_eq": "master"}, "hashed_user_id": {"_eq": HASHED_USER}}]},
        "fields": key_fields, "sort": ["id"], "limit": 51}, note="embed key window")
    add("embed_keys_master_only", "/items/embed_keys", {"filter": {"hashed_embed_id": {"_in": hashed_embeds}, "key_type": {"_eq": "master"},
                                                                   "hashed_user_id": {"_eq": HASHED_USER}}, "fields": key_fields, "limit": 50})
    # chat_methods.py
    for index, fields in enumerate(metadata_sets):
        add(f"chat_metadata_fieldset_{index}", "/items/chats", {"filter[id][_eq]": LONG_CHAT, "fields": fields, "limit": 1}, note="get_chat_metadata")
    add("chats_metadata_batch_in", "/items/chats", {"filter[id][_in]": ",".join(CHAT_IDS), "fields": meta, "limit": len(CHAT_IDS)})
    add("chat_access_fields", "/items/chats", {"filter[id][_eq]": TEAM_CHAT, "fields": constant("chat_methods", "CHAT_ACCESS_FIELDS"), "limit": 1})
    add("user_chats_metadata", "/items/chats", {"filter[hashed_user_id][_eq]": HASHED_USER, "filter[hashed_team_id][_null]": True,
                                                  "fields": meta, "limit": 100, "offset": 0, "sort": "-last_edited_overall_timestamp"})
    add("user_chats_metadata_offset", "/items/chats", {"filter[hashed_user_id][_eq]": HASHED_USER, "filter[hashed_team_id][_null]": True,
                                                         "fields": meta, "limit": 2, "offset": 2, "sort": "-last_edited_overall_timestamp"})
    add("team_chats_metadata", "/items/chats", {"filter[hashed_team_id][_eq]": HASHED_TEAM, "fields": meta, "limit": -1, "offset": 0,
                                                  "sort": "-last_edited_overall_timestamp"})
    add("warming_chats_pinned_sort", "/items/chats", {"filter[hashed_user_id][_eq]": HASHED_USER, "filter[hashed_team_id][_null]": True,
                                                        "fields": warm_fields, "sort": "-pinned,-last_edited_overall_timestamp", "limit": 1000, "offset": 0})
    add("warming_chats_pinned_sort_offset", "/items/chats", {"filter[hashed_user_id][_eq]": HASHED_USER, "filter[hashed_team_id][_null]": True,
                                                               "fields": warm_fields, "sort": "-pinned,-last_edited_overall_timestamp", "limit": 2, "offset": 2})
    add("warming_team_chats", "/items/chats", {"filter[hashed_team_id][_eq]": HASHED_TEAM, "fields": warm_fields,
                                                 "sort": "-pinned,-last_edited_overall_timestamp", "limit": -1, "offset": 0})
    add("user_chat_count_aggregate", "/items/chats", {"aggregate[count]": "*", "filter[hashed_user_id][_eq]": HASHED_USER,
                                                       "filter[hashed_team_id][_null]": True}, note="get_user_chat_count")
    add("team_chat_count_aggregate", "/items/chats", {"aggregate[count]": "*", "filter[hashed_team_id][_eq]": HASHED_TEAM})
    add("chat_hierarchy_limit_minus_one", "/items/chats", {"fields": "id,parent_id,is_sub_chat,hashed_team_id,chat_visibility,participant_user_hashes,participant_key_envelopes,encrypted_chat_key",
                                                              "limit": -1})
    add("message_exists_by_client_id", "/items/messages", {"filter": {"client_message_id": {"_eq": "client-msg-0003"}}, "limit": 1})
    add("message_exists_in_chat", "/items/messages", {"filter[chat_id][_eq]": LONG_CHAT, "fields": "id", "limit": 1})
    add("message_count_aggregate", "/items/messages", {"filter[chat_id][_eq]": LONG_CHAT, "aggregate[count]": "*"}, note="get_message_count_for_chat")
    add("messages_default_limit_over_100", "/items/messages", {"filter[chat_id][_eq]": LONG_CHAT, "fields": "id,client_message_id"})
    add("messages_all_limit_minus_one", "/items/messages", {"filter[chat_id][_in]": ",".join(CHAT_IDS[:2]), "fields": message_fields,
                                                              "sort": "created_at", "limit": -1})
    add("messages_cursor_before_ts", "/items/messages", {"filter": {"chat_id": {"_eq": LONG_CHAT}, "created_at": {"_lte": 1_767_400_020}},
                                                           "fields": message_fields, "sort": ["-created_at", "-client_message_id", "-id"], "limit": 25})
    add("messages_cursor_or_ties", "/items/messages", {"filter": {"chat_id": {"_eq": LONG_CHAT}, "_or": [
        {"created_at": {"_lt": 1_767_400_020}},
        {"created_at": {"_eq": 1_767_400_020}, "client_message_id": {"_lt": "client-msg-0025"}},
        {"created_at": {"_eq": 1_767_400_020}, "client_message_id": {"_null": True}, "id": {"_lt": "00000000-0000-4000-8000-000000000000"}}]},
        "fields": message_fields, "sort": ["-created_at", "-client_message_id", "-id"], "limit": 20}, note="old-message expansion cursor")
    add("messages_sort_ties_page2", "/items/messages", {"filter[chat_id][_eq]": LONG_CHAT, "sort": "created_at", "limit": 20, "page": 2, "fields": "id,created_at"})
    add("drafts_for_user", "/items/drafts", {"filter[hashed_user_id][_eq]": HASHED_USER, "fields": draft_fields, "limit": -1})
    add("draft_for_chat", "/items/drafts", {"filter[chat_id][_eq]": CHAT_IDS[0], "filter[hashed_user_id][_eq]": HASHED_USER, "fields": draft_fields, "limit": 1})
    add("new_chat_suggestions", "/items/new_chat_suggestions", {"filter[hashed_user_id][_eq]": HASHED_USER,
                                                                  "fields": "id,chat_id,encrypted_suggestion,created_at", "limit": 50})
    # usage.py
    add("usage_daily_chat_summaries", "/items/usage_daily_chat_summaries", {"filter": {"user_id_hash": {"_eq": HASHED_USER},
        "date": {"_in": ["2026-03-01", "2026-03-02", "2026-03-03"]}},
        "fields": "id,user_id_hash,chat_id,date,total_credits,entry_count,updated_at", "sort": ["-date"], "limit": -1})
    add("usage_entries_star", "/items/usage", {"filter": {"user_id_hash": {"_eq": HASHED_USER}}, "fields": "*", "limit": 100, "sort": ["-created_at"]})
    add("usage_entries_offset", "/items/usage", {"filter": {"user_id_hash": {"_eq": HASHED_USER}}, "fields": "*", "limit": 2, "offset": 1, "sort": ["-created_at"]})
    # billing_service.py
    add("billing_profile_directus_users", "/users", {"filter[id][_eq]": USER_ID, "fields": "id,vault_key_id,encrypted_credit_balance", "limit": 1})
    add("billing_profile_by_id", f"/users/{USER_ID}", {"fields": "id,vault_key_id,encrypted_credit_balance"})
    # team_methods.py require_team_role
    add("team_memberships_for_user", "/items/team_memberships", {"filter[hashed_user_id][_eq]": HASHED_USER, "filter[status][_eq]": "active",
                                                                  "fields": "hashed_team_id,role,status", "limit": -1})
    add("teams_by_hashed_in", "/items/teams", {"filter[hashed_team_id][_in]": HASHED_TEAM, "filter[status][_eq]": "active", "fields": "*", "limit": -1})
    add("team_wrappers", "/items/team_memberships", {"filter[hashed_team_id][_in]": HASHED_TEAM, "filter[hashed_user_id][_eq]": HASHED_USER,
                                                       "filter[status][_eq]": "active", "fields": "hashed_team_id,hashed_user_id,status", "limit": -1})
    return cases


def edge_cases() -> list[Case]:
    chat_params = {"fields": "id,hashed_user_id,pinned,last_edited_overall_timestamp"}
    c = lambda name, path, params=None, **kw: Case(name, "edge", path, params, **kw)  # noqa: E731
    missing = "99999999-0000-4000-8000-000000000000"
    long_in = ",".join(sha(str(i)) for i in range(3000))
    return [
        c("item_by_id", f"/items/chats/{LONG_CHAT}", chat_params),
        c("item_by_id_missing", f"/items/chats/{missing}", chat_params),
        c("item_by_id_no_fields", f"/items/chats/{LONG_CHAT}"),
        # A malformed uuid key: Directus answers FORBIDDEN (seen in the dev replay).
        c("item_by_malformed_id", "/items/chats/not-a-uuid", chat_params),
        c("user_by_malformed_id", "/users/not-a-uuid", {"fields": "id"}),
        c("unknown_field_in_fields", "/items/chats", {"fields": "id,no_such_field", "limit": 1}),
        c("unknown_field_in_filter", "/items/chats", {"filter[no_such_field][_eq]": "x"}),
        c("unknown_field_in_sort", "/items/chats", {"sort": "no_such_field"}),
        c("unknown_collection", "/items/no_such_collection", {"limit": 1}),
        c("empty_in", "/items/chats", {"filter[id][_in]": "", "fields": "id"}),
        c("empty_in_json", "/items/chats", {"filter": {"id": {"_in": []}}, "fields": "id"}),
        c("eq_null", "/items/chats", {"filter": {"hashed_team_id": {"_eq": None}}, "fields": "id", "sort": "id"}),
        c("null_true", "/items/chats", {"filter[hashed_team_id][_null]": "true", "fields": "id", "sort": "id"}),
        c("null_false", "/items/chats", {"filter[hashed_team_id][_null]": "false", "fields": "id", "sort": "id"}),
        c("nnull", "/items/chats", {"filter[hashed_team_id][_nnull]": True, "fields": "id", "sort": "id"}),
        c("limit_minus_one", "/items/messages", {"limit": -1, "fields": "id", "sort": "id"}),
        c("default_limit_100_over_100_rows", "/items/messages", {"fields": "id", "sort": "id"}),
        c("limit_zero", "/items/messages", {"limit": 0, "fields": "id"}),
        c("sort_ties_with_secondary", "/items/chats", {"sort": "-last_edited_overall_timestamp,id", "fields": "id,last_edited_overall_timestamp"}),
        c("sort_desc_multi_list", "/items/messages", {"sort": ["-created_at", "id"], "limit": 15, "fields": "id,created_at"}),
        c("page_two", "/items/messages", {"limit": 50, "page": 2, "sort": "id", "fields": "id"}),
        c("offset_beyond_end", "/items/chats", {"offset": 100000, "fields": "id"}),
        c("meta_total_filter_count", "/items/messages", {"meta": "total_count,filter_count", "filter[chat_id][_eq]": LONG_CHAT, "limit": 2, "fields": "id", "sort": "id"}),
        c("meta_star", "/items/chats", {"meta": "*", "limit": 1, "fields": "id", "sort": "id"}),
        c("aggregate_count_star", "/items/messages", {"aggregate[count]": "*"}),
        c("aggregate_count_field", "/items/messages", {"aggregate[count]": "client_message_id", "filter[chat_id][_eq]": LONG_CHAT}),
        c("aggregate_sum", "/items/messages", {"aggregate[sum]": "created_at", "filter[chat_id][_eq]": LONG_CHAT}),
        c("aggregate_group_by", "/items/messages", {"aggregate[count]": "*", "groupBy[]": "chat_id", "sort": "chat_id"}),
        c("bracket_filter_nested_and_or", "/items/chats", {"filter[_and][0][hashed_user_id][_eq]": HASHED_USER,
                                                              "filter[_and][1][_or][0][pinned][_eq]": "true",
                                                              "filter[_and][1][_or][1][hashed_team_id][_null]": "true",
                                                              "fields": "id", "sort": "id"}),
        c("filter_json_neq_contains", "/items/chats", {"filter": {"_and": [{"hashed_user_id": {"_neq": HASHED_OTHER}},
                                                                            {"id": {"_nin": [OTHER_CHAT]}}]}, "fields": "id", "sort": "id"}),
        c("filter_json_gt_lte_between", "/items/messages", {"filter": {"created_at": {"_between": [1_767_400_000, 1_767_400_020]}},
                                                              "fields": "id", "sort": "id", "limit": 10}),
        c("filter_contains_starts", "/items/messages", {"filter": {"client_message_id": {"_starts_with": "client-msg-00"}}, "fields": "id", "sort": "id", "limit": 5}),
        c("fields_star", "/items/chats", {"fields": "*", "limit": 2, "sort": "id"}),
        c("search_body", "/items/chats", method="SEARCH", body={"query": {
            "filter": {"hashed_user_id": {"_eq": HASHED_USER}}, "fields": ["id", "pinned"], "sort": ["-pinned", "id"], "limit": 3}}),
        c("search_body_aggregate", "/items/messages", method="SEARCH", body={"query": {
            "aggregate": {"count": "*"}, "filter": {"chat_id": {"_eq": LONG_CHAT}}}}),
        c("search_too_long_for_url", "/items/embeds", method="SEARCH", body={"query": {
            "filter": {"hashed_embed_id": {"_in": long_in.split(",")}}, "fields": ["id", "embed_id"], "limit": 100}}),
        c("users_list", "/users", {"fields": "id,email", "sort": "email", "limit": 5}),
        c("users_missing", f"/users/{missing}", {"fields": "id"}),
        c("users_filter_aggregate", "/users", {"aggregate[count]": "*"}),
        Case("private_audit_identity", "edge", "/items/openmates_data_audit_identity", status_only=True, expect_gateway_status=403),
        Case("auth_wrong_token", "edge", "/items/chats", {"limit": 1, "fields": "id"}, token="invalid", status_only=True, expect_gateway_status=401),
        Case("auth_empty_token", "edge", "/items/chats", {"limit": 1}, token="", status_only=True, expect_gateway_status=401),
    ]
