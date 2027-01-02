"""Dev database history retention for the dev-host disk policy (rule `dev-db-history`).

The dev CMS database kept every item revision since April 2025: `directus_revisions` grew to
14 GB (3 million rows) of test and sync history and was the largest single item on the disk.
Owner rule (22 Dec 2026): old dev database history is rebuildable test data. It is removed
automatically and deterministically and is never a question for Marco.

Rule: revisions whose activity is older than RETENTION_DAYS go, in batches of BATCH rows (each
batch its own short transaction), then the table is vacuumed so the space is reused. When the
table still takes more than FULL_VACUUM_BYTES afterwards, VACUUM FULL gives the space back to
the disk (a short exclusive lock on that one table, which holds only a week of rows by then).

Only on the dev host, only the dev database container, only this one table. Production data,
backups and every other table are never touched. When the container or table is absent (the
data layer moved to Rust and Directus stopped) the rule does nothing.
"""
from __future__ import annotations

import os
import shutil
import subprocess

CONTAINER = os.environ.get("OPENMATES_DEV_DB_CONTAINER", "cms-database")
DATABASE = "directus"
RETENTION_DAYS = 7
BATCH = 20_000
MAX_BATCHES = 50  # one million rows per run at most; the next run continues
# Above this many old rows the table is rebuilt instead: the recent rows are copied aside, the table
# truncated and the copy put back in one transaction (22 Dec 2026: deleting 3 million rows one by
# one read and wrote 30 GB in 17 minutes without finishing; the rebuild took 7 seconds).
REBUILD_ABOVE_ROWS = 200_000
FULL_VACUUM_BYTES = 2 * 1024 ** 3
TIMEOUT = 900


def _psql(sql: str) -> str:
    command = ["docker", "exec", "-i", CONTAINER, "sh", "-c",
               f'psql -U "$POSTGRES_USER" -d {DATABASE} -v ON_ERROR_STOP=1 -At']
    done = subprocess.run(command, input=sql, capture_output=True, text=True, timeout=TIMEOUT, check=False)
    if done.returncode:
        raise RuntimeError((done.stderr or done.stdout).strip()[-300:])
    return done.stdout.strip()


def _available() -> str:
    """'' when the rule applies here, else why not."""
    try:
        from scripts import heavy_local_guard
    except ModuleNotFoundError:
        import heavy_local_guard  # scripts/ is on sys.path when run from host_disk_cleanup.main
    if not heavy_local_guard.restricted_dev_host():
        return "not the dev host"
    if shutil.which("docker") is None:
        return "no docker"
    running = subprocess.run(["docker", "inspect", "--format", "{{.State.Running}}", CONTAINER],
                             capture_output=True, text=True, timeout=30, check=False)
    if running.returncode or running.stdout.strip() != "true":
        return f"{CONTAINER} is not running"
    if _psql("select to_regclass('public.directus_revisions') is not null;") != "t":
        return "no directus_revisions table"
    return ""


DELETE_BATCH = f"""
begin;
-- The parent link is a self reference without ON DELETE; links to deleted rows are cleared below.
set local session_replication_role = replica;
with old as (
  select r.id from directus_revisions r join directus_activity a on a.id = r.activity
  where a.timestamp < now() - interval '{RETENTION_DAYS} days'
  order by r.id limit {BATCH}
), gone as (
  delete from directus_revisions r using old where r.id = old.id returning 1
)
select count(*) from gone;
commit;
"""

CLEAR_PARENTS = """
update directus_revisions c set parent = null
where c.parent is not null and not exists (select 1 from directus_revisions p where p.id = c.parent);
"""

REBUILD = f"""
set lock_timeout = '30s';
begin;
set local session_replication_role = replica;
lock table directus_revisions in access exclusive mode;
create temp table keep_rev on commit drop as
  select r.* from directus_revisions r left join directus_activity a on a.id = r.activity
  where a.timestamp is null or a.timestamp >= now() - interval '{RETENTION_DAYS} days';
truncate directus_revisions;
insert into directus_revisions select * from keep_rev;
commit;
"""

SIZE = "select pg_total_relation_size('directus_revisions');"
COUNT = "select count(*) from directus_revisions;"


def run(*, apply: bool) -> dict:
    """One pass of the rule; the report says what was deleted and the bytes the table gave back."""
    report = {"rule": "dev-db-history", "applied": False, "deleted_rows": 0, "reclaimed_bytes": 0}
    why = _available()
    if why:
        report["skipped"] = why
        return report
    before = int(_psql(SIZE) or 0)
    old = int(_psql(f"""select count(*) from directus_revisions r join directus_activity a on a.id = r.activity
                        where a.timestamp < now() - interval '{RETENTION_DAYS} days';""") or 0)
    report["eligible_rows"] = old
    if not apply or old == 0:
        return report
    report["applied"] = True
    if old > REBUILD_ABOVE_ROWS:
        total = int(_psql(COUNT) or 0)
        _psql(REBUILD)
        report["deleted_rows"] = max(0, total - int(_psql(COUNT) or 0))
        report["rebuilt"] = True
    for _ in range(0 if report.get("rebuilt") else MAX_BATCHES):
        line = _psql(DELETE_BATCH)
        count = next((int(part) for part in line.splitlines() if part.strip().isdigit()), 0)
        report["deleted_rows"] += count
        if count < BATCH:
            break
    _psql(CLEAR_PARENTS)
    _psql("vacuum (analyze) directus_revisions;")
    if int(_psql(SIZE) or 0) > FULL_VACUUM_BYTES:
        _psql("vacuum full directus_revisions;")
        report["vacuum_full"] = True
    report["reclaimed_bytes"] = max(0, before - int(_psql(SIZE) or 0))
    return report
