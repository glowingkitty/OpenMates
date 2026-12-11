"""Move Xcode's heavy data from the build Mac's internal drive to the external data volume.

Owner decision (11 Dec 2026): DerivedData, Archives, iOS DeviceSupport and the simulator
devices live on the external APFS volume (policy `data_volume` in
config/disk-policy/build-mac.json); Xcode.app and the system simulator runtimes stay
internal. The volume is found by name the first time and by its APFS volume UUID after
that, so a rename does not break it; the UUID is recorded in ~/.config/openmates/mac-data-root.

For each folder: copy with ditto, compare entry counts, rename the original to
`<name>.moved-to-ssd`, link the old path to the copy, (simulator devices: check that
simctl still lists the same devices, else undo), then delete the internal original.
A folder whose link points at an old mount path of the same volume is re-linked.
Nothing runs while Xcode, Simulator or xcodebuild runs.

Runs on the Mac in the Mac maintenance (embedded by apple_no_delete_guard.release_command())
or by hand: scripts/mac_xcode_data_to_ssd.sh. Stdlib only.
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
MOVED_SUFFIX = '.moved-to-ssd'
DEVICES = 'Library/Developer/CoreSimulator/Devices'
DERIVED_DATA = 'Library/Developer/Xcode/DerivedData'
BUSY = ('Xcode', 'Simulator', 'xcodebuild')


class VolumeError(RuntimeError):
    pass


def _run(argv, timeout=600):
    return subprocess.run(argv, capture_output=True, check=False, timeout=timeout)


def volume_info(target, run=_run) -> dict:
    result = run(['diskutil', 'info', '-plist', str(target)])
    if result.returncode or not result.stdout:
        return {}
    try:
        return plistlib.loads(result.stdout)
    except (plistlib.InvalidFileException, ValueError):
        return {}


def recorded(home: Path) -> tuple[str, str]:
    """(root folder name, volume UUID) from the config file, or ('', '')."""
    config = home / CONFIG
    if not config.is_file():
        return '', ''
    lines = config.read_text().strip().splitlines()
    uuid = next((line.split('=', 1)[1].strip() for line in lines[1:] if line.startswith('volume_uuid=')), '')
    return (Path(lines[0].strip()).name if lines else ''), uuid


def find_volume(name: str, uuid: str = '', run=_run) -> tuple[Path, str, dict]:
    """(mount point, volume UUID, diskutil info): by the recorded UUID, else by the volume name."""
    info = volume_info(uuid, run) if uuid else volume_info(Path('/Volumes') / name, run)
    mount = str(info.get('MountPoint') or '')
    if not mount or mount == '/':
        raise VolumeError(f'the data volume "{name}" is not mounted (or still locked): '
                          'plug it in and unlock it, then rerun')
    if str(info.get('FilesystemType', '')).lower() != 'apfs':
        raise VolumeError(f'the data volume at {mount} is not APFS')
    found = str(info.get('VolumeUUID') or '')
    if not found or (uuid and found != uuid):
        raise VolumeError(f'the volume at {mount} has no or another volume UUID')
    return Path(mount), found, info


def entries(path: Path) -> int:
    count = 0
    for _directory, dirs, files in os.walk(path, followlinks=False):
        count += len(dirs) + len(files)
    return count


def busy(run=_run) -> str:
    for process in BUSY:
        if run(['pgrep', '-x', process]).returncode == 0:
            return process
    return ''


def _device_count(run=_run) -> int:
    result = run(['xcrun', 'simctl', 'list', 'devices', '-j'], timeout=300)
    try:
        return sum(len(v) for v in json.loads(result.stdout or b'{}').get('devices', {}).values())
    except (ValueError, AttributeError):
        return -1


def _stop_simulator_service(run=_run) -> None:
    # Housekeeping, not deletion: shut simulators down and let CoreSimulatorService respawn on
    # demand, so it re-reads the device set from its new place.
    run(['xcrun', 'simctl', 'shutdown', 'all'], timeout=300)
    run(['killall', 'com.apple.CoreSimulator.CoreSimulatorService'])


def _move(orig: Path, target: Path, rel: str, out, run) -> str:
    leftover = Path(str(orig) + MOVED_SUFFIX)
    if orig.is_symlink():
        link = Path(os.readlink(orig))
        if link != target:
            if target.is_dir() and not link.exists():
                orig.unlink()
                orig.symlink_to(target)
                print(f'data_volume_relinked path={orig} target={target}', file=out, flush=True)
            else:
                return f'{orig} links elsewhere ({link})'
        if leftover.is_dir() and not leftover.is_symlink():
            if entries(leftover) != entries(target):
                return f'{leftover} differs from {target}; kept'
            shutil.rmtree(leftover)
            print(f'data_volume_removed_leftover path={leftover}', file=out, flush=True)
        return ''
    if leftover.exists():
        return f'{leftover} exists without a link; kept'
    if not orig.exists():
        target.mkdir(parents=True, exist_ok=True)
        orig.parent.mkdir(parents=True, exist_ok=True)
        orig.symlink_to(target)
        print(f'data_volume_linked path={orig} target={target}', file=out, flush=True)
        return ''
    if not orig.is_dir():
        return f'{orig} is not a folder'
    if target.exists():
        if target.is_dir() and not any(target.iterdir()):
            target.rmdir()
        else:
            return f'{target} already exists on the volume'
    devices = rel == DEVICES
    before_devices = 0
    if devices:
        _stop_simulator_service(run)
        before_devices = _device_count(run)
    size = sum(f.stat().st_size for f in orig.rglob('*') if f.is_file() and not f.is_symlink())
    copied = run(['ditto', str(orig), str(target)], timeout=4 * 60 * 60)
    count = entries(orig)
    if copied.returncode or entries(target) != count:
        if target.exists():
            shutil.rmtree(target)
        return f'copy of {orig} failed or differs ({count} entries); copy removed, original kept'
    os.rename(orig, leftover)
    orig.symlink_to(target)
    if devices:
        _stop_simulator_service(run)
        after_devices = _device_count(run)
        if after_devices != before_devices:
            orig.unlink()
            os.rename(leftover, orig)
            shutil.rmtree(target)
            return f'simctl lists {after_devices} devices instead of {before_devices} from the volume; moved back'
    shutil.rmtree(leftover)
    print(f'data_volume_moved path={orig} target={target} entries={count} bytes={size}', file=out, flush=True)
    return ''


def relocate(spec: dict, home=None, out=sys.stdout, run=_run) -> dict:
    """Move the policy's folders to the data volume; returns a summary (never raises for one folder)."""
    home = Path(home or Path.home())
    folder, uuid = recorded(home)
    mount, uuid, info = find_volume(spec['name'], uuid, run)
    root = mount / (folder or spec['folder'])
    summary = {'volume': str(mount), 'volume_uuid': uuid, 'root': str(root),
               'filesystem': str(info.get('FilesystemName') or info.get('FilesystemUserVisibleName') or ''),
               'moved': [], 'skipped': {}}
    process = busy(run)
    if process:
        summary['skipped']['all'] = f'{process} is running'
        return summary
    root.mkdir(parents=True, exist_ok=True)
    for rel in spec['relocate']:
        orig = home / rel
        why = _move(orig, root / Path(rel).name, rel, out, run)
        if why:
            summary['skipped'][rel] = why
            print(f'data_volume_skipped path={orig} reason={why}', file=out, flush=True)
        else:
            summary['moved'].append(rel)
    if DERIVED_DATA in summary['moved']:
        run(['defaults', 'write', 'com.apple.dt.Xcode', 'IDECustomDerivedDataLocation', str(root / 'DerivedData')])
    (root / 'openmates-build').mkdir(exist_ok=True)
    config = home / CONFIG
    config.parent.mkdir(parents=True, exist_ok=True)
    config.write_text(f'{root}\nvolume_uuid={uuid}\n')
    return summary


if __name__ == '__main__':
    policy = json.loads((Path(__file__).resolve().parents[1] / 'config/disk-policy/build-mac.json').read_text())
    try:
        print(json.dumps(relocate(policy['data_volume']), sort_keys=True))
    except VolumeError as exc:
        print(f'ERROR: {exc}', file=sys.stderr)
        raise SystemExit(1)
