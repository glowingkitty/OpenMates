"""The ordinary worker sends immutable prose to the one live call owner."""
from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable, Mapping
import hashlib
from typing import Any

from backend.apps.ai.assistant_speech.call_mailbox import send_call_speech_command
from backend.apps.audio.assistant_speech.persistence import get_speech_segment
from backend.apps.audio.assistant_speech.realtime_turn import RealtimeTurnUnavailable


class RemoteCallSpeechTurn:
    """Keep the text stream on its worker while the call owns synthesis."""

    is_mock = False

    def __init__(self, *, request: Any, metadata: dict, profile: dict,
                 cache: Any, encryption: Any, directus: Any) -> None:
        self._request, self._metadata = request, metadata
        self._cache, self._encryption, self._directus = cache, encryption, directus
        identity = (
            f"{metadata['voice_call_id']}:{metadata['assistant_message_id']}:{metadata['source_version']}:"
            f"{profile['key']}:v3:turn-track"
        )
        self.track_id = hashlib.sha256(identity.encode()).hexdigest()
        self._opened: asyncio.Task[None] | None = None
        self._finish: asyncio.Task[None] | None = None
        self._seen: set[str] = set()
        self._registered: set[str] = set()

    async def _send(self, operation: str, **fields: Any) -> None:
        if not await send_call_speech_command(
            cache=self._cache, encryption=self._encryption, owner=self._request.user_id,
            chat_id=self._request.chat_id, call_id=self._request.voice_call_id,
            turn_id=self._request.voice_turn_id, operation=operation,
            contents={"assistant_id": self._metadata["assistant_message_id"], **fields},
        ):
            raise RealtimeTurnUnavailable("The call ended or could not accept speech")

    def prewarm(self) -> None:
        if self._opened is not None:
            return
        self._opened = asyncio.create_task(self._send(
            "open", mate_id=self._metadata["selected_mate_id"], language=self._metadata["language"],
            source_version=self._metadata["source_version"],
        ))
        self._opened.add_done_callback(lambda task: task.cancelled() or task.exception())

    async def prepare(self) -> None:
        self.prewarm()
        assert self._opened is not None
        await asyncio.shield(self._opened)

    def reusable_prewarm(self) -> bool:
        task = self._opened
        return task is not None and (not task.done() or (not task.cancelled() and task.exception() is None))

    def has_queued_speech(self) -> bool:
        return bool(self._seen)

    async def enqueue(self, segment: Mapping[str, object], *,
                      register: Callable[[], Awaitable[None]] | None = None) -> None:
        await self.prepare()
        segment_id = str(segment["segment_id"])
        if segment_id not in self._seen:
            self._seen.add(segment_id)
            submitted = False
            try:
                await self._send("clause", segment=dict(segment))
                submitted = True
            finally:
                if not submitted:
                    self._seen.discard(segment_id)
        if register is not None and segment_id not in self._registered:
            self._registered.add(segment_id)
            registered = False
            try:
                await register()
                registered = True
            finally:
                if not registered:
                    self._registered.discard(segment_id)

    def finish_input(self) -> None:
        if self._finish is None and self._seen:
            self._finish = asyncio.create_task(self._send("finish"))
            self._finish.add_done_callback(lambda task: task.cancelled() or task.exception())

    async def finish_registration(self) -> bool:
        if not self._seen:
            return True
        try:
            async with asyncio.timeout(3):
                while True:
                    if await get_speech_segment(self._directus, self.track_id) is not None:
                        return True
                    await asyncio.sleep(0.1)
        except TimeoutError:
            return False

    async def wait(self) -> None:
        if self._finish is not None:
            await asyncio.gather(self._finish, return_exceptions=True)

    async def cancel(self, *, timed_out: bool = False) -> None:
        if self._opened is not None and (self._finish is None or timed_out):
            await asyncio.gather(self._opened, return_exceptions=True)
            try:
                await self._send("cancel")
            except RealtimeTurnUnavailable:
                pass
