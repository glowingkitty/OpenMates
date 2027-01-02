#!/usr/bin/env bash
# Step 7: write after the switch, then go back to the previous CLI and Directus by hand.
source "$(dirname "$0")/lib.sh"
export OPENMATES_SKIP_RUNTIME_MONITORING=1
unset OPENMATES_SKIP_IMAGE_PULL OPENMATES_SELFHOST_TEMPLATE_DIR
TEMPLATES="$REH_OLD_ROOT/src/frontend/packages/openmates-cli/templates"
[ ! -d "$TEMPLATES" ] || export OPENMATES_SELFHOST_TEMPLATE_DIR="$TEMPLATES"

# After the switch, writes go through the Rust data layer's database (same Postgres).
rh_psql <<'SQL'
INSERT INTO chats (id, encrypted_title, created_at, updated_at) SELECT md5('rehearsal-marker-chat-' || g)::uuid, 'rehearsal-marker', 1790000000 + g, 1790000000 + g FROM generate_series(1, 3) g;
INSERT INTO messages (id, chat_id, role, encrypted_content, created_at) SELECT md5('rehearsal-marker-message-' || g)::uuid, md5('rehearsal-marker-chat-' || (1 + g % 3))::uuid::text, 'user', 'rehearsal-marker-' || g, 1790000000 + g FROM generate_series(1, 6) g;
SQL
marker_sql="SELECT (SELECT count(*) FROM chats WHERE encrypted_title = 'rehearsal-marker') || '|' || (SELECT count(*) FROM messages WHERE encrypted_content LIKE 'rehearsal-marker-%')"
test "$(rh_psql -At -c "$marker_sql")" = "3|6"

cutover_dir="$(rh_latest_cutover_dir)"
test -f "$cutover_dir/compose.yml" && test -f "$cutover_dir/env"
# The exact way back. Keep this block in sync with rehearsal-way-back.md below.
steps() {
  cat << MD
# Way back from the Rust data layer to Directus (rehearsed in CI)

Run on the server, in the install folder. The Rust data layer and Directus use
the same Postgres and migrations only add objects, so no data is restored.

1. Stop the stack with the previous release CLI:
   \`openmates server stop --path <install>\`
2. Restore the previous compose file and env from the newest cutover snapshot
   (\`<install>/.openmates/cutover/<timestamp>/\`; \`ls\` shows the newest):
   \`cp <snapshot>/compose.yml <install>/backend/core/docker-compose.selfhost.yml\`
   \`cp <snapshot>/env <install>/.env\`
3. Set the switch back to Directus in \`<install>/.env\`:
   \`OPENMATES_DATA_BACKEND=directus\`
4. Start with the previous release CLI:
   \`openmates server start --path <install> --worker-mode lite --server-profile minimal\`
5. Check \`curl -fsS http://localhost:8000/v1/health\`, and that writes made after the switch are present.
6. To try the switch again later, also remove \`<install>/.openmates/data-backend-rust.json\`
   (the cutover marker), set \`OPENMATES_DATA_BACKEND=rust\` and run \`server update\`.
MD
}
steps > "$REH_RESULTS/rehearsal-way-back.md"

old_cli server stop --path "$REH_INSTALL"
cp "$cutover_dir/compose.yml" "$REH_INSTALL/backend/core/docker-compose.selfhost.yml"
cp "$cutover_dir/env" "$REH_INSTALL/.env"
chmod 600 "$REH_INSTALL/.env"
rh_env_set OPENMATES_DATA_BACKEND directus
timeout 1800 "$REH_OLD_CLI" --state-dir "$NATIVE_STATE_DIR" server start --path "$REH_INSTALL" --worker-mode lite --server-profile minimal
rh_wait_health 600
rh_container_running cms
rh_not_running data-layer
test "$(rh_psql -At -c "$marker_sql")" = "3|6"
jq -n --arg dir "$(basename "$cutover_dir")" '{snapshot: $dir, markers_chats: 3, markers_messages: 6, markers_survived: true, api_health: 200, cms_running: true, data_layer_running: false}' > "$REH_RESULTS/rehearsal-way-back.json"
