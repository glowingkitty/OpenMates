#!/usr/bin/env python3
"""One plain text-completion call for the Discord briefings: Claude Sonnet first, Gemini (AI Studio) as fallback.

No Claude Code session is involved. Keys come from the environment, else the dev Vault (read inside the
``api`` container, never printed or written). Claude failing for any reason (no credits, rate limit, outage,
network, empty answer) moves on to Gemini; both failing raises ``SummaryUnavailable``.
"""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from typing import Callable

CLAUDE_MODEL = os.environ.get("DISCORD_DIGEST_CLAUDE_MODEL", "claude-sonnet-5-5")
GEMINI_MODEL = os.environ.get("DISCORD_DIGEST_GEMINI_MODEL", "gemini-3-flash-preview")
CLAUDE_URL = "https://api.anthropic.com/v1/messages"
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
PLACEHOLDER = "IMPORTED_TO_VAULT"
TIMEOUT = 90


class SummaryUnavailable(RuntimeError):
    """Neither Claude nor Gemini produced a summary."""


class ProviderFailed(RuntimeError):
    """One provider could not answer; the message never contains a key."""


def _vault_key(provider: str) -> str:
    import ci_provider_secret

    try:
        return ci_provider_secret.read_dev_key(provider, "api_key")
    except (ci_provider_secret.SyncError, OSError) as error:
        raise ProviderFailed(f"no {provider} key: {error}") from error


def api_key(provider: str) -> str:
    names = {"anthropic": ("ANTHROPIC_API_KEY", "SECRET__ANTHROPIC__API_KEY"),
             "google_ai_studio": ("GEMINI_API_KEY", "SECRET__GOOGLE_AI_STUDIO__API_KEY")}[provider]
    for name in names:
        value = os.environ.get(name, "").strip()
        if value and value != PLACEHOLDER:
            return value
    return _vault_key(provider)


def _post(url: str, headers: dict[str, str], body: dict, opener: Callable) -> dict:
    request = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST",
                                     headers={"Content-Type": "application/json", **headers})
    try:
        with opener(request, timeout=TIMEOUT) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        raise ProviderFailed(f"HTTP {error.code}") from error
    except (OSError, ValueError) as error:
        raise ProviderFailed(type(error).__name__) from error


def ask_claude(system: str, prompt: str, *, opener: Callable = urllib.request.urlopen) -> str:
    data = _post(CLAUDE_URL, {"x-api-key": api_key("anthropic"), "anthropic-version": "2023-06-01"},
                 {"model": CLAUDE_MODEL, "max_tokens": 900, "system": system,
                  "messages": [{"role": "user", "content": prompt}]}, opener)
    text = "".join(block.get("text", "") for block in data.get("content", []) if block.get("type") == "text").strip()
    if not text:
        raise ProviderFailed("empty answer")
    return text


def ask_gemini(system: str, prompt: str, *, opener: Callable = urllib.request.urlopen) -> str:
    data = _post(GEMINI_URL.format(model=GEMINI_MODEL), {"x-goog-api-key": api_key("google_ai_studio")},
                 {"systemInstruction": {"parts": [{"text": system}]},
                  "contents": [{"role": "user", "parts": [{"text": prompt}]}],
                  "generationConfig": {"maxOutputTokens": 900}}, opener)
    parts = ((data.get("candidates") or [{}])[0].get("content") or {}).get("parts") or []
    text = "".join(part.get("text", "") for part in parts).strip()
    if not text:
        raise ProviderFailed("empty answer")
    return text


def complete(system: str, prompt: str, *, claude: Callable = ask_claude,
             gemini: Callable = ask_gemini, log: Callable[[str], None] = print) -> tuple[str, str]:
    """(text, provider name). Claude first; any Claude failure falls back to Gemini."""
    try:
        return claude(system, prompt), "claude"
    except ProviderFailed as error:
        log(f"[discord_digest] Claude failed ({error}); trying Gemini")
    try:
        return gemini(system, prompt), "gemini"
    except ProviderFailed as error:
        raise SummaryUnavailable(f"Claude and Gemini both failed (last: {error})") from error
