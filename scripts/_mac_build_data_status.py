"""Read-only build-data status of the build Mac (TASK-8594), run under a no-write sandbox.

Sent by apple_no_delete_guard.build_data_status_command(); reads one optional JSON object on
stdin: {"volume_uuid": "<uuid>"} checks that UUID instead of the recorded one (the dev host's
simulated-unmount test passes an unknown UUID). Prints one JSON object: whether the data volume
is mounted, the internal free space, the system volume's local snapshots (they keep the space of
moved or deleted files until they expire), whether the launchd guard is loaded, and the guard's
last status.json. Writes nothing, deletes nothing. Stdlib only.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys

CONFIG = '.config/openmates/mac-data-root'
STATUS = 'Library/Application Support/OpenMates/build-data-guard/status.json'
LABEL = 'org.openmates.build-data-guard'


def recorded_uuid(home: Path) -> str:
    try:
        lines = (home / CONFIG).read_text().splitlines()
    except OSError:
        return ''
    return next((line.split('=', 1)[1].strip() for line in lines[1:] if line.startswith('volume_uuid=')), '')


def mount_point(uuid: str) -> str:
    if not uuid:
        return ''
    try:
        result = subprocess.run(['diskutil', 'info', '-plist', uuid], capture_output=True, check=False, timeout=60)
        info = plistlib.loads(result.stdout) if result.returncode == 0 and result.stdout else {}
    except (OSError, subprocess.SubprocessError, plistlib.InvalidFileException, ValueError):
        return ''
    mount = str(info.get('MountPoint') or '')
    return '' if mount in ('', '/') else mount


def guard_loaded() -> bool:
    uid = os.getuid()
    return any(subprocess.run(['launchctl', 'print', f'{domain}/{LABEL}'], capture_output=True,
                              check=False, timeout=30).returncode == 0
               for domain in (f'gui/{uid}', f'user/{uid}'))


def local_snapshots() -> list[str]:
    """Names of the system volume's local snapshots (tmutil only lists them)."""
    try:
        result = subprocess.run(['tmutil', 'listlocalsnapshots', '/'], capture_output=True, text=True,
                                check=False, timeout=60)
    except (OSError, subprocess.SubprocessError):
        return []
    return [line.strip() for line in result.stdout.splitlines() if line.strip().startswith('com.apple')]


def main() -> int:
    raw = sys.stdin.read(4096).strip()
    query = json.loads(raw) if raw else {}
    if not isinstance(query, dict) or set(query) - {'volume_uuid'}:
        print(json.dumps({'error': 'invalid input'}))
        return 2
    home = Path.home()
    uuid = str(query.get('volume_uuid') or recorded_uuid(home))
    mount = mount_point(uuid)
    try:
        guard = json.loads((home / STATUS).read_text())
    except (OSError, ValueError):
        guard = {}
    print(json.dumps({'volume_uuid': uuid, 'simulated': bool(query.get('volume_uuid')),
                      'ssd_mounted': bool(mount), 'mount': mount,
                      'internal_free': shutil.disk_usage(home).free, 'local_snapshots': local_snapshots(),
                      'guard_loaded': guard_loaded(), 'guard': guard}, sort_keys=True))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
