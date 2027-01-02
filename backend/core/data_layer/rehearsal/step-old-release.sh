#!/usr/bin/env bash
# Step 1: build the previous release's CLI and install plus start it from published images.
source "$(dirname "$0")/lib.sh"
OLD_COMMIT=a5d416559bcafb765962657319c503a04e187214 # origin/main, release v0.36.0
OLD_TAG=v0.36.0

# Free runner disk: the cutover needs max(10 GB, 2x database) free.
sudo rm -rf /usr/share/dotnet /usr/local/lib/android /opt/ghc /usr/local/share/boost 2> /dev/null || true
# The E2B sandbox has a 30 GB disk: the release images are built by now, so
# their build cache and the current CLI's compile intermediates (the binary
# stays) make room for the v0.36 images and the old CLI build.
docker builder prune -af > /dev/null
rm -rf frontend/packages/openmates-tui-native/target/release/{deps,build,incremental,.fingerprint}
df -h / | tail -1

rm -rf "$REH_OLD_ROOT"
mkdir -p "$REH_OLD_ROOT/src"
(
  cd "$REH_OLD_ROOT/src"
  git init -q .
  for attempt in 1 2 3; do
    git fetch -q --depth 1 https://github.com/glowingkitty/OpenMates "$OLD_COMMIT" && break
    [ "$attempt" != 3 ] || exit 1
    sleep 20
  done
  git checkout -q FETCH_HEAD
  test "$(git rev-parse HEAD)" = "$OLD_COMMIT"
)
cargo +1.98.1 build --release --locked -p openmates --bin openmates --target-dir "$REH_OLD_ROOT/target" \
  --manifest-path "$REH_OLD_ROOT/src/Cargo.toml"
"$REH_OLD_CLI" --version
rm -rf "$REH_OLD_ROOT/target/release/"{deps,build,incremental,.fingerprint}
df -h / | tail -1

TEMPLATES="$REH_OLD_ROOT/src/frontend/packages/openmates-cli/templates"
if [ -d "$TEMPLATES" ]; then export OPENMATES_SELFHOST_TEMPLATE_DIR="$TEMPLATES"; else unset OPENMATES_SELFHOST_TEMPLATE_DIR; fi
export OPENMATES_SKIP_RUNTIME_MONITORING=1
unset OPENMATES_SKIP_IMAGE_PULL

start=$SECONDS
timeout 1500 "$REH_OLD_CLI" --state-dir "$NATIVE_STATE_DIR" server install --path "$REH_INSTALL" --image-tag "$OLD_TAG"
# Worker profiles as production has them (v0.36 defines workers-* profiles only).
rh_env_set COMPOSE_PROFILES workers-lite
for attempt in 1 2; do
  timeout 1800 "$REH_OLD_CLI" --state-dir "$NATIVE_STATE_DIR" server start --path "$REH_INSTALL" --worker-mode lite --server-profile minimal && break
  [ "$attempt" != 2 ] || exit 1
  sleep 30
done
rh_wait_health 600
rh_container_running cms
grep "^COMPOSE_PROFILES=" "$REH_INSTALL/.env" | cut -d= -f2- > "$REH_RESULTS/rehearsal-compose-profiles.txt"
grep -q "workers-" "$REH_RESULTS/rehearsal-compose-profiles.txt"
jq -n --arg commit "$OLD_COMMIT" --arg tag "$OLD_TAG" --argjson seconds "$((SECONDS - start))" \
  '{old_commit: $commit, old_image_tag: $tag, install_and_start_s: $seconds, api_healthy: true}' > "$REH_RESULTS/rehearsal-old-release.json"
