# contract-test-file: infrastructure
# backend/tests/test_focus_mode_routing.py
# Regression coverage for focus-mode routing state transitions.
# Relevant focus modes are activation candidates only; active focus state alone
# may enable focus-specific execution policy such as Deep research delegation.
# Keep these tests dependency-free so routing regressions fail deterministically.

from pathlib import Path

from backend.apps.ai.processing.focus_mode_routing import (
    gate_tools_for_deep_research,
    gate_tools_for_spec_handoff,
    resolve_deep_research_tool_choice,
    resolve_subchat_enablement,
    should_expose_subchat_tool,
    should_force_deep_research_delegation,
    should_enable_subchats_for_active_focus,
    workflow_clarification_skill_scope,
    focus_offered_app_scope,
    focus_offered_skill_scope,
    resolve_automatic_focus_proposal,
)


# contract-test: supporting surface=cli assertions=focus-modes.natural-request
def test_unique_opted_in_public_match_proposes_activation_before_answer() -> None:
    assert resolve_automatic_focus_proposal(
        relevant_focus_modes=["web-research"], eligible_focus_ids={"web-research"},
        has_active_focus=False, chat_depth=0, is_continuation=False,
        exact_skill_request=False, explicit_focus_request=False, apps_enabled=True,
    ) == "web-research"
    # The proposal still does not enable research until its transition is accepted.
    assert should_enable_subchats_for_active_focus(None) is False


# contract-test: supporting surface=cli assertions=focus-modes.natural-request
def test_automatic_public_focus_does_not_override_selection_or_rejection() -> None:
    baseline = dict(
        relevant_focus_modes=["web-research"], eligible_focus_ids={"web-research"},
        has_active_focus=False, chat_depth=0, is_continuation=False,
        exact_skill_request=False, explicit_focus_request=False, apps_enabled=True,
    )
    for change in (
        {"relevant_focus_modes": []}, {"eligible_focus_ids": set()},
        {"relevant_focus_modes": ["web-research", "politics-prepare_discussion"]},
        {"has_active_focus": True}, {"chat_depth": 1}, {"is_continuation": True},
        {"exact_skill_request": True}, {"explicit_focus_request": True},
        {"apps_enabled": False},
    ):
        assert resolve_automatic_focus_proposal(**(baseline | change)) is None


def test_explicit_workflow_clarification_uses_only_workflow_skills() -> None:
    assert workflow_clarification_skill_scope(
        active_focus_id=None,
        relevant_focus_modes=["workflows-clarify_workflows"],
        explicit_focus_mention=True,
    ) == {"workflows-search", "workflows-create-or-modify"}
    assert workflow_clarification_skill_scope(
        active_focus_id="workflows-clarify_workflows",
        relevant_focus_modes=[],
        explicit_focus_mention=False,
    ) == {"workflows-search", "workflows-create-or-modify"}
    assert workflow_clarification_skill_scope(
        active_focus_id=None,
        relevant_focus_modes=["workflows-clarify_workflows"],
        explicit_focus_mention=False,
    ) is None


def test_relevant_deep_research_does_not_enable_subchats_by_itself() -> None:
    assert should_enable_subchats_for_active_focus(None) is False


def test_active_deep_research_enables_subchats() -> None:
    assert should_enable_subchats_for_active_focus("web-research") is True


# contract-test: supporting surface=rest_api assertions=focus-modes.guided-spec-authoring,chat-orchestration.sub-chats.general-delegation
def test_write_specification_always_offers_sub_chats_at_the_top_level() -> None:
    # Its hand-off checks each assumption and implements each Task in a sub-chat.
    assert should_enable_subchats_for_active_focus("code-write_specification") is True
    assert resolve_subchat_enablement(False, active_focus_id="code-write_specification") is True
    assert resolve_subchat_enablement(False, active_focus_id=None) is False
    # Only Deep research forces delegation and hides the other tools; the spec chat keeps its skills.
    assert should_force_deep_research_delegation(
        active_focus_id="code-write_specification", chat_depth=0, is_sub_chat_continuation=False) is False
    tools = [{"function": {"name": "plans-create"}}]
    assert gate_tools_for_deep_research(
        tools, active_focus_id="code-write_specification", start_sub_chats_tool={"function": {"name": "start_sub_chats"}}) == tools


