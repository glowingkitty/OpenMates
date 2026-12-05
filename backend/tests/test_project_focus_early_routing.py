"""Project routing stops at consent before private selection or answer setup."""

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from backend.apps.ai.processing import jev_preprocessing, preprocessor
from backend.apps.ai.skills.ask_skill import AskSkillRequest
from backend.shared.providers.typesafe.models import DecisionResponse

PROJECT = "11111111-1111-4111-8111-111111111111"
ITEM = "22222222-2222-4222-8222-222222222222"
PROMPT = "suggestions how to improve the readme of my OpenMates project?"


def answers_for(questions, *, project=True, specialist=False, project_confidence=.99):
    answers = {}
    for key, question in questions.items():
        if question["type"] == "noul":
            answers[key] = {"type": "noul", "noul": .9}
        else:
            choice = (f"project-{PROJECT}" if key == "project_target" and project
                      else "none" if key == "project_target"
                      else f"project-focus:{PROJECT}:{ITEM}" if key == "project_specialist" and specialist
                      else "default" if key == "project_specialist"
                      else next(iter(question["criteria"])))
            answers[key] = {"type": "choice", "choice": choice,
                            "confidence": project_confidence if key == "project_target" else .99,
                            "probabilities": {value: float(value == choice) for value in question["criteria"]}}
    return DecisionResponse.model_validate({"model": "jev", "answers": answers, "usage": {}})


# contract-test: supporting surface=gui.web assertions=projects.focus.inferred-consent,projects.focus.custom-catalog-privacy
@pytest.mark.asyncio
@pytest.mark.parametrize("has_custom_focus", [False, True])
async def test_project_route_skips_detailed_decisions_and_only_discovers_present_custom_focus(monkeypatch, has_custom_focus):
    calls = []

    async def evaluate(**kwargs):
        calls.append(kwargs)
        return answers_for(kwargs["questions"], specialist="project_specialist" in kwargs["questions"])

    monkeypatch.setattr(jev_preprocessing, "_evaluate_preprocessing_questions", evaluate)
    catalog = [{"focus_id": f"project-focus:{PROJECT}:{ITEM}", "item_id": ITEM,
                "revision": "a" * 64, "title": "Improve documentation",
                "description": "Review README quality", "when_to_use": "Documentation review"}] if has_custom_focus else []
    loader = AsyncMock(return_value=catalog)
    result = await jev_preprocessing.decide_app_and_project_routing_with_jev(
        model_id="test/jev", secrets_manager=None,
        message_history=[{"role": "user", "content": PROMPT}],
        available_apps=["projects", "web"], available_skills=["projects-create: Create project"],
        available_focus_modes=[], project_focus_catalog_loader=loader,
        project_candidates=[{"project_id": PROJECT, "name": "OpenMates", "summary": "", "focuses": catalog}],
    )
    assert result["pending_project_focus_id"] == f"project-{PROJECT}"
    assert len(calls) == (2 if has_custom_focus else 1)
    assert set(calls[0]["questions"]) == {"app_0", "app_1", "project_target"}
    assert all(not key.startswith(("skill_", "memory_")) for call in calls for key in call["questions"])
    loader.assert_awaited_once()
    if has_custom_focus:
        assert result["pending_project_specialist"]["item_id"] == ITEM
        assert set(calls[1]["questions"]) == {"project_specialist"}


# contract-test: supporting surface=gui.web assertions=projects.focus.inferred-consent,projects.focus.custom-catalog-privacy
@pytest.mark.asyncio
@pytest.mark.parametrize("scores,expected", [([.96, .91, .03], [0, 1]), ([.9, .51, .05], []), ([.08, .1, .05], [])])
async def test_second_jev_decision_selects_compatible_focuses_or_defaults(monkeypatch, scores, expected):
    rows = [{"focus_id": f"project-focus:{PROJECT}:{index}", "item_id": str(index),
             "revision": "a" * 64, "title": f"Focus option {index}",
             "description": "Relevant metadata", "document": "private text"} for index in range(3)]

    async def evaluate(**kwargs):
        assert all(question["type"] == "noul" for question in kwargs["questions"].values())
        assert "private text" not in repr(kwargs["state"])
        return DecisionResponse.model_validate({"model": "jev", "usage": {}, "answers": {
            f"project_specialist_{index}": {"type": "noul", "noul": score} for index, score in enumerate(scores)
        }})

    monkeypatch.setattr(jev_preprocessing, "_evaluate_preprocessing_questions", evaluate)
    chosen = await jev_preprocessing._select_project_specialist_with_jev(
        candidate={"project_id": PROJECT}, target=f"project-{PROJECT}", messages=[],
        project_focus_catalog_loader=AsyncMock(return_value=rows), secrets_manager=None,
        model_id="test/jev", telemetry_task_id=None,
    )
    assert [row["item_id"] for row in chosen] == [str(index) for index in expected]
    assert all("document" not in row for row in chosen)


