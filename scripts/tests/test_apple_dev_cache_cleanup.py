"""Allowlisted Mac dev-cache cleanup: only listed cache roots are cleared, all else is refused.

Runs against a fake home folder in tmp_path; nothing touches a real Mac.
"""
# contract-test-file: tooling

import importlib
import io
import os
import plistlib
import sys
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


@pytest.fixture
def cleanup(monkeypatch):
    module = importlib.import_module('_apple_dev_cache_cleanup')
    # The dev host may run Codex itself; tests decide explicitly whether one runs.
    monkeypatch.setattr(module, 'process_running', lambda _pattern: False)
    return module


def _file(path: Path, size: int = 10) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b'x' * size)
    return path


def _archive(home: Path, day: str, name: str, bundle: str, mtime: int) -> Path:
    archive = home / 'Library/Developer/Xcode/Archives' / day / f'{name}.xcarchive'
    archive.mkdir(parents=True)
    with (archive / 'Info.plist').open('wb') as handle:
        plistlib.dump({'ApplicationProperties': {'CFBundleIdentifier': bundle}}, handle)
    os.utime(archive, (mtime, mtime))
    return archive


@pytest.fixture
def home(tmp_path):
    home = tmp_path / 'Users' / 'owner'
    _file(home / 'Library/Developer/Xcode/DerivedData/OpenMates-abc/Build/x.o')
    _file(home / 'Library/Developer/Xcode/DerivedData/Other-def/Index/y')
    _file(home / 'Library/Caches/com.apple.dt.Xcode/cache.db')
    _file(home / 'Library/Caches/org.swift.swiftpm/repositories/pkg/HEAD')
    _file(home / 'Library/org.swift.swiftpm/cache/manifest')
    _file(home / 'Library/org.swift.swiftpm/security/fingerprints/pkg.json')
    _file(home / 'Library/org.swift.swiftpm/configuration/mirrors.json')
    _file(home / 'Library/Developer/CoreSimulator/Caches/dyld/cache')
    _file(home / 'Library/Developer/CoreSimulator/Devices/DEVICE-1/data/app.db')
    for version in ('16.4 (20E247)', '17.5 (21F79)', '18.1 (22B83)'):
        _file(home / 'Library/Developer/Xcode/iOS DeviceSupport' / version / 'Symbols/lib')
    for version in ('10.0 (21R355)', '11.1 (22S81)'):
        _file(home / 'Library/Developer/Xcode/watchOS DeviceSupport' / version / 'Symbols/lib')
    _file(home / '.npm/_cacache/index-v5/aa')
    _file(home / 'Library/Caches/pnpm/metadata/x.json')
    _file(home / 'Library/pnpm/store/v3/files/ab')
    _file(home / 'Library/Containers/com.apple.mediaanalysisd/Data/Library/Caches/analysis/db')
    _file(home / 'Library/Containers/com.apple.mediaanalysisd/Data/Library/Preferences/keep.plist')
    _file(home / '.cache/codex-runtimes/node-22/bin/node')
    _file(home / 'Library/Caches/Codex/http/blob')
    _file(home / 'Library/Caches/ms-playwright/chromium-1200/chrome')
    _file(home / 'Library/Caches/Homebrew/downloads/x.tar.gz')
    _file(home / 'Documents/taxes.pdf')
    _file(home / 'Pictures/original.heic')
    for i in range(4):
        _archive(home, f'2026-11-2{i}', f'OpenMates {i}', 'org.openmates.app', 1_700_000_000 + i)
    _archive(home, '2026-11-20', 'OtherApp', 'com.example.other', 1_600_000_000)
    return home


@pytest.fixture
def checkout(tmp_path):
    root = tmp_path / 'OpenMates'
    _file(root / 'Cargo.toml')
    _file(root / 'target/CACHEDIR.TAG')
    _file(root / 'target/debug/incremental/x')
    _file(root / 'packages/openmates-rust/Cargo.toml')
    _file(root / 'packages/openmates-rust/target/CACHEDIR.TAG')
    _file(root / 'packages/openmates-rust/src/lib.rs')
    _file(root / 'docs/target/notes.md')  # a 'target' folder that is not Cargo output
    tmp = root / 'build/testflight-tmp'
    for i in range(3):
        run = tmp / f'openmates-testflight-run{i}'
        _file(run / 'OpenMates.xcarchive/Info.plist')
        os.utime(run, (1_700_000_000 + i,) * 2)
    _file(tmp / 'unrelated/keep.txt')
    return root


def _paths(items):
    return {str(path) for _name, path, _reason in items}