def test_active_deep_research_overrides_preprocessing_subchat_decision() -> None:
    assert resolve_subchat_enablement(False, active_focus_id="web-research") is True


def test_existing_subchat_enablement_is_preserved_without_active_focus() -> None:
    assert resolve_subchat_enablement(True, active_focus_id=None) is True


def test_relevant_deep_research_preserves_preselected_tools() -> None:
    web_search_tool = {"function": {"name": "web-search"}}
    activate_focus_tool = {"function": {"name": "activate_focus_mode"}}
    start_sub_chats_tool = {"function": {"name": "start_sub_chats"}}
    available_tools = [web_search_tool, activate_focus_tool, start_sub_chats_tool]

    gated_tools = gate_tools_for_deep_research(
        available_tools,
        active_focus_id=None,
        start_sub_chats_tool=start_sub_chats_tool,
    )

    assert gated_tools == available_tools


def test_active_deep_research_forces_sub_chat_delegation() -> None:
    web_search_tool = {"function": {"name": "web-search"}}
    start_sub_chats_tool = {"function": {"name": "start_sub_chats"}}

    gated_tools = gate_tools_for_deep_research(
        [web_search_tool, start_sub_chats_tool],
        active_focus_id="web-research",
        start_sub_chats_tool=start_sub_chats_tool,
    )

    assert gated_tools == [start_sub_chats_tool]


def test_active_deep_research_requires_the_sub_chat_tool() -> None:
    assert resolve_deep_research_tool_choice(
        "auto",
        active_focus_id="web-research",
        chat_depth=0,
        is_sub_chat_continuation=False,
    ) == "required"


def test_deep_research_does_not_override_terminal_no_tool_choice() -> None:
    assert resolve_deep_research_tool_choice(
        "none",
        active_focus_id="web-research",
        chat_depth=0,
        is_sub_chat_continuation=False,
    ) == "none"


def test_deep_research_synthesis_does_not_restart_delegation() -> None:
    assert should_force_deep_research_delegation(
        active_focus_id="web-research",
        chat_depth=0,
        is_sub_chat_continuation=True,
    ) is False
    assert resolve_deep_research_tool_choice(
        "auto",
        active_focus_id="web-research",
        chat_depth=0,
        is_sub_chat_continuation=True,
    ) == "auto"
    assert should_expose_subchat_tool(
        enable_subchats=True,
        chat_depth=0,
        is_sub_chat_continuation=True,
    ) is False


def test_child_chat_can_still_delegate_one_level_deeper() -> None:
    assert should_expose_subchat_tool(
        enable_subchats=True,
        chat_depth=1,
        is_sub_chat_continuation=False,
    ) is True


def test_deep_research_child_executes_its_angle_without_more_delegation() -> None:
    assert should_expose_subchat_tool(
        enable_subchats=True,
        chat_depth=1,
        is_sub_chat_continuation=False,
        active_focus_id="web-research",
    ) is False