# contract-test: supporting surface=gui.web assertions=projects.focus.inferred-consent,projects.focus.auto-selection-setting
@pytest.mark.asyncio
async def test_disabled_project_cannot_be_chosen_and_unrelated_request_skips_focus_discovery(monkeypatch):
    async def evaluate(**kwargs):
        assert "project_target" not in kwargs["questions"]
        return answers_for(kwargs["questions"], project=False)

    monkeypatch.setattr(jev_preprocessing, "_evaluate_preprocessing_questions", evaluate)
    loader = AsyncMock()
    result = await jev_preprocessing.decide_app_and_project_routing_with_jev(
        model_id="test/jev", secrets_manager=None, message_history=[{"role": "user", "content": PROMPT}],
        available_apps=["projects"], available_skills=[], available_focus_modes=[],
        project_candidates=[{"project_id": PROJECT, "name": "OpenMates", "auto_selection": False}],
        project_focus_catalog_loader=loader,
    )
    assert "pending_project_focus_id" not in result
    loader.assert_not_awaited()


# contract-test: supporting surface=gui.web assertions=projects.focus.inferred-consent,projects.memories.active-access
@pytest.mark.asyncio
@pytest.mark.parametrize("prompt", [
    PROMPT,
    "Summarize README.md in the disposable Project named OpenMates. Read the remote file; do not edit any files.",
])
async def test_whole_preprocessor_returns_consent_without_mates_rules_or_full_routing(monkeypatch, prompt):
    from backend.core.api.app.services import project_focus_request_service
    from backend.core.api.app.utils import server_mode
    request = AskSkillRequest(chat_id="chat", message_id="turn", user_id="user", user_id_hash="hash",
        message_history=[{"role": "user", "content": prompt, "created_at": 1}], current_user_content=prompt,
        client_capabilities=["project_file_jobs"], project_focus_candidates=[{"project_id": PROJECT, "name": "OpenMates", "focuses": []}])
    monkeypatch.setattr(server_mode, "is_payment_enabled", lambda: False)
    monkeypatch.setattr(preprocessor, "load_skill_ledger", AsyncMock(return_value=preprocessor.RoutingLedgerSnapshot(available=True, prompt_rows=())))
    monkeypatch.setattr(project_focus_request_service, "validated_project_candidates", AsyncMock(return_value=request.project_focus_candidates))
    async def evaluate(**kwargs):
        return answers_for(kwargs["questions"])
    monkeypatch.setattr(jev_preprocessing, "_evaluate_preprocessing_questions", evaluate)
    mates = AsyncMock(side_effect=AssertionError("Main/detail setup ran before Project consent"))
    result = await preprocessor.handle_preprocessing(
        request_data=request, base_instructions={"preprocess_request_tool": {}},
        skill_config=SimpleNamespace(default_llms=SimpleNamespace(decision_model="test/jev",
            main_processing_simple="test/main", main_processing_simple_name="Main")),
        cache_service=SimpleNamespace(get_user_by_id=AsyncMock(return_value={}), get_mates_configs=mates),
        secrets_manager=None, directus_service=None, encryption_service=None, discovered_apps_metadata={},
    )
    assert result.can_proceed and result.pending_project_focus_id == f"project-{PROJECT}"
    assert result.relevant_app_skills == [] and result.load_app_settings_and_memories == []
    assert result.relevant_rules is None
    assert "pending_project_focus_id" not in result.model_dump()
    mates.assert_not_awaited()


