"""Find trigger side effects the Rust items writer is not allowed to perform (TASK-5733).

Triggers run with the caller's rights. Directus wrote as the table owner, so a
trigger on a routed write table may insert into or update a table the items
writer role has no grant on: the write then fails with "permission denied"
only on a database that has that trigger. The parity CI schema can lack such
triggers, so the dev switch checks the real schema before routing writes.

The check follows trigger functions and the public functions they call, reads
their INSERT/UPDATE/DELETE targets from the function source, and asks
PostgreSQL whether the writer role holds that privilege on the target.
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable, Iterable

WRITER_ROLE = "om_data_items_write"

_WRITE = re.compile(r"\b(insert\s+into|update|delete\s+from)\s+(?:public\.)?\"?([a-z_][a-z0-9_]*)\"?", re.I)
_CALL = re.compile(r"\b([a-z_][a-z0-9_]*)\s*\(")
_PRIVILEGE = {"insert into": "INSERT", "update": "UPDATE", "delete from": "DELETE"}

FUNCTIONS_SQL = """
SELECT coalesce(json_object_agg(p.proname, p.prosrc), '{}')
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql');
"""

TRIGGERS_SQL = """
SELECT coalesce(json_agg(json_build_array(c.relname, p.proname)), '[]')
FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid JOIN pg_proc p ON p.oid = g.tgfoid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE NOT g.tgisinternal AND n.nspname = 'public';
"""


def trigger_writes(functions: dict[str, str], function: str, seen: set[str] | None = None) -> set[tuple[str, str]]:
    """``(privilege, table)`` pairs a trigger function performs, following called public functions."""
    seen = set() if seen is None else seen
    if function in seen or function not in functions:
        return set()
    seen.add(function)
    source = functions[function]
    writes = {(_PRIVILEGE[" ".join(op.lower().split())], table.lower()) for op, table in _WRITE.findall(source)}
    for callee in _CALL.findall(source):
        writes |= trigger_writes(functions, callee, seen)
    return writes


def required_grants(functions: dict[str, str], triggers: Iterable[tuple[str, str]],
                    write_tables: Iterable[str], existing_tables: set[str]) -> dict[tuple[str, str], set[str]]:
    """Side-effect writes of triggers on ``write_tables``: ``(privilege, table) -> {trigger table:function}``.

    Only real tables count (``existing_tables``), so words such as ``set`` after
    ``update`` in a trigger body are ignored.
    """
    routed = set(write_tables)
    needed: dict[tuple[str, str], set[str]] = {}
    for table, function in triggers:
        if table not in routed:
            continue
        for privilege, target in trigger_writes(functions, function):
            if target in existing_tables:
                needed.setdefault((privilege, target), set()).add(f"{table}:{function}")
    return needed


def missing_grants(psql: Callable[[str], str], write_tables: Iterable[str]) -> list[str]:
    """Human-readable trigger writes the writer role cannot perform; empty when routing is safe.

    ``psql`` runs SQL as the database owner and returns its unaligned output.
    """
    functions = json.loads(psql(FUNCTIONS_SQL) or "{}")
    triggers = [tuple(pair) for pair in json.loads(psql(TRIGGERS_SQL) or "[]")]
    tables = set(psql("SELECT tablename FROM pg_tables WHERE schemaname = 'public';").split())
    needed = required_grants(functions, triggers, write_tables, tables)
    if not needed:
        return []
    checks = ",".join(
        f"('{privilege}','{target}')" for privilege, target in sorted(needed)
    )
    # Column-level grants (e.g. migration 0013's UPDATE on chosen columns) count:
    # the triggers then touch only those columns.
    rows = psql(
        "SELECT p || ' ' || t FROM (VALUES " + checks + ") AS v(p, t) "
        f"WHERE NOT CASE WHEN p = 'DELETE' THEN has_table_privilege('{WRITER_ROLE}', 'public.' || quote_ident(t), p) "
        f"ELSE has_any_column_privilege('{WRITER_ROLE}', 'public.' || quote_ident(t), p) END;"
    ).split("\n")
    missing = {tuple(row.split(" ", 1)) for row in rows if row.strip()}
    return [f"{privilege} on {target} (trigger {', '.join(sorted(needed[(privilege, target)]))})"
            for privilege, target in sorted(missing)]
