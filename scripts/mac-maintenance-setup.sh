#!/usr/bin/env bash
# Installs the systemd user timer that queues the Mac disk maintenance every 4 hours
# (owner, 5 Dec 2026, TASK-6543: disk space must never block a Mac build, and cleanup
# is automatic, never a question for Marco). The maintenance runs through the shared
# Mac queue (scripts/mac_testflight_queue.py enqueue-maintenance), so it never overlaps
# a build. Re-run after changing this file.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GIT_COMMON_DIR="$(git -C "$SCRIPT_DIR" rev-parse --path-format=absolute --git-common-dir)"
PROJECT_ROOT="$(cd "$GIT_COMMON_DIR/.." && pwd)"
SYSTEMD_DIR="$HOME/.config/systemd/user"

mkdir -p "$SYSTEMD_DIR"

cat > "$SYSTEMD_DIR/openmates-mac-maintenance.service" <<UNIT
[Unit]
Description=Queue the shared Mac disk maintenance (OpenMates Mac queue)

[Service]
Type=oneshot
WorkingDirectory=$PROJECT_ROOT
TimeoutStartSec=5min
ExecStart=/usr/bin/python3 $PROJECT_ROOT/scripts/mac_testflight_queue.py enqueue-maintenance --reason scheduled
UNIT

cat > "$SYSTEMD_DIR/openmates-mac-maintenance.timer" <<UNIT
[Unit]
Description=Clean the shared build Mac toward 40 GiB free every 4 hours

[Timer]
OnBootSec=15min
OnCalendar=00/4:20
RandomizedDelaySec=5min
Persistent=true

[Install]
WantedBy=timers.target
UNIT

systemctl --user daemon-reload
systemctl --user enable --now openmates-mac-maintenance.timer
systemctl --user status openmates-mac-maintenance.timer --no-pager | head -5