# contract-test: supporting surface=gui.web assertions=projects.focus.custom-catalog-privacy,projects.focus.inferred-consent
@pytest.mark.asyncio
async def test_unknown_catalog_requests_only_selected_project_then_reuses_stage_one(monkeypatch):
    calls = []
    async def evaluate(**kwargs):
        calls.append(kwargs)
        return answers_for(kwargs["questions"])
    monkeypatch.setattr(jev_preprocessing, "_evaluate_preprocessing_questions", evaluate)
    loader = AsyncMock(return_value=[])
    kwargs = dict(model_id="test/jev", secrets_manager=None,
        message_history=[{"role": "user", "content": PROMPT}],
        available_apps=["projects", "web"], available_skills=[], available_focus_modes=[],
        project_focus_catalog_loader=loader)
    result = await jev_preprocessing.decide_app_and_project_routing_with_jev(
        **kwargs, project_candidates=[{"project_id": PROJECT, "name": "OpenMates"}])
    assert result["pending_project_catalog_id"] == PROJECT
    loader.assert_not_awaited()
    ready = await jev_preprocessing.decide_app_and_project_routing_with_jev(
        **kwargs, project_candidates=[{"project_id": PROJECT, "name": "OpenMates", "focuses": []}],
        project_routing_focus_id=result["pending_project_focus_id"], selected_app_ids=result["selected_app_ids"])
    assert len(calls) == 1  # No repeated routing or empty-catalog Jev pass.
    assert "pending_project_catalog_id" not in ready
    assert ready["pending_project_focus_id"] == f"project-{PROJECT}"


# contract-test: supporting surface=gui.web assertions=projects.focus.inferred-consent,projects.files.chat-focus-required
@pytest.mark.asyncio
async def test_consent_stream_exits_before_main_context_or_provider_setup(monkeypatch):
    from backend.apps.ai.processing import main_processor, project_focus_orchestration
    from backend.apps.ai.utils.instruction_loader import load_base_instructions
    request = AskSkillRequest(chat_id="chat", message_id="turn", user_id="user", user_id_hash="hash",
        message_history=[], client_capabilities=["project_file_jobs"],
        project_focus_candidates=[{"project_id": PROJECT, "name": "OpenMates"}])
    result = preprocessor.PreprocessingResult(can_proceed=True, routing_only=True,
        pending_project_focus_id=f"project-{PROJECT}", relevant_focus_modes=[f"project-{PROJECT}"])
    proposal = AsyncMock(return_value='{"embed_id":"consent"}')
    context = AsyncMock(side_effect=AssertionError("Answer setup before consent"))
    provider = AsyncMock(side_effect=AssertionError("Answer inference before consent"))
    monkeypatch.setattr(project_focus_orchestration, "request_project_focus", proposal)
    monkeypatch.setattr(main_processor, "_load_main_agentic_context", context)
    monkeypatch.setattr(main_processor, "call_main_llm_stream", provider)
    chunks = [chunk async for chunk in main_processor.handle_main_processing(
        task_id="task", request_data=request, preprocessing_results=result, base_instructions=load_base_instructions(),
        directus_service=None, encryption_service=None, user_vault_key_id=None,
        all_mates_configs=[], discovered_apps_metadata={})]
    assert chunks[-1]["__awaiting_focus_mode_confirmation__"] is True
    proposal.assert_awaited_once()
    context.assert_not_awaited()
    provider.assert_not_awaited()


