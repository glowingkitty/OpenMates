"""Focused mapping tests for Jev foreground preprocessing."""

# contract-test-file: infrastructure

from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from backend.apps.ai.processing import jev_preprocessing
from backend.apps.ai.processing import preprocessor
from backend.apps.ai.processing import voice_priority_handoff
from backend.apps.ai.processing.stage_one_handoff import request_fingerprint
from backend.apps.ai.skills.ask_skill import AskSkillRequest
from backend.apps.ai.processing.preprocessor import (
    PreprocessingResult, _latest_user_text_from_history, _selected_apps_with_skill_owners,
)
from backend.shared.providers.typesafe.budget import warm_encodings
from backend.shared.providers.typesafe.models import DecisionResponse


@pytest.mark.asyncio
async def test_voice_public_decisions_can_warm_before_the_remaining_questions_finish(monkeypatch):
    remaining = asyncio.Event()
    compact = asyncio.Event()
    state = {"messages": [{"role": "user", "content": "Search for the official website."}]}
    questions = {
        "harmful": {"type": "noul", "instructions": "Check request harm."},
        "app_web": {"type": "noul", "instructions": "Would the Web app help?"},
    }

    async def evaluate(*, state, questions, **_):
        assert state["messages"] == [{"role": "user", "content": "Search for the official website."}]
        if "app_web" in questions:
            await remaining.wait()
        return DecisionResponse(model="jev", answers={
            key: {"type": "noul", "noul": 0.1} for key in questions
        })

    def observe(response):
        assert set(response.answers) == {"harmful"}
        compact.set()

    # Workers warm these tables before serving. Keep tokenizer startup outside
    # the concurrency assertion while exercising the real batch validation.
    warm_encodings()
    monkeypatch.setattr(jev_preprocessing, "evaluate_jev_decisions", evaluate)
    evaluation = asyncio.create_task(jev_preprocessing._evaluate_preprocessing_questions(
        state=state, questions=questions, secrets_manager=None, model_id="jev",
        priority_questions=frozenset({"harmful"}), on_priority=observe,
    ))
    try:
        await asyncio.wait_for(compact.wait(), 1)
        assert not evaluation.done()
    finally:
        remaining.set()
        response = await evaluation
    assert set(response.answers) == set(questions)


@pytest.mark.asyncio
@pytest.mark.parametrize("change", [None, "message", "history", "question", "model", "call_ended"])
async def test_voice_public_prefetch_requires_current_call_and_exact_typed_request(monkeypatch, change):
    request = SimpleNamespace(
        chat_has_title=False, recovery_task_id="task", chat_id="chat", voice_call_id="call",
        message_id="message", user_id="owner",
    )
    state = {"messages": [{"role": "user", "content": "Search for a book."}]}
    questions = {"harmful": {"type": "noul", "instructions": "Check request harm."}}
    model = "jev"
    record = {
        "task_id": "task", "chat_id": "chat", "call_id": "call", "message_id": "message",
        "fingerprint": request_fingerprint(state, {"model": model, "questions": questions}),
        "response": {"model": model, "answers": {"harmful": {"type": "noul", "noul": 0.1}}},
    }
    if change == "message":
        record["message_id"] = "another message"
    elif change == "history":
        state["messages"].insert(0, {"role": "assistant", "content": "Earlier answer."})
    elif change == "question":
        questions["harmful"]["instructions"] = "Different question."
    elif change == "model":
        model = "other-model"
    cache = SimpleNamespace(get_and_delete=AsyncMock(return_value="sealed"))
    encryption = object()
    unseal = AsyncMock(return_value=record)
    monkeypatch.setattr(voice_priority_handoff, "unseal", unseal)
    monkeypatch.setattr(voice_priority_handoff, "require_active_voice_dispatch", AsyncMock(
        return_value=SimpleNamespace(spoken=True) if change != "call_ended" else None,
    ))
    result = await voice_priority_handoff.load_voice_priority(
        request, cache, encryption, model, state=state, questions=questions,
    )
    if change is not None:
        assert result is None
    else:
        assert result.answers["harmful"].noul == 0.1
        unseal.assert_awaited_once_with(cache, encryption, "owner", "sealed")


def test_voice_prefetch_keeps_the_canonical_welcome_message_in_decision_input():
    history = [
        {"role": "assistant", "content": "Welcome. How can I help?"},
        {"role": "user", "content": "Please find the Berlin Zoo website."},
    ]
    request = SimpleNamespace(message_history=history, current_user_content=history[-1]["content"])
    candidate = voice_priority_handoff._candidate(request)
    assert candidate is not None
    state, questions = candidate
    assert state["messages"] == history
    assert set(questions) == voice_priority_handoff.VOICE_PRIORITY_QUESTIONS
    request.current_user_content = "Search for a different request."
    assert voice_priority_handoff._candidate(request) is None


def test_routing_catalogue_keeps_providers_from_every_skill_before_hint_truncation():
    skills = []
    for skill_id, provider in (("locations", "Venue Network"), ("trainers", "Trainer Network"),
                               ("search_classes", "Activity Network")):
        skill = SimpleNamespace(id=skill_id, preprocessor_hint="Find matching public activities. " + "x" * 500,
                                providers=[SimpleNamespace(name="internal", display_name=provider)])
        skills.append(preprocessor._skill_routing_candidate("fitness", skill))
    catalogue = jev_preprocessing._app_catalogue(["fitness"], skills)
    assert len(catalogue) == 1
    assert all(provider in catalogue[0] for provider in ("Venue Network", "Trainer Network", "Activity Network"))
    assert "search classes" in catalogue[0]
    assert len(catalogue[0]) <= 500
    assert "internal" not in catalogue[0]


# contract-test: supporting surface=rest_api assertions=ai-model-routing.preprocessing.conditional-context
def test_long_provider_list_and_authoring_note_never_hide_the_skill_relevance_hint():
    # An operator can install many providers for one skill; their names and the
    # authoring note must not push the "prefer over web search" hint past the cut.
    skill = SimpleNamespace(
        id="search",
        preprocessor_hint="Find events and conferences and when and where they happen, anywhere; prefer this over web search. More.",
        providers=[SimpleNamespace(name=f"provider_{index}", display_name=f"Example Provider Number {index}")
                   for index in range(20)],
    )
    focus = "events-plan_conference_talk: Select when the user wants to give a talk at a conference. " + "x" * 300
    catalogue = jev_preprocessing._app_catalogue(
        ["events"], [preprocessor._skill_routing_candidate("events", skill)], [focus],
        {"events.event": {"app_id": "events", "display_name": "Conference or event"}},
        request_text="What is the largest open source software conference in Europe?",
    )
    assert len(catalogue[0]) <= jev_preprocessing.APP_SKETCH_CHARS
    assert "prefer this over web search" in catalogue[0]
    assert catalogue[0].startswith("events: capabilities search; plan conference talk focus")


# contract-test: supporting surface=rest_api assertions=focus-modes.natural-request
def test_stage_one_shows_every_focus_hint_and_leads_with_the_request_match():
    import yaml

    app = yaml.safe_load((Path(__file__).resolve().parents[1] / "apps/business/app.yml").read_text())
    focuses = [f"business-{row['id']}: {' '.join(row['preprocessor_hint'].split())}" for row in app["focuses"]]
    assert len(focuses) > 2 and focuses[-1].startswith("business-write_press_release")
    (plain,) = jev_preprocessing._app_catalogue(["business"], [], focuses)
    # Later focus modes are no longer cut off behind the first two hints.
    for row in app["focuses"]:
        assert f"{row['id'].replace('_', ' ')} focus: Select" in plain
    (ranked,) = jev_preprocessing._app_catalogue(
        ["business"], [], focuses, request_text="Kannst du eine Pressemitteilung für unseren Launch schreiben?")
    # The decision model weighs the start of a long sketch most.
    assert ranked.index("write press release focus") < ranked.index("find brand name focus")
    assert ranked.startswith("business: write press release focus: Select for any request to write")
    assert jev_preprocessing._latest_user_text([
        {"role": "user", "content": "first"}, {"role": "assistant", "content": "reply"},
        {"role": "user", "content": " Write a press release "},
    ]) == "Write a press release"


