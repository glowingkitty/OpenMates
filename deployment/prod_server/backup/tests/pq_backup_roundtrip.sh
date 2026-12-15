#!/usr/bin/env bash
# Isolated round trip of the nightly backup's real snapshot, bundle, encrypt and
# decrypt steps with a post-quantum age identity. No production, no dev stack:
# throwaway Vault containers and volumes only, all removed at the end.
#
#   throwaway Vault (file storage, 1 key share) -> transit key -> ciphertext
#   -> vault_snapshot + write_bundle_manifest + bundle_tar + age_encrypt_stream
#   -> age_decrypt_stream -> checksums -> second Vault from the restored volume
#   -> unseal with the restored unseal key -> transit decrypt == sample value.
#
# Needs docker, age >= 1.3, age-keygen, age-inspect (openmates-prod-backup-install-age.sh
# installs them; OPENMATES_BACKUP_BIN_DIR points at them). With
# OPENMATES_REQUIRE_PQ_BACKUP_ROUNDTRIP=1 a missing tool FAILS instead of skipping.
set -Eeuo pipefail
umask 077

here="$(dirname "$(readlink -f "$0")")"
repo="$(readlink -f "${here}/../../../..")"
source "${here}/../openmates-prod-backup-lib.sh"

missing=()
for tool in docker age age-keygen age-inspect; do
  command -v "$tool" >/dev/null 2>&1 || missing+=("$tool")
