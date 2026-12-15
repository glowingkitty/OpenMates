"""Local regression proof for the Mac no-delete transport boundary.

No test connects to a Mac or deletes a remote fixture. Injected runners record
whether dispatch occurred; temporary local state proves interruption persistence.
Human provenance is intentionally unavailable: role=user, CLI flags, matching
text and coordinator messages must never release the stop.
"""
# contract-test-file: tooling

import importlib
import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from test_apple_remote_native_debugging import load_apple_remote


@pytest.fixture
def guard(tmp_path, monkeypatch):
    module = importlib.import_module('apple_no_delete_guard')
    monkeypatch.setattr(module, 'STATE_PATH', tmp_path / 'stops.sqlite3')
    monkeypatch.setenv('CODEX_THREAD_ID', 'test-thread')
    monkeypatch.setenv('CODEX_SESSION_ID', 'test-thread')
    return module


@pytest.mark.parametrize('command', [
    'rm -f /tmp/example', 'rmdir /tmp/example', 'find /tmp -delete',
    "python3 -c 'import os; os.unlink(\"/tmp/example\")'",
    "python3 -c 'import shutil; shutil.rmtree(\"/tmp/example\")'",
    "python3 -c 'exec(bytes.fromhex(\"70617373\"))'",
    'bash -lc true', 'sh -c "$COMMAND"', 'env python3 helper.py',
    'rsync --delete src/ dest/', 'rsync src/ dest/', 'git reset --hard',
    'git clean -fd', 'git checkout dev', 'git pull', 'git gc',
    'mv a b', 'cp a b', 'install a b', 'truncate -s 0 a',
    'npm ci', 'npm uninstall example', 'brew cleanup', 'pip uninstall example',
    'xcrun simctl uninstall booted example', 'xcodebuild build',
    'node browser-profile-teardown.js', 'osascript -e "tell app \\\"Finder\\\" to delete every file"',
    'true; rm a', 'true\nrm a', '$(rm a)', '/usr/bin/uname -s; true',
])
def test_unsafe_remote_command_never_dispatches(guard, command):
    remote = load_apple_remote()
    calls = []
    with pytest.raises((guard.MacDeletionStop, guard.UnsupportedRemoteOperation)):
        remote.run_remote(remote.RemoteConfig('example', '/repo', 'test'), command,
                          runner=lambda argv: calls.append(argv), allow_destructive=True)
    assert calls == []
    assert bool(guard.active_stop()) == guard.explicit_deletion(command)


def test_restart_and_alternate_safe_dispatch_stay_blocked(guard):
    remote = load_apple_remote()
    config = remote.RemoteConfig('example', '/repo', 'test')
    with pytest.raises(guard.MacDeletionStop):
        remote.ssh_command(config, 'rm example')
    record = guard.active_stop()
    # A new guard object/process reads the same durable record.
    assert guard.StopStore(guard.STATE_PATH).active(guard.task_identity()) == record
    for alternate in (lambda: remote.ssh_command(config, 'true'),
                      lambda: remote.scp_command(config, '/tmp/a', Path('/tmp/a')),
                      lambda: remote.scp_upload_command(config, Path('/tmp/a'), '/tmp/a')):
        with pytest.raises(guard.MacDeletionStop):
            alternate()
    assert guard.active_stop() == record


@pytest.mark.parametrize('confirmation', [
    {}, {'confirmed': True}, {'role': 'user', 'text': 'I ran the deletion myself'},
    {'role': 'user', 'text': 'I did not want the deletion'},
    {'role': 'user', 'source': 'turn/start', 'text': 'I ran it myself'},
    {'role': 'user', 'source': 'human_keyboard', 'text': 'I ran it myself'},
    {'source': 'coordinator'}, {'source': 'automatic_resume'}, {'timeout': True},
])
def test_untrusted_confirmation_cannot_resume(guard, confirmation, monkeypatch, capsys):
    with pytest.raises(guard.MacDeletionStop):
        guard.require_safe_command('rm example')
    before = guard.active_stop()
    import io
    import json
    monkeypatch.setattr(sys, 'argv', ['apple_no_delete_guard.py', 'hook'])
    monkeypatch.setattr(sys, 'stdin', io.StringIO(json.dumps(confirmation)))
    assert guard.main() == guard.STOP_EXIT_CODE
    assert json.loads(capsys.readouterr().out)['continue'] is False
    assert guard.active_stop() == before