def test_plan_selects_only_allowlisted_items(cleanup, home, checkout):
    items, refused = cleanup.plan(home, checkout)
    expected = {
        home / 'Library/Developer/Xcode/DerivedData/OpenMates-abc',
        home / 'Library/Developer/Xcode/DerivedData/Other-def',
        home / 'Library/Caches/com.apple.dt.Xcode/cache.db',
        home / 'Library/Caches/org.swift.swiftpm/repositories',
        home / 'Library/org.swift.swiftpm/cache/manifest',
        home / 'Library/Developer/CoreSimulator/Caches/dyld',
        home / 'Library/Developer/Xcode/iOS DeviceSupport/16.4 (20E247)',
        home / '.npm/_cacache/index-v5',
        home / 'Library/Caches/pnpm/metadata',
        home / 'Library/pnpm/store/v3',
        home / 'Library/Containers/com.apple.mediaanalysisd/Data/Library/Caches/analysis',
        home / '.cache/codex-runtimes/node-22',
        home / 'Library/Caches/Codex/http',
        home / 'Library/Caches/ms-playwright/chromium-1200',
        home / 'Library/Caches/Homebrew/downloads',
        home / 'Library/Developer/Xcode/Archives/2026-11-20/OpenMates 0.xcarchive',
        home / 'Library/Developer/Xcode/Archives/2026-11-21/OpenMates 1.xcarchive',
        home / 'Library/Developer/Xcode/Archives/2026-11-22/OpenMates 2.xcarchive',
        checkout / 'target',
        checkout / 'packages/openmates-rust/target',
        checkout / 'build/testflight-tmp/openmates-testflight-run0',
    }
    assert _paths(items) == {str(p) for p in expected}
    assert refused == []


def test_run_deletes_allowlisted_and_keeps_everything_else(cleanup, home, checkout, monkeypatch):
    monkeypatch.setattr(cleanup, 'free_bytes', lambda _home=None: 5 * 1000 ** 3)
    out = io.StringIO()
    cleanup.run(home, checkout, out=out)
    log = out.getvalue()
    assert 'dev_cache_cleanup_dry_run' in log and 'dev_cache_cleanup_free_after' in log
    assert log.index('dev_cache_cleanup_dry_run') < log.index('dev_cache_cleanup_removed')
    assert not (home / 'Library/Developer/Xcode/DerivedData/OpenMates-abc').exists()
    assert not (home / 'Library/Developer/CoreSimulator/Caches/dyld').exists()
    assert not (checkout / 'target').exists()
    # Roots stay, newest versions/archives stay, protected data stays.
    for kept in ('Library/Developer/Xcode/DerivedData',
                 'Library/Developer/CoreSimulator/Devices/DEVICE-1/data/app.db',
                 'Library/Developer/Xcode/iOS DeviceSupport/17.5 (21F79)',
                 'Library/Developer/Xcode/iOS DeviceSupport/18.1 (22B83)',
                 'Library/Developer/Xcode/watchOS DeviceSupport/10.0 (21R355)',
                 'Library/Developer/Xcode/Archives/2026-11-23/OpenMates 3.xcarchive',
                 'Library/Developer/Xcode/Archives/2026-11-20/OtherApp.xcarchive',
                 'Library/org.swift.swiftpm/security/fingerprints/pkg.json',
                 'Library/org.swift.swiftpm/configuration/mirrors.json',
                 'Documents/taxes.pdf', 'Pictures/original.heic'):
        assert (home / kept).exists(), kept
    assert (checkout / 'packages/openmates-rust/src/lib.rs').exists()
    assert (checkout / 'docs/target/notes.md').exists()
    assert (checkout / 'build/testflight-tmp/openmates-testflight-run2').exists()
    assert (checkout / 'build/testflight-tmp/unrelated/keep.txt').exists()


def test_run_skips_when_enough_free_space(cleanup, home, monkeypatch):
    monkeypatch.setattr(cleanup, 'free_bytes', lambda _home=None: 50 * 1000 ** 3)
    out = io.StringIO()
    assert cleanup.run(home, out=out) == 0
    assert 'skipped' in out.getvalue()
    assert (home / 'Library/Developer/Xcode/DerivedData/OpenMates-abc').exists()


def test_dry_run_deletes_nothing(cleanup, home, monkeypatch):
    monkeypatch.setattr(cleanup, 'free_bytes', lambda _home=None: 1)
    out = io.StringIO()
    cleanup.run(home, dry_run=True, out=out)
    assert 'dev_cache_cleanup_dry_run' in out.getvalue()
    assert 'dev_cache_cleanup_removed' not in out.getvalue()
    assert (home / 'Library/Developer/Xcode/DerivedData/OpenMates-abc').exists()


