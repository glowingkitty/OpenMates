import asyncio
import hashlib
import hmac
import logging
import secrets
from collections import OrderedDict
from fastapi import WebSocket
from starlette.websockets import WebSocketDisconnect, WebSocketState
from typing import Awaitable, Callable, Dict, Tuple, Optional

logger = logging.getLogger(__name__)
VOLATILE_AI_LIVE_PREFIX = "volatile_ai_live:v1:"
VOLATILE_AI_LIVE_TTL_SECONDS = 90
MAX_INCOGNITO_CHATS = 2000


def volatile_ai_live_key(session_nonce: str) -> str:
    return f"{VOLATILE_AI_LIVE_PREFIX}{session_nonce}"


async def register_volatile_ai_live_session(
    cache_service: object, session_nonce: str, owner_user_id: str,
) -> bool:
    """Publish content-free presence only after authenticated socket creation."""
    client = await cache_service.client
    if client is None:
        return False
    owner_hash = hashlib.sha256(owner_user_id.encode()).hexdigest()
    created = await client.set(
        volatile_ai_live_key(session_nonce),
        owner_hash,
        ex=VOLATILE_AI_LIVE_TTL_SECONDS,
        nx=True,
    )
    return bool(created)


async def refresh_volatile_ai_live_session(
    cache_service: object, session_nonce: str, owner_user_id: str,
) -> bool:
    """Refresh only the exact server-minted nonce and authenticated owner."""
    client = await cache_service.client
    if client is None:
        return False
    key = volatile_ai_live_key(session_nonce)
    stored = await client.get(key)
    if isinstance(stored, bytes):
        stored = stored.decode("utf-8")
    owner_hash = hashlib.sha256(owner_user_id.encode()).hexdigest()
    if not isinstance(stored, str) or not hmac.compare_digest(stored, owner_hash):
        return False
    return bool(await client.expire(key, VOLATILE_AI_LIVE_TTL_SECONDS))


async def revoke_volatile_ai_live_session(
    cache_service: object, session_nonce: str,
) -> None:
    client = await cache_service.client
    if client is not None:
        await client.delete(volatile_ai_live_key(session_nonce))


def permits_canonical_embed_write(
    *, supports_receipts: bool, supports_typed_outputs: bool, recovery_record_id: object,
) -> bool:
    """Require receipt semantics for every WS embed write and typed semantics for recovery."""
    return supports_receipts and (not recovery_record_id or supports_typed_outputs)


def should_rediscover_recovery_on_lifecycle(
    *, is_foreground: bool, was_foreground: bool, lifecycle_seen: bool,
) -> bool:
    """Reconnects need one ACK-first scan even when the socket defaulted foreground."""
    return is_foreground and (not lifecycle_seen or not was_foreground)


def _safe_message_summary(message: object) -> str:
    """Return metadata-only message summary for logs."""
    if isinstance(message, dict):
        keys = sorted(message.keys())
        return f"keys={keys}, key_count={len(keys)}"
    if isinstance(message, list):
        return f"list_len={len(message)}"
    return f"type={type(message).__name__}"


def _ws_is_live(websocket: WebSocket) -> bool:
    """
    True iff the server-side application state of the WebSocket is still
    CONNECTED. During the 30s disconnect grace period the ws stays in
    active_connections but Starlette has already closed the transport —
    calling send_json() then raises RuntimeError('Unexpected ASGI message
    "websocket.send", after sending "websocket.close"...'). Callers must
    check this before broadcasting to avoid the race.
    """
    try:
        return websocket.application_state == WebSocketState.CONNECTED
    except Exception:
        return False


def is_closed_ws_error(exc: BaseException) -> bool:
    """
    Identifies the benign race where a broadcast reached a ws that was
    already closed (grace-period remnant). Logged at DEBUG — not an error.
    """
    if isinstance(exc, WebSocketDisconnect):
        return True
    if isinstance(exc, RuntimeError):
        msg = str(exc)
        return (
            "Unexpected ASGI message" in msg
            or "websocket.close" in msg
            or "response already completed" in msg
            or msg == 'Cannot call "send" once a close message has been sent.'
        )
    return False


def _ws_error_metadata(exc: BaseException) -> dict[str, str | int]:
    """Keep blank transport errors identifiable without logging private values."""
    metadata: dict[str, str | int] = {"exception_type": type(exc).__name__}
    if isinstance(exc, WebSocketDisconnect) and isinstance(exc.code, int):
        metadata["close_code"] = exc.code
    return metadata


# Stores of ConnectionManager that hold what the socket serving a route can do.
ROUTE_CAPABILITY_STORES = (
    "task_update_job_capability",
    "chat_metadata_recovery_capability",
    "project_file_job_capability",
    "project_create_capability",
    "project_create_location_capability",
    "plan_create_capability",
    "remote_command_job_capability",
    "memory_write_job_capability",
    "chat_orchestration_job_capability",
    "storage_archive_capability",
    "canonical_embed_receipt_capability",
    "typed_recovery_output_capability",
    "empty_call_cleanup_capability",
)


