#!/usr/bin/env bash
# Directus 11.5 vs the Rust items gateway, natively in an E2B sandbox (no containers).
#
# Run (needs the release data-layer binary; heavy_slot sends it to E2B):
#   python3 scripts/heavy_slot.py run --timeout 3000 -- bash -c \
#     "cargo build --release --manifest-path backend/core/data_layer/Cargo.toml && bash backend/core/data_layer/bench/run_bench.sh"
#
# Steps: Postgres from apt, Directus from npm (same minor as the CI parity job), the production
# schema setup program, the data-layer migrations and roles, the parity seed, then
# tests/items_gateway_bench.py. Passwords and tokens are generated at run time and kept in a 0600
# env file outside the repository. Results: backend/core/data_layer/bench/results/.
# Tunables: BENCH_RUNS, BENCH_REQUESTS, BENCH_WRITE_REQUESTS, BENCH_DURATION, BENCH_QUIET.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
DL="$REPO/backend/core/data_layer"
echo "bench host: $(hostname) kernel $(uname -r) cpus $(nproc)"
case "$(hostname)" in
  *e2b*) ;;
  *) echo "refusing to run outside an E2B sandbox" >&2; exit 4 ;;
esac

WORK="${BENCH_WORK:-/tmp/om-bench}"
mkdir -p "$WORK/logs" "$DL/bench/results"
ENV_FILE="$WORK/env.sh"
secret() { openssl rand -hex 24; }
PG_PASS="$(secret)"
umask 077
cat >"$ENV_FILE" <<EOF
export PG_PASS=$PG_PASS
export DATABASE_ADMIN_EMAIL=bench-admin@example.org
export DATABASE_ADMIN_PASSWORD=$(secret)
export INTERNAL_API_SHARED_TOKEN=$(secret)
export DIRECTUS_KEY=$(secret)
export DIRECTUS_SECRET=$(secret)
export READER_PASS=$(secret)
export WRITER_PASS=$(secret)
export OPENMATES_DATA_ITEMS_TOKEN=$(openssl rand -hex 32)
export OPENMATES_DATA_ITEMS_WRITE_TOKEN=$(openssl rand -hex 32)
EOF
umask 022
# shellcheck disable=SC1090
. "$ENV_FILE"

echo "== packages"
sudo apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq postgresql postgresql-contrib python3-venv python3-pip curl openssl >/dev/null
PGVER="$(ls /usr/lib/postgresql | sort -n | tail -1)"
sudo pg_ctlcluster "$PGVER" main start || true
for _ in $(seq 1 30); do sudo -u postgres pg_isready -q && break; sleep 1; done
sudo -u postgres psql -qc "CREATE ROLE directus SUPERUSER LOGIN PASSWORD '$PG_PASS'"
sudo -u postgres psql -qc "CREATE DATABASE directus OWNER directus"
export PGPASSWORD="$PG_PASS"
PSQL=(psql -h 127.0.0.1 -U directus -d directus -v ON_ERROR_STOP=1 -q)
PG_VERSION="$("${PSQL[@]}" -Atc 'SHOW server_version')"

echo "== python venv"
python3 -m venv "$WORK/venv"
"$WORK/venv/bin/pip" install -q 'httpx==0.28.1' 'PyYAML' 'requests' 'python-dotenv' 'psycopg[binary]'
PY="$WORK/venv/bin/python"

