"""The send inventory revision hashes the Project key wrapper list, so reads keep one order."""
# contract-test-file: infrastructure

import pytest

from backend.core.api.app.services.directus.project_methods import ProjectMethods


class _RecordingDirectus:
    def __init__(self) -> None:
        self.requests: list[tuple[str, dict]] = []

    async def get_items(self, collection: str, params: dict | None = None, **_kwargs):
        self.requests.append((collection, dict(params or {})))
        return []


@pytest.mark.anyio
async def test_project_wrappers_are_read_in_a_stable_order():
    directus = _RecordingDirectus()

    await ProjectMethods(directus).list_project_key_wrappers("user-1", "project-1", strict=True)

    (_collection, params), = [r for r in directus.requests if r[0] == "project_key_wrappers"]
    assert params["sort"] == "created_at,id"
