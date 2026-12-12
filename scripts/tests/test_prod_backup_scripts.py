# contract-test-file: tooling
"""The nightly production backup scripts and systemd units stay consistent.

Covers deployment/prod_server/backup (TASK-5693): every script parses, every
unit points at a script that exists, failures alert through ExecStopPost, the
upload is encrypted before it leaves the host, and old copies are pruned only
after a verified upload.
"""
from __future__ import annotations

import re
import subprocess
from pathlib import Path

BACKUP = Path(__file__).resolve().parents[2] / "deployment/prod_server/backup"
SCRIPTS = sorted(BACKUP.glob("*.sh"))


def test_scripts_parse_and_are_executable() -> None:
    assert {p.name for p in SCRIPTS} >= {
        "openmates-prod-backup.sh",
        "openmates-prod-backup-lib.sh",
        "openmates-prod-backup-watchdog.sh",
        "openmates-prod-backup-restore-drill.sh",
        "openmates-prod-backup-install-age.sh",
    }
    for script in SCRIPTS:
        subprocess.run(["bash", "-n", str(script)], check=True)
        assert script.stat().st_mode & 0o111, f"{script.name} is not executable"


def test_units_reference_shipped_scripts_and_alert_on_failure() -> None:
    names = {p.name for p in SCRIPTS}
    for unit in (BACKUP / "systemd").glob("*.service"):
        text = unit.read_text(encoding="utf-8")
        for target in re.findall(r"openmates-backup/(\S+\.sh)", text):
            assert target in names, f"{unit.name} runs missing {target}"
    backup_unit = (BACKUP / "systemd/openmates-prod-backup.service").read_text(encoding="utf-8")
    assert "ExecStopPost=/home/superdev/openmates-backup/openmates-prod-backup.sh after-run" in backup_unit
    watchdog = (BACKUP / "openmates-prod-backup-watchdog.sh").read_text(encoding="utf-8")
    assert 'MAX_AGE_HOURS="${OPENMATES_BACKUP_MAX_AGE_HOURS:-26}"' in watchdog


def test_backup_encrypts_before_upload_and_prunes_after_verification() -> None:
    text = (BACKUP / "openmates-prod-backup.sh").read_text(encoding="utf-8")
    order = [text.index(marker) for marker in (
        'step "encrypt"', 'step "upload"', 'step "verify upload"', 'step "prune old copies"')]
    assert order == sorted(order)
    upload = text[text.index('step "upload"'):text.index('step "verify upload"')]
    assert ".tar.gpg" in text and ".tar.age" in text and "core.tar.gz\" \"s3://" not in upload
    assert "trap 'unpause_vault" in text


def test_no_secret_values_in_shipped_files() -> None:
    for path in BACKUP.rglob("*"):
        if path.is_file():
            text = path.read_text(encoding="utf-8")
            assert "BEGIN PGP PRIVATE KEY" not in text
            assert "discord.com/api/webhooks/" not in text


def _read(name: str) -> str:
    return (BACKUP / name).read_text(encoding="utf-8")


def test_age_pq_encryption_path_is_pq_only_and_gpg_stays_legacy() -> None:
    script, lib = _read("openmates-prod-backup.sh"), _read("openmates-prod-backup-lib.sh")
    assert 'recipient.age' in lib and "age_recipient_check" in script
    # recipient guard: exactly one non-comment line, age1pq1 only
    assert "^age1pq1[a-z0-9]+$" in lib and "exactly one post-quantum recipient" in lib
    assert 'age -R "$1"' in lib and "age -d -i" in lib
    assert '"age-mlkem768x25519"' in script and '"gpg-cv25519"' in script
    assert 'log "encryption format:' in script
    assert '"encryption": encryption' in lib
    # age file must be mlkem768x25519 only, checked before upload
    assert "age_assert_pq_only" in script
    assert script.index("age_assert_pq_only") < script.index('step "upload"')
    # gpg path unchanged and only used without recipient.age
    assert "--recipient-file" in script and "--trust-model always" in script
    # pruning keeps both suffixes, ordered by stamp, after the verified upload
    assert r"tar\.(age|gpg)$" in script


def test_restore_drill_picks_decryption_by_suffix() -> None:
    drill = _read("openmates-prod-backup-restore-drill.sh")
    assert "*.tar.age)" in drill and "*.tar.gpg)" in drill
    assert "age_decrypt_stream" in drill and "gpg --homedir" in drill
    assert 'identity.age' in drill and "chmod 600" in drill and 'rm -f "$WORK_ROOT/identity.age"' in drill
    assert "AGE-SECRET-KEY-PQ-1" in drill
    assert "encryption format:" in drill
    # key goes into the throwaway work root, which cleanup deletes
    assert 'rm -rf "$WORK_ROOT"' in drill
    # stdin is consumed before any docker -i call could swallow it
    assert drill.index('cat > "$WORK_ROOT/private.key"') < drill.index("load_s3_credentials")


def test_age_installer_pins_official_release_digests() -> None:
    install = _read("openmates-prod-backup-install-age.sh")
    assert 'AGE_VERSION="v1.3.2"' in install
    assert re.search(r'AGE_SHA256_LINUX_AMD64="[0-9a-f]{64}"', install)
    assert re.search(r'AGE_SHA256_LINUX_ARM64="[0-9a-f]{64}"', install)
    assert "github.com/FiloSottile/age/releases/download" in install
    assert "refusing to install" in install
    assert install.index("sha256sum") < install.index("tar -xzf")
    assert "install -m 755" in install


def test_roundtrip_script_uses_shared_helpers_and_can_fail_hard() -> None:
    rt = _read("tests/pq_backup_roundtrip.sh")
    for helper in ("vault_snapshot", "write_bundle_manifest", "bundle_tar",
                   "age_encrypt_stream", "age_decrypt_stream", "age_assert_pq_only"):
        assert helper in rt
    assert "OPENMATES_REQUIRE_PQ_BACKUP_ROUNDTRIP" in rt
    assert "mlkem768x25519" in rt and "transit/decrypt" in rt
    subprocess.run(["bash", "-n", str(BACKUP / "tests/pq_backup_roundtrip.sh")], check=True)