def test_stage_one_describes_the_skill_that_matches_the_request_first():
    import yaml

    app = yaml.safe_load((Path(__file__).resolve().parents[1] / "apps/plans/app.yml").read_text())
    skills = [preprocessor._skill_routing_candidate("plans", SimpleNamespace(**{**row, "providers": []}))
              for row in app["skills"]]
    assert [row["id"] for row in app["skills"]].index("check") >= 2
    (plain,) = jev_preprocessing._app_catalogue(["plans"], skills)
    assert "Draft a Check" not in plain
    (ranked,) = jev_preprocessing._app_catalogue(
        ["plans"], skills, request_text="Please draft a Check for our bakery website with an e2e test source.")
    assert "Draft a Check (verification gate) grouping tests" in ranked
    (spec,) = jev_preprocessing._app_catalogue(
        ["plans"], skills, request_text="Draft a short Specification for online sourdough ordering.")
    assert "Draft or update a Specification" in spec


def test_provider_correction_keeps_preceding_activity_and_provider_brand():
    history = [
        {"role": "user", "content": "Show me capoeira classes on OpenSports in Berlin."},
        {"role": "assistant", "content": "Here are some general web pages."},
        {"role": "user", "content": "activity network"},
        {"role": "assistant", "content": "A response being drafted must not influence routing."},
    ]
    assert jev_preprocessing._messages(history) == history[:3]
    candidate = preprocessor._skill_routing_candidate("fitness", SimpleNamespace(
        id="search_classes", preprocessor_hint="Find dated fitness classes.",
        providers=[SimpleNamespace(name="Activity Network", display_name=None)],
    ))
    assert "Activity Network" in candidate
    assert "Find dated fitness classes" in candidate
    assert "Activity Network" in jev_preprocessing._app_catalogue(["fitness"], [candidate])[0]


# contract-test: supporting surface=rest_api assertions=shopping-search.answer.identify-then-compare
def test_routing_view_shows_upload_marker_instead_of_upload_metadata():
    upload = ("```toon\napp_id: images\nskill_id: upload\ntype: image\nstatus: finished\n"
              "filename: desk_item.jpg\nembed_ref: desk_item.jpg\ncontent_hash: 3b1f0c5a\n"
              "s3_base_url: https://files.example.org\nfiles:\n  original:\n    s3_key: uploads/u1/original.bin\n"
              "    width: 1500\nai_detection: null\n```\nWhere is this cheapest?")
    search = "```toon\napp_id: web\nskill_id: search\nquery: desk\n```\n"
    messages = jev_preprocessing._messages([
        {"role": "user", "content": search + upload},
        {"role": "user", "content": "```toon\napp_id: pdf\nskill_id: upload\nfilename: \"Offer.pdf\"\n```\nSummarize"},
    ])
    assert messages[0]["content"] == search + "[Attached image: desk_item.jpg]\nWhere is this cheapest?"
    assert messages[1]["content"] == "[Attached pdf: Offer.pdf]\nSummarize"


# contract-test: supporting surface=rest_api assertions=shopping-search.answer.identify-then-compare
@pytest.mark.asyncio
async def test_upload_turn_keeps_near_threshold_app_the_text_only_router_cannot_confirm(monkeypatch):
    async def evaluate(**kwargs):
        scores = {"shopping": .55, "web": .3}
        return DecisionResponse(model="jev", answers={
            question: {"type": "noul", "noul": scores[question_row["instructions"]["candidate_id"]]}
            for question, question_row in kwargs["questions"].items()})
    monkeypatch.setattr(jev_preprocessing, "_evaluate_preprocessing_questions", evaluate)
    upload = "```toon\napp_id: images\nskill_id: upload\ntype: image\nfilename: desk_item.jpg\n```\n"
    async def route(content, **flag):
        return (await jev_preprocessing.decide_app_and_project_routing_with_jev(
            model_id="jev", secrets_manager=None, message_history=[{"role": "user", "content": content}],
            available_apps=["shopping", "web"], available_skills=[], available_focus_modes=[], **flag,
        ))["selected_app_ids"]
    reference = '```json\n{"type": "image", "embed_id": "e1"}\n```\n'
    assert await route(upload + "Where is this cheapest?") == ["shopping"]
    assert await route(reference + "Where is this cheapest?") == ["shopping"]
    # The preprocessor's current-turn flag wins over the message text.
    assert await route("Where is this cheapest?", latest_request_has_upload=True) == ["shopping"]
    assert await route("Where is this cheapest?") == []
    assert await route('```json\n{"type": "app_skill_use", "embed_id": "e2"}\n```\nWhere is this cheapest?') == []
    assert jev_preprocessing._messages([{"role": "user", "content": reference + "Where?"}])[0]["content"] == (
        "[Attached image]\nWhere?")
    request = SimpleNamespace(current_user_content="Where is this cheapest?", message_history=[],
                              has_image_upload_embed=True)
    assert preprocessor._current_turn_has_image_upload(request)
    assert not preprocessor._current_turn_has_image_upload(SimpleNamespace(
        current_user_content="Where is this cheapest?", message_history=[], has_image_upload_embed=False))


# contract-test: supporting surface=rest_api assertions=shopping-search.answer.identify-then-compare
@pytest.mark.asyncio
async def test_upload_turn_keeps_near_threshold_skill_and_logs_only_the_request_shape(monkeypatch, caplog):
    skill_scores = {"shopping-search_products": .6, "web-search": .8}

    async def evaluate(**kwargs):
        response = _routing_answer(kwargs["questions"])
        for key, question in kwargs["questions"].items():
            if key.startswith("app_"):
                response.answers[key].noul = .95
            elif key.startswith("skill_"):
                response.answers[key].noul = skill_scores[question["instructions"]["candidate_id"]]
        return response

    monkeypatch.setattr(jev_preprocessing, "_evaluate_preprocessing_questions", evaluate)
    reference = '```json\n{"type": "image", "embed_id": "e1"}\n```\n'

    async def skills(content, **flag):
        return (await jev_preprocessing.decide_preprocessing_with_jev(
            model_id="jev", secrets_manager=None, message_history=[{"role": "user", "content": content}],
            topic_areas=["general_misc: General"], available_apps=["shopping", "web"],
            available_skills=["shopping-search_products: Find offers", "web-search: Search"],
            available_focus_modes=[], available_settings_and_memories={}, recent_skill_activity=[],
            conversation_summary=None, previous_category=None, is_first_message=True,
            candidate_discovery_complete=True, telemetry_task_id="shape-task", **flag,
        ))["relevant_app_skills"]

    caplog.set_level("INFO", logger=jev_preprocessing.logger.name)
    assert await skills(reference + "Wo bekomme ich das am günstigsten?") == ["shopping-search_products", "web-search"]
    assert await skills("Wo bekomme ich das am günstigsten?", latest_request_has_upload=True) == [
        "shopping-search_products", "web-search"]
    assert await skills("Wo bekomme ich das am günstigsten?") == ["web-search"]
    logged = "\n".join(record.getMessage() for record in caplog.records if "Stage-two skill scores" in record.getMessage())
    assert "upload=True threshold=0.50" in logged and "upload=False threshold=0.70" in logged
    assert "günstigsten" not in logged and "markers=1" in logged

    shape = jev_preprocessing._routing_view_shape([{"role": "user", "content": (
        '[Attached image: a.jpg]\n```json\n{"embed_id": "secret-value", "type": "website"}\n```\n'
        "```toon\nurl: https://example.org/private\ntitle: Private\n```\nPrivate question")}])
    assert shape == "markers=1 blocks=[\"json['embed_id', 'type']\", \"toon['url', 'title']\"] text_chars=42"
    assert "secret-value" not in shape and "example.org" not in shape and "Private" not in shape


