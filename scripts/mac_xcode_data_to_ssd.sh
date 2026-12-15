#!/usr/bin/env bash
# Move Xcode's heavy data (DerivedData, Archives, iOS DeviceSupport, simulator devices) to the
# external data volume "Photos & More" (policy data_volume in config/disk-policy/build-mac.json).
# The Mac maintenance does the same automatically; this runs it by hand on the build Mac.
# No sudo. Quit Xcode and Simulator first. See scripts/_apple_data_volume.py.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
df -h /System/Volumes/Data | tail -1
/usr/bin/python3 "$here/_apple_data_volume.py"
df -h /System/Volumes/Data | tail -1