@pytest.mark.parametrize('command', ['true', '/usr/bin/true', '/usr/bin/uname -s', '/bin/df -h'])
def test_fixed_diagnostics_dispatch_without_stop(guard, command):
    remote = load_apple_remote()
    calls = []
    def runner(argv):
        calls.append(argv)
        return subprocess.CompletedProcess(argv, 0, 'ok', '')
    assert remote.run_remote(remote.RemoteConfig('example', '/repo', 'test'), command, runner=runner) == 0
    assert len(calls) == 1
    assert guard.active_stop() is None


def test_preflight_blocks_helper_before_config_credentials_or_dispatch(guard, monkeypatch, capsys):
    remote = load_apple_remote()
    calls = []
    monkeypatch.setattr(remote, 'load_local_config', lambda: calls.append('config'))
    assert remote.main(['build-ios']) == 2
    assert 'apple_ci_queue.py request openmates' in capsys.readouterr().err
    assert calls == []


def test_missing_identity_and_corrupt_state_fail_closed(guard, monkeypatch):
    monkeypatch.delenv('CODEX_THREAD_ID')
    monkeypatch.delenv('CODEX_SESSION_ID')
    with pytest.raises(guard.MacDeletionStop):
        guard.require_safe_command('true')
    monkeypatch.setenv('CODEX_THREAD_ID', 'test-thread')
    guard.STATE_PATH.write_bytes(b'corrupt state')
    with pytest.raises(guard.MacDeletionStop):
        guard.require_safe_command('true')


@pytest.mark.parametrize('event', ['PreToolUse', 'PostToolUse', 'Stop', 'SessionStart'])
def test_hook_stops_even_for_read_tools_and_automatic_resume(guard, monkeypatch, capsys, event):
    import io
    import json
    with pytest.raises(guard.MacDeletionStop):
        guard.require_safe_command('rm example')
    before = guard.active_stop()
    monkeypatch.setattr(sys, 'argv', ['apple_no_delete_guard.py', 'hook'])
    monkeypatch.setattr(sys, 'stdin', io.StringIO(json.dumps({
        'hook_event_name': event, 'tool_name': 'read', 'role': 'user',
        'text': 'I did not want deletion', 'confirmed': True,
    })))
    assert guard.main() == guard.STOP_EXIT_CODE
    result = json.loads(capsys.readouterr().out)
    assert result['continue'] is False
    assert 'Do not try another command' in result['stopReason']
    assert guard.active_stop() == before


def test_new_process_and_second_attempt_preserve_original_stop(guard):
    import json
    with pytest.raises(guard.MacDeletionStop):
        guard.require_safe_command('rm first-example')
    record = guard.active_stop()
    # Inject only a temporary LOCAL test database, without a production env bypass.
    code = ('import sys; from pathlib import Path; '
            'sys.path.insert(0, sys.argv[1]); import apple_no_delete_guard as g; '
            'g.STATE_PATH=Path(sys.argv[2]); '
            'g.require_safe_command("rm second-example")')
    result = subprocess.run([sys.executable, '-c', code, str(Path(__file__).resolve().parents[1]),
                             str(guard.STATE_PATH)], capture_output=True, text=True)
    assert result.returncode == guard.STOP_EXIT_CODE
    assert guard.active_stop() == record
    assert record['requested_command'] == 'rm first-example'
    assert json.loads(json.dumps(record)) == record


