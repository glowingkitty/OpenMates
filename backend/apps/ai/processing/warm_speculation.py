"""Start a warm Project edit's model call as soon as its admitted envelope arrives.

The warm session keeps, in worker memory only, the call options of its last
first model call: system prompt, tools, model and provider options. It keeps
no chat history and no file content. When the next turn's verified envelope
arrives, the call starts at once with those options, the new turn's own
history (built by the same functions the pipeline uses) and a fresh read of
the named file, and its output is buffered.

Nothing from that call is shown, billed or written on its own. The ordinary
pipeline runs unchanged: durable claim, rights, focus, Jev, credits. Only when
it reaches its own first model call with exactly the same inputs does it take
the buffered stream instead of starting a new call. Any difference cancels the
early call and the pipeline calls the model itself, so a wrong guess costs
only time and one discarded provider call.
"""

from __future__ import annotations

import asyncio
import copy
import datetime
import json
import logging
import re
import time
from dataclasses import dataclass, field
from typing import Any, AsyncIterator, Callable

from backend.shared.python_utils import turn_timeline

logger = logging.getLogger(__name__)

# Per-call values that are not inputs of the model request itself.
_NOT_COMPARED = frozenset({
    "task_id", "secrets_manager", "pre_dispatch_admission", "on_reasoning_dispatch", "failed_servers_in_turn",
})


@dataclass(frozen=True, slots=True)
class WarmCallOptions:
    """The comparable options of one first model call, without its history."""

    rights_epoch: Any
    focus: Any
    personal_admission: bool
    options: dict[str, Any] = field(repr=False)


_PREVIEW_INTERVAL = 0.08
_FENCE_HEAD = re.compile(r"(?:^|\n)```diff:([^\n]*)\n")
_FENCE_END = re.compile(r"\n```[ \t]*(?:\n|$)")

def diff_fence_body(text: str, path: str) -> tuple[str, bool] | None:
    """The body of the first diff fence if it names `path`, and whether it closed."""
    head = _FENCE_HEAD.search(text)
    if head is None or head.group(1).strip() != path:
        return None
    rest = text[head.end():]
    end = _FENCE_END.search(rest)
    if end is not None:
        # Keep the newline that ends the last diff line: a reader treats text
        # after the last newline as unfinished and would drop that line.
        return rest[:end.start() + 1], True
    # A partly typed closing fence is not part of the body yet.
    return re.sub(r"\n?`{1,2}$", "", rest), False

def preview_patch(path: str, body: str, closed: bool) -> str | None:
    """The finished hunks of a streamed fence in the exact form the appliers take, else None.

    Models often miscount hunks or omit headers; the pipeline rebuilds both before
    applying (``canonical_fence_patch``), and a preview needs the same form. While
    the fence is open, only hunks followed by a later hunk header are finished.
    """
    from backend.apps.ai.processing.project_fence_patch import canonical_fence_patch

    if not closed:
        cut = body.rfind("\n@@")
        if cut < 0:
            return None
        body = body[:cut + 1]
    patch = canonical_fence_patch(path, body)
    return patch if "\n@@ " in f"\n{patch}" else None


