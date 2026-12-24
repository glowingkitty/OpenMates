#!/usr/bin/env bash
# Shared helpers for the data-layer rehearsal steps (sourced, never executed).
# Never prints .env values: the file is only grepped, sed-edited or sourced by key.
set -euo pipefail

REH_INSTALL="${REHEARSAL_INSTALL_PATH:?REHEARSAL_INSTALL_PATH is required}"
REH_RESULTS="${GITHUB_WORKSPACE:?GITHUB_WORKSPACE is required}/test-results"
REH_DIR="$GITHUB_WORKSPACE/backend/core/data_layer/rehearsal"
REH_OLD_ROOT="${REHEARSAL_OLD_ROOT:-/tmp/openmates-rehearsal-old}"
REH_OLD_CLI="$REH_OLD_ROOT/target/release/openmates"
REH_STATUS="$REH_INSTALL/.openmates/core-update-status.json"
mkdir -p "$REH_RESULTS"
# Step output stays in the private installer log; the failing line goes to the results.
set -E
trap 'printf "%s:%s: %s\n" "$(basename "$0")" "$LINENO" "$BASH_COMMAND" >> "$REH_RESULTS/rehearsal-errors.txt"' ERR

old_cli() { "$REH_OLD_CLI" --state-dir "$NATIVE_STATE_DIR" "$@"; }
new_cli() { "$NATIVE_CLI_PATH" --state-dir "$NATIVE_STATE_DIR" "$@"; }

# psql inside the cms-database container; flags and SQL come from arguments or stdin.
rh_psql() {
  docker exec -i cms-database sh -c 'exec psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"' sh "$@"
}

# Applied versioned migrations; 0 before the first one. Two queries: Postgres resolves
# table names when it parses a statement, so a guarded subquery on a missing table fails.
rh_migration_rows() {
  if [ -z "$(rh_psql -At -c "SELECT to_regclass('openmates_schema.migrations')")" ]; then echo 0; return; fi
  rh_psql -At -c "SELECT count(*) FROM openmates_schema.migrations"
}

rh_health() { curl -fsS --max-time 5 http://localhost:8000/v1/health > /dev/null; }
rh_wait_health() { # seconds
  local end=$((SECONDS + $1))
  until rh_health; do
    [ "$SECONDS" -lt "$end" ] || { echo "api did not become healthy"; return 1; }
    sleep 3
  done
}
rh_not_running() { ! rh_container_running "$1"; }
rh_container_running() { [ "$(docker inspect -f '{{.State.Running}}' "$1" 2> /dev/null || echo false)" = "true" ]; }

rh_env_set() { # key value
  local file="$REH_INSTALL/.env"
  if grep -q "^$1=" "$file"; then sed -i "s|^$1=.*|$1=$2|" "$file"; else printf '\n%s=%s\n' "$1" "$2" >> "$file"; fi
}
rh_env_is() { grep -qx "$1=$2" "$REH_INSTALL/.env"; } # key value, silent
rh_status() { jq -r "$1" "$REH_STATUS"; }

# Per-table row count and order-independent checksum, the same formula as the
# cutover (sum of the first 64 bits of md5(row::text)). Rehearsal-owned subsets
# are compared for the tables the running CMS writes to by itself.
# The app's workers run between snapshots, so three tables change by design:
# - health_events only grows: every row of the first snapshot must stay identical.
# - chat_message_archive_segments: the archiver adds segments and advances their
#   lifecycle; every first-snapshot row must keep its identity, owner and range.
# - personal_privacy_generations: each schema setup starts a new epoch and resets the
#   counter (migrate_personal_privacy_generation.sql); the owners must be the same.
# The cutover's own check stops the writers first and stays strict for all of them.
rh_digests() { # output.json
  local tables sql="" t where cols row colfile="$REH_RESULTS/rehearsal-columns-before.txt" idfile="$REH_RESULTS/rehearsal-ids-before.txt"
  if [ ! -e "$idfile" ]; then
    rh_psql -At -c "SELECT 'health_events|' || id FROM health_events UNION ALL SELECT 'chat_message_archive_segments|' || id FROM chat_message_archive_segments" > "$idfile"
  fi
  # The first snapshot fixes each table's columns; later ones hash only those,
  # as the cutover does, so a column added by a migration is not a data change.
  if [ ! -s "$colfile" ]; then
    rh_psql -At -c "SELECT c.relname || '|' || string_agg(a.attname, ',' ORDER BY a.attnum) FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped GROUP BY c.relname ORDER BY 1" > "$colfile"
  fi
  tables="$(rh_psql -At -c "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1")"
  for t in $tables; do
    cols="$(awk -F'|' -v t="$t" '$1 == t { print $2 }' "$colfile")"
    case "$t" in
      personal_privacy_generations) cols="owner_hash" ;;
      chat_message_archive_segments) cols="id,chat_id,chat_hash,hashed_user_id,hashed_team_id,checkpoint_id,source_message_ids,start_timestamp,start_message_id,end_timestamp,end_message_id,created_at" ;;
    esac
    if [ -n "$cols" ]; then
      row="ROW($(printf '%s' "$cols" | sed -E 's/([A-Za-z0-9_]+)/t."\1"/g; s/,/, /g'))::text"
    else
      row="t::text"
    fi
    case "$t" in
      directus_activity | directus_revisions) where="WHERE id >= 1000000000" ;;
      directus_users) where="WHERE email LIKE '%@rehearsal.example.org'" ;;
      health_events | chat_message_archive_segments)
        where="WHERE id = ANY ('{$(awk -F'|' -v t="$t" '$1 == t { print $2 }' "$idfile" | paste -sd, -)}'::uuid[])" ;;
      *) where="" ;;
    esac
    sql+="${sql:+ UNION ALL }SELECT '$t', count(*), coalesce(sum(('x' || substr(md5($row), 1, 16))::bit(64)::bigint::numeric), 0)::text FROM public.\"$t\" t $where"
  done
  rh_psql -At -F '|' -c "$sql" | jq -Rn '[inputs | split("|") | {(.[0]): {rows: (.[1] | tonumber), checksum: .[2]}}] | add' > "$1"
}

