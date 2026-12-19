"""Build Mac build-data guard (_mac_build_data_guard.py, TASK-8594).

Runs against a fake home folder, a fake data volume and fake diskutil/ditto/defaults/launchctl in
tmp_path; nothing touches a real Mac.
"""
# contract-test-file: tooling
from __future__ import annotations

import importlib
import io
import json
import os
import plistlib
import sys
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
guard = importlib.import_module('_mac_build_data_guard')
nodelete = importlib.import_module('apple_no_delete_guard')
from test_apple_data_volume import FakeMac, _file  # noqa: E402 - shared fake Mac of the volume tests

POLICY = guard.load_policy()
OLD = time.time() - 3600


def _age(path: Path, when=OLD):
    for item in [path, *path.rglob('*')]:
        os.utime(item, (when, when), follow_symlinks=False)


@pytest.fixture
def mac(tmp_path):
    home = tmp_path / 'Users/owner'
    home.mkdir(parents=True)
    mount = tmp_path / 'Volumes/Photos & More'
    mount.mkdir(parents=True)
    (home / '.config/openmates').mkdir(parents=True)
    (home / '.config/openmates/mac-data-root').write_text(f'{mount}/Xcode Data\nvolume_uuid=UUID-1\n')
    fake = FakeMac(mount)
    lock = tmp_path / 'xcode.lock'
    return home, mount, fake, lock


def _enforce(home, fake, lock, monkeypatch, **kwargs):
    monkeypatch.setattr(guard, 'XCODE_LOCK', str(lock))
    # The fake volume lives on the same test disk: treat the home folder as the internal disk.
    return guard.enforce(home, POLICY, run=fake, out=io.StringIO(), **kwargs)


def test_project_build_folders_move_to_the_ssd_with_a_link_and_dd_is_deleted(mac, monkeypatch):
    home, mount, fake, lock = mac
    build = home / 'git/ExampleApp/apple/build'
    _file(build / 'testflight-1/ExampleApp.xcarchive/Info.plist')
    _file(build / 'testflight-1/dd/Build/huge.o')
    _file(home / 'git/ExampleApp/.local/apple-testflight/source/file.swift')
    _file(home / 'git/OpenDates/apple/build/2612/app.ipa')
    _age(home / 'git')
    status = _enforce(home, fake, lock, monkeypatch)
    root = mount / 'Xcode Data'
    for rel in ('git/ExampleApp/apple/build', 'git/ExampleApp/.local', 'git/OpenDates/apple/build'):
        assert (home / rel).is_symlink() and Path(os.readlink(home / rel)) == root / 'home' / rel
    assert (root / 'home/git/ExampleApp/apple/build/testflight-1/ExampleApp.xcarchive/Info.plist').is_file()
    assert (root / 'home/git/ExampleApp/.local/apple-testflight/source/file.swift').is_file()
    assert not (root / 'home/git/ExampleApp/apple/build/testflight-1/dd').exists()  # rebuildable: deleted
    assert status['ssd_mounted'] and status['internal'] == [] and len(status['moved']) == 3
    saved = json.loads((home / guard.GUARD_DIR / guard.STATUS_FILE).read_text())
    assert saved['moved'] == status['moved']


def test_linked_folders_stay_out_of_git_status_so_a_release_checkout_keeps_the_link(mac, monkeypatch):
    """`apple/build/` (trailing slash) ignores only real folders; the link would show as untracked,
    get saved to a backup commit by a release script and be deleted by its checkout."""
    import subprocess
    home, _mount, fake, lock = mac
    repo = home / 'git/ExampleApp'
    repo.mkdir(parents=True)
    subprocess.run(['git', 'init', '-q', str(repo)], check=True)
    (repo / '.gitignore').write_text('apple/build/\n.local/\n')
    _file(repo / 'apple/build/testflight-1/app.ipa')
    _file(repo / '.local/cache/file')
    _age(repo / 'apple')
    _age(repo / '.local')

    def untracked():
        out = subprocess.run(['git', '-C', str(repo), 'status', '--porcelain', '--untracked-files=all'],
                             check=True, capture_output=True, text=True).stdout
        return sorted(line for line in out.splitlines() if 'gitignore' not in line)

    status = _enforce(home, fake, lock, monkeypatch)
    assert (repo / 'apple/build').is_symlink() and (repo / '.local').is_symlink()
    assert untracked() == []
    assert sorted(status['git_excluded']) == [f'{repo}:/.local', f'{repo}:/apple/build']
    again = _enforce(home, fake, lock, monkeypatch)
    assert 'git_excluded' not in again
    assert (repo / '.git/info/exclude').read_text().count('/apple/build') == 1


