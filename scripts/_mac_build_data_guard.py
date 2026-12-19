"""Keep build data off the build Mac's internal disk (owner, 19 Dec 2026, TASK-8594).

Every project's Xcode and build output belongs on the external data volume ("Photos & More",
policy `data_volume` and `build_data_guard` in config/disk-policy/build-mac.json). This module
runs on the Mac in two ways:

- `enforce()` from the Mac maintenance (embedded by apple_no_delete_guard.release_command(),
  which already holds the shared Xcode lock), and
- `watch` from the launchd agent `org.openmates.build-data-guard` that `install()` writes to
  ~/Library/LaunchAgents and starts every `interval_seconds`.

One pass: find the data root by its recorded APFS volume UUID (never by guessing); when the
volume is missing, change nothing and report `ssd_mounted: false` (builds then fail at the
dangling links, and the dev host asks Marco to plug it in). Otherwise, while no build holds
/tmp/openmates-apple-xcode.lock and no Xcode/xcodebuild/Simulator/cargo runs: point Xcode's
DerivedData and Archives defaults at the volume, move the standard Xcode folders
(_apple_data_volume.relocate), then move every existing `link_roots` folder of every project to
<data root>/home/<same path below home> with a link left behind. Rebuildable `dd`/`DerivedData`
folders inside a root are deleted instead of copied. Nothing else is ever deleted: a move is a
ditto copy, an entry-count check, a link, then removal of the internal original.

Each pass writes status.json next to the agent (free space, mount, what moved, what is still
internal); the dev host reads it with the read-only _mac_build_data_status.py and alerts Marco.
Stdlib only; /usr/bin/python3 on the Mac.
"""
from __future__ import annotations

import fcntl
import glob
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import time
import types

VOLUME_CODE = None
POLICY_JSON = None
if VOLUME_CODE is None:
    import _apple_data_volume as volume
else:
    volume = types.ModuleType('_apple_data_volume')
    exec(VOLUME_CODE, volume.__dict__)

GUARD_DIR = 'Library/Application Support/OpenMates/build-data-guard'
STATUS_FILE = 'status.json'
SCRIPT_FILE = 'guard.py'
LOG_FILE = 'guard.log'
MAX_LOG_BYTES = 1024 * 1024
XCODE_LOCK = '/tmp/openmates-apple-xcode.lock'
BUSY = ('Xcode', 'xcodebuild', 'Simulator', 'swift-build', 'cargo', 'rustc', 'ditto')
HOME_PREFIX = 'home'
GIB = 1024 ** 3


def load_policy() -> dict:
    if POLICY_JSON is not None:
        return json.loads(POLICY_JSON)
    return json.loads((Path(__file__).resolve().parents[1] / 'config/disk-policy/build-mac.json').read_text())


def _expand(pattern: str, home: Path) -> str:
    return str(home / pattern[2:]) if pattern.startswith('~/') else pattern


def _same_device(path: Path, home: Path) -> bool:
    """True when the real folder lies on the internal (home) volume, not behind a link."""
    try:
        return os.stat(path).st_dev == os.stat(home).st_dev
    except OSError:
        return False


def _protected(path: Path, home: Path, guard: dict) -> bool:
    for pattern in guard.get('never_move', []):
        protected = Path(_expand(pattern, home))
        if path == protected or protected in path.parents or path in protected.parents:
            return True
    return False


def candidates(home: Path, guard: dict) -> list[Path]:
    """Existing internal folders matched by link_roots, outermost first, deterministic order."""
    found = set()
    for pattern in guard['link_roots']:
        for match in glob.glob(glob.escape(str(home)) + _expand(pattern, home)[len(str(home)):]):
            path = Path(match)
            if path.is_symlink() or not path.is_dir() or home not in path.parents:
                continue
            if any(parent.is_symlink() for parent in path.parents if home in parent.parents):
                continue  # already behind a link (an outer root moved before)
            if _protected(path, home, guard) or not _same_device(path, home):
                continue
            found.add(path)
    # A root inside another root moves with the outer one.
    return sorted(p for p in found if not any(q in p.parents for q in found))


def target_for(root: Path, home: Path, path: Path) -> Path:
    return root / HOME_PREFIX / path.relative_to(home)


def newest_change(path: Path) -> float:
    newest = path.lstat().st_mtime
    try:
        with os.scandir(path) as children:
            for child in children:
                newest = max(newest, child.stat(follow_symlinks=False).st_mtime)
    except OSError:
        pass
    return newest


def delete_rebuildable(path: Path, names, out) -> int:
    """Delete dd/DerivedData folders up to three levels inside `path`; returns bytes freed."""
    freed = 0
    for depth in range(4):
        for match in sorted(glob.glob(glob.escape(str(path)) + '/*' * depth)):
            candidate = Path(match)
            if candidate.name not in names or candidate.is_symlink() or not candidate.is_dir():
                continue
            size = sum(f.lstat().st_size for f in candidate.rglob('*') if not f.is_symlink() and f.is_file())
            shutil.rmtree(candidate)
            freed += size
            print(f'build_data_deleted path={candidate} bytes={size} reason=rebuildable', file=out, flush=True)
    return freed