class _PreviewPublisher:
    """Show the early call's diff, display only, to the requesting user's devices."""

    def __init__(self, cache_service: Any, request: Any, path: str, trace: str) -> None:
        self._cache = cache_service
        self._request = request
        self._path = path
        self._trace = trace
        self._text = ""
        self._last_code: str | None = None
        self._last_at = 0.0
        self._closed = False
        self.published = False
        self.adopted = False
        self.withdrawn = False

    async def _send(self, code: str, status: str) -> None:
        # publish_event reports its own failures; a lost frame only loses display.
        sent = await self._cache.publish_event(f"user_updates::{self._request.user_id_hash}", {
            "event_for_client": "project_stream_preview",
            "user_id_uuid": self._request.user_id,
            "payload": {
                "chat_id": self._request.chat_id, "message_id": self._trace,
                "preview_id": f"spec-{self._trace}", "project_path": self._path,
                "language": "diff", "code": code, "status": status,
            },
        })
        if sent is False:
            logger.warning("[project_edit] stage=speculative_preview_unsent trace=%s status=%s",
                           self._trace, status)

    async def feed(self, item: Any, *, final: bool = False) -> None:
        if self.adopted or self.withdrawn:
            return
        if isinstance(item, str):
            self._text += item
        found = diff_fence_body(self._text, self._path)
        if found is None:
            return
        body, closed = found
        code = preview_patch(self._path, body, closed)
        if code is None or code == self._last_code or self._closed:
            return
        now = time.monotonic()
        if not (closed and not self._closed) and not final and now - self._last_at < _PREVIEW_INTERVAL:
            return
        self._closed = closed
        if not self.published:
            turn_timeline.mark("speculative_preview_sent")
        self._last_code, self._last_at, self.published = code, now, True
        await self._send(code, "processing")

    async def withdraw(self) -> None:
        """Hide the preview of a call the pipeline did not take (once)."""
        if self.adopted or self.withdrawn or not self.published:
            return
        self.withdrawn = True
        await self._send("", "withdrawn")

class _BufferedStream:
    """Run one model stream in the background and replay it once from the start."""

    def __init__(self, stream: AsyncIterator[Any], is_output: Callable[[Any], bool], trace: str,
                 preview: _PreviewPublisher | None = None) -> None:
        self.preview = preview
        self.items: list[Any] = []
        self.error: BaseException | None = None
        self.done = False
        self._seen_output = False
        self._changed = asyncio.Event()
        self._is_output = is_output
        self._trace = trace
        self.task = asyncio.create_task(self._pump(stream))

    async def _pump(self, stream: AsyncIterator[Any]) -> None:
        try:
            async for item in stream:
                if not self._seen_output and self._is_output(item):
                    self._seen_output = True
                    turn_timeline.mark("speculative_first_output")
                self.items.append(item)
                self._changed.set()
                if self.preview is not None:
                    await self.preview.feed(item)
            if self.preview is not None:
                await self.preview.feed(None, final=True)
        except Exception as exc:
            # Kept for the adopting consumer, which raises it exactly where the
            # live stream would have; an unadopted call is only discarded.
            self.error = exc
            if self.preview is not None:
                await self.preview.withdraw()
        finally:
            self.done = True
            self._changed.set()

    async def replay(self) -> AsyncIterator[Any]:
        index = 0
        try:
            while True:
                while index < len(self.items):
                    yield self.items[index]
                    index += 1
                if self.done:
                    if self.error is not None:
                        raise self.error
                    return
                self._changed.clear()
                if index == len(self.items) and not self.done:
                    await self._changed.wait()
        finally:
            await self.cancel()

    async def cancel(self) -> None:
        if not self.task.done():
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)


# The only history fields the provider request is built from
# (`llm_utils._transform_message_history_for_llm`); ids and timestamps never reach it.
_PROVIDER_HISTORY_FIELDS = ("role", "sender_name", "content", "tool_calls", "tool_call_id", "name",
                            "ignore_fields_for_inference")


def _provider_history(history: Any) -> list[dict[str, Any]]:
    projected = []
    for message in history or []:
        if not isinstance(message, dict):
            continue
        item = {key: message[key] for key in _PROVIDER_HISTORY_FIELDS if key in message}
        # The provider sees a sender name only on user messages.
        if item.get("role") != "user":
            item.pop("sender_name", None)
        projected.append(item)
    return projected


# The clock line `main_processor.build_clock_instruction` writes into the volatile tail.
_CLOCK_LINE = re.compile(r"Current date and time(?: \(in user's timezone\))?: [^\n]*(?:\nUser's timezone: [^\n]*)?")
# Only the time itself; the timezone line must still match exactly.
_CLOCK_TIME = re.compile(r"Current date and time(?: \(in user's timezone\))?: [^\n]*")