def _focus_prompt_scope(active_focus_id="jobs-career_insights", *, language="en", inline=None, translation_available=True,
                        active_project_focus=None):
    """Execute the production prompt-assembly slice without importing providers.

    This is supporting unit evidence only; real authenticated inference tests
    remain required to establish the public behavior across requests.
    """
    import ast
    import logging
    from types import SimpleNamespace
    from typing import Optional
    from backend.apps.ai.processing import focus_mode_routing

    source = Path("backend/apps/ai/processing/main_processor.py").read_text()
    tree = ast.parse(source)
    function = next(n for n in tree.body if isinstance(n, ast.AsyncFunctionDef) and n.name == "handle_main_processing")
    start = next(i for i, n in enumerate(function.body) if isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "active_focus_definition" for t in n.targets))
    end = next(i for i, n in enumerate(function.body) if isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "follow_up_suggestions_enabled" for t in n.targets))
    instruction = "Full focus instruction: ask about constraints.\nPreserve all configured details."
    translator = SimpleNamespace(get_nested_translation=lambda key, lang="en": instruction if lang == "en" and translation_available else None)
    from backend.apps.ai.processing import agentic_context, focus_layering
    scope = {**vars(focus_mode_routing), **vars(focus_layering), "agentic_context": agentic_context,
             "directus_service": None, "cache_service": None, "turn_timeline": SimpleNamespace(mark=lambda *_: None)}
    # The production slice records setup timing; its enclosing helper is outside
    # this prompt-only test. Preserve all prompt assertions while supplying it.
    scope["mark_project_reference_setup"] = lambda stage: None
    scope.update(active_project_focus=active_project_focus, Optional=Optional, logger=logging.getLogger(__name__), log_prefix="test", request_data=SimpleNamespace(active_focus_id=active_focus_id), discovered_apps_metadata={"jobs": SimpleNamespace(focuses=[SimpleNamespace(id="career_insights", phases=None, system_prompt=inline, systemprompt_translation_key="focus_modes.jobs_career_insights.systemprompt")])}, prompt_parts=["Base instructions"], preprocessing_results=SimpleNamespace(output_language=language), translation_service=translator, TranslationService=lambda: translator, chat_depth=0)
    import asyncio
    run_slice = ast.AsyncFunctionDef(name="run_focus_slice",
        args=ast.arguments(posonlyargs=[], args=[], kwonlyargs=[], kw_defaults=[], defaults=[]),
        body=function.body[start:end] + [ast.Return(value=ast.Call(func=ast.Name(id="locals", ctx=ast.Load()), args=[], keywords=[]))],
        decorator_list=[])
    module = ast.fix_missing_locations(ast.Module(body=[run_slice], type_ignores=[]))
    exec(compile(module, "production-focus-prompt", "exec"), scope)
    scope.update(asyncio.run(scope["run_focus_slice"]()))
    return scope, instruction


# contract-test: supporting surface=rest_api assertions=focus-modes.full-instruction
def test_translation_only_focus_instruction_on_each_active_request():
    for _ in range(3):
        scope, instruction = _focus_prompt_scope()
        assert instruction in "\n".join(scope["prompt_parts"])


# contract-test: supporting surface=rest_api assertions=focus-modes.off-instruction
def test_off_focus_excludes_instruction():
    scope, instruction = _focus_prompt_scope(None)
    assert instruction not in "\n".join(scope["prompt_parts"])


# contract-test: supporting surface=rest_api assertions=focus-modes.off-instruction,focus-modes.history-events
def test_ai_deactivation_removes_instruction_before_next_inference():
    import ast
    import asyncio
    import json
    import logging
    from types import SimpleNamespace
    from backend.apps.ai.processing import focus_mode_routing

    tree = ast.parse(Path("backend/apps/ai/processing/main_processor.py").read_text())
    branch = next(n for n in ast.walk(tree) if isinstance(n, ast.If) and isinstance(n.test, ast.Compare) and isinstance(n.test.left, ast.Name) and n.test.left.id == "skill_id" and any(isinstance(v, ast.Constant) and v.value == "deactivate_focus_mode" for v in n.test.comparators))
    body = [n for n in branch.body if not isinstance(n, ast.Continue)]
    function = ast.AsyncFunctionDef(name="run_branch", args=ast.arguments(posonlyargs=[], args=[
        ast.arg(arg="active_focus_prompt_section"), ast.arg(arg="answer_recovery_system_prompt"),
        ast.arg(arg="agentic_section"), ast.arg(arg="active_project_focus")], kwonlyargs=[], kw_defaults=[], defaults=[]), body=body + [ast.Return(value=ast.Call(func=ast.Name(id="locals", ctx=ast.Load()), args=[], keywords=[]))], decorator_list=[])
    module = ast.fix_missing_locations(ast.Module(body=[function], type_ignores=[]))
    instruction = "Full focus instruction"
    focus_part = f"--- Active Focus: jobs-career_insights ---\n{instruction}\n--- End Active Focus ---"
    from backend.apps.ai.processing import focus_layering
    scope = {**vars(focus_mode_routing), **vars(focus_layering)}
    scope.update(layer_precedence_section=None, project_phase_prompt_section=None)
    scope.update(json=json, logger=logging.getLogger(__name__), log_prefix="test", request_data=SimpleNamespace(active_focus_id="jobs-career_insights", user_id="owner", chat_id="chat"), cache_service=None, phase_redis=None, focus_phase_runtimes=[], current_message_history=[], tool_call_id="deactivate-1", tool_name="system-deactivate_focus_mode", prompt_parts=[focus_part, "Base instructions"], active_focus_prompt_text=instruction, active_focus_prompt_section=focus_part, full_system_prompt=focus_part + "\n\nBase instructions")
    from backend.apps.ai.processing.focus_phases import invalidate_phase_runtime
    scope["invalidate_phase_runtime"] = invalidate_phase_runtime
    exec(compile(module, "production-focus-deactivate", "exec"), scope)
    result = asyncio.run(scope["run_branch"](focus_part, scope["full_system_prompt"], "", None))
    assert scope["request_data"].active_focus_id is None
    assert instruction not in result.get("full_system_prompt", scope["full_system_prompt"])
    assert instruction not in result["answer_recovery_system_prompt"]
    transitions = [message for message in scope["current_message_history"] if message["role"] == "system"]
    assert len(transitions) == 1
    assert "jobs-career_insights" in transitions[0]["content"]
    assert instruction not in transitions[0]["content"]



