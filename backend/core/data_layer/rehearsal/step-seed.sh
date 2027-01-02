#!/usr/bin/env bash
# Steps 2 and 3: seed synthetic data, then checksum snapshot A.
source "$(dirname "$0")/lib.sh"
# Production size plus 10% headroom (see seed_synthetic.sql).
SCALE="${REHEARSAL_SCALE:-110}"
start=$SECONDS
rh_psql -At -v "scale=$SCALE" -f - < "$REH_DIR/seed_synthetic.sql" > "$REH_RESULTS/rehearsal-seed.raw"
jq -e . "$REH_RESULTS/rehearsal-seed.raw" > /dev/null
jq --argjson seconds "$((SECONDS - start))" '. + {seed_seconds: $seconds}' "$REH_RESULTS/rehearsal-seed.raw" > "$REH_RESULTS/rehearsal-seed.json"
rm -f "$REH_RESULTS/rehearsal-seed.raw"
jq -c . "$REH_RESULTS/rehearsal-seed.json"

start=$SECONDS
rh_digests "$REH_RESULTS/rehearsal-digests-before.json"
echo "snapshot A: $(jq 'length' "$REH_RESULTS/rehearsal-digests-before.json") tables in $((SECONDS - start))s"
test "$(jq '.chats.rows' "$REH_RESULTS/rehearsal-digests-before.json")" -gt 0