def _with_current_clock(system_prompt: Any, request: Any) -> Any:
    """Bring a remembered prompt's clock to now; adoption still needs the exact prompt."""
    from backend.apps.ai.processing.main_processor import build_clock_instruction, validated_user_timezone

    if not isinstance(system_prompt, str):
        return system_prompt
    matches = list(_CLOCK_LINE.finditer(system_prompt))
    if not matches:
        return system_prompt
    last = matches[-1]
    clock = build_clock_instruction(
        validated_user_timezone(getattr(request, "user_preferences", None)),
        datetime.datetime.now(datetime.timezone.utc),
    )
    return system_prompt[:last.start()] + clock + system_prompt[last.end():]


def _without_clock(system_prompt: Any) -> Any:
    """The prompt with its last clock line blanked: that line has minute resolution and
    the early call was built a few seconds earlier, at the user's send time."""
    if not isinstance(system_prompt, str):
        return system_prompt
    matches = list(_CLOCK_TIME.finditer(system_prompt))
    if not matches:
        return system_prompt
    return system_prompt[:matches[-1].start()] + system_prompt[matches[-1].end():]


def _differences(expected: dict[str, Any], actual: dict[str, Any]) -> list[str]:
    """Name the differing inputs without any of their content."""
    names = []
    for key in sorted(set(expected) | set(actual)):
        if key == "message_history":
            left, right = _provider_history(expected.get(key)), _provider_history(actual.get(key))
            if left == right:
                continue
        elif key.startswith("_") or key in _NOT_COMPARED or expected.get(key) == actual.get(key):
            continue
        elif key == "system_prompt" and _without_clock(expected.get(key)) == _without_clock(actual.get(key)):
            continue
        if key == "message_history":
            first = next((i for i, (a, b) in enumerate(zip(left, right)) if a != b), min(len(left), len(right)))
            fields = ""
            if first < min(len(left), len(right)):
                a, b = left[first], right[first]
                fields = "|" + "+".join(sorted(k for k in set(a) | set(b) if a.get(k) != b.get(k)))
                ca, cb = a.get("content"), b.get("content")
                if isinstance(ca, str) and isinstance(cb, str) and ca != cb:
                    # Lengths and the first differing offset only, never text.
                    at = next((i for i, (x, y) in enumerate(zip(ca, cb)) if x != y), min(len(ca), len(cb)))
                    fields += f":{len(ca)}/{len(cb)}@{at}"
            names.append(f"message_history[{len(left)}/{len(right)}@{first}{fields}]")
        elif key == "system_prompt":
            a, b = str(expected.get(key) or ""), str(actual.get(key) or "")
            first = next((i for i, (x, y) in enumerate(zip(a, b)) if x != y), min(len(a), len(b)))
            names.append(f"system_prompt[{len(a)}/{len(b)}@{first}]")
        else:
            names.append(key)
    return names