# contract-test: supporting surface=gui.web assertions=projects.focus.inferred-consent,projects.files.chat-focus-required
@pytest.mark.asyncio
@pytest.mark.parametrize("staged", [False, True])
async def test_compact_routing_failure_retains_named_project_consent_boundary(monkeypatch, staged):
    from backend.core.api.app.services import project_focus_request_service
    from backend.core.api.app.utils import server_mode
    request = AskSkillRequest(chat_id="chat", message_id="turn", user_id="user", user_id_hash="hash",
        message_history=[{"role": "user", "content": PROMPT, "created_at": 1}], current_user_content=PROMPT,
        client_capabilities=["project_file_jobs"], project_focus_candidates=[{"project_id": PROJECT, "name": "OpenMates", "focuses": []}])
    if staged:
        request.current_user_content = "Review the project I just connected"
        request.project_routing_focus_id = f"project-{PROJECT}"
    monkeypatch.setattr(server_mode, "is_payment_enabled", lambda: False)
    monkeypatch.setattr(preprocessor, "load_skill_ledger", AsyncMock(return_value=preprocessor.RoutingLedgerSnapshot(available=True, prompt_rows=())))
    monkeypatch.setattr(project_focus_request_service, "validated_project_candidates", AsyncMock(return_value=request.project_focus_candidates))
    monkeypatch.setattr(jev_preprocessing, "_evaluate_preprocessing_questions", AsyncMock(side_effect=RuntimeError("Provider unavailable")))
    forbidden = AsyncMock(side_effect=AssertionError("Detailed inference ran before consent"))
    monkeypatch.setattr(preprocessor, "call_preprocessing_llm", forbidden)
    result = await preprocessor.handle_preprocessing(
        request_data=request, base_instructions={"preprocess_request_tool": {}},
        skill_config=SimpleNamespace(default_llms=SimpleNamespace(decision_model=None if staged else "test/jev", main_processing_simple="test/main", main_processing_simple_name="Main")),
        cache_service=SimpleNamespace(get_user_by_id=AsyncMock(return_value={})), secrets_manager=None,
        directus_service=None, encryption_service=None, discovered_apps_metadata={})
    assert result.routing_only and result.pending_project_focus_id == f"project-{PROJECT}"
    assert result.selected_app_ids is None  # Detailed fallback runs after activation.
    forbidden.assert_not_awaited()


# contract-test: supporting surface=gui.web assertions=projects.focus.custom-catalog-privacy,projects.focus.inferred-consent
@pytest.mark.asyncio
@pytest.mark.parametrize("failure_stage", ["catalog", "specialist"])
async def test_optional_focus_failure_preserves_selected_project_without_another_routing_pass(monkeypatch, failure_stage):
    calls = []
    async def evaluate(**kwargs):
        calls.append(kwargs)
        if "project_specialist" in kwargs["questions"]:
            raise RuntimeError("Optional provider unavailable")
        return answers_for(kwargs["questions"])
    monkeypatch.setattr(jev_preprocessing, "_evaluate_preprocessing_questions", evaluate)
    catalog = [{"focus_id": f"project-focus:{PROJECT}:{ITEM}", "item_id": ITEM,
                "revision": "a" * 64, "title": "Documentation"}]
    loader = (AsyncMock(side_effect=RuntimeError("Metadata unavailable")) if failure_stage == "catalog"
              else AsyncMock(return_value=catalog))
    result = await jev_preprocessing.decide_app_and_project_routing_with_jev(
        model_id="test/jev", secrets_manager=None, message_history=[{"role": "user", "content": PROMPT}],
        available_apps=["projects"], available_skills=[], available_focus_modes=[],
        project_candidates=[{"project_id": PROJECT, "name": "OpenMates", "focuses": catalog}],
        project_focus_catalog_loader=loader)
    assert result["pending_project_focus_id"] == f"project-{PROJECT}"
    assert "pending_project_specialist" not in result
    assert len(calls) == (1 if failure_stage == "catalog" else 2)


