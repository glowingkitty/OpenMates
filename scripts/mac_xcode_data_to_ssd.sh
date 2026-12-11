#!/usr/bin/env bash
# Move Xcode's heavy data from the internal drive to an external APFS SSD volume.
#
# Run this yourself in Terminal on the build Mac (user kitty), with Xcode, Simulator and
# xcodebuild closed. No sudo. Xcode.app and the system simulator runtimes stay internal.
#
# For each folder it copies with ditto to "<root>/<name>", checks the file count, renames the
# original to "<orig>.moved-to-ssd", and links the old path to the copy. At the end you are
# asked once whether to delete the .moved-to-ssd copies (that frees the internal space).
# It also points Xcode's DerivedData at the SSD, and writes the data root to
# ~/.config/openmates/mac-data-root so the OpenMates build helpers put their build output in
# "<root>/openmates-build" (and stop with a clear message when the SSD is unplugged).
set -euo pipefail

VOLUME="/Volumes/Photos and more"
ROOT="$VOLUME/Xcode Data"
CONFIG="$HOME/.config/openmates/mac-data-root"
DEV="$HOME/Library/Developer"
ITEMS=(
  "$DEV/Xcode/DerivedData"
  "$DEV/Xcode/Archives"
  "$DEV/Xcode/iOS DeviceSupport"
  "$DEV/CoreSimulator/Devices"
)

fail() { echo "ERROR: $*" >&2; exit 1; }

# Guards: the SSD is a mounted APFS volume and nothing Xcode-related is running.
[[ -d "$VOLUME" ]] || fail "$VOLUME is not mounted: plug the SSD in, then rerun."
if ! diskutil info "$VOLUME" 2>/dev/null | grep -Eq 'File System Personality:[[:space:]]+APFS|Type \(Bundle\):[[:space:]]+apfs'; then
  fail "$VOLUME is not an APFS volume."
fi
for process in Xcode Simulator xcodebuild; do
  if pgrep -x "$process" >/dev/null; then
    fail "$process is running: quit it, then rerun."
  fi
done

echo "Internal free space before:"
df -h /
mkdir -p "$ROOT"

moved=()
for orig in "${ITEMS[@]}"; do
  name="$(basename "$orig")"
  target="$ROOT/$name"
  if [[ -L "$orig" ]]; then
    case "$(readlink "$orig")" in
      "$ROOT"/*) echo "skip (already on the SSD): $orig"; continue ;;
    esac
    fail "$orig is a symlink to somewhere else: resolve it by hand first."
  fi
  if [[ ! -e "$orig" ]]; then
    echo "skip (missing): $orig"
    continue
  fi
  [[ -e "$orig.moved-to-ssd" ]] && fail "$orig.moved-to-ssd already exists: delete or rename it, then rerun."
  [[ -e "$target" ]] && fail "$target already exists on the SSD: check it, then rerun."

  echo "copying: $orig -> $target"
  ditto "$orig" "$target"
  before="$(find "$orig" | wc -l | tr -d ' ')"
  after="$(find "$target" | wc -l | tr -d ' ')"
  if [[ "$before" != "$after" ]]; then
    rm -rf "$target"
    fail "file count differs for $name ($before vs $after): copy removed, original untouched."
  fi
  mv "$orig" "$orig.moved-to-ssd"
  ln -s "$target" "$orig"
  moved+=("$orig.moved-to-ssd")
  echo "moved: $name ($before entries)"
done

mkdir -p "$ROOT/DerivedData" "$ROOT/openmates-build"
defaults write com.apple.dt.Xcode IDECustomDerivedDataLocation "$ROOT/DerivedData"
mkdir -p "$(dirname "$CONFIG")"
printf '%s\n' "$ROOT" > "$CONFIG"
echo "Data root written to $CONFIG: $ROOT"

if (( ${#moved[@]} > 0 )); then
  echo "The internal copies are still there (they take the same space again):"
  printf '  %s\n' "${moved[@]}"
  read -r -p "Delete these internal copies now? [y/N] " answer
  if [[ "$answer" == [yY] ]]; then
    for copy in "${moved[@]}"; do
      rm -rf "$copy"
      echo "deleted: $copy"
    done
  else
    echo "Kept. Delete them yourself later to free the space."
  fi
fi

echo "Internal free space after:"
df -h /