done
if (( ${#missing[@]} )); then
  if [[ "${OPENMATES_REQUIRE_PQ_BACKUP_ROUNDTRIP:-}" == "1" ]]; then
    echo "FAIL: required tools missing: ${missing[*]}" >&2; exit 1
  fi
  echo "SKIP: tools missing: ${missing[*]} (set OPENMATES_REQUIRE_PQ_BACKUP_ROUNDTRIP=1 to fail)"; exit 0
fi
docker info >/dev/null 2>&1 || {
  [[ "${OPENMATES_REQUIRE_PQ_BACKUP_ROUNDTRIP:-}" == "1" ]] && { echo "FAIL: docker daemon unreachable" >&2; exit 1; }
  echo "SKIP: docker daemon unreachable"; exit 0; }

run_id="pqrt-$$-$(date +%s)"
image="${OPENMATES_ROUNDTRIP_VAULT_IMAGE:-hashicorp/vault:1.19}"
config="${repo}/backend/core/vault/config"
tmp="$(mktemp -d)"
v1="${run_id}-vault1"; v2="${run_id}-vault2"
vol_data="${run_id}-data"; vol_setup="${run_id}-setup"; vol_restored="${run_id}-restored"
cleanup() {
  docker rm -f "$v1" "$v2" >/dev/null 2>&1 || true
  docker volume rm "$vol_data" "$vol_setup" "$vol_restored" >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }

start_vault() { # name volume
  docker run -d --name "$1" --cap-add IPC_LOCK -v "$2:/vault/file" -v "${config}:/vault/config:ro" \
    "$image" vault server -config=/vault/config/vault.hcl >/dev/null
  local i rc
  for i in $(seq 1 40); do
    rc=0; docker exec -e VAULT_ADDR=http://127.0.0.1:8200 "$1" vault status >/dev/null 2>&1 || rc=$?
    (( rc == 0 || rc == 2 )) && return 0
    sleep 1
  done
  fail "vault $1 did not start"
}
vx() { local name="$1"; shift; docker exec -i -e VAULT_ADDR=http://127.0.0.1:8200 -e VAULT_TOKEN="${ROOT_TOKEN:-}" "$name" "$@"; }

log "start source Vault, init with 1 key share, unseal, transit"
docker volume create "$vol_data" >/dev/null; docker volume create "$vol_setup" >/dev/null
start_vault "$v1" "$vol_data"
init_json="$(vx "$v1" vault operator init -key-shares=1 -key-threshold=1 -format=json)"
unseal_key="$(python3 -c 'import json,sys; print(json.load(sys.stdin)["unseal_keys_b64"][0])' <<<"$init_json")"
ROOT_TOKEN="$(python3 -c 'import json,sys; print(json.load(sys.stdin)["root_token"])' <<<"$init_json")"
vx "$v1" vault operator unseal "$unseal_key" >/dev/null
vx "$v1" vault secrets enable transit >/dev/null
vx "$v1" vault write -f transit/keys/roundtrip >/dev/null
sample="pq-backup-sample-$(head -c 9 /dev/urandom | base64 | tr -dc 'A-Za-z0-9')"
ciphertext="$(vx "$v1" vault write -field=ciphertext transit/encrypt/roundtrip plaintext="$(printf '%s' "$sample" | base64 -w0)")"
[[ "$ciphertext" == vault:* ]] || fail "transit encrypt failed"
# Same layout as prod: unseal.key and api.token live in the vault-setup volume.
printf '%s\n' "$unseal_key" | docker run --rm -i -v "${vol_setup}:/s" --entrypoint sh "$image" -c 'cat > /s/unseal.key'
printf '%s' "$ROOT_TOKEN" | docker run --rm -i -v "${vol_setup}:/s" --entrypoint sh "$image" -c 'cat > /s/api.token'

log "backup steps: snapshot, bundle, encrypt with a fresh post-quantum identity"
work="${tmp}/work"; mkdir -p "$work"
printf 'select 1;\n' > "${tmp}/postgres.sql"
tar -czf "${work}/core.tar.gz" -C "$tmp" postgres.sql
vault_snapshot "$v1" "$image" "$vol_data" "$vol_setup" "${work}/vault.tar.gz"
write_bundle_manifest "$work" "20260101T000000Z" "roundtrip" "age-mlkem768x25519"
age-keygen -pq -o "${tmp}/identity.txt" 2>/dev/null
age-keygen -y "${tmp}/identity.txt" > "${tmp}/recipient.age"
age_recipient_check "${tmp}/recipient.age" || fail "pq recipient refused"
bundle_tar "$work" | age_encrypt_stream "${tmp}/recipient.age" > "${tmp}/backup.tar.age"
age_assert_pq_only "${tmp}/backup.tar.age" || fail "age file is not mlkem768x25519 only"
age-inspect "${tmp}/backup.tar.age" | grep -q 'mlkem768x25519' || fail "no mlkem768x25519 stanza"
if age-inspect "${tmp}/backup.tar.age" | grep -qiE '"x25519"|scrypt'; then fail "classical stanza present"; fi

log "recipient guard refuses classical and mixed recipients"
age-keygen -o "${tmp}/classic.txt" 2>/dev/null
age-keygen -y "${tmp}/classic.txt" > "${tmp}/classic-recipient.txt"
if age_recipient_check "${tmp}/classic-recipient.txt" >/dev/null 2>&1; then fail "classical recipient accepted"; fi
cat "${tmp}/recipient.age" "${tmp}/classic-recipient.txt" > "${tmp}/mixed.txt"
if age_recipient_check "${tmp}/mixed.txt" >/dev/null 2>&1; then fail "mixed recipients accepted"; fi
if age_decrypt_stream "${tmp}/classic.txt" < "${tmp}/backup.tar.age" >/dev/null 2>&1; then fail "classical identity decrypted the backup"; fi

log "restore: decrypt, checksums, second Vault from the restored volume"
restore="${tmp}/restore"; mkdir -p "$restore/bundle" "$restore/vault"
age_decrypt_stream "${tmp}/identity.txt" < "${tmp}/backup.tar.age" | tar -xf - -C "$restore/bundle"
(cd "$restore/bundle" && sha256sum --quiet -c checksums.sha256)
python3 -c 'import json,sys; assert json.load(open(sys.argv[1]))["encryption"] == "age-mlkem768x25519"' "$restore/bundle/manifest.json"
tar -xzf "$restore/bundle/vault.tar.gz" -C "$restore/vault"
docker volume create "$vol_restored" >/dev/null
docker run --rm -v "${vol_restored}:/dst" -v "${restore}/vault/vault-data:/src:ro" --entrypoint sh "$image" -c 'cp -a /src/. /dst/'
start_vault "$v2" "$vol_restored"
restored_key="$(cat "$restore/vault/vault-setup-data/unseal.key")"
[[ "$restored_key" == "$unseal_key" ]] || fail "restored unseal key differs"
vx "$v2" vault operator unseal "$restored_key" >/dev/null
ROOT_TOKEN="$(cat "$restore/vault/vault-setup-data/api.token")"
plain_b64="$(vx "$v2" vault write -field=plaintext transit/decrypt/roundtrip ciphertext="$ciphertext")"
[[ "$(printf '%s' "$plain_b64" | base64 -d)" == "$sample" ]] || fail "restored Vault decrypted a different value"

echo "PASS: post-quantum backup round trip (snapshot, age mlkem768x25519, restore, unseal, transit decrypt)"