@pytest.mark.parametrize('bad_record', ['[]', '{}', 'null', 'false', '"confirmed"'])
def test_malformed_record_cannot_implicitly_clear_gate(guard, bad_record):
    with guard.StopStore(guard.STATE_PATH).connect() as connection:
        connection.execute('INSERT INTO stops VALUES (?, ?)', (guard.task_identity(), bad_record))
    with pytest.raises(guard.MacDeletionStop):
        guard.require_safe_command('true')


def test_destructive_cli_flag_cannot_reach_config_or_transport(guard, monkeypatch):
    remote = load_apple_remote()
    monkeypatch.setattr(remote, 'load_local_config', lambda: pytest.fail('must stop before config'))
    with pytest.raises(guard.MacDeletionStop):
        remote.main(['--allow-destructive', 'run', '--', 'rm', 'example'])


def test_all_registered_helpers_have_explicit_fail_closed_classification(guard):
    import argparse
    remote = load_apple_remote()
    action = next(a for a in remote.build_parser()._actions if isinstance(a, argparse._SubParsersAction))
    for name in action.choices:
        if name in {'status', 'run', 'finalize-proof', 'remotion-op'}:
            continue
        # Each independently selected helper is rejected, including future ones.
        with pytest.raises((guard.MacDeletionStop, guard.UnsupportedRemoteOperation)):
            guard.require_safe_operation(name)


@pytest.mark.parametrize('argv', [
    ['ssh', 'example', 'rm example'],
    ['ssh', '-o', 'ProxyCommand=rm example', 'example', 'true'],
    ['scp', 'example', 'host:example'], ['rsync', 'a/', 'host:a/'],
])
def test_direct_default_runner_transport_cannot_bypass_policy(guard, monkeypatch, argv):
    remote = load_apple_remote()
    monkeypatch.setattr(remote.subprocess, 'run', lambda *a, **kw: pytest.fail('must not dispatch'))
    with pytest.raises((guard.MacDeletionStop, guard.UnsupportedRemoteOperation)):
        remote.default_runner(argv)


def test_ssh_target_cannot_inject_proxy_command(guard):
    remote = load_apple_remote()
    with pytest.raises((guard.MacDeletionStop, guard.UnsupportedRemoteOperation)):
        remote.ssh_command(remote.RemoteConfig('-oProxyCommand=example', '/repo', 'test'), 'true')


# --- Fixed TestFlight release helper (release_command / _apple_release_remote) ---

def _release_request(repo, commit='a' * 40):
    import base64
    notes = '\n'.join(f'line {i}' for i in range(5))
    return {'repo': str(repo), 'branch': 'dev', 'commit': commit, 'internal_only': True,
            'whats_new_b64': base64.b64encode(notes.encode()).decode(), 'whats_new_locale': 'en-US',
            'api_key_path': str(Path.home() / '.appstoreconnect/key.p8'),
            'api_key_id': 'KEY123', 'api_issuer_id': 'ISSUER-1'}


def _load_release_helper():
    return importlib.import_module('_apple_release_remote')


@pytest.mark.parametrize('worker', [True, False])
def test_sync_repo_still_latches_inside_and_outside_worker(guard, monkeypatch, worker):
    if worker:
        monkeypatch.setenv('MAC_TESTFLIGHT_QUEUE_WORKER', '1')
    with pytest.raises(guard.MacDeletionStop):
        guard.require_safe_operation('sync-repo')
    with pytest.raises(guard.MacDeletionStop):
        guard.require_safe_operation('status')  # latched: later operations stay stopped


def test_deploy_latest_testflight_admitted_only_in_queue_worker(guard, monkeypatch):
    monkeypatch.delenv('MAC_TESTFLIGHT_QUEUE_WORKER', raising=False)
    with pytest.raises(guard.UnsupportedRemoteOperation):
        guard.require_safe_operation('deploy-latest-testflight')
    guard.require_unlatched()  # refused, but no durable stop
    monkeypatch.setenv('MAC_TESTFLIGHT_QUEUE_WORKER', '1')
    guard.require_safe_operation('deploy-latest-testflight')


