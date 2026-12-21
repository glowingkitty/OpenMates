"""Typed decisions: Jev through TypeSafe with an OpenRouter outage fallback.

On a self-hosted instance with an OpenMates cloud API key the chain is
TypeSafe, OpenMates cloud (`POST /v1/apps/ai/skills/decide`), OpenRouter: own
keys first. The cloud answers the same typed decision; it is never a general
LLM call.

A purpose routed to Gemini Decision 1 in app.yml ``decision_routing`` asks
Google first; any Gemini error, timeout or provider block falls back to the
Jev chain below (see routing.py). Every decision logs which model decided.
"""

from __future__ import annotations

import asyncio
import time
import base64
import json
import logging
import math
import os
from typing import TYPE_CHECKING, Any, Literal, Mapping, Optional

import httpx
from pydantic import TypeAdapter, ValidationError

from backend.shared.python_utils.http_tls import default_tls_context

from backend.shared.providers.openmates_cloud.client import (
    DECIDE_PATH, classify_error, cloud_enabled, load_cloud_settings, record_cloud_result,
)
from backend.shared.providers.typesafe.models import DecisionResponse, DecisionUsage
from backend.shared.providers.typesafe.budget import MAX_ESTIMATED_INPUT_TOKENS, estimate_request_tokens
from backend.shared.providers.typesafe.assets import DecisionAssets, validate_asset_references


if TYPE_CHECKING:
    from backend.core.api.app.utils.secrets_manager import SecretsManager

logger = logging.getLogger(__name__)

DEFAULT_JEV_MODEL = "typesafe/jev-1.14"
TYPESAFE_MODEL = "jev-1.14.0"
TYPESAFE_DECISIONS_URL = "https://api.typesafe.ai/v1/systemone"
TYPESAFE_SECRET_PATH = "kv/data/providers/typesafe"
TYPESAFE_SECRET_KEY = "api_key"
TYPESAFE_ENV_KEY = "SECRET__TYPESAFE__API_KEY"
OPENROUTER_DECISIONS_URL = "https://openrouter.ai/api/alpha/decisions"
OPENROUTER_SECRET_PATH = "kv/data/providers/openrouter"
OPENROUTER_SECRET_KEY = "api_key"
OPENROUTER_ENV_KEY = "SECRET__OPENROUTER__API_KEY"
PROVIDER_SETTINGS = {
    "typesafe": (TYPESAFE_DECISIONS_URL, TYPESAFE_SECRET_PATH, TYPESAFE_SECRET_KEY, TYPESAFE_ENV_KEY),
    "openrouter": (OPENROUTER_DECISIONS_URL, OPENROUTER_SECRET_PATH, OPENROUTER_SECRET_KEY, OPENROUTER_ENV_KEY),
}
OPENMATES_PROVIDER = "openmates"
SUPPORTED_PROVIDERS = (*PROVIDER_SETTINGS, OPENMATES_PROVIDER)
# Providers that accept prepared image assets (OpenRouter's fallback does not).
IMAGE_PROVIDERS = ("typesafe", OPENMATES_PROVIDER)
MAX_SERIALIZED_STATE_CHARS = 80_000
MAX_SERIALIZED_REQUEST_CHARS = 120_000
MAX_QUESTIONS = 160
# Gemini gets a short budget so a slow answer still leaves Jev time to decide.
GEMINI_TIMEOUT_SECONDS = 2.5
RETRYABLE_STATUS_CODES = {408, 425, 429, 500, 502, 503, 504, 529}
# Mirror backend/providers/typesafe.yml. The focused contract test fails if the
# configured supplier tariff changes; review this rate with that catalog entry.
TYPESAFE_INPUT_USD_PER_MILLION = 0.042


def _reported_number(value: Any) -> Optional[float]:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    try:
        number = float(value)
    except (OverflowError, ValueError):
        return None
    return number if math.isfinite(number) and number >= 0 else None


def _raw_usage(response: Optional[httpx.Response]) -> tuple[Optional[int], Optional[int], Optional[float]]:
    if response is None:
        return None, None, None
    try:
        body = response.json()
    except (ValueError, UnicodeError):
        return None, None, None
    if not isinstance(body, dict):
        return None, None, None
    usage = body.get("usage")
    if not isinstance(usage, dict) and isinstance(body.get("data"), dict):
        usage = body["data"].get("usage")  # OpenMates cloud wraps the decision in `data`
    if not isinstance(usage, dict):
        return None, None, None
    def tokens(name: str) -> Optional[int]:
        value = usage.get(name)
        return value if type(value) is int and value >= 0 else None
    return tokens("input_tokens"), tokens("output_tokens"), _reported_number(usage.get("cost"))