@pytest.mark.parametrize('rel', [
    'Documents/taxes.pdf', 'Documents', 'Pictures/original.heic', 'Desktop',
    'Library/Developer/CoreSimulator/Devices', 'Library/Developer/CoreSimulator/Devices/DEVICE-1',
    'Library/Developer/CoreSimulator', 'Library/Developer/Xcode', 'Library/Caches',
    'Library/org.swift.swiftpm/security', 'Library/Developer/Xcode/Archives/2026-11-20',
    'Library/Developer/Xcode/DerivedData/OpenMates-abc/Build/x.o',  # deeper than one level
])
def test_paths_outside_the_allowlist_are_refused(cleanup, home, rel):
    assert cleanup.refuse_reason(home / rel, home) != ''


def test_home_and_parents_are_refused(cleanup, home):
    for path in (home, home.parent, Path('/')):
        assert cleanup.refuse_reason(path, home) != ''
    assert cleanup.refuse_reason(home / 'Library/Developer/Xcode/DerivedData/../../../Documents', home) != ''
    assert cleanup.refuse_reason('relative/path', home) != ''


def test_symlink_escaping_a_root_is_refused_and_its_target_survives(cleanup, home, monkeypatch):
    escape = home / 'Library/Developer/Xcode/DerivedData/escape'
    escape.symlink_to(home / 'Documents')
    assert cleanup.refuse_reason(escape, home) == 'symlink refused'
    monkeypatch.setattr(cleanup, 'free_bytes', lambda _home=None: 1)
    out = io.StringIO()
    cleanup.run(home, out=out)
    assert 'reason=symlink refused' in out.getvalue()
    assert (home / 'Documents/taxes.pdf').exists()
    assert escape.is_symlink()


def test_symlinked_root_is_refused_entirely(cleanup, home, monkeypatch):
    real = home / 'Library/Caches/org.swift.swiftpm'
    real.rename(home / 'moved')
    real.symlink_to(home / 'Documents')
    items, refused = cleanup.plan(home)
    assert not any(str(path).startswith(str(real)) for _n, path, _r in items)
    assert any(name == 'swiftpm-caches' for name, _p, _r in refused)
    monkeypatch.setattr(cleanup, 'free_bytes', lambda _home=None: 1)
    cleanup.run(home, out=io.StringIO())
    assert (home / 'Documents/taxes.pdf').exists()


def test_nested_symlink_inside_a_cache_is_not_followed(cleanup, home, monkeypatch):
    inner = home / 'Library/Developer/Xcode/DerivedData/OpenMates-abc/link'
    inner.symlink_to(home / 'Pictures')
    monkeypatch.setattr(cleanup, 'free_bytes', lambda _home=None: 1)
    cleanup.run(home, out=io.StringIO())
    assert not (home / 'Library/Developer/Xcode/DerivedData/OpenMates-abc').exists()
    assert (home / 'Pictures/original.heic').exists()


def test_undeletable_item_is_reported_and_cleanup_continues(cleanup, home, monkeypatch):
    real_rmtree = cleanup.shutil.rmtree
    locked = home / 'Library/Developer/Xcode/DerivedData/OpenMates-abc'

    def rmtree(path, *args, **kwargs):
        if Path(path) == locked:
            raise PermissionError('locked')
        return real_rmtree(path, *args, **kwargs)

    monkeypatch.setattr(cleanup.shutil, 'rmtree', rmtree)
    monkeypatch.setattr(cleanup, 'free_bytes', lambda _home=None: 1)
    out = io.StringIO()
    cleanup.run(home, out=out)
    assert 'dev_cache_cleanup_failed rule=derived-data' in out.getvalue()
    assert locked.exists()
    assert not (home / 'Library/Developer/CoreSimulator/Caches/dyld').exists()


def test_release_command_embeds_the_cleanup_module():
    guard = importlib.import_module('apple_no_delete_guard')
    command = guard.release_command()
    assert 'CLEANUP_CODE = None' not in command
    assert 'FREE_SPACE_THRESHOLD_BYTES' in command


def test_codex_caches_are_skipped_while_codex_runs(cleanup, home, monkeypatch):
    monkeypatch.setattr(cleanup, 'process_running', lambda pattern: pattern == 'codex')
    items, refused = cleanup.plan(home)
    paths = _paths(items)
    assert not any('codex-runtimes' in p or 'Caches/Codex' in p for p in paths)
    assert {name for name, _path, _why in refused} == {'codex-runtimes', 'codex-caches'}
    assert str(home / 'Library/Caches/ms-playwright/chromium-1200') in paths


