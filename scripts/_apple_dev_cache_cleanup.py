"""Allowlisted Apple/Xcode developer cache cleanup on the release Mac.

Owner policy (30 Nov 2026): well-known Apple/Xcode development caches and build
directories may always be cleared automatically; everything else on the Mac stays
protected and needs the owner's explicit command. This module is the only place that
list lives. It runs on the Mac inside the fixed TestFlight release helper
(_apple_release_remote.py), embedded by apple_no_delete_guard.release_command(), and
only when free space on the home volume is below FREE_SPACE_THRESHOLD_BYTES.

Rules:
- A candidate is always a direct child of one allowlisted root (or, for the
  per-checkout rules, a fixed path inside the verified OpenMates checkout). No other
  path is ever deleted; there is no wildcard beyond these roots.
- Every root and every ancestor up to the home folder must be a real directory, not a
  symlink. A symlinked candidate is refused, never followed. Candidates are resolved
  and must stay inside their resolved root.
- Simulator devices (CoreSimulator/Devices), the home folder itself, documents and
  original media are never candidates; `refuse_reason` names why a path is refused.
- The run prints a dry-run plan (each item, size, rule) first, then deletes, then
  reports free space before and after.

Stdlib only: the release helper executes this source with exec() on the Mac.
See docs/architecture/apple-no-delete-safety.md.
"""
from __future__ import annotations

import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import sys

FREE_SPACE_THRESHOLD_BYTES = 20 * 1000 ** 3
KEEP_NEWEST_ARCHIVES = 2
KEEP_NEWEST_DEVICE_SUPPORT = 2
OPENMATES_BUNDLE_PREFIX = 'org.openmates.'

# (rule name, root relative to the home folder, selection, one-line reason)
# Selections: 'children' = every direct child; 'versions' = children except the newest
# KEEP_NEWEST_DEVICE_SUPPORT by OS version; 'openmates_archives' = OpenMates .xcarchive
# bundles (two levels down) except the newest KEEP_NEWEST_ARCHIVES.
HOME_RULES = (
    ('derived-data', 'Library/Developer/Xcode/DerivedData', 'children',
     'Xcode build intermediates; Xcode and xcodebuild recreate them on the next build.'),
    ('xcode-archives', 'Library/Developer/Xcode/Archives', 'openmates_archives',
     'Old OpenMates (org.openmates.*) archives; the newest two stay, other apps\' archives are never touched.'),
    ('ios-device-support', 'Library/Developer/Xcode/iOS DeviceSupport', 'versions',
     'Symbol copies of old iOS versions; Xcode re-copies them from a connected device; newest two stay.'),
    ('watchos-device-support', 'Library/Developer/Xcode/watchOS DeviceSupport', 'versions',
     'Symbol copies of old watchOS versions; Xcode re-copies them from a paired watch; newest two stay.'),
    ('xcode-caches', 'Library/Caches/com.apple.dt.Xcode', 'children',
     'Xcode\'s own download and index caches; recreated on demand.'),
    ('swiftpm-caches', 'Library/Caches/org.swift.swiftpm', 'children',
     'SwiftPM package checkout and manifest caches; re-fetched on the next resolve.'),
    ('swiftpm-library-cache', 'Library/org.swift.swiftpm/cache', 'children',
     'SwiftPM cache only; its configuration, security fingerprints and collections stay.'),
    ('simulator-caches', 'Library/Developer/CoreSimulator/Caches', 'children',
     'Simulator dyld and runtime caches; simulator devices (CoreSimulator/Devices) are never touched.'),
    ('npm-cache', '.npm/_cacache', 'children',
     'npm download cache; npm re-downloads on install.'),
    ('pnpm-cache', 'Library/Caches/pnpm', 'children',
     'pnpm metadata cache; re-downloaded on install.'),
    ('pnpm-store', 'Library/pnpm/store', 'children',
     'pnpm content store; the release helper reinstalls the UI dependencies from the lockfile right after.'),
    # Owner, 1 Dec 2026: rebuildable data is always cleared on low disk. These filled the Mac
    # mid-release (14 GB free -> 2.9 GB) while the earlier rules found only 0.3 GB.
    ('media-analysis-cache', 'Library/Containers/com.apple.mediaanalysisd/Data/Library/Caches', 'children',
     'macOS media-analysis cache; macOS rebuilds it in the background.'),
    ('codex-runtimes', '.cache/codex-runtimes', 'children',
     'Codex runtime downloads; Codex re-downloads them (skipped while a Codex process runs).'),
    ('codex-caches', 'Library/Caches/Codex', 'children',
     'Codex app cache; recreated on demand (skipped while a Codex process runs).'),
    ('playwright-browsers', 'Library/Caches/ms-playwright', 'children',
     'Playwright browser downloads; re-downloaded by the next Playwright install.'),
    ('homebrew-cache', 'Library/Caches/Homebrew', 'children',
     'Homebrew download cache; installed formulae stay, brew re-downloads on demand.'),
)

# Rules skipped entirely while a matching process runs (`pgrep -i <pattern>`).
SKIP_WHILE_RUNNING = {'codex-runtimes': 'codex', 'codex-caches': 'codex'}

