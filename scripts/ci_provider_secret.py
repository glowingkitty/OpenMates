#!/usr/bin/env python3
"""Copy a provider key from the dev server's Vault into a protected GitHub CI environment.

Owner rule (5 Dec 2026): when an isolated CI/E2B run needs a provider (Anthropic,
E2B for cloud Project VMs, Jev/Typesafe, search, ...), the dev server's existing
key is made available to CI as an environment secret. Never fall back to the dev
server and never ask the owner. The value goes from Vault (read inside the `api`
container) straight into `gh secret set` on stdin: it is never printed, logged,
written to disk or committed. Only the secret name and a status line are printed.

Usage:
  python3 scripts/ci_provider_secret.py sync --provider anthropic \
      --name OPENMATES_REAL_ANTHROPIC_API_KEY [--field api_key] [--env real-inference]
  python3 scripts/ci_provider_secret.py list [--env real-inference]   (names only)

The provider is the Vault path below kv/data/providers/ (anthropic, e2b, typesafe,
brave, google_ai_studio, ...). After syncing, add the provider to
REAL_INFERENCE_PROVIDERS in scripts/ci_environment.py, its hosts to
REAL_INFERENCE_HOSTS in scripts/ci_tcp_gateway.py and the secret to the
"Start isolated backend" step of .github/workflows/isolated-tests.yml.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys

NAME = re.compile(r"^OPENMATES_(REAL|CODEX_WEB_VOICE)_[A-Z0-9_]{2,60}$")
PROVIDER = re.compile(r"^[a-z0-9_]{2,40}$")
FIELD = re.compile(r"^[a-z0-9_]{2,40}$")
ENVIRONMENTS = {"real-inference", "codex-real-inference", "codex-web-voice", "private-cloud"}
READ_SECRET = """
import asyncio, os, sys
from backend.core.api.app.utils.secrets_manager import SecretsManager
async def main():
    manager = SecretsManager()
    await manager.initialize()
    value = (await manager.get_secret("kv/data/providers/{provider}", "{field}")
             or os.getenv("SECRET__{env_name}"))
    if not value:
        sys.exit("empty")
    sys.stdout.write(value)
asyncio.run(main())
"""


class SyncError(RuntimeError):
    """A provider key could not be copied; the message never contains the value."""


# Paid/production-only key fields never leave production (owner, 21 Dec): CI and
# E2B get only a provider's default dev key.
PAID_FIELDS = frozenset({"pro_api_key", "paid_api_key"})


def read_dev_key(provider: str, field: str) -> str:
    if not PROVIDER.fullmatch(provider) or not FIELD.fullmatch(field):
        raise SyncError("invalid provider or field name")
    if field in PAID_FIELDS:
        raise SyncError(f"{provider}/{field} is a paid production key and is never copied to CI")
    code = READ_SECRET.format(provider=provider, field=field,
                              env_name=f"{provider}__{field}".upper())
    result = subprocess.run(["docker", "exec", "-i", "api", "python", "-c", code],
                            capture_output=True, text=True, timeout=60, check=False)
    if result.returncode != 0 or not result.stdout.strip():
        raise SyncError(f"dev Vault has no {provider}/{field} (exit {result.returncode})")
    return result.stdout.strip()


def set_github_secret(name: str, environment: str, value: str) -> None:
    result = subprocess.run(["gh", "secret", "set", name, "--env", environment],
                            input=value, capture_output=True, text=True, timeout=60, check=False)
    if result.returncode != 0:
        raise SyncError(f"gh secret set {name} --env {environment} failed (exit {result.returncode})")


def sync(provider: str, field: str, name: str, environment: str) -> str:
    if not NAME.fullmatch(name):
        raise SyncError("secret name must look like OPENMATES_REAL_<PROVIDER>_API_KEY")
    if environment not in ENVIRONMENTS:
        raise SyncError(f"unknown protected environment {environment}")
    set_github_secret(name, environment, read_dev_key(provider, field))
    return f"{name} set in GitHub environment {environment} from dev Vault providers/{provider}"


def list_names(environment: str) -> list[str]:
    result = subprocess.run(["gh", "secret", "list", "--env", environment, "--json", "name"],
                            capture_output=True, text=True, timeout=60, check=False)
    if result.returncode != 0:
        raise SyncError(f"gh secret list --env {environment} failed (exit {result.returncode})")
    return sorted(item["name"] for item in json.loads(result.stdout))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = parser.add_subparsers(dest="command", required=True)
    one = sub.add_parser("sync")
    one.add_argument("--provider", required=True)
    one.add_argument("--field", default="api_key")
    one.add_argument("--name", required=True)
    one.add_argument("--env", default="real-inference")
    names = sub.add_parser("list")
    names.add_argument("--env", default="real-inference")
    args = parser.parse_args(argv)
    try:
        if args.command == "sync":
            print(sync(args.provider, args.field, args.name, args.env))
        else:
            print("\n".join(list_names(args.env)))
    except SyncError as error:
        print(f"ci_provider_secret: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