def _reported_credits(response: Optional[httpx.Response]) -> Optional[int]:
    """Credits the OpenMates cloud charged for one decision (None when unreported)."""
    if response is None:
        return None
    try:
        body = response.json()
    except (ValueError, UnicodeError):
        return None
    if not isinstance(body, dict):
        return None
    charged = body.get("credits_charged")
    data = body.get("data")
    usage = data.get("usage") if isinstance(data, dict) else None
    credits = usage.get("credits") if isinstance(usage, dict) else charged
    return credits if type(credits) is int and credits >= 0 else None


class DecisionProviderError(RuntimeError):
    """Base error for a typed decision request."""


class DecisionProviderUnavailable(DecisionProviderError):
    """The provider or credentials were unavailable after bounded retries."""


def _refused_fields(response: httpx.Response) -> list[str]:
    """Field paths the cloud named in a 422 (content-free; values are never echoed)."""
    try:
        body = response.json()
    except ValueError:
        return []
    detail = body.get("detail") if isinstance(body, dict) else None
    fields = detail.get("fields") if isinstance(detail, dict) else None
    return [str(field)[:120] for field in fields[:5]] if isinstance(fields, list) else []


class DecisionRequestTooLarge(DecisionProviderError):
    """The bounded state exceeds the conservative Jev input budget."""


class DecisionResponseInvalid(DecisionProviderError):
    """The provider response did not match the requested decision contract."""


