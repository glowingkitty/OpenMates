"""The async batch resumes only after every original tool job is terminal."""

import json
import time
import importlib.util
import sys
import base64
import random
import uuid
from types import SimpleNamespace
from pathlib import Path

import pytest

module_path = Path(__file__).resolve().parents[1] / "apps" / "ai" / "tasks" / "same_turn_skill_barrier.py"
spec = importlib.util.spec_from_file_location("same_turn_skill_barrier_under_test", module_path)
barrier = importlib.util.module_from_spec(spec)
spec.loader.exec_module(barrier)
claim_ready = barrier.claim_ready
record_terminal = barrier.record_terminal
register_barrier = barrier.register_barrier
arm_barrier = barrier.arm_barrier
restore_ordered_tool_results = barrier.restore_ordered_tool_results


LOGICAL = "018f2222-2222-7222-8222-222222222222"


class FakeRedis:
    def __init__(self, values):
        self.values = values

    async def set(self, key, value, *, nx, ex):
        if nx and key in self.values:
            return False
        self.values[key] = json.loads(value) if value.startswith("{") else value
        return True


class FakeCache:
    def __init__(self):
        self.values = {}
        self.redis = FakeRedis(self.values)

    @property
    async def client(self):
        return self.redis

    async def get(self, key):
        return self.values.get(key)

    async def set(self, key, value, *, ttl):
        self.values[key] = value
        return True


class JsonDecodingCache(FakeCache):
    """Mirror CacheService.get(), which JSON-decodes Redis scalar strings."""

    async def get(self, key):
        value = await super().get(key)
        if isinstance(value, str):
            try:
                return json.loads(value)
            except ValueError:
                return value
        return value


class RawRedis:
    def __init__(self):
        self.values = {}

    async def get(self, key):
        return self.values.get(key)

    async def set(self, key, value, *, nx, ex):
        if nx and key in self.values:
            return False
        self.values[key] = value.encode() if isinstance(value, str) else value
        return True

    async def setex(self, key, ttl, value):
        self.values[key] = value.encode() if isinstance(value, str) else value
        return True