def test_missing_ssd_changes_nothing_and_reports_it(mac, monkeypatch):
    home, mount, fake, lock = mac
    _file(home / 'git/App/apple/build/x/dd/a.o')
    _age(home / 'git')
    mount.rmdir()
    status = _enforce(home, fake, lock, monkeypatch)
    assert status['ssd_mounted'] is False and status['alert'] == 'ssd_missing'
    assert (home / 'git/App/apple/build/x/dd/a.o').is_file() and not (home / 'git/App/apple/build').is_symlink()
    assert status['internal'] == [str(home / 'git/App/apple/build')]


def test_nothing_moves_while_a_build_holds_the_lock_or_xcode_runs(mac, monkeypatch):
    home, _mount, fake, lock = mac
    _file(home / 'git/App/apple/build/x/a.o')
    _age(home / 'git')
    held = guard.try_xcode_lock(str(lock))
    try:
        status = _enforce(home, fake, lock, monkeypatch)
    finally:
        held.close()
    assert status['skipped'] == {'all': 'a build holds the Xcode lock'} and not status['moved']
    fake.busy = {'xcodebuild'}
    assert _enforce(home, fake, lock, monkeypatch)['skipped'] == {'all': 'xcodebuild is running'}
    assert not (home / 'git/App/apple/build').is_symlink()


def test_recently_changed_and_protected_folders_stay(mac, monkeypatch):
    home, _mount, fake, lock = mac
    _file(home / 'git/App/apple/build/new/a.o')  # just written: settle time not over
    _file(home / 'git/openmates-marketing/.local/originals/video.mov')
    _age(home / 'git/openmates-marketing')
    status = _enforce(home, fake, lock, monkeypatch)
    assert str(home / 'git/App/apple/build') in status['skipped']
    assert not (home / 'git/openmates-marketing/.local').is_symlink()
    assert str(home / 'git/openmates-marketing/.local') not in status['internal']


def test_a_fresh_folder_where_the_link_was_moves_beside_the_older_copy(mac, monkeypatch):
    home, mount, fake, lock = mac
    _file(home / 'git/App/apple/build/one/a.o')
    _age(home / 'git')
    _enforce(home, fake, lock, monkeypatch)
    (home / 'git/App/apple/build').unlink()  # a script replaced the link with a real folder
    _file(home / 'git/App/apple/build/two/b.o')
    _age(home / 'git/App/apple/build')
    status = _enforce(home, fake, lock, monkeypatch)
    link = Path(os.readlink(home / 'git/App/apple/build'))
    assert link.name.startswith('build.from-') and (link / 'two/b.o').is_file()
    assert (mount / 'Xcode Data/home/git/App/apple/build/one/a.o').is_file() and status['internal'] == []


def test_xcode_defaults_point_at_the_ssd(mac, monkeypatch):
    home, mount, fake, lock = mac
    _enforce(home, fake, lock, monkeypatch)
    writes = [argv for argv in fake.calls if argv[:2] == ['defaults', 'write']]
    assert ['defaults', 'write', 'com.apple.dt.Xcode', 'IDECustomDerivedDataLocation',
            str(mount / 'Xcode Data/DerivedData')] in writes
    assert ['defaults', 'write', 'com.apple.dt.Xcode', 'IDECustomDistributionArchivesLocation',
            str(mount / 'Xcode Data/Archives')] in writes


def test_low_free_space_raises_the_alert(mac, monkeypatch):
    home, _mount, fake, lock = mac
    monkeypatch.setattr(guard, 'free_bytes', lambda _home: 5 * guard.GIB)
    assert _enforce(home, fake, lock, monkeypatch)['alert'] == 'low_free_space'


def test_install_writes_a_standalone_agent_and_loads_it(mac):
    home, _mount, fake, _lock = mac
    source = nodelete.guard_code()
    result = guard.install(source, home=home, policy=POLICY, run=fake, out=io.StringIO())
    plist = plistlib.loads(Path(result['plist']).read_bytes())
    assert plist['Label'] == 'org.openmates.build-data-guard' and plist['StartInterval'] == 600
    assert plist['ProgramArguments'][-1] == 'watch' and Path(plist['ProgramArguments'][-2]).read_text() == source
    assert result['loaded'].startswith('gui/')
    assert 'VOLUME_CODE = None' not in source and 'POLICY_JSON = None' not in source


def test_release_helper_stays_below_the_ssh_argument_limit():
    assert len(nodelete.release_command().encode()) < nodelete.MAX_COMMAND_BYTES
