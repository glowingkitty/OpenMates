#!/usr/bin/env python3
"""Fixed TestFlight release helper run on the Mac through apple_no_delete_guard.release_command().

Receives one typed JSON request on stdin. It verifies the OpenMates checkout with the
repository policy before any Git call, then syncs it to the requested commit with argv-only
Git calls (reset --hard and clean -fd, never -x) and runs the embedded release scripts.
Before archiving, when the home volume has less than 20 GB free, it clears only the
allowlisted Apple/Xcode developer caches (_apple_dev_cache_cleanup.py, owner policy
30 Nov 2026), logging a dry-run plan and free space before and after.
Exit 77 with {"status": "scope_stop"} means the checkout verification failed.

A maintenance request ({"mode": "maintenance", "repo", "target_free_gib"}, sent by the
scheduled Mac maintenance of scripts/mac_testflight_queue.py, TASK-6543) runs only the
allowlisted cleanup (forced, toward the target) and prints what uses the disk; it never
touches Git. Exit 3 means even the cleanup left less than the release minimum free.
"""
from __future__ import annotations

import base64
import binascii
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
import types

POLICY_CODE = None
CLEANUP_CODE = None
VOLUME_CODE = None
GUARD_CODE = None
SCRIPTS = None
if POLICY_CODE is None:
    import _apple_repository_policy as policy
else:
    policy = types.ModuleType('_apple_repository_policy')
    exec(POLICY_CODE, policy.__dict__)
if CLEANUP_CODE is None:
    import _apple_dev_cache_cleanup as cleanup
else:
    cleanup = types.ModuleType('_apple_dev_cache_cleanup')
    exec(CLEANUP_CODE, cleanup.__dict__)
if VOLUME_CODE is None:
    import _apple_data_volume as volume
else:
    volume = types.ModuleType('_apple_data_volume')
    exec(VOLUME_CODE, volume.__dict__)
if GUARD_CODE is None:
    import _mac_build_data_guard as guard
else:
    guard = types.ModuleType('_mac_build_data_guard')
    exec(GUARD_CODE, guard.__dict__)

MAX_REQUEST = 16 * 1024
KEYS = {'repo', 'branch', 'commit', 'internal_only', 'whats_new_b64', 'whats_new_locale',
        'api_key_path', 'api_key_id', 'api_issuer_id'}
DEVELOPER_DIR = '/Applications/Xcode.app/Contents/Developer'
BUNDLE_ID = 'org.openmates.app'
RELEASE_PLATFORMS = {'IOS', 'MAC_OS'}
PROCESSING_TIMEOUT_SECONDS = 20 * 60
BUILD_LIST_ENTRY = re.compile(
    r'^build=\S+ appVersion=(\S+) buildNumber=(\d+) '
    r'processingState=(\S+) uploadedDate=\S+ platform=(\S+) train=\S+$'
)


class RequestError(ValueError):
    pass


def fullmatch(pattern, value, label):
    if not isinstance(value, str) or not re.fullmatch(pattern, value):
        raise RequestError(f'invalid {label}')
    return value


MAINTENANCE_KEYS = {'mode', 'repo', 'target_free_gib'}
BELOW_MINIMUM_EXIT = 3


def validate(raw):
    if len(raw) > MAX_REQUEST:
        raise RequestError('request too large')
    request = json.loads(raw)
    if isinstance(request, dict) and request.get('mode') == 'maintenance':
        if set(request) != MAINTENANCE_KEYS or not isinstance(request['repo'], str):
            raise RequestError('exact maintenance keys required')
        target = request['target_free_gib']
        if not isinstance(target, int) or isinstance(target, bool) or not 10 <= target <= 200:
            raise RequestError('invalid target_free_gib')
        return request
    if not isinstance(request, dict) or set(request) != KEYS:
        raise RequestError('exact request keys required')
    if not isinstance(request['repo'], str) or not isinstance(request['internal_only'], bool):
        raise RequestError('invalid repo or internal_only')
    fullmatch(r'[A-Za-z0-9._/-]+', request['branch'], 'branch')
    fullmatch(r'[0-9a-f]{40}', request['commit'], 'commit')
    fullmatch(r'[A-Za-z-]{2,10}', request['whats_new_locale'], 'locale')
    fullmatch(r'[A-Za-z0-9-]{1,64}', request['api_key_id'], 'api_key_id')
    fullmatch(r'[A-Za-z0-9-]{1,64}', request['api_issuer_id'], 'api_issuer_id')
    key_path = request['api_key_path']
    if not isinstance(key_path, str) or '..' in Path(key_path).parts or not any(
            key_path.startswith(str(Path.home() / d) + '/') for d in ('.appstoreconnect', 'private_keys')):
        raise RequestError('invalid api_key_path')
    try:
        notes = base64.b64decode(request['whats_new_b64'], validate=True).decode('utf-8')
    except (binascii.Error, UnicodeDecodeError, TypeError) as exc:
        raise RequestError('invalid whats_new') from exc
    if len([line for line in notes.splitlines() if line.strip()]) < 5:
        raise RequestError('whats_new needs at least 5 non-empty lines')
    return request