# contract-test: supporting surface=rest_api assertions=app-skills.assistant.complete-result-barrier,app-skills.assistant.bounded-private-failure
def test_resumed_admission_builds_strict_recovery_output_context():
    from backend.apps.ai.skills.ask_skill import AskSkillRequest
    from backend.apps.ai.tasks.ask_skill_task import _required_recovery_output_context
    from backend.shared.python_utils.chat_recovery_context import RequiredRecoveryOutputError

    resumed = AskSkillRequest.model_validate({
        "chat_id": "chat", "message_id": "turn", "user_id": "owner",
        "user_id_hash": "owner-hash", "message_history": [],
        "is_async_skill_continuation": True,
        "recovery_inference_task_id": LOGICAL,
        "recovery_preflight_id": "preflight",
        "recovery_turn_id": "recovery-turn",
        "recovery_public_key": "admitted-public-key",
        "chat_key_version": 4,
    })
    context = _required_recovery_output_context(resumed)
    assert context is not None
    assert (context.inference_task_id, context.preflight_id, context.turn_id) == (
        LOGICAL, "preflight", "recovery-turn",
    )
    assert (context.public_key, context.key_version) == ("admitted-public-key", 4)

    for field in ("recovery_turn_id", "recovery_public_key", "chat_key_version"):
        incomplete = resumed.model_copy(update={field: None})
        with pytest.raises(RequiredRecoveryOutputError, match="lacks sealed output recovery identity"):
            _required_recovery_output_context(incomplete)


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=app-skills.assistant.complete-result-barrier
async def test_barrier_uses_real_cache_service_json_scalar_decoding():
    from backend.core.api.app.services.cache_base import CacheServiceBase

    class CacheWithMemoryRedis(CacheServiceBase):
        def __init__(self):
            self.memory_redis = RawRedis()
            self.DEFAULT_TTL = 3600

        @property
        async def client(self):
            return self.memory_redis

    cache = CacheWithMemoryRedis()
    await cache.set("async_skill_latest_user_turn:user:chat", "turn", ttl=60)
    await register_barrier(cache, batch_id="batch", user_id="user", chat_id="chat",
                           turn_id="turn", task_ids=["job"], checkpoint_ref="sealed",
                           deadline=time.time() + 60, logical_task_id=LOGICAL,
                           source_delivery_task_id=LOGICAL)
    await arm_barrier(cache, "batch")
    await record_terminal(cache, batch_id="batch", task_id="job",
                          payload_ref="sealed-result", status="finished")
    assert await cache.get(barrier._key("batch", "armed")) == "armed"
    assert (await claim_ready(cache, batch_id="batch"))["slots"][0]["status"] == "finished"
    cache.memory_redis.values[barrier._key("batch", "armed")] = b"1"
    assert await cache.get(barrier._key("batch", "armed")) == 1
    assert await barrier.barrier_is_armed(cache, "batch")


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=app-skills.assistant.complete-result-barrier,app-skills.assistant.idempotent-resume
async def test_json_decoded_armed_marker_resumes_and_accepts_existing_numeric_marker():
    cache = JsonDecodingCache()
    cache.values["async_skill_latest_user_turn:user:chat"] = "turn"
    await register_barrier(cache, batch_id="batch", user_id="user", chat_id="chat",
                           turn_id="turn", task_ids=["job"], checkpoint_ref="sealed",
                           deadline=time.time() + 60, logical_task_id=LOGICAL,
                           source_delivery_task_id=LOGICAL)
    await record_terminal(cache, batch_id="batch", task_id="job",
                          payload_ref="sealed-result", status="finished")
    assert await claim_ready(cache, batch_id="batch") is None
    await arm_barrier(cache, "batch")
    assert (await claim_ready(cache, batch_id="batch"))["slots"][0]["payload_ref"] == "sealed-result"

    # An already-paused turn deployed with the former numeric marker also resumes.
    cache.values[barrier._key("batch", "armed")] = "1"
    assert await barrier.barrier_is_armed(cache, "batch")


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=app-skills.assistant.complete-result-barrier,app-skills.assistant.idempotent-resume
@pytest.mark.parametrize("logical_task_id", [LOGICAL, "a" * 64, "b" * 64])
async def test_three_jobs_wait_for_all_terminals_in_original_order(logical_task_id):
    cache = FakeCache()
    cache.values["async_skill_latest_user_turn:user:chat"] = "turn"
    await register_barrier(cache, batch_id="batch", user_id="user", chat_id="chat",
                           turn_id="turn", task_ids=["a", "b", "c"],
                           checkpoint_ref="sealed", deadline=time.time() + 60,
                           logical_task_id=logical_task_id, source_delivery_task_id=logical_task_id)
    assert await claim_ready(cache, batch_id="batch") is None
    await arm_barrier(cache, "batch")
    await record_terminal(cache, batch_id="batch", task_id="c", payload_ref="ref-c", status="finished")
    await record_terminal(cache, batch_id="batch", task_id="a", payload_ref="ref-a", status="finished")
    assert await claim_ready(cache, batch_id="batch") is None
    await record_terminal(cache, batch_id="batch", task_id="b", payload_ref="ref-b", status="failed")
    assert not await record_terminal(cache, batch_id="batch", task_id="b", payload_ref="retry", status="finished")
    ready = await claim_ready(cache, batch_id="batch")
    assert [slot["task_id"] for slot in ready["slots"]] == ["a", "b", "c"]
    assert [slot["status"] for slot in ready["slots"]] == ["finished", "failed", "finished"]
    assert ready["logical_task_id"] == logical_task_id
    assert str(uuid.UUID(ready["resume_task_id"])) == ready["resume_task_id"]
    if logical_task_id == LOGICAL:
        assert ready["resume_task_id"] == str(uuid.uuid5(uuid.UUID(LOGICAL), "resume:batch"))
    assert (await claim_ready(cache, batch_id="batch"))["resume_task_id"] == ready["resume_task_id"]


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=app-skills.assistant.complete-result-barrier,app-skills.assistant.bounded-private-failure
async def test_deadline_settles_only_missing_slots_and_new_turn_fences_resume(monkeypatch):
    cache = FakeCache()
    cache.values["async_skill_latest_user_turn:user:chat"] = "turn"
    await register_barrier(cache, batch_id="batch", user_id="user", chat_id="chat",
                           turn_id="turn", task_ids=["a", "b", "c"],
                           checkpoint_ref="sealed", deadline=time.time() + 0.01,
                           logical_task_id=LOGICAL, source_delivery_task_id=LOGICAL)
    await arm_barrier(cache, "batch")
    await record_terminal(cache, batch_id="batch", task_id="b", payload_ref="ref-b", status="finished")
    monkeypatch.setattr(barrier.time, "time", lambda: 10**12)
    ready = await claim_ready(cache, batch_id="batch", expire_missing=True)
    assert [slot["status"] for slot in ready["slots"]] == ["timed_out", "finished", "timed_out"]
    cache.values["async_skill_latest_user_turn:user:chat"] = "new-turn"
    assert await claim_ready(cache, batch_id="batch") is None


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=app-skills.assistant.same-turn-completion
async def test_resume_restores_provider_tool_ids_without_a_user_message(monkeypatch):
    async def restore(payload):
        return {"async_tool_completion": {
            "status": "finished", "results": [{"embed_ref": "generated_asset"}],
        }}

    private_module = SimpleNamespace(restore_private_context_payload=restore)
    sanitize_module = SimpleNamespace(sanitize_text_payload_for_ascii_smuggling=lambda value: (value, {}))
    monkeypatch.setitem(sys.modules, "backend.shared.python_utils.recent_work_summary_client", private_module)
    monkeypatch.setitem(sys.modules, "backend.core.api.app.utils.text_sanitization", sanitize_module)
    request = SimpleNamespace(user_id="user", chat_id="chat", message_id="turn",
                              same_turn_slots=[{"task_id": "a", "status": "finished", "payload_ref": "ref"}])
    checkpoint = {"jobs": [{"task_id": "a", "tool_call_id": "call-7"}],
                  "current_message_history": [
                      {"role": "assistant", "tool_calls": [{"id": "call-7"}]},
                      {"role": "tool", "tool_call_id": "call-7", "name": "images-generate",
                       "content": "processing"},
                  ]}
    history = await restore_ordered_tool_results(request, checkpoint)
    assert [row["role"] for row in history] == ["assistant", "tool"]
    assert history[1]["tool_call_id"] == "call-7"
    assert json.loads(history[1]["content"])["results"][0]["embed_ref"] == "generated_asset"


