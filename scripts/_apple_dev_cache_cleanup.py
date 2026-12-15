"""Allowlisted Apple/Xcode developer cache cleanup on the release Mac.

Owner policy (30 Nov 2026): well-known Apple/Xcode development caches and build
directories may always be cleared automatically; everything else on the Mac stays
protected and needs the owner's explicit command. The list itself lives in the
versioned policy file config/disk-policy/build-mac.json (TASK-6543); this module only
applies it and refuses a policy it cannot apply exactly. It runs on the Mac inside the fixed TestFlight release helper
(_apple_release_remote.py), embedded by apple_no_delete_guard.release_command(), and
only when free space on the home volume is below FREE_SPACE_THRESHOLD_BYTES.

Rules:
- A candidate is always a direct child of one allowlisted root (or, for the
  per-checkout rules, a fixed path inside the verified OpenMates checkout). No other
  path is ever deleted; there is no wildcard beyond these roots.
- Every root and every ancestor up to the home folder must be a real directory, not a
  symlink, except a symlink that resolves to a real directory inside the verified SSD data
  root (mounted non-boot volume; build output of the checkout may live there too). A symlinked candidate is refused, never followed. Candidates are resolved
  and must stay inside their resolved root.
- Simulator devices (CoreSimulator/Devices), the home folder itself, documents and
  original media are never candidates; `refuse_reason` names why a path is refused.
- Simulators are never deleted (owner, 6 Dec 2026): no simulator device, runtime image or
  device folder, and no `simctl delete`; only CoreSimulator/Caches is a cache rule.
- Temp rules: direct children of the per-user temp folder (getconf DARWIN_USER_TEMP_DIR)
  whose name starts with the rule's prefix and that are older than its age, skipped
  while a matching process runs (Xcode export staging, TASK-6543).
- The run prints a dry-run plan (each item, size, rule) first, then deletes, then
  reports free space before and after.

Stdlib only: the release helper executes this source with exec() on the Mac.
See docs/architecture/apple-no-delete-safety.md.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import sys
import time

# Every number and rule below comes from the versioned policy file
# config/disk-policy/build-mac.json (owner, 5 Dec 2026, TASK-6543: one deterministic,
# written policy per machine). apple_no_delete_guard.release_command() embeds that file
# here as MAC_POLICY_JSON, because the helper runs on the Mac from a string.
MAC_POLICY_JSON = None
SELECTIONS = ('children', 'versions', 'archives')


class CleanupRefused(ValueError):
    pass


def load_policy(text=None):
    """The build-Mac policy as a dict; refuses a policy this code cannot apply exactly."""
    if text is None:
        text = MAC_POLICY_JSON
    if text is None:
        text = (Path(__file__).resolve().parents[1] / 'config' / 'disk-policy' / 'build-mac.json').read_text()
    policy = json.loads(text)
    if policy.get('schema') != 'openmates.disk-policy/1' or policy.get('machine') != 'build-mac':
        raise CleanupRefused('not a build-mac disk policy (schema openmates.disk-policy/1)')
    for rule in policy['rules']:
        if not rule['root'].startswith('~/') or '..' in rule['root'].split('/'):
            raise CleanupRefused(f"rule {rule['id']}: root must be below the home folder")
        _selection(rule)
    return policy


def _selection(rule):
    select = rule['select']
    if select['kind'] == 'children':
        return 'children'
    if select['kind'] == 'keep_newest' and select.get('order') == 'os_version':
        return 'versions'
    if select['kind'] == 'keep_newest' and select.get('group_by') == ['bundle_id', 'platform']:
        return 'archives'
    raise CleanupRefused(f"rule {rule['id']}: unsupported selection {select}")


POLICY = load_policy()
POLICY_VERSION = POLICY['version']
GIB = 1024 ** 3
# Keep about target_free_gib free on the shared Mac: the cleanup runs whenever less is
# free (before each release platform and on the scheduled Mac maintenance).
FREE_SPACE_THRESHOLD_BYTES = POLICY['thresholds']['target_free_gib'] * GIB
# A release needs this much; below it after cleanup the maintenance reports an alert.
MINIMUM_FREE_BYTES = POLICY['thresholds']['minimum_free_gib'] * GIB
# (rule id, root relative to the home folder, selection, one-line reason)
HOME_RULES = tuple((rule['id'], rule['root'][2:], _selection(rule), rule['reason']) for rule in POLICY['rules'])
_KEEP = {rule['id']: rule['select'].get('keep', 0) for rule in POLICY['rules']}
KEEP_NEWEST_DEVICE_SUPPORT = max([_KEEP[r[0]] for r in HOME_RULES if r[2] == 'versions'] or [0])
KEEP_NEWEST_PER_APP_PLATFORM = max([_KEEP[r[0]] for r in HOME_RULES if r[2] == 'archives'] or [1])
# Rules skipped entirely while a matching process runs (`pgrep -i <pattern>`).
SKIP_WHILE_RUNNING = {rule['id']: rule['skip_while_running'] for rule in POLICY['rules']
                      if rule.get('skip_while_running')}

# Inside the verified OpenMates checkout only (root from policy.verify_checkout).
_CHECKOUT = {rule['id']: rule for rule in POLICY['checkout_rules']}
CARGO_TARGET_DEPTH = _CHECKOUT['cargo-target']['select']['max_depth']
# keep_newest folders: (rule, path below the checkout, name prefixes or regex, keep).
KEEP_NEWEST_FOLDERS = tuple(
    (rule['id'], rule['root'][len('<checkout>/'):], tuple(rule['select'].get('prefixes', ())),
     rule['select'].get('name_regex', ''), rule['select']['keep'])
    for rule in POLICY['checkout_rules'] if rule['select']['kind'] == 'keep_newest')
CHECKOUT_REASONS = {rule_id: rule['reason'] for rule_id, rule in _CHECKOUT.items()}
# Rules whose items keep their debug symbols: every .dSYM inside moves to DSYM_STORE first.
PRESERVE_DSYMS = frozenset(rule['id'] for rule in [*POLICY['rules'], *POLICY['checkout_rules']]
                           if rule.get('preserve_dsyms'))
DSYM_STORE = _CHECKOUT['kept-dsyms']['root'][len('<checkout>/'):]
NEVER = tuple(path[2:] for path in POLICY['never_touch'] if path.startswith('~/'))
# Rebuildable build output of any project (owner, 11 Dec 2026): home-relative globs, each match
# deleted whole unless it changed recently, holds a Git worktree, a release folder or an archive.
_BUILD = POLICY.get('build_output_rules') or {'rules': []}
BUILD_OUTPUT_RULES = tuple((rule['id'], tuple(glob[2:] for glob in rule['globs']), rule['reason'])
                           for rule in _BUILD['rules'])
for _rule_id, _globs, _reason in BUILD_OUTPUT_RULES:
    for _glob in _globs:
        _last = _glob.rsplit('/', 1)[-1]
        _simulator_products = _glob in {
            'git/*/.local/*-simulator/*/dd/Build',
            'git/*/.local/*-simulator/*/dd/SourcePackages/artifacts',
        }
        if ('..' in _glob.split('/') or _glob.startswith('/') or '**' in _glob
                or not (_last == 'dd' or _last.endswith('-build')
                        or _glob.split('/')[-2:-1] == ['build'] or _simulator_products)):
            raise CleanupRefused(f'build output rule {_rule_id}: only build folders may be matched ({_glob})')
BUILD_OUTPUT_MIN_AGE = _BUILD.get('min_age_minutes', 60) * 60
BUILD_PROTECT_NAMES = tuple(_BUILD.get('protect_names', ()))
BUILD_PROTECT_SUFFIXES = tuple(_BUILD.get('protect_suffixes', ()))
# Folders in the per-user temp folder (getconf DARWIN_USER_TEMP_DIR), by name prefix and age.
TEMP_RULES = tuple(POLICY.get('temp_rules', ()))
for _rule in TEMP_RULES:
    if _rule['root'] != '$DARWIN_USER_TEMP_DIR' or not _rule['name_prefix'] or '/' in _rule['name_prefix']:
        raise CleanupRefused(f"temp rule {_rule['id']}: only name prefixes inside the user temp folder")


def user_temp_dir():
    """The per-user temp folder ($TMPDIR, /var/folders/.../T), or None when unknown."""
    try:
        value = subprocess.run(['getconf', 'DARWIN_USER_TEMP_DIR'], capture_output=True, text=True,
                               timeout=30).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        value = ''
    value = value or os.environ.get('TMPDIR', '')
    return Path(value).resolve() if value and Path(value).is_dir() else None


def _temp_candidates(temp_dir, now, running):
    """(rule, path, reason) for temp folders older than their rule's age, oldest first."""
    found, refused = [], []
    if temp_dir is None:
        return found, refused
    for rule in TEMP_RULES:
        pattern = rule.get('skip_while_running')
        if pattern:
            if pattern not in running:
                running[pattern] = process_running(pattern)
            if running[pattern]:
                refused.append((rule['id'], temp_dir, f'a {pattern} process is running'))
                continue
        limit = now - rule['max_age_minutes'] * 60
        matches = []
        for child in _children(temp_dir):
            if not child.name.startswith(rule['name_prefix']):
                continue
            if child.is_symlink() or child.resolve().parent != temp_dir:
                refused.append((rule['id'], child, 'symlink refused'))
                continue
            mtime = child.stat().st_mtime
            if mtime < limit:
                matches.append((mtime, child))
        found += [(rule['id'], child, rule['reason']) for _mtime, child in sorted(matches)]
    return found, refused


