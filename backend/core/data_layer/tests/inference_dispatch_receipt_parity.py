"""Verify that duplicate inference publication can change the outbox only once."""

import os
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import httpx
import psycopg

from items_gateway_support import DIRECTUS_URL, GATEWAY_URL


def main() -> None:
    with (
        psycopg.connect(os.environ["OM_PARITY_DATABASE_URL"], autocommit=True) as db,
        httpx.Client(
            base_url=DIRECTUS_URL, trust_env=False, timeout=30,
            headers={"X-Internal-Service-Token": os.environ["INTERNAL_API_SHARED_TOKEN"]},
        ) as legacy,
        httpx.Client(
            base_url=GATEWAY_URL, trust_env=False, timeout=30,
            headers={"Authorization": f"Bearer {os.environ['OPENMATES_DATA_INFERENCE_DISPATCH_RECEIPT_TOKEN']}"},
        ) as rust,
    ):
        def fixture(state: str) -> dict:
            outbox, task, preflight, chat, turn, billing = (uuid4() for _ in range(6))
            db.execute(
                """
                INSERT INTO chat_inference_outbox
                    (id, event_key, preflight_id, hashed_user_id, chat_id, turn_id,
                     inference_task_id, billing_identity, state, attempts, created_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, 2, now())
                """,
                (outbox, str(outbox), preflight, "d" * 64, chat, turn, task, billing, state),
            )
            return {"protocol_version": 1, "outbox_id": str(outbox), "inference_task_id": str(task)}

        def directus(request: dict) -> httpx.Response:
            return legacy.post("/chat-recovery-transaction", json={
                "operation": "mark_outbox_dispatched", "data": request,
            })

        def native(request: dict) -> httpx.Response:
            return rust.post("/internal/v1/inference-dispatch-receipt", json=request)

        def equal(request: dict, status: int, expected: dict) -> None:
            old, new = directus(request), native(request)
            assert old.status_code == new.status_code == status
            assert old.json() == new.json() == expected

        pending, held, failed = (fixture(state) for state in ("PENDING", "HELD", "FAILED"))
        equal({**pending, "inference_task_id": str(uuid4())}, 404, {"error": {"code": "outbox_not_found"}})
        equal(held, 409, {"error": {"code": "invalid_outbox_state"}})
        equal(failed, 200, {"data": {
            "outbox_id": failed["outbox_id"], "inference_task_id": failed["inference_task_id"],
            "state": "FAILED", "dispatched": False,
        }})
        assert rust.post(
            "/internal/v1/inference-dispatch-receipt", json=pending,
            headers={"Authorization": "Bearer unrelated"},
        ).status_code == 401

        with ThreadPoolExecutor(max_workers=2) as pool:
            jobs = [pool.submit(call, pending) for call in (directus, native)]
        receipts = []
        for job in jobs:
            response = job.result()
            assert response.status_code == 200
            receipts.append(response.json()["data"])
        expected = {
            "outbox_id": pending["outbox_id"], "inference_task_id": pending["inference_task_id"],
            "state": "DISPATCHED",
        }
        assert sorted(receipts, key=lambda receipt: receipt["dispatched"]) == [
            {**expected, "dispatched": False}, {**expected, "dispatched": True},
        ]
        equal(pending, 200, {"data": {**expected, "dispatched": False}})
        assert db.execute(
            "SELECT attempts, published_at IS NOT NULL FROM chat_inference_outbox WHERE id = %s",
            (pending["outbox_id"],),
        ).fetchone() == (3, True)

    with psycopg.connect(os.environ["OPENMATES_DATA_INFERENCE_DISPATCH_RECEIPT_DATABASE_URL"]) as writer:
        assert writer.execute(
            "SELECT has_table_privilege('public.chat_inference_outbox', 'SELECT,UPDATE')",
        ).fetchone() == (False,)
    print("Inference dispatch receipt parity passed")


if __name__ == "__main__":
    main()