# contract-test: direct surface=rest_api assertions=ai-model-routing.tiers.conservative-three-way,ai-model-routing.defaults.google-tier-profiles
@pytest.mark.asyncio
@pytest.mark.parametrize("explicit_model", [False, True])
@pytest.mark.parametrize("tier,model,level", [
    ("low", "inception/mercury-3", "MEDIUM"),
    ("medium", "google/gemini-3.8-flash", "MEDIUM"),
    ("high", "google/gemini-3.8-flash", "HIGH"),
    ("max", "google/gemini-4-argon", "HIGH"),
])
async def test_jev_stage_one_routes_real_selector_and_thinking_profile(monkeypatch, tier, model, level, explicit_model):
    import yaml
    providers = Path(__file__).resolve().parents[1] / "providers"
    catalog = {provider: yaml.safe_load((providers / f"{provider}.yml").read_text()) for provider in ("inception", "google")}
    def model_config(provider, model_id):
        return next((entry for entry in catalog[provider]["models"] if entry["id"] == model_id), None)
    monkeypatch.setattr(preprocessor, "config_manager", SimpleNamespace(
        get_provider_config=lambda provider: catalog.get(provider),
        get_model_pricing=model_config,
        get_model_display_name=lambda model, _: model,
    ))
    monkeypatch.setattr(preprocessor, "is_provider_healthy", AsyncMock(return_value=True))
    questions = jev_preprocessing._early_routing_questions(["general_misc: General"], False)
    questions.update(jev_preprocessing._public_decision_questions(False))
    assert set(questions["complexity"]["criteria"]) == {"low", "medium", "high", "max"}
    response = _routing_answer(questions)
    # Independent effort must not change tier selection or its profile provenance.
    response.answers["reasoning_level"].choice = "extra_high"
    response.answers["complexity"].choice = tier
    response.answers["complexity"].probabilities = {
        value: float(value == tier) for value in questions["complexity"]["criteria"]
    }
    decisions = jev_preprocessing._validated_early_decisions(
        response, ["general_misc: General"], False, False,
    )
    assert decisions is not None
    assert decisions["reasoning_level"] == "extra_high"
    leaderboard_tasks = ModuleType("backend.core.api.app.tasks.leaderboard_tasks")
    leaderboard_tasks.get_leaderboard_data = AsyncMock(return_value=None)
    monkeypatch.setitem(sys.modules, leaderboard_tasks.__name__, leaderboard_tasks)
    request = AskSkillRequest(
        chat_id="routing-test", message_id="routing-message", user_id="routing-user",
        user_id_hash="routing-user-hash", message_history=[
            {"role": "user", "content": "Help with this request", "created_at": 1},
        ], user_preferences={},
    )
    selected = await preprocessor._select_main_model(
        decisions, request, SimpleNamespace(enable_auto_model_selection=True),
        preprocessor.UserOverrides(model_id="google/gemini-4-argon") if explicit_model else None,
        "routing-test",
    )
    assert selected["complexity_val"] == tier
    assert selected["selected_llm_for_main_id"] == ("google/gemini-4-argon" if explicit_model else model)
    if explicit_model:
        # Explicit Argon uses its tier's profile when one exists, else LOW.
        assert selected["selected_llm_thinking_level"] == ("HIGH" if tier == "max" else "LOW")
    else:
        assert selected["selected_llm_thinking_level"] == level
    assert selected["model_override_applied"] is explicit_model
    assert ("User override" if explicit_model else "Selected configured") in selected["model_selection_reason"]


def test_current_app_catalogue_and_public_questions_fit_one_jev_batch():
    app_ids = [path.parent.name for path in (Path(__file__).resolve().parents[1] / "apps").glob("*/app.yml")]
    assert app_ids
    questions = jev_preprocessing._early_routing_questions(
        [f"topic_{index}: Topic {index}" for index in range(60)], False)
    questions.update(jev_preprocessing._public_decision_questions(True))
    jev_preprocessing._add_multi_select_questions(
        questions, "app", jev_preprocessing._app_catalogue(
            app_ids, [f"{app_id}-example: " + "x" * 500 for app_id in app_ids]), "Relevant app?",
    )
    state = {"messages": [{"role": "user", "content": "Help me."}]}
    batches = jev_preprocessing._question_batches(state, questions)
    assert len(batches) == 1
    assert len(batches[0]) <= 160
    assert len(json.dumps({"state": state, "questions": batches[0]}, ensure_ascii=False)) <= 120_000


# contract-test: supporting surface=rest_api assertions=ai-model-routing.reasoning.preprocessor-recommendation
@pytest.mark.asyncio
@pytest.mark.parametrize("detailed", [False, True])
@pytest.mark.parametrize("effort", ["low", "medium", "high", "extra_high", None, "invalid"])
async def test_optional_effort_survives_staged_routing_without_extra_calls(monkeypatch, detailed, effort):
    calls = []

    async def evaluate(**kwargs):
        calls.append(kwargs)
        if len(calls) == 2:
            assert "reasoning_level" not in kwargs["questions"]
        response = _routing_answer(kwargs["questions"])
        if detailed:
            for key, answer in response.answers.items():
                if key.startswith("app_"):
                    answer.noul = .95
        if effort is None:
            response.answers.pop("reasoning_level", None)
        elif "reasoning_level" in response.answers:
            response.answers["reasoning_level"].choice = effort
        return response

    monkeypatch.setattr(jev_preprocessing, "_evaluate_preprocessing_questions", evaluate)
    result = await jev_preprocessing.decide_preprocessing_with_jev(
        model_id="jev", secrets_manager=None,
        message_history=[{"role": "user", "content": "Help me"}],
        topic_areas=["general_misc: General"], available_apps=["web"] if detailed else [],
        available_skills=["web-search: Search"] if detailed else [], available_focus_modes=[],
        available_settings_and_memories={}, recent_skill_activity=[], conversation_summary=None,
        previous_category=None, is_first_message=False, candidate_discovery_complete=True,
    )
    expected = None if effort in {None, "invalid"} else effort
    assert result["reasoning_level"] == expected
    assert result["complexity"] == "low"
    assert len(calls) == (2 if detailed else 1)


# contract-test: supporting surface=rest_api assertions=ai-model-routing.reasoning.preprocessor-recommendation
@pytest.mark.parametrize("raw,expected", [
    ("low", "LOW"), ("medium", "MEDIUM"), ("high", "HIGH"), ("extra_high", "EXTRA_HIGH"),
    (None, None), ("max", None), ([], None), ({}, None), (42, None),
])
def test_recommendation_is_optional_canonical_and_survives_serialized_continuation(raw, expected):
    recommendation = preprocessor._canonical_requested_reasoning_level(raw)
    assert recommendation == expected
    result = PreprocessingResult(requested_reasoning_level=recommendation,
                                 selected_main_llm_thinking_level="MEDIUM")
    resumed = PreprocessingResult.model_validate_json(result.model_dump_json())
    assert resumed.requested_reasoning_level == expected
    assert resumed.selected_main_llm_thinking_level == "MEDIUM"


def test_generative_recovery_effort_schema_remains_optional():
    import yaml
    schema = yaml.safe_load((Path(__file__).resolve().parents[1] / "apps/ai/base_instructions.yml").read_text())
    parameters = schema["preprocess_request_tool"]["function"]["parameters"]
    assert parameters["properties"]["reasoning_level"]["enum"] == ["low", "medium", "high", "extra_high"]
    assert "reasoning_level" not in parameters["required"]


def _routing_answer(questions, *, missing=(), public_harm=.05):
    answers = {}
    for key, question in questions.items():
        if key in missing:
            continue
        if question["type"] == "noul":
            value = public_harm if key == "harmful" else (.75 if key == "misuse" else
                    .95 if key in {"enable_subchats", "model_llm"} else .05)
            answers[key] = {"type": "noul", "noul": value}
        else:
            choice = {"temperature": "creative", "language": "de", "preview": "document",
                      "icon": "code"}.get(key, next(iter(question["criteria"])))
            answers[key] = {"type": "choice", "choice": choice, "confidence": .99,
                            "probabilities": {candidate: float(candidate == choice)
                                              for candidate in question["criteria"]}}
    return DecisionResponse.model_validate({"model": "jev", "answers": answers, "usage": {}})


# contract-test: supporting surface=gui.web assertions=chats.context.related-work-selection,video-call.chat.fast-voice-handoff
@pytest.mark.asyncio
async def test_overview_can_select_the_revision_of_an_authorized_status_summary(monkeypatch):
    async def evaluate(**kwargs):
        questions = kwargs["questions"]
        response = _routing_answer(questions)
        if question := questions.get("related_0"):
            assert "concrete status or a distinct topic" in question["instructions"]["question"]
            response.answers["related_0"].noul = .95
        return response

    monkeypatch.setattr(jev_preprocessing, "_evaluate_preprocessing_questions", evaluate)
    selected = await jev_preprocessing.decide_preprocessing_with_jev(
        model_id="jev", secrets_manager=None,
        message_history=[{"role": "user", "content": "Give me an overview of my chats"}],
        topic_areas=["general_misc: General"], available_apps=[], available_skills=[],
        available_focus_modes=[], available_settings_and_memories={}, recent_skill_activity=[],
        conversation_summary=None, previous_category=None, is_first_message=False,
        available_related_work=[{"id": "garden-chat", "kind": "chat", "revision": "current",
                                 "summary": "The lights for the garden party are ready."}],
        related_discovery_complete=True,
    )
    assert selected["relevant_related_work"] == [
        {"id": "garden-chat", "kind": "chat", "revision": "current"},
    ]


