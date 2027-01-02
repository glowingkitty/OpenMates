#!/usr/bin/env bash
# Step 6: the real switch, with downtime measured by a 1 s health poll.
source "$(dirname "$0")/lib.sh"
export OPENMATES_SELFHOST_TEMPLATE_DIR="$GITHUB_WORKSPACE/frontend/packages/openmates-cli/templates"
export OPENMATES_SKIP_IMAGE_PULL=1 OPENMATES_SKIP_RUNTIME_MONITORING=1
unset OPENMATES_CUTOVER_FAIL_AT
rh_env_set OPENMATES_DATA_BACKEND rust

POLL_LOG="$REH_RESULTS/rehearsal-health-poll.log"
: > "$POLL_LOG"
( while true; do
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 http://localhost:8000/v1/health || true)"
    echo "$(date +%s) ${code:-000}" >> "$POLL_LOG"
    sleep 1
  done ) &
POLL_PID=$!
trap 'kill "$POLL_PID" 2> /dev/null || true' EXIT

start=$SECONDS
rh_update on
rh_wait_health 300
healthy_seconds=$((SECONDS - start))
sleep 3
kill "$POLL_PID" 2> /dev/null || true
trap - EXIT
rh_update_completed || { echo "switch-on update failed rc=$RH_RC"; exit 1; }

test -e "$REH_INSTALL/.openmates/data-backend-rust.json"
rh_not_running cms
rh_container_running data-layer
rh_health
cutover_dir="$(rh_latest_cutover_dir)"
dump="$(find "$cutover_dir" -maxdepth 1 -name 'cutover-*.dump' | head -1)"
test -s "$dump"
docker run --rm -v "$cutover_dir:/c:ro" postgres:13-alpine pg_restore --list "/c/$(basename "$dump")" > "$REH_RESULTS/rehearsal-dump-toc.txt"
test -s "$REH_RESULTS/rehearsal-dump-toc.txt"

rh_digests "$REH_RESULTS/rehearsal-digests-on.json"
compare_ok=true
rh_compare "$REH_RESULTS/rehearsal-digests-before.json" "$REH_RESULTS/rehearsal-digests-on.json" "$REH_RESULTS/rehearsal-on-compare.json" || compare_ok=false
# Downtime: failed polls and the longest unbroken failure stretch, in seconds.
read -r polls failed longest < <(awk '{n++; if ($2 != 200) {f++; run++; if (run > m) m = run} else run = 0} END {print n+0, f+0, m+0}' "$POLL_LOG")
jq -n --argjson seconds "$healthy_seconds" --argjson rc "$RH_RC" --argjson polls "$polls" --argjson failed "$failed" --argjson longest "$longest" \
  --argjson ok "$compare_ok" --arg dump "$(basename "$dump")" --slurpfile compare "$REH_RESULTS/rehearsal-on-compare.json" \
  '{update_exit_code: $rc, update_to_healthy_s: $seconds, health_polls: $polls, failed_polls: $failed, longest_failed_stretch_s: $longest, cms_running: false, data_layer_running: true, api_health: 200, cutover_marker: true, backup_dump: $dump, backup_listable: true, digests_equal: $ok, compare: $compare[0]}' > "$REH_RESULTS/rehearsal-on.json"
jq -c . "$REH_RESULTS/rehearsal-on.json"
rh_record_compare on "$compare_ok"