def verified_data_root(data_root) -> Path | None:
    """The SSD data root when it is a real directory on a mounted non-boot volume, else a refusal."""
    if data_root is None:
        return None
    root = Path(data_root)
    if not root.is_absolute() or '..' in root.parts or root.is_symlink() or not root.is_dir():
        raise CleanupRefused('data root SSD is not mounted: ' + str(root))
    mount = next((p for p in (root, *root.parents) if os.path.ismount(p)), None)
    if mount is None or mount == Path('/'):
        raise CleanupRefused('data root SSD is not mounted: ' + str(root))
    return root.resolve(strict=True)


def _real_dir(path: Path, home: Path, data_root=None) -> Path:
    """Refuse a root that is missing, a symlink, or has a symlinked ancestor below home.

    A symlink is allowed only when it resolves to a real directory inside the verified data root.
    """
    current = path
    while True:
        if current.is_symlink():
            target = current.resolve(strict=False)
            root = verified_data_root(data_root)
            if root is None or not target.is_dir() or not target.is_relative_to(root) or target == root:
                raise CleanupRefused(f'symlinked root or ancestor refused: {current}')
        if current == home or current == current.parent:
            break
        current = current.parent
    if not path.is_dir():
        raise CleanupRefused(f'root missing: {path}')
    return path.resolve(strict=True)