# contract-test: supporting surface=rest_api assertions=focus-modes.full-instruction
def test_active_focus_language_fallback_keeps_full_instruction():
    scope, instruction = _focus_prompt_scope(language="xx")
    assert instruction in "\n".join(scope["prompt_parts"])


# contract-test: supporting surface=rest_api assertions=focus-modes.full-instruction
def test_inline_focus_instruction_preserves_precedence():
    scope, translated = _focus_prompt_scope(inline="Full inline instruction")
    assert "Full inline instruction" in "\n".join(scope["prompt_parts"])
    assert translated not in "\n".join(scope["prompt_parts"])


# contract-test: supporting surface=rest_api assertions=focus-modes.full-instruction
def test_missing_active_focus_instruction_does_not_silently_answer_unfocused():
    import pytest
    with pytest.raises(ValueError, match="Active focus instructions are unavailable"):
        _focus_prompt_scope(translation_available=False)


# contract-test: supporting surface=rest_api assertions=focus-modes.full-instruction
def test_bound_project_focus_id_is_not_resolved_as_an_app_focus():
    """An assistant-created Project's default focus is a bare id; the binding supplies its instruction."""
    focus_id = "eceef9d4-dd19-408e-bef4-ef41199b623e"
    binding = {"project_id": "project-1", "focus_id": focus_id, "instruction": "Help with Recipe Manager."}
    scope, instruction = _focus_prompt_scope(focus_id, active_project_focus=binding)
    assert scope["active_focus_prompt_text"] is None
    assert instruction not in "\n".join(scope["prompt_parts"])


# contract-test: supporting surface=rest_api assertions=focus-modes.full-instruction
def test_unbound_bare_focus_id_still_fails_closed():
    import pytest
    with pytest.raises(ValueError, match="Active focus instructions are unavailable"):
        _focus_prompt_scope("eceef9d4-dd19-408e-bef4-ef41199b623e",
                            active_project_focus={"project_id": "project-1", "focus_id": "other"})


# contract-test: supporting surface=rest_api assertions=focus-modes.history-events
def test_focus_continuations_preserve_system_transition_history():
    """The shared production rebuilder retains prior system transitions."""
    import asyncio
    import json
    from types import SimpleNamespace
    from unittest.mock import AsyncMock
    from backend.shared.python_utils.focus_continuation_history import rebuild_focus_continuation_history
    events = [
        {"id": "transition-1", "role": "system", "encrypted_content": "Activated Career insights focus mode."},
        {"id": "transition-2", "role": "system", "encrypted_content": "Stopped Career insights focus mode."},
        {"id": "source", "role": "user", "encrypted_content": "Help me compare these options."},
    ]
    cache = SimpleNamespace(
        get=AsyncMock(return_value="source"),
        get_ai_messages_history=AsyncMock(return_value=[json.dumps(event) for event in reversed(events)]),
    )
    history = asyncio.run(rebuild_focus_continuation_history(
        cache_service=cache,
        encryption_service=SimpleNamespace(decrypt_with_user_key=AsyncMock(side_effect=lambda content, key: content)),
        pending_context={"user_id": "owner", "chat_id": "chat", "message_id": "source"},
        user_vault_key_id="test-key",
    ))
    assert [message["role"] for message in history] == ["system", "system", "user"]
    assert [message["content"] for message in history] == [event["encrypted_content"] for event in events]