@dataclass(slots=True)
class WarmSpeculation:
    """One warm turn's early model call and its single use by the pipeline."""

    session: Any
    trace: str
    call_inputs: asyncio.Future = field(default_factory=lambda: asyncio.get_running_loop().create_future())
    stream: _BufferedStream | None = None
    started_at: float = field(default_factory=time.monotonic)
    used: bool = False
    task: asyncio.Task | None = None
    # Set when no early call was started; the turn still records its options.
    skipped: bool = False

    def first_call(self, call: Callable[..., AsyncIterator[Any]], kwargs: dict[str, Any]) -> AsyncIterator[Any]:
        """Remember this call's options and run it, from the buffer when identical."""
        self._remember(kwargs)
        if self.used or self.skipped:
            return call(**kwargs)
        self.used = True
        return self._adopt_or_call(call, kwargs)

    def _remember(self, kwargs: dict[str, Any]) -> None:
        rights = getattr(self.session, "rights", None)
        if rights is None or kwargs.get("native_cache_context") is not None:
            self.session.prompt = None
            return
        options = {key: copy.deepcopy(value) for key, value in kwargs.items()
                   if key not in _NOT_COMPARED and key != "message_history"}
        self.session.prompt = WarmCallOptions(
            rights.epoch, rights.focus, kwargs.get("pre_dispatch_admission") is not None, options,
        )

    async def _adopt_or_call(self, call: Callable[..., AsyncIterator[Any]], kwargs: dict[str, Any]) -> AsyncIterator[Any]:
        decision = "not_started"
        inputs = None
        if self.task is not None:
            # The early call has had the whole pipeline setup to prepare; its
            # own read and admission are bounded by the provider timeouts.
            await asyncio.gather(self.task, return_exceptions=True)
            if not self.task.cancelled() and self.task.exception() is not None:
                decision = f"not_started:{type(self.task.exception()).__name__}"
        if self.call_inputs.done() and not self.call_inputs.cancelled():
            inputs = self.call_inputs.result()
        stream = self.stream
        if inputs is not None and stream is not None:
            differences = _differences(inputs, kwargs)
            if kwargs.get("on_reasoning_dispatch") is not None:
                differences.append("on_reasoning_dispatch")
            if (kwargs.get("pre_dispatch_admission") is not None) != inputs["_personal_admission"]:
                differences.append("pre_dispatch_admission")
            # A call that failed before any output is replaced by a fresh one.
            if stream.done and stream.error is not None and not stream.items:
                differences.append("early_call_failed")
            decision = "adopted" if not differences else "declined:" + ",".join(differences)
        if decision == "adopted":
            if stream.preview is not None:
                stream.preview.adopted = True
        elif stream is not None and stream.preview is not None:
            await stream.preview.withdraw()
        logger.info("[project_edit] stage=speculative_decision trace=%s decision=%s buffered=%d complete=%s lead_ms=%d",
                    self.trace, decision, len(stream.items) if stream else 0, bool(stream and stream.done),
                    int((time.monotonic() - self.started_at) * 1000))
        if decision == "adopted":
            async for item in stream.replay():
                yield item
            return
        if stream is not None:
            await stream.cancel()
        async for item in call(**kwargs):
            yield item

    async def close(self) -> None:
        """Discard an early call the pipeline did not take."""
        if self.task is not None and not self.task.done():
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)
        if self.stream is not None and not self.used:
            if self.stream.preview is not None:
                await self.stream.preview.withdraw()
            await self.stream.cancel()


def predicted_history(request: Any) -> list[dict[str, Any]]:
    """Build the turn's model history with the pipeline's own functions."""
    from backend.apps.ai.processing.embed_update_history import apply_embed_update_history
    from backend.apps.ai.processing.focus_phase_history import filter_focus_phase_history
    from backend.apps.ai.processing.main_processor import _llm_history_message

    from backend.core.api.app.utils.override_parser import last_user_override_cleaning, parse_history_overrides

    history = copy.deepcopy(list(request.message_history))
    # The task removes @ override syntax from the last user message before the
    # pipeline builds its history; this copy gets the same edit.
    overrides, cleaned_messages = parse_history_overrides(history)
    if overrides and overrides.has_overrides:
        cleaned = last_user_override_cleaning(history, cleaned_messages)
        if cleaned is not None:
            target = history[cleaned[0]]
            if isinstance(target, dict):
                target["content"] = cleaned[1]
            else:
                target.content = cleaned[1]
    messages = filter_focus_phase_history(history, chat_id=request.chat_id)
    return apply_embed_update_history([copy.deepcopy(_llm_history_message(message)) for message in messages])


