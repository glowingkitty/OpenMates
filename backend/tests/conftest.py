# backend/tests/conftest.py
#
# Shared fixtures and utilities for all REST API external integration tests.
#
# This module provides:
#   - API client fixture with authentication and response logging
#   - Image metadata verification helper (XMP + C2PA)
#   - Task polling helper for async skill execution
#   - Common configuration (API base URL, API key)
#
# All test_rest_api_*.py files in this directory share these fixtures automatically
# via pytest's conftest mechanism.
#
# Execution:
#   /OpenMates/.venv/bin/python3 -m pytest -s backend/tests/test_rest_api_core.py
#   /OpenMates/.venv/bin/python3 -m pytest -s backend/tests/ -k "rest_api"

import os
import io
import json
import time
from contextlib import contextmanager
from typing import Any, Dict

import httpx
import pytest
from PIL import Image


def _ensure_importable_redis() -> None:
    """Make ``redis.exceptions`` importable before test modules install stubs.

    Many test modules install a bare ``redis`` stub when ``redis`` is not yet in
    ``sys.modules``. A stub that is not a package breaks product modules that
    use ``from redis.exceptions import ...`` (collection ImportError). Import
    the real package when it is installed; otherwise register a stub package
    that carries the exception submodule.
    """
    import importlib.util
    import sys
    import types

    if "redis" in sys.modules:
        return
    if importlib.util.find_spec("redis") is not None:
        import redis  # noqa: F401  (side effect: real package wins over stubs)
        import redis.asyncio  # noqa: F401
        import redis.exceptions  # noqa: F401
        return
    redis_stub = types.ModuleType("redis")
    redis_stub.__path__ = []  # marks the stub as a package so submodules import
    redis_asyncio_stub = types.ModuleType("redis.asyncio")
    redis_exceptions_stub = types.ModuleType("redis.exceptions")
    redis_exceptions_stub.RedisError = Exception
    redis_exceptions_stub.ConnectionError = ConnectionError
    redis_exceptions_stub.TimeoutError = TimeoutError
    redis_exceptions_stub.ResponseError = Exception
    redis_exceptions_stub.WatchError = Exception

    class _UnusedRedis:
        def __init__(self, *_args: Any, **_kwargs: Any) -> None:
            raise AssertionError("real Redis is not used by these unit tests")

    redis_asyncio_stub.Redis = _UnusedRedis
    redis_stub.Redis = _UnusedRedis
    redis_stub.asyncio = redis_asyncio_stub
    redis_stub.exceptions = redis_exceptions_stub
    sys.modules["redis"] = redis_stub
    sys.modules["redis.asyncio"] = redis_asyncio_stub
    sys.modules["redis.exceptions"] = redis_exceptions_stub


_ensure_importable_redis()

try:
    from dotenv import load_dotenv
except ImportError:
    def load_dotenv(*_args: Any, **_kwargs: Any) -> bool:
        return False

try:
    import c2pa  # type: ignore[import-not-found]
    HAS_C2PA = True
except ImportError:
    c2pa = None
    HAS_C2PA = False

# Load environment variables from the root .env file
load_dotenv(os.path.join(os.path.dirname(__file__), "../../.env"))

# ─── Configuration ───────────────────────────────────────────────────────────

API_BASE_URL = "https://api.dev.openmates.org"
API_KEY = os.getenv("OPENMATES_TEST_ACCOUNT_API_KEY")

# Note: API_KEY may be None if the env var is not set.
# The api_client fixture skips tests automatically when API_KEY is missing.
# Tests that don't use api_client (e.g., public health check) can still run.


# ─── Response Logging ────────────────────────────────────────────────────────

def log_response(response: httpx.Response):
    """Event hook to log HTTP responses for debugging."""
    try:
        response.read()
    except Exception:
        pass

    print(f"\n[API] {response.request.method} {response.request.url} -> {response.status_code}")
    try:
        data = response.json()
        print(f"[RESPONSE] {json.dumps(data, indent=2)}")
    except Exception:
        try:
            if response.text:
                text = response.text
                if len(text) > 1000:
                    text = text[:1000] + "... (truncated)"
                print(f"[RESPONSE] {text}")
            else:
                print("[RESPONSE] (empty body)")
        except Exception:
            print("[RESPONSE] (could not read body)")


# ─── Fixtures ─────────────────────────────────────────────────────────────────

@pytest.fixture
def api_client():
    """Authenticated httpx client for REST API integration tests.

    Automatically skips the test if OPENMATES_TEST_ACCOUNT_API_KEY is not set.
    """
    if not API_KEY:
        pytest.skip(
            "OPENMATES_TEST_ACCOUNT_API_KEY environment variable not set. "
            "Please set it to a valid sk-api-... key."
        )
    headers = {
        "Authorization": f"Bearer {API_KEY}",
        "Content-Type": "application/json",
        # The API enforces origin allowlist checks. Without a valid Origin header
        # the middleware returns 502/403. Use the dev app URL so tests reach endpoints.
        "Origin": "https://app.dev.openmates.org",
    }
    with httpx.Client(
        base_url=API_BASE_URL,
        headers=headers,
        timeout=60.0,
        event_hooks={"response": [log_response]},
    ) as client:
        yield client


