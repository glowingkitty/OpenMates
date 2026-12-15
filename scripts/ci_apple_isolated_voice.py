#!/usr/bin/env python3
"""Pass one disposable E2B voice backend to a shared-queue iPhone run.

The existing isolated stack bootstrap owns the sandbox, providers and synthetic
account. This handoff only accepts a privately reachable backend built from the
requested immutable CI candidate. It never gives macOS provider or E2B API keys.
"""

from __future__ import annotations

import argparse
import base64
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request

from ci_apple import ISOLATED_VOICE_HOST, ISOLATED_VOICE_SPEC, parse_isolated_voice_ticket, validate_isolated_voice_matrix
from heavy_remote import e2b_api_key

REPOSITORY = "glowingkitty/OpenMates"
ENVIRONMENT = "apple-isolated-voice"
TICKET_FIELD = "OPENMATES_ISOLATED_VOICE_TICKET"
ACCOUNT_RECEIPT = "/root/openmates-ci/apple-voice-account.json"
MATRIX_RECEIPT = "/root/openmates-ci/apple-voice-matrix.json"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """Keep the one-sandbox credential on its own TLS connection."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _status(request: urllib.request.Request, ingress: str | None) -> int:
    if ingress:
        request.add_header("E2B-Traffic-Access-Token", ingress)
    try:
        with urllib.request.build_opener(NoRedirect()).open(request, timeout=15) as response:
            return response.status
    except urllib.error.HTTPError as error:
        return error.code


def status(host: str, ingress: str | None = None) -> int:
    if not ISOLATED_VOICE_HOST.fullmatch(host):
        raise ValueError("Invalid isolated voice host")
    return _status(urllib.request.Request(f"https://{host}/v1/health/liveness"), ingress)


def verify_login_origin(host: str, ingress: str, email: str) -> None:
    """Prove that the app's exact origin can start login without changing the CORS gate."""
    if not ISOLATED_VOICE_HOST.fullmatch(host):
        raise ValueError("Invalid isolated voice host")
    digest = hashlib.sha256(email.strip().lower().encode()).digest()
    payload = json.dumps({"hashed_email": base64.b64encode(digest).decode("ascii")}).encode()
    url = f"https://{host}/v1/auth/lookup"
    accepted = urllib.request.Request(
        url, data=payload, headers={"Content-Type": "application/json", "Origin": f"https://{host}"},
    )
    rejected = urllib.request.Request(
        url, data=payload, headers={"Content-Type": "application/json", "Origin": "https://example.invalid"},
    )
    if _status(accepted, ingress) != 200 or _status(rejected, ingress) != 403:
        raise ValueError("Isolated voice login requires its exact HTTPS origin and rejects other origins")


def backend_ticket(sandbox, source: str, port: int, *, matrix_requested: bool = False) -> str:
    """Prove the frozen API build and private ingress before exporting a ticket."""
    host = sandbox.get_host(port)
    if not ISOLATED_VOICE_HOST.fullmatch(host):
        raise ValueError("Expected the disposable E2B HTTPS origin")
    token = sandbox.traffic_access_token
    if not token or status(host) != 403 or status(host, token) != 200:
        raise ValueError("The isolated backend must be live and require its private ingress token")
    # Read only one explicitly checked field from the API container.
    reported = sandbox.commands.run(
        'docker exec api python -c \'import os; print(os.environ.get("BUILD_COMMIT_SHA", ""))\'',
        user="root", timeout=15,
    )
    if reported.stdout.strip() != source:
        raise ValueError("The live isolated API is running a different revision")
    account = json.loads(sandbox.files.read(ACCOUNT_RECEIPT, user="root"))
    if not isinstance(account, dict) or set(account) != {"email", "password", "otp_key"}:
        raise ValueError("Expected a synthetic account receipt from the isolated bootstrap")
    verify_login_origin(host, token, account["email"])
    info = sandbox.get_info()
    now = time.time()
    expiry = min(int(info.end_at.timestamp()), int(now) + 7200)
    if expiry - now < 900:
        raise ValueError("The disposable backend needs at least 15 minutes remaining")
    ticket = {
        **account, "host": host, "traffic_token": token,
        "source": source, "selector": ISOLATED_VOICE_SPEC, "expires_at": expiry,
    }
    if matrix_requested:
        matrix = validate_isolated_voice_matrix(json.loads(sandbox.files.read(MATRIX_RECEIPT, user="root")))
        runtime = sandbox.commands.run(
            "docker exec api python -c 'from backend.shared.python_utils.fast_voice_settings import fast_voice_model; "
            'print("fast" if fast_voice_model() else "baseline")\'',
            user="root", timeout=15,
        )
        if runtime.stdout.strip() != matrix["mode"]:
            raise ValueError("The isolated voice switch does not match the matrix mode")
        ticket["matrix"] = matrix
    raw = json.dumps(ticket, separators=(",", ":"))
    parse_isolated_voice_ticket(raw, source=source, now=now)
    return raw