echo "== directus (Node 22: isolated-vm of Directus 11.5 does not build on Node 24)"
npm install --no-audit --no-fund --loglevel=error --prefix "$WORK/node22" node@22
NODE22_BIN="$WORK/node22/node_modules/node/bin"
export PATH="$NODE22_BIN:$PATH"
node --version
mkdir -p "$WORK/directus" && cd "$WORK/directus"
[ -f package.json ] || npm init -y >/dev/null
DVER="$(npm view 'directus@11.5' version --json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const v=JSON.parse(s);console.log(Array.isArray(v)?v[v.length-1]:v)})')"
npm install --no-audit --no-fund --loglevel=error "directus@$DVER"
EXT="$WORK/extensions"
mkdir -p "$EXT"
for dir in "$REPO"/backend/core/directus/extensions/*/; do
  name="$(basename "$dir")"
  cp -R "$dir" "$EXT/$name"
  mkdir -p "$EXT/$name/dist"
  cp "$dir"src/*.js "$EXT/$name/dist/"
done
cat >"$WORK/start_directus.sh" <<EOF
#!/usr/bin/env bash
. "$ENV_FILE"
export PATH="$NODE22_BIN:\$PATH"
cd "$WORK/directus"
export KEY="\$DIRECTUS_KEY" SECRET="\$DIRECTUS_SECRET" PUBLIC_URL=http://127.0.0.1:8055 HOST=127.0.0.1 PORT=8055
export ADMIN_EMAIL="\$DATABASE_ADMIN_EMAIL" ADMIN_PASSWORD="\$DATABASE_ADMIN_PASSWORD"
export DB_CLIENT=pg DB_HOST=127.0.0.1 DB_PORT=5432 DB_DATABASE=directus DB_USER=directus DB_PASSWORD="\$PG_PASS"
export TELEMETRY=false ACCESS_TOKEN_TTL=6h REFRESH_TOKEN_TTL=30d EXTENSIONS_PATH="$EXT"
exec node node_modules/directus/cli.js start
EOF
sed 's/exec node node_modules\/directus\/cli.js start/exec node node_modules\/directus\/cli.js bootstrap/' "$WORK/start_directus.sh" >"$WORK/bootstrap_directus.sh"
bash "$WORK/bootstrap_directus.sh" >"$WORK/logs/bootstrap.log" 2>&1 || { tail -30 "$WORK/logs/bootstrap.log"; exit 1; }

wait_url() { for _ in $(seq 1 120); do curl -fsS --max-time 2 "$1" >/dev/null 2>&1 && return 0; sleep 1; done; return 1; }
setsid bash "$WORK/start_directus.sh" >"$WORK/logs/directus-setup.log" 2>&1 &
SETUP_PID=$!
wait_url http://127.0.0.1:8055/server/health || { tail -40 "$WORK/logs/directus-setup.log"; exit 1; }

echo "== schema (production setup program)"
sudo mkdir -p /usr/src/app/migrations
sudo cp -r "$REPO"/backend/core/directus/setup/. /usr/src/app/
sudo cp -r "$REPO"/backend/core/directus/schemas /usr/src/app/schemas
sudo cp "$REPO"/backend/core/directus/setup/migrate_*.sql /usr/src/app/migrations/
sudo chown -R "$(id -u):$(id -g)" /usr/src/app
grep -q ' cms$' /etc/hosts || echo "127.0.0.1 cms" | sudo tee -a /etc/hosts >/dev/null
(cd /usr/src/app && CI_FAST_SCHEMA_SETUP=1 DB_HOST=127.0.0.1 DB_PORT=5432 DB_DATABASE=directus DB_USER=directus DB_PASSWORD="$PG_PASS" \
  "$PY" setup_schemas.py >"$WORK/logs/setup_schemas.log" 2>&1) || { tail -40 "$WORK/logs/setup_schemas.log"; exit 1; }
"${PSQL[@]}" -Atc "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'"

echo "== data layer migrations and roles"
FAILED_MIGRATIONS=""
for migration in "$DL"/migrations/*.sql; do
  # A migration outside the items workload must not stop the benchmark; failures are recorded in the results.
  "${PSQL[@]}" --single-transaction -f "$migration" >/dev/null 2>"$WORK/logs/migration.err" \
    || { FAILED_MIGRATIONS="$FAILED_MIGRATIONS $(basename "$migration")"; head -3 "$WORK/logs/migration.err"; }
done
group="$(grep -ohE 'CREATE ROLE om_data_items[a-z_]*' "$DL"/migrations/*items_gateway*.sql | head -1 | awk '{print $3}')"
test -n "$group"
"${PSQL[@]}" <<SQL
CREATE ROLE items_gateway_reader LOGIN PASSWORD '$READER_PASS';
GRANT $group TO items_gateway_reader;
CREATE ROLE items_gateway_writer LOGIN PASSWORD '$WRITER_PASS';
GRANT om_data_items_write TO items_gateway_writer;
INSERT INTO public.openmates_data_audit_identity (actor)
SELECT id FROM public.directus_users WHERE email = '$DATABASE_ADMIN_EMAIL';
SQL

echo "== seed (same hot-path seed as the parity job, through Directus)"
export OM_PARITY_DIRECTUS_URL=http://127.0.0.1:8055 OPENMATES_DATA_URL=http://127.0.0.1:8073
export OM_PARITY_DATABASE_URL="postgres://directus:$PG_PASS@127.0.0.1:5432/directus"
"$PY" "$DL/tests/items_gateway_parity.py" --seed-only --summary "$WORK/seed-summary.json" >"$WORK/logs/seed.log" 2>&1 || { tail -30 "$WORK/logs/seed.log"; exit 1; }
kill -TERM -- "-$SETUP_PID" 2>/dev/null || kill "$SETUP_PID" 2>/dev/null || true
sleep 3
"${PSQL[@]}" -c "ANALYZE" >/dev/null

echo "== gateway start script"
BIN="$DL/target/release/openmates-data-layer"
test -x "$BIN"
cat >"$WORK/start_gateway.sh" <<EOF
#!/usr/bin/env bash
. "$ENV_FILE"
export OPENMATES_DATA_BIND=127.0.0.1:8073 OPENMATES_DATA_WRITE_ACCOUNTABILITY=required
export OPENMATES_DATA_ITEMS_DATABASE_URL="postgres://items_gateway_reader:\$READER_PASS@127.0.0.1:5432/directus"
export OPENMATES_DATA_ITEMS_WRITE_DATABASE_URL="postgres://items_gateway_writer:\$WRITER_PASS@127.0.0.1:5432/directus"
exec "$BIN"
EOF

cat >"$WORK/meta.json" <<EOF
{"postgres": "$PG_VERSION", "directus": "$DVER", "node": "$(node --version)", "rustc": "$(rustc --version)",
 "data_layer_binary_bytes": $(stat -c %s "$BIN"), "seed": "synthetic parity hot-path seed", "containers": "none (native processes)",
 "postgres_settings": "apt defaults", "failed_migrations": "${FAILED_MIGRATIONS:-none}", "directus_extensions": "repository extensions loaded"}
EOF

echo "== benchmark"
export BENCH_DIRECTUS_START="$WORK/start_directus.sh" BENCH_GATEWAY_START="$WORK/start_gateway.sh" BENCH_LOG_DIR="$WORK/logs" BENCH_META="$WORK/meta.json"
export DATABASE_ADMIN_EMAIL DATABASE_ADMIN_PASSWORD OPENMATES_DATA_ITEMS_TOKEN OPENMATES_DATA_ITEMS_WRITE_TOKEN
cd "$REPO"
rc=0
"$PY" "$DL/tests/items_gateway_bench.py" --out "$DL/bench/results/items_gateway_bench.json" \
  --runs "${BENCH_RUNS:-3}" --requests "${BENCH_REQUESTS:-300}" --write-requests "${BENCH_WRITE_REQUESTS:-300}" \
  --duration "${BENCH_DURATION:-20}" --quiet "${BENCH_QUIET:-10}" || rc=$?
echo "== service log tails (no tokens are logged)"
tail -5 "$WORK/logs/directus.log" "$WORK/logs/rust.log" 2>/dev/null || true
exit "$rc"
