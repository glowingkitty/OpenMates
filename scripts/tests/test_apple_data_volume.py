"""Moving Xcode's heavy data to the external data volume (_apple_data_volume.py).

Runs against a fake home folder and a fake diskutil/simctl in tmp_path; nothing touches a real Mac.
"""
# contract-test-file: tooling
from __future__ import annotations

import importlib
import io
import json
import plistlib
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
volume = importlib.import_module('_apple_data_volume')
policy = importlib.import_module('_apple_repository_policy')
SPEC = json.loads((Path(__file__).resolve().parents[2] / 'config/disk-policy/build-mac.json').read_text())['data_volume']


def _file(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text('x')
    return path


class FakeMac:
    """diskutil, pgrep, ditto and simctl for a volume mounted at `mount`."""

    def __init__(self, mount: Path, uuid='UUID-1', busy=(), devices=2):
        self.mount, self.uuid, self.busy, self.devices = mount, uuid, set(busy), devices
        self.calls = []

    def __call__(self, argv, timeout=600):
        self.calls.append(argv)
        ok = subprocess.CompletedProcess(argv, 0, b'', b'')
        if argv[:2] == ['diskutil', 'info']:
            if argv[3] not in (self.uuid, str(self.mount), '/Volumes/' + self.mount.name) or not self.mount.is_dir():
                return subprocess.CompletedProcess(argv, 1, b'', b'')
            info = {'MountPoint': str(self.mount), 'VolumeUUID': self.uuid, 'FilesystemType': 'apfs',
                    'FilesystemName': 'Case-sensitive APFS'}
            return subprocess.CompletedProcess(argv, 0, plistlib.dumps(info), b'')
        if argv[0] == 'pgrep':
            return subprocess.CompletedProcess(argv, 0 if argv[2] in self.busy else 1, b'', b'')
        if argv[0] == 'ditto':
            shutil.copytree(argv[1], argv[2], symlinks=True)
            return ok
        if argv[:4] == ['xcrun', 'simctl', 'list', 'devices']:
            body = {'devices': {'iOS': [{'udid': str(i)} for i in range(self.devices)]}}
            return subprocess.CompletedProcess(argv, 0, json.dumps(body).encode(), b'')
        return ok


@pytest.fixture
def home(tmp_path):
    home = tmp_path / 'Users/owner'
    _file(home / 'Library/Developer/CoreSimulator/Devices/D1/data/app.db')
    _file(home / 'Library/Developer/Xcode/iOS DeviceSupport/18.1/Symbols/lib')
    _file(home / 'Library/Developer/Xcode/Archives/2026-12-01/App.xcarchive/Info.plist')
    return home


def test_moves_links_records_uuid_and_is_idempotent(tmp_path, home):
    mount = tmp_path / 'Volumes/Photos & More'
    mount.mkdir(parents=True)
    mac = FakeMac(mount)
    summary = volume.relocate(SPEC, home, io.StringIO(), mac)
    root = mount / 'Xcode Data'
    assert summary['skipped'] == {} and len(summary['moved']) == 4
    devices = home / 'Library/Developer/CoreSimulator/Devices'
    assert devices.is_symlink() and devices.resolve() == (root / 'Devices').resolve()
    assert (root / 'Devices/D1/data/app.db').read_text() == 'x'
    assert not Path(str(devices) + '.moved-to-ssd').exists()
    assert (home / volume.CONFIG).read_text() == f'{root}\nvolume_uuid=UUID-1\n'
    assert ['defaults', 'write', 'com.apple.dt.Xcode', 'IDECustomDerivedDataLocation', str(root / 'DerivedData')] in mac.calls
    again = volume.relocate(SPEC, home, io.StringIO(), mac)
    assert again["skipped"] == {} and again["moved"] == summary["moved"]


def test_renamed_volume_is_found_by_uuid_and_links_follow(tmp_path, home, monkeypatch):
    mount = tmp_path / 'Volumes/Photos & More'
    mount.mkdir(parents=True)
    volume.relocate(SPEC, home, io.StringIO(), FakeMac(mount))
    renamed = tmp_path / 'Volumes/Xcode SSD'
    mount.rename(renamed)
    summary = volume.relocate(SPEC, home, io.StringIO(), FakeMac(renamed))
    assert summary['skipped'] == {}
    assert (home / 'Library/Developer/CoreSimulator/Devices').resolve() == (renamed / 'Xcode Data/Devices').resolve()
    monkeypatch.setattr(policy, '_mount_point', lambda uuid: str(renamed) if uuid == 'UUID-1' else '')
    monkeypatch.setattr(policy.os.path, 'ismount', lambda p: Path(p) in (renamed, Path('/')))
    assert policy.data_root(home) == renamed / 'Xcode Data'
    monkeypatch.setattr(policy, '_mount_point', lambda uuid: '')
    with pytest.raises(policy.DataRootError, match='Photos & More'):
        policy.data_root(home)


def test_nothing_moves_while_xcode_runs_or_when_unmounted(tmp_path, home):
    mount = tmp_path / 'Volumes/Photos & More'
    mount.mkdir(parents=True)
    summary = volume.relocate(SPEC, home, io.StringIO(), FakeMac(mount, busy={'xcodebuild'}))
    assert summary['skipped'] == {'all': 'xcodebuild is running'}
    assert not (home / 'Library/Developer/CoreSimulator/Devices').is_symlink()
    with pytest.raises(volume.VolumeError, match='not mounted'):
        volume.relocate(SPEC, home, io.StringIO(), FakeMac(tmp_path / 'Volumes/missing'))


def test_devices_move_back_when_simctl_loses_devices(tmp_path, home):
    mount = tmp_path / 'Volumes/Photos & More'
    mount.mkdir(parents=True)
    mac = FakeMac(mount)
    counts = iter([2, 1])
    original = mac.__call__

    def run(argv, timeout=600):
        if argv[:4] == ['xcrun', 'simctl', 'list', 'devices']:
            mac.devices = next(counts)
        return original(argv, timeout)

    summary = volume.relocate(SPEC, home, io.StringIO(), run)
    devices = home / 'Library/Developer/CoreSimulator/Devices'
    assert 'moved back' in summary['skipped']['Library/Developer/CoreSimulator/Devices']
    assert devices.is_dir() and not devices.is_symlink() and (devices / 'D1/data/app.db').exists()
    assert not (mount / 'Xcode Data/Devices').exists()
