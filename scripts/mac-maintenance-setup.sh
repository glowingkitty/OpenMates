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
# The enqueue starts the queue worker in the background; without KillMode=process systemd
# kills it when this oneshot exits, so scheduled maintenance only ran when a chat's enqueue
# happened to start a worker (7-11 Dec 2026: queued for four days, never run).
KillMode=process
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

# No build data on the Mac's internal disk (owner, 19 Dec 2026, TASK-8594): every 10 minutes ask the Mac
# (read-only) whether the Xcode data SSD is mounted and how much internal space is free; alert Marco once
# per spell, requeue builds held for a missing SSD, queue a maintenance when the Mac guard is not running.
cat > "$SYSTEMD_DIR/openmates-mac-ssd-watch.service" <<UNIT
[Unit]
Description=Check the shared build Mac's Xcode data SSD and internal free space

[Service]
Type=oneshot
KillMode=process
WorkingDirectory=$PROJECT_ROOT
TimeoutStartSec=5min
ExecStart=/usr/bin/python3 $PROJECT_ROOT/scripts/mac_testflight_queue.py ssd-check
UNIT

cat > "$SYSTEMD_DIR/openmates-mac-ssd-watch.timer" <<UNIT
[Unit]
Description=Check the build Mac's Xcode data SSD every 10 minutes

[Timer]
OnBootSec=5min
OnUnitActiveSec=10min
Persistent=true

[Install]
WantedBy=timers.target
UNIT

systemctl --user daemon-reload
systemctl --user enable --now openmates-mac-maintenance.timer openmates-mac-ssd-watch.timer
systemctl --user status openmates-mac-maintenance.timer openmates-mac-ssd-watch.timer --no-pager | head -12