@pytest.mark.asyncio
# contract-test: supporting surface=gui.web assertions=app-skills.media.visible-assistant-results,app-skills.assistant.same-turn-completion,app-skills.answer.only-result-embeds-in-body
async def test_restored_generated_child_is_trusted_at_final_answer_boundary(monkeypatch):
    child_id = "018f2222-2222-7222-8222-333333333333"
    parent_id = "018f2222-2222-7222-8222-444444444444"
    child_ref = "generated-image-018f22222222"
    parent_ref = "generated-media-images-018f22222222"

    async def restore(payload):
        return {"async_tool_completion": {
            "status": "finished", "request_metadata": {
                "parent_embed_id": parent_id, "parent_embed_ref": parent_ref,
            },
            "results": [{"status": "finished", "child_embed_id": child_id,
                         "embed_ref": child_ref, "parent_embed_id": parent_id,
                         "parent_embed_ref": parent_ref}],
        }}

    monkeypatch.setitem(sys.modules, "backend.shared.python_utils.recent_work_summary_client",
                        SimpleNamespace(restore_private_context_payload=restore))
    monkeypatch.setitem(sys.modules, "backend.core.api.app.utils.text_sanitization",
                        SimpleNamespace(sanitize_text_payload_for_ascii_smuggling=lambda value: (value, {})))
    request = SimpleNamespace(user_id="user", chat_id="chat", message_id="turn",
                              same_turn_slots=[{"task_id": "job", "status": "finished", "payload_ref": "sealed"}])
    checkpoint = {"jobs": [{"task_id": "job", "tool_call_id": "call-7",
                            "app_id": "images", "skill_id": "generate"}],
                  "current_message_history": [{"role": "tool", "tool_call_id": "call-7",
                                               "name": "images-generate", "content": "processing"}]}
    await restore_ordered_tool_results(request, checkpoint)
    from backend.shared.python_utils.generated_media_graph import finalize_trusted_inline_refs
    answer = finalize_trusted_inline_refs(
        "Done. embed:generated-image-018f22222222",
        checkpoint["authored_inline_outputs"],
        required_refs=checkpoint["generated_embed_refs"],
    )
    assert answer.count(f"(embed:{child_ref})") == 1
    # The skill-use parent shows only in the skill container, never in the body.
    assert parent_ref not in answer
    assert checkpoint["generated_embed_refs"] == [child_ref]
    assert {row["embed_id"] for row in checkpoint["authored_inline_outputs"]} == {child_id}


# contract-test: supporting surface=rest_api assertions=app-skills.assistant.bounded-private-failure
def test_tool_schema_type_lists_do_not_stop_a_project_turn_from_pausing():
    """A Project turn's code-run schema has JSON-schema type lists; pausing it must still pack."""
    tools = [{"type": "function", "function": {"name": "code-run", "parameters": {
        "type": "object", "properties": {"cwd": {"type": ["string", "null"]},
                                         "argv": {"type": "array", "items": {"type": "string"}}}}}}]
    request = {"message_history": [{"role": "user", "content": "Write the app"}]}
    checkpoint = {"native_state": {"tools": tools},
                  "current_message_history": [{"role": "user", "content": [
                      {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}}]}]}
    barrier.preflight_private_checkpoint_capacity(request, checkpoint["current_message_history"],
                                                  checkpoint["native_state"], 1, [])
    restored_request, restored = barrier.unpack_private_checkpoint(barrier.pack_private_checkpoint(request, checkpoint))
    assert restored_request == request
    assert restored["native_state"] == {"tools": tools}
    assert restored["current_message_history"][0]["content"][0] == {"type": "text", "text": barrier.INLINE_IMAGE_OMITTED_TEXT}


# contract-test: supporting surface=rest_api assertions=app-skills.assistant.bounded-private-failure
def test_private_checkpoint_round_trips_one_bounded_json_copy():
    request = {"message_history": [{"role": "user", "content": "private " * 2000}],
               "selected_mate_id": "mate-a"}
    checkpoint = {"native_main_cursor": 2,
                  "native_main_snapshot": [{"role": "assistant", "content": "tool call"}],
                  "models_to_try": ["provider/model-a"], "current_model_id": "provider/model-a",
                  "selected_mate_id": "mate-a"}
    packed = barrier.pack_private_checkpoint(request, checkpoint)
    assert "private" not in str(packed)
    restored_request, restored_checkpoint = barrier.unpack_private_checkpoint(packed)
    assert restored_request == request
    assert restored_checkpoint == checkpoint