def test_release_command_admitted_exactly_and_tampering_refused(guard):
    command = guard.release_command()
    import shlex
    assert tuple(shlex.split(command)[:5]) == guard.MAC_XCODE_LOCK
    assert tuple(shlex.split(guard.physical_device_command())[:5]) == guard.MAC_XCODE_LOCK
    guard.require_safe_command(command)
    with pytest.raises((guard.MacDeletionStop, guard.UnsupportedRemoteOperation)):
        guard.require_safe_command(command.replace('main', 'maim', 1))


@pytest.mark.parametrize('failure', ['origin', 'symlink', 'bare'])
def test_release_helper_scope_failure_exits_77_before_any_git_call(failure, tmp_path, monkeypatch, capsys):
    import json
    import io
    helper = _load_release_helper()
    repo = tmp_path / 'OpenMates'
    (repo / '.git').mkdir(parents=True)
    origin = 'https://github.com/someone/else.git' if failure == 'origin' else 'https://github.com/glowingkitty/OpenMates.git'
    bare = 'true' if failure == 'bare' else 'false'
    (repo / '.git/config').write_text(f'[remote "origin"]\n\turl = {origin}\n[core]\n\tbare = {bare}\n')
    target = repo
    if failure == 'symlink':
        target = tmp_path / 'link'
        target.symlink_to(repo)
    calls = []
    monkeypatch.setattr(helper.subprocess, 'run', lambda *a, **k: calls.append(a))
    monkeypatch.setattr(helper.sys, 'stdin', io.StringIO(json.dumps(_release_request(target))))
    assert helper.main() == 77
    assert json.loads(capsys.readouterr().out) == {'status': 'scope_stop'}
    assert calls == []


