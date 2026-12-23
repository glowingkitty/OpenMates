#!/usr/bin/env python3
"""Production CLI smoke checks for OpenMates.

Purpose: run tiny, explicit CLI checks against the live production API without
the browser-heavy Playwright stack. The paid chat scenario is intentionally one
short prompt so it verifies the LLM pipeline while keeping cost bounded. The web
app-skill scenario calls the typed `openmates apps web search` command directly
so production app-skill routing is covered without involving chat UI state.
The guest-chat scenario sends one signed-out chat through the anonymous chat
route and fails unless an assistant reply arrives: on 2026-11-13 every AI worker
was crash-looping for ~20 h while health checks stayed green (TASK-832).
Security: reads the API key from env/arguments and never prints it; the guest
scenario needs no key.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path
from typing import Any


ROOT = Path(__file__).resolve().parents[1]
CLI_DIR = ROOT / "frontend" / "packages" / "openmates-cli"
DEFAULT_API_URL = "https://api.openmates.org"
CHAT_PROMPT = "Reply with exactly: PONG"
WEB_SEARCH_QUERY = "OpenMates official website"
SDK_DEVICE_ID = "prod-smoke-github-actions"
API_KEY_REDACTION_PREFIX = "sk-api-"
GUEST_CHAT_PROMPT = "What is the capital of France? Answer with the city name only."
GUEST_CHAT_EXPECTED = "PARIS"
GUEST_CHAT_TIMEOUT_SECONDS = 120
GUEST_ORIGIN = "https://openmates.org"


def redact_api_keys(value: str) -> str:
    parts = value.split(API_KEY_REDACTION_PREFIX)
    if len(parts) == 1:
        return value
    redacted = [parts[0]]
    for part in parts[1:]:
        suffix_start = 0
        while suffix_start < len(part) and part[suffix_start].isalnum():
            suffix_start += 1
        redacted.append(f"{API_KEY_REDACTION_PREFIX}<redacted>{part[suffix_start:]}")
    return "".join(redacted)


def run(command: list[str], *, cwd: Path = ROOT, timeout: int = 180) -> subprocess.CompletedProcess[str]:
    try:
        return subprocess.run(command, cwd=cwd, text=True, capture_output=True, check=False, timeout=timeout)
    except subprocess.TimeoutExpired as exc:
        command_label = redact_api_keys(" ".join(command))
        raise TimeoutError(f"Command timed out after {exc.timeout} seconds: {command_label}") from exc


def parse_cli_json(output: str, command_label: str) -> Any:
    stripped = output.strip()
    if not stripped:
        raise AssertionError(f"{command_label} returned empty output")
    try:
        return json.loads(stripped)
    except json.JSONDecodeError:
        start = stripped.find("{")
        if start >= 0:
            return json.loads(stripped[start:])
        raise AssertionError(f"{command_label} did not return JSON: {stripped[:300]}")


def run_cli_json(args: list[str], *, api_url: str, api_key: str, timeout: int = 180) -> Any:
    command = [
        "node",
        "dist/cli.js",
        "--api-url",
        api_url,
        "--api-key",
        api_key,
        *args,
        "--json",
    ]
    result = run(command, cwd=CLI_DIR, timeout=timeout)
    if result.returncode != 0:
        detail = redact_api_keys((result.stderr or result.stdout or "unknown CLI failure").strip())
        raise RuntimeError(f"CLI command failed ({result.returncode}): {' '.join(args)}\n{detail[:700]}")
    return parse_cli_json(result.stdout, " ".join(args))


def configure_stable_sdk_device() -> None:
    device_file = Path.home() / ".openmates" / "sdk-device-id"
    device_file.parent.mkdir(parents=True, exist_ok=True)
    device_file.write_text(f"{SDK_DEVICE_ID}\n", encoding="utf-8")


def verify_paid_chat(api_url: str, api_key: str) -> dict[str, Any]:
    started = time.time()
    result = run_cli_json(
        [
            "chats",
            "new",
            CHAT_PROMPT,
            "--response-timeout-seconds",
            "120",
        ],
        api_url=api_url,
        api_key=api_key,
        timeout=180,
    )
    assistant = str(result.get("assistant") or result.get("content") or result.get("response") or "")
    if "PONG" not in assistant.upper():
        raise AssertionError(f"Expected assistant response to contain PONG, got: {assistant[:300]}")
    return {
        "status": "passed",
        "duration_seconds": round(time.time() - started, 2),
        "assistant_preview": assistant[:80],
        "chat_id_hash": str(result.get("chatId") or result.get("chat_id") or "")[:8] or None,
        "model_name": result.get("modelName") or result.get("model_name"),
    }


def flatten_result_items(value: Any) -> list[dict[str, Any]]:
    if not isinstance(value, dict):
        return []
    data = value.get("data") if isinstance(value.get("data"), dict) else value
    results = data.get("results") if isinstance(data, dict) else None
    if not isinstance(results, list):
        return []
    items: list[dict[str, Any]] = []
    for entry in results:
        if not isinstance(entry, dict):
            continue
        nested = entry.get("results")
        if isinstance(nested, list):
            items.extend(item for item in nested if isinstance(item, dict))
        else:
            items.append(entry)
    return items


def verify_web_search(api_url: str, api_key: str) -> dict[str, Any]:
    started = time.time()
    result = run_cli_json(
        ["apps", "web", "search", WEB_SEARCH_QUERY],
        api_url=api_url,
        api_key=api_key,
        timeout=180,
    )
    items = flatten_result_items(result)
    if not items:
        raise AssertionError(f"Expected web search results, got: {json.dumps(result)[:500]}")
    joined = json.dumps(items[:5]).lower()
    if "openmates" not in joined:
        raise AssertionError(f"Expected an OpenMates-related web search result, got: {joined[:500]}")
    return {
        "status": "passed",
        "duration_seconds": round(time.time() - started, 2),
        "result_count": len(items),
        "first_title": items[0].get("title") or items[0].get("name"),
        "provider": (result.get("data") if isinstance(result.get("data"), dict) else result).get("provider") if isinstance(result, dict) else None,
    }


def monitor_probe_token() -> str:
    """Status-monitor probe token (Vault status_monitor.probe_token) when the run has it.

    Production never charges a request that carries it against the free
    allowance, so the hourly check cannot use up what visitors need. Without it
    the request is an ordinary signed-out turn.
    """
    return os.environ.get("OPENMATES_MONITOR_PROBE_TOKEN", "").strip()


def guest_headers() -> dict[str, str]:
    headers = {"Content-Type": "application/json", "Accept": "application/json", "Origin": GUEST_ORIGIN}
    token = monitor_probe_token()
    if token:
        headers["X-OpenMates-Monitor-Token"] = token
    return headers


def verify_guest_chat(api_url: str, _api_key: str) -> dict[str, Any]:
    """Send one signed-out chat and require a completed assistant reply."""
    started = time.time()
    chat_id = str(uuid.uuid4())
    body = json.dumps({
        "anonymous_id": f"prod-smoke-{chat_id}",
        "client_chat_id": chat_id,
        "client_message_id": f"{chat_id}-m1",
        "plaintext_message": GUEST_CHAT_PROMPT,
    }).encode()
    request = urllib.request.Request(
        f"{api_url.rstrip('/')}/v1/anonymous/chat/stream",
        data=body,
        method="POST",
        headers=guest_headers(),
    )
    try:
        with urllib.request.urlopen(request, timeout=GUEST_CHAT_TIMEOUT_SECONDS) as response:
            result = json.loads(response.read().decode())
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode(errors="replace")[:300]
        if exc.code == 429 and "anonymous_usage_limit" in detail:
            # Not a broken chat: the shared free allowance refused the turn, so
            # signed-out visitors are refused too. Say so in the alert (TASK-2070).
            raise RuntimeError(
                "Free allowance used up: signed-out visitors get the sign-up message instead of an answer "
                f"(HTTP 429 anonymous_usage_limit; monitor token sent: {bool(monitor_probe_token())})"
            ) from exc
        raise RuntimeError(f"Guest chat returned HTTP {exc.code}: {detail}") from exc
    assistant = str(result.get("assistant") or "")
    if GUEST_CHAT_EXPECTED not in assistant.upper():
        raise AssertionError(f"Expected a guest reply naming Paris, got: {assistant[:300]!r}")
    return {
        "status": "passed",
        "duration_seconds": round(time.time() - started, 2),
        "assistant_preview": assistant[:80],
        "model_name": result.get("modelName"),
    }


def scenario_failure(error: BaseException, started: float) -> dict[str, Any]:
    return {
        "status": "failed",
        "error": redact_api_keys(str(error))[:900],
        "duration_seconds": time.monotonic() - started,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Run production OpenMates CLI smoke checks.")
    parser.add_argument("--api-url", default=DEFAULT_API_URL, help="Production API URL")
    parser.add_argument("--api-key", default=os.environ.get("OPENMATES_API_KEY", ""), help="Production smoke API key")
    parser.add_argument("--scenario", choices=["paid-chat", "app-skill-web-search", "guest-chat", "all"], default="all")
    parser.add_argument("--skip-build", action="store_true", help="Do not rebuild the CLI before running")
    args = parser.parse_args()

    needs_cli = args.scenario != "guest-chat"
    if needs_cli and not args.api_key:
        print(json.dumps({"status": "failed", "error": "OPENMATES_API_KEY is required"}, indent=2))
        return 1

    if needs_cli:
        configure_stable_sdk_device()

    if needs_cli and not args.skip_build:
        build = run(["npm", "run", "build"], cwd=CLI_DIR, timeout=240)
        if build.returncode != 0:
            print(json.dumps({"status": "failed", "error": (build.stderr or build.stdout)[:900]}, indent=2))
            return 1

    scenarios: dict[str, dict[str, Any]] = {}
    checks: list[tuple[str, Any]] = []
    if args.scenario in {"paid-chat", "all"}:
        checks.append(("paid_chat", verify_paid_chat))
    if args.scenario in {"app-skill-web-search", "all"}:
        checks.append(("app_skill_web_search", verify_web_search))
    if args.scenario in {"guest-chat", "all"}:
        checks.append(("guest_chat", verify_guest_chat))

    for name, fn in checks:
        started = time.monotonic()
        try:
            scenarios[name] = fn(args.api_url, args.api_key)
        except Exception as exc:  # noqa: BLE001 - produce structured smoke output for notifications.
            scenarios[name] = scenario_failure(exc, started)

    failed = [name for name, result in scenarios.items() if result.get("status") != "passed"]
    payload = {
        "status": "failed" if failed else "passed",
        "api_url": args.api_url,
        "scenario": args.scenario,
        "scenarios": scenarios,
    }
    print(json.dumps(payload, indent=2))
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
