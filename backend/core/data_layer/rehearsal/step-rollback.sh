#!/usr/bin/env bash
# Step 5: forced failure of the last cutover check; the previous version must be restored.
source "$(dirname "$0")/lib.sh"
export OPENMATES_SELFHOST_TEMPLATE_DIR="$GITHUB_WORKSPACE/frontend/packages/openmates-cli/templates"
export OPENMATES_SKIP_IMAGE_PULL=1 OPENMATES_SKIP_RUNTIME_MONITORING=1
rh_env_set OPENMATES_DATA_BACKEND rust
OPENMATES_CUTOVER_FAIL_AT=integrity-final rh_update rollback --rehearsal
test "$RH_RC" != "0"
rh_wait_health 600
rh_container_running cms
curl -fsS --max-time 5 http://localhost:8000/v1/health > /dev/null
rh_env_is OPENMATES_DATA_BACKEND directus
test "$(rh_status .step)" = "directus-cutover"
test "$(rh_status .failureCode)" = "cutover_integrity_final_failed"
test ! -e "$REH_INSTALL/.openmates/data-backend-rust.json"
rh_digests "$REH_RESULTS/rehearsal-digests-rollback.json"
compare_ok=true
rh_compare "$REH_RESULTS/rehearsal-digests-before.json" "$REH_RESULTS/rehearsal-digests-rollback.json" "$REH_RESULTS/rehearsal-rollback-compare.json" || compare_ok=false
jq -n --argjson rc "$RH_RC" --argjson seconds "$RH_SECONDS" --argjson ok "$compare_ok" \
  --arg code "$(rh_status .failureCode)" --slurpfile compare "$REH_RESULTS/rehearsal-rollback-compare.json" \
  '{update_exit_code: $rc, update_s: $seconds, failure_code: $code, backend_restored_to_directus: true, cms_running: true, api_health: 200, digests_equal: $ok, compare: $compare[0]}' > "$REH_RESULTS/rehearsal-rollback.json"
rh_record_compare rollback "$compare_ok"
