"""install.sh against a fake local release (no network, no real GitHub)."""
import hashlib
import os
import shutil
import subprocess
import tarfile
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / 'frontend/apps/website/static/install.sh'
VERSION = '9.9.9-test.1'
TARGETS = {
    ('Linux', 'x86_64'): 'x86_64-unknown-linux-gnu',
    ('Linux', 'aarch64'): 'aarch64-unknown-linux-gnu',
    ('Darwin', 'arm64'): 'aarch64-apple-darwin',
    ('Darwin', 'x86_64'): 'x86_64-apple-darwin',
}


def _make_release(root: Path, bad_checksum: bool = False) -> None:
    rel = root / f'openmates-v{VERSION}'
    rel.mkdir(parents=True)
    for target in TARGETS.values():
        name = f'openmates-{VERSION}-{target}'
        stage = root / 'stage' / name
        stage.mkdir(parents=True)
        binary = stage / 'openmates'
        binary.write_text(f'#!/bin/sh\necho "openmates {VERSION}"\n')
        binary.chmod(0o755)
        archive = rel / f'{name}.tar.gz'
        with tarfile.open(archive, 'w:gz') as tar:
            tar.add(stage, arcname=name)
        digest = '0' * 64 if bad_checksum else hashlib.sha256(archive.read_bytes()).hexdigest()
        (rel / f'{name}.tar.gz.sha256').write_text(f'{digest}  {archive.name}\n')


def _fake_uname(bin_dir: Path, os_name: str, arch: str) -> None:
    bin_dir.mkdir()
    shim = bin_dir / 'uname'
    shim.write_text(f'#!/bin/sh\ncase "$1" in -s) echo {os_name};; -m) echo {arch};; *) echo {os_name};; esac\n')
    shim.chmod(0o755)


def _run(tmp_path, os_name='Linux', arch='x86_64', bad_checksum=False, path_has_install=False, extra=None):
    work = tmp_path / 'work'
    work.mkdir()
    release = work / 'release'
    _make_release(release, bad_checksum)
    home = tmp_path / 'home'
    home.mkdir(exist_ok=True)
    install_dir = tmp_path / 'bin'
    shim_dir = work / 'shims'
    _fake_uname(shim_dir, os_name, arch)
    path = f'{shim_dir}:{os.environ["PATH"]}'
    if path_has_install:
        path = f'{install_dir}:{path}'
    env = {
        'PATH': path, 'HOME': str(home), 'TMPDIR': str(work), 'SHELL': '/bin/bash',
        'OPENMATES_VERSION': VERSION,
        'OPENMATES_DOWNLOAD_BASE': f'file://{release}',
        'OPENMATES_INSTALL_DIR': str(install_dir),
    }
    for name, value in (extra or {}).items():
        env.pop(name, None) if value is None else env.update({name: value})
    # A new session has no terminal, so the installer can never ask a question here.
    proc = subprocess.run(
        ['sh', str(SCRIPT)], env=env, capture_output=True, text=True, start_new_session=True
    )
    return proc, home, install_dir, work


def _tree(path: Path):
    return sorted(str(p.relative_to(path)) for p in path.rglob('*'))


pytestmark = pytest.mark.skipif(not shutil.which('curl'), reason='curl needed for file:// downloads')


# contract-test: direct surface=cli assertions=cli.distribution.prebuilt-installer
def test_valid_checksum_installs_and_runs(tmp_path):
    proc, home, install_dir, _ = _run(tmp_path)
    assert proc.returncode == 0, proc.stderr
    assert (install_dir / 'openmates').is_file()
    assert f'openmates {VERSION}' in proc.stdout
    assert 'not on your PATH' in proc.stdout
    assert 'export PATH=' in (home / '.bashrc').read_text()


# contract-test: direct surface=cli assertions=cli.distribution.prebuilt-installer
def test_no_profile_edit_when_dir_on_path(tmp_path):
    proc, home, _, _ = _run(tmp_path, path_has_install=True)
    assert proc.returncode == 0, proc.stderr
    assert _tree(home) == []


# contract-test: direct surface=cli assertions=cli.distribution.prebuilt-installer
@pytest.mark.parametrize('os_name,arch', list(TARGETS))
def test_all_supported_targets(tmp_path, os_name, arch):
    proc, _, install_dir, _ = _run(tmp_path, os_name, arch)
    assert proc.returncode == 0, proc.stderr
    assert (install_dir / 'openmates').is_file()


