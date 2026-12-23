#!/usr/bin/env bash
# Step 4: update to the candidate with the switch off; nothing may change.
source "$(dirname "$0")/lib.sh"
export OPENMATES_SELFHOST_TEMPLATE_DIR="$GITHUB_WORKSPACE/frontend/packages/openmates-cli/templates"
export OPENMATES_SKIP_IMAGE_PULL=1 OPENMATES_SKIP_RUNTIME_MONITORING=1
unset OPENMATES_CUTOVER_FAIL_AT
rh_env_is OPENMATES_DATA_BACKEND rust && exit 1

migrations_before="$(rh_psql -At -c "SELECT CASE WHEN to_regclass('openmates_schema.migrations') IS NULL THEN 0 ELSE (SELECT count(*) FROM openmates_schema.migrations) END")"
rh_update off
rh_update_completed || { echo "switch-off update failed rc=$RH_RC"; exit 1; }
rh_wait_health 300
rh_container_running cms
rh_not_running data-layer
test ! -e "$REH_INSTALL/.openmates/data-backend-rust.json"
migrations_after="$(rh_psql -At -c "SELECT CASE WHEN to_regclass('openmates_schema.migrations') IS NULL THEN 0 ELSE (SELECT count(*) FROM openmates_schema.migrations) END")"
test "$migrations_before" = "$migrations_after"
profiles_now="$(grep "^COMPOSE_PROFILES=" "$REH_INSTALL/.env" | cut -d= -f2-)"
test "$profiles_now" = "$(cat "$REH_RESULTS/rehearsal-compose-profiles.txt")"
# Service lists of the updated compose file with and without the directus profile.
without_directus="$(printf '%s' "$profiles_now" | tr ',' '\n' | grep -vx directus | paste -sd, -)"
compose_services() { (cd "$REH_INSTALL" && COMPOSE_PROFILES="$1" docker compose --env-file .env -f backend/core/docker-compose.selfhost.yml config --services | sort | paste -sd, -); }
services_without="$(compose_services "$without_directus")"
services_with="$(compose_services "${without_directus:+$without_directus,}directus")"
rh_digests "$REH_RESULTS/rehearsal-digests-off.json"
compare_ok=true
rh_compare "$REH_RESULTS/rehearsal-digests-before.json" "$REH_RESULTS/rehearsal-digests-off.json" "$REH_RESULTS/rehearsal-off-compare.json" || compare_ok=false
jq -n --argjson rc "$RH_RC" --argjson seconds "$RH_SECONDS" --argjson ok "$compare_ok" --argjson mig "$migrations_after" --arg profiles "$profiles_now" --arg sw "$services_without" --arg sd "$services_with" \
  --slurpfile compare "$REH_RESULTS/rehearsal-off-compare.json" \
  '{compose_profiles: $profiles, compose_profiles_unchanged: true, services_without_directus_profile: ($sw | split(",")), services_with_directus_profile: ($sd | split(",")), update_exit_code: $rc, update_s: $seconds, cms_running: true, data_layer_running: false, cutover_marker: false, migration_rows: $mig, digests_equal: $ok, compare: $compare[0]}' > "$REH_RESULTS/rehearsal-off.json"
$compare_ok