def refuse_reason(path, home=None, data_root=None) -> str:
    """Why `path` may not be deleted, or '' when it is a candidate of an allowlist rule."""
    home = Path(home or Path.home())
    path = Path(path)
    if not path.is_absolute() or '..' in path.parts:
        return 'absolute traversal-free path required'
    if path.is_symlink():
        return 'symlink refused'
    resolved = path.resolve()
    real_home = home.resolve()
    if resolved == real_home or real_home.is_relative_to(resolved):
        return 'home folder or its parent refused'
    for never in NEVER:
        blocked = (home / never).resolve()
        if resolved == blocked or resolved.is_relative_to(blocked) or blocked.is_relative_to(resolved):
            return 'simulator devices are never deleted'
    for _name, rel, _selection, _reason in HOME_RULES:
        try:
            root = _real_dir(home / rel, home, data_root)
        except CleanupRefused:
            continue
        if _selection == 'archives':
            if (resolved.parent.parent == root and resolved.suffix == '.xcarchive'
                    and _bundle_id(resolved)):
                return ''
        elif resolved.parent == root:
            return ''
    return 'outside the allowlisted cache roots'


def process_running(pattern: str) -> bool:
    """True when `pgrep -i <pattern>` finds a process; a missing pgrep counts as running (safe skip)."""
    try:
        return subprocess.run(['pgrep', '-i', pattern], stdout=subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL, check=False).returncode == 0
    except FileNotFoundError:
        return True


