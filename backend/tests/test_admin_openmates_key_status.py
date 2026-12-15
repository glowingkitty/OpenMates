# contract-test-file: infrastructure
# backend/tests/test_admin_openmates_key_status.py
#
# Purpose: the admin-only key status route of a self-hosted server shows a hint
# of the OpenMates API key, never the key or its decryption suffix.
# Architecture: docs/architecture/ai/self-host-openmates-cloud-key.md

import pytest

try:
    from backend.core.api.app.routes.admin import openmates_key_hint
except ImportError as exc:
    pytest.skip(f"Backend API dependencies not installed: {exc}", allow_module_level=True)

# Not a real key: placeholder bearer and suffix with the API key prefix.
PLACEHOLDER = "sk-api-" + "placeholderbearer7Qm2" + "." + "placeholdersuffix"


# contract-test: supporting surface=rest_api assertions=self-host-cloud-key.status.admin-visible
def test_hint_shows_only_the_last_four_bearer_characters():
    hint = openmates_key_hint(PLACEHOLDER)
    assert hint == "sk-api-…7Qm2"
    assert "placeholder" not in hint and "suffix" not in hint


# contract-test: supporting surface=rest_api assertions=self-host-cloud-key.status.admin-visible
def test_short_keys_get_no_characters_at_all():
    assert openmates_key_hint("sk-api-" + "ab") == "sk-api-…"
