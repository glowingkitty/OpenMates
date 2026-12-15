"""Per-turn CPU work on the worker's event loop is built once and reused.

The loop stall watch showed two blocks on every warm Project edit: skill
mention patterns recompiled each turn (~200 ms) and a new TLS context for each
Jev check (~100 ms). Both are now built once per process; the matches and the
TLS settings stay the same.
"""
# contract-test-file: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline

import ssl

import httpx

from backend.apps.ai.processing import skill_mention_patterns
from backend.apps.ai.processing.preprocessor import _resolve_explicit_skill_mentions_from_latest_user_text
from backend.shared.python_utils.http_tls import default_tls_context


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
def test_skill_mention_patterns_are_compiled_once_and_match_as_before() -> None:
    first = skill_mention_patterns.skill_alias_pattern("events.search")
    assert skill_mention_patterns.skill_alias_pattern("events.search") is first
    assert first.search("please use Events.Search now")
    assert not first.search("use my-events.search-tool")
    named = skill_mention_patterns.named_skill_pattern(r"web\s+search")
    assert skill_mention_patterns.named_skill_pattern(r"web\s+search") is named
    assert named.search("use the Web  Search skill")


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
def test_explicit_skill_mentions_resolve_the_same_on_repeated_turns() -> None:
    history = [{"role": "user", "content": "Please use events.search for Berlin"}]
    skills = ["events.search", "web.search"]
    first = _resolve_explicit_skill_mentions_from_latest_user_text(history, skills)
    assert first == ["events.search"]
    assert _resolve_explicit_skill_mentions_from_latest_user_text(history, skills) == first
    mention_only = [{"role": "user", "content": "events.search was slow yesterday"}]
    assert _resolve_explicit_skill_mentions_from_latest_user_text(mention_only, skills) == []


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
def test_default_tls_context_is_shared_and_keeps_httpx_verification() -> None:
    context = default_tls_context()
    assert default_tls_context() is context
    assert context.verify_mode == ssl.CERT_REQUIRED
    assert context.check_hostname is True
    fresh = httpx.create_ssl_context(verify=True, trust_env=True)
    assert context.minimum_version == fresh.minimum_version
    assert context.options == fresh.options
    assert len(context.get_ca_certs()) == len(fresh.get_ca_certs())
