#!/usr/bin/env bash
# Installs the pinned age release (ML-KEM-768 + X25519 hybrid support) into
# ~/openmates-backup/bin. The tarball is verified against a SHA-256 pinned in this
# script before anything is extracted; a mismatch refuses the install.
#
# Digests are the ones GitHub publishes for the official FiloSottile/age release
# assets, cross-checked by hashing the downloaded files.
set -Eeuo pipefail
umask 022

AGE_VERSION="v1.3.2"
AGE_SHA256_LINUX_AMD64="cbe24006683f8eb669266162894b9a522a1af52f2665fbc63a4bb032ed26ac10"
AGE_SHA256_LINUX_ARM64="6b8dc4333c53a5a57c9e5834e3a48f92605d7154014cd07269ff3327db5d37f4"
BIN_DIR="${OPENMATES_BACKUP_BIN_DIR:-$HOME/openmates-backup/bin}"
BASE_URL="${OPENMATES_AGE_BASE_URL:-https://github.com/FiloSottile/age/releases/download}"

case "$(uname -m)" in
  x86_64|amd64) arch="amd64"; expected="$AGE_SHA256_LINUX_AMD64" ;;
  aarch64|arm64) arch="arm64"; expected="$AGE_SHA256_LINUX_ARM64" ;;
  *) echo "unsupported architecture: $(uname -m)" >&2; exit 1 ;;
esac

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
asset="age-${AGE_VERSION}-linux-${arch}.tar.gz"
curl -fsSL --max-time 300 -o "${tmp}/${asset}" "${BASE_URL}/${AGE_VERSION}/${asset}"

actual="$(sha256sum "${tmp}/${asset}" | cut -d' ' -f1)"
if [[ "$actual" != "$expected" ]]; then
  echo "ERROR: SHA-256 mismatch for ${asset}: expected ${expected}, got ${actual}; refusing to install" >&2
  exit 1
fi

mkdir "${tmp}/x"
tar -xzf "${tmp}/${asset}" -C "${tmp}/x"
mkdir -p "$BIN_DIR"
for tool in age age-keygen age-inspect; do
  install -m 755 "${tmp}/x/age/${tool}" "${BIN_DIR}/${tool}"
done
"${BIN_DIR}/age" --version
echo "installed age ${AGE_VERSION} (${arch}) to ${BIN_DIR}"