# contract-test: supporting surface=rest_api assertions=app-skills.assistant.bounded-private-failure
def test_oversized_checkpoint_logs_sizes_and_labels_only(caplog):
    rng = random.Random(7)
    secret = "".join(rng.choice("0123456789abcdef") for _ in range(400_000))  # ~200 KB compressed
    checkpoint = {"current_message_history": [
        {"role": "user", "content": "short private question"},
        {"role": "tool", "name": "project-read-text", "content": secret},
    ], "native_main_snapshot": []}
    with caplog.at_level("WARNING"), pytest.raises(RuntimeError, match="cannot fit in transient handoff"):
        barrier.pack_private_checkpoint({"message_history": []}, checkpoint)
    logged = caplog.text
    assert "checkpoint.current_message_history" in logged
    assert "tool:project-read-text" in logged
    assert secret[:64] not in logged and "short private question" not in logged


# contract-test: supporting surface=rest_api assertions=app-skills.assistant.bounded-private-failure
def test_deadline_uses_longest_job_envelope_in_mixed_batch():
    assert barrier.deadline_seconds_for_jobs([
        {"app_id": "web", "skill_id": "search"},
        {"app_id": "images", "skill_id": "vectorize"},
    ]) == 720
    assert barrier.deadline_seconds_for_jobs([
        {"app_id": "images", "skill_id": "generate"},
        {"app_id": "music", "skill_id": "generate", "request_count": 5},
    ]) == 5040
    assert barrier.deadline_seconds_for_jobs([
        {"app_id": "images", "skill_id": "generate", "request_count": 1},
    ]) == 1140


# contract-test: supporting surface=rest_api assertions=code-run.assistant.auto-debug-bounded,app-skills.assistant.bounded-private-failure
def test_code_run_deadline_keeps_queue_slack_and_longer_mixed_job_envelopes():
    code_job = {"app_id": "code", "skill_id": "run", "request_count": 1}
    assert barrier.deadline_seconds_for_jobs([code_job]) == 1200
    assert barrier.deadline_seconds_for_jobs([
        {"app_id": "web", "skill_id": "search"}, code_job,
    ]) == 1200
    assert barrier.deadline_seconds_for_jobs([
        code_job, {"app_id": "videos", "skill_id": "generate"},
    ]) == 2340
    with pytest.raises(RuntimeError, match="Same-turn deadline has no envelope for code.unknown"):
        barrier.deadline_seconds_for_jobs([{"app_id": "code", "skill_id": "unknown"}])


@pytest.mark.parametrize("filename,output,artifacts", [
    ("main.py", "integral=0.3333333333333333\n", [{"path": "outputs/chart.png", "asset_id": "asset"}]),
    ("main.rs", "sum=55\n", []),
])
@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=code-run.assistant.auto-debug-bounded,app-skills.assistant.complete-result-barrier,app-skills.assistant.same-turn-completion
async def test_code_run_pauses_until_terminal_then_restores_actual_result(monkeypatch, filename, output, artifacts):
    job = {"task_id": "execution", "tool_call_id": "call-code", "app_id": "code", "skill_id": "run"}
    deadline_seconds = barrier.deadline_seconds_for_jobs([job])
    handoff_ttl = min(90 * 60, max(20 * 60, deadline_seconds + 6 * 60))
    cache = FakeCache()
    cache.values["async_skill_latest_user_turn:user:chat"] = "turn"
    await register_barrier(
        cache, batch_id="code-batch", user_id="user", chat_id="chat", turn_id="turn",
        task_ids=["execution"], checkpoint_ref="sealed-checkpoint",
        deadline=time.time() + deadline_seconds, handoff_ttl_seconds=handoff_ttl,
        logical_task_id=LOGICAL, source_delivery_task_id=LOGICAL,
    )
    await arm_barrier(cache, "code-batch")
    assert await claim_ready(cache, batch_id="code-batch") is None
    await record_terminal(cache, batch_id="code-batch", task_id="execution",
                          payload_ref="sealed-completion", status="finished")
    ready = await claim_ready(cache, batch_id="code-batch")
    assert ready["slots"] == [{"task_id": "execution", "payload_ref": "sealed-completion", "status": "finished"}]
    completion = {"status": "finished", "results": [{
        "execution_id": "execution", "target_filename": filename,
        "target_embed_id": "source-embed", "status": "finished", "exit_code": 0,
        "output": output, "output_safety_receipt": {"scan_status": "scanned"}, "artifacts": artifacts,
    }]}

    async def restore(payload):
        assert payload["agentic_context_ref"] == "sealed-completion"
        assert payload["agentic_context_request_id"] == "execution"
        assert (payload["user_id"], payload["chat_id"], payload["message_id"]) == ("user", "chat", "turn")
        return {"async_tool_completion": completion}

    monkeypatch.setitem(sys.modules, "backend.shared.python_utils.recent_work_summary_client",
                        SimpleNamespace(restore_private_context_payload=restore))
    monkeypatch.setitem(sys.modules, "backend.core.api.app.utils.text_sanitization",
                        SimpleNamespace(sanitize_text_payload_for_ascii_smuggling=lambda value: (value, {})))
    request = SimpleNamespace(user_id="user", chat_id="chat", message_id="turn", same_turn_slots=ready["slots"])
    checkpoint = {"jobs": [job], "current_message_history": [
        {"role": "assistant", "tool_calls": [{"id": "call-code"}]},
        {"role": "tool", "tool_call_id": "call-code", "name": "code-run", "content": "processing"},
    ]}
    history = await restore_ordered_tool_results(request, checkpoint)
    assert [message["role"] for message in history] == ["assistant", "tool"]
    assert history[1]["tool_call_id"] == "call-code"
    assert json.loads(history[1]["content"]) == completion
    assert (await claim_ready(cache, batch_id="code-batch"))["resume_task_id"] == ready["resume_task_id"]