def test_media_analysis_rule_keeps_the_container_outside_its_caches(cleanup, home, monkeypatch):
    monkeypatch.setattr(cleanup, 'free_bytes', lambda _home=None: 5 * 1000 ** 3)
    cleanup.run(home, out=io.StringIO())
    container = home / 'Library/Containers/com.apple.mediaanalysisd/Data/Library'
    assert not (container / 'Caches/analysis').exists()
    assert (container / 'Caches').is_dir()
    assert (container / 'Preferences/keep.plist').exists()
    assert (home / 'Library/Caches/Homebrew').is_dir()
    assert not (home / 'Library/Caches/Homebrew/downloads').exists()


def _platform_archive(home, day, name, bundle, mtime, platform):
    archive = _archive(home, day, name, bundle, mtime)
    app = archive / 'Products/Applications' / f'{name}.app'
    with (archive / 'Info.plist').open('wb') as handle:
        plistlib.dump({'ApplicationProperties': {'CFBundleIdentifier': bundle,
                                                 'ApplicationPath': f'Applications/{name}.app'}}, handle)
    if platform == 'macos':
        (app / 'Contents').mkdir(parents=True)
    else:
        app.mkdir(parents=True)
        with (app / 'Info.plist').open('wb') as handle:
            plistlib.dump({'DTPlatformName': platform}, handle)
    os.utime(archive, (mtime, mtime))
    return archive


def test_archives_keep_newest_per_app_and_platform(cleanup, tmp_path):
    """Owner, 5 Dec 2026: every app's old archives go; the newest per app and platform stays."""
    home = tmp_path / 'home'
    old_ios = _platform_archive(home, 'd1', 'A1', 'com.example.a', 1, 'iphoneos')
    new_ios = _platform_archive(home, 'd2', 'A2', 'com.example.a', 2, 'iphoneos')
    only_mac = _platform_archive(home, 'd1', 'A3', 'com.example.a', 1, 'macos')
    other = _platform_archive(home, 'd1', 'B1', 'com.example.b', 1, 'iphoneos')
    unreadable = home / 'Library/Developer/Xcode/Archives/d1/Broken.xcarchive'
    unreadable.mkdir()
    items, _refused = cleanup.plan(home)
    assert {str(p) for n, p, _ in items if n == 'xcode-archives'} == {str(old_ios)}
    assert all(path.exists() for path in (new_ios, only_mac, other, unreadable))
    assert cleanup.refuse_reason(unreadable, home) == 'outside the allowlisted cache roots'


class FakeXcrun:
    def __init__(self, runtimes, sdks):
        self.runtimes, self.sdks, self.calls = runtimes, sdks, []

    def __call__(self, argv, timeout=900):
        self.calls.append(argv)
        if argv[:3] == ['xcrun', 'xcodebuild', '-showsdks']:
            return 0, __import__('json').dumps(self.sdks)
        if argv[:4] == ['xcrun', 'simctl', 'runtime', 'list']:
            return 0, __import__('json').dumps(self.runtimes)
        return 0, ''


def test_cleanup_never_deletes_a_simulator(cleanup, home, monkeypatch):
    """Owner, 6 Dec 2026: never delete simulators, not even unavailable devices or old runtimes."""
    runtime = {'runtimeIdentifier': 'iOS-18-0', 'version': '18.0', 'deletable': True, 'state': 'Ready',
               'platformIdentifier': 'com.apple.platform.iphonesimulator', 'sizeBytes': 8 * 1000 ** 3}
    xcrun = FakeXcrun({'OLD': runtime}, [{'platform': 'iphonesimulator', 'sdkVersion': '26.1'}])
    monkeypatch.setattr(cleanup, 'free_bytes', lambda _home=None: 1 * 1000 ** 3)
    cleanup.run(home, out=io.StringIO(), run_command=xcrun)
    cleanup.run(home, dry_run=True, out=io.StringIO(), run_command=xcrun)
    assert not [argv for argv in xcrun.calls if {'delete', 'erase'} & set(argv)]
    assert (home / 'Library/Developer/CoreSimulator/Devices/DEVICE-1/data/app.db').exists()


def test_cleanup_runs_below_40_gib(cleanup, home, monkeypatch):
    """Owner, 5 Dec 2026: the Mac keeps about 40 GiB free, so 30 GiB free already cleans."""
    monkeypatch.setattr(cleanup, 'free_bytes', lambda _home=None: 30 * 1024 ** 3)
    cleanup.run(home, out=io.StringIO(), run_command=FakeXcrun({}, []))
    assert not (home / 'Library/Developer/Xcode/DerivedData/OpenMates-abc').exists()