def _version_key(name: str):
    match = re.search(r'(\d+(?:\.\d+)*)', name)
    return tuple(int(p) for p in match.group(1).split('.')) if match else ()


def _bundle_id(archive: Path) -> str:
    info = archive / 'Info.plist'
    if info.is_symlink() or not info.is_file():
        return ''
    try:
        with info.open('rb') as handle:
            data = plistlib.load(handle)
    except (plistlib.InvalidFileException, OSError, ValueError):
        return ''
    props = data.get('ApplicationProperties') if isinstance(data, dict) else None
    value = props.get('CFBundleIdentifier', '') if isinstance(props, dict) else ''
    return value if isinstance(value, str) else ''


def _archive_platform(archive: Path) -> str:
    """'macos', the app's DTPlatformName, or '' when the archive does not say."""
    try:
        with (archive / 'Info.plist').open('rb') as handle:
            data = plistlib.load(handle)
    except (plistlib.InvalidFileException, OSError, ValueError):
        return ''
    props = data.get('ApplicationProperties') if isinstance(data, dict) else None
    app_path = props.get('ApplicationPath', '') if isinstance(props, dict) else ''
    if not isinstance(app_path, str) or not app_path or '..' in Path(app_path).parts:
        return ''
    app = archive / 'Products' / app_path
    if (app / 'Contents').is_dir():
        return 'macos'
    try:
        with (app / 'Info.plist').open('rb') as handle:
            value = plistlib.load(handle).get('DTPlatformName', '')
    except (plistlib.InvalidFileException, OSError, ValueError, AttributeError):
        return ''
    return value if isinstance(value, str) else ''


def _children(root: Path):
    return sorted((child for child in root.iterdir()), key=lambda p: p.name)


def _select(root: Path, selection: str):
    children = _children(root)
    if selection == 'children':
        return children
    if selection == 'versions':
        ordered = sorted((c for c in children if c.is_dir() and not c.is_symlink()),
                         key=lambda p: (_version_key(p.name), p.name))
        return ordered[:-KEEP_NEWEST_DEVICE_SUPPORT] if len(ordered) > KEEP_NEWEST_DEVICE_SUPPORT else []
    if selection == 'archives':
        groups = {}
        for day in children:
            if day.is_symlink() or not day.is_dir():
                continue
            for item in day.iterdir():
                bundle = _bundle_id(item) if item.suffix == '.xcarchive' else ''
                if bundle and not item.is_symlink() and item.is_dir():
                    groups.setdefault((bundle, _archive_platform(item)), []).append(item)
        old = []
        for archives in groups.values():
            archives.sort(key=lambda p: (p.stat().st_mtime, p.name))
            old += archives[:-KEEP_NEWEST_PER_APP_PLATFORM]
        return sorted(old)
    raise CleanupRefused(f'unknown selection {selection!r}')


def _build_folder(checkout: Path, rel: str, build_dir) -> Path:
    """<checkout>/<rel>, or the same folder below the relocated build output when rel is build/..."""
    if build_dir is not None and rel.startswith('build/'):
        return build_dir / rel[len('build/'):]
    return checkout / rel