# contract-test: supporting surface=rest_api assertions=app-skills.media.visible-assistant-results
def test_generated_refs_are_preserved_once_even_if_provider_omits_them():
    answer = "I made the image. [First image](embed:generated-images-first)"
    completed = barrier.ensure_generated_refs(
        answer, ["generated-images-first", "generated-images-second", "generated-images-second"],
    )
    assert completed.count("embed:generated-images-first") == 1
    assert completed.count("embed:generated-images-second") == 1
    assert "[Generated result](embed:generated-images-second)" in completed


# contract-test: supporting surface=rest_api assertions=app-skills.media.visible-assistant-results
def test_generated_refs_match_complete_markdown_targets_and_uuid_aliases():
    child_id = "018f3333-3333-7333-8333-333333333333"
    slug = "generated-images-018f33333333"
    aliases = {slug: [child_id]}
    answer = f"Already shown [image](embed:{child_id.replace('-', '')})."
    assert barrier.ensure_generated_refs(answer, [slug], aliases) == answer
    wrong_prefix = f"This is another [image](embed:{slug}-different)."
    completed = barrier.ensure_generated_refs(wrong_prefix, [slug], aliases)
    assert completed.count(f"embed:{slug})") == 1
    assert f"embed:{slug}-different)" in completed
    # Plain prose containing the token is not an actual embed target.
    assert barrier.ensure_generated_refs(f"The token embed:{slug} is mentioned.", [slug], aliases).count(
        f"(embed:{slug})"
    ) == 1


# contract-test: supporting surface=rest_api assertions=app-skills.media.visible-assistant-results,app-skills.answer.only-result-embeds-in-body
def test_only_authored_successful_children_require_a_child_preview_never_the_parent():
    child_id = "018f4444-4444-7444-8444-444444444444"
    parent_id = "018f5555-5555-7555-8555-555555555555"
    parent_ref = "generated-media-images-018f55555555"
    rows = [
        {"status": "finished", "embed_ref": "generated-images-child",
         "child_embed_id": child_id, "parent_embed_ref": parent_ref,
         "parent_embed_id": parent_id},
        {"status": "error", "embed_ref": "fabricated-failure",
         "parent_embed_ref": "fabricated-parent", "parent_embed_id": parent_id},
    ]
    refs, aliases = barrier._generated_ref_bindings(rows, app_id="images")
    assert refs == ["generated-images-child"]
    assert aliases == {"generated-images-child": [child_id]}
    answer = f"Here is the first child [image](embed:{child_id})."
    completed = barrier.ensure_generated_refs(answer, refs, aliases)
    assert completed == answer
    # A parent named by callback metadata is never required either.
    metadata_refs, _ = barrier._generated_ref_bindings(
        [{"status": "finished", "embed_ref": "generated-images-child",
          "child_embed_id": child_id}], app_id="images",
        metadata={"parent_embed_ref": parent_ref, "parent_embed_id": parent_id},
    )
    assert metadata_refs == ["generated-images-child"]
    # A checkpoint sealed before this rule may still list the parent: it is not appended.
    assert parent_ref not in barrier.ensure_generated_refs("Done.", [parent_ref, "generated-images-child"])


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=app-skills.media.visible-assistant-results,app-skills.assistant.same-turn-completion,app-skills.answer.only-result-embeds-in-body
async def test_restored_media_completion_carries_only_authored_child_aliases(monkeypatch):
    child_id = "018f6666-6666-7666-8666-666666666666"
    parent_id = "018f7777-7777-7777-8777-777777777777"
    child_ref = "generated-images-018f66666666"
    parent_ref = "generated-media-images-018f77777777"

    async def restore(_payload):
        return {"async_tool_completion": {"status": "finished", "results": [{
            "status": "finished", "embed_ref": child_ref, "child_embed_id": child_id,
            "parent_embed_ref": parent_ref, "parent_embed_id": parent_id,
            "filename": "sunflower-018f6666.svg",
        }]}}

    monkeypatch.setitem(sys.modules, "backend.shared.python_utils.recent_work_summary_client",
                        SimpleNamespace(restore_private_context_payload=restore))
    monkeypatch.setitem(sys.modules, "backend.core.api.app.utils.text_sanitization",
                        SimpleNamespace(sanitize_text_payload_for_ascii_smuggling=lambda value: (value, {})))
    request = SimpleNamespace(user_id="user", chat_id="chat", message_id="turn", same_turn_slots=[
        {"task_id": "producer", "status": "finished", "payload_ref": "sealed-result"},
    ])
    checkpoint = {"jobs": [{"task_id": "producer", "tool_call_id": "call-1",
                             "app_id": "images", "skill_id": "generate"}],
                  "current_message_history": [{"role": "assistant", "tool_calls": [{"id": "call-1"}]},
                                              {"role": "tool", "tool_call_id": "call-1", "content": "processing"}]}
    history = await restore_ordered_tool_results(request, checkpoint)
    assert json.loads(history[1]["content"])["results"][0]["parent_embed_ref"] == parent_ref
    assert checkpoint["generated_embed_refs"] == [child_ref]
    assert checkpoint["generated_embed_aliases"] == {child_ref: [child_id]}
    assert checkpoint["authored_inline_outputs"] == [{
        "app_id": "images", "skill_id": "generate", "embed_ref": child_ref,
        "embed_id": child_id, "status": "finished", "filename": "sunflower-018f6666.svg",
    }]
    answer = f"[Image](embed:{child_id.replace('-', '')})"
    assert barrier.ensure_generated_refs(
        answer, checkpoint["generated_embed_refs"], checkpoint["generated_embed_aliases"],
    ) == answer