def test_release_helper_valid_root_runs_exactly_six_git_calls_in_root(tmp_path, monkeypatch, capsys):
    import json
    import io
    import types
    helper = _load_release_helper()
    repo = tmp_path / 'OpenMates'
    (repo / '.git').mkdir(parents=True)
    (repo / '.git/config').write_text('[remote "origin"]\n\turl = https://github.com/glowingkitty/OpenMates.git\n')
    commit = 'b' * 40
    git_calls = []
    cleanups = []
    installs = []

    def fake_run(argv, **kwargs):
        if argv[0] == 'git':
            git_calls.append((argv, kwargs['cwd']))
            return types.SimpleNamespace(returncode=0, stdout=commit + '\n')
        if argv[0] != '/bin/bash':
            assert cleanups[:1] == [root], 'allowlisted cache cleanup runs before any release script'
        if argv[0] == 'pnpm':
            installs.append((argv, kwargs['cwd']))
        elif argv[0] != '/bin/bash':
            assert installs, 'UI dependencies are restored before any release script'
            if len(argv) > 3 and argv[3] == helper.BUNDLE_ID and argv[-1] == '0':
                assert len(platforms) == 2, 'processing is checked after both platform uploads'
                release_events.append('processed')
                return types.SimpleNamespace(returncode=0, stdout=(
                    'build=ios appVersion=0.36.0 buildNumber=7 processingState=VALID '
                    'uploadedDate=2026-12-04 platform=IOS train=0.36.0\n'
                    'build=mac appVersion=0.36.0 buildNumber=7 processingState=VALID '
                    'uploadedDate=2026-12-04 platform=MAC_OS train=0.36.0\n'
                ))
            if len(argv) > 3 and argv[3] in ('ios', 'macos'):
                platforms.append((argv[3], len(cleanups)))
                work = Path(kwargs['env']['TMPDIR']) / f'openmates-testflight-{argv[3]}{len(platforms)}'
                (work / 'DerivedData').mkdir(parents=True)
            if argv[-1] in ('defer-notes', 'notes-only'):
                release_events.append((argv[4], argv[-1]))
        return types.SimpleNamespace(returncode=0, stdout='7')

    platforms = []
    release_events = []
    root = repo.resolve()
    tmp = root / 'build/testflight-tmp'
    (tmp / 'openmates-testflight-older').mkdir(parents=True)
    outside = tmp_path / 'outside'
    outside.mkdir()
    (tmp / 'openmates-testflight-link').symlink_to(outside, target_is_directory=True)
    monkeypatch.setattr(helper.cleanup, 'run', lambda checkout, **_scope: cleanups.append(checkout))
    monkeypatch.setattr(helper, 'pnpm_command', lambda env, root=None: ['pnpm'])
    monkeypatch.setattr(helper.subprocess, 'run', fake_run)
    monkeypatch.setattr(helper, 'SCRIPTS', {k: 'pass' for k in (
        'APP_STORE_BUILDS_SCRIPT', 'NEXT_UNIFIED_BUILD_NUMBER_SCRIPT',
        'RELEASE_ARCHIVE_PREFLIGHT_SCRIPT', 'TESTFLIGHT_IOS_SCRIPT')})
    monkeypatch.setattr(helper.sys, 'stdin', io.StringIO(json.dumps(_release_request(repo, commit))))
    assert helper.main() == 0
    output = capsys.readouterr().out
    assert 'testflight_processing=IOS version=0.36.0 build=7 state=VALID' in output
    assert 'testflight_processing=MAC_OS version=0.36.0 build=7 state=VALID' in output
    assert [a[1:] for a, _ in git_calls] == [
        ['fetch', 'origin', 'dev'], ['reset', '--hard'], ['clean', '-fd'],
        ['merge-base', '--is-ancestor', commit, 'origin/dev'], ['checkout', '--detach', commit],
        ['rev-parse', 'HEAD']]
    assert all(cwd == root for _, cwd in git_calls)
    assert not any('-x' in a or '-fdx' in a for a, _ in git_calls)
    assert (root / 'build/testflight-tmp').is_dir()
    assert cleanups == [root, root], 'the cleanup runs again before macOS'
    assert platforms == [('ios', 1), ('macos', 2)], 'preflights: iOS after one cleanup, macOS after two'
    assert release_events == [
        ('ios', 'defer-notes'), ('macos', 'defer-notes'), 'processed',
        ('ios', 'notes-only'), ('macos', 'notes-only'),
    ]
    assert sorted(child.name for child in tmp.iterdir()) == [
        'openmates-testflight-link', 'openmates-testflight-older'], 'only this run\'s work folders are cleared'
    assert outside.is_dir()
    assert installs == [(helper.PNPM_INSTALL, root)]
    assert {'--frozen-lockfile', '--ignore-scripts'} <= set(helper.PNPM_INSTALL)


def test_release_helper_rejects_unexpected_request_keys():
    helper = _load_release_helper()
    request = _release_request('/x')
    request['extra'] = 1
    with pytest.raises(helper.RequestError):
        helper.validate(__import__('json').dumps(request))


