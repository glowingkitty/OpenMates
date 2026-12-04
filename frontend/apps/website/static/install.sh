#!/bin/sh
# OpenMates CLI installer: curl -fsSL https://openmates.org/install.sh | sh
# Installs only the `openmates` binary into $OPENMATES_INSTALL_DIR (default
# ~/.local/bin). No sudo, no Docker. Env: OPENMATES_VERSION, OPENMATES_INSTALL_DIR,
# OPENMATES_DOWNLOAD_BASE (release download URL prefix, for mirrors/tests),
# OPENMATES_NO_MODIFY_PATH=1 (never touch shell profiles).
# Everything runs inside main(), so a download cut off mid-pipe executes nothing.
set -eu

main() {
  REPO_BASE="https://github.com/glowingkitty/OpenMates/releases/download"
  die() { printf 'openmates install: %s\n' "$*" >&2; exit 1; }
  need() { command -v "$1" >/dev/null 2>&1 || die "required tool not found: $1"; }

  need uname; need tar; need mkdir; need cp; need chmod; need mktemp
  if command -v curl >/dev/null 2>&1; then
    fetch() { curl -fsSL "$1" -o "$2"; }
    fetch_stdout() { curl -fsSL -A "openmates-install-sh" "$1"; }
  elif command -v wget >/dev/null 2>&1; then
    fetch() { wget -q -O "$2" "$1"; }
    fetch_stdout() { wget -q -O - -U "openmates-install-sh" "$1"; }
  else
    die "curl or wget is required"
  fi

  if command -v sha256sum >/dev/null 2>&1; then sha_of() { sha256sum "$1" | cut -d ' ' -f 1; }
  elif command -v shasum >/dev/null 2>&1; then sha_of() { shasum -a 256 "$1" | cut -d ' ' -f 1; }
  else die "sha256sum or shasum is required to verify the download"; fi

  os=$(uname -s); arch=$(uname -m)
  case "$os" in
    Darwin) os_part=apple-darwin ;;
    Linux) os_part=unknown-linux-gnu ;;
    *) die "unsupported OS: $os (supported: macOS, Linux)" ;;
  esac
  case "$arch" in
    x86_64|amd64) arch_part=x86_64 ;;
    arm64|aarch64) arch_part=aarch64 ;;
    *) die "unsupported architecture: $arch (supported: x86_64, arm64)" ;;
  esac
  target="$arch_part-$os_part"

  version=${OPENMATES_VERSION:-}
  if [ -z "$version" ]; then
    # crates.io, not the GitHub API: no 60 requests/hour per IP limit at a shared venue
    version=$(fetch_stdout "https://crates.io/api/v1/crates/openmates" \
      | tr ',' '\n' | sed -n 's/.*"max_version" *: *"\([^"]*\)".*/\1/p' | head -n 1) || version=
    [ -n "$version" ] || die "could not resolve the latest version from crates.io; set OPENMATES_VERSION"
  fi

  base=${OPENMATES_DOWNLOAD_BASE:-$REPO_BASE}
  base=${base%/}
  name="openmates-$version-$target"
  url="$base/openmates-v$version/$name.tar.gz"

  install_dir=${OPENMATES_INSTALL_DIR:-$HOME/.local/bin}
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/openmates-install.XXXXXX") || die "cannot create a temp directory"
  trap 'rm -rf "$tmp"' EXIT INT TERM

  printf 'Downloading OpenMates CLI %s (%s)\n' "$version" "$target"
  fetch "$url" "$tmp/$name.tar.gz" || die "download failed: $url"
  fetch "$url.sha256" "$tmp/$name.tar.gz.sha256" || die "checksum download failed: $url.sha256"

  expected=$(cut -d ' ' -f 1 "$tmp/$name.tar.gz.sha256" | head -n 1)
  actual=$(sha_of "$tmp/$name.tar.gz")
  if [ -z "$expected" ] || [ "$expected" != "$actual" ]; then
    die "checksum mismatch for $name.tar.gz (expected $expected, got $actual); nothing installed"
  fi

  tar -xzf "$tmp/$name.tar.gz" -C "$tmp" || die "could not extract the archive"
  [ -f "$tmp/$name/openmates" ] || die "archive does not contain the openmates binary"

  mkdir -p "$install_dir" || die "cannot create $install_dir"
  cp "$tmp/$name/openmates" "$install_dir/openmates.new" && chmod 755 "$install_dir/openmates.new" \
    && mv -f "$install_dir/openmates.new" "$install_dir/openmates" || die "cannot write to $install_dir"
  printf 'Installed %s/openmates\n' "$install_dir"

  case ":$PATH:" in
    *":$install_dir:"*) ;;
    *)
      line="export PATH=\"$install_dir:\$PATH\""
      profile=
      if [ -z "${OPENMATES_NO_MODIFY_PATH:-}" ]; then
        case "${SHELL:-}" in
          */zsh) profile="$HOME/.zshrc" ;;
          */bash) if [ "$os" = Darwin ]; then profile="$HOME/.bash_profile"; else profile="$HOME/.bashrc"; fi ;;
          *) profile="$HOME/.profile" ;;
        esac
      fi
      if [ -n "$profile" ]; then
        if ! grep -qsF "$line" "$profile"; then
          printf '\n# Added by the OpenMates installer\n%s\n' "$line" >> "$profile"
        fi
        printf '%s is not on your PATH; added it to %s. Restart your shell or run:\n  %s\n' "$install_dir" "$profile" "$line"
      else
        printf '%s is not on your PATH. Add this line to your shell profile:\n  %s\n' "$install_dir" "$line"
      fi
      ;;
  esac

  "$install_dir/openmates" --version
}

main "$@"
