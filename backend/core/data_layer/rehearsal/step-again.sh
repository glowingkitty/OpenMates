#!/usr/bin/env bash
# Step 8: switch to Rust again after the way back; the cutover must complete a second time.
source "$(dirname "$0")/lib.sh"
export OPENMATES_SELFHOST_TEMPLATE_DIR="$GITHUB_WORKSPACE/frontend/packages/openmates-cli/templates"
export OPENMATES_SKIP_IMAGE_PULL=1 OPENMATES_SKIP_RUNTIME_MONITORING=1
unset OPENMATES_CUTOVER_FAIL_AT
rm -f "$REH_INSTALL/.openmates/data-backend-rust.json"
rh_env_set OPENMATES_DATA_BACKEND rust
rh_update again
rh_update_completed || { echo "second switch-on update failed rc=$RH_RC"; exit 1; }
rh_wait_health 300
test -e "$REH_INSTALL/.openmates/data-backend-rust.json"
rh_container_running data-layer
rh_not_running cms
markers="$(rh_psql -At -c "SELECT (SELECT count(*) FROM chats WHERE encrypted_title = 'rehearsal-marker') || '|' || (SELECT count(*) FROM messages WHERE encrypted_content LIKE 'rehearsal-marker-%')")"
test "$markers" = "3|6"
jq -n --argjson rc "$RH_RC" --argjson seconds "$RH_SECONDS" '{update_exit_code: $rc, update_s: $seconds, completed: true, data_layer_running: true, cms_running: false, markers_survived: true}' > "$REH_RESULTS/rehearsal-again.json"
rh_assert_no_mismatch