# contract-test: supporting surface=rest_api assertions=app-skills.assistant.bounded-private-failure
def test_preflight_rejects_large_private_transcript_before_a_job_is_queued():
    moderate = base64.b64encode(random.Random(7).randbytes(50_000)).decode("ascii")
    large = base64.b64encode(random.Random(8).randbytes(130_000)).decode("ascii")
    barrier.preflight_private_checkpoint_capacity(
        {"message_history": [{"role": "user", "content": moderate}]},
        [{"role": "user", "content": moderate}], None, None, None,
    )
    # The full encrypted handoff still allows this size, but preflight keeps
    # headroom for the provider/native state and later same-batch sync results.
    barrier.pack_private_checkpoint({"message_history": []}, {
        "current_message_history": [{"role": "user", "content": large}],
    })
    with pytest.raises(RuntimeError, match="headroom"):
        barrier.preflight_private_checkpoint_capacity(
            {"message_history": []}, [{"role": "user", "content": large}],
            None, None, None,
        )


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=app-skills.assistant.same-turn-completion,app-skills.assistant.complete-result-barrier
async def test_native_multi_tool_transcript_keeps_sync_result_and_async_identity(monkeypatch):
    async def restore(payload):
        return {"async_tool_completion": {
            "status": "finished", "results": [{"embed_ref": f"image-{payload['agentic_context_request_id']}"}],
        }}

    monkeypatch.setitem(sys.modules, "backend.shared.python_utils.recent_work_summary_client",
                        SimpleNamespace(restore_private_context_payload=restore))
    monkeypatch.setitem(sys.modules, "backend.core.api.app.utils.text_sanitization",
                        SimpleNamespace(sanitize_text_payload_for_ascii_smuggling=lambda value: (value, {})))
    native_calls = [{"id": "call-image-a"}, {"id": "call-web"}, {"id": "call-image-b"}]
    checkpoint = {
        "native_main_cursor": 3,
        "native_main_snapshot": [{"role": "assistant", "tool_calls": native_calls}],
        "models_to_try": ["provider/exact-model"],
        "current_model_id": "provider/exact-model",
        "selected_mate_id": "mate-exact",
        "jobs": [
            {"task_id": "a", "tool_call_id": "call-image-a", "app_id": "images", "skill_id": "generate"},
            {"task_id": "b", "tool_call_id": "call-image-b", "app_id": "images", "skill_id": "generate"},
        ],
        "current_message_history": [
            {"role": "user", "content": "Make two images and find context."},
            {"role": "assistant", "tool_calls": native_calls},
            {"role": "tool", "tool_call_id": "call-image-a", "content": "processing"},
            {"role": "tool", "tool_call_id": "call-web", "content": "Verified web evidence"},
            {"role": "tool", "tool_call_id": "call-image-b", "content": "processing"},
        ],
    }
    request = SimpleNamespace(user_id="user", chat_id="chat", message_id="turn", same_turn_slots=[
        {"task_id": "a", "status": "finished", "payload_ref": "ref-a"},
        {"task_id": "b", "status": "finished", "payload_ref": "ref-b"},
    ])
    history = await restore_ordered_tool_results(request, checkpoint)
    assert [row["role"] for row in history] == ["user", "assistant", "tool", "tool", "tool"]
    assert history[1]["tool_calls"] == checkpoint["native_main_snapshot"][0]["tool_calls"]
    assert history[3]["content"] == "Verified web evidence"
    assert [history[index]["tool_call_id"] for index in (2, 4)] == ["call-image-a", "call-image-b"]
    assert [json.loads(history[index]["content"])["results"][0]["embed_ref"]
            for index in (2, 4)] == ["image-a", "image-b"]
    assert checkpoint["generated_embed_refs"] == ["image-a", "image-b"]
    assert barrier.ensure_generated_refs("Two images are ready.", checkpoint["generated_embed_refs"]).count("embed:") == 2