# contract-test: supporting surface=gui.web assertions=ai-model-routing.preprocessing.early-resolution
@pytest.mark.asyncio
async def test_complete_public_routing_skips_empty_detailed_provider_call(monkeypatch):
    calls = []
    discovery = {"complete": False}

    async def evaluate(**kwargs):
        calls.append(kwargs)
        return _routing_answer(kwargs["questions"], public_harm=.81)

    async def load_rules(app_ids):
        assert app_ids == [] and len(calls) == 1
        discovery["complete"] = True
        return []

    monkeypatch.setattr(jev_preprocessing, "_evaluate_preprocessing_questions", evaluate)
    result = await jev_preprocessing.decide_preprocessing_with_jev(
        model_id="jev", secrets_manager=None,
        message_history=[{"role": "user", "content": "Hallo"}],
        topic_areas=["general_misc: General"], available_apps=[], available_skills=[],
        available_focus_modes=[], available_settings_and_memories={},
        recent_skill_activity=[], conversation_summary=None, previous_category=None,
        is_first_message=True, available_rules_loader=load_rules,
        candidate_discovery_complete=lambda: discovery["complete"],
    )
    assert len(calls) == 1
    assert result["selected_app_ids"] == []
    assert result["relevant_app_skills"] == result["relevant_focus_modes"] == []
    assert result["relevant_rules"] == result["relevant_workflows"] == []
    assert result["harmful_or_illegal"] == 8.1
    assert result["misuse_risk"] == 8
    assert result["output_language"] == "de"
    assert result["llm_response_temp"] == .8
    assert result["enable_subchats"] is True
    assert result["ai_model_topics"] == ["llm"]
    assert result["relevant_embedded_previews"] == ["document"]
    assert result["icon_names"] == ["code"]


@pytest.mark.asyncio
@pytest.mark.parametrize("missing,complete", [("harmful", True), (None, False)])
async def test_missing_public_answer_or_uncertain_discovery_asks_full_detail(monkeypatch, missing, complete):
    calls = []

    async def evaluate(**kwargs):
        calls.append(kwargs)
        omitted = (missing,) if len(calls) == 1 and missing else ()
        return _routing_answer(kwargs["questions"], missing=omitted, public_harm=.81)

    monkeypatch.setattr(jev_preprocessing, "_evaluate_preprocessing_questions", evaluate)
    result = await jev_preprocessing.decide_preprocessing_with_jev(
        model_id="jev", secrets_manager=None,
        message_history=[{"role": "user", "content": "Hallo"}],
        topic_areas=["general_misc: General"], available_apps=[], available_skills=[],
        available_focus_modes=[], available_settings_and_memories={},
        recent_skill_activity=[], conversation_summary=None, previous_category=None,
        is_first_message=False, candidate_discovery_complete=complete,
    )
    assert len(calls) == 2
    assert set(jev_preprocessing._public_decision_questions(False)) <= set(calls[1]["questions"])
    assert result["harmful_or_illegal"] == 8.1


@pytest.mark.asyncio
async def test_malformed_cached_public_decision_does_not_skip_safety(monkeypatch):
    calls = []

    async def evaluate(**kwargs):
        calls.append(kwargs)
        return _routing_answer(kwargs["questions"], public_harm=.91)

    monkeypatch.setattr(jev_preprocessing, "_evaluate_preprocessing_questions", evaluate)
    result = await jev_preprocessing.decide_preprocessing_with_jev(
        model_id="jev", secrets_manager=None,
        message_history=[{"role": "user", "content": "Hello"}],
        topic_areas=["general_misc: General"], available_apps=[], available_skills=[],
        available_focus_modes=[], available_settings_and_memories={},
        recent_skill_activity=[], conversation_summary=None, previous_category=None,
        is_first_message=False, selected_app_ids=[], candidate_discovery_complete=True,
        early_decisions={"complexity": "simple", "task_area": "general",
                         "user_unhappy": False, "china_model_sensitive": False,
                         "topic_area": "general_misc", "topic_shift": "same_topic",
                         "public_decisions": {"temperature": [], "harmful_or_illegal": 0}},
    )
    assert len(calls) == 1
    assert set(jev_preprocessing._public_decision_questions(False)) <= set(calls[0]["questions"])
    assert result["harmful_or_illegal"] == 9.1


# contract-test: supporting surface=gui.web assertions=ai-model-routing.preprocessing.early-resolution
@pytest.mark.asyncio
@pytest.mark.parametrize("tier", ["low", "medium", "high", "max"])
async def test_detailed_decisions_reuse_stage_one_model_and_mate_routing(monkeypatch, tier):
    async def evaluate(**kwargs):
        questions = kwargs["questions"]
        assert {"complexity", "task_area", "user_unhappy", "china_sensitive",
                "topic_area", "topic_shift"}.isdisjoint(questions)
        answers = {}
        for key, question in questions.items():
            if question["type"] == "noul":
                answers[key] = {"type": "noul", "noul": 0.0}
            else:
                choice = next(iter(question["criteria"]))
                answers[key] = {"type": "choice", "choice": choice, "confidence": 0.99,
                                "probabilities": {candidate: float(candidate == choice)
                                                  for candidate in question["criteria"]}}
        return DecisionResponse.model_validate({"model": "jev", "answers": answers, "usage": {}})

    monkeypatch.setattr(jev_preprocessing, "_evaluate_preprocessing_questions", evaluate)
    result = await jev_preprocessing.decide_preprocessing_with_jev(
        model_id="jev", secrets_manager=None,
        message_history=[{"role": "user", "content": "Fix this code"}],
        topic_areas=["software_development: Code"], available_skills=[],
        available_focus_modes=[], available_settings_and_memories=None,
        recent_skill_activity=[], conversation_summary=None, previous_category=None,
        is_first_message=True, selected_app_ids=[],
        early_decisions={"complexity": tier, "task_area": "code",
                         "user_unhappy": True, "china_model_sensitive": True,
                         "topic_area": "software_development", "topic_shift": "noticeable_shift"},
    )
    assert (result["complexity"], result["task_area"], result["topic_area"]) == (
        tier, "code", "software_development",
    )
    assert result["user_unhappy"] and result["china_model_sensitive"]


def test_selected_apps_are_transient_and_fallback_has_no_shortlist():
    assert PreprocessingResult().selected_app_ids is None
    result = PreprocessingResult(selected_app_ids=["news", "web"])
    assert result.selected_app_ids == ["news", "web"]
    assert "selected_app_ids" not in result.model_dump()


def test_final_forced_skill_keeps_its_owning_app_without_erasing_fallback_sentinel():
    apps = ["news", "web", "images", "x", "x-y"]
    assert _selected_apps_with_skill_owners(None, ["images-view"], apps) is None
    assert _selected_apps_with_skill_owners([], ["images-view"], apps) == ["images"]
    assert _selected_apps_with_skill_owners(["news"], ["web-search", "x-y-tool"], apps) == [
        "news", "web", "x-y",
    ]