def github_secret_present() -> bool:
    result = subprocess.check_output(
        ["gh", "secret", "list", "--repo", REPOSITORY, "--env", ENVIRONMENT, "--json", "name"],
        text=True, timeout=30,
    )
    return any(row["name"] == TICKET_FIELD for row in json.loads(result))


def set_ticket(raw: str) -> None:
    result = subprocess.run(
        ["gh", "secret", "set", TICKET_FIELD, "--repo", REPOSITORY, "--env", ENVIRONMENT],
        input=raw, text=True, capture_output=True, timeout=30, check=False,
    )
    if result.returncode:
        raise RuntimeError("The protected Apple CI ticket could not be installed")


def run(args: argparse.Namespace) -> int:
    from e2b import Sandbox

    if not re.fullmatch(r"[a-f0-9]{40}", args.source):
        raise ValueError("A full CI candidate SHA is required")
    policy_path = f"repos/{REPOSITORY}/environments/{ENVIRONMENT}/deployment-branch-policies"
    policy = json.loads(subprocess.check_output(["gh", "api", policy_path], timeout=30))
    if [(row["name"], row["type"]) for row in policy["branch_policies"]] != [("dev", "branch")]:
        raise ValueError("The protected Apple environment must admit only the dev workflow branch")
    root = Path(__file__).resolve().parents[1]
    canonical_git = Path(subprocess.check_output(
        ["git", "rev-parse", "--path-format=absolute", "--git-common-dir"],
        cwd=root, text=True, timeout=15,
    ).strip())
    coordinator = canonical_git.parent / "scripts" / "ci_coordinator.py"
    # One short-lived ticket at a time. Avoid replacing a queued run's ticket.
    lock_file = canonical_git / "openmates-apple-isolated-voice.lock"
    descriptor = os.open(lock_file, os.O_CREAT | os.O_WRONLY, 0o600)
    with os.fdopen(descriptor, "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if github_secret_present():
            raise RuntimeError("A previous isolated Apple backend ticket is still installed")
        sandbox = Sandbox.connect(args.sandbox, api_key=e2b_api_key())
        raw = backend_ticket(sandbox, args.source, args.port, matrix_requested=args.matrix)
        set_ticket(raw)
        del raw
        try:
            submission = subprocess.check_output([
                "python3", str(coordinator), "submit", "--session", args.session,
                "--source", args.source, "--mode", "apple-ui", "--spec", ISOLATED_VOICE_SPEC,
                "--apple-isolated-voice-evidence-recipient", str(args.recipient),
                "--owner-receipt", args.owner_receipt, "--no-prepared-builds",
                *(["--after-triage", args.after_triage] if args.after_triage else []),
            ], cwd=root, text=True, timeout=60)
            job = submission.split(":", 1)[0].strip()
            if not re.fullmatch(r"[a-f0-9]{64}", job):
                raise RuntimeError("Shared Apple queue did not return a job receipt")
            print(submission.strip(), flush=True)
            return subprocess.call(["python3", str(coordinator), "wait", job, "--timeout", "7200"], cwd=root)
        finally:
            deleted = subprocess.run(
                ["gh", "secret", "delete", TICKET_FIELD, "--repo", REPOSITORY, "--env", ENVIRONMENT],
                capture_output=True, timeout=30, check=False,
            )
            if deleted.returncode:
                raise RuntimeError("The expired isolated Apple CI ticket needs cleanup")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sandbox", required=True, help="Running disposable isolated E2B sandbox")
    parser.add_argument("--source", required=True, help="Exact CI candidate SHA")
    parser.add_argument("--session", required=True)
    parser.add_argument("--owner-receipt", required=True)
    parser.add_argument("--after-triage", help="The diagnosed cause of an earlier failed CI run")
    parser.add_argument("--matrix", action="store_true", help="Require the isolated backend's prepared four-case matrix")
    parser.add_argument("--recipient", type=Path, required=True, help="Public PEM for private recording evidence")
    parser.add_argument("--port", type=int, default=8000)
    args = parser.parse_args()
    from e2b import SandboxException

    try:
        return run(args)
    except (ValueError, RuntimeError, SandboxException, OSError, subprocess.SubprocessError) as error:
        # E2B SDK and GitHub error details can contain credentials. Report our
        # own errors only, and the class of any underlying infrastructure error.
        diagnostic = str(error) if type(error) in (ValueError, RuntimeError) else type(error).__name__
        print(f"Isolated Apple voice handoff failed: {diagnostic}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