# contract-test: supporting surface=rest_api assertions=focus-modes.full-instruction
def test_deep_research_verifier_final_barrier_keeps_legacy_and_failure_honest():
    from backend.apps.ai.processing.focus_mode_routing import can_synthesize_deep_research
    for stage in ("research", "verification_due", "verification_running", "unknown"):
        assert can_synthesize_deep_research(stage) is False
    for stage in (None, "synthesis", "failed"):
        assert can_synthesize_deep_research(stage) is True
    # Automatic server verification never grants model continuation capabilities.
    assert should_expose_subchat_tool(enable_subchats=True, chat_depth=0,
        is_sub_chat_continuation=True, active_focus_id="web-research") is False
    assert should_expose_subchat_tool(enable_subchats=True, chat_depth=1,
        is_sub_chat_continuation=False, active_focus_id="web-research") is False


def test_admitted_child_can_delegate_despite_classifier_rejection():
    enabled = resolve_subchat_enablement(False, active_focus_id=None, chat_depth=1)
    assert enabled
    assert should_expose_subchat_tool(enable_subchats=enabled, chat_depth=1, is_sub_chat_continuation=False)


def test_grandchild_and_invalid_depth_never_expose_delegation():
    for depth in (2, 3, 99, -1, True, None):
        assert not resolve_subchat_enablement(True, active_focus_id=None, chat_depth=depth)
        assert not should_expose_subchat_tool(enable_subchats=True, chat_depth=depth, is_sub_chat_continuation=False)


def test_child_continuation_and_research_angle_remain_nonrecursive():
    assert not resolve_subchat_enablement(True, active_focus_id=None, chat_depth=1, is_sub_chat_continuation=True)
    assert not resolve_subchat_enablement(True, active_focus_id="web-research", chat_depth=1)


# contract-test: supporting surface=cli assertions=focus-modes.natural-request
def test_conference_talk_focus_is_proposed_for_a_natural_talk_submission_request() -> None:
    import yaml

    app = yaml.safe_load((Path(__file__).resolve().parents[1] / "apps/events/app.yml").read_text())
    focus = next(row for row in app["focuses"] if row["id"] == "plan_conference_talk")
    # Default routing models may skip the activation tool, so a unique match
    # uses the standard cancellable proposal before answering.
    assert focus["auto_activate_when_relevant"] is True
    hint = " ".join(focus["preprocessor_hint"].split())
    for phrase in ("submit", "tips or advice before submitting a talk", "CFP", "abstract",
                   "Do not select for only finding or listing conferences"):
        assert phrase in hint
    assert resolve_automatic_focus_proposal(
        relevant_focus_modes=["events-plan_conference_talk"],
        eligible_focus_ids={"events-plan_conference_talk"},
        has_active_focus=False, chat_depth=0, is_continuation=False,
        exact_skill_request=False, explicit_focus_request=False, apps_enabled=True,
    ) == "events-plan_conference_talk"


# contract-test: supporting surface=cli assertions=focus-modes.natural-request
def test_conference_talk_focus_targets_the_attached_event_card_and_always_states_limits() -> None:
    skill = (Path(__file__).resolve().parents[1] / "apps/events/focus_modes/plan-conference-talk/SKILL.md").read_text()
    prompt = skill.split("## System prompt", 1)[1]
    assert "an event card attached to or referenced in their latest message" in prompt
    assert "takes priority over every other conference mentioned earlier" in prompt
    assert "never guess one" in prompt
    assert '"Title and abstract limits:"' in prompt