# Inside the verified OpenMates checkout only (root from policy.verify_checkout).
CARGO_TARGET_DEPTH = 3
RELEASE_TMP = 'build/testflight-tmp'
RELEASE_TMP_PREFIXES = ('openmates-testflight-', 'openmates-release-preflight-')
CHECKOUT_REASONS = {
    'cargo-target': 'Cargo build output (target/ with CACHEDIR.TAG next to a Cargo.toml); cargo rebuilds it.',
    'release-tmp': 'Old archive/export folders our TestFlight scripts create; the newest two stay.',
}
NEVER = ('Library/Developer/CoreSimulator/Devices',)


class CleanupRefused(ValueError):
    pass


def _real_dir(path: Path, home: Path) -> Path:
    """Refuse a root that is missing, a symlink, or has a symlinked ancestor below home."""
    current = path
    while True:
        if current.is_symlink():
            raise CleanupRefused(f'symlinked root or ancestor refused: {current}')
        if current == home or current == current.parent:
            break
        current = current.parent
    if not path.is_dir():
        raise CleanupRefused(f'root missing: {path}')
    return path.resolve(strict=True)


def refuse_reason(path, home=None) -> str:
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
            root = _real_dir(home / rel, home)
        except CleanupRefused:
            continue
        if _selection == 'openmates_archives':
            if (resolved.parent.parent == root and resolved.suffix == '.xcarchive'
                    and _bundle_id(resolved).startswith(OPENMATES_BUNDLE_PREFIX)):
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
    if selection == 'openmates_archives':
        archives = []
        for day in children:
            if day.is_symlink() or not day.is_dir():
                continue
            for item in day.iterdir():
                if (item.suffix == '.xcarchive' and not item.is_symlink() and item.is_dir()
                        and _bundle_id(item).startswith(OPENMATES_BUNDLE_PREFIX)):
                    archives.append(item)
        archives.sort(key=lambda p: (p.stat().st_mtime, p.name))
        return archives[:-KEEP_NEWEST_ARCHIVES] if len(archives) > KEEP_NEWEST_ARCHIVES else []
    raise CleanupRefused(f'unknown selection {selection!r}')


def _checkout_candidates(checkout: Path):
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
    tmp = checkout / RELEASE_TMP
    if tmp.is_dir() and not tmp.is_symlink():
        runs = sorted((c for c in tmp.iterdir() if c.is_dir() and not c.is_symlink()
                       and c.name.startswith(RELEASE_TMP_PREFIXES)),
                      key=lambda p: (p.stat().st_mtime, p.name))
        found += [('release-tmp', run) for run in runs[:-KEEP_NEWEST_ARCHIVES]]
    return sorted(found, key=lambda pair: str(pair[1]))


def plan(home=None, checkout=None):
    """Dry run: list of (rule, path, reason). Refused entries are reported, never returned."""
    home = Path(home or Path.home())
    items, refused = [], []
    running = {}
    for name, rel, selection, reason in HOME_RULES:
        try:
            root = _real_dir(home / rel, home)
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
            why = refuse_reason(candidate, home)
            if why:
                refused.append((name, candidate, why))
                continue
            items.append((name, candidate, reason))
    if checkout is not None:
        real_checkout = Path(checkout).resolve(strict=True)
        for name, candidate in _checkout_candidates(real_checkout):
            if not candidate.resolve().is_relative_to(real_checkout) or candidate.resolve() == real_checkout:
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


def run(home=None, checkout=None, *, dry_run=False, force=False, out=sys.stdout) -> int:
    """Clean allowlisted caches when free space is low. Returns bytes freed (0 on skip/dry run)."""
    home = Path(home or Path.home())
    before = free_bytes(home)
    print(f'dev_cache_cleanup_free_before={_gb(before)}', file=out, flush=True)
    if before >= FREE_SPACE_THRESHOLD_BYTES and not force:
        print(f'dev_cache_cleanup=skipped (free space at least {_gb(FREE_SPACE_THRESHOLD_BYTES)})', file=out)
        return 0
    items, refused = plan(home, checkout)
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
    for name, path, _reason in items:
        # Re-check right before deleting: the tree may have changed since the plan.
        if path.is_symlink():
            print(f'dev_cache_cleanup_refused rule={name} path={path} reason=symlink refused', file=out)
            continue
        try:
            if path.is_dir():
                shutil.rmtree(path)
            elif path.exists():
                path.unlink()
        except OSError as exc:
            # A locked or permission-protected cache entry is reported, not retried or escalated;
            # the release continues and the archive pre-flight decides whether space suffices.
            print(f'dev_cache_cleanup_failed rule={name} path={path} error={type(exc).__name__}', file=out)
            continue
        print(f'dev_cache_cleanup_removed rule={name} path={path}', file=out)
    after = free_bytes(home)
    print(f'dev_cache_cleanup_free_after={_gb(after)} freed={_gb(max(after - before, 0))}', file=out, flush=True)
    return max(after - before, 0)


if __name__ == '__main__':
    run(dry_run='--dry-run' in sys.argv, force='--force' in sys.argv)