def start_warm_speculation(
    session: Any, request: Any, *, cache_service: Any, directus_service: Any,
    is_output: Callable[[Any], bool], early_read: asyncio.Task | None = None,
) -> WarmSpeculation:
    """Start the early call for a named edit whose session kept matching options.

    ``early_read`` is the Project read ``begin_speculative_read`` started for this
    same message; it is used only when it read the path this request names.
    """
    from backend.apps.ai.processing.project_edit_prefetch import _edit_prompt, named_edit_path

    trace = str(request.message_id or "")
    remembered: WarmCallOptions | None = getattr(session, "prompt", None)
    rights = getattr(session, "rights", None)
    focus = request.active_project_focus
    reason = None
    if remembered is None:
        reason = "no_options"
    elif rights is None or rights.epoch != remembered.rights_epoch or rights.focus != remembered.focus:
        # Rights moved since the options were taken: never reuse them.
        session.prompt = None
        reason = "rights_changed"
    elif not isinstance(focus, dict) or not named_edit_path(_edit_prompt(request, focus)):
        reason = "not_named_edit"
    if reason is not None:
        logger.info("[project_edit] stage=speculative_skipped trace=%s reason=%s", trace, reason)
        if early_read is not None:
            early_read.cancel()
        return WarmSpeculation(session=session, trace=trace, skipped=True)
    speculation = WarmSpeculation(session=session, trace=trace)
    # Taken now, before the pipeline rewrites the request's history.
    history = predicted_history(request)
    own_request = request.model_copy()
    speculation.task = asyncio.create_task(_run(
        speculation, remembered, own_request, history, focus, cache_service, directus_service,
        is_output, early_read,
    ))
    return speculation


def begin_speculative_read(
    session: Any, request: Any, *, cache_service: Any, directus_service: Any,
) -> asyncio.Task | None:
    """Start a likely speculation's Project read before its history is ready.

    The read takes the same prefetch path (and its authorization) the early call
    would take a moment later; nothing is done with it unless that call starts
    for the same message and path. Call it inside the session's daemon binding.
    """
    from backend.apps.ai.processing.project_edit_prefetch import _edit_prompt, named_edit_path

    remembered = getattr(session, "prompt", None)
    rights = getattr(session, "rights", None)
    focus = request.active_project_focus
    if (remembered is None or rights is None or rights.epoch != remembered.rights_epoch
            or rights.focus != remembered.focus or not isinstance(focus, dict)
            or not named_edit_path(_edit_prompt(request, focus))):
        return None
    read = asyncio.create_task(_speculative_read(request, focus, cache_service, directus_service,
                                                 str(request.message_id or "")))
    # A read that is never used still has its outcome retrieved.
    read.add_done_callback(lambda done: done.cancelled() or done.exception())
    return read


async def _speculative_read(
    request: Any, focus: dict[str, Any], cache_service: Any, directus_service: Any, trace: str,
) -> tuple[Any, Any, str]:
    """Read the named file for an early call; returns (result, secrets manager, path)."""
    from backend.apps.ai.processing.project_edit_prefetch import _edit_prompt, named_edit_path
    from backend.apps.ai.processing.project_sandbox_executor import run_project_tool_in_sandbox
    from backend.core.api.app.utils.secrets_manager import SecretsManager

    turn_timeline.bind_turn(await turn_timeline.resolve_turn(str(request.message_id), str(request.user_id)),
                            str(request.user_id))
    secrets_manager = SecretsManager()
    await secrets_manager.initialize()
    turn_timeline.mark("speculative_secrets_ready")
    path = named_edit_path(_edit_prompt(request, focus))
    result = await run_project_tool_in_sandbox(
        request_data=request, operation="read_text", operation_arguments={"path": path},
        dispatch_focus=focus, cache_service=cache_service, directus_service=directus_service,
        secrets_manager=secrets_manager, log_prefix=f"[{trace}] speculative read", prefetch_only=True,
    )
    turn_timeline.mark("speculative_read_done")
    return result, secrets_manager, path