# contract-test: direct surface=cli assertions=cli.distribution.prebuilt-installer
def test_checksum_mismatch_aborts_and_installs_nothing(tmp_path):
    proc, home, install_dir, _ = _run(tmp_path, bad_checksum=True)
    assert proc.returncode != 0
    assert 'checksum mismatch' in proc.stderr
    assert not install_dir.exists()
    assert _tree(home) == []


# contract-test: direct surface=cli assertions=cli.distribution.prebuilt-installer
def test_unsupported_arch_errors(tmp_path):
    proc, _, install_dir, _ = _run(tmp_path, arch='riscv64')
    assert proc.returncode != 0
    assert 'unsupported architecture: riscv64' in proc.stderr
    assert not install_dir.exists()


# contract-test: direct surface=cli assertions=cli.distribution.prebuilt-installer
def test_unsupported_os_errors(tmp_path):
    proc, _, install_dir, _ = _run(tmp_path, os_name='FreeBSD')
    assert proc.returncode != 0
    assert 'unsupported OS: FreeBSD' in proc.stderr
    assert not install_dir.exists()


# contract-test: direct surface=cli assertions=cli.distribution.prebuilt-installer
def test_writes_only_install_dir_and_profile(tmp_path):
    proc, home, install_dir, work = _run(tmp_path)
    assert proc.returncode == 0, proc.stderr
    assert _tree(home) == ['.bashrc']
    assert _tree(install_dir) == ['openmates']
    assert [p.name for p in work.iterdir() if p.name.startswith('openmates-install')] == []


# contract-test: direct surface=cli assertions=cli.distribution.prebuilt-installer
def test_shellcheck_clean():
    if not shutil.which('shellcheck'):
        pytest.skip('shellcheck not installed')
    assert subprocess.run(['shellcheck', '-s', 'sh', str(SCRIPT)]).returncode == 0


# contract-test: direct surface=cli assertions=cli.distribution.prebuilt-installer
def test_last_line_is_a_command_that_works_in_the_same_terminal(tmp_path):
    proc, _, install_dir, _ = _run(tmp_path)
    assert proc.returncode == 0, proc.stderr
    assert proc.stdout.rstrip().splitlines()[-1].strip() == f'{install_dir}/openmates server install'


# contract-test: direct surface=cli assertions=cli.distribution.prebuilt-installer
def test_last_line_is_short_when_the_command_is_on_the_path(tmp_path):
    proc, _, _, _ = _run(tmp_path, path_has_install=True)
    assert proc.returncode == 0, proc.stderr
    assert proc.stdout.rstrip().splitlines()[-1].strip() == 'openmates server install'


# contract-test: direct surface=cli assertions=cli.distribution.prebuilt-installer
def test_links_into_a_writable_directory_that_is_already_on_the_path(tmp_path):
    user_bin = tmp_path / 'home/bin'
    path = f'{tmp_path}/work/shims:{user_bin}:/usr/bin:/bin'
    env = {'OPENMATES_INSTALL_DIR': None, 'PATH': path}
    user_bin.mkdir(parents=True)
    proc, home, _, _ = _run(tmp_path, extra=env)
    assert proc.returncode == 0, proc.stderr
    assert (user_bin / 'openmates').resolve() == (home / '.local/bin/openmates').resolve()
    assert proc.stdout.rstrip().splitlines()[-1].strip() == 'openmates server install'


# contract-test: direct surface=cli assertions=cli.distribution.prebuilt-installer
def test_keeps_a_different_program_with_the_same_name(tmp_path):
    user_bin = tmp_path / 'home/bin'
    user_bin.mkdir(parents=True)
    other = user_bin / 'openmates'
    other.write_text('#!/bin/sh\necho other\n')
    other.chmod(0o755)
    path = f'{tmp_path}/work/shims:{user_bin}:/usr/bin:/bin'
    proc, home, _, _ = _run(tmp_path, extra={'OPENMATES_INSTALL_DIR': None, 'PATH': path})
    assert proc.returncode == 0, proc.stderr
    assert 'echo other' in other.read_text()
    last = proc.stdout.rstrip().splitlines()[-1].strip()
    assert last == f'{home}/.local/bin/openmates server install'