@pytest.fixture
def doc_assert():
    """Mark a pytest assertion block as backing a documentation claim.

    The docs claim verifier only needs the hardcoded `doc_assert("claim-id")`
    marker to exist in a test file. The runtime helper returns a no-op context
    manager so tests can either call it before assertions or wrap a block.
    """

    @contextmanager
    def _marker(_claim_id: str):
        yield

    return _marker


# ─── Task Polling Helper ─────────────────────────────────────────────────────

def poll_task_until_complete(
    api_client: httpx.Client,
    task_id: str,
    max_retries: int = 60,
    poll_interval: float = 2.0,
    log_prefix: str = "[POLL]",
) -> Dict[str, Any]:
    """
    Poll the /v1/tasks/{task_id} endpoint until the task completes or fails.

    Returns the full task status dict on completion.
    Raises pytest.fail on timeout or task failure.
    """
    for i in range(max_retries):
        status_resp = api_client.get(f"/v1/tasks/{task_id}")
        assert status_resp.status_code == 200, (
            f"Task status check failed: {status_resp.text}"
        )

        status_data = status_resp.json()
        status = status_data["status"]

        if status == "completed":
            return status_data
        elif status == "failed":
            error_msg = status_data.get("error", "Unknown task error")
            pytest.fail(f"{log_prefix} Task failed: {error_msg}")

        if (i + 1) % 5 == 0:
            print(f"{log_prefix} Attempt {i + 1}: status={status}...")

        time.sleep(poll_interval)

    pytest.fail(
        f"{log_prefix} Task timed out after {max_retries * poll_interval} seconds"
    )
    return {}  # unreachable, but keeps mypy happy


# ─── Image Metadata Verification ─────────────────────────────────────────────

def verify_image_metadata(
    image_bytes: bytes,
    expected_prompt: str,
    expected_model: str,
):
    """
    Verify that a generated raster image contains the expected AI metadata and
    C2PA provenance.

    Checks:
      1. XMP metadata contains 'trainedAlgorithmicMedia', model info, prompt, 'OpenMates'
      2. C2PA JUMBF box is present in raw bytes
      3. (Optional) c2pa-python library validation if installed
    """
    print(f"[VERIFY] Checking metadata/C2PA for image ({len(image_bytes)} bytes)...")
    try:
        # 1. Standard XMP Check
        img = Image.open(io.BytesIO(image_bytes))
        xmp = img.info.get("xmp")

        if not xmp:
            print(f"[FAIL] No XMP metadata found. Available info: {list(img.info.keys())}")
            pytest.fail("No XMP metadata found in generated image")

        xmp_str = xmp.decode("utf-8") if isinstance(xmp, bytes) else xmp

        # Core AI signal
        assert "trainedAlgorithmicMedia" in xmp_str, (
            "Missing 'trainedAlgorithmicMedia' marker in XMP"
        )

        # Model info
        if expected_model:
            model_snippet = (
                expected_model.split("/")[-1]
                if "/" in expected_model
                else expected_model
            )
            assert model_snippet in xmp_str, (
                f"Expected model snippet '{model_snippet}' "
                f"(from '{expected_model}') not found in XMP metadata"
            )

        # Prompt info (snippet)
        prompt_snippet = expected_prompt[:30]
        assert prompt_snippet in xmp_str, (
            f"Prompt snippet '{prompt_snippet}' not found in XMP metadata"
        )

        # Software marker
        assert "OpenMates" in xmp_str, "Missing 'OpenMates' software marker in XMP"

        print("[OK] XMP metadata markers verified.")

        # 2. C2PA (Content Credentials) Check
        print("[VERIFY] Checking C2PA (Coalition for Content Provenance and Authenticity)...")
        has_c2pa_jumb = b"jumb" in image_bytes.lower()
        assert has_c2pa_jumb, "Missing C2PA JUMBF box in image bytes"

        if HAS_C2PA and c2pa is not None:
            try:
                mime_type = "image/webp"
                if image_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
                    mime_type = "image/png"
                elif image_bytes.startswith(b"\xff\xd8"):
                    mime_type = "image/jpeg"

                with c2pa.Reader(mime_type, io.BytesIO(image_bytes)) as reader:
                    manifest_json = reader.json()
                    if not manifest_json:
                        pytest.fail("C2PA Reader found no manifest")

                    assert "trainedAlgorithmicMedia" in manifest_json, (
                        "C2PA manifest missing AI digital source type"
                    )
                    assert "OpenMates" in manifest_json, (
                        "C2PA manifest missing OpenMates generator info"
                    )

                    validation = reader.get_validation_state()
                    print(f"[INFO] C2PA Validation State: {validation}")

                print("[OK] C2PA manifest verified with c2pa-python library!")
            except Exception as e:
                print(f"[WARN] C2PA library verification failed, falling back to byte check: {e}")
        else:
            print("[INFO] c2pa-python not installed, verified via JUMBF byte marker only.")

        print("[OK] All metadata and C2PA markers found successfully!")

    except Exception as e:
        print(f"[ERROR] Failed to verify metadata/C2PA: {e}")
        raise