def _checkout_candidates(checkout: Path, build_dir=None):
    """(rule, path) pairs inside the verified checkout: Cargo target dirs and old release temp dirs."""
    found = []
    stack = [(checkout, 0)]
    while stack:
        directory, depth = stack.pop()
        target = directory / 'target'
        if ((directory / 'Cargo.toml').is_file() and target.is_dir() and not target.is_symlink()
                and (target / 'CACHEDIR.TAG').is_file()):
            found.append(('cargo-target', target))
        if depth >= CARGO_TARGET_DEPTH:
            continue
        for child in directory.iterdir():
            if (child.is_dir() and not child.is_symlink()
                    and child.name not in {'.git', 'node_modules', 'target', 'build', 'DerivedData'}):
                stack.append((child, depth + 1))
    for rule_id, rel, prefixes, name_regex, keep in KEEP_NEWEST_FOLDERS:
        folder = _build_folder(checkout, rel, build_dir)
        if not folder.is_dir() or folder.is_symlink():
            continue
        runs = sorted((c for c in folder.iterdir() if c.is_dir() and not c.is_symlink()
                       and (c.name.startswith(prefixes) if prefixes else re.fullmatch(name_regex, c.name))),
                      key=lambda p: (p.stat().st_mtime, p.name))
        found += [(rule_id, run) for run in runs[:-keep]]
    return sorted(found, key=lambda pair: str(pair[1]))


def _build_output_protection(path: Path, cutoff: float) -> str:
    """Why a matched build folder must stay, or '' (one walk: worktree, archive, recent change)."""
    if path.name.lower().startswith(BUILD_PROTECT_NAMES):
        return 'release folder'
    newest = path.lstat().st_mtime
    for directory, dirs, files in os.walk(path, followlinks=False):
        for name in (*dirs, *files):
            if name == '.git':
                return 'holds a Git worktree'
            if name.endswith(BUILD_PROTECT_SUFFIXES):
                return 'holds an archive or app package'
            try:
                newest = max(newest, os.lstat(os.path.join(directory, name)).st_mtime)
            except OSError:
                continue
    if newest > cutoff:
        return f'changed in the last {BUILD_OUTPUT_MIN_AGE // 60} minutes'
    return ''


def _build_output_candidates(home: Path, checkout, now: float):
    """(items, refused) for the build output rules; never inside the checkout, the never list or symlinks."""
    items, refused, chosen = [], [], []
    real_home = home.resolve()
    real_checkout = Path(checkout).resolve() if checkout is not None else None
    never = [(home / rel).resolve() for rel in NEVER]
    for rule_id, globs, reason in BUILD_OUTPUT_RULES:
        for path in sorted({p for glob in globs for p in home.glob(glob)}):
            if path.is_symlink() or not path.is_dir():
                continue
            resolved = path.resolve()
            if resolved != Path(os.path.abspath(path)) or not resolved.is_relative_to(real_home) or resolved == real_home:
                refused.append((rule_id, path, 'symlinked or outside the home folder'))
                continue
            if real_checkout is not None and resolved.is_relative_to(real_checkout):
                continue  # the checkout has its own rules
            if any(resolved.is_relative_to(n) or n.is_relative_to(resolved) for n in never):
                refused.append((rule_id, path, 'simulator devices are never deleted'))
                continue
            if any(resolved.is_relative_to(c) for c in chosen):
                continue  # already removed with a parent folder
            why = _build_output_protection(path, now - BUILD_OUTPUT_MIN_AGE)
            if why:
                refused.append((rule_id, path, why))
                continue
            chosen.append(resolved)
            items.append((rule_id, path, reason))
    return items, refused