def test_usage_report_lists_the_largest_checkout_folders(tmp_path):
    """5 Dec 2026: the Mac checkout held 22.6 GB and the report could not say where."""
    import _apple_dev_cache_cleanup as cleanup

    checkout = tmp_path / "repo"
    checkout.mkdir()

    def fake(argv):
        if argv[:2] == ["du", "-kx"]:
            return 0, f"100\t{checkout}/a\n9000\t{checkout}/apple/build\n9100\t{checkout}\n"
        return 1, ""

    report = cleanup.usage_report(tmp_path, checkout, run_command=fake)
    assert list(report["checkout_top"].items()) == [("apple/build", 9000 * 1024), ("a", 100 * 1024)]


def test_commands_use_the_full_xcode_when_none_is_selected(monkeypatch):
    import _apple_dev_cache_cleanup as cleanup

    seen = {}
    monkeypatch.delenv("DEVELOPER_DIR", raising=False)
    monkeypatch.setattr(cleanup.os.path, "isdir", lambda path: path == cleanup.XCODE_DEVELOPER_DIR)
    monkeypatch.setattr(cleanup.subprocess, "run",
                        lambda argv, **kw: seen.update(kw["env"]) or type("R", (), {"returncode": 0, "stdout": ""})())
    cleanup._command(["xcrun", "simctl", "list"])
    assert seen["DEVELOPER_DIR"] == cleanup.XCODE_DEVELOPER_DIR


def test_device_lane_keeps_its_two_newest_commit_builds(cleanup, tmp_path):
    """5 Dec 2026 (incident M9): four 5-7 GB device-lane builds held 23 GB of the Mac."""
    root = tmp_path / 'OpenMates'
    lane = root / 'build/physical-device'
    names = [c * 40 for c in 'abcd']
    for i, name in enumerate(names):
        _file(lane / name / 'DerivedData/Build/x')
        os.utime(lane / name, (1_700_000_000 + i,) * 2)
    for i in range(22):  # job folders, newer than every build (6 Dec 2026: they took the keep slots)
        _file(lane / f'{i:08x}' / 'device.log')
        os.utime(lane / f'{i:08x}', (1_800_000_000 + i,) * 2)
    _file(lane / 'pnpm-store/v3/x')  # shared store, not a commit build
    _file(lane / 'npm-cache/x')
    os.utime(lane / 'pnpm-store', (1,) * 2)
    (tmp_path / 'home').mkdir()
    (tmp_path / 'T').mkdir()
    items, refused = cleanup.plan(tmp_path / 'home', root, temp_dir=tmp_path / 'T')
    device = sorted(path.name for name, path, _ in items if name == 'physical-device-builds')
    assert device == names[:2] and refused == []
    jobs = sorted(path.name for name, path, _ in items if name == 'physical-device-jobs')
    assert jobs == ['00000000', '00000001']


def test_removed_release_folders_keep_their_debug_symbols(cleanup, home, checkout, monkeypatch):
    """5 Dec 2026: a TestFlight hang report could not be symbolicated after its release folder went."""
    old = checkout / 'build/testflight-tmp/openmates-testflight-run0'
    _file(old / 'OpenMates.xcarchive/dSYMs/OpenMates.app.dSYM/Contents/Resources/DWARF/OpenMates', 500)
    _file(old / 'OpenMates.xcarchive/dSYMs/OpenMates.app.dSYM/Contents/Info.plist')
    os.utime(old, (1_700_000_000,) * 2)
    archive = home / 'Library/Developer/Xcode/Archives/2026-11-20/OpenMates 0.xcarchive'
    _file(archive / 'dSYMs/OpenMates.app.dSYM/Contents/Info.plist')
    os.utime(archive, (1_700_000_000,) * 2)
    monkeypatch.setattr(cleanup, 'free_bytes', lambda _home=None: 5 * 1000 ** 3)
    out = io.StringIO()
    cleanup.run(home, checkout, out=out)
    kept = (checkout / 'build/dsyms/openmates-testflight-run0/OpenMates.xcarchive/dSYMs/OpenMates.app.dSYM'
            / 'Contents/Resources/DWARF/OpenMates')
    assert not old.exists() and kept.stat().st_size == 500
    assert 'dev_cache_cleanup_kept_dsym' in out.getvalue()
    # The archive in ~/Library that goes keeps its symbols in the same store.
    assert (checkout / 'build/dsyms/OpenMates 0.xcarchive/dSYMs/OpenMates.app.dSYM/Contents/Info.plist').exists()