# contract-test: supporting surface=rest_api assertions=app-skills.assistant.same-turn-completion,app-skills.assistant.bounded-private-failure
def test_resume_rejects_changed_model_or_mate_instead_of_rerouting():
    checkpoint = {"models_to_try": ["provider/exact", "provider/fallback"],
                  "current_model_index": 0, "current_model_id": "provider/exact",
                  "selected_mate_id": "mate-original"}
    assert barrier.selected_resume_route(
        checkpoint, ["provider/exact", "provider/fallback"], "mate-original",
    ) == (0, "provider/exact")
    with pytest.raises(RuntimeError, match="model or mate"):
        barrier.selected_resume_route(checkpoint, ["provider/changed"], "mate-original")
    with pytest.raises(RuntimeError, match="model or mate"):
        barrier.selected_resume_route(
            checkpoint, ["provider/exact", "provider/fallback"], "mate-new",
        )


# contract-test: direct surface=rest_api assertions=app-skills.assistant.same-turn-completion,app-skills.assistant.bounded-private-failure
def test_uploaded_image_view_then_generate_turn_fits_the_pause_checkpoint():
    """TASK-2115: a new chat that views an uploaded photo can still pause for generate.

    images.view returns the photo as an inline data URL inside the tool result;
    the same bytes are in the native snapshot and the native provider transcript.
    A phone photo is far larger than the sealed handoff, so before the fix the
    pause failed with "too large to suspend" and the turn ended in an AI error.
    """
    photo = "data:image/jpeg;base64," + base64.b64encode(random.Random(21).randbytes(900_000)).decode("ascii")
    view_result = [
        {"type": "text", "text": "file_path: image.jpg\nembed_id: upload-embed"},
        {"type": "image_url", "image_url": {"url": photo}},
    ]
    calls = [{"id": "call-view", "type": "function", "function": {"name": "images-view", "arguments": "{}"}}]
    generate_calls = [{"id": "call-gen", "type": "function", "function": {"name": "images-generate", "arguments": "{}"}}]
    history = [
        {"role": "user", "content": "Make an SVG file based on this image."},
        {"role": "assistant", "tool_calls": calls},
        {"role": "tool", "tool_call_id": "call-view", "name": "images-view", "content": view_result},
        {"role": "assistant", "tool_calls": generate_calls},
        {"role": "tool", "tool_call_id": "call-gen", "name": "images-generate", "content": "processing"},
    ]
    snapshot = json.loads(json.dumps(history[:3]))
    native_state = {"messages": [{"role": "system", "content": "stable"}, *json.loads(json.dumps(history[:3]))]}
    request = {"message_history": [{"role": "user", "content": "Make an SVG file based on this image."}]}

    barrier.preflight_private_checkpoint_capacity(request, history, native_state, 3, snapshot)
    packed = barrier.pack_private_checkpoint(request, {
        "current_message_history": history, "native_state": native_state,
        "native_main_cursor": 3, "native_main_snapshot": snapshot,
    })
    _, restored = barrier.unpack_private_checkpoint(packed)

    restored_history = restored["current_message_history"]
    assert "base64," not in json.dumps(restored)
    assert restored_history[2]["content"] == [
        view_result[0], {"type": "text", "text": barrier.INLINE_IMAGE_OMITTED_TEXT},
    ]
    # The resume divergence check compares the transcript prefix with the snapshot.
    assert restored_history[:3] == restored["native_main_snapshot"]
    assert restored["native_state"]["messages"][1:] == restored["native_main_snapshot"]
    # Remote image URLs are references, not bytes, and stay untouched.
    remote = {"type": "image_url", "image_url": {"url": "https://example.org/a.png"}}
    assert barrier.compact_inline_images([remote]) == [remote]



# contract-test: direct surface=rest_api assertions=app-skills.assistant.same-turn-completion,app-skills.assistant.bounded-private-failure
def test_agentic_project_turn_that_wrote_files_can_pause_for_its_test_run():
    """A cloud Project turn writes six files as code fences, then runs their tests.

    The checkpoint keeps the turn three times (history, native state, snapshot), each
    with the long Project system prompt and all six files. With zlib those copies did not
    shrink each other, the pause failed with "too large to suspend" and the reply hung.
    """
    rng = random.Random(7)
    words = ["".join(rng.choice("abcdefghijklmnopqrstuvwxyz") for _ in range(rng.randint(2, 9))) for _ in range(4000)]
    def text(count: int) -> str:
        return " ".join(rng.choice(words) for _ in range(count))
    system = {"role": "system", "content": text(22_000)}
    files = "\n".join(f"```js:src/file{index}.js\n{text(900)}\n```" for index in range(6))
    run = [{"id": "call-run", "type": "function", "function": {"name": "code-run", "arguments": "{}"}}]
    turn = [
        {"role": "user", "content": "Write a small workout web app with tests into this Project."},
        {"role": "assistant", "content": files},
        {"role": "assistant", "tool_calls": run},
    ]
    history = [system, *json.loads(json.dumps(turn))]
    snapshot = [system, *json.loads(json.dumps(turn))]
    native_state = {"messages": [system, *json.loads(json.dumps(turn))]}
    request = {"message_history": [turn[0]]}

    barrier.preflight_private_checkpoint_capacity(request, history, native_state, 3, snapshot)
    packed = barrier.pack_private_checkpoint(request, {
        "current_message_history": history, "native_state": native_state,
        "native_main_cursor": 3, "native_main_snapshot": snapshot,
    })
    assert packed["codec"] == barrier.CHECKPOINT_CODEC
    restored_request, restored = barrier.unpack_private_checkpoint(packed)
    assert restored_request == request
    assert restored["current_message_history"] == history
    assert restored["native_main_snapshot"] == snapshot