# contract-test: supporting surface=gui.web assertions=projects.focus.inferred-consent,projects.focus.custom-catalog-privacy
@pytest.mark.asyncio
@pytest.mark.parametrize("confidence,focuses", [(.4, []), (.4, None)])
async def test_named_readme_fallback_exits_before_detailed_preprocessing(
    monkeypatch, caplog, confidence, focuses,
):
    from backend.core.api.app.services import project_focus_request_service, project_focus_routing
    from backend.core.api.app.utils import server_mode

    candidate = {"project_id": PROJECT, "name": "OpenMates", "auto_selection": True}
    if focuses is not None:
        candidate["focuses"] = focuses
    request = AskSkillRequest(
        chat_id="chat", message_id="turn", user_id="user", user_id_hash="hash",
        message_history=[{"role": "user", "content": PROMPT, "created_at": 1}],
        current_user_content=PROMPT, client_capabilities=["project_file_jobs"],
        project_focus_candidates=[candidate],
    )
    monkeypatch.setattr(server_mode, "is_payment_enabled", lambda: False)
    monkeypatch.setattr(preprocessor, "load_skill_ledger", AsyncMock(return_value=preprocessor.RoutingLedgerSnapshot(available=True, prompt_rows=())))
    monkeypatch.setattr(project_focus_request_service, "validated_project_candidates", AsyncMock(return_value=[candidate]))
    private_catalog = AsyncMock(side_effect=AssertionError("Private Focus discovery before consent"))
    monkeypatch.setattr(project_focus_routing, "validated_focus_candidates_for_project", private_catalog)
    monkeypatch.setattr(jev_preprocessing, "_evaluate_preprocessing_questions",
                        AsyncMock(side_effect=lambda **kwargs: answers_for(kwargs["questions"], project=confidence < .65,
                                                                           project_confidence=confidence)))
    # Other backend tests install JSON handlers and may disable propagation at
    # an ancestor. Capture directly on both loggers, restoring their handlers
    # through monkeypatch after this case.
    for logger in (preprocessor.logger, jev_preprocessing.logger):
        monkeypatch.setattr(logger, "handlers", [*logger.handlers, caplog.handler])
    mates = AsyncMock(side_effect=AssertionError("Detailed preprocessing ran before consent"))
    with caplog.at_level("INFO"):
        result = await preprocessor.handle_preprocessing(
            request_data=request, base_instructions={"preprocess_request_tool": {}},
            skill_config=SimpleNamespace(default_llms=SimpleNamespace(
                decision_model="test/jev", main_processing_simple="test/main",
                main_processing_simple_name="Main")),
            cache_service=SimpleNamespace(get_user_by_id=AsyncMock(return_value={}), get_mates_configs=mates),
            secrets_manager=None, directus_service=None, encryption_service=None,
            discovered_apps_metadata={},
        )
    assert result.routing_only and result.pending_project_focus_id == f"project-{PROJECT}"
    assert result.pending_project_catalog_id == (PROJECT if focuses is None else None)
    assert result.selected_app_ids == ["projects"]
    mates.assert_not_awaited()
    private_catalog.assert_not_awaited()
    assert "Compact Project named-file fallback outcome=selected" in caplog.text
    assert "Compact Project target task=chat_turn outcome=" in caplog.text