def git(root, *args, capture=False):
    result = subprocess.run(['git', *args], cwd=root, check=False, text=True,
                            stdout=subprocess.PIPE if capture else None)
    if result.returncode:
        raise RequestError('git ' + args[0] + f' failed ({result.returncode})')
    return result.stdout.strip() if capture else ''


def sync(root, branch, commit):
    git(root, 'fetch', 'origin', branch)
    git(root, 'reset', '--hard')
    git(root, 'clean', '-fd')
    git(root, 'merge-base', '--is-ancestor', commit, 'origin/' + branch)
    git(root, 'checkout', '--detach', commit)
    if git(root, 'rev-parse', 'HEAD', capture=True) != commit:
        raise RequestError('checkout did not land on the requested commit')


def run_script(root, env, name, *args, stdin=None, capture=False):
    result = subprocess.run([sys.executable, '-c', SCRIPTS[name], *args], cwd=root, env=env, check=False,
                            input=stdin, text=True, stdout=subprocess.PIPE if capture else None)
    if result.returncode:
        raise RequestError(f'{name} failed ({result.returncode})')
    return result.stdout


PNPM_INSTALL = ['pnpm', 'install', '--frozen-lockfile', '--ignore-scripts', '--filter', '@repo/ui...']
PNPM_VERSION = '10.23.0'  # root package.json packageManager
PNPM_HOME_CANDIDATES = ('Library/pnpm/pnpm', '.local/share/pnpm/pnpm')
PNPM_SYSTEM_CANDIDATES = ('/opt/homebrew/bin/pnpm', '/usr/local/bin/pnpm')


def pnpm_version(root):
    """Exact pnpm version from the checkout's package.json packageManager field."""
    try:
        field = json.loads((Path(root) / 'package.json').read_text()).get('packageManager', '')
    except (OSError, ValueError):
        field = ''
    match = re.fullmatch(r'pnpm@(\d+\.\d+\.\d+)(\+.*)?', field if isinstance(field, str) else '')
    return match.group(1) if match else PNPM_VERSION


