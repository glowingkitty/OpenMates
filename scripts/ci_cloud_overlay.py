#!/usr/bin/env python3
"""Stage the official-cloud overlay and sync sandbox credentials for private-cloud CI.

The release journeys for signup and billing run against the official-cloud
overlay (private sibling repository) with payment providers in test mode. The
overlay is tiny, so it travels as one base64 tar.gz CI secret in the protected
``private-cloud`` environment; sandbox provider values travel as individual
secrets named ``OPENMATES_CI_CLOUD_<PROVIDER>_<FIELD>``. Values are read from the
dev server's Vault and handed to ``gh secret set`` on stdin: never printed,
logged, written to disk or committed.

Usage:
  python3 scripts/ci_cloud_overlay.py sync [--overlay-repo PATH]   (dev host; names only printed)
  python3 scripts/ci_cloud_overlay.py stage --dest DIR             (CI; reads OPENMATES_CI_CLOUD_OVERLAY_B64)
"""

from __future__ import annotations

import argparse
import base64
import binascii
import io
import os
import subprocess
import sys
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

ENVIRONMENT = "private-cloud"
OVERLAY_VARIABLE = "OPENMATES_CI_CLOUD_OVERLAY_B64"
OVERLAY_PREFIX = "backend/openmatescloud/"
DEFAULT_OVERLAY_REPO = Path.home() / "projects" / "OpenMatesCloud"
MAX_ARCHIVE_BYTES = 512 * 1024
MAX_MEMBERS = 200


class OverlayError(RuntimeError):
    """The overlay could not be staged or synced; the message never contains values."""


def safe_members(archive: tarfile.TarFile) -> list[tarfile.TarInfo]:
    """Return members under the overlay prefix; refuse links, devices and escapes."""
    members = archive.getmembers()
    if not members or len(members) > MAX_MEMBERS:
        raise OverlayError("overlay archive is empty or too large")
    for member in members:
        name = member.name
        if not (member.isfile() or member.isdir()):
            raise OverlayError("overlay archive may hold only files and directories")
        if name.startswith("/") or ".." in Path(name).parts:
            raise OverlayError("overlay archive path escapes the destination")
        if not (name + "/" if member.isdir() else name).startswith(OVERLAY_PREFIX) and name.rstrip("/") not in {
            "backend",
            "backend/openmatescloud",
        }:
            raise OverlayError("overlay archive holds a path outside the overlay package")
    return members


def stage(encoded: str, destination: Path) -> None:
    if os.environ.get("GITHUB_REF") != "refs/heads/dev":
        raise OverlayError("overlay staging is limited to the dev branch")
    try:
        data = base64.b64decode(encoded, validate=True)
    except binascii.Error as error:
        raise OverlayError("overlay secret is not valid base64") from error
    if not data or len(data) > MAX_ARCHIVE_BYTES:
        raise OverlayError("overlay secret is missing or too large")
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        members = safe_members(archive)
        # The private CI directory must stay owner-only: later steps verify its mode before use.
        private = destination.parent
        private.mkdir(parents=True, exist_ok=True)
        private.chmod(0o700)
        destination.mkdir(exist_ok=True, mode=0o700)
        # Members are already limited to plain files and directories under the overlay prefix.
        extra = {"filter": "data"} if hasattr(tarfile, "data_filter") else {}
        archive.extractall(destination, members=members, **extra)
    if not (destination / OVERLAY_PREFIX.rstrip("/")).is_dir():
        raise OverlayError("overlay archive has no overlay package")


def overlay_archive(repo: Path) -> bytes:
    result = subprocess.run(
        ["git", "-C", str(repo), "archive", "--format=tar.gz", "HEAD", "backend/openmatescloud"],
        capture_output=True, timeout=60, check=False,
    )
    if result.returncode != 0 or not result.stdout:
        raise OverlayError("could not archive the overlay package")
    return result.stdout


def set_secret(name: str, value: str) -> None:
    result = subprocess.run(
        ["gh", "secret", "set", name, "--env", ENVIRONMENT],
        input=value, capture_output=True, text=True, timeout=60, check=False,
    )
    if result.returncode != 0:
        raise OverlayError(f"gh secret set {name} failed (exit {result.returncode})")


def ensure_environment() -> None:
    """Create the protected environment restricted to the dev branch."""
    for command in (
        ["gh", "api", "--method", "PUT", f"repos/{{owner}}/{{repo}}/environments/{ENVIRONMENT}",
         "-F", "deployment_branch_policy[protected_branches]=false",
         "-F", "deployment_branch_policy[custom_branch_policies]=true"],
        ["gh", "api", "--method", "POST",
         f"repos/{{owner}}/{{repo}}/environments/{ENVIRONMENT}/deployment-branch-policies",
         "-f", "name=dev"],
    ):
        subprocess.run(command, capture_output=True, text=True, timeout=60, check=False)


def sync(overlay_repo: Path) -> list[str]:
    from ci_environment import PRIVATE_CLOUD_ALIASES
    from ci_provider_secret import SyncError, read_dev_key

    ensure_environment()
    archive = overlay_archive(overlay_repo)
    set_secret(OVERLAY_VARIABLE, base64.b64encode(archive).decode())
    done = [OVERLAY_VARIABLE]
    for alias, (provider, field) in sorted(PRIVATE_CLOUD_ALIASES.items()):
        try:
            value = read_dev_key(provider, field)
        except SyncError:
            continue
        set_secret(alias, value)
        done.append(alias)
    return done


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = parser.add_subparsers(dest="command", required=True)
    one = sub.add_parser("sync")
    one.add_argument("--overlay-repo", type=Path, default=DEFAULT_OVERLAY_REPO)
    two = sub.add_parser("stage")
    two.add_argument("--dest", type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        if args.command == "sync":
            print("\n".join(f"set {name} in environment {ENVIRONMENT}" for name in sync(args.overlay_repo)))
        else:
            stage(os.environ.get(OVERLAY_VARIABLE, ""), args.dest)
            print("private-cloud overlay staged")
    except OverlayError as error:
        print(f"ci_cloud_overlay: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
