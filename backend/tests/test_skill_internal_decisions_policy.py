"""Skill-internal decision steps follow the user's AI settings (no network, fakes only)."""

from __future__ import annotations


import pytest

from backend.apps.ai.utils import internal_decisions
from backend.apps.code.skills import get_docs_skill
from backend.apps.shopping import visual_ranking as visual
from backend.shared.providers.typesafe.client import DecisionProviderUnavailable
from backend.shared.providers.typesafe.models import DecisionResponse
from backend.shared.python_utils import search_relevance
from backend.shared.python_utils.internal_llm_policy import (
    InternalLlmPolicy,
    policy_from_skill_kwargs,
)

from backend.tests.provider_catalogue_support import repo_provider_catalogue  # noqa: F401 - pytest fixture

pytestmark = pytest.mark.usefixtures("repo_provider_catalogue")

JEV_OFF = InternalLlmPolicy(disabled_ai_models=frozenset({"jev-1.14"}))
USER_MODEL = InternalLlmPolicy(complex_model="example/big-model")


def _score(value: float) -> dict:
    return {"type": "score", "score": value, "legend": {"0": "no", "4": "yes"},
            "probabilities": {"0": 0.1, "4": 0.9}, "confidence": 0.8}


class JevFake:
    instances: list = []

    def __init__(self, **kwargs):
        self.kwargs = kwargs
        JevFake.instances.append(self)

    async def evaluate(self, *, state, questions, assets=None):
        return DecisionResponse(model="jev", answers={key: _score(4.0) for key in questions})

    async def evaluate_with_images(self, *, state, questions, images):
        return DecisionResponse(model="jev", answers={key: _score(4.0) for key in questions})


@pytest.fixture(autouse=True)
def _jev(monkeypatch):
    JevFake.instances = []
    monkeypatch.setattr(internal_decisions, "JevDecisionClient", JevFake)
    monkeypatch.setattr(InternalLlmPolicy, "allowed_servers",
                        lambda self, ref, cfg=None: frozenset() if self.disabled_ai_models else frozenset({"typesafe", "mistral", "cerebras"}))


# contract-test: supporting surface=rest_api assertions=ai-model-routing.skills.internal-llm-follows-settings
def test_skill_kwargs_parse_policy():
    assert policy_from_skill_kwargs({}).is_default
    assert not policy_from_skill_kwargs({"internal_llm_policy": USER_MODEL.to_payload()}).is_default


# --- search relevance --------------------------------------------------------------------

async def _rank(policy):
    return await search_relevance.rank_search_candidates(
        candidates=[{"id": "a"}, {"id": "b"}], candidate_projections=[{"title": "A"}, {"title": "B"}],
        relevance_criteria="fits", search_parameters={"query": "q"}, profile="events",
        secrets_manager=object(), policy=policy)


@pytest.mark.anyio
# contract-test: supporting surface=rest_api assertions=ai-model-routing.skills.internal-llm-follows-settings
async def test_search_relevance_default_policy_uses_jev():
    result = await _rank(None)
    assert result.applied and len(JevFake.instances) == 1


@pytest.mark.anyio
# contract-test: supporting surface=rest_api assertions=ai-model-routing.skills.internal-llm-follows-settings
async def test_search_relevance_complex_model_routes_to_user_model(monkeypatch):
    seen = {}

    class UserClient:
        async def evaluate(self, *, state, questions, assets=None):
            seen["asked"] = True
            return DecisionResponse(model="example/big-model", answers={k: _score(4.0) for k in questions})

    def factory(policy, **kwargs):
        seen["policy"] = policy
        return UserClient()

    monkeypatch.setattr(search_relevance, "decision_client_for_policy", factory)
    result = await _rank(USER_MODEL)
    assert result.applied and seen["policy"] is USER_MODEL and seen["asked"]
    assert JevFake.instances == []


@pytest.mark.anyio
# contract-test: supporting surface=rest_api assertions=ai-model-routing.skills.internal-llm-follows-settings
async def test_search_relevance_jev_off_keeps_original_order_unranked():
    result = await _rank(JEV_OFF)
    assert not result.applied and [c["id"] for c in result.candidates] == ["a", "b"]
    assert JevFake.instances == []


# --- shopping visual ranking -------------------------------------------------------------

async def _visual(monkeypatch, policy):
    prepared = visual.prepare_image(_png())

    async def download(url):
        return prepared

    monkeypatch.setattr(visual, "download_public_product_image", download)
    return await visual.rank_products_visually(
        candidates=[{"product_id": "1", "title": "Fabric", "image_url": "https://cdn.example/1.jpg"}],
        reference_images=[prepared], relevance_criteria="blue", query="fabric", secrets_manager=None,
        policy=policy)