@pytest.mark.asyncio
@pytest.mark.parametrize("text,ambiguous", [
    (PROMPT, False),
    ("Do not read my OpenMates README; give general advice.", False),
    ("Don't open the OpenMates files; just explain Markdown.", False),
    (PROMPT, True),
])
# contract-test: supporting surface=gui.web assertions=projects.focus.inferred-consent,projects.memories.active-access
async def test_confident_none_or_refusal_cannot_be_reselected_by_detailed_routing(monkeypatch, text, ambiguous):
    from backend.apps.ai.processing import agentic_context, context_preselection
    from backend.core.api.app.services import project_focus_request_service
    from backend.core.api.app.utils import server_mode

    candidate = {"project_id": PROJECT, "name": "OpenMates", "focuses": [],
                 "focus_activation_policy": "immediate"}
    candidates = [candidate]
    if ambiguous:
        candidates.append({**candidate, "project_id": "33333333-3333-4333-8333-333333333333"})
    request = AskSkillRequest(chat_id="chat", message_id="turn", user_id="user", user_id_hash="hash",
        message_history=[{"role": "user", "content": text, "created_at": 1}], current_user_content=text,
        client_capabilities=["project_file_jobs"], project_focus_candidates=candidates)
    monkeypatch.setattr(server_mode, "is_payment_enabled", lambda: False)
    monkeypatch.setattr(preprocessor, "load_skill_ledger", AsyncMock(return_value=preprocessor.RoutingLedgerSnapshot(available=True, prompt_rows=())))
    monkeypatch.setattr(project_focus_request_service, "validated_project_candidates", AsyncMock(return_value=candidates))
    # This case tests Project consent/refusal filtering, not model availability.
    # Keep its existing synthetic model fixture independent of /app provider YAML.
    monkeypatch.setattr(preprocessor, "_select_main_model", AsyncMock(return_value={
        "complexity_val": preprocessor.normalize_request_tier("simple"),
        "task_area_val": "general", "user_unhappy_val": False,
        "enable_subchats_val": False, "china_related": False, "has_image_upload_embed": False,
        "selected_llm_for_main_id": "test/main", "selected_llm_for_main_name": "Main",
        "selected_secondary_model_id": None, "selected_fallback_model_id": None,
        "model_selection_reason": "provider-free routing fixture", "filtered_cn_models": False,
        "model_override_applied": False, "model_selection_unavailable": False,
        "selected_llm_thinking_level": None,
    }))
    compact = AsyncMock(side_effect=lambda **kwargs: answers_for(kwargs["questions"], project=ambiguous,
        project_confidence=.4 if ambiguous else .99))
    monkeypatch.setattr(jev_preprocessing, "_evaluate_preprocessing_questions", compact)
    monkeypatch.setattr(agentic_context, "private_focus_candidates", AsyncMock(return_value=[]))
    monkeypatch.setattr(agentic_context, "fresh_project", AsyncMock(return_value=None))
    monkeypatch.setattr(context_preselection, "discover_workflow_metadata", AsyncMock(return_value=[]))

    async def detailed(**kwargs):
        assert not any(f"project-{PROJECT}" in focus for focus in kwargs["available_focus_modes"])
        # Even a contradictory detailed-model suggestion must be filtered.
        return {"harmful_or_illegal": 0, "misuse_risk": 0, "complexity": "simple",
                "topic_area": "general", "topic_shift": "same_topic", "output_language": "en",
                "china_model_sensitive": False, "relevant_focus_modes": [f"project-{PROJECT}"],
                "relevant_app_skills": [], "selected_app_ids": []}

    detail = AsyncMock(side_effect=detailed)
    monkeypatch.setattr(preprocessor, "decide_preprocessing_with_jev", detail)
    result = await preprocessor.handle_preprocessing(
        request_data=request, base_instructions={"preprocess_request_tool": {}},
        skill_config=SimpleNamespace(default_llms=SimpleNamespace(
            decision_model="test/jev", preprocessing_model="test/preprocess",
            main_processing_simple="test/main", main_processing_simple_name="Main"),
            preprocessing_thresholds=SimpleNamespace(harmful_content_score=7, misuse_risk_score=7),
            enable_auto_model_selection=False),
        cache_service=SimpleNamespace(get_user_by_id=AsyncMock(return_value={}),
            get_mates_configs=AsyncMock(return_value=[SimpleNamespace(id="sophia", name="Sophia",
                category="general_knowledge", description="General help")])),
        secrets_manager=None, directus_service=None, encryption_service=None, discovered_apps_metadata={},
    )
    assert result.can_proceed and not result.routing_only
    assert result.pending_project_focus_id is None
    assert result.relevant_focus_modes == []
    detail.assert_awaited_once()
    assert compact.await_count == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("text,candidates,capability", [
    ("Write an email about OpenMates", [{"project_id": PROJECT, "name": "OpenMates"}], True),
    ("Create a new OpenMates Project", [{"project_id": PROJECT, "name": "OpenMates"}], True),
    ("Read the README of OpenMates and Garden notes", [
        {"project_id": PROJECT, "name": "OpenMates"},
        {"project_id": "33333333-3333-4333-8333-333333333333", "name": "Garden notes"},
    ], True),
    ("Read the README of OpenMates", [
        {"project_id": PROJECT, "name": "OpenMates"},
        {"project_id": "33333333-3333-4333-8333-333333333333", "name": "OpenMates"},
    ], True),
    (PROMPT, [{"project_id": PROJECT, "name": "OpenMates", "auto_selection": False}], True),
    (PROMPT, [{"project_id": PROJECT, "name": "OpenMates"}], False),
])
# contract-test: supporting surface=gui.web assertions=projects.focus.inferred-consent,projects.focus.auto-selection-setting
async def test_named_file_fallback_requires_intent_unique_eligible_project_and_capability(
    monkeypatch, text, candidates, capability,
):
    from backend.core.api.app.services import project_focus_request_service
    from backend.core.api.app.utils import server_mode

    request = AskSkillRequest(
        chat_id="chat", message_id="turn", user_id="user", user_id_hash="hash",
        message_history=[{"role": "user", "content": text, "created_at": 1}],
        current_user_content=text,
        client_capabilities=["project_file_jobs"] if capability else [],
        project_focus_candidates=candidates,
    )
    monkeypatch.setattr(server_mode, "is_payment_enabled", lambda: False)
    monkeypatch.setattr(preprocessor, "load_skill_ledger", AsyncMock(return_value=preprocessor.RoutingLedgerSnapshot(available=True, prompt_rows=())))
    monkeypatch.setattr(project_focus_request_service, "validated_project_candidates", AsyncMock(return_value=candidates))
    monkeypatch.setattr(preprocessor, "load_mates_config", lambda: [])
    monkeypatch.setattr(jev_preprocessing, "_evaluate_preprocessing_questions",
                        AsyncMock(side_effect=lambda **kwargs: answers_for(kwargs["questions"], project=False)))
    mates = AsyncMock(return_value=[])
    result = await preprocessor.handle_preprocessing(
        request_data=request, base_instructions={"preprocess_request_tool": {}},
        skill_config=SimpleNamespace(default_llms=SimpleNamespace(
            decision_model="test/jev", main_processing_simple="test/main",
            main_processing_simple_name="Main")),
        cache_service=SimpleNamespace(get_user_by_id=AsyncMock(return_value={}), get_mates_configs=mates),
        secrets_manager=None, directus_service=None, encryption_service=None,
        discovered_apps_metadata={},
    )
    assert not result.routing_only
    assert result.pending_project_focus_id is None
    mates.assert_awaited_once()