def test_the_symbol_store_keeps_its_twelve_newest_release_runs(cleanup, tmp_path):
    root = tmp_path / 'OpenMates'
    for i in range(14):
        _file(root / f'build/dsyms/openmates-testflight-r{i:02d}/x.dSYM/f')
        os.utime(root / f'build/dsyms/openmates-testflight-r{i:02d}', (1_700_000_000 + i,) * 2)
    (tmp_path / 'home').mkdir()
    (tmp_path / 'T').mkdir()
    items, _ = cleanup.plan(tmp_path / 'home', root, temp_dir=tmp_path / 'T')
    assert sorted(p.name for n, p, _ in items if n == 'kept-dsyms') == ['openmates-testflight-r00',
                                                                       'openmates-testflight-r01']


@pytest.fixture
def ssd(tmp_path, monkeypatch):
    """A data root that counts as a mounted non-boot volume."""
    root = tmp_path / 'Volumes' / 'Photos & More' / 'Xcode Data'
    root.mkdir(parents=True)
    volume = root.parent
    monkeypatch.setattr(os.path, 'ismount', lambda p: Path(p) in (volume, Path('/')))
    return root


def test_symlink_into_the_data_root_is_allowed(cleanup, home, ssd):
    derived = home / 'Library/Developer/Xcode/DerivedData'
    target = ssd / 'DerivedData'
    derived.rename(target)
    derived.symlink_to(target)
    items, _refused = cleanup.plan(home, data_root=ssd)
    assert [p.name for n, p, _ in items if n == 'derived-data'] == ['OpenMates-abc', 'Other-def']
    _items, refused = cleanup.plan(home)
    assert any(n == 'derived-data' for n, _p, _r in refused)


def test_symlink_elsewhere_is_refused_even_with_a_data_root(cleanup, home, ssd):
    caches = home / 'Library/Caches/org.swift.swiftpm'
    caches.rename(home / 'moved')
    caches.symlink_to(home / 'Documents')
    items, refused = cleanup.plan(home, data_root=ssd)
    assert not any(n == 'swiftpm-caches' for n, _p, _r in items)
    assert any(n == 'swiftpm-caches' for n, _p, _r in refused)


def test_unmounted_data_root_is_refused(cleanup, tmp_path, monkeypatch):
    root = tmp_path / 'Volumes' / 'Photos & More' / 'Xcode Data'
    root.mkdir(parents=True)
    monkeypatch.setattr(os.path, 'ismount', lambda p: Path(p) == Path('/'))
    with pytest.raises(cleanup.CleanupRefused, match='not mounted'):
        cleanup.verified_data_root(root)
    with pytest.raises(cleanup.CleanupRefused, match='not mounted'):
        cleanup.verified_data_root(tmp_path / 'missing')


def test_relocated_checkout_rules_apply_inside_the_data_root(cleanup, tmp_path, ssd):
    root = tmp_path / 'OpenMates'
    root.mkdir()
    build = ssd / 'openmates-build'
    lane = build / 'physical-device'
    commits = [c * 40 for c in 'abcd']
    for i, name in enumerate(commits):
        _file(lane / name / 'x')
        os.utime(lane / name, (1_700_000_000 + i,) * 2)
    for i in range(22):
        _file(lane / f'{i:08x}' / 'device.log')
        os.utime(lane / f'{i:08x}', (1_800_000_000 + i,) * 2)
    for i in range(4):
        _file(build / 'testflight-tmp' / f'openmates-testflight-{i}' / 'x')
        os.utime(build / 'testflight-tmp' / f'openmates-testflight-{i}', (1_700_000_000 + i,) * 2)
    (tmp_path / 'home').mkdir()
    (tmp_path / 'T').mkdir()
    items, refused = cleanup.plan(tmp_path / 'home', root, temp_dir=tmp_path / 'T', data_root=ssd, build_dir=build)
    assert refused == []
    assert sorted(p.name for n, p, _ in items if n == 'physical-device-builds') == commits[:2]
    assert sorted(p.name for n, p, _ in items if n == 'physical-device-jobs') == ['00000000', '00000001']
    assert len([1 for n, _p, _ in items if n == 'release-tmp']) == 2
    outside = tmp_path / 'elsewhere'
    outside.mkdir()
    with pytest.raises(cleanup.CleanupRefused, match='relocated build folder'):
        cleanup.plan(tmp_path / 'home', root, temp_dir=tmp_path / 'T', data_root=ssd, build_dir=outside)