def busy(run) -> str:
    for process in BUSY:
        if run(['pgrep', '-x', process]).returncode == 0:
            return process
    return ''


def try_xcode_lock(path: str | None = None):
    """The shared build lock (lockf(1) in every project's Mac release), or None when held."""
    handle = open(path or XCODE_LOCK, 'a')  # noqa: SIM115 - held until the pass ends
    try:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        handle.close()
        return None
    return handle


def ensure_xcode_defaults(root: Path, guard: dict, run, out) -> dict:
    result = {}
    for key, folder in guard.get('xcode_defaults', {}).items():
        wanted = root / folder
        wanted.mkdir(parents=True, exist_ok=True)
        current = run(['defaults', 'read', 'com.apple.dt.Xcode', key])
        value = (current.stdout or b'').decode(errors='replace').strip()
        if current.returncode or value != str(wanted):
            run(['defaults', 'write', 'com.apple.dt.Xcode', key, str(wanted)])
            print(f'build_data_xcode_default key={key} value={wanted} was={value or "-"}', file=out, flush=True)
        result[key] = str(wanted)
    return result


def move_root(path: Path, root: Path, home: Path, guard: dict, run, out) -> str:
    """Move one internal folder to the volume and link it; returns '' or why it stayed."""
    target = target_for(root, home, path)
    if target.exists() and any(target.iterdir()):
        # The link was replaced by a fresh folder; keep the older copy, move this one beside it.
        target = target.with_name(f'{target.name}.from-{time.strftime("%Y%m%d%H%M%S")}')
    target.parent.mkdir(parents=True, exist_ok=True)
    delete_rebuildable(path, set(guard.get('delete_before_move', [])), out)
    return volume._move(path, target, '', out, run)


def linked_roots(home: Path, guard: dict) -> list[Path]:
    """link_roots matches that are already links (moved to the volume by an earlier pass)."""
    found = set()
    for pattern in guard['link_roots']:
        for match in glob.glob(glob.escape(str(home)) + _expand(pattern, home)[len(str(home)):]):
            if Path(match).is_symlink() and home in Path(match).parents:
                found.add(Path(match))
    return sorted(found)


def exclude_from_git(link: Path, home: Path, out) -> str:
    """Keep a linked folder out of `git status` in its own checkout; returns the entry it added.

    An ignore rule with a trailing slash (`apple/build/`) matches only real folders, so git lists
    the link as untracked. A release script that saves local changes before its checkout would
    then commit the link and the checkout would delete it, and the next build would write to the
    internal disk again. The entry goes to the checkout's local `.git/info/exclude`, which is never
    committed; checkouts whose `.git` is a file (worktrees) are left alone."""
    for parent in link.parents:
        if parent == home or home not in parent.parents:
            return ''
        git = parent / '.git'
        if git.is_dir():
            break
        if git.exists():
            return ''
    else:
        return ''
    entry = '/' + link.relative_to(parent).as_posix()
    exclude = git / 'info' / 'exclude'
    text = exclude.read_text() if exclude.exists() else ''
    if entry in text.splitlines():
        return ''
    exclude.parent.mkdir(exist_ok=True)
    with exclude.open('a') as handle:
        handle.write(('\n' if text and not text.endswith('\n') else '') + entry + '\n')
    print(f'build_data_git_exclude checkout={parent} entry={entry}', file=out, flush=True)
    return f'{parent}:{entry}'


def internal_leftovers(home: Path, guard: dict) -> list[str]:
    return [str(path) for path in candidates(home, guard)]


def free_bytes(home: Path) -> int:
    return shutil.disk_usage(home).free


def write_status(home: Path, status: dict) -> None:
    folder = home / GUARD_DIR
    folder.mkdir(parents=True, exist_ok=True)
    temporary = folder / (STATUS_FILE + '.tmp')
    temporary.write_text(json.dumps(status, sort_keys=True) + '\n')
    os.replace(temporary, folder / STATUS_FILE)


def read_status(home: Path) -> dict:
    try:
        return json.loads((home / GUARD_DIR / STATUS_FILE).read_text())
    except (OSError, ValueError):
        return {}


