"""Tests for the shared cached AI history loader."""
# contract-test-file: infrastructure

import json

import pytest

from backend.core.api.app.services.ai_cached_history import load_cached_ai_history


class _Cache:
    def __init__(self, rows):
        self.rows = rows

    async def get_ai_messages_history(self, user_id, chat_id):
        return self.rows


class _Crypto:
    """Batch Vault stand-in: a failed row comes back as None, like Vault's batch_results."""

    def __init__(self):
        self.batch_calls = 0

    async def decrypt_with_user_key(self, encrypted, key_id):
        raise AssertionError("history rows are decrypted in one batch, never one by one")

    async def decrypt_many_with_user_key(self, ciphertexts, key_id):
        self.batch_calls += 1
        return [None if c == "enc:bad" else c[4:] for c in ciphertexts]


def _row(mid, role, text, created):
    return json.dumps({"id": mid, "role": role, "encrypted_content": f"enc:{text}", "created_at": created})


async def _load(rows, crypto=None, **kw):
    return await load_cached_ai_history(
        cache_service=_Cache(rows), encryption_service=crypto or _Crypto(), directus_service=None,
        user_id="u", chat_id="c", user_vault_key_id="vault-key-id-0123456789",
        message_id=kw.pop("message_id", "m3"), final_sender_name="me",
        seen_embed_refs={}, embed_file_path_index={}, **kw,
    )


@pytest.mark.asyncio
async def test_orders_oldest_first_and_marks_current_message():
    # Cache stores newest first.
    rows = [_row("m3", "user", "third", 3), _row("m2", "assistant", "second", 2), _row("m1", "user", "first", 1)]
    result = await _load(rows)
    assert [m.message_id for m in result.history] == ["m1", "m2", "m3"]
    assert [m.role for m in result.history] == ["user", "assistant", "user"]
    assert result.current_message_resolved == "third"
    assert result.cached_message_count == 3 and result.decryption_failures == 0


@pytest.mark.asyncio
async def test_skips_decrypt_failures_and_bad_json():
    rows = [_row("m3", "user", "third", 3), _row("m2", "assistant", "bad", 2), "not json", _row("m1", "user", "first", 1)]
    result = await _load(rows)
    assert [m.message_id for m in result.history] == ["m1", "m3"]
    assert result.decryption_failures == 1
    assert result.cached_message_count == 4


@pytest.mark.asyncio
async def test_empty_cache_and_atomic_reuse():
    empty = await _load([])
    assert empty.history == [] and empty.cached_message_count == 0
    reused = await _load(
        [], reuse_atomic_first_message=True,
        atomic_first_message_json=_row("m3", "user", "x", 5),
        atomic_first_message_plaintext="hello",
    )
    assert [m.content for m in reused.history] == ["hello"]
    assert reused.current_message_resolved == "hello"


@pytest.mark.asyncio
async def test_history_is_decrypted_with_one_vault_batch():
    # TASK-9482: one Vault round trip per row delayed every reply by N round trips.
    crypto = _Crypto()
    rows = [_row(f"m{i}", "user" if i % 2 else "assistant", f"text{i}", i) for i in range(12, 0, -1)]
    result = await _load(rows, crypto=crypto, message_id="m12")
    assert crypto.batch_calls == 1
    assert [m.content for m in result.history] == [f"text{i}" for i in range(1, 13)]