def test_helpers_fail_clearly_when_the_configured_ssd_is_missing(tmp_path, monkeypatch):
    policy = importlib.import_module('_apple_repository_policy')
    home = tmp_path / 'home'
    checkout = tmp_path / 'OpenMates'
    assert policy.build_output_dir(checkout, home) == checkout / 'build'
    root = tmp_path / 'Volumes' / 'Photos & More' / 'Xcode Data'
    config = home / '.config/openmates/mac-data-root'
    config.parent.mkdir(parents=True)
    config.write_text(str(root) + '\n')
    monkeypatch.setattr(os.path, 'ismount', lambda p: Path(p) == Path('/'))
    with pytest.raises(policy.DataRootError, match='plug it in and unlock it, then rerun'):
        policy.build_output_dir(checkout, home)
    root.mkdir(parents=True)
    with pytest.raises(policy.DataRootError, match='not mounted'):
        policy.build_output_dir(checkout, home)
    monkeypatch.setattr(os.path, 'ismount', lambda p: Path(p) in (root.parent, Path('/')))
    assert policy.build_output_dir(checkout, home) == (root / 'openmates-build').resolve()


BUILD_IDS = ('home-build-output', 'project-build-output', 'project-derived-data')


def test_build_output_of_other_projects_is_deleted_but_sources_and_releases_stay(cleanup, home, checkout):
    git = home / 'git'
    _file(home / 'other-ios-build/Build/app.o')
    _file(git / 'Proj/apple/build/sim-run-1/dd/Build/x.o')
    _file(git / 'Proj/apple/build/sim-run-1/screens/a.png')
    _file(git / 'Proj/apple/build/review-run/src/.git')
    _file(git / 'Proj/apple/build/review-run/src/main.swift')
    _file(git / 'Proj/apple/build/review-run/dd/Build/y.o')
    _file(git / 'Proj/apple/build/testflight-202612061200/export/App.ipa')
    _file(git / 'Proj/apple/build/archived/App.xcarchive/Info.plist')
    _file(git / 'Proj/.local/polish-sim/apple/build/run/dd/z.o')
    _file(git / 'Proj/.local/polish-sim/src.swift')
    _file(git / 'Proj/Sources/keep.swift')
    later = time.time() + 10 ** 6
    items, refused = cleanup.plan(home, checkout, now=later)
    chosen = {str(p.relative_to(home)) for n, p, _ in items if n in BUILD_IDS}
    assert chosen == {'other-ios-build', 'git/Proj/apple/build/sim-run-1',
                      'git/Proj/apple/build/review-run/dd', 'git/Proj/.local/polish-sim/apple/build/run'}
    reasons = {str(p.relative_to(home)): why for _n, p, why in refused if str(p).startswith(str(home))}
    assert reasons['git/Proj/apple/build/review-run'] == 'holds a Git worktree'
    assert reasons['git/Proj/apple/build/testflight-202612061200'] == 'release folder'
    assert reasons['git/Proj/apple/build/archived'] == 'holds an archive or app package'


def test_recent_build_output_and_the_checkout_are_kept(cleanup, home, checkout):
    _file(home / 'git/Proj/apple/build/running/dd/x.o')
    _file(home / 'other-build/x.o')
    items, refused = cleanup.plan(home, checkout)
    assert not [p for n, p, _ in items if n in BUILD_IDS]
    assert any(why.startswith('changed in the last') for _n, _p, why in refused)
    inside = checkout / 'apple/build/sim/dd'
    _file(inside / 'x.o')
    items, _refused = cleanup.plan(home, checkout, now=time.time() + 10 ** 6)
    assert not any(p.resolve().is_relative_to(checkout.resolve()) for n, p, _ in items
                   if n in BUILD_IDS)


def test_symlinked_build_output_is_refused(cleanup, home, checkout, tmp_path):
    _file(tmp_path / 'elsewhere/precious.txt')
    (home / 'git/Proj/apple/build').mkdir(parents=True)
    (home / 'git/Proj/apple/build/linked').symlink_to(tmp_path / 'elsewhere')
    items, _refused = cleanup.plan(home, checkout, now=time.time() + 10 ** 6)
    assert not any(p.name == 'linked' for _n, p, _ in items)
    assert (tmp_path / 'elsewhere/precious.txt').exists()


def test_cleanup_thins_local_snapshots_before_and_after_deleting(cleanup, home, monkeypatch):
    """Owner, 11 Dec 2026: local Time Machine snapshots held 23 GB of deleted build output."""
    xcrun = FakeXcrun({}, [])
    monkeypatch.setattr(cleanup, 'free_bytes', lambda _home=None: 1 * 1000 ** 3)
    out = io.StringIO()
    cleanup.run(home, out=out, run_command=xcrun)
    thin = [argv for argv in xcrun.calls if argv[:2] == ['/usr/bin/tmutil', 'thinlocalsnapshots']]
    assert len(thin) == 2 and thin[0][2:] == ['/', str(cleanup.FREE_SPACE_THRESHOLD_BYTES), '4']
    assert not [argv for argv in xcrun.calls if 'deletelocalsnapshots' in argv or argv[0] == 'sudo']
    assert 'dev_cache_cleanup_snapshots_thinned exit=0' in out.getvalue()