class ConnectionManager:
    """
    Manages WebSocket connections with support for multiple browser instances per device.
    
    Dual-Hash Architecture:
        1. Device Hash (without sessionId): SHA256(OS:Country:UserID)
           - Used for: Device verification, "new device" email detection
           - Stored in: Directus user_devices table
           - Persists across browser sessions on same physical device
        
        2. Connection Hash (with sessionId): SHA256(OS:Country:UserID:SessionID)
           - Used for: WebSocket connection routing (stored as device_fingerprint_hash key)
           - SessionID: UUID generated per browser document and reused on reconnect
           - Each browser instance (Arc, Firefox, Chrome) = unique connection hash
           - Allows multiple instances on same physical device without conflicts
    
    Connection Structure:
        - active_connections: {user_id: {connection_hash: WebSocket}}
        - Each connection_hash = one specific browser instance
        - Example: Arc = connection_hash_A, Firefox = connection_hash_B on same device
        - Both coexist independently without connection overwrites
        - Each receives its own ping/pong and messages
    """
    GRACE_PERIOD_SECONDS = 30  # 30 seconds grace period

    def __init__(self):
        # Structure: {user_id: {device_fingerprint_hash: WebSocket}}
        # Each browser document has a unique WebSocket routing ID.
        # Example: {user123: {hash_arc: ws_arc, hash_firefox: ws_firefox}}
        self.active_connections: Dict[str, Dict[str, WebSocket]] = {}
        # Authenticated ledger identity per live route. Never comes from the
        # caller-controlled WebSocket sessionId query parameter.
        self.logical_session_per_connection: Dict[Tuple[str, str], str] = {}
        # Structure: {websocket_id: (user_id, device_fingerprint_hash)} for reverse lookup
        self.reverse_lookup: Dict[int, Tuple[str, str]] = {}
        # Structure: {(user_id, device_fingerprint_hash): chat_id} to track active chat per device
        self.active_chat_per_connection: Dict[Tuple[str, str], Optional[str]] = {}
        # Structure: {(user_id, device_fingerprint_hash): bool} tracks whether
        # a client is foregrounded and able to consume plaintext AI completions.
        self.connection_foreground_state: Dict[Tuple[str, str], bool] = {}
        # Structure: {(user_id, device_fingerprint_hash): bool} tracks clients
        # that implement client-encrypted task update job claim/persist.
        self.task_update_job_capability: Dict[Tuple[str, str], bool] = {}
        self.chat_metadata_recovery_capability: Dict[Tuple[str, str], bool] = {}
        # Clients that can execute Project file operations for their currently
        # assigned chat. Capability alone never grants Project authority.
        self.project_file_job_capability: Dict[Tuple[str, str], bool] = {}
        # Executes openmates.project_create_request (assistant-inferred Project creation).
        self.project_create_capability: Dict[Tuple[str, str], bool] = {}
        self.project_create_location_capability: Dict[Tuple[str, str], bool] = {}
        # Executes openmates.plan_create_request (assistant-requested Plan creation).
        self.plan_create_capability: Dict[Tuple[str, str], bool] = {}
        # Clients that implement reviewed, client-encrypted remote commands.
        self.remote_command_job_capability: Dict[Tuple[str, str], bool] = {}
        # Clients that encrypt and store assistant-written personal Memories (memory_write_tool.py).
        self.memory_write_job_capability: Dict[Tuple[str, str], bool] = {}
        # Clients that run chat orchestration jobs (start/read/send spawned main chats).
        self.chat_orchestration_job_capability: Dict[Tuple[str, str], bool] = {}
        self.storage_archive_capability: Dict[Tuple[str, str], bool] = {}
        self.storage_archive_dispatch_guard_installed = False
        self.canonical_embed_receipt_capability: Dict[Tuple[str, str], bool] = {}
        self.typed_recovery_output_capability: Dict[Tuple[str, str], bool] = {}
        self.empty_call_cleanup_capability: Dict[Tuple[str, str], bool] = {}
        self.empty_call_cleanup_gates: Dict[str, asyncio.Lock] = {}
        # Nonces are bound to one concrete WebSocket object. Reconnection never
        # inherits the old socket's volatile execution authority.
        self.volatile_session_nonce_by_ws: Dict[int, str] = {}
        self.confirmed_volatile_session_ws: set[int] = set()
        self.volatile_session_revoker_by_ws: Dict[
            int, Callable[[str], Awaitable[None]]
        ] = {}
        # Structure: {(user_id, device_fingerprint_hash): asyncio.Task} for disconnect grace period tasks
        self.grace_period_tasks: Dict[Tuple[str, str], asyncio.Task] = {}
        # Replaced sockets of one route that were still open when replaced.
        # Authentication latency varies, so an attempt the client already
        # superseded can register after the socket the client keeps. When the
        # registered socket then closes, the newest still-open standby takes
        # over the route immediately instead of a 30 s grace-period gap.
        self.standby_connections: Dict[Tuple[str, str], list[WebSocket]] = {}
        self.standby_lookup: Dict[int, Tuple[str, str]] = {}
        # (user_id, chat_id) of an Incognito chat -> the connection that asks in it.
        # In memory only and bounded: an Incognito chat is written down nowhere.
        self.incognito_connection_by_chat: OrderedDict[Tuple[str, str], str] = OrderedDict()
        # What each open socket declared when it connected, by capability store name.
        # A route has the capabilities of the socket that serves it, so a socket
        # that takes the route over brings its own back.
        self.capabilities_by_ws: Dict[int, Dict[str, bool]] = {}

    def note_chat_sender(
        self, user_id: str, chat_id: object, device_fingerprint_hash: str, *, is_incognito: bool,
    ) -> None:
        """Remember which connection asks in an Incognito chat; an ordinary question clears the mark."""
        if not isinstance(chat_id, str) or not chat_id:
            return
        key = (user_id, chat_id)
        self.incognito_connection_by_chat.pop(key, None)
        if is_incognito:
            self.incognito_connection_by_chat[key] = device_fingerprint_hash
            while len(self.incognito_connection_by_chat) > MAX_INCOGNITO_CHATS:
                self.incognito_connection_by_chat.popitem(last=False)

    def _belongs_to_other_incognito_connection(
        self, user_id: str, device_fingerprint_hash: str, message: object,
    ) -> bool:
        """Whether a message of an Incognito chat is meant for another, still open connection.

        If the asking connection is gone, every connection gets the message as
        before: its client may have come back under a new id, and clients that do
        not hold the chat discard it.
        """
        if not self.incognito_connection_by_chat or not isinstance(message, dict):
            return False
        payload = message.get("payload")
        chat_id = (payload.get("chat_id") if isinstance(payload, dict) else None) or message.get("chat_id")
        if not isinstance(chat_id, str):
            return False
        asking = self.incognito_connection_by_chat.get((user_id, chat_id))
        if asking is None or asking == device_fingerprint_hash:
            return False
        websocket = self.active_connections.get(user_id, {}).get(asking)
        return websocket is not None and _ws_is_live(websocket)

    def empty_call_cleanup_gate(self, user_id: str) -> asyncio.Lock:
        # Keep lock identity stable even when the final socket disconnects.
        return self.empty_call_cleanup_gates.setdefault(user_id, asyncio.Lock())

    async def connect(
        self,
        websocket: WebSocket,
        user_id: str,
        device_fingerprint_hash: str,
        *,
        logical_session_id: str | None = None,
        supports_task_update_jobs: bool = False,
        supports_chat_metadata_recovery: bool = False,
        supports_project_file_jobs: bool = False,
        supports_project_create_requests: bool = False,
        supports_project_create_location_picker: bool = False,
        supports_plan_create_requests: bool = False,
        supports_remote_command_jobs: bool = False,
        supports_memory_write_jobs: bool = False,
        supports_chat_orchestration_jobs: bool = False,
        supports_storage_archive: bool = False,
        supports_canonical_embed_receipts: bool = False,
        supports_typed_recovery_outputs: bool = False,
        supports_empty_call_cleanup: bool = False,
        volatile_session_revoker: Callable[[str], Awaitable[None]] | None = None,
    ):
        await websocket.accept()
        connection_key = (user_id, device_fingerprint_hash)
        new_ws_id = id(websocket)

        # Cancel pending disconnect task if client reconnects within grace period
        if connection_key in self.grace_period_tasks:
            task = self.grace_period_tasks.pop(connection_key)
            task.cancel()
            logger.debug(f"Reconnected: User {user_id}, Device {device_fingerprint_hash}. Pending disconnect cancelled.")

        async with self.empty_call_cleanup_gate(user_id):
            if user_id not in self.active_connections:
                self.active_connections[user_id] = {}
            # Read the replaced socket only here, with no await before the new one is
            # stored: of several sockets registering at once none may drop another
            # that is still open, or its page would get no answer any more.
            replaced = self.active_connections[user_id].get(device_fingerprint_hash)
            if replaced is websocket:
                replaced = None
            if replaced is not None and self.reverse_lookup.pop(id(replaced), None) is not None:
                logger.debug(f"Cleaned up reverse_lookup for old ws_id {id(replaced)} during connect.")
                if _ws_is_live(replaced):
                    self.standby_connections.setdefault(connection_key, []).append(replaced)
                    self.standby_lookup[id(replaced)] = connection_key
            self.empty_call_cleanup_capability[connection_key] = supports_empty_call_cleanup
            self.active_connections[user_id][device_fingerprint_hash] = websocket
            self.reverse_lookup[new_ws_id] = connection_key
        if logical_session_id:
            self.logical_session_per_connection[connection_key] = logical_session_id
        else:
            self.logical_session_per_connection.pop(connection_key, None)
        
        # Preserve active chat if connection_key already exists (reconnection)
        if connection_key not in self.active_chat_per_connection:
            self.active_chat_per_connection[connection_key] = None # Initially no active chat for a brand new connection
            logger.debug(f"WebSocket connected: User {user_id}, Device {device_fingerprint_hash}. Initial active chat: None.")
        else:
            logger.debug(f"WebSocket re-established: User {user_id}, Device {device_fingerprint_hash}. Active chat: {self.active_chat_per_connection[connection_key]}.")
        self.connection_foreground_state[connection_key] = True
        self.task_update_job_capability[connection_key] = supports_task_update_jobs
        self.chat_metadata_recovery_capability[connection_key] = supports_chat_metadata_recovery
        self.project_file_job_capability[connection_key] = supports_project_file_jobs
        self.project_create_capability[connection_key] = supports_project_create_requests
        self.project_create_location_capability[connection_key] = supports_project_create_location_picker
        self.plan_create_capability[connection_key] = supports_plan_create_requests
        self.remote_command_job_capability[connection_key] = supports_remote_command_jobs
        self.memory_write_job_capability[connection_key] = supports_memory_write_jobs
        self.chat_orchestration_job_capability[connection_key] = supports_chat_orchestration_jobs
        self.storage_archive_capability[connection_key] = supports_storage_archive
        self.canonical_embed_receipt_capability[connection_key] = supports_canonical_embed_receipts
        self.typed_recovery_output_capability[connection_key] = supports_typed_recovery_outputs
        self.capabilities_by_ws[new_ws_id] = {
            name: getattr(self, name)[connection_key] for name in ROUTE_CAPABILITY_STORES
        }
        session_nonce = secrets.token_urlsafe(32)
        self.volatile_session_nonce_by_ws[new_ws_id] = session_nonce
        if volatile_session_revoker is not None:
            self.volatile_session_revoker_by_ws[new_ws_id] = volatile_session_revoker
        if replaced is not None:
            # It lost its route above, so it can no longer confirm its nonce.
            try:
                await self.revoke_volatile_session(replaced)
            except Exception:
                # The old nonce remains bounded by its Redis TTL and workers
                # fail closed while Redis is unavailable. Do not strand
                # ordinary saved-chat WebSocket access during that outage.
                logger.warning(
                    "Could not revoke replaced volatile AI live session",
                    exc_info=True,
                )
        return session_nonce

    def confirm_volatile_session(self, websocket: WebSocket, session_nonce: str) -> bool:
        ws_id = id(websocket)
        connection_key = self.reverse_lookup.get(ws_id)
        if (
            connection_key is None
            or self.volatile_session_nonce_by_ws.get(ws_id) != session_nonce
            or self.active_connections.get(connection_key[0], {}).get(connection_key[1])
            is not websocket
            or not _ws_is_live(websocket)
        ):
            return False
        self.confirmed_volatile_session_ws.add(ws_id)
        return True

    def mark_volatile_session_unavailable(self, websocket: WebSocket) -> None:
        self.confirmed_volatile_session_ws.discard(id(websocket))

    def get_volatile_session_nonce(
        self, user_id: str, device_fingerprint_hash: str,
    ) -> str | None:
        websocket = self.active_connections.get(user_id, {}).get(device_fingerprint_hash)
        if websocket is None or not _ws_is_live(websocket):
            return None
        ws_id = id(websocket)
        if ws_id not in self.confirmed_volatile_session_ws:
            return None
        return self.volatile_session_nonce_by_ws.get(ws_id)

    def _pop_volatile_session(
        self, websocket: WebSocket,
    ) -> tuple[str | None, Callable[[str], Awaitable[None]] | None]:
        ws_id = id(websocket)
        self.confirmed_volatile_session_ws.discard(ws_id)
        return (
            self.volatile_session_nonce_by_ws.pop(ws_id, None),
            self.volatile_session_revoker_by_ws.pop(ws_id, None),
        )

    async def revoke_volatile_session(self, websocket: WebSocket) -> None:
        nonce, revoker = self._pop_volatile_session(websocket)
        if nonce is not None and revoker is not None:
            await revoker(nonce)

    @staticmethod
    def _log_volatile_revoke_result(task: asyncio.Task) -> None:
        try:
            task.result()
        except asyncio.CancelledError:
            return
        except Exception:
            logger.warning("Could not revoke volatile AI live session", exc_info=True)

    def disconnect(self, websocket: WebSocket, reason: str = "Unknown"):
        nonce, revoker = self._pop_volatile_session(websocket)
        if nonce is not None and revoker is not None:
            task = asyncio.create_task(revoker(nonce))
            task.add_done_callback(self._log_volatile_revoke_result)
        ws_id = id(websocket)
        self.capabilities_by_ws.pop(ws_id, None)
        standby_key = self.standby_lookup.pop(ws_id, None)
        if standby_key is not None:
            remaining = [ws for ws in self.standby_connections.get(standby_key, []) if ws is not websocket]
            if remaining:
                self.standby_connections[standby_key] = remaining
            else:
                self.standby_connections.pop(standby_key, None)
            logger.debug(f"Standby WebSocket {ws_id} closed (reason: {reason}); its route is unchanged.")
            return
        if ws_id not in self.reverse_lookup:
            # This can happen if disconnect is called multiple times for the same ws_id after it's been processed by the first call
            # or if the websocket was never fully registered in reverse_lookup.
            logger.debug(f"WebSocket {ws_id} not in reverse_lookup during disconnect attempt (reason: {reason}). Already processed or never fully connected.")
            return

        user_id, device_fingerprint_hash = self.reverse_lookup[ws_id] # Don't pop yet, _finalize_disconnect will handle it
        connection_key = (user_id, device_fingerprint_hash)
        if self._promote_standby(connection_key, websocket):
            return

        if connection_key in self.grace_period_tasks and self.grace_period_tasks[connection_key].done() is False:
            logger.debug(f"Disconnect for {user_id}/{device_fingerprint_hash} (ws_id: {ws_id}, reason: {reason}) called while already in grace period. Timer will continue.")
            return

        logger.debug(f"WebSocket {ws_id} for {user_id}/{device_fingerprint_hash} disconnected (reason: {reason}). Starting grace period of {self.GRACE_PERIOD_SECONDS}s for session removal.")
        
        # Schedule the finalization of the disconnect
        # Pass the original ws_id that initiated this disconnect sequence
        task = asyncio.create_task(self._schedule_finalize_disconnect(user_id, device_fingerprint_hash, ws_id, reason))
        self.grace_period_tasks[connection_key] = task

    def _promote_standby(self, connection_key: Tuple[str, str], closing: WebSocket) -> bool:
        """Hand the route to the newest still-open standby socket, if any.

        Only the registered socket of a route can trigger this. Closed standby
        entries are discarded. The active chat and the foreground state belong to
        the route and stay as they are. The capabilities are those the successor
        declared: the closing socket overwrote them when it registered.
        """
        user_id, device_fingerprint_hash = connection_key
        if self.active_connections.get(user_id, {}).get(device_fingerprint_hash) is not closing:
            return False
        standby = self.standby_connections.pop(connection_key, [])
        successor = None
        while standby:
            candidate = standby.pop()
            self.standby_lookup.pop(id(candidate), None)
            if _ws_is_live(candidate):
                successor = candidate
                break
        if standby:
            self.standby_connections[connection_key] = standby
        if successor is None:
            return False
        self.reverse_lookup.pop(id(closing), None)
        self.active_connections[user_id][device_fingerprint_hash] = successor
        self.reverse_lookup[id(successor)] = connection_key
        for name, supported in self.capabilities_by_ws.get(id(successor), {}).items():
            getattr(self, name)[connection_key] = supported
        logger.info(
            "WebSocket route %s/%s moved from closed ws_id %s to open standby ws_id %s",
            user_id, device_fingerprint_hash[:8], id(closing), id(successor),
        )
        return True

    async def _schedule_finalize_disconnect(self, user_id: str, device_fingerprint_hash: str, original_ws_id: int, disconnect_reason: str):
        connection_key = (user_id, device_fingerprint_hash)
        try:
            await asyncio.sleep(self.GRACE_PERIOD_SECONDS)
            # Check if the task was cancelled just before _finalize_disconnect is called
            # This check is somewhat redundant if the cancel happens during sleep, but good for clarity
            if connection_key not in self.grace_period_tasks or self.grace_period_tasks[connection_key].cancelled():
                 logger.debug(f"Finalize disconnect task for {user_id}/{device_fingerprint_hash} (original ws_id: {original_ws_id}, reason: {disconnect_reason}) was cancelled before finalization logic.")
                 return # Task was cancelled, likely by a reconnect

            logger.debug(f"Grace period ended for {user_id}/{device_fingerprint_hash} (original ws_id: {original_ws_id}, reason: {disconnect_reason}). Finalizing disconnect.")
            await self._finalize_disconnect(user_id, device_fingerprint_hash, original_ws_id)
        except asyncio.CancelledError:
            logger.debug(f"Finalize disconnect task for {user_id}/{device_fingerprint_hash} (original ws_id: {original_ws_id}, reason: {disconnect_reason}) was cancelled (likely due to reconnect).")
        finally:
            # Ensure task is removed from tracking if it completes or is cancelled here
            # This handles the case where the task is cancelled *after* the check above but *before* pop
            self.grace_period_tasks.pop(connection_key, None)

    async def _finalize_disconnect(self, user_id: str, device_fingerprint_hash: str, ws_id_to_finalize: int):
        connection_key = (user_id, device_fingerprint_hash)

        # Critical check: Only proceed if the websocket that triggered this finalization
        # is still the one associated with this connection_key in active_connections.
        # If a new websocket has taken over (reconnect), we should not tear down the session.
        current_ws_object_in_active_connections = self.active_connections.get(user_id, {}).get(device_fingerprint_hash)
        
        if current_ws_object_in_active_connections and id(current_ws_object_in_active_connections) != ws_id_to_finalize:
            logger.debug(f"Finalize disconnect for {user_id}/{device_fingerprint_hash}: Original ws_id {ws_id_to_finalize} was replaced by new ws_id {id(current_ws_object_in_active_connections)}. Session preserved. Cleaning up reverse_lookup for old ws_id {ws_id_to_finalize} if present.")
            if ws_id_to_finalize in self.reverse_lookup and self.reverse_lookup[ws_id_to_finalize] == connection_key:
                del self.reverse_lookup[ws_id_to_finalize]
            return # Session is active with a new websocket, do not remove from active_connections or active_chat

        # If we reach here, either:
        # 1. The websocket in active_connections is the same one that disconnected (ws_id_to_finalize).
        # 2. There's no websocket in active_connections for this user/device (already cleaned up or never reconnected).

        # Clean up reverse_lookup for the specific WebSocket instance that triggered this process
        if ws_id_to_finalize in self.reverse_lookup and self.reverse_lookup[ws_id_to_finalize] == connection_key:
            del self.reverse_lookup[ws_id_to_finalize]
            logger.debug(f"Finalized: Removed ws_id {ws_id_to_finalize} from reverse_lookup for {user_id}/{device_fingerprint_hash}.")
        
        # Clean up active_connections and active_chat_per_connection
        user_connections = self.active_connections.get(user_id)
        if user_connections and device_fingerprint_hash in user_connections:
            # Ensure we are removing the correct websocket instance if it's still there
            if id(user_connections[device_fingerprint_hash]) == ws_id_to_finalize:
                del user_connections[device_fingerprint_hash]
                logger.debug(f"Finalized: WebSocket session removed for User {user_id}, Device {device_fingerprint_hash} (ws_id: {ws_id_to_finalize}) after grace period.")
                if not user_connections:
                    del self.active_connections[user_id]
                    logger.debug(f"Finalized: Removed user {user_id} from active_connections as no devices are left after grace period.")
                
                # Clean up active chat tracking only if we actually removed the connection
                if connection_key in self.active_chat_per_connection:
                    del self.active_chat_per_connection[connection_key]
                    logger.debug(f"Finalized: Cleared active chat tracking for {user_id}/{device_fingerprint_hash} (ws_id: {ws_id_to_finalize}) after grace period.")
                self.connection_foreground_state.pop(connection_key, None)
                self.logical_session_per_connection.pop(connection_key, None)
                self.task_update_job_capability.pop(connection_key, None)
                self.chat_metadata_recovery_capability.pop(connection_key, None)
                self.project_file_job_capability.pop(connection_key, None)
                self.project_create_capability.pop(connection_key, None)
                self.project_create_location_capability.pop(connection_key, None)
                self.plan_create_capability.pop(connection_key, None)
                self.remote_command_job_capability.pop(connection_key, None)
                self.memory_write_job_capability.pop(connection_key, None)
                self.chat_orchestration_job_capability.pop(connection_key, None)
                self.storage_archive_capability.pop(connection_key, None)
                self.canonical_embed_receipt_capability.pop(connection_key, None)
                self.typed_recovery_output_capability.pop(connection_key, None)
                self.empty_call_cleanup_capability.pop(connection_key, None)
            else:
                # This case should ideally be caught by the check at the beginning of this method.
                logger.warning(f"Finalize disconnect for {user_id}/{device_fingerprint_hash}: ws_id {ws_id_to_finalize} was expected, but found ws_id {id(user_connections[device_fingerprint_hash])}. Session might have been rapidly replaced. Reverse lookup for {ws_id_to_finalize} cleaned if it was still pointing here.")
        else:
            # Connection was already removed from active_connections or user_id not found.
            # This can happen if _finalize_disconnect is called for an old ws_id after a new one reconnected and then also disconnected,
            # leading to its own finalization path that might have already cleaned up the user entry.
            logger.debug(f"Finalize disconnect for {user_id}/{device_fingerprint_hash} (ws_id: {ws_id_to_finalize}): Connection not found in active_connections. It might have been fully cleaned up by another process or a subsequent reconnect/disconnect cycle.")
            # Still ensure active_chat_per_connection is cleaned if it somehow lingers for this key
            if connection_key in self.active_chat_per_connection:
                 # This is a safeguard; ideally, it's cleaned when the actual connection is removed.
                 # Only remove if no current websocket is associated with this key.
                if not (self.active_connections.get(user_id, {}).get(device_fingerprint_hash)):
                    del self.active_chat_per_connection[connection_key]
                    logger.debug(f"Finalized: Cleared lingering active chat tracking for {user_id}/{device_fingerprint_hash} as no active connection exists.")
                self.connection_foreground_state.pop(connection_key, None)
                if not self.active_connections.get(user_id, {}).get(device_fingerprint_hash):
                    self.logical_session_per_connection.pop(connection_key, None)
                self.task_update_job_capability.pop(connection_key, None)
                self.chat_metadata_recovery_capability.pop(connection_key, None)
                self.project_file_job_capability.pop(connection_key, None)
                self.project_create_capability.pop(connection_key, None)
                self.project_create_location_capability.pop(connection_key, None)
                self.plan_create_capability.pop(connection_key, None)
                self.remote_command_job_capability.pop(connection_key, None)
                self.memory_write_job_capability.pop(connection_key, None)
                self.chat_orchestration_job_capability.pop(connection_key, None)
                self.storage_archive_capability.pop(connection_key, None)

    async def send_personal_message(
        self, message: dict, user_id: str, device_fingerprint_hash: str,
        *, expected_websocket: WebSocket | None = None,
    ) -> bool:
        if self._belongs_to_other_incognito_connection(user_id, device_fingerprint_hash, message):
            return False
        # Snapshot once. A bound producer may write only its original live
        # connection, never whatever replacement now occupies the same route.
        websocket = self.active_connections.get(user_id, {}).get(device_fingerprint_hash)
        if expected_websocket is not None and websocket is not expected_websocket:
            return False
        if websocket:
            # Skip silently if the server-side socket has already transitioned
            # to DISCONNECTED (30s grace period remnant). Trying to send_json
            # on a closed ws raises the "Unexpected ASGI message" RuntimeError.
            if not _ws_is_live(websocket):
                logger.debug(
                    f"Skipped personal message for {user_id}/{device_fingerprint_hash}: "
                    f"ws already closed (grace period). Triggering disconnect cleanup."
                )
                self.disconnect(websocket, reason="ws already closed when sending")
                return False
            try:
                await websocket.send_json(message)
                if (expected_websocket is not None
                        and self.active_connections.get(user_id, {}).get(device_fingerprint_hash) is not websocket):
                    return False
                logger.debug(
                    f"Sent message to User {user_id}, Device {device_fingerprint_hash} "
                    f"(message_summary={_safe_message_summary(message)})"
                )
                return True
            except Exception as e: # Catch any exception during send
                if isinstance(message, dict) and message.get("type") == "assistant_speech_audio":
                    log_send_failure = logger.debug if is_closed_ws_error(e) else logger.error
                    log_send_failure(
                        "WebSocket send failed category=transient_speech_audio exception_type=%s",
                        type(e).__name__, extra=_ws_error_metadata(e),
                    )
                elif is_closed_ws_error(e):
                    logger.debug(
                        f"Send raced with close for {user_id}/{device_fingerprint_hash} "
                        f"(ws_id: {id(websocket)}): {e}. Disconnecting.",
                        extra=_ws_error_metadata(e),
                    )
                else:
                    logger.error(f"Error sending message to User {user_id}, Device {device_fingerprint_hash} (ws_id: {id(websocket)}): {e}. Initiating disconnect process.", extra=_ws_error_metadata(e))
                # The awaited write may have raced with reconnect. Never let
                # an old transport failure clean up the replacement connection.
                if self.active_connections.get(user_id, {}).get(device_fingerprint_hash) is websocket:
                    self.disconnect(websocket, reason=f"Send error: {type(e).__name__}")
                return False
        else:
            logger.warning(f"Attempted to send personal message to {user_id}/{device_fingerprint_hash}, but no active WebSocket found (possibly in grace period or fully disconnected).")
            return False

    async def send_request_receipt(
        self, message: dict, user_id: str, device_fingerprint_hash: str,
        *, websocket: WebSocket,
    ) -> bool:
        """Reply to the authenticated requester even if its route has a newer socket."""
        active = self.active_connections.get(user_id, {}).get(device_fingerprint_hash)
        if active is websocket:
            return await self.send_personal_message(
                message, user_id, device_fingerprint_hash, expected_websocket=websocket,
            )
        if self.standby_lookup.get(id(websocket)) != (user_id, device_fingerprint_hash):
            return False
        if not _ws_is_live(websocket):
            self.disconnect(websocket, reason="request receipt on closed standby")
            return False
        try:
            await websocket.send_json(message)
        except (RuntimeError, WebSocketDisconnect) as exc:
            if not is_closed_ws_error(exc):
                raise
            self.disconnect(websocket, reason="standby closed while sending request receipt")
            return False
        return True

    async def broadcast_to_user(self, message: dict, user_id: str, exclude_device_hash: str = None):
        """Sends a message to all connected devices for a specific user, optionally excluding one."""
        if user_id in self.active_connections:
            # Create a list of tasks to send messages concurrently
            tasks = []
            websockets_to_send = [] # Keep track of websockets we attempt to send to
            stale_websockets = []  # Grace-period remnants to clean up after iteration

            # Iterate safely over a copy of items in case disconnect modifies the dict
            for device_hash, websocket in list(self.active_connections[user_id].items()):
                if device_hash == exclude_device_hash:
                    continue
                if self._belongs_to_other_incognito_connection(user_id, device_hash, message):
                    continue
                outbound = message
                if (message.get("type") == "chat_deleted"
                    and isinstance(message.get("payload", {}).get("empty_call_cleanup"), dict)
                    and self.empty_call_cleanup_capability.get((user_id, device_hash)) is not True):
                    # CLI/TUI/native clients lack the guarded local handler. The
                    # server fence already proved the shell empty, so they get
                    # an ordinary deletion and close the chat like any delete.
                    outbound = {**message, "payload": {key: value for key, value
                        in message["payload"].items() if key != "empty_call_cleanup"}}
                # Skip sockets whose server-side transport is already closed
                # (grace-period remnants). Sending would raise RuntimeError
                # and the broadcast would reach live peers anyway — but the
                # noisy error log was masking real broadcast failures.
                if not _ws_is_live(websocket):
                    stale_websockets.append(websocket)
                    continue
                tasks.append(websocket.send_json(outbound))
                websockets_to_send.append(websocket)

            cancelled_send = None
            if tasks:
                results = await asyncio.gather(*tasks, return_exceptions=True)
                for i, result in enumerate(results):
                    if isinstance(result, asyncio.CancelledError):
                        cancelled_send = result
                        continue
                    if isinstance(result, Exception):
                        # Log error for the specific device that failed
                        failed_websocket = websockets_to_send[i]
                        ws_id = id(failed_websocket)
                        # Find the device hash associated with the failed websocket
                        # This lookup might fail if the connection was already removed by a rapid disconnect.
                        failed_device_hash_lookup = "unknown"
                        if ws_id in self.reverse_lookup:
                             # Ensure the reverse_lookup entry actually belongs to this user_id to be safe, though ws_id should be unique
                             ru_user_id, ru_device_hash = self.reverse_lookup[ws_id]
                             if ru_user_id == user_id:
                                 failed_device_hash_lookup = ru_device_hash

                        if is_closed_ws_error(result):
                            logger.debug(
                                f"Broadcast raced with close for User {user_id}, Device "
                                f"{failed_device_hash_lookup} (WS ID: {ws_id}): {result}. Disconnecting.",
                                extra=_ws_error_metadata(result),
                            )
                        else:
                            logger.error(f"Error broadcasting to User {user_id}, Device {failed_device_hash_lookup} (WS ID: {ws_id}): {result}. Initiating disconnect process.", extra=_ws_error_metadata(result))
                        self.disconnect(failed_websocket, reason=f"Broadcast error: {type(result).__name__}") # Pass reason

                logger.debug(
                    f"Broadcasted message to User {user_id} (excluding {exclude_device_hash}) "
                    f"(message_summary={_safe_message_summary(message)})"
                )

            # Kick off disconnect cleanup for any stale sockets we skipped.
            for stale_ws in stale_websockets:
                self.disconnect(stale_ws, reason="ws closed before broadcast")
            if cancelled_send is not None:
                raise cancelled_send

    async def broadcast_to_user_specific_event(
        self,
        user_id: str,
        event_name: str,
        payload: dict,
        exclude_device_hash: Optional[str] = None,
        target_logical_session_id: Optional[str] = None,
        exclude_logical_session_id: Optional[str] = None,
    ):
        """
        Sends a specific event message to all connected devices for a specific user.

        exclude_device_hash: if provided, skip the connection with this hash.
        Used by force_logout broadcasts so the revoking device does not log itself out.
        """
        if target_logical_session_id is not None and (
            not isinstance(target_logical_session_id, str) or not target_logical_session_id.strip()
        ):
            raise ValueError("A targeted session event needs a nonempty session identity")
        if exclude_logical_session_id is not None and (
            not isinstance(exclude_logical_session_id, str) or not exclude_logical_session_id.strip()
        ):
            raise ValueError("An excluded session event needs a nonempty session identity")
        if target_logical_session_id is not None and exclude_logical_session_id is not None:
            raise ValueError("A session event cannot both target and exclude a session")
        if user_id in self.active_connections:
            message = {"type": event_name, "payload": payload}
            tasks = []
            websockets_to_send = []
            stale_websockets = []
            connection_count = len(self.active_connections[user_id])

            for device_hash, websocket in list(self.active_connections[user_id].items()):
                if device_hash == exclude_device_hash:
                    continue
                if self._belongs_to_other_incognito_connection(user_id, device_hash, message):
                    continue
                if target_logical_session_id or exclude_logical_session_id:
                    bound_session = self.logical_session_per_connection.get((user_id, device_hash))
                    if (not bound_session
                            or (target_logical_session_id and bound_session != target_logical_session_id)
                            or (exclude_logical_session_id and bound_session == exclude_logical_session_id)):
                        continue
                # Skip dead sockets in the 30s grace period — see _ws_is_live.
                if not _ws_is_live(websocket):
                    stale_websockets.append(websocket)
                    continue
                tasks.append(websocket.send_json(message))
                websockets_to_send.append(websocket)

            cancelled_send = None
            if tasks:
                # Enhanced logging for send_embed_data events
                if event_name == "send_embed_data":
                    embed_id = payload.get("embed_id", "unknown")
                    status = payload.get("status", "unknown")
                    logger.info(
                        f"[EMBED_EVENT] Broadcasting 'send_embed_data' for embed {embed_id} (status={status}) "
                        f"to User {user_id} across {len(tasks)} live WebSocket connection(s) "
                        f"({len(stale_websockets)} stale skipped of {connection_count} total)"
                    )

                results = await asyncio.gather(*tasks, return_exceptions=True)
                for i, result in enumerate(results):
                    if isinstance(result, asyncio.CancelledError):
                        cancelled_send = result
                        continue
                    if isinstance(result, Exception):
                        failed_websocket = websockets_to_send[i]
                        ws_id = id(failed_websocket)
                        failed_device_hash_lookup = "unknown"
                        if ws_id in self.reverse_lookup:
                             ru_user_id, ru_device_hash = self.reverse_lookup[ws_id]
                             if ru_user_id == user_id:
                                 failed_device_hash_lookup = ru_device_hash
                        if is_closed_ws_error(result):
                            logger.debug(
                                f"Event broadcast raced with close ('{event_name}') for User {user_id}, "
                                f"Device {failed_device_hash_lookup} (WS ID: {ws_id}): {result}. Disconnecting.",
                                extra=_ws_error_metadata(result),
                            )
                        else:
                            logger.error(f"Error broadcasting event '{event_name}' to User {user_id}, Device {failed_device_hash_lookup} (WS ID: {ws_id}): {result}. Initiating disconnect process.", extra=_ws_error_metadata(result))
                        self.disconnect(failed_websocket, reason=f"Broadcast event error: {type(result).__name__}") # Pass reason

                if event_name != "send_embed_data":  # Avoid duplicate logging for send_embed_data
                    payload_keys = sorted(payload.keys()) if isinstance(payload, dict) else []
                    logger.debug(
                        f"Broadcasted event '{event_name}' to User {user_id}. "
                        f"Payload summary: keys={payload_keys}, key_count={len(payload_keys)}"
                    )

            # Clean up stale grace-period sockets we skipped.
            for stale_ws in stale_websockets:
                self.disconnect(stale_ws, reason=f"ws closed before '{event_name}' broadcast")
            if cancelled_send is not None:
                raise cancelled_send

    def is_user_active(self, user_id: str) -> bool:
        """Checks if a user has any active WebSocket connections or connections in grace period."""
        # A user is considered active if they have entries in active_connections (live websockets)
        # OR if they have tasks in grace_period_tasks (recently disconnected, might reconnect).
        if user_id in self.active_connections and bool(self.active_connections[user_id]):
            return True
        for (uid, _), task in self.grace_period_tasks.items():
            if uid == user_id and not task.done(): # Check if task is for the user and not yet completed/cancelled
                return True
        return False

    def is_connection_completion_capable(self, user_id: str, device_fingerprint_hash: str) -> bool:
        """True when a connection can receive plaintext AI completion frames."""
        connection_key = (user_id, device_fingerprint_hash)
        websocket_instance = self.active_connections.get(user_id, {}).get(device_fingerprint_hash)
        grace_task = self.grace_period_tasks.get(connection_key)
        is_connected_or_grace = bool(websocket_instance) or (grace_task is not None and not grace_task.done())
        if not is_connected_or_grace:
            return False
        return self.connection_foreground_state.get(connection_key, True)

    def is_connection_open(self, user_id: str, device_fingerprint_hash: str) -> bool:
        """True only while a device's socket is really open; a closed one in its grace period is not."""
        grace_task = self.grace_period_tasks.get((user_id, device_fingerprint_hash))
        if grace_task is not None and not grace_task.done():
            return False
        websocket = self.active_connections.get(user_id, {}).get(device_fingerprint_hash)
        return websocket is not None and _ws_is_live(websocket) and (
            getattr(websocket, "client_state", None) != WebSocketState.DISCONNECTED)

    def supports_chat_metadata_recovery(self, user_id: str, device_fingerprint_hash: str) -> bool:
        return self.chat_metadata_recovery_capability.get((user_id, device_fingerprint_hash), False)

    def supports_task_update_jobs(self, user_id: str, device_fingerprint_hash: str) -> bool:
        """True when a connection can claim and persist client-encrypted task jobs."""
        connection_key = (user_id, device_fingerprint_hash)
        if not self.is_connection_completion_capable(user_id, device_fingerprint_hash):
            return False
        return self.task_update_job_capability.get(connection_key, False)

    def supports_canonical_embed_receipts(self, user_id: str, device_fingerprint_hash: str) -> bool:
        connection_key = (user_id, device_fingerprint_hash)
        if not self.is_connection_completion_capable(user_id, device_fingerprint_hash):
            return False
        return self.canonical_embed_receipt_capability.get(connection_key, False)

    def negotiated_canonical_embed_receipts(self, user_id: str, device_fingerprint_hash: str) -> bool:
        """Recovery protocol negotiation, independent of current foreground state."""
        return self.canonical_embed_receipt_capability.get((user_id, device_fingerprint_hash), False)

    def supports_typed_recovery_outputs(self, user_id: str, device_fingerprint_hash: str) -> bool:
        connection_key = (user_id, device_fingerprint_hash)
        if not self.is_connection_completion_capable(user_id, device_fingerprint_hash):
            return False
        return self.typed_recovery_output_capability.get(connection_key, False)

    def negotiated_typed_recovery_outputs(self, user_id: str, device_fingerprint_hash: str) -> bool:
        """Recovery protocol negotiation, independent of current foreground state."""
        return self.typed_recovery_output_capability.get((user_id, device_fingerprint_hash), False)

    def supports_project_file_jobs(self, user_id: str, device_fingerprint_hash: str) -> bool:
        """True for a foreground connection that advertises Project execution."""
        connection_key = (user_id, device_fingerprint_hash)
        if not self.is_connection_completion_capable(user_id, device_fingerprint_hash):
            return False
        return self.project_file_job_capability.get(connection_key, False)

    def can_execute_project_file_job(
        self,
        user_id: str,
        device_fingerprint_hash: str,
        chat_id: str,
    ) -> bool:
        """Require explicit capability and current chat assignment."""
        return (
            self.supports_project_file_jobs(user_id, device_fingerprint_hash)
            and self.get_active_chat(user_id, device_fingerprint_hash) == chat_id
        )

    def supports_project_create_requests(self, user_id: str, device_fingerprint_hash: str) -> bool:
        """True for a Project executor that also implements client-executed creation."""
        return (self.supports_project_file_jobs(user_id, device_fingerprint_hash)
                and self.project_create_capability.get((user_id, device_fingerprint_hash), False))

    def supports_project_create_location_picker(self, user_id: str, device_fingerprint_hash: str) -> bool:
        return (self.supports_project_create_requests(user_id, device_fingerprint_hash)
                and self.project_create_location_capability.get((user_id, device_fingerprint_hash), False))

    def can_execute_plan_create(self, user_id: str, device_fingerprint_hash: str) -> bool:
        """Plan creation goes to foreground clients that advertise plan_create_requests."""
        return (self.is_connection_completion_capable(user_id, device_fingerprint_hash)
                and self.plan_create_capability.get((user_id, device_fingerprint_hash), False))

    def can_execute_project_create(self, user_id: str, device_fingerprint_hash: str, chat_id: str) -> bool:
        """Creation requests go only to this chat's current capable executor."""
        return (self.supports_project_create_requests(user_id, device_fingerprint_hash)
                and self.get_active_chat(user_id, device_fingerprint_hash) == chat_id)

    def supports_memory_write_jobs(self, user_id: str, device_fingerprint_hash: str) -> bool:
        """True for a foreground client that encrypts and stores assistant Memory writes."""
        if not self.is_connection_completion_capable(user_id, device_fingerprint_hash):
            return False
        return self.memory_write_job_capability.get((user_id, device_fingerprint_hash), False)

    def supports_chat_orchestration_jobs(self, user_id: str, device_fingerprint_hash: str) -> bool:
        """True for a foreground client that runs chat orchestration jobs."""
        if not self.is_connection_completion_capable(user_id, device_fingerprint_hash):
            return False
        return self.chat_orchestration_job_capability.get((user_id, device_fingerprint_hash), False)

    def supports_remote_command_jobs(self, user_id: str, device_fingerprint_hash: str) -> bool:
        """True for a foreground client implementing the remote-command protocol."""
        connection_key = (user_id, device_fingerprint_hash)
        if not self.is_connection_completion_capable(user_id, device_fingerprint_hash):
            return False
        return self.remote_command_job_capability.get(connection_key, False)

    def can_execute_remote_command_job(
        self,
        user_id: str,
        device_fingerprint_hash: str,
        chat_id: str,
    ) -> bool:
        """Origin review/completion requires capability and current chat assignment."""
        return (
            self.supports_remote_command_jobs(user_id, device_fingerprint_hash)
            and self.get_active_chat(user_id, device_fingerprint_hash) == chat_id
        )

    def is_user_completion_capable_active(self, user_id: str) -> bool:
        """Checks if a user has any foreground connection that can finish AI storage."""
        for device_fingerprint_hash in self.active_connections.get(user_id, {}):
            if self.is_connection_completion_capable(user_id, device_fingerprint_hash):
                return True
        for (uid, device_fingerprint_hash), task in self.grace_period_tasks.items():
            if uid == user_id and not task.done() and self.is_connection_completion_capable(uid, device_fingerprint_hash):
                return True
        return False

    def has_foreground_connection_for_chat(self, user_id: str, chat_id: str) -> bool:
        """True when a fresh foreground connection is actively viewing this chat."""
        for device_fingerprint_hash, websocket in self.active_connections.get(user_id, {}).items():
            # Recovery/storage intentionally retain sockets during disconnect
            # grace. A retained session cannot visibly consume a notification.
            connection_key = (user_id, device_fingerprint_hash)
            if connection_key in self.grace_period_tasks or not _ws_is_live(websocket):
                continue
            if not self.is_connection_completion_capable(user_id, device_fingerprint_hash):
                continue
            if self.get_active_chat(user_id, device_fingerprint_hash) == chat_id:
                return True
        return False

    def set_connection_foreground(self, user_id: str, device_fingerprint_hash: str, is_foreground: bool):
        """Mark whether a client is foregrounded enough to consume AI completions."""
        connection_key = (user_id, device_fingerprint_hash)
        websocket_instance = self.active_connections.get(user_id, {}).get(device_fingerprint_hash)
        grace_task = self.grace_period_tasks.get(connection_key)
        is_in_grace = grace_task is not None and not grace_task.done()

        if websocket_instance or is_in_grace:
            self.connection_foreground_state[connection_key] = is_foreground
            logger.debug(
                f"User {user_id}, Device {device_fingerprint_hash}: Foreground state set to {is_foreground}."
            )
        else:
            logger.warning(
                f"User {user_id}, Device {device_fingerprint_hash}: Attempted to set foreground state, but connection not found."
            )

    def set_active_chat(self, user_id: str, device_fingerprint_hash: str, chat_id: Optional[str]):
        """Sets the currently active chat for a specific user device connection."""
        connection_key = (user_id, device_fingerprint_hash)
        # Check if the connection actually exists in active_connections OR is in a grace period
        websocket_instance = self.active_connections.get(user_id, {}).get(device_fingerprint_hash)
        grace_task = self.grace_period_tasks.get(connection_key)
        is_in_grace = grace_task is not None and not grace_task.done()

        if websocket_instance or is_in_grace:
            self.active_chat_per_connection[connection_key] = chat_id
            logger.debug(f"User {user_id}, Device {device_fingerprint_hash}: Active chat set to '{chat_id}'. Connection state: {'active' if websocket_instance else 'in grace period'}.")
        else:
            logger.warning(f"User {user_id}, Device {device_fingerprint_hash}: Attempted to set active chat, but connection not found (neither active nor in grace period).")

    def get_active_chat(self, user_id: str, device_fingerprint_hash: str) -> Optional[str]:
        """Gets the currently active chat for a specific user device connection."""
        connection_key = (user_id, device_fingerprint_hash)
        # Check if the connection is active or in grace period before returning chat
        # This prevents returning a chat_id for a connection that has been fully finalized.
        websocket_instance = self.active_connections.get(user_id, {}).get(device_fingerprint_hash)
        grace_task = self.grace_period_tasks.get(connection_key)
        is_in_grace = grace_task is not None and not grace_task.done()

        if (websocket_instance or is_in_grace) and self.connection_foreground_state.get(connection_key, True):
            return self.active_chat_per_connection.get(connection_key)
        
        logger.debug(f"Requested active chat for {user_id}/{device_fingerprint_hash}, but connection is not active or in grace. Returning None.")
        return None

    def get_connections_for_user(self, user_id: str) -> Dict[str, WebSocket]:
        """Gets all currently live WebSocket connections for a given user_id.

        Returns a shallow *copy* of the inner device→WebSocket mapping so that
        callers can safely iterate the result while concurrent disconnects
        modify the live ``active_connections`` dict without raising
        ``RuntimeError: dictionary changed size during iteration``.
        """
        # Shallow copy — safe for iteration; callers must not store this beyond
        # a single event-handler invocation since the WebSocket objects may
        # become stale at any point after the copy is taken.
        return dict(self.active_connections.get(user_id, {}))

    async def broadcast_to_all(self, message: dict, timeout_seconds: float = 2.0) -> None:
        """Broadcast a message to every connected WebSocket across all users.

        Intended for server-wide notifications such as ``server_restarting``,
        which is sent once during the lifespan shutdown sequence before the
        process exits.  The ``timeout_seconds`` cap ensures a hung TCP send
        buffer on a single slow client never delays the shutdown process.

        Uses ``return_exceptions=True`` so that one broken socket does not
        abort delivery to the remaining connections.
        """
        # Snapshot all sockets at this moment — iterate a flat copy so that
        # concurrent disconnects can't mutate the dict mid-loop.
        all_sockets = [
            ws
            for user_sockets in self.active_connections.values()
            for ws in user_sockets.values()
        ]

        if not all_sockets:
            logger.info("broadcast_to_all: no active connections, nothing to send.")
            return

        logger.info(
            f"broadcast_to_all: sending '{message.get('type', '?')}' to "
            f"{len(all_sockets)} connection(s) (timeout={timeout_seconds}s)"
        )

        try:
            await asyncio.wait_for(
                asyncio.gather(
                    *[ws.send_json(message) for ws in all_sockets],
                    return_exceptions=True,
                ),
                timeout=timeout_seconds,
            )
        except asyncio.TimeoutError:
            logger.warning(
                f"broadcast_to_all: timed out after {timeout_seconds}s — "
                f"some clients may not have received the '{message.get('type', '?')}' message."
            )


# Shared by WebSocket routes and services that send local updates.
manager = ConnectionManager()