# contract-test: supporting surface=gui.web assertions=ai-model-routing.preprocessing.early-resolution,projects.focus.inferred-consent
@pytest.mark.asyncio
async def test_project_mate_feedback_precedes_specialist_and_consent(monkeypatch):
    from backend.core.api.app.services import project_focus_request_service
    from backend.core.api.app.services import project_focus_routing
    from backend.core.api.app.utils import server_mode
    events = []
    request = AskSkillRequest(chat_id="chat", message_id="turn", user_id="user", user_id_hash="hash",
        message_history=[{"role": "user", "content": PROMPT, "created_at": 1}], current_user_content=PROMPT,
        client_capabilities=["project_file_jobs"],
        project_focus_candidates=[{"project_id": PROJECT, "name": "OpenMates", "focuses": []}])
    monkeypatch.setattr(server_mode, "is_payment_enabled", lambda: False)
    monkeypatch.setattr(preprocessor, "load_skill_ledger", AsyncMock(return_value=preprocessor.RoutingLedgerSnapshot(available=True, prompt_rows=())))
    monkeypatch.setattr(project_focus_request_service, "validated_project_candidates", AsyncMock(return_value=request.project_focus_candidates))
    monkeypatch.setattr(preprocessor, "load_mates_config", lambda: [SimpleNamespace(id="mate", category="general_knowledge")])
    monkeypatch.setattr(preprocessor, "_select_main_model", AsyncMock(return_value={
        "selected_llm_for_main_id": "permitted/model", "selected_llm_for_main_name": "Permitted", "complexity_val": "simple"}))
    async def catalog(*args, **kwargs):
        assert events == ["stage1", "mate"]
        events.append("catalog")
        return [{"focus_id": f"project-focus:{PROJECT}:{ITEM}", "item_id": ITEM,
                 "revision": "a" * 64, "title": "Docs"}]
    monkeypatch.setattr(project_focus_routing, "validated_focus_candidates_for_project", catalog)
    async def evaluate(**kwargs):
        specialist = "project_specialist" in kwargs["questions"]
        if specialist:
            assert events == ["stage1", "mate", "catalog"]
        events.append("specialist" if specialist else "stage1")
        return answers_for(kwargs["questions"], specialist=specialist)
    monkeypatch.setattr(jev_preprocessing, "_evaluate_preprocessing_questions", evaluate)
    async def feedback(payload):
        assert payload["model_id"] == "permitted/model"
        assert payload["mate_id"] == "mate"
        events.append("mate")
    result = await preprocessor.handle_preprocessing(
        request_data=request, base_instructions={"preprocess_request_tool": {}},
        skill_config=SimpleNamespace(default_llms=SimpleNamespace(decision_model="test/jev",
            main_processing_simple="test/main", main_processing_simple_name="Main")),
        cache_service=SimpleNamespace(get_user_by_id=AsyncMock(return_value={}),
                                      get_chat_list_item_data=AsyncMock(return_value=None)),
        secrets_manager=None, directus_service=None, encryption_service=None, discovered_apps_metadata={},
        on_early_routing=feedback,
    )
    assert events == ["stage1", "mate", "catalog", "specialist"]
    assert result.routing_only and result.pending_project_focus_id == f"project-{PROJECT}"
    assert result.pending_project_specialist["revision"] == "a" * 64
    assert result.selected_main_llm_model_id == "permitted/model"
    assert result.selected_mate_id == "mate"
    assert result.relevant_app_skills == []