# contract-test: supporting surface=cli assertions=focus-modes.natural-request
def test_active_spec_authoring_focus_keeps_plans_and_tasks_skills_offered() -> None:
    available = {"plans-specification", "plans-check", "plans-create", "web-search"}
    # A design-phase turn where preprocessing picked no plans skill still offers them.
    assert focus_offered_skill_scope(active_focus_id="code-write_specification", selected_skills=["web-search"],
                                      available_skills=available, exact_request=False) == [
        "web-search", "plans-specification", "plans-check", "plans-create"]
    # Other focus modes, explicit skill requests and unavailable skills are unchanged.
    assert focus_offered_skill_scope(active_focus_id="web-research", selected_skills=[],
                                      available_skills=available, exact_request=False) == []
    assert focus_offered_skill_scope(active_focus_id="code-write_specification", selected_skills=["web-search"],
                                      available_skills=available, exact_request=True) == ["web-search"]
    assert focus_offered_skill_scope(active_focus_id="code-write_specification", selected_skills=[],
                                      available_skills={"plans-check"}, exact_request=False) == ["plans-check"]


# contract-test: supporting surface=cli assertions=design-editor.assistant.print
def test_active_visual_design_focus_offers_guideline_reading_and_the_author() -> None:
    available = {"web-search", "web-read", "design-author", "images-generate"}
    # Preprocessing picked image generation; the focus still offers search, read and the author.
    assert focus_offered_skill_scope(active_focus_id="design-create_visual_design", selected_skills=["images-generate"],
                                      available_skills=available, exact_request=False) == [
        "images-generate", "web-search", "web-read", "design-author"]


def test_focus_confirmation_continuation_adds_the_focus_skills_to_reused_decisions() -> None:
    from backend.apps.ai.processing.focus_mode_routing import with_active_focus_skills
    from backend.apps.ai.processing.preprocessor import PreprocessingResult

    # The flyer brief was routed before the focus was confirmed: only search and the author.
    before = PreprocessingResult(can_proceed=True, relevant_app_skills=["web-search", "design-author"])
    after = with_active_focus_skills(before, "design-create_visual_design")
    assert after.relevant_app_skills == ["web-search", "design-author", "web-read"]
    assert with_active_focus_skills(before, None) is before
    exact = PreprocessingResult(can_proceed=True, relevant_app_skills=["web-search"], user_requested_skills_only=True)
    assert with_active_focus_skills(exact, "design-create_visual_design") is exact


def test_spent_search_budget_removes_only_search_tools() -> None:
    from backend.apps.ai.processing.main_processor import _non_search_app_skills, _without_answer_search_tools

    tools = [{"function": {"name": name}} for name in ("web-search", "images-search", "design-author", "activate_focus_mode")]
    app_skills = {"web-search", "images-search", "design-author"}
    # The flyer still gets authored after its guideline search used the budget.
    assert [t["function"]["name"] for t in _without_answer_search_tools(tools)] == ["design-author", "activate_focus_mode"]
    assert _non_search_app_skills(tools, app_skills) == {"design-author"}
    # Only searches offered: nothing else to call, so the round answers.
    assert _non_search_app_skills(tools[:2], app_skills) == set()


# contract-test: supporting surface=cli assertions=life-compass.next-steps
def test_active_life_compass_focus_keeps_tasks_and_reminder_skills_offered() -> None:
    available = {"tasks-search", "reminder-set-reminder", "web-search"}
    # "Yes, let's do those" reads as small talk to preprocessing; the reminder skill stays offered.
    assert focus_offered_skill_scope(active_focus_id="life_coaching-life_compass", selected_skills=[],
                                     available_skills=available, exact_request=False) == [
        "reminder-set-reminder"]
    # Where Tasks are disabled only the reminder fallback is offered.
    assert focus_offered_skill_scope(active_focus_id="life_coaching-life_compass", selected_skills=[],
                                     available_skills={"reminder-set-reminder"}, exact_request=False) == [
        "reminder-set-reminder"]