def test_cleanup_stops_when_thinning_snapshots_freed_enough(cleanup, home, monkeypatch):
    xcrun = FakeXcrun({}, [])
    free = iter([1 * 1000 ** 3] + [100 * 1000 ** 3] * 5)
    monkeypatch.setattr(cleanup, 'free_bytes', lambda _home=None: next(free))
    out = io.StringIO()
    cleanup.run(home, out=out, run_command=xcrun)
    assert 'enough free space after thinning snapshots' in out.getvalue()
    assert (home / 'Library/Developer/Xcode/DerivedData/OpenMates-abc').exists()


def test_dry_run_never_thins_snapshots(cleanup, home, monkeypatch):
    xcrun = FakeXcrun({}, [])
    monkeypatch.setattr(cleanup, 'free_bytes', lambda _home=None: 1)
    cleanup.run(home, dry_run=True, out=io.StringIO(), run_command=xcrun)
    assert not [argv for argv in xcrun.calls if 'tmutil' in argv[0]]


def test_build_output_of_nested_local_worktrees_is_deleted(cleanup, home, checkout):
    """12 Dec 2026: 21 GB sat in ~/git/<project>/.local/<name>/<id>/apple/build, one level deeper."""
    git = home / 'git'
    _file(git / 'Proj/.local/diagnostics-sim/cce94d96e35f/apple/build/run/dd/x.o')
    _file(git / 'Proj/.local/diagnostics-sim/cce94d96e35f/apple/build/kept/.git')
    _file(git / 'Proj/.local/diagnostics-sim/cce94d96e35f/apple/build/kept/dd/y.o')
    _file(git / 'Proj/.local/diagnostics-sim/cce94d96e35f/Sources/keep.swift')
    items, _refused = cleanup.plan(home, checkout, now=time.time() + 10 ** 6)
    chosen = {str(p.relative_to(home)) for n, p, _ in items if n in BUILD_IDS}
    assert chosen == {'git/Proj/.local/diagnostics-sim/cce94d96e35f/apple/build/run',
                      'git/Proj/.local/diagnostics-sim/cce94d96e35f/apple/build/kept/dd'}


def test_shared_simulator_derived_data_keeps_swift_package_checkouts(cleanup, home, checkout):
    run = home / 'git/Proj/.local/diagnostics-simulator/old-run'
    derived_data = run / 'dd'
    _file(run / 'source/.git')
    _file(derived_data / 'SourcePackages/checkouts/dependency/.git')
    _file(derived_data / 'SourcePackages/artifacts/dependency/Framework.xcframework/Info.plist')
    _file(derived_data / 'Build/Products/App.app/Info.plist')
    _file(derived_data / 'Build/Intermediates.noindex/Object.o')

    items, refused = cleanup.plan(home, checkout, now=time.time() + 10 ** 6)

    chosen = {path for rule, path, _ in items if rule == 'simulator-derived-data-products'}
    assert chosen == {derived_data / 'Build', derived_data / 'SourcePackages/artifacts'}
    assert not any(path in {run, derived_data, derived_data / 'SourcePackages'} for _, path, _ in items)
    assert ('project-derived-data', derived_data, 'holds a Git worktree') in refused


def test_derived_data_directly_inside_local_worktrees_is_deleted(cleanup, home, checkout):
    """12 Dec 2026: 12.5 GB of DerivedData sat in ~/git/<project>/.local/<name>/<id>/dd."""
    git = home / 'git'
    _file(git / 'Proj/.local/diagnostics-sim/cce94d96e35f/dd/Build/x.o')
    _file(git / 'Proj/.local/diagnostics-sim/cce94d96e35f/.git')
    _file(git / 'Proj/.local/diagnostics-sim/cce94d96e35f/Sources/keep.swift')
    _file(git / 'Proj/.local/notify-sim/dd/Build/y.o')
    items, _refused = cleanup.plan(home, checkout, now=time.time() + 10 ** 6)
    chosen = {str(p.relative_to(home)) for n, p, _ in items if n in BUILD_IDS}
    assert chosen == {'git/Proj/.local/diagnostics-sim/cce94d96e35f/dd', 'git/Proj/.local/notify-sim/dd'}
