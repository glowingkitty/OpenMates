"""Client log upload batches accept up to 200 entries, the size clients send.

The web forwarder and the Apple app send batches of up to 200 entries; a
second, stricter check once refused anything above 50, so whole uploads were
lost (HTTP 422) and the phone's diagnostics never arrived.
"""

import pytest
from pydantic import ValidationError

from backend.core.api.app.routes.admin_client_logs import ClientLogsRequest
from backend.core.api.app.routes.client_logs_ephemeral import EphemeralClientLogsRequest
from backend.core.api.app.routes.e2e_api import E2EClientLogsRequest

PSEUDONYM = "00000000-0000-4000-8000-000000000000"


def _entries(count: int, level: str = "warn") -> list[dict]:
    return [{"timestamp": 1_700_000_000_000 + index, "level": level, "message": "synthetic"} for index in range(count)]


# contract-test: direct surface=rest_api assertions=issue-reporting.logs.role-aware-forwarding
def test_admin_batch_of_200_is_accepted_and_201_refused() -> None:
    assert len(ClientLogsRequest(logs=_entries(200)).logs) == 200
    with pytest.raises(ValidationError):
        ClientLogsRequest(logs=_entries(201))


# contract-test: direct surface=rest_api assertions=issue-reporting.logs.role-aware-forwarding
def test_ephemeral_batch_of_200_is_accepted_and_201_refused() -> None:
    assert len(EphemeralClientLogsRequest(logs=_entries(200), session_pseudonym=PSEUDONYM).logs) == 200
    with pytest.raises(ValidationError):
        EphemeralClientLogsRequest(logs=_entries(201), session_pseudonym=PSEUDONYM)


# contract-test: direct surface=rest_api assertions=issue-reporting.logs.role-aware-forwarding
def test_e2e_batch_of_200_is_accepted_and_201_refused() -> None:
    assert len(E2EClientLogsRequest(run_id="run", logs=_entries(200)).logs) == 200
    with pytest.raises(ValidationError):
        E2EClientLogsRequest(run_id="run", logs=_entries(201))