def plan(home=None, checkout=None, temp_dir=None, now=None, data_root=None, build_dir=None):
    """Dry run: list of (rule, path, reason). Refused entries are reported, never returned."""
    home = Path(home or Path.home())
    items, refused = [], []
    running = {}
    for name, rel, selection, reason in HOME_RULES:
        try:
            root = _real_dir(home / rel, home, data_root)
        except CleanupRefused as exc:
            if 'symlink' in str(exc):
                refused.append((name, home / rel, str(exc)))
            continue
        pattern = SKIP_WHILE_RUNNING.get(name)
        if pattern:
            if pattern not in running:
                running[pattern] = process_running(pattern)
            if running[pattern]:
                refused.append((name, root, f'a {pattern} process is running'))
                continue
        for candidate in _select(root, selection):
            if candidate.is_symlink():
                refused.append((name, candidate, 'symlink refused'))
                continue
            if not candidate.resolve().is_relative_to(root):
                refused.append((name, candidate, 'resolves outside its root'))
                continue
            why = refuse_reason(candidate, home, data_root)
            if why:
                refused.append((name, candidate, why))
                continue
            items.append((name, candidate, reason))
    found, skipped = _build_output_candidates(home, checkout, time.time() if now is None else now)
    items += found
    refused += skipped
    if TEMP_RULES:
        temp_dir = user_temp_dir() if temp_dir is None else Path(temp_dir).resolve()
        found, skipped = _temp_candidates(temp_dir, time.time() if now is None else now, running)
        items += found
        refused += skipped
    if checkout is not None:
        real_checkout = Path(checkout).resolve(strict=True)
        real_build = None
        if build_dir is not None and Path(build_dir) != real_checkout / 'build':
            real_build = Path(build_dir)
            data = verified_data_root(data_root)
            if (data is None or real_build.is_symlink() or not real_build.is_dir()
                    or not real_build.resolve(strict=True).is_relative_to(data)):
                raise CleanupRefused(f'relocated build folder is not a real directory inside the data root: {build_dir}')
            real_build = real_build.resolve(strict=True)
        for name, candidate in _checkout_candidates(real_checkout, real_build):
            resolved = candidate.resolve()
            if real_build is not None and resolved.is_relative_to(real_build) and resolved != real_build:
                items.append((name, candidate, CHECKOUT_REASONS[name]))
                continue
            if not resolved.is_relative_to(real_checkout) or resolved == real_checkout:
                refused.append((name, candidate, 'resolves outside the checkout'))
                continue
            items.append((name, candidate, CHECKOUT_REASONS[name]))
    return items, refused


def size_bytes(path: Path) -> int:
    if path.is_symlink() or not path.is_dir():
        return path.lstat().st_size if os.path.lexists(path) else 0
    total = 0
    for directory, _dirs, files in os.walk(path, followlinks=False):
        for name in files:
            try:
                total += os.lstat(os.path.join(directory, name)).st_size
            except OSError:
                continue
    return total


def _gb(value: int) -> str:
    return f'{value / 1000 ** 3:.1f}GB'


def free_bytes(home=None) -> int:
    return shutil.disk_usage(Path(home or Path.home())).free


XCODE_DEVELOPER_DIR = '/Applications/Xcode.app/Contents/Developer'


def _command(argv, timeout=900):
    """(exit code, stdout) of a fixed argv; a missing tool or timeout counts as failure."""
    env = dict(os.environ)
    if 'DEVELOPER_DIR' not in env and os.path.isdir(XCODE_DEVELOPER_DIR):
        # 5 Dec 2026: over SSH xcode-select pointed at the Command Line Tools, so `xcrun simctl`
        # exited 72 and no simulator rule ever ran. Use the same Xcode as the release build.
        env['DEVELOPER_DIR'] = XCODE_DEVELOPER_DIR
    try:
        result = subprocess.run(argv, capture_output=True, text=True, timeout=timeout, check=False, env=env)
    except (OSError, subprocess.TimeoutExpired):
        return 1, ''
    return result.returncode, result.stdout


