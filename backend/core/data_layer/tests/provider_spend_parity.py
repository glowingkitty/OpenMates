"""Compare supplier ledger arithmetic, duplicate rejection and monthly rollover."""

import os
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import httpx
import psycopg

from items_gateway_support import DIRECTUS_URL, GATEWAY_URL


def utc(value: datetime) -> str:
    return value.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def describe_difference(old: dict, new: dict) -> str:
    """Name differing rows and fields only (ids and field names, never values)."""
    lines = []
    for section in sorted(set(old) | set(new)):
        old_rows = {row.get("id"): row for row in old.get(section, [])}
        new_rows = {row.get("id"): row for row in new.get(section, [])}
        lines.append(f"{section}: directus={len(old_rows)} rust={len(new_rows)} "
                     f"only_directus={sorted(map(str, old_rows.keys() - new_rows.keys()))} "
                     f"only_rust={sorted(map(str, new_rows.keys() - old_rows.keys()))}")
        for row_id in sorted(old_rows.keys() & new_rows.keys(), key=str):
            fields = sorted(name for name in old_rows[row_id].keys() | new_rows[row_id].keys()
                            if old_rows[row_id].get(name) != new_rows[row_id].get(name))
            if fields:
                lines.append(f"  {section} {row_id}: differing fields {fields}")
        if [row.get("id") for row in old.get(section, [])] != [row.get("id") for row in new.get(section, [])]:
            lines.append(f"  {section}: row order differs")
    return "\n".join(lines)


