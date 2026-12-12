"""Gemini thought signatures on the OpenAI-compatible chat-completions wire.

Purpose: Gemini 3 thinking models return an opaque thought signature with each
function call and refuse the follow-up request ("Function call is missing a
thought_signature") unless it comes back with that call. Inside OpenMates the
signature travels on the tool-call dict as `thought_signature`, with the API
surface that minted it in `provider_transport_state`. On the public wire it
travels the way Google's own OpenAI-compatible API carries it:
`tool_calls[].extra_content.google.thought_signature`, plus our
`signature_provider` so a later turn stays on the same Google API surface.

Used by the cloud chat-completions route (emit on answers, accept on requests)
and by a self-hosted server's OpenMates cloud client (read answers, send back).
Security: signatures are opaque provider verification bytes, not user content;
only bounded strings and the two known Google API surfaces are accepted.
"""

from __future__ import annotations

import copy
from typing import Any, Dict, List, Optional

# Same key as backend.apps.ai.llm_providers.google_client.GOOGLE_THOUGHT_SIGNATURE_PROVIDER_STATE_KEY
# (kept here so the API route and shared code need not import the Google SDK).
PROVIDER_STATE_KEY = "google_thought_signature_provider"
SIGNATURE_PROVIDERS = frozenset({"google", "google_ai_studio"})
MAX_SIGNATURE_CHARS = 65_536


def _valid_signature(value: Any) -> Optional[str]:
    return value if isinstance(value, str) and 0 < len(value) <= MAX_SIGNATURE_CHARS else None


def _provider_from_state(state: Any) -> Optional[str]:
    provider = state.get(PROVIDER_STATE_KEY) if isinstance(state, dict) else None
    return provider if provider in SIGNATURE_PROVIDERS else None


def wire_extension(thought_signature: Any, provider_transport_state: Any) -> Dict[str, Any]:
    """`{"extra_content": {...}}` for a tool call with a signature, else `{}`."""
    signature = _valid_signature(thought_signature)
    if signature is None:
        return {}
    google: Dict[str, str] = {"thought_signature": signature}
    provider = _provider_from_state(provider_transport_state)
    if provider:
        google["signature_provider"] = provider
    return {"extra_content": {"google": google}}


def internal_fields(raw_tool_call: Dict[str, Any]) -> Dict[str, Any]:
    """Internal `thought_signature`/`provider_transport_state` from a wire tool call, else `{}`."""
    extra = raw_tool_call.get("extra_content")
    google = extra.get("google") if isinstance(extra, dict) else None
    if not isinstance(google, dict):
        return {}
    signature = _valid_signature(google.get("thought_signature"))
    if signature is None:
        return {}
    fields: Dict[str, Any] = {"thought_signature": signature}
    provider = google.get("signature_provider")
    if provider in SIGNATURE_PROVIDERS:
        fields["provider_transport_state"] = {PROVIDER_STATE_KEY: provider}
    return fields


def messages_from_wire(messages: List[Any]) -> List[Any]:
    """Copy of request messages whose wire signatures become internal tool-call fields."""
    result = copy.deepcopy(messages)
    for message in result:
        if not isinstance(message, dict) or not isinstance(message.get("tool_calls"), list):
            continue
        for tool_call in message["tool_calls"]:
            if isinstance(tool_call, dict) and "extra_content" in tool_call:
                tool_call.update(internal_fields(tool_call))
                tool_call.pop("extra_content", None)
    return result


def messages_to_wire(messages: List[Any]) -> List[Any]:
    """Copy of history messages whose internal signatures become the wire extension."""
    result = copy.deepcopy(messages)
    for message in result:
        if not isinstance(message, dict) or not isinstance(message.get("tool_calls"), list):
            continue
        for tool_call in message["tool_calls"]:
            if not isinstance(tool_call, dict) or "thought_signature" not in tool_call:
                continue
            tool_call.update(wire_extension(tool_call.get("thought_signature"),
                                            tool_call.get("provider_transport_state")))
            tool_call.pop("thought_signature", None)
            if _provider_from_state(tool_call.get("provider_transport_state")):
                tool_call.pop("provider_transport_state", None)
    return result