# contract-test: supporting surface=cli assertions=life-compass.next-steps,task-inline.create.fence-not-tool
def test_focus_keeps_tasks_app_instructions_for_inline_task_blocks() -> None:
    # Tasks are created with inline blocks, so the focus keeps the Tasks app (and its block instruction) in scope.
    assert focus_offered_app_scope(active_focus_id="life_coaching-life_compass", selected_app_ids=["web"],
                                   available_apps=["web", "tasks"]) == ["web", "tasks"]
    assert focus_offered_app_scope(active_focus_id="code-write_specification", selected_app_ids=[],
                                   available_apps=["tasks"]) == ["tasks"]
    # Tasks off, other focuses, and the no-shortlist fallback stay unchanged.
    assert focus_offered_app_scope(active_focus_id="life_coaching-life_compass", selected_app_ids=["web"],
                                   available_apps=["web"]) == ["web"]
    assert focus_offered_app_scope(active_focus_id="web-research", selected_app_ids=[], available_apps=["tasks"]) == []
    assert focus_offered_app_scope(active_focus_id="life_coaching-life_compass", selected_app_ids=None,
                                   available_apps=["tasks"]) is None


def _request_app_focus_source() -> str:
    import ast

    tree = ast.parse(Path("backend/apps/ai/processing/main_processor.py").read_text())
    function = next(
        n for n in ast.walk(tree)
        if isinstance(n, ast.AsyncFunctionDef) and n.name == "request_app_focus"
    )
    return ast.unparse(function)


# contract-test: supporting surface=rest_api assertions=focus-modes.explicit-activation
def test_directly_named_focus_activates_without_countdown_or_pending_event() -> None:
    source = _request_app_focus_source()
    assert "named_by_user: bool=False" in source
    # No rejection window: auto-confirm runs at once and the pending entry activates now.
    assert "countdown=0 if named_by_user else FOCUS_MODE_AUTO_CONFIRM_COUNTDOWN" in source
    assert "**({'user_override': True} if named_by_user else {})" in source
    # The client shows a countdown only after focus_mode_pending; a named focus never sends it.
    assert "if cache_service and pending_context_stored and (not named_by_user):" in source


# contract-test: supporting surface=rest_api assertions=focus-modes.explicit-activation,focus-modes.activation
def test_model_marks_directly_named_focus_and_suggestions_keep_the_countdown() -> None:
    source = Path("backend/apps/ai/processing/main_processor.py").read_text()
    assert '"named_by_user": {\n                            "type": "boolean"' in source
    # Only an explicit true from the tool call skips the countdown; anything else is a suggestion.
    assert 'named_by_user=parsed_args.get("named_by_user") is True' in source
    cache_source = Path("backend/core/api/app/services/cache_chat_mixin.py").read_text()
    assert '"activate_at": time.time() + (0 if context.get("user_override") is True else 4)' in cache_source


# contract-test: supporting surface=rest_api assertions=focus-modes.layer-precedence
def test_layered_focus_states_precedence_over_the_project_base() -> None:
    """A focus on top of the Project base gets the precedence section; the base alone does not."""
    scope, _instruction = _focus_prompt_scope(active_project_focus={"focus_id": "project-base", "project_id": "p1"})
    joined = "\n".join(scope["prompt_parts"])
    assert "--- Focus layering ---" in joined
    assert "never overridden by the layered focus" in joined
    plain, _ = _focus_prompt_scope()
    assert "--- Focus layering ---" not in "\n".join(plain["prompt_parts"])


# contract-test: supporting surface=rest_api assertions=focus-modes.guided-spec-authoring,plans.sub-chats.assumption-and-task-chats
def test_spec_handoff_main_chat_delegates_research_and_code_to_sub_chats() -> None:
    names = ["web-search", "web-read", "code-run", "plans-create", "tasks-create", "start_sub_chats", "ask_user_input"]
    tools = [{"function": {"name": name}} for name in names]

    def kept(**kwargs):
        return [t["function"]["name"] for t in gate_tools_for_spec_handoff(tools, **kwargs)]

    assert kept(active_focus_id="code-write_specification", chat_depth=0, phase_id="handoff") == [
        "plans-create", "tasks-create", "start_sub_chats", "ask_user_input"]
    # Earlier phases, sub-chats and other focuses keep every tool.
    assert kept(active_focus_id="code-write_specification", chat_depth=0, phase_id="design") == names
    assert kept(active_focus_id="code-write_specification", chat_depth=1, phase_id="handoff") == names
    assert kept(active_focus_id="web-research", chat_depth=0, phase_id="handoff") == names