def run_setup(argv, env):
    result = subprocess.run(argv, env=env, check=False, text=True,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    if result.returncode:
        print(result.stdout[-2000:], flush=True)
        raise RequestError(f'{Path(argv[0]).name} {argv[1]} failed ({result.returncode})')


def pnpm_command(env, home=None, root=None):
    """Locate pnpm, installing it through corepack when it is missing (owner, 1 Dec 2026).

    The bash login PATH misses PNPM_HOME, which macOS sets up in ~/.zshrc, so the usual
    install places are checked too. Without any pnpm, corepack enables a pnpm shim in
    ~/.local/bin (user-writable, no sudo) and prepares the repo's exact version.
    """
    found = shutil.which('pnpm', path=env.get('PATH'))
    if found:
        return [found]
    home = Path(home or Path.home())
    for candidate in [*(str(home / rel) for rel in PNPM_HOME_CANDIDATES), *PNPM_SYSTEM_CANDIDATES]:
        if os.access(candidate, os.X_OK):
            return [candidate]
    version = pnpm_version(root) if root is not None else PNPM_VERSION
    corepack = shutil.which('corepack', path=env.get('PATH'))
    if corepack:
        shims = home / '.local' / 'bin'
        shims.mkdir(parents=True, exist_ok=True)
        run_setup([corepack, 'enable', '--install-directory', str(shims), 'pnpm'], env)
        run_setup([corepack, 'prepare', 'pnpm@' + version, '--activate'], env)
        print(f'web_dependencies_pnpm_installed=corepack:{version}', flush=True)
        shim = shims / 'pnpm'
        return [str(shim)] if os.access(shim, os.X_OK) else [corepack, 'pnpm@' + version]
    npm = shutil.which('npm', path=env.get('PATH'))
    if npm:
        return [npm, 'exec', '--yes', 'pnpm@' + version, '--']
    raise RequestError('pnpm, corepack and npm are missing from the release PATH')


def install_web_dependencies(root, env):
    """Restore the UI package's dependencies from the lockfile before the translation build.

    The dev-cache cleanup may clear the pnpm store, and the checkout sync keeps ignored
    node_modules as they are, so the checkout can hold an incomplete install. Lockfile
    versions only, no lifecycle scripts (the release scripts build translations themselves).
    """
    command = pnpm_command(env, root=root) + PNPM_INSTALL[1:]
    print('web_dependencies_pnpm=' + Path(command[0]).name, flush=True)
    result = subprocess.run(command, cwd=root, env=env, check=False, text=True,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    if result.returncode:
        print(result.stdout[-4000:], flush=True)
        raise RequestError(f'pnpm install failed ({result.returncode})')
    print('web_dependencies=installed', flush=True)


def wait_for_processing(root, env, number):
    deadline = time.monotonic() + PROCESSING_TIMEOUT_SECONDS
    while True:
        listing = run_script(root, env, 'APP_STORE_BUILDS_SCRIPT', BUNDLE_ID,
                             '50', '0', 'en-US', '0', capture=True)
        states = {}
        for line in listing.splitlines():
            match = BUILD_LIST_ENTRY.fullmatch(line)
            if match:
                version, build, state, platform = match.groups()
                if build == number and platform in RELEASE_PLATFORMS:
                    states[platform] = (version, state)
        for platform, (version, state) in sorted(states.items()):
            if state in {'INVALID', 'FAILED'}:
                raise RequestError(f'App Store Connect rejected {platform} {version} ({number}): {state}')
        if states.keys() == RELEASE_PLATFORMS and all(state == 'VALID' for _, state in states.values()):
            for platform, (version, state) in sorted(states.items()):
                print(f'testflight_processing={platform} version={version} build={number} state={state}', flush=True)
            return
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise RequestError(f'Build {number} uploaded for iOS and macOS; processing is still unverified')
        time.sleep(min(30, remaining))


def clean_scope(root):
    """Where the cleanup finds build output: the SSD data root when configured, else the checkout."""
    return {'data_root': policy.data_root(), 'build_dir': policy.build_output_dir(root)}


def release(root, request):
    # Allowlisted caches only; refused paths are logged, never deleted (owner policy, 30 Nov 2026).
    cleanup.run(checkout=root, **clean_scope(root))
    tmp = policy.build_output_dir(root) / 'testflight-tmp'
    tmp.mkdir(parents=True, exist_ok=True)
    # The old shell-string release ran under a bash login shell; keep that PATH (npm, Homebrew
    # openssl) without admitting any shell string: the login shell only prints PATH.
    login_path = subprocess.run(['/bin/bash', '-l', '-c', 'printf %s "$PATH"'], check=False, text=True,
                                stdout=subprocess.PIPE).stdout.strip()
    env = {**os.environ, 'TMPDIR': str(tmp), 'DEVELOPER_DIR': DEVELOPER_DIR,
           'PATH': login_path or os.environ.get('PATH', '/usr/bin:/bin:/usr/sbin:/sbin'),
           'APP_STORE_CONNECT_API_KEY_PATH': request['api_key_path'],
           'APP_STORE_CONNECT_API_KEY_ID': request['api_key_id'],
           'APP_STORE_CONNECT_API_ISSUER_ID': request['api_issuer_id']}
    install_web_dependencies(root, env)
    builds = run_script(root, env, 'APP_STORE_BUILDS_SCRIPT', BUNDLE_ID, '50', '0', 'en-US', '1', capture=True)
    number = run_script(root, env, 'NEXT_UNIFIED_BUILD_NUMBER_SCRIPT', stdin=builds, capture=True).strip()
    if not number:
        raise RequestError('no unified build number')
    env['OPENMATES_UNIFIED_BUILD_NUMBER'] = number
    print(f'unified_build_number={number}', flush=True)
    for index, platform in enumerate(('ios', 'macos')):
        if index:
            # The previous platform's archive, export and DerivedData filled the disk
            # (request 866b5cee: "No space left on device" in the macOS preflight).
            cleanup.run(checkout=root, **clean_scope(root))
        before = {child.name for child in tmp.iterdir()}
        run_script(root, env, 'RELEASE_ARCHIVE_PREFLIGHT_SCRIPT', platform)
        run_script(root, env, 'TESTFLIGHT_IOS_SCRIPT', '1' if request['internal_only'] else '0', platform,
                   request['whats_new_b64'], request['whats_new_locale'], 'defer-notes')
        clear_platform_work(tmp, before)
    wait_for_processing(root, env, number)
    for platform in ('ios', 'macos'):
        run_script(root, env, 'TESTFLIGHT_IOS_SCRIPT', '0', platform,
                   request['whats_new_b64'], request['whats_new_locale'], 'notes-only')


RUN_WORK_PREFIXES = ('openmates-testflight-', 'openmates-release-preflight-')


def clear_platform_work(tmp, before):
    """Delete the work folders this platform's scripts created in the release TMPDIR.

    Only real directories directly inside tmp, absent before the platform started and
    named by the release scripts' mkdtemp prefixes; symlinks are never followed.
    """
    tmp = Path(tmp)
    for child in sorted(tmp.iterdir()):
        if (child.name in before or child.is_symlink() or not child.is_dir()
                or not child.name.startswith(RUN_WORK_PREFIXES) or child.parent != tmp):
            continue
        shutil.rmtree(child)
        print('release_work_cleared=' + child.name, flush=True)


def maintenance(root, target_gib):
    """Scheduled Mac maintenance: usage report, allowlisted cleanup toward the target, report."""
    before = cleanup.free_bytes()
    if cleanup.POLICY.get('build_data_guard'):
        # No build data on the internal disk (owner, 19 Dec 2026, TASK-8594): install the launchd
        # guard, then run one pass now (Xcode data and every project's build folders move to the
        # SSD; this helper already holds the shared Xcode lock). Idempotent.
        if GUARD_CODE is not None:
            try:
                guard.install(GUARD_CODE, policy=cleanup.POLICY)
            except (OSError, subprocess.SubprocessError) as exc:
                print('build_data_guard_install_failed=' + json.dumps(str(exc)), flush=True)
        status = guard.enforce(policy=cleanup.POLICY, lock_held=True)
        print('build_data_guard=' + json.dumps(status, sort_keys=True), flush=True)
    elif cleanup.POLICY.get('data_volume'):
        try:
            print('data_volume=' + json.dumps(volume.relocate(cleanup.POLICY['data_volume']), sort_keys=True),
                  flush=True)
        except (volume.VolumeError, OSError, subprocess.SubprocessError) as exc:
            print('data_volume_failed=' + json.dumps(str(exc)), flush=True)
    usage = cleanup.usage_report(checkout=root)
    print('mac_usage_before=' + json.dumps(usage, sort_keys=True), flush=True)
    target = target_gib * 1024 ** 3
    if before < target:
        saved = cleanup.FREE_SPACE_THRESHOLD_BYTES
        cleanup.FREE_SPACE_THRESHOLD_BYTES = target
        try:
            cleanup.run(checkout=root, force=True, **clean_scope(root))
        finally:
            cleanup.FREE_SPACE_THRESHOLD_BYTES = saved
    after = cleanup.free_bytes()
    status = ('ok' if after >= target else 'below_target' if after >= cleanup.MINIMUM_FREE_BYTES
              else 'below_minimum')
    summary = {'status': status, 'mode': 'maintenance', 'free_before': before, 'free_after': after,
               'target': target}
    if status != 'ok':
        summary['usage'] = cleanup.usage_report(checkout=root)
    print(json.dumps(summary, sort_keys=True), flush=True)
    return BELOW_MINIMUM_EXIT if status == 'below_minimum' else 0


def main():
    try:
        request = validate(sys.stdin.read(MAX_REQUEST + 1))
    except (ValueError, OSError) as exc:
        print(json.dumps({'status': 'invalid_request', 'detail': str(exc)}))
        return 2
    try:
        root = policy.verify_checkout(request['repo'], 'OpenMates')
        if root.name != 'OpenMates':
            raise policy.ScopeError('unexpected checkout name')
    except policy.ScopeError:
        print(json.dumps({'status': 'scope_stop'}))
        return 77
    try:
        policy.build_output_dir(root)
    except policy.DataRootError as exc:
        print(json.dumps({'status': 'failed', 'detail': str(exc)}))
        return 1
    if request.get('mode') == 'maintenance':
        return maintenance(root, request['target_free_gib'])
    try:
        sync(root, request['branch'], request['commit'])
        release(root, request)
    except RequestError as exc:
        print(json.dumps({'status': 'failed', 'detail': str(exc)}))
        return 1
    shipped_commit = request['commit']  # validated 40-hex Git id, not a secret
    print(json.dumps({'status': 'ok', 'commit': shipped_commit}))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