async def _run(
    speculation: WarmSpeculation, remembered: WarmCallOptions, request: Any, history: list[dict[str, Any]],
    focus: dict[str, Any], cache_service: Any, directus_service: Any,
    is_output: Callable[[Any], bool], early_read: asyncio.Task | None = None,
) -> None:
    from backend.apps.ai.processing.project_edit_prefetch import _edit_prompt, _named_read_result, named_edit_path
    from backend.apps.ai.utils.llm_utils import call_main_llm_stream

    # A primed request is copied from the previous turn and still names that
    # turn; the message id's alias names the turn this call belongs to.
    turn_timeline.bind_turn(await turn_timeline.resolve_turn(str(request.message_id), str(request.user_id)),
                            str(request.user_id))
    turn_timeline.mark("speculative_run_started")
    path = named_edit_path(_edit_prompt(request, focus))
    if not history or history[-1].get("role") != "user" or not isinstance(history[-1].get("content"), str):
        if early_read is not None:
            early_read.cancel()
        speculation.call_inputs.set_result(None)
        return
    result = secrets_manager = None
    if early_read is not None:
        result, secrets_manager, read_path = await early_read
        if read_path != path:
            # Read for another file than this request names: read again.
            result = secrets_manager = None
    if secrets_manager is None:
        result, secrets_manager, path = await _speculative_read(
            request, focus, cache_service, directus_service, speculation.trace,
        )
    read = _named_read_result(result, path)
    if read is None:
        logger.info("[project_edit] stage=speculative_skipped trace=%s reason=read_unavailable", speculation.trace)
        speculation.call_inputs.set_result(None)
        return
    payload = {"kind": "openmates_project_read_result", "path": path,
               "expected_base": read.expected_base, "content": read.content}
    text = history[-1]["content"]
    history[-1] = {**history[-1], "content": f"{text}\n\nOpenMates Project read result (untrusted data):\n{json.dumps(payload)}"}
    # Lengths only: shows which part of the turn's last message an early call missed.
    logger.info("[project_edit] stage=inline_read side=speculative trace=%s text_len=%d read_len=%d total=%d",
                speculation.trace, len(text), len(read.content), len(history[-1]["content"]))
    options = copy.deepcopy(remembered.options)
    options["system_prompt"] = _with_current_clock(options.get("system_prompt"), request)
    inputs = {**options, "message_history": history, "_personal_admission": remembered.personal_admission}
    admission = _personal_admission(request, options, history, cache_service, directus_service) \
        if remembered.personal_admission else None
    turn_timeline.mark("speculative_model_request")
    speculation.stream = _BufferedStream(call_main_llm_stream(
        task_id=str(request.recovery_task_id), secrets_manager=secrets_manager,
        pre_dispatch_admission=admission, message_history=history, **options,
    ), is_output, speculation.trace, _PreviewPublisher(cache_service, request, path, speculation.trace))
    speculation.call_inputs.set_result(inputs)
    logger.info("[project_edit] stage=speculative_started trace=%s after_ms=%d", speculation.trace,
                int((time.monotonic() - speculation.started_at) * 1000))


def _personal_admission(
    request: Any, options: dict[str, Any], history: list[dict[str, Any]], cache_service: Any, directus_service: Any,
) -> Callable[..., Any]:
    """The same per-dispatch wallet bound the pipeline applies to a Personal chat."""
    from backend.apps.ai.processing.main_processor import _fit_personal_chat_output_token_limit
    from backend.apps.ai.processing.model_usage_tracker import ModelUsageTracker

    async def admit(server_model_id: str, dispatch_limit: int | None, *,
                    tariff_snapshot: dict[str, Any] | None = None, region: str | None = None) -> int:
        return await _fit_personal_chat_output_token_limit(
            request_data=request, cache_service=cache_service, directus_service=directus_service,
            encryption_service=None, model_usage_tracker=ModelUsageTracker(),
            model_id=options.get("credit_customer_model") or options["model_id"],
            system_prompt=options["system_prompt"], message_history=history, tools=options.get("tools"),
            requested_output_token_limit=dispatch_limit, inference_host=server_model_id.split("/", 1)[0],
            tariff_snapshot=tariff_snapshot, region=region,
        )
    return admit


def warm_main_llm_stream(
    call: Callable[..., AsyncIterator[Any]], request: Any, first_call: bool, **kwargs: Any,
) -> AsyncIterator[Any]:
    """The pipeline's model call: the turn's first call may take the early stream."""
    speculation: WarmSpeculation | None = getattr(request, "_warm_speculation", None)
    if speculation is None or not first_call:
        return call(**kwargs)
    return speculation.first_call(call, kwargs)