def enforce(home=None, policy=None, *, lock_held=False, run=volume._run, out=sys.stdout, now=None) -> dict:
    """One guard pass; never raises for a single folder; returns and writes the status."""
    home = Path(home or Path.home())
    policy = policy or load_policy()
    guard, spec = policy['build_data_guard'], policy['data_volume']
    status = {'checked_at': int(now or time.time()), 'policy_version': policy.get('version', ''),
              'free_before': free_bytes(home), 'alert_free_bytes': guard['alert_free_gib'] * GIB,
              'moved': [], 'skipped': {}, 'errors': []}
    try:
        folder, uuid = volume.recorded(home)
        mount, uuid, _info = volume.find_volume(spec['name'], uuid, run)
    except volume.VolumeError as exc:
        status.update(ssd_mounted=False, detail=str(exc), free_after=status['free_before'],
                      internal=internal_leftovers(home, guard))
        status['alert'] = 'ssd_missing'
        write_status(home, status)
        return status
    root = mount / (folder or spec['folder'])
    status.update(ssd_mounted=True, volume=str(mount), volume_uuid=uuid, root=str(root))
    lock = None if lock_held else try_xcode_lock()
    process = busy(run)
    if (not lock_held and lock is None) or process:
        status['skipped']['all'] = f'{process} is running' if process else 'a build holds the Xcode lock'
    else:
        try:
            status['volume_relocate'] = volume.relocate(spec, home=home, out=out, run=run)
            status['xcode_defaults'] = ensure_xcode_defaults(root, guard, run, out)
            settle = (now or time.time()) - guard['settle_minutes'] * 60
            for path in candidates(home, guard):
                if newest_change(path) > settle:
                    status['skipped'][str(path)] = 'changed in the last minutes'
                    continue
                try:
                    why = move_root(path, root, home, guard, run, out)
                except (OSError, subprocess.SubprocessError) as exc:
                    why = f'{type(exc).__name__}: {exc}'
                    status['errors'].append(f'{path}: {why}')
                if why:
                    status['skipped'][str(path)] = why
                    print(f'build_data_skipped path={path} reason={why}', file=out, flush=True)
                else:
                    status['moved'].append(str(path))
        except (volume.VolumeError, OSError, subprocess.SubprocessError) as exc:
            status['errors'].append(f'{type(exc).__name__}: {exc}')
        finally:
            if lock is not None:
                lock.close()
    # Internal writes only (each checkout's .git/info/exclude), so this runs even during a build.
    for link in linked_roots(home, guard):
        try:
            added = exclude_from_git(link, home, out)
        except OSError as exc:
            status['errors'].append(f'{link}: git exclude: {type(exc).__name__}: {exc}')
            continue
        if added:
            status.setdefault('git_excluded', []).append(added)
    status['free_after'] = free_bytes(home)
    status['internal'] = internal_leftovers(home, guard)
    status['alert'] = 'low_free_space' if status['free_after'] < status['alert_free_bytes'] else ''
    write_status(home, status)
    return status


def plist_for(guard: dict, script: Path, log: Path) -> bytes:
    return plistlib.dumps({
        'Label': guard['label'],
        'ProgramArguments': ['/usr/bin/python3', '-I', '-B', str(script), 'watch'],
        'StartInterval': int(guard['interval_seconds']),
        'RunAtLoad': True,
        'LowPriorityIO': True,
        'Nice': 10,
        'ProcessType': 'Background',
        'StandardOutPath': str(log),
        'StandardErrorPath': str(log),
    })


def install(source: str, home=None, policy=None, run=volume._run, out=sys.stdout) -> dict:
    """Write the standalone guard script and its LaunchAgent, then (re)load it."""
    home = Path(home or Path.home())
    guard = (policy or load_policy())['build_data_guard']
    folder = home / GUARD_DIR
    folder.mkdir(parents=True, exist_ok=True)
    script, log = folder / SCRIPT_FILE, folder / LOG_FILE
    script.write_text(source)
    agents = home / 'Library/LaunchAgents'
    agents.mkdir(parents=True, exist_ok=True)
    plist = agents / f'{guard["label"]}.plist'
    plist.write_bytes(plist_for(guard, script, log))
    uid = os.getuid()
    loaded = ''
    for domain in (f'gui/{uid}', f'user/{uid}'):
        run(['launchctl', 'bootout', f'{domain}/{guard["label"]}'])
        if run(['launchctl', 'bootstrap', domain, str(plist)]).returncode == 0:
            loaded = domain
            break
    result = {'script': str(script), 'plist': str(plist), 'loaded': loaded}
    print('build_data_guard_installed=' + json.dumps(result, sort_keys=True), file=out, flush=True)
    return result


def notify_mac(status: dict, previous: dict, run) -> None:
    """A macOS notification when an alert starts (the dev host sends the Discord alert)."""
    alert = status.get('alert')
    if not alert or alert == previous.get('alert'):
        return
    text = ('The Xcode data SSD "Photos & More" is not mounted: Mac builds stop until it is plugged in.'
            if alert == 'ssd_missing' else
            f'Only {status["free_after"] / GIB:.0f} GiB free on the internal disk.')
    run(['osascript', '-e', f'display notification {json.dumps(text)} with title "OpenMates build Mac"'])


def watch(home=None) -> int:
    home = Path(home or Path.home())
    log = home / GUARD_DIR / LOG_FILE
    if log.exists() and log.stat().st_size > MAX_LOG_BYTES:
        log.write_text('')
    previous = read_status(home)
    status = enforce(home)
    notify_mac(status, previous, volume._run)
    print(json.dumps({k: status.get(k) for k in ('checked_at', 'ssd_mounted', 'free_after', 'moved', 'alert')}),
          flush=True)
    return 0


if __name__ == '__main__':
    if sys.argv[1:] == ['watch']:
        raise SystemExit(watch())
    print('usage: guard.py watch', file=sys.stderr)
    raise SystemExit(2)