# Measured by `usage_report`, relative to the home folder (TASK-6543: what grows on the Mac).
USAGE_PATHS = (
    ('derived-data', 'Library/Developer/Xcode/DerivedData'),
    ('archives', 'Library/Developer/Xcode/Archives'),
    ('simulator-devices', 'Library/Developer/CoreSimulator/Devices'),
    ('simulator-caches', 'Library/Developer/CoreSimulator/Caches'),
    ('ios-device-support', 'Library/Developer/Xcode/iOS DeviceSupport'),
    ('watchos-device-support', 'Library/Developer/Xcode/watchOS DeviceSupport'),
    ('library-caches', 'Library/Caches'),
    ('swiftpm', 'Library/org.swift.swiftpm'),
    ('pnpm-store', 'Library/pnpm'),
    ('npm-cache', '.npm'),
    ('cargo', '.cargo'),
    ('rustup', '.rustup'),
)


def usage_report(home=None, checkout=None, *, run_command=_command) -> dict:
    """Sizes in bytes per category, plus the home folder's largest top-level entries."""
    home = Path(home or Path.home())
    def du(path):
        code, output = run_command(['du', '-skx', str(path)])
        try:
            return int(output.split()[0]) * 1024 if not code and output.strip() else 0
        except ValueError:
            return 0
    report = {name: du(home / rel) for name, rel in USAGE_PATHS if (home / rel).is_dir()}
    if checkout is not None:
        report['openmates-checkout'] = du(checkout)
        # Largest folders inside the checkout (read-only), so an uncovered cause is visible.
        code, output = run_command(['du', '-kx', '-d', '3', str(checkout)])
        rows = []
        for line in (output.splitlines() if not code or output else []):
            size, _, path = line.partition('\t')
            if path and path != str(checkout) and size.strip().isdigit():
                rows.append((int(size) * 1024, os.path.relpath(path, str(checkout))))
        report['checkout_top'] = {path: size for size, path in sorted(rows, reverse=True)[:15]}
    code, output = run_command(['xcrun', 'simctl', 'runtime', 'list', '-j'])
    try:
        images = json.loads(output) if not code else {}
        report['simulator-runtimes'] = sum(int(i.get('sizeBytes') or 0) for i in images.values()
                                           if isinstance(i, dict))
    except (ValueError, AttributeError):
        pass
    top = []
    for child in home.iterdir():
        if not child.is_symlink() and child.is_dir():
            top.append((du(child), child.name))
    report['home_top'] = {name: size for size, name in sorted(top, reverse=True)[:10]}
    # ~/git holds the other apps' checkouts, build folders and worktrees: list its largest
    # folders (read-only) so the owner gets exact sizes for what the no-delete guard keeps.
    git_root = home / 'git'
    if git_root.is_dir() and not git_root.is_symlink():
        code, output = run_command(['du', '-kx', '-d', '6', str(git_root)])
        rows = []
        for line in (output.splitlines() if not code or output else []):
            size, _, path = line.partition('\t')
            if path and path != str(git_root) and size.strip().isdigit():
                rows.append((int(size) * 1024, os.path.relpath(path, str(git_root))))
        report['git_top'] = {path: size for size, path in sorted(rows, reverse=True)[:40]}
    return report


def keep_dsyms(path: Path, checkout, out, build_dir=None) -> None:
    """Move the .dSYM bundles of a release folder or archive into the kept store before removal."""
    if checkout is None or not path.is_dir():
        return
    store = _build_folder(Path(checkout).resolve(), DSYM_STORE, build_dir)
    target = store / path.name.replace('/', '_')
    for dsym in sorted(path.rglob('*.dSYM')):
        if dsym.is_symlink() or not dsym.is_dir() or any(p.suffix == '.dSYM' for p in dsym.parents):
            continue
        destination = target / dsym.relative_to(path)
        if destination.exists():
            continue
        destination.parent.mkdir(parents=True, exist_ok=True)
        os.replace(dsym, destination)
        print(f'dev_cache_cleanup_kept_dsym path={destination}', file=out)
    if target.is_dir():
        os.utime(target)  # its age is the removal time, so keep-newest keeps the latest releases