class JevDecisionClient:
    """Evaluate through TypeSafe first; fall back only on provider unavailability."""

    def __init__(
        self,
        *,
        secrets_manager: Optional[SecretsManager],
        model: str = DEFAULT_JEV_MODEL,
        http_client: Optional[httpx.AsyncClient] = None,
        timeout_seconds: float = 3.0,
        max_retries: int = 1,
        endpoint: Optional[str] = None,
        provider: Optional[Literal["typesafe", "openrouter", "openmates"]] = None,
        telemetry_task_id: Optional[str] = None,
        telemetry_purpose: Optional[str] = None,
        accounting: Optional[list[dict[str, Any]]] = None,
        allow_gemini: bool = True,
        enable_test_fixtures: bool = True,
    ) -> None:
        self._secrets_manager = secrets_manager
        self._allow_gemini = allow_gemini
        self._enable_test_fixtures = enable_test_fixtures
        self._model = model
        self._http_client = http_client
        self._timeout_seconds = timeout_seconds
        self._max_retries = max(0, max_retries)
        self._telemetry_task_id = telemetry_task_id
        self._telemetry_purpose = telemetry_purpose
        self._accounting = accounting
        if provider is not None and provider not in SUPPORTED_PROVIDERS:
            raise ValueError("Unsupported Jev provider")
        if endpoint is not None or provider is not None:
            selected = provider or ("openrouter" if endpoint == OPENROUTER_DECISIONS_URL else "typesafe")
            self._providers = (selected,)
        else:
            # Own keys first; the cloud only exists as a provider on self-hosted instances.
            self._providers = (("typesafe", OPENMATES_PROVIDER, "openrouter") if cloud_enabled()
                               else ("typesafe", "openrouter"))
        self._endpoint = endpoint

    def _log_cost_attempt(self, *, provider: str, model: str, status: Optional[int],
                          response: Optional[httpx.Response], success: bool) -> None:
        if self._accounting is not None:
            input_tokens, output_tokens, _ = _raw_usage(response)
            entry = {"provider": provider, "input_tokens": input_tokens,
                     "output_tokens": output_tokens, "success": success, "http_status": status}
            if provider == OPENMATES_PROVIDER:
                entry["credits"] = _reported_credits(response)
            self._accounting.append(entry)
        if not self._telemetry_task_id:
            return
        try:
            input_tokens, output_tokens, reported_cost = _raw_usage(response)
            derived_cost = (input_tokens * TYPESAFE_INPUT_USD_PER_MILLION / 1_000_000
                            if provider == "typesafe" and success and input_tokens is not None else None)
            # OpenRouter documents usage.cost in USD. TypeSafe's similarly named
            # field has no verified unit, so use only its catalog tariff.
            router_cost = reported_cost if provider == "openrouter" else None
            supplier_cost = router_cost if router_cost is not None else derived_cost
            logger.info("LLM_JEV_COST %s", json.dumps({
                "task_id": self._telemetry_task_id,
                "purpose": self._telemetry_purpose,
                "inference_host": provider,
                "model_id": model,
                "http_status": status,
                "success": success,
                "input_tokens": input_tokens,
                "output_tokens": output_tokens,
                "supplier_cost_usd": supplier_cost,
                "supplier_cost_complete": router_cost is not None or (success and derived_cost is not None),
                "supplier_cost_source": ("provider_reported" if router_cost is not None
                                         else "configured_rate" if derived_cost is not None else None),
                **({"openmates_credits": _reported_credits(response)} if provider == OPENMATES_PROVIDER else {}),
            }, sort_keys=True))
        except Exception:
            # Observability must never change the decision or its fallback path.
            logger.warning("Jev cost telemetry unavailable")

    async def _api_key(self, provider: str) -> str:
        _, secret_path, secret_key, environment_key = PROVIDER_SETTINGS[provider]
        value: Optional[str] = None
        if self._secrets_manager is not None:
            try:
                value = await self._secrets_manager.get_secret(
                    secret_path=secret_path,
                    secret_key=secret_key,
                )
            except Exception:
                logger.warning("Jev %s credentials unavailable from Vault; checking environment fallback", provider)
        cleaned = value.strip().strip('"').strip() if value else ""
        cleaned = cleaned or (os.getenv(environment_key) or "").strip().strip('"').strip()
        if not cleaned:
            raise DecisionProviderUnavailable(f"Jev {provider} API key is not configured")
        return cleaned

    @staticmethod
    def _validate_request(state: Any, questions: Mapping[str, Mapping[str, Any]]) -> int:
        if not questions:
            raise DecisionProviderError("at least one decision question is required")
        if len(questions) > MAX_QUESTIONS:
            raise DecisionRequestTooLarge(f"decision request exceeds {MAX_QUESTIONS} questions")
        try:
            serialized_state = json.dumps(state, ensure_ascii=False, separators=(",", ":"))
        except (TypeError, ValueError) as exc:
            raise DecisionProviderError("decision state is not JSON serializable") from exc
        if len(serialized_state) > MAX_SERIALIZED_STATE_CHARS:
            raise DecisionRequestTooLarge(
                f"decision state exceeds {MAX_SERIALIZED_STATE_CHARS} serialized characters"
            )
        for question_id, question in questions.items():
            if not question_id or not isinstance(question, Mapping):
                raise DecisionProviderError("decision question ids and definitions must be mappings")
            question_type = question.get("type")
            if question_type not in {"choice", "noul", "score"}:
                raise DecisionProviderError(f"unsupported question type for {question_id}")
            if "instructions" not in question:
                raise DecisionProviderError(f"missing instructions for {question_id}")
        try:
            request_size = len(
                json.dumps(
                    {"state": state, "questions": questions},
                    ensure_ascii=False,
                    separators=(",", ":"),
                )
            )
        except (TypeError, ValueError) as exc:
            raise DecisionProviderError("decision questions are not JSON serializable") from exc
        if request_size > MAX_SERIALIZED_REQUEST_CHARS:
            raise DecisionRequestTooLarge(
                f"decision request exceeds {MAX_SERIALIZED_REQUEST_CHARS} serialized characters"
            )
        try:
            estimated_tokens = estimate_request_tokens(state, questions)
        except ImportError as exc:
            raise DecisionProviderUnavailable("Jev input tokenizer is unavailable") from exc
        if estimated_tokens > MAX_ESTIMATED_INPUT_TOKENS:
            raise DecisionRequestTooLarge(
                f"decision request exceeds {MAX_ESTIMATED_INPUT_TOKENS} estimated input tokens"
            )
        return estimated_tokens

    async def evaluate(
        self,
        *,
        state: Any,
        questions: Mapping[str, Mapping[str, Any]],
        assets: Optional[Mapping[str, Mapping[str, Any]]] = None,
    ) -> DecisionResponse:
        validated_assets = None
        providers = self._providers
        if assets:
            try:
                parsed_assets = TypeAdapter(DecisionAssets).validate_python(dict(assets))
                validate_asset_references(parsed_assets, state, questions)
            except (ValidationError, ValueError):
                raise DecisionProviderError("Jev image assets are invalid") from None
            providers = tuple(name for name in providers if name in IMAGE_PROVIDERS)
            if not providers:
                raise DecisionProviderError("Jev image decisions require the direct TypeSafe provider")
            validated_assets = {key: asset.model_dump() for key, asset in parsed_assets.items()}
        estimated_tokens = self._validate_request(state, questions)
        if self._enable_test_fixtures:
            from backend.apps.ai.testing.mercury_routing_fixture import active as mercury_fixture_active

            if mercury_fixture_active():
                from backend.apps.ai.testing.mercury_routing_fixture import jev_response
                from backend.shared.testing.mock_context import record_blocked_provider_call, record_cache_hit

                fixture = jev_response(state, questions, self._model)
                if fixture is None:
                    record_blocked_provider_call()
                    raise DecisionProviderUnavailable("Mercury routing replay has no decision fixture for this request")
                record_cache_hit()
                return fixture
            from backend.apps.ai.testing.slides_focus_fixture import active as slides_focus_fixture_active

            if slides_focus_fixture_active():
                from backend.apps.ai.testing.slides_focus_fixture import jev_response as slides_focus_jev_response
                from backend.shared.testing.mock_context import record_blocked_provider_call, record_cache_hit

                fixture = slides_focus_jev_response(state, questions, self._model)
                if fixture is None:
                    record_blocked_provider_call()
                    raise DecisionProviderUnavailable("Slides focus replay has no decision fixture for this request")
                record_cache_hit()
                return fixture
            from backend.apps.ai.testing.diagram_html_fixture import active as diagram_fixture_active

            if diagram_fixture_active():
                from backend.apps.ai.testing.diagram_html_fixture import jev_response
                from backend.shared.testing.mock_context import record_blocked_provider_call, record_cache_hit

                fixture = jev_response(state, questions, self._model)
                if fixture is None:
                    record_blocked_provider_call()
                    raise DecisionProviderUnavailable("Diagram replay has no decision fixture for this request")
                record_cache_hit()
                return fixture
        owns_client = self._http_client is None
        client = self._http_client or httpx.AsyncClient(timeout=self._timeout_seconds, verify=default_tls_context())
        try:
            gemini = await self._try_gemini(client, state, questions, validated_assets, None)
            if gemini is not None:
                return gemini
            last_error: Optional[DecisionProviderUnavailable] = None
            for provider in providers:
                try:
                    result = await self._evaluate_provider(client, provider, state, questions, validated_assets)
                except DecisionProviderUnavailable as exc:
                    last_error = exc
                    logger.warning("Jev %s unavailable", provider)
                    continue
                logger.info("Jev decision completed: provider=%s estimated_input_tokens=%d input_tokens=%d questions=%d",
                            provider, estimated_tokens, result.usage.input_tokens, len(questions))
                self._log_decided(result, provider)
                return result
            raise last_error or DecisionProviderUnavailable("No Jev provider is configured")
        finally:
            if owns_client:
                await client.aclose()

    async def evaluate_with_images(
        self, *, state: Any, questions: Mapping[str, Mapping[str, Any]],
        images: Mapping[str, bytes],
    ) -> DecisionResponse:
        """Evaluate bounded, prepared JPEG assets through TypeSafe's image contract.

        Image support is opt-in and does not change ordinary text decisions or
        model selection. No image is forwarded to the text-only router fallback.
        Callers must authorize private inputs before calling this method.
        See https://docs.typesafe.ai/images (verified 2026-10-19).
        """
        image_providers = tuple(name for name in self._providers if name in IMAGE_PROVIDERS)
        if self._endpoint not in (None, TYPESAFE_DECISIONS_URL) or not image_providers:
            raise DecisionProviderUnavailable("Image decisions require the TypeSafe endpoint")
        text_tokens = self._validate_request(state, questions)
        if not images or len(images) > 18:
            raise DecisionRequestTooLarge("image decisions require 1-18 prepared images")
        from io import BytesIO
        from PIL import Image

        serialized = json.dumps({"state": state, "questions": questions})
        image_tokens = 0
        for reference, content in images.items():
            if (not isinstance(reference, str) or not 32 <= len(reference) <= 128
                    or serialized.count(reference) != 1 or not isinstance(content, bytes)
                    or not 0 < len(content) <= 256 * 1024):
                raise DecisionRequestTooLarge("invalid prepared image asset")
            try:
                with Image.open(BytesIO(content)) as image:
                    if image.format != "JPEG" or image.size != (336, 336):
                        raise ValueError("unsupported prepared image")
                    image.verify()
            except Exception as exc:
                raise DecisionProviderError("invalid prepared JPEG asset") from exc
            # 336x336 / 14x14 patches, plus conservative framing headroom.
            image_tokens += 600
        if text_tokens + image_tokens > MAX_ESTIMATED_INPUT_TOKENS:
            raise DecisionRequestTooLarge("image decision exceeds the input token budget")
        assets = {reference: {"type": "image", "format": "jpg",
                              "data_base64": base64.b64encode(content).decode("ascii")}
                  for reference, content in images.items()}
        owns_client = self._http_client is None
        client = self._http_client or httpx.AsyncClient(timeout=self._timeout_seconds, verify=default_tls_context())
        try:
            gemini = await self._try_gemini(client, state, questions, None,
                                            {reference: (content, "jpg") for reference, content in images.items()})
            if gemini is not None:
                return gemini
            # The provider's experimental image schema is not documented by the
            # OpenRouter fallback; do not disclose private images to it on error.
            last_error: Optional[DecisionProviderUnavailable] = None
            for provider in image_providers:
                try:
                    result = await self._evaluate_provider(client, provider, state, questions, assets=assets)
                except DecisionProviderUnavailable as exc:
                    last_error = exc
                    logger.warning("Jev %s unavailable for an image decision", provider)
                    continue
                self._log_decided(result, provider)
                return result
            raise last_error or DecisionProviderUnavailable("No image decision provider is configured")
        finally:
            if owns_client:
                await client.aclose()

    def _gemini_routed(self) -> bool:
        """Gemini answers first only for a routed purpose and an unpinned default-Jev client."""
        from backend.shared.providers.typesafe.routing import gemini_first

        return (self._allow_gemini and self._endpoint is None and self._providers in (("typesafe", "openrouter"), ("typesafe", OPENMATES_PROVIDER, "openrouter"))
                and self._model == DEFAULT_JEV_MODEL and gemini_first(self._telemetry_purpose))

    async def _try_gemini(self, client: httpx.AsyncClient, state: Any, questions: Mapping[str, Mapping[str, Any]],
                          assets: Optional[Mapping[str, Mapping[str, Any]]],
                          images: Optional[Mapping[str, tuple[bytes, str]]]) -> Optional[DecisionResponse]:
        """Gemini's answer, or None so Jev decides (logged with the reason)."""
        if not self._gemini_routed():
            return None
        from backend.shared.providers.google.decisions import (
            GeminiDecisionClient, GeminiDecisionError, images_from_assets)

        gemini = GeminiDecisionClient(secrets_manager=self._secrets_manager,
                                      timeout_seconds=min(self._timeout_seconds, GEMINI_TIMEOUT_SECONDS),
                                      telemetry_task_id=self._telemetry_task_id,
                                      telemetry_purpose=self._telemetry_purpose)
        try:
            result = await gemini.evaluate(client, state=state, questions=questions,
                                           images=images if images is not None else images_from_assets(assets))
        except GeminiDecisionError as exc:
            logger.warning("Decision fallback to Jev: purpose=%s reason=%s", self._telemetry_purpose, exc.reason)
            return None
        self._log_decided(result, result.provider or "google_ai_studio")
        return result

    def _log_decided(self, result: DecisionResponse, provider: str) -> None:
        logger.info("Decision decided: purpose=%s model=%s provider=%s task=%s",
                    self._telemetry_purpose, result.model, provider, self._telemetry_task_id)

    async def _evaluate_provider(
        self, client: httpx.AsyncClient, provider: str, state: Any,
        questions: Mapping[str, Mapping[str, Any]],
        assets: Optional[dict[str, Any]] = None,
    ) -> DecisionResponse:
        if provider == OPENMATES_PROVIDER:
            return await self._evaluate_openmates(client, state, questions, assets)
        api_key = await self._api_key(provider)
        model = self._model
        pinned_models = {DEFAULT_JEV_MODEL: TYPESAFE_MODEL, "typesafe/jev-1.13": "jev-1.13.0"}
        if provider == "typesafe" and model in pinned_models:
            model = pinned_models[model]
        elif provider == "openrouter" and model in pinned_models.values():
            model = next(public for public, pinned in pinned_models.items() if pinned == model)
        payload = {"model": model, "state": state, "questions": dict(questions)}
        headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
        if assets:
            payload["assets"] = assets
            headers["TypeSafe-Danger-Zone-Images"] = "true"
        if provider == "openrouter":
            headers.update({"HTTP-Referer": "https://openmates.org", "X-Title": "OpenMates decision processing"})
        endpoint = self._endpoint or PROVIDER_SETTINGS[provider][0]
        for attempt in range(self._max_retries + 1):
            try:
                request_started = time.monotonic()
                response = await client.post(endpoint, headers=headers, json=payload, timeout=self._timeout_seconds)
                # Content-free timing: separates provider time from routing work (TASK-9482).
                logger.info("Jev decision call provider=%s questions=%d status=%s elapsed_ms=%.1f",
                            provider, len(questions), response.status_code,
                            (time.monotonic() - request_started) * 1000)
            except (httpx.TimeoutException, httpx.TransportError) as exc:
                self._log_cost_attempt(provider=provider, model=model, status=None, response=None, success=False)
                if attempt >= self._max_retries:
                    raise DecisionProviderUnavailable(f"Jev {provider} transport unavailable") from exc
                await asyncio.sleep(0.05 * (2**attempt))
                continue

            if response.status_code >= 400:
                self._log_cost_attempt(provider=provider, model=model, status=response.status_code,
                                       response=response, success=False)

            if response.status_code >= 400 and _is_context_overflow(response):
                raise DecisionRequestTooLarge("Jev provider rejected the input context size")
            if response.status_code in {401, 403}:
                raise DecisionProviderUnavailable(f"Jev {provider} credentials rejected")
            if response.status_code in RETRYABLE_STATUS_CODES:
                if attempt >= self._max_retries:
                    raise DecisionProviderUnavailable(
                        f"Jev {provider} unavailable with status {response.status_code}")
                retry_after = response.headers.get("Retry-After")
                try:
                    delay = min(max(float(retry_after or 0.05 * (2**attempt)), 0.01), 0.5)
                except ValueError:
                    delay = min(0.05 * (2**attempt), 0.5)
                await asyncio.sleep(delay)
                continue
            if response.status_code >= 400:
                raise DecisionProviderError(f"Jev request rejected with status {response.status_code}")
            try:
                parsed = DecisionResponse.model_validate(response.json())
            except (ValueError, ValidationError) as exc:
                self._log_cost_attempt(provider=provider, model=model, status=response.status_code,
                                       response=response, success=False)
                raise DecisionResponseInvalid("Jev returned an invalid decision response") from exc
            if set(questions) - set(parsed.answers):
                self._log_cost_attempt(provider=provider, model=model, status=response.status_code,
                                       response=response, success=False)
                raise DecisionResponseInvalid("Jev response omitted requested answers")
            self._log_cost_attempt(provider=provider, model=model, status=response.status_code,
                                   response=response, success=True)
            parsed.provider = provider
            return parsed
        raise DecisionProviderUnavailable("Jev request did not complete")

    async def _evaluate_openmates(
        self, client: httpx.AsyncClient, state: Any, questions: Mapping[str, Mapping[str, Any]],
        assets: Optional[dict[str, Any]],
    ) -> DecisionResponse:
        """Ask the OpenMates cloud's decide skill; the cloud picks and prices the model."""
        settings = await load_cloud_settings(self._secrets_manager)
        if settings is None:
            raise DecisionProviderUnavailable("Jev openmates API key is not configured")
        payload: dict[str, Any] = {"state": state, "questions": dict(questions)}
        if assets:
            payload["assets"] = assets
        endpoint = self._endpoint or settings.url(DECIDE_PATH)
        model = "openmates/decide"
        for attempt in range(self._max_retries + 1):
            try:
                response = await client.post(endpoint, headers=settings.headers(), json=payload,
                                             timeout=self._timeout_seconds)
            except (httpx.TimeoutException, httpx.TransportError) as exc:
                self._log_cost_attempt(provider=OPENMATES_PROVIDER, model=model, status=None,
                                       response=None, success=False)
                if attempt >= self._max_retries:
                    raise DecisionProviderUnavailable("Jev openmates transport unavailable") from exc
                await asyncio.sleep(0.05 * (2**attempt))
                continue
            if response.status_code >= 400:
                self._log_cost_attempt(provider=OPENMATES_PROVIDER, model=model,
                                       status=response.status_code, response=response, success=False)
                cloud_error = classify_error(response.status_code, response.content)
                if response.status_code in RETRYABLE_STATUS_CODES and attempt < self._max_retries:
                    await asyncio.sleep(min(0.05 * (2**attempt), 0.5))
                    continue
                # Auth, device, scope, credit, size and rate problems all let the next provider try.
                logger.warning("Jev openmates declined: %s", cloud_error.user_message)
                if response.status_code == 422:
                    refused_paths = _refused_fields(response)
                    logger.warning("Jev openmates 422 at paths: %s", refused_paths)
                await record_cloud_result(cloud_error)
                raise DecisionProviderUnavailable(f"Jev openmates unavailable: {cloud_error.kind}")
            try:
                parsed = self._parse_openmates_decision(response.json())
            except (ValueError, ValidationError) as exc:
                self._log_cost_attempt(provider=OPENMATES_PROVIDER, model=model,
                                       status=response.status_code, response=response, success=False)
                raise DecisionResponseInvalid("OpenMates returned an invalid decision response") from exc
            if set(questions) - set(parsed.answers):
                self._log_cost_attempt(provider=OPENMATES_PROVIDER, model=model,
                                       status=response.status_code, response=response, success=False)
                raise DecisionResponseInvalid("OpenMates response omitted requested answers")
            self._log_cost_attempt(provider=OPENMATES_PROVIDER, model=model,
                                   status=response.status_code, response=response, success=True)
            parsed.provider = OPENMATES_PROVIDER
            await record_cloud_result(None)
            return parsed
        raise DecisionProviderUnavailable("Jev openmates request did not complete")

    @staticmethod
    def _parse_openmates_decision(body: Any) -> DecisionResponse:
        """Map `{success, data: DecideResponse}` (or a bare DecideResponse) to a DecisionResponse."""
        if not isinstance(body, dict):
            raise ValueError("decision body is not an object")
        inner = body.get("data") if isinstance(body.get("data"), dict) else body
        if body.get("success") is False or inner.get("success") is False or "answers" not in inner:
            raise ValueError("decision was not successful")
        usage = inner.get("usage") if isinstance(inner.get("usage"), dict) else {}
        return DecisionResponse.model_validate({
            "model": inner.get("model") or "openmates/decide",
            "answers": inner["answers"],
            "usage": DecisionUsage(input_tokens=usage.get("input_tokens") or 0,
                                   output_tokens=usage.get("output_tokens") or 0).model_dump(),
        })

    async def health_check(self) -> bool:
        """Check credentials without incurring an inference charge."""
        for provider in self._providers:
            try:
                if provider == OPENMATES_PROVIDER:
                    if await load_cloud_settings(self._secrets_manager) is None:
                        continue
                    return True
                await self._api_key(provider)
                return True
            except DecisionProviderUnavailable:
                continue
        return False


def _is_context_overflow(response: httpx.Response) -> bool:
    """Classify size errors without retaining or logging private provider text."""
    if response.status_code == 413:
        return True
    if response.status_code not in {400, 422, 500, 502, 503}:
        return False
    try:
        body = response.json()
    except ValueError:
        return False
    # OpenRouter reports {"error": ...}; TypeSafe reports {"detail": {"error_type": ...}}.
    if not isinstance(body, dict) or not ("error" in body or "detail" in body):
        return False
    error = json.dumps(body.get("error", body.get("detail")), ensure_ascii=False)[:8_000].lower()
    return any(marker in error for marker in (
        "context_length_exceeded", "context_window_exceeded", "input_too_long",
        "request_too_large", "maximum context", "context length", "context window",
        "too many tokens", "input token limit", "token limit exceeded",
        "max_tokens_exceeded",
    ))