# Compare two digest files. Other directus_* system tables may be touched by the
# CMS itself and are reported as informational; everything else must be equal.
rh_compare() { # before.json after.json output.json
  jq -n --slurpfile b "$1" --slurpfile a "$2" '
    ($b[0]) as $B | ($a[0]) as $A |
    def system: startswith("directus_") and (. != "directus_users" and . != "directus_activity" and . != "directus_revisions");
    {tables_compared: ($B | length),
     strict_mismatches: [$B | keys[] | select(system | not) | select($A[.] != $B[.])],
     informational_changes: [$B | keys[] | select(system) | select($A[.] != $B[.])],
     new_tables: [$A | keys[] | select($B[.] == null)]}' > "$3"
  [ "$(jq '.strict_mismatches | length' "$3")" = "0" ]
}

# A data mismatch is recorded and the rehearsal goes on, so one run shows every
# finding; the last step fails the job when anything was recorded.
rh_record_compare() { # step ok
  [ "$2" = "true" ] || echo "$1" >> "$REH_RESULTS/rehearsal-data-mismatches.txt"
}
rh_assert_no_mismatch() {
  [ ! -s "$REH_RESULTS/rehearsal-data-mismatches.txt" ] || { echo "data mismatch in: $(paste -sd, "$REH_RESULTS/rehearsal-data-mismatches.txt")"; return 1; }
}

# Run an update with the candidate CLI, capture output, never fail the shell.
rh_update() { # label [extra args...]; sets RH_RC and RH_SECONDS
  local label="$1"; shift
  local start=$SECONDS
  RH_RC=0
  timeout 2400 "$NATIVE_CLI_PATH" --state-dir "$NATIVE_STATE_DIR" server update --path "$REH_INSTALL" \
    --image-tag "$IMAGE_TAG" "$@" --json > "$REH_RESULTS/rehearsal-$label-update.json" 2> "$REH_RESULTS/rehearsal-$label-update-stderr.txt" || RH_RC=$?
  RH_SECONDS=$((SECONDS - start))
}
# The fixture has no admin email: success or the degraded completion-email gate both count.
rh_update_completed() {
  [ "$RH_RC" = "0" ] || { [ "$(rh_status .status)" = "degraded" ] && [ "$(rh_status .step)" = "completion-email" ]; }
}
rh_latest_cutover_dir() { find "$REH_INSTALL/.openmates/cutover" -mindepth 1 -maxdepth 1 -type d 2> /dev/null | sort | tail -1; }
