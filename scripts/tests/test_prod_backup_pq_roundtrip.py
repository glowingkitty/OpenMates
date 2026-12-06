# contract-test-file: tooling
"""Post-quantum backup round trip runs for real in isolated CI (plan post-quantum-hybrid).

Installs the pinned, checksum-verified age release with the shipped installer
into a temp dir, then runs deployment/prod_server/backup/tests/pq_backup_roundtrip.sh:
a throwaway Vault is snapshotted with the production helpers, encrypted to an
mlkem768x25519 recipient, decrypted, unsealed with the restored key and its
transit secret read back. In CI a missing docker fails instead of skipping.
"""
from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

BACKUP = Path(__file__).resolve().parents[2] / "deployment/prod_server/backup"


def test_pq_backup_roundtrip_restores_vault_and_unseal_key(tmp_path: Path) -> None:
    in_ci = os.environ.get("CI") == "true"
    if shutil.which("docker") is None or subprocess.run(
            ["docker", "info"], capture_output=True).returncode != 0:
        if in_ci:
            pytest.fail("docker is required for the PQ backup round trip in CI")
        pytest.skip("docker unavailable outside CI")
    bin_dir = tmp_path / "bin"
    env = {**os.environ, "OPENMATES_BACKUP_BIN_DIR": str(bin_dir),
           "OPENMATES_REQUIRE_PQ_BACKUP_ROUNDTRIP": "1"}
    subprocess.run(["bash", str(BACKUP / "openmates-prod-backup-install-age.sh")],
                   env=env, check=True, timeout=300)
    env["PATH"] = f"{bin_dir}:{env['PATH']}"
    result = subprocess.run(["bash", str(BACKUP / "tests/pq_backup_roundtrip.sh")],
                            env=env, capture_output=True, text=True, timeout=900)
    assert result.returncode == 0, result.stdout[-4000:] + result.stderr[-4000:]
    assert "PASS" in result.stdout