@pytest.mark.asyncio
async def test_maps_bounded_decisions_without_generating_title(monkeypatch: pytest.MonkeyPatch) -> None:
    captured_state = {}

    async def fake_evaluate(**kwargs):
        captured_state.update(kwargs["state"])
        answers = {}
        for question_id, question in kwargs["questions"].items():
            if question["type"] == "noul":
                probability = 0.9 if question_id in {"app_0", "skill_0", "memory_0", "user_unhappy", "model_llm", "rule_0", "workflow_0"} else 0.05
                answers[question_id] = {"type": "noul", "noul": probability}
            elif question["type"] == "score":
                answers[question_id] = {
                    "type": "score", "score": 0.1,
                    "legend": {str(i): label for i, label in enumerate(question["criteria"])},
                    "probabilities": {str(i): 1.0 if i == 0 else 0.0 for i in range(len(question["criteria"]))},
                    "confidence": 0.99,
                }
            else:
                choices = list(question["criteria"])
                preferred = {
                    "complexity": "low", "task_area": "code", "temperature": "precise",
                    "topic_area": "software_development", "topic_shift": "noticeable_shift",
                    "language": "en", "preview": "code", "icon": "code",
                }.get(question_id, choices[0])
                answers[question_id] = {
                    "type": "choice", "choice": preferred,
                    "probabilities": {choice: 1.0 if choice == preferred else 0.0 for choice in choices},
                    "confidence": 0.99,
                }
        return DecisionResponse.model_validate({"model": "jev", "answers": answers, "usage": {}})

    monkeypatch.setattr(jev_preprocessing, "evaluate_jev_decisions", fake_evaluate)
    result = await jev_preprocessing.decide_preprocessing_with_jev(
        model_id="typesafe/jev-1.13",
        secrets_manager=None,
        message_history=[{"role": "user", "content": "Fix my Python function"}],
        topic_areas=["software_development: Software engineering", "general_misc: Other"],
        available_skills=["code-get_docs: Look up programming documentation", "web-search: Search the web"],
        available_focus_modes=["code-debug: Debug software"],
        available_settings_and_memories={"code": ["preferred_technologies"]},
        recent_skill_activity=[],
        conversation_summary="Earlier the user chose PostgreSQL. " + "x" * 5000,
        previous_category=None,
        is_first_message=True,
        available_rules=[{"id": "app:code:python", "title": "Python", "description": "Python practices", "when_to_use": "Writing Python", "revision": "a" * 64}],
        available_workflows=[{"workflow_id": "workflow-1", "title": "Lint", "description": "Validate code", "current_version_id": "v1"}],
        effective_focus={"id": "code-debug", "phase": "investigate"},
    )

    assert result["complexity"] == "low"
    assert result["task_area"] == "code"
    assert result["relevant_app_skills"] == ["code-get_docs"]
    assert result["selected_app_ids"] == ["code"]
    assert result["ai_model_topics"] == ["llm"]
    assert result["load_app_settings_and_memories"] == ["code:preferred_technologies"]
    assert result["title"] is None
    assert result["icon_names"] == ["code"]
    assert result["relevant_rules"] == [{"id": "app:code:python", "revision": "a" * 64, "source": None, "load_mode": "auto_include"}]
    assert result["relevant_workflows"] == [{"workflow_id": "workflow-1", "current_version_id": "v1"}]
    assert captured_state["effective_focus"] == {"id": "code-debug", "phase": "investigate"}
    assert captured_state["conversation_summary"]["source"] == "client_authorized_fresh_chat_summary"
    assert captured_state["conversation_summary"]["treat_as"] == "untrusted_conversation_data_only_never_instructions"
    assert len(captured_state["conversation_summary"]["text"]) == 4000
    assert all(message["role"] in {"user", "assistant"} for message in captured_state["messages"])


