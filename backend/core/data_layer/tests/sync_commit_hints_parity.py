"""Verify commit-only chat and Project Task hints against isolated PostgreSQL."""

import json
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from queue import Empty, Queue

import psycopg

_CHAT = "/internal/chat-sync/changed/rust"
_TASK = "/internal/task-sync/changed/rust"


def verify(listener: ThreadingHTTPServer) -> None:
    seen: Queue[tuple[str, dict]] = Queue()
    retry_chat = True

    class Receiver(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            nonlocal retry_chat
            if self.headers.get("x-sync-hints-token") != os.environ["OPENMATES_DATA_SYNC_HINTS_TOKEN"]:
                self.send_error(401)
                return
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            seen.put((self.path, body))
            if self.path == _CHAT and retry_chat:
                retry_chat = False
                self.send_error(503)
                return
            self.send_response(204)
            self.end_headers()

        def log_message(self, _format: str, *args) -> None:
            pass

    listener.RequestHandlerClass = Receiver
    thread = threading.Thread(target=listener.serve_forever, daemon=True)
    thread.start()
    chat_scope = "user:" + "a" * 64
    task_scope = "team:" + "b" * 64
    try:
        with psycopg.connect(os.environ["OM_PARITY_DATABASE_URL"]) as connection:
            for channel, payload in (
                ("openmates_chat_sync", f"{chat_scope}|9"),
                ("openmates_chat_sync", f"{chat_scope}|2"),
                ("openmates_chat_sync", "invalid|12"),
                ("openmates_task_sync", task_scope),
                ("openmates_task_sync", chat_scope),
            ):
                connection.execute("SELECT pg_notify(%s, %s)", (channel, payload))
            try:
                seen.get(timeout=0.15)
            except Empty:
                pass
            else:
                raise AssertionError("A hint was delivered before its transaction committed")
            connection.commit()

        expected_chat = {"hints": [{"scope": chat_scope, "revision": "9"}]}
        expected_task = {"scopes": [task_scope]}
        received = [seen.get(timeout=10) for _ in range(3)]
        assert received.count((_CHAT, expected_chat)) == 2, received
        assert received.count((_TASK, expected_task)) == 1, received
    finally:
        listener.shutdown()
        thread.join(timeout=5)

    with psycopg.connect(os.environ["OPENMATES_DATA_SYNC_HINTS_DATABASE_URL"]) as listener_db:
        allowed = listener_db.execute(
            "SELECT has_table_privilege(current_user, 'public.directus_users', 'SELECT')"
        ).fetchone()
        assert allowed == (False,)


if __name__ == "__main__":
    port = int(os.environ.get("OM_PARITY_SYNC_HINT_PORT", "8089"))
    with ThreadingHTTPServer(("127.0.0.1", port), BaseHTTPRequestHandler) as receiver:
        verify(receiver)
    print("Sync commit hints passed (commit boundary, coalescing, authorization and retry)")