def thin_snapshots(home, out, run_command=_command) -> int:
    """Ask macOS to drop local Time Machine snapshots until the target is free. Returns free bytes.

    Owner, 11 Dec 2026: deleted build output stayed on disk inside local snapshots (9.3 GB free
    after removing 23 GB), so a release failed on space. `tmutil thinlocalsnapshots` needs no
    admin rights and never touches backups on an external Time Machine disk.
    """
    argv = ['/usr/bin/tmutil', 'thinlocalsnapshots', '/', str(FREE_SPACE_THRESHOLD_BYTES), '4']
    code, _output = run_command(argv, timeout=600)
    free = free_bytes(home)
    print(f'dev_cache_cleanup_snapshots_thinned exit={code} free={_gb(free)}', file=out, flush=True)
    return free


def run(home=None, checkout=None, *, dry_run=False, force=False, out=sys.stdout, run_command=_command,
        temp_dir=None, data_root=None, build_dir=None) -> int:
    """Clean allowlisted caches when free space is low. Returns bytes freed (0 on skip/dry run)."""
    home = Path(home or Path.home())
    before = free_bytes(home)
    print(f'dev_cache_cleanup_free_before={_gb(before)}', file=out, flush=True)
    if before >= FREE_SPACE_THRESHOLD_BYTES and not force:
        print(f'dev_cache_cleanup=skipped (free space at least {_gb(FREE_SPACE_THRESHOLD_BYTES)})', file=out)
        return 0
    if not dry_run and thin_snapshots(home, out, run_command) >= FREE_SPACE_THRESHOLD_BYTES and not force:
        print('dev_cache_cleanup=skipped (enough free space after thinning snapshots)', file=out)
        return max(free_bytes(home) - before, 0)
    items, refused = plan(home, checkout, temp_dir, data_root=data_root, build_dir=build_dir)
    for name, path, why in refused:
        print(f'dev_cache_cleanup_refused rule={name} path={path} reason={why}', file=out)
    planned = 0
    for name, path, reason in items:
        size = size_bytes(path)
        planned += size
        print(f'dev_cache_cleanup_dry_run rule={name} size={_gb(size)} path={path} reason={reason}', file=out)
    print(f'dev_cache_cleanup_planned={_gb(planned)} items={len(items)}', file=out, flush=True)
    if dry_run:
        return 0
    sizes = {}
    for name, path, _reason in items:
        sizes[path] = size_bytes(path)
        # Re-check right before deleting: the tree may have changed since the plan.
        if path.is_symlink():
            print(f'dev_cache_cleanup_refused rule={name} path={path} reason=symlink refused', file=out)
            continue
        try:
            if name in PRESERVE_DSYMS:
                keep_dsyms(path, checkout, out, build_dir)
                sizes[path] = size_bytes(path)  # the log counts only what is really removed
            if path.is_dir():
                shutil.rmtree(path)
            elif path.exists():
                path.unlink()
        except OSError as exc:
            # A locked or permission-protected cache entry is reported, not retried or escalated;
            # the release continues and the archive pre-flight decides whether space suffices.
            print(f'dev_cache_cleanup_failed rule={name} path={path} error={type(exc).__name__}', file=out)
            continue
        print(f'dev_cache_cleanup_removed rule={name} bytes={sizes[path]} path={path}', file=out)
    if items and free_bytes(home) < FREE_SPACE_THRESHOLD_BYTES:
        thin_snapshots(home, out, run_command)  # what was just deleted may still sit in a snapshot
    after = free_bytes(home)
    print(f'dev_cache_cleanup_free_after={_gb(after)} freed={_gb(max(after - before, 0))}', file=out, flush=True)
    return max(after - before, 0)


if __name__ == '__main__':
    run(dry_run='--dry-run' in sys.argv, force='--force' in sys.argv)