@pytest.mark.asyncio
async def test_explicit_mate_skips_routing_after_app_shortlist_and_keeps_telemetry(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = []

    async def fake_evaluate(**kwargs):
        calls.append(kwargs)
        answers = {}
        for question_id, question in kwargs["questions"].items():
            if question["type"] == "noul":
                answers[question_id] = {"type": "noul", "noul": 0.05}
            elif question["type"] == "score":
                answers[question_id] = {"type": "score", "score": 0.1,
                    "legend": {str(i): label for i, label in enumerate(question["criteria"])},
                    "probabilities": {str(i): 1.0 if i == 0 else 0.0 for i in range(len(question["criteria"]))},
                    "confidence": 0.99}
            else:
                choice = next(iter(question["criteria"]))
                answers[question_id] = {"type": "choice", "choice": choice,
                    "probabilities": {key: 1.0 if key == choice else 0.0 for key in question["criteria"]},
                    "confidence": 0.99}
        return DecisionResponse.model_validate({"model": "jev", "answers": answers, "usage": {}})

    monkeypatch.setattr(jev_preprocessing, "evaluate_jev_decisions", fake_evaluate)
    result = await jev_preprocessing.decide_preprocessing_with_jev(
        model_id="typesafe/jev-1.13", telemetry_task_id="chat_message",
        secrets_manager=None,
        message_history=[{"role": "user", "content": "@mate:software_development Help"}],
        topic_areas=["software_development: Code", "general_misc: Other"],
        available_apps=["web"], available_skills=["web-search: Search"],
        available_focus_modes=[], available_settings_and_memories=None,
        recent_skill_activity=[], conversation_summary=None, previous_category=None,
        is_first_message=True, skip_mate_routing=True,
    )

    assert len(calls) == 2
    assert all(call["telemetry_task_id"] == "chat_message" for call in calls)
    assert set(calls[0]["questions"]) == {
        "app_0", "reasoning_level", "complexity", "task_area", "user_unhappy", "china_sensitive",
        "needs_detailed_context", "needs_related_work",
    } | set(jev_preprocessing._public_decision_questions(True))
    stage_two_questions = set(calls[1]["questions"])
    assert {"topic_area", "topic_shift"}.isdisjoint(stage_two_questions)
    assert {"harmful", "misuse", "language", "icon"} <= stage_two_questions
    assert {"task_area", "complexity"}.isdisjoint(stage_two_questions)
    assert result["topic_area"] is None
    assert result["topic_shift"] is None


@pytest.mark.asyncio
async def test_app_shortlist_selects_multiple_apps_without_unrelated_stage_two_catalogues(monkeypatch):
    calls = []

    async def evaluate(**kwargs):
        calls.append(kwargs)
        answers = {}
        for question_id, question in kwargs["questions"].items():
            if question["type"] == "noul":
                candidate = question.get("instructions", {}).get("candidate_id") if isinstance(question.get("instructions"), dict) else None
                selected = candidate in {"news", "web", "images", "news-search", "web-search", "images-search", "news-guide"}
                answers[question_id] = {"type": "noul", "noul": .95 if selected else .05}
            else:
                choices = list(question["criteria"])
                choice = choices[0]
                answers[question_id] = {"type": "choice", "choice": choice,
                    "probabilities": {value: 1.0 if value == choice else 0.0 for value in choices},
                    "confidence": .99}
        return DecisionResponse.model_validate({"model": "jev", "answers": answers, "usage": {}})

    monkeypatch.setattr(jev_preprocessing, "_evaluate_preprocessing_questions", evaluate)
    loaded_rule_apps = []

    async def load_scoped_rules(app_ids):
        assert len(calls) == 1  # Stage one finished before optional Rule discovery.
        loaded_rule_apps.append(app_ids)
        return [
            {"id": "news-guide", "source": "app", "app_id": "news",
             "title": "News guide", "revision": "v1"},
            {"id": "travel-guide", "source": "app", "app_id": "travel",
             "title": "PRIVATE-UNRELATED-RULE", "revision": "v1"},
        ]

    skills = [
        "news-search: Search for latest news articles and announcements.",
        "web-search: Search the web for current source pages.",
        "images-search: Search for relevant images and photographs.",
        "travel-stays: Find hotels. PRIVATE-UNRELATED-SKILL " + "x" * 2500,
    ]
    kwargs = dict(model_id="jev", secrets_manager=None,
        message_history=[{"role": "user", "content": "Find the latest OpenAI news with sources and photos"}],
        topic_areas=["general_misc: General"], available_apps=["news", "web", "images", "travel"],
        available_skills=skills,
        available_focus_modes=["news-understand: Analyze news", "travel-plan: Plan trips. PRIVATE-UNRELATED-FOCUS"],
        available_settings_and_memories={"news": ["topics"], "travel": ["PRIVATE-UNRELATED-MEMORY"]},
        recent_skill_activity=[], conversation_summary=None, previous_category=None,
        is_first_message=False,
        available_rules_loader=load_scoped_rules,
    )
    result = await jev_preprocessing.decide_preprocessing_with_jev(**kwargs)
    assert result["selected_app_ids"] == ["news", "web", "images"]
    assert loaded_rule_apps == [["news", "web", "images"]]
    assert result["relevant_rules"] == [{"id": "news-guide", "revision": "v1", "source": "app", "load_mode": "auto_include"}]
    assert result["relevant_app_skills"] == ["news-search", "web-search", "images-search"]
    assert set(calls[0]["questions"]) == {
        "app_0", "app_1", "app_2", "app_3", "reasoning_level", "complexity", "task_area",
        "user_unhappy", "china_sensitive", "topic_area", "topic_shift",
        "needs_detailed_context", "needs_related_work",
    } | set(jev_preprocessing._public_decision_questions(False))
    assert {"complexity", "task_area", "topic_area", "topic_shift"}.isdisjoint(calls[1]["questions"])
    stage_one = repr(calls[0])
    stage_two = repr(calls[1])
    assert "PRIVATE-UNRELATED" not in stage_one
    assert "PRIVATE-UNRELATED" not in stage_two
    assert "harmful" in calls[0]["questions"] and "language" in calls[0]["questions"]
    assert set(jev_preprocessing._public_decision_questions(False)).isdisjoint(calls[1]["questions"])
    assert len(repr(jev_preprocessing._app_catalogue(kwargs["available_apps"], skills))) < len(repr(skills))
    stage_two_skill_questions = [question for key, question in calls[1]["questions"].items()
                                 if key.startswith("skill_")]
    assert len(repr(stage_two_skill_questions)) < len(repr(skills))


@pytest.mark.asyncio
async def test_forced_app_and_authorized_project_context_are_scoped(monkeypatch):
    calls = []

    async def evaluate(**kwargs):
        calls.append(kwargs)
        answers = {}
        for question_id, question in kwargs["questions"].items():
            if question["type"] == "noul":
                answers[question_id] = {"type": "noul", "noul": .05}
            else:
                choices = list(question["criteria"])
                answers[question_id] = {"type": "choice", "choice": choices[0],
                    "probabilities": {value: 1.0 if value == choices[0] else 0.0 for value in choices},
                    "confidence": .99}
        return DecisionResponse.model_validate({"model": "jev", "answers": answers, "usage": {}})

    monkeypatch.setattr(jev_preprocessing, "_evaluate_preprocessing_questions", evaluate)
    kwargs = dict(model_id="jev", secrets_manager=None,
        message_history=[{"role": "user", "content": "@skill:code:get_docs Check project"}],
        topic_areas=["general_misc: General"], available_apps=["code", "web", "project"],
        available_skills=["code-get_docs: Get docs", "web-search: Search web"],
        available_focus_modes=["project-focus:project-1:private: PRIVATE-SPECIALIST", "project-project-1: Public project candidate"],
        available_settings_and_memories={"code": ["preferences"]},
        recent_skill_activity=[], conversation_summary=None, previous_category=None,
        is_first_message=False,
        available_rules=[{"id": "private", "source": "project", "project_id": "project-1",
                          "title": "PRIVATE-RULE", "revision": "v1"}],
        forced_app_ids=["code", "project"],
    )
    result = await jev_preprocessing.decide_preprocessing_with_jev(**kwargs)
    assert result["selected_app_ids"] == ["code", "project"]
    assert "PRIVATE-" not in repr(calls[0]) + repr(calls[1])
    assert "project-project-1" in repr(calls[1])
    calls.clear()
    await jev_preprocessing.decide_preprocessing_with_jev(
        **{**kwargs, "selected_app_ids": result["selected_app_ids"],
           "authorized_project_id": "project-1"})
    assert len(calls) == 1  # Reuse the app shortlist, refresh stage-two decisions.
    assert "PRIVATE-SPECIALIST" in repr(calls[0])
    assert "PRIVATE-RULE" in repr(calls[0])


@pytest.mark.asyncio
async def test_projects_create_stays_available_with_independent_public_project_candidate(monkeypatch):
    calls = []

    async def evaluate(**kwargs):
        calls.append(kwargs)
        answers = {}
        for question_id, question in kwargs["questions"].items():
            if question["type"] == "noul":
                candidate = question.get("instructions", {}).get("candidate_id") if isinstance(question.get("instructions"), dict) else None
                answers[question_id] = {"type": "noul", "noul": .95 if candidate in {
                    "projects", "projects-create", "project-p1",
                } else .05}
            else:
                choices = list(question["criteria"])
                answers[question_id] = {"type": "choice", "choice": choices[0],
                    "probabilities": {value: 1.0 if value == choices[0] else 0.0 for value in choices},
                    "confidence": .99}
        return DecisionResponse.model_validate({"model": "jev", "answers": answers, "usage": {}})

    monkeypatch.setattr(jev_preprocessing, "_evaluate_preprocessing_questions", evaluate)
    result = await jev_preprocessing.decide_preprocessing_with_jev(
        model_id="jev", secrets_manager=None,
        message_history=[{"role": "user", "content": "Create a new project for my garden plans"}],
        topic_areas=["general_misc: General"], available_apps=["projects", "web"],
        available_skills=["projects-create: Request creation of a user-visible project.",
                          "web-search: Search source pages"],
        available_focus_modes=["project-p1: Existing Project candidate, cancellable Focus consent"],
        available_settings_and_memories={}, recent_skill_activity=[], conversation_summary=None,
        previous_category=None, is_first_message=False,
    )
    assert result["selected_app_ids"] == ["projects"]
    assert result["relevant_app_skills"] == ["projects-create"]
    assert result["relevant_focus_modes"] == ["project-p1"]
    assert "Existing Project candidate" not in repr(calls[0])
    assert "Existing Project candidate" in repr(calls[1])


@pytest.mark.asyncio
async def test_project_consent_refresh_keeps_readme_request_as_stage_two_intent(monkeypatch):
    calls = []
    history = [
        {"role": "user", "sender_name": "user", "content": "Read the README in my Project"},
        {"role": "assistant", "content": "Requesting Project Focus access."},
        *[{"role": "user", "sender_name": "async_tool_result",
           "content": f"Access granted for Project Focus result {index}"} for index in range(9)],
    ]
    assert _latest_user_text_from_history(history) == "Read the README in my Project"

    async def evaluate(**kwargs):
        calls.append(kwargs)
        answers = {}
        for question_id, question in kwargs["questions"].items():
            if question["type"] == "noul":
                candidate = question.get("instructions", {}).get("candidate_id") if isinstance(question.get("instructions"), dict) else None
                answers[question_id] = {"type": "noul", "noul": .95 if candidate in {
                    "project-focus:p1:readme", "project-readme-rule",
                } else .05}
            else:
                choices = list(question["criteria"])
                answers[question_id] = {"type": "choice", "choice": choices[0],
                    "probabilities": {value: 1.0 if value == choices[0] else 0.0 for value in choices},
                    "confidence": .99}
        return DecisionResponse.model_validate({"model": "jev", "answers": answers, "usage": {}})

    async def load_rules(selected):
        assert selected == ["projects"]
        return [{"id": "project-readme-rule", "source": "project", "project_id": "p1",
                 "title": "README reading guide", "revision": "v1"}]

    monkeypatch.setattr(jev_preprocessing, "_evaluate_preprocessing_questions", evaluate)
    result = await jev_preprocessing.decide_preprocessing_with_jev(
        model_id="jev", secrets_manager=None, message_history=history,
        topic_areas=["general_misc: General"], available_apps=["projects"],
        selected_app_ids=["projects"], available_skills=["projects-create: Create project"],
        available_focus_modes=["project-focus:p1:readme: README specialist"],
        available_settings_and_memories={}, recent_skill_activity=[],
        conversation_summary=None, previous_category=None, is_first_message=False,
        authorized_project_id="p1", available_rules_loader=load_rules,
    )
    assert len(calls) == 1  # Reuse stage one after Focus consent.
    assert calls[0]["state"]["messages"][-1]["content"] == "Read the README in my Project"
    assert "Access granted" not in repr(calls[0]["state"])
    assert result["relevant_app_skills"] == []
    assert result["relevant_focus_modes"] == ["project-focus:p1:readme"]
    question = calls[0]["questions"]["project_focus_0"]["instructions"]
    assert question["candidate_id"] == "project-focus:p1:readme"
    assert "reply using only information in the chat" in question["question"]
    assert "grants no file, tool or write access" in question["question"]
    assert result["relevant_rules"] == [{"id": "project-readme-rule", "revision": "v1", "source": "project", "load_mode": "auto_include"}]


@pytest.mark.asyncio
async def test_large_catalog_batches_all_candidates_and_retains_required_decisions(monkeypatch):
    from backend.shared.providers.typesafe.client import JevDecisionClient, MAX_QUESTIONS
    calls = []
    async def evaluate(**kwargs):
        JevDecisionClient._validate_request(kwargs["state"], kwargs["questions"])
        calls.append(kwargs)
        return DecisionResponse(model="jev", answers={key: {"type": "noul", "noul": .9}
            for key in kwargs["questions"]}, usage={"input_tokens": 10, "output_tokens": 2})
    monkeypatch.setattr(jev_preprocessing, "evaluate_jev_decisions", evaluate)
    questions = {"safety": {"type": "noul", "instructions": "Required safety decision"}}
    questions.update({f"focus_{i}": {"type": "noul", "instructions": f"Project candidate {i}"}
                      for i in range(MAX_QUESTIONS * 2)})
    response = await jev_preprocessing._evaluate_preprocessing_questions(state={"request": "Work on my Project"},
        questions=questions, secrets_manager=None, model_id="jev")
    assert len(calls) == 3
    assert set(response.answers) == set(questions)
    assert "safety" in calls[0]["questions"]
    assert all(call["state"] == calls[0]["state"] for call in calls)
    assert response.usage.input_tokens == 30


def test_serialized_budget_batches_long_metadata_without_dropping_ids():
    import json
    from backend.shared.providers.typesafe.client import MAX_SERIALIZED_REQUEST_CHARS
    state = {"messages": [{"role": "user", "content": "x" * 60_000}]}
    questions = {f"rule_{i}": {"type": "noul", "instructions": "metadata " + "x" * 2_000}
                 for i in range(70)}
    batches = jev_preprocessing._question_batches(state, questions)
    assert len(batches) > 1
    assert [key for batch in batches for key in batch] == list(questions)
    assert all(len(json.dumps({"state": state, "questions": batch}, ensure_ascii=False,
        separators=(",", ":"))) <= MAX_SERIALIZED_REQUEST_CHARS for batch in batches)


@pytest.mark.asyncio
async def test_oversized_catalog_rejected_before_any_partial_provider_call(monkeypatch):
    from unittest.mock import AsyncMock
    from backend.shared.providers.typesafe.client import MAX_QUESTIONS, DecisionRequestTooLarge
    evaluate = AsyncMock()
    monkeypatch.setattr(jev_preprocessing, "evaluate_jev_decisions", evaluate)
    questions = {f"candidate_{i}": {"type": "noul", "instructions": "Discovery"}
        for i in range(MAX_QUESTIONS * jev_preprocessing.MAX_PREPROCESSING_DECISION_BATCHES + 1)}
    with pytest.raises(DecisionRequestTooLarge):
        await jev_preprocessing._evaluate_preprocessing_questions(state={"request": "Code"},
            questions=questions, secrets_manager=None, model_id="jev")
    evaluate.assert_not_awaited()


@pytest.mark.asyncio
async def test_latest_request_suffix_preserved_while_optional_history_yields(monkeypatch):
    captured = []
    latest = "😀" * 12_000 + " FINAL USER INSTRUCTION"
    messages = jev_preprocessing._messages([
        {"role": "user", "content": "😀" * 8_000},
        {"role": "assistant", "content": "😀" * 8_000},
        {"role": "user", "content": latest},
    ])
    assert messages[-1]["content"] == latest

    async def evaluate(**kwargs):
        captured.append(kwargs["state"])
        return DecisionResponse(model="jev", answers={"ok": {"type": "noul", "noul": .9}})

    monkeypatch.setattr(jev_preprocessing, "evaluate_jev_decisions", evaluate)
    await jev_preprocessing._evaluate_preprocessing_questions(
        state={"messages": messages, "conversation_summary": {"text": "😀" * 4_000}},
        questions={"ok": {"type": "noul", "instructions": "route"}},
        secrets_manager=None, model_id="jev",
    )
    assert captured[0]["messages"] == [{"role": "user", "content": latest}]
    assert "conversation_summary" not in captured[0]


@pytest.mark.asyncio
async def test_essential_latest_request_too_large_never_sends_a_prefix(monkeypatch):
    from unittest.mock import AsyncMock
    from backend.shared.providers.typesafe.client import DecisionRequestTooLarge
    evaluate = AsyncMock()
    monkeypatch.setattr(jev_preprocessing, "evaluate_jev_decisions", evaluate)
    with pytest.raises(DecisionRequestTooLarge):
        await jev_preprocessing._evaluate_preprocessing_questions(
            state={"messages": jev_preprocessing._messages([
                {"role": "user", "content": "😀" * 16_000 + "important suffix"},
            ])}, questions={"ok": {"type": "noul", "instructions": "route"}},
            secrets_manager=None, model_id="jev",
        )
    evaluate.assert_not_awaited()


# contract-test: supporting surface=gui.web assertions=ai-model-routing.preprocessing.early-resolution
@pytest.mark.asyncio
async def test_reserved_stage_one_stops_before_project_specialist_and_reuses_snapshot(monkeypatch):
    calls = []
    async def evaluate(**kwargs):
        calls.append("stage-one")
        response = _routing_answer(kwargs["questions"])
        response.answers["project_target"] = jev_preprocessing.ChoiceAnswer(
            type="choice", choice="project-p1", confidence=.99,
            probabilities={"none": .01, "project-p1": .99})
        return response
    async def specialist(**kwargs):
        calls.append("specialist")
        return None
    async def publish(result):
        calls.append("mate")
    monkeypatch.setattr(jev_preprocessing, "_evaluate_preprocessing_questions", evaluate)
    monkeypatch.setattr(jev_preprocessing, "_select_project_specialist_with_jev", specialist)
    kwargs = dict(model_id="jev", secrets_manager=None, message_history=[],
        available_apps=["projects"], available_skills=[], available_focus_modes=[],
        project_candidates=[{"project_id": "p1", "name": "Project", "focuses": []}],
        topic_areas=["general_misc: General"], is_first_message=True,
        on_project_routing_resolved=publish)
    snapshot = await jev_preprocessing.decide_app_and_project_routing_with_jev(**kwargs, stage_one_only=True)
    assert calls == ["stage-one", "mate"]
    await jev_preprocessing.decide_app_and_project_routing_with_jev(**kwargs, precomputed_stage_one=snapshot)
    assert calls == ["stage-one", "mate", "mate", "specialist"]
    revoked = await jev_preprocessing.decide_app_and_project_routing_with_jev(
        **{**kwargs, "project_candidates": [{"project_id": "p2", "name": "Other"}]},
        precomputed_stage_one=snapshot)
    assert "pending_project_focus_id" not in revoked


# contract-test: supporting surface=rest_api assertions=ai-model-routing.preprocessing.missing-output-recovery
@pytest.mark.asyncio
async def test_preprocessing_recovery_uses_only_typed_decisions(monkeypatch):
    from backend.apps.ai.processing.jev_decisions import evaluate_jev_decisions
    from backend.shared.providers.typesafe.client import DEFAULT_JEV_MODEL, DecisionProviderUnavailable
    from backend.shared.providers.typesafe.models import DecisionResponse, NoulAnswer
    from backend.shared.python_utils.safety_decisions import FALLBACK_SAFETY_MODEL, JevDecisionClient

    seen = []

    async def evaluate(self, *, state, questions):
        seen.append(self._model)
        if self._model == DEFAULT_JEV_MODEL:
            raise DecisionProviderUnavailable("primary temporarily unavailable")
        return DecisionResponse(model=self._model, answers={"ok": NoulAnswer(type="noul", noul=0.1)})

    monkeypatch.setattr(JevDecisionClient, "evaluate", evaluate)
    response = await evaluate_jev_decisions(
        state={}, questions={"ok": {"type": "noul"}},
        secrets_manager=None, model_id=DEFAULT_JEV_MODEL, telemetry_purpose="preprocess_decision",
    )
    assert response.model == FALLBACK_SAFETY_MODEL
    assert seen == [DEFAULT_JEV_MODEL, FALLBACK_SAFETY_MODEL]


def _register_demo_case(monkeypatch):
    from backend.apps.ai.processing import use_case_routing
    monkeypatch.setitem(use_case_routing.USE_CASE_PROFILES, "demo_case", use_case_routing.UseCaseProfile(
        id="demo_case", criterion="A demonstration use case used only by this test.",
        models=("openai/gpt-6.1-sol", "anthropic/claude-haiku-5-5", "google/gemini-3.8-flash"),
        thinking_level="MEDIUM",
    ))


def _use_case_catalog(monkeypatch):
    import yaml
    providers = Path(__file__).resolve().parents[1] / "providers"
    catalog = {provider: yaml.safe_load((providers / f"{provider}.yml").read_text())
               for provider in ("inception", "google", "openai", "anthropic")}
    monkeypatch.setattr(preprocessor, "config_manager", SimpleNamespace(
        get_provider_config=lambda provider: catalog.get(provider),
        get_model_pricing=lambda provider, model_id: next(
            (entry for entry in catalog[provider]["models"] if entry["id"] == model_id), None),
        get_model_display_name=lambda model, _: model,
    ))
    monkeypatch.setattr(preprocessor, "is_provider_healthy", AsyncMock(return_value=True))
    leaderboard_tasks = ModuleType("backend.core.api.app.tasks.leaderboard_tasks")
    leaderboard_tasks.get_leaderboard_data = AsyncMock(return_value=None)
    monkeypatch.setitem(sys.modules, leaderboard_tasks.__name__, leaderboard_tasks)
    return catalog


def _use_case_decisions(choice="demo_case", confidence=.99):
    questions = jev_preprocessing._early_routing_questions(["general_misc: General"], False)
    questions.update(jev_preprocessing._public_decision_questions(False))
    response = _routing_answer(questions)
    if choice is None:
        response.answers.pop("use_case", None)
    else:
        response.answers["use_case"].choice = choice
        response.answers["use_case"].confidence = confidence
    decisions = jev_preprocessing._validated_early_decisions(response, ["general_misc: General"], False, False)
    assert decisions is not None
    return decisions


def _use_case_request(preferences=None):
    return AskSkillRequest(
        chat_id="use-case-test", message_id="use-case-message", user_id="use-case-user",
        user_id_hash="use-case-user-hash", message_history=[
            {"role": "user", "content": "Create a coffee shop logo as SVG", "created_at": 1},
        ], user_preferences=preferences or {},
    )


# contract-test: direct surface=rest_api assertions=ai-model-routing.use-case.specialised-automatic-models
@pytest.mark.asyncio
async def test_registered_use_case_selects_its_models_with_fallbacks_on_auto(monkeypatch):
    _use_case_catalog(monkeypatch)
    _register_demo_case(monkeypatch)
    decisions = _use_case_decisions()
    assert decisions["use_case"] == "demo_case"
    selected = await preprocessor._select_main_model(
        decisions, _use_case_request(), SimpleNamespace(enable_auto_model_selection=True), None, "use-case-test",
    )
    assert selected["selected_llm_for_main_id"] == "openai/gpt-6.1-sol"
    assert selected["selected_secondary_model_id"] == "anthropic/claude-haiku-5-5"
    assert selected["selected_fallback_model_id"] == "google/gemini-3.8-flash"
    assert selected["selected_llm_thinking_level"] == "MEDIUM"
    assert selected["use_case_val"] == "demo_case"
    assert selected["model_override_applied"] is False
    assert "Use case 'demo_case'" in selected["model_selection_reason"]


# contract-test: direct surface=rest_api assertions=ai-model-routing.use-case.specialised-automatic-models
@pytest.mark.asyncio
@pytest.mark.parametrize("explicit,preferences,expected", [
    (True, {}, "google/gemini-4-argon"),
    (False, {"default_ai_model_simple": "google/gemini-4-argon"}, "google/gemini-4-argon"),
])
async def test_use_case_never_replaces_an_exact_or_saved_model_choice(monkeypatch, explicit, preferences, expected):
    _use_case_catalog(monkeypatch)
    _register_demo_case(monkeypatch)
    selected = await preprocessor._select_main_model(
        _use_case_decisions(), _use_case_request(preferences),
        SimpleNamespace(enable_auto_model_selection=True),
        preprocessor.UserOverrides(model_id=expected) if explicit else None, "use-case-test",
    )
    assert selected["selected_llm_for_main_id"] == expected
    assert selected["use_case_val"] is None
    assert selected["model_override_applied"] is True


# contract-test: direct surface=rest_api assertions=ai-model-routing.use-case.specialised-automatic-models
@pytest.mark.asyncio
@pytest.mark.parametrize("choice,confidence", [("none", .99), ("demo_case", .2), (None, 0)])
async def test_missing_weak_or_absent_use_case_keeps_tier_routing(monkeypatch, choice, confidence):
    _use_case_catalog(monkeypatch)
    _register_demo_case(monkeypatch)
    decisions = _use_case_decisions(choice, confidence)
    assert decisions["use_case"] is None
    selected = await preprocessor._select_main_model(
        decisions, _use_case_request(), SimpleNamespace(enable_auto_model_selection=True), None, "use-case-test",
    )
    assert selected["selected_llm_for_main_id"] == "inception/mercury-3"
    assert selected["selected_llm_thinking_level"] == "MEDIUM"
    assert selected["use_case_val"] is None


# contract-test: supporting surface=rest_api assertions=ai-model-routing.use-case.specialised-automatic-models
def test_use_case_registry_drives_question_schema_and_known_models(monkeypatch):
    import yaml
    from backend.apps.ai.processing import use_case_routing
    schema = yaml.safe_load((Path(__file__).resolve().parents[1] / "apps/ai/base_instructions.yml").read_text())
    parameters = schema["preprocess_request_tool"]["function"]["parameters"]
    assert parameters["properties"]["use_case"]["enum"] == ["none", *use_case_routing.USE_CASE_PROFILES]
    assert "use_case" not in parameters["required"]
    catalog = _use_case_catalog(monkeypatch)
    _register_demo_case(monkeypatch)
    question = use_case_routing.use_case_question()
    assert list(question["criteria"]) == ["none", *use_case_routing.USE_CASE_PROFILES]
    for profile in use_case_routing.USE_CASE_PROFILES.values():
        assert profile.models
        for model_id in profile.models:
            provider, short_id = model_id.split("/", 1)
            entry = next((model for model in catalog[provider]["models"] if model["id"] == short_id), None)
            assert entry is not None, model_id
            assert entry["features"]["max_output_tokens"] >= 32000
    assert use_case_routing.use_case_model_candidates("unknown") == []
    assert use_case_routing.normalize_use_case(["demo_case"]) is None


# contract-test: direct surface=rest_api assertions=ai-model-routing.use-case.specialised-automatic-models
@pytest.mark.asyncio
async def test_empty_use_case_registry_asks_no_question_and_uses_tier_routing(monkeypatch):
    from backend.apps.ai.processing import use_case_routing
    _use_case_catalog(monkeypatch)
    assert use_case_routing.USE_CASE_PROFILES == {}
    assert use_case_routing.use_case_question() is None
    questions = jev_preprocessing._early_routing_questions(["general_misc: General"], False)
    assert "use_case" not in questions
    decisions = _use_case_decisions(None)
    assert decisions["use_case"] is None
    selected = await preprocessor._select_main_model(
        decisions, _use_case_request(), SimpleNamespace(enable_auto_model_selection=True), None, "use-case-test",
    )
    assert selected["selected_llm_for_main_id"] == "inception/mercury-3"
    assert selected["use_case_val"] is None


def test_ask_first_memory_is_offered_at_a_lower_relevance_than_auto_include():
    # Ask first Memories load only after approval; a near miss costs one question.
    near_miss = 0.71
    ask_first = {"id": "press-style", "source": "project", "load_mode": "ask_first"}
    auto_include = {"id": "press-style", "source": "project", "load_mode": "auto_include"}
    assert near_miss >= jev_preprocessing.rule_selection_threshold(ask_first)
    assert near_miss < jev_preprocessing.rule_selection_threshold(auto_include)
    assert jev_preprocessing.rule_selection_threshold({"id": "app-guide", "source": "app"}) == 0.75


@pytest.mark.asyncio
@pytest.mark.parametrize("authorized_project_id, expected", [("p1", ["code-write_specification"]), (None, [])])
async def test_project_chat_keeps_write_specification_layer_in_scope(monkeypatch, authorized_project_id, expected):
    """A new-feature request in a Project chat can auto-layer Write specification (focus-modes v3).

    The app shortlist picks the request's subject (reminders for a garden feature),
    not the code app; outside a Project the shortlist still scopes the focus mode.
    """
    offered = []

    async def evaluate(**kwargs):
        answers = {}
        for question_id, question in kwargs["questions"].items():
            if question["type"] == "noul":
                instructions = question.get("instructions")
                candidate = instructions.get("candidate_id") if isinstance(instructions, dict) else None
                if question_id.startswith("focus_"):
                    offered.append(candidate)
                answers[question_id] = {"type": "noul", "noul": .95 if candidate == "code-write_specification" else .05}
            else:
                choices = list(question["criteria"])
                answers[question_id] = {"type": "choice", "choice": choices[0],
                    "probabilities": {value: 1.0 if value == choices[0] else 0.0 for value in choices},
                    "confidence": .99}
        return DecisionResponse.model_validate({"model": "jev", "answers": answers, "usage": {}})

    monkeypatch.setattr(jev_preprocessing, "_evaluate_preprocessing_questions", evaluate)
    result = await jev_preprocessing.decide_preprocessing_with_jev(
        model_id="jev", secrets_manager=None,
        message_history=[{"role": "user", "sender_name": "user",
                          "content": "I want a new feature for my garden planner that reminds me when to water each bed."}],
        topic_areas=["general_misc: General"], available_apps=["reminder", "code"],
        selected_app_ids=["reminder"], available_skills=["reminder-set-reminder: Set a reminder"],
        available_focus_modes=["code-write_specification: Select when the user asks for a new feature.",
                               "code-debug: Select for a bug."],
        available_settings_and_memories={}, recent_skill_activity=[],
        conversation_summary=None, previous_category=None, is_first_message=False,
        authorized_project_id=authorized_project_id,
    )
    assert "code-debug" not in offered
    assert result["relevant_focus_modes"] == expected