# contract-test: supporting surface=rest_api assertions=app-skills.assistant.same-turn-completion
def test_zlib_checkpoint_queued_before_the_codec_switch_still_resumes():
    import zlib
    payload = {"request": {"chat_id": "chat"}, "checkpoint": {"current_message_history": []}}
    legacy = {"codec": "json-zlib-base64-v1", "data": base64.b64encode(
        zlib.compress(json.dumps(payload).encode(), 6)).decode("ascii")}
    assert barrier.unpack_private_checkpoint(legacy) == (payload["request"], payload["checkpoint"])
    with pytest.raises(RuntimeError, match="invalid"):
        barrier.unpack_private_checkpoint({"codec": "json-gzip-v9", "data": legacy["data"]})
    truncated = barrier.pack_private_checkpoint(payload["request"], payload["checkpoint"])
    truncated["data"] = base64.b64encode(base64.b64decode(truncated["data"])[:-8]).decode("ascii")
    with pytest.raises(RuntimeError, match="cannot be restored"):
        barrier.unpack_private_checkpoint(truncated)

@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=chat-queued-followups.routing.active-work
async def test_independent_followup_preserves_only_its_owners_parked_command(monkeypatch):
    from fakeredis.aioredis import FakeRedis as MemoryRedis
    from unittest.mock import AsyncMock
    from backend.apps.ai.tasks import async_skill_continuation as continuation
    from backend.core.api.app.services.cache_base import CacheServiceBase
    from backend.core.api.app.services.cache_chat_mixin import ChatCacheMixin
    from backend.shared.python_utils import recent_work_summary_client

    class MemoryCache(CacheServiceBase):
        _get_active_task_key = ChatCacheMixin._get_active_task_key

        @property
        async def client(self):
            return redis

    async with MemoryRedis() as redis:
        cache = MemoryCache()
        owner = {"user_id": "owner", "chat_id": "chat"}
        latest = continuation.async_skill_latest_user_turn_key(**owner)
        await cache.set(latest, "original")
        await register_barrier(
            cache, batch_id="batch", **owner, turn_id="original", task_ids=["job-a", "job-b"],
            checkpoint_ref="private-ref", deadline=time.time() + 120,
            logical_task_id=LOGICAL, source_delivery_task_id="source", code_work=True,
        )
        await arm_barrier(cache, "batch")
        target = {**owner, "batch_id": "batch", "turn_id": "original"}
        assert await barrier.find_paused_code_work(cache, user_id="other", chat_id="chat") == []
        assert not await barrier.preserve_paused_code_work(cache, **{**target, "user_id": "other"})
        await record_terminal(cache, batch_id="batch", task_id="job-a", payload_ref="ref-a", status="finished")
        work, = await barrier.find_paused_code_work(cache, **owner)
        assert work["completed_count"] == 1 and "private-ref" not in str(work)
        assert await barrier.preserve_paused_code_work(cache, **target)
        await cache.set(latest, "new-question")

        seal = AsyncMock(return_value={"agentic_context_ref": "ref-b"})
        monkeypatch.setattr(recent_work_summary_client, "seal_private_context_payload", seal)
        monkeypatch.setattr(continuation, "dispatch_same_turn_barrier", AsyncMock())
        context = {"request_data": {**owner, "message_id": "original"}, "same_turn_batch_id": "batch"}
        for task_id in ("job-b", "unexpected"):
            await cache.set(continuation.async_skill_continuation_key(task_id), context)
            await continuation.dispatch_async_skill_continuation(
                cache_service=cache, async_task_id=task_id, completed_results=[], result_status="finished",
            )
        seal.assert_awaited_once()
        ready = await claim_ready(cache, batch_id="batch")
        assert [slot["payload_ref"] for slot in ready["slots"]] == ["ref-a", "ref-b"]
        # The idempotency claim precedes foreground reservation. Losing that reservation to
        # another turn still permits a retry; only the actual delivery takes ownership.
        assert await barrier.preserve_paused_code_work(cache, **target)
        assert len(await barrier.find_paused_code_work(cache, **owner)) == 1
        active = cache._get_active_task_key("chat")
        await cache.set(active, ready["resume_task_id"])
        assert not await barrier.preserve_paused_code_work(cache, **target)
        assert await barrier.find_paused_code_work(cache, **owner) == []
        await cache.delete(active)
        await cache.set(barrier._key("batch", "sent"), ready["resume_task_id"])
        assert await barrier.find_paused_code_work(cache, **owner) == []
        assert not await barrier.preserve_paused_code_work(cache, **target)
        monkeypatch.setattr(continuation, "_settle_same_turn_stop", AsyncMock())
        assert await continuation.cancel_same_turn_source(cache, **owner, source_task_id="source")
        assert await cache.get(latest) == "new-question"
        assert await claim_ready(cache, batch_id="batch") is None
        await continuation.dispatch_async_skill_continuation(
            cache_service=cache, async_task_id="job-b", completed_results=[], result_status="finished",
        )
        seal.assert_awaited_once()