def test_release_helper_finds_pnpm_outside_the_login_path(tmp_path, monkeypatch):
    """The Mac's bash login PATH lacks PNPM_HOME (set in ~/.zshrc); fall back in a fixed order."""
    import stat
    helper = _load_release_helper()
    empty = {'PATH': str(tmp_path / 'nothing')}
    home_pnpm = tmp_path / 'Library/pnpm/pnpm'
    home_pnpm.parent.mkdir(parents=True)
    home_pnpm.write_text('#!/bin/sh\n')
    home_pnpm.chmod(home_pnpm.stat().st_mode | stat.S_IEXEC)
    assert helper.pnpm_command(empty, home=tmp_path) == [str(home_pnpm)]
    home_pnpm.unlink()
    bindir = tmp_path / 'bin'
    bindir.mkdir()
    for name in ('npm', 'corepack', 'pnpm'):
        tool = bindir / name
        tool.write_text('#!/bin/sh\n')
        tool.chmod(tool.stat().st_mode | stat.S_IEXEC)
    on_path = {'PATH': str(bindir)}
    assert helper.pnpm_command(on_path, home=tmp_path) == [str(bindir / 'pnpm')]
    (bindir / 'pnpm').unlink()
    monkeypatch.setattr(helper, 'PNPM_SYSTEM_CANDIDATES', ())  # this host may have a system pnpm
    calls = []
    helper_run = helper.subprocess.run

    def fake_setup(argv, **kwargs):
        calls.append(argv[1:])
        if argv[1] == 'enable':
            shim = Path(argv[3]) / 'pnpm'
            shim.write_text('#!/bin/sh\n')
            shim.chmod(0o755)
        import types
        return types.SimpleNamespace(returncode=0, stdout='')

    repo = tmp_path / 'repo'
    repo.mkdir()
    (repo / 'package.json').write_text('{"packageManager": "pnpm@9.8.7+sha512.abc"}')
    monkeypatch.setattr(helper.subprocess, 'run', fake_setup)
    command = helper.pnpm_command(on_path, home=tmp_path, root=repo)
    monkeypatch.setattr(helper.subprocess, 'run', helper_run)
    assert calls == [['enable', '--install-directory', str(tmp_path / '.local/bin'), 'pnpm'],
                     ['prepare', 'pnpm@9.8.7', '--activate']]
    assert command == [str(tmp_path / '.local/bin/pnpm')]
    (tmp_path / '.local/bin/pnpm').unlink()
    (bindir / 'corepack').unlink()
    assert helper.pnpm_command(on_path, home=tmp_path)[:3] == [str(bindir / 'npm'), 'exec', '--yes']
    (bindir / 'npm').unlink()
    with pytest.raises(helper.RequestError):
        helper.pnpm_command(on_path, home=tmp_path)


def test_release_command_fits_one_ssh_argument(guard):
    # Linux refuses one argument over 128 KiB (E2BIG); the helper travels as one ssh argument.
    assert len(guard.release_command().encode()) < 128 * 1024


def test_owner_cleared_stop_is_kept_and_a_new_stop_latches_again(guard, monkeypatch):
    with pytest.raises(guard.MacDeletionStop):
        guard.block('first refusal')
    first = guard.active_stop()
    monkeypatch.setattr(guard, 'OWNER_CLEARED_STOPS', {first['id']: {'decision': 'test'}})
    assert guard.active_stop() is None
    with guard.StopStore(guard.STATE_PATH).connect() as connection:
        assert len(connection.execute('SELECT record FROM stops').fetchall()) == 1
    with pytest.raises(guard.MacDeletionStop):
        guard.block('second refusal')
    assert guard.active_stop()['reason'] == 'second refusal'


def test_physical_device_checks_accept_the_configured_build_folder():
    helper = (Path(__file__).resolve().parents[1] / '_apple_physical_device.py').read_text()
    for checked in ('source', 'app'):
        assert f'policy.require_descendant({checked}, [root, *EXTRA_ROOTS])' in helper


@pytest.mark.parametrize('external', [False, True])
def test_physical_device_creates_lane_inside_verified_build_root(tmp_path, monkeypatch, external):
    helper = importlib.import_module('_apple_physical_device')
    root = tmp_path / 'OpenMates'
    root.mkdir()
    ssd = tmp_path / 'Photos & More' / 'Xcode Data'
    ssd.mkdir(parents=True)
    monkeypatch.setattr(helper.policy, 'data_root', lambda *_: ssd if external else None)
    monkeypatch.setattr(helper, 'EXTRA_ROOTS', [])
    reports = []
    monkeypatch.setattr(helper, 'build_report', lambda lane, selector: reports.append((lane, selector)))

    helper.run(root, {'action': 'build-report', 'selector': '12345678'})

    output = ssd / 'openmates-build' if external else root / 'build'
    assert reports == [(output / 'physical-device', '12345678')]
    assert (output / 'physical-device').is_dir()
    with pytest.raises(helper.policy.ScopeError):
        helper.make_directory(root, ssd / 'outside-cache')