def main() -> None:
    with (
        psycopg.connect(os.environ["OM_PARITY_DATABASE_URL"], autocommit=True) as db,
        httpx.Client(
            base_url=DIRECTUS_URL, trust_env=False, timeout=30,
            headers={"X-Internal-Service-Token": os.environ["INTERNAL_API_SHARED_TOKEN"]},
        ) as legacy,
        httpx.Client(base_url=GATEWAY_URL, trust_env=False, timeout=30) as rust,
    ):
        prefix = "fixture_" + uuid4().hex
        pool, key = prefix + "_pool", prefix + "_key"
        alternate_pool, alternate_key = prefix + "_otherpool", prefix + "_otherkey"
        # Whole seconds: sub-millisecond digits would depend on how each side
        # rounds or truncates a Postgres microsecond timestamp.
        now = datetime.now(timezone.utc).replace(microsecond=0)
        ends = utc(now + timedelta(days=4))
        deadline = utc(now + timedelta(minutes=5))

        def directus(operation: str, **fields) -> httpx.Response:
            return legacy.post("/provider-spend-transaction/", json={
                "operation": operation, "data": {"protocol_version": 1, **fields},
            })

        def native(operation: str, **fields) -> httpx.Response:
            scope = "READ" if operation in {"list", "spend_history"} else "WRITE"
            return rust.post(
                f"/internal/v1/provider-spend-{scope.lower()}s/{operation}",
                json={"protocol_version": 1, **fields},
                headers={"Authorization": f"Bearer {os.environ[f'OPENMATES_DATA_PROVIDER_SPEND_{scope}_TOKEN']}"},
            )

        def check(response: httpx.Response, code: int = 200) -> dict:
            assert response.status_code == code, response.status_code
            return response.json()["data" if code == 200 else "error"]

        pool_fields = {
            "expires_at": ends, "grant_microusd": 1000, "remaining_microusd": 1000,
            "budget_microusd": 500, "monthly_grant_microusd": 1000, "allow_paid": False,
        }
        old = check(directus("create_pool", pool_id=pool, **pool_fields))
        new = check(native("create_pool", pool_id=alternate_pool, **pool_fields))
        assert old == {**new, "id": pool}
        assert check(native("create_pool", pool_id=pool, **pool_fields), 409) == {"code": "pool_already_exists"}
        old_key = check(directus("bind_key", key_id=key, pool_id=pool, expires_at=ends))
        new_key = check(native("bind_key", key_id=alternate_key, pool_id=alternate_pool, expires_at=ends))
        assert old_key == {**new_key, "id": key, "pool_id": pool}

        old_attempt, new_attempt = str(uuid4()), str(uuid4())
        common = {"upper_bound_microusd": 200, "finish_by": deadline}
        old_reservation = check(directus("reserve", key_id=key, attempt_id=old_attempt, **common))
        new_reservation = check(native("reserve", key_id=alternate_key, attempt_id=new_attempt, **common))
        assert old_reservation == new_reservation == {"admitted": True, "reason": "covered"}
        assert check(native("reserve", key_id=key, attempt_id=old_attempt, **common)) == {
            "admitted": False, "reason": "duplicate_attempt",
        }
        assert check(directus("reserve", key_id=alternate_key, attempt_id=new_attempt, **common)) == {
            "admitted": False, "reason": "duplicate_attempt",
        }
        assert check(native("reserve", key_id=key, attempt_id=str(uuid4()),
                            upper_bound_microusd=301, finish_by=deadline)) == {
            "admitted": False, "reason": "budget_exhausted",
        }
        stale = check(native("reconcile_pool", pool_id=pool, remaining_microusd=900,
                             expected_commitment_microusd=99), 409)
        assert stale == {"code": "balance_changed_during_refresh"}
        for operation, fields in [
            ("reconcile_pool", {"remaining_microusd": 950}),
            ("set_budget", {"budget_microusd": None}),
            ("set_paid", {"allow_paid": True}),
        ]:
            old = check(directus(operation, pool_id=pool, **fields))
            new = check(native(operation, pool_id=alternate_pool, **fields))
            assert old == {**new, "id": pool}
        assert check(native("settle", attempt_id=old_attempt, actual_microusd=70)) == {"settled": True}
        assert check(directus("settle", attempt_id=new_attempt, actual_microusd=70)) == {"settled": True}
        assert check(native("settle", attempt_id=old_attempt, actual_microusd=71), 409) == {"code": "settlement_conflict"}

        rollover_attempt = str(uuid4())
        assert check(directus("reserve", key_id=key, attempt_id=rollover_attempt, **common)) == {
            "admitted": True, "reason": "covered",
        }
        # A read projects the monthly renewal without changing any durable row.
        db.execute(
            "UPDATE provider_credit_pools SET expires_at = %s WHERE id IN (%s, %s)",
            (now - timedelta(days=70, minutes=1), pool, alternate_pool),
        )
        # The generic sweep seeder fills these text-stored amount columns with
        # placeholder words. Real pools are written only through the validated
        # writer; Rust refuses malformed amounts instead of projecting NaN.
        # The seeder's null row also leaves required columns (amounts, expiry,
        # renewal day) empty, which the writer never allows; NOT over a NULL
        # comparison would keep it, so a missing value counts as malformed.
        db.execute(
            "DELETE FROM provider_credit_pools WHERE id NOT IN (%s, %s) AND NOT coalesce(("
            "grant_microusd ~ '^[0-9]+$' AND remaining_microusd ~ '^[0-9]+$' AND "
            "coalesce(tracked_commitment_microusd, '0') ~ '^[0-9]+$' AND "
            "coalesce(monthly_grant_microusd, '0') ~ '^[0-9]+$' AND "
            "expires_at IS NOT NULL AND renewal_day IS NOT NULL AND allow_paid IS NOT NULL), false)",
            (pool, alternate_pool),
        )
        old_list, new_list = check(directus("list")), check(native("list"))
        assert old_list == new_list, describe_difference(old_list, new_list)
        projected = next(row for row in new_list["pools"] if row["id"] == pool)
        assert not projected["expired"] and projected["remaining_microusd"] == 1000
        assert projected["tracked_commitment_microusd"] == 0
        assert db.execute(
            "SELECT count(*) FROM provider_credit_pools WHERE id IN (%s, %s) AND expires_at < now()",
            (pool, alternate_pool),
        ).fetchone() == (2,)
        # Settling a previous-period attempt does not credit the new grant.
        assert check(native("settle", attempt_id=rollover_attempt, actual_microusd=70)) == {"settled": True}
        assert db.execute(
            "SELECT remaining_microusd::bigint, tracked_commitment_microusd::bigint FROM provider_credit_pools WHERE id = %s",
            (pool,),
        ).fetchone() == (1000, 0)
        db.execute(
            "UPDATE provider_credit_attempts SET created_at = %s WHERE id IN (%s, %s)",
            (now - timedelta(days=2), old_attempt, new_attempt),
        )
        old_history, new_history = check(directus("spend_history")), check(native("spend_history"))
        assert old_history == new_history
        assert [row["settled_microusd"] for row in new_history["daily"]
                if row["pool_id"] in {pool, alternate_pool}] == [70, 70]
        assert rust.post("/internal/v1/provider-spend-reads/list",
                         json={"protocol_version": 1}).status_code == 401
    print("Provider spend parity passed")


if __name__ == "__main__":
    main()
