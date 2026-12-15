"""Verify that only large Project searches ask Jev to narrow their scope."""

from types import SimpleNamespace

import pytest

from backend.apps.ai.processing import project_folder_scope
from backend.apps.ai.processing.jev_decisions import NoulAnswer
from backend.core.api.app.services.project_sandbox_service import ProjectSandboxService


@pytest.mark.asyncio
@pytest.mark.parametrize(("scores", "expected"), [
    ((.02, .95), "reports"),
    ((.05, .71), "reports"),
    ((.05, .65), None),
    ((.30, .95), None),
    ((.85, .95), None),
    ((.05, .02), None),
])
# contract-test: supporting surface=rest_api assertions=projects.sandbox.target-first
async def test_folder_choice_is_returned_only_when_confident_and_listed(monkeypatch, scores, expected):
    async def evaluate(**kwargs):
        assert kwargs["state"]["folder_options"] == ["archive", "reports"]
        return SimpleNamespace(answers={
            f"folder_{index}": NoulAnswer(type="noul", noul=score)
            for index, score in enumerate(scores)
        })

    monkeypatch.setattr(project_folder_scope, "evaluate_jev_decisions", evaluate)
    chosen = await project_folder_scope.choose_search_folder(
        query="Q3 revenue report", folder_labels=["archive", "reports"], model_id="jev",
        secrets_manager=None, trace_id=None,
    )
    assert chosen == expected


# contract-test: supporting surface=rest_api assertions=projects.sandbox.target-first
@pytest.mark.asyncio
@pytest.mark.parametrize("large", [False, True])
async def test_search_loads_policy_before_narrowing_and_preserves_ordinary_loading(monkeypatch, large):
    ids = [f"file-{index}" for index in range(501 if large else 3)]

    async def list_items(*args, **kwargs):
        return [{"target_id_hash": identity} for identity in ids]

    cache = SimpleNamespace()
    directus = SimpleNamespace(project=SimpleNamespace(list_items=list_items))
    service = ProjectSandboxService(cache, directus)
    calls = []

    async def rpc(path, body, **kwargs):
        calls.append((path, body))
        if path == "/v1/file-ids":
            result = {"embed_ids": ids, "scoped": False}
            if large:
                assert body["plan_large_search"] is True
                result.update(search_policy_ids=[ids[0]], search_manifest_ids=ids)
            else:
                assert "plan_large_search" not in body
            return result
        if path == "/v1/search-scope":
            assert large and calls[1] == ("heads", [ids[0]])
            return {"embed_ids": [ids[1]]} if body.get("folder") else {"folders": ["reports"]}
        assert path == "/v1/baseline" and not large
        return {}

    async def sync_heads(*args, **kwargs):
        calls.append(("heads", args[-1]))
        return []

    async def choose(**kwargs):
        assert large
        return "reports"

    monkeypatch.setattr(service, "_sync_heads", sync_heads)
    monkeypatch.setattr(project_folder_scope, "choose_search_folder", choose)
    scope = project_folder_scope.ProjectSearchScope("Q3 revenue report", "jev")
    assert not await service._sync_in("user", "project", None, SimpleNamespace(call=rpc),
                                      None, None, search_scope=scope)
    heads = [payload for step, payload in calls if step == "heads"]
    expected_heads = [[ids[0]], [ids[1]]] if large else [ids]
    assert heads == expected_heads
    assert scope.folder == ("reports" if large else None)