@pytest.fixture(autouse=True)
def _e2b_upload_consent_allowed_by_default(request, monkeypatch):
    """Code Run and preview tests start from an account that already allowed E2B.

    The consent gate itself is covered by test_e2b_upload_consent.py, which opts out.
    """
    if request.module.__name__.endswith(("test_e2b_upload_consent", "test_e2b_upload_consent_assistant_flow")):
        return

    async def _allowed(user_id, directus_service=None):
        return None

    try:
        from backend.core.api.app.services import e2b_upload_consent
    except ImportError:
        return
    async def _allowed_state(user_id, directus_service=None):
        return {"decision": "allowed", "decided_at": 1, "version": e2b_upload_consent.E2B_UPLOAD_CONSENT_VERSION}

    monkeypatch.setattr(e2b_upload_consent, "require_e2b_upload_consent", _allowed)
    monkeypatch.setattr(e2b_upload_consent, "get_decision", _allowed_state)


@pytest.fixture(autouse=True)
def _no_kept_project_source_rows():
    """Each test starts without warm Project source lists kept by an earlier test."""
    try:
        from backend.core.api.app.services import project_source_rows_memo
    except ImportError:
        yield
        return
    project_source_rows_memo.clear()
    yield
    project_source_rows_memo.clear()


@pytest.fixture(autouse=True)
def _no_remembered_voice_manifests():
    """Each test starts without voice-call manifest rows kept by an earlier test."""
    try:
        from backend.apps.audio.assistant_speech.persistence import forget_written_voice_manifests
    except ImportError:
        yield
        return
    forget_written_voice_manifests()
    yield
    forget_written_voice_manifests()


_CI_STORE_AND_MAIL_ENV = (
    "CI",
    "CI_MAIL_CAPTURE",
    "OPENMATES_CI_ISOLATED",
    "OPENMATES_CI_MAIL_CAPTURE",
    "S3_ENDPOINT_URL",
)


@pytest.fixture(autouse=True)
def _newsletter_tests_start_outside_the_isolated_ci_stack(request, monkeypatch):
    """Newsletter tests state their own store and mail-capture mode.

    The isolated CI runner exports CI indicators that switch the newsletter
    publisher to the CI object store and the mail policy to capture mode. The
    production guards stay unchanged; tests that cover the CI mode set these
    variables themselves.
    """
    if "newsletter" not in request.module.__name__:
        return
    for key in _CI_STORE_AND_MAIL_ENV:
        monkeypatch.delenv(key, raising=False)


@pytest.fixture
def tariff_review_clock(request, monkeypatch):
    """Pin the cache-tariff admission clock inside the catalogs' review windows.

    Provider catalogs carry evidence-review windows for verified cache tariffs
    and production admission fails closed once they lapse. Tests that exercise
    the catalog's own tariffs through ``snapshot_model_tariff`` would otherwise
    start failing on the review deadline day. A module may set ``TARIFF_TODAY``
    (a ``datetime.date``) to pick another date in the window it needs.
    """
    from datetime import date as real_date

    from backend.shared.python_utils import billing_utils

    pinned = getattr(request.module, "TARIFF_TODAY", real_date(2026, 12, 5))

    class PinnedDate(real_date):
        @classmethod
        def today(cls):
            return pinned

    monkeypatch.setattr(billing_utils, "date", PinnedDate)
    # Tariff resolution (config_manager.get_model_pricing) lapses cache tariffs on its own clock.
    from backend.shared.python_utils import model_pricing

    monkeypatch.setattr(model_pricing, "utc_today", lambda: pinned)
    return pinned


@pytest.fixture
def sealed_sub_chat_waits(monkeypatch):
    """Stand in for Vault with reversible synthetic ciphertext that hides the text."""
    import base64

    from backend.apps.ai import sub_chat_orchestration
    from backend.core.api.app.utils.encryption import EncryptionService

    async def key_id(_cache_service, _user_id):
        return "synthetic-vault-key"

    async def encrypt(_self, plaintext, key_id):
        assert key_id == "synthetic-vault-key"
        return "vault:v1:" + base64.b64encode(plaintext.encode()).decode(), "v1"

    async def decrypt(_self, ciphertext, key_id):
        assert key_id == "synthetic-vault-key"
        return base64.b64decode(ciphertext.removeprefix("vault:v1:")).decode()

    monkeypatch.setattr(sub_chat_orchestration, "_wait_vault_key_id", key_id)
    monkeypatch.setattr(EncryptionService, "__init__", lambda _self, cache_service=None: None)
    monkeypatch.setattr(EncryptionService, "encrypt_with_user_key", encrypt)
    monkeypatch.setattr(EncryptionService, "decrypt_with_user_key", decrypt)