def _png() -> bytes:
    from io import BytesIO

    from PIL import Image

    out = BytesIO()
    Image.new("RGB", (600, 300), "red").save(out, format="PNG")
    return out.getvalue()


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=ai-model-routing.skills.internal-llm-follows-settings
async def test_visual_ranking_default_policy_uses_jev(monkeypatch):
    result = await _visual(monkeypatch, None)
    assert result.candidates[0]["visual_match"]["status"] == "evaluated"
    assert len(JevFake.instances) == 1 and JevFake.instances[0].kwargs["max_retries"] == 0


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=ai-model-routing.skills.internal-llm-follows-settings
async def test_visual_ranking_complex_model_routes_to_user_model(monkeypatch):
    seen = {}

    class UserClient:
        async def evaluate_with_images(self, *, state, questions, images):
            seen["images"] = len(images)
            return DecisionResponse(model="example/big-model", answers={k: _score(4.0) for k in questions})

    def factory(policy, **kwargs):
        seen["policy"], seen["needs_images"] = policy, kwargs["needs_images"]
        return UserClient()

    monkeypatch.setattr(visual, "decision_client_for_policy", factory)
    result = await _visual(monkeypatch, USER_MODEL)
    assert result.candidates[0]["visual_match"]["status"] == "evaluated"
    assert seen["policy"] is USER_MODEL and seen["needs_images"] and seen["images"] >= 2


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=ai-model-routing.skills.internal-llm-follows-settings
async def test_visual_ranking_jev_off_reports_unavailable(monkeypatch):
    result = await _visual(monkeypatch, JEV_OFF)
    assert result.candidates[0]["visual_match"]["status"] == "unavailable"
    assert JevFake.instances == []


# --- get_docs library selection ----------------------------------------------------------

LIBS = [{"id": "/a/one", "title": "One", "description": "first"}, {"id": "/b/two", "title": "Two", "description": "second"}]


@pytest.fixture
def docs_decisions(monkeypatch):
    from backend.shared.python_utils.safety_decisions import JevDecisionClient

    models = []

    async def evaluate(self, *, state, questions):
        models.append((self._model, self._providers))
        assert set(questions["library"]["criteria"]) == {"/a/one", "/b/two"}
        return DecisionResponse(model=self._model, answers={"library": {
            "type": "choice", "choice": "/b/two", "probabilities": {"/b/two": 1.0}, "confidence": 1.0,
        }})

    monkeypatch.setattr(JevDecisionClient, "evaluate", evaluate)
    return models


# contract-test: supporting surface=rest_api assertions=ai-model-routing.skills.internal-llm-follows-settings
@pytest.mark.asyncio
async def test_get_docs_uses_typed_primary_with_or_without_complex_chat_preference(docs_decisions):
    from backend.shared.providers.typesafe.client import DEFAULT_JEV_MODEL

    for policy in (None, USER_MODEL):
        assert await get_docs_skill.select_library_with_decision(LIBS, "q", object(), policy=policy) == "/b/two"
    assert [model for model, _ in docs_decisions] == [DEFAULT_JEV_MODEL, DEFAULT_JEV_MODEL]


# contract-test: supporting surface=rest_api assertions=ai-model-routing.skills.internal-llm-follows-settings
@pytest.mark.asyncio
async def test_get_docs_turned_off_models_fall_back_to_first_result(docs_decisions):
    policy = InternalLlmPolicy(disabled_ai_models=frozenset({"jev-1.14", "jev-1.13"}))
    assert await get_docs_skill.select_library_with_decision(LIBS, "q", object(), policy=policy) == "/a/one"
    assert docs_decisions == []


# contract-test: supporting surface=rest_api assertions=ai-model-routing.skills.internal-llm-follows-settings
@pytest.mark.asyncio
async def test_get_docs_honors_the_fallback_models_allowed_host(docs_decisions, monkeypatch):
    from backend.shared.python_utils.safety_decisions import FALLBACK_SAFETY_MODEL

    policy = InternalLlmPolicy(disabled_ai_models=frozenset({"jev-1.14"}))
    monkeypatch.setattr(InternalLlmPolicy, "allowed_servers",
                        lambda self, ref, cfg=None: frozenset({"openrouter"}) if ref == FALLBACK_SAFETY_MODEL else frozenset())
    assert await get_docs_skill.select_library_with_decision(LIBS, "q", object(), policy=policy) == "/b/two"
    assert docs_decisions == [(FALLBACK_SAFETY_MODEL, ("openrouter",))]


# contract-test: supporting surface=rest_api assertions=ai-model-routing.skills.internal-llm-follows-settings
def test_disabled_jev_client_reports_unavailable():
    client = internal_decisions.decision_client_for_policy(JEV_OFF, secrets_manager=None)
    with pytest.raises(DecisionProviderUnavailable):
        import asyncio

        asyncio.run(client.evaluate(state={}, questions={}))
