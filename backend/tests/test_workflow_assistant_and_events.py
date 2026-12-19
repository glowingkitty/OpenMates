# contract-test-file: infrastructure
# backend/tests/test_workflow_assistant_and_events.py
#
# Contract tests for assistant-created workflows, pending execution gates, and
# deterministic event trigger matching. These tests keep chat workflow creation
# safe before the assistant UI and app-skill wrappers are wired in.
#
# Spec: docs/specs/workflows-v1/spec.yml

import pytest

from backend.apps.workflows.skills.cancel_pending_skill import CancelPendingSkill
from backend.apps.workflows.skills.run_skill import RunSkill
from backend.apps.workflows.skills.schedule_once_skill import ScheduleOnceSkill
from backend.apps.workflows.skills.schedule_recurring_skill import ScheduleRecurringSkill
from backend.core.api.app.services.workflow_assistant_service import WorkflowAssistantService
from backend.core.api.app.services.workflow_event_service import WorkflowEventService
from backend.core.api.app.services.workflow_models import WorkflowLifecycle, WorkflowMissingInputError
from backend.tests.workflow_test_utils import workflow_service


def one_time_weather_graph() -> dict:
    return {
        "version": 1,
        "trigger_node_id": "trigger",
        "nodes": [
            {"id": "trigger", "type": "schedule_trigger", "config": {"schedule": {"type": "once", "at": "2026-06-25T09:00:00+02:00"}}},
            {"id": "weather", "type": "app_skill_action", "config": {"app_id": "weather", "skill_id": "forecast", "input": {"location": "Berlin", "days": 7}}},
            {"id": "report", "type": "create_chat_report", "config": {"summary": "Weather for the coming week"}},
        ],
        "edges": [
            {"from": "trigger", "to": "weather"},
            {"from": "weather", "to": "report"},
        ],
    }


def recurring_news_graph() -> dict:
    return {
        "version": 1,
        "trigger_node_id": "trigger",
        "nodes": [
            {"id": "trigger", "type": "schedule_trigger", "config": {"schedule": {"type": "weekly", "weekdays": ["monday"], "time": "09:00"}}},
            {"id": "news", "type": "app_skill_action", "config": {"app_id": "news", "skill_id": "search", "input": {"requests": [{"query": "AI news"}]}}},
            {"id": "report", "type": "create_chat_report", "config": {"summary": "Weekly AI news"}},
        ],
        "edges": [{"from": "trigger", "to": "news"}, {"from": "news", "to": "report"}],
    }


def manual_input_graph() -> dict:
    graph = one_time_weather_graph()
    graph["nodes"][0] = {
        "id": "trigger",
        "type": "manual_trigger",
        "config": {
            "required_start_input_schema": {
                "type": "object",
                "properties": {"city": {"type": "string"}},
                "required": ["city"],
            }
        },
    }
    return graph


def workflow_skill(skill_class, skill_id: str):
    return skill_class(
        app=None,
        app_id="workflows",
        skill_id=skill_id,
        skill_name=skill_id,
        skill_description=f"Workflow {skill_id}",
    )


def test_schedule_once_requires_explicit_approval_before_creating_a_temporary_workflow() -> None:
    service = workflow_service()
    assistant = WorkflowAssistantService(service)

    proposal = assistant.schedule_once("alice", "Tomorrow weather", one_time_weather_graph(), source_chat_id="chat-1")

    assert service.list_workflows("alice") == []
    assert service.list_temporary_workflows("alice") == []
    assert proposal["status"] == "pending"
    assert proposal["action"] == "create"
    assert proposal["workflow_id"] is None
    assert "graph" not in proposal
    assert assistant.cancel_pending("alice", proposal["proposal_id"]) is True


def test_schedule_recurring_requires_explicit_approval_before_creating_a_persisted_workflow() -> None:
    service = workflow_service()
    assistant = WorkflowAssistantService(service)

    proposal = assistant.schedule_recurring("alice", "Weekly AI news", recurring_news_graph(), source_chat_id="chat-1")

    assert proposal["status"] == "pending"
    assert proposal["lifecycle"] == WorkflowLifecycle.PERSISTED.value
    assert service.list_workflows("alice") == []


def test_assistant_search_returns_owner_scoped_persisted_workflows() -> None:
    service = workflow_service()
    assistant = WorkflowAssistantService(service)
    persisted = service.create_workflow("alice", "Weekly AI news", recurring_news_graph())
    service.create_workflow("alice", "Temporary weather", one_time_weather_graph(), lifecycle=WorkflowLifecycle.TEMPORARY)
    service.create_workflow("bob", "Bob AI news", recurring_news_graph())

    results = assistant.search("alice", "AI news")

    assert [item["workflow_id"] for item in results] == [persisted.id]
    assert set(results[0]) == {"workflow_id", "title", "required_input_summary"}


def test_pending_workflow_run_uses_a_cancellable_countdown() -> None:
    service = workflow_service()
    assistant = WorkflowAssistantService(service, enqueue_run_after_countdown=lambda *_args: None)
    workflow = service.create_workflow("alice", "Manual city workflow", manual_input_graph())

    with pytest.raises(WorkflowMissingInputError):
        assistant.create_pending_run("alice", workflow.id, input_payload={})

    pending = assistant.create_pending_run("alice", workflow.id, input_payload={"city": "Berlin"})

    assert pending["status"] == "pending"
    assert pending["countdown_ends_at"] > pending["created_at"]
    assert assistant.cancel_pending("bob", pending["proposal_id"]) is False
    assert assistant.cancel_pending("alice", pending["proposal_id"]) is True
    assert assistant.get_pending("alice", pending["proposal_id"])["status"] == "cancelled"


def test_pending_workflow_run_derives_risk_from_the_workflow() -> None:
    service = workflow_service()
    assistant = WorkflowAssistantService(service, enqueue_run_after_countdown=lambda *_args: None)
    workflow = service.create_workflow("alice", "Weekly AI news", recurring_news_graph())

    pending = assistant.create_pending_run("alice", workflow.id)

    assert pending["status"] == "pending"
    assert pending["risk_level"] == "elevated"


@pytest.mark.anyio
async def test_countdown_hands_off_once_to_the_accepted_manual_run_path() -> None:
    service = workflow_service()
    assistant = WorkflowAssistantService(service, enqueue_run_after_countdown=lambda *_args: None)
    workflow = service.create_workflow("alice", "Weekly AI news", recurring_news_graph())
    proposal = assistant.create_pending_run("alice", workflow.id)
    dispatched: list[tuple] = []

    class FakeRuntime:
        async def execute(self, operation: str, data: dict) -> dict:
            assert operation == "accept_manual_run"
            assert data["idempotency_key"] == proposal["proposal_id"]
            return {"run_id": "run-1", "version_id": workflow.current_version_id, "status": "queued"}

    approved = await assistant.execute_after_countdown(
        "alice",
        proposal["proposal_id"],
        runtime_service=FakeRuntime(),
        enqueue_accepted_run=lambda *args: dispatched.append(args),
        now=proposal["countdown_ends_at"],
    )

    assert approved["status"] == "approved"
    assert approved["result_id"] == "run-1"
    assert dispatched == [(workflow.id, "alice", "run-1", workflow.current_version_id, "manual", {})]
    with pytest.raises(ValueError, match="no longer pending"):
        await assistant.execute_after_countdown("alice", proposal["proposal_id"], runtime_service=FakeRuntime(), enqueue_accepted_run=lambda *_: None, now=proposal["countdown_ends_at"])


def test_assistant_schedule_skills_enforce_once_vs_recurring_graphs() -> None:
    assistant = WorkflowAssistantService(workflow_service())

    with pytest.raises(ValueError, match="schedule_once requires"):
        assistant.schedule_once("alice", "Wrong once", recurring_news_graph())

    with pytest.raises(ValueError, match="schedule_recurring requires"):
        assistant.schedule_recurring("alice", "Wrong recurring", one_time_weather_graph())


def test_keep_temporary_converts_workflow_to_persisted() -> None:
    service = workflow_service()
    assistant = WorkflowAssistantService(service, enqueue_run_after_countdown=lambda *_args: None)
    workflow = service.create_workflow(
        "alice",
        "Temporary weather",
        one_time_weather_graph(),
        lifecycle=WorkflowLifecycle.TEMPORARY,
    )

    kept = assistant.keep_temporary("alice", workflow.id)

    assert kept.lifecycle == WorkflowLifecycle.PERSISTED
    assert kept.auto_delete_at is None
    assert service.list_workflows("alice")[0].id == workflow.id


def test_event_trigger_matching_uses_scope_filters_and_rate_limits() -> None:
    event_service = WorkflowEventService()
    trigger = {
        "id": "trigger-1",
        "event_type": "assistant.skill.completed",
        "scope": {"user_id": "alice", "chat_id": "chat-1"},
        "filters": [{"field": "skill_id", "op": "eq", "value": "forecast"}],
        "rate_limit_seconds": 60,
    }
    event = {
        "type": "assistant.skill.completed",
        "scope": {"user_id": "alice", "chat_id": "chat-1"},
        "payload": {"skill_id": "forecast"},
    }

    assert event_service.matches(trigger, event, now=100) is True
    assert event_service.matches(trigger, event, now=120) is False
    assert event_service.matches(trigger, event, now=161) is True


def test_event_trigger_phrase_filters_are_deterministic() -> None:
    event_service = WorkflowEventService()
    trigger = {
        "event_type": "chat.message.created",
        "scope": {"user_id": "alice"},
        "filters": [{"field": "text", "op": "contains", "value": "urgent"}],
    }

    assert event_service.matches(trigger, {"type": "chat.message.created", "scope": {"user_id": "alice"}, "payload": {"text": "urgent: check this"}}) is True
    assert event_service.matches(trigger, {"type": "chat.message.created", "scope": {"user_id": "alice"}, "payload": {"text": "later"}}) is False


@pytest.mark.anyio
async def test_workflow_app_skills_delegate_to_assistant_service() -> None:
    service = workflow_service()
    assistant = WorkflowAssistantService(service, enqueue_run_after_countdown=lambda *_args: None)

    schedule_once = await workflow_skill(ScheduleOnceSkill, "schedule-once").execute(
        title="Temporary weather",
        graph=one_time_weather_graph(),
        user_id="alice",
        chat_id="chat-1",
        workflow_assistant_service=assistant,
    )
    assert schedule_once.success is True
    assert schedule_once.workflow is not None
    assert schedule_once.workflow["status"] == "pending"

    cancelled_creation = await workflow_skill(CancelPendingSkill, "cancel-pending").execute(
        pending_id=schedule_once.workflow["proposal_id"],
        user_id="alice",
        workflow_assistant_service=assistant,
    )
    assert cancelled_creation.cancelled is True

    workflow = service.create_workflow("alice", "Existing weather", one_time_weather_graph())

    pending = await workflow_skill(RunSkill, "run").execute(
        workflow_id=workflow.id,
        input={},
        user_id="alice",
        workflow_assistant_service=assistant,
    )
    assert pending.success is True
    assert pending.pending_run is not None
    assert pending.pending_run["status"] == "pending"

    cancelled = await workflow_skill(CancelPendingSkill, "cancel-pending").execute(
        pending_id=pending.pending_run["proposal_id"],
        user_id="alice",
        workflow_assistant_service=assistant,
    )
    assert cancelled.success is True
    assert cancelled.cancelled is True

    recurring = await workflow_skill(ScheduleRecurringSkill, "schedule-recurring").execute(
        title="Weekly AI news",
        graph=recurring_news_graph(),
        user_id="alice",
        workflow_assistant_service=assistant,
    )
    assert recurring.success is True
    assert recurring.workflow is not None
    assert recurring.workflow["lifecycle"] == "persisted"
    assert recurring.workflow["status"] == "pending"


def test_workflow_tasks_cleanup_and_event_dispatch(monkeypatch) -> None:
    pytest.importorskip("celery")
    from backend.core.api.app.tasks import workflow_tasks

    service = workflow_service()
    monkeypatch.setattr(workflow_tasks, "_WORKFLOW_SERVICE", service)

    class FakeRuntime:
        def __init__(self) -> None:
            self.seen: set[tuple[str, str]] = set()

        async def execute(self, operation: str, data: dict) -> dict:
            assert operation == "accept_event_trigger"
            key = (data["trigger_id"], data["event_id"])
            if key in self.seen:
                return {"accepted": False, "run_id": "run-1"}
            self.seen.add(key)
            return {"accepted": True, "run_id": "run-1", "version_id": "version-1"}

    temporary = service.create_workflow("alice", "Temporary weather", one_time_weather_graph(), lifecycle="temporary")
    assert temporary.auto_delete_at is not None
    cleanup = workflow_tasks.cleanup_expired_temporary_workflows(user_id="alice", now=temporary.auto_delete_at + 1)
    assert cleanup == {"deleted": 1}

    event_graph = one_time_weather_graph()
    event_graph["nodes"][0] = {
        "id": "trigger",
        "type": "event_trigger",
        "config": {
            "event": {
                "source": "chat_message",
                "scope": {"chat_id": "chat-1", "project_id": "project-1"},
                "filters": {"phrase": "rain"},
                "rate_limit": {"max_per_hour": 1},
            }
        },
    }
    # Workflows V1 refuses to enable event workflows, so the author-time trigger stays
    # disabled; a legacy persisted enabled event trigger is what the dispatcher must still match.
    event_workflow = service.create_workflow("alice", "Rain event", event_graph, enabled=False)
    event_trigger = next(item for item in service.repository.triggers.values() if item["workflow_id"] == event_workflow.id)
    assert event_trigger["trigger_type"] == "event"
    event_trigger["enabled"] = True
    dispatched = workflow_tasks.dispatch_workflow_event(
        "alice",
        {"event_id": "event-1", "source": "chat_message", "scope": {"chat_id": "chat-1", "project_id": "project-1"}, "payload": {"text": "rain later"}, "occurred_at": 1},
        runtime_service=FakeRuntime(),
        workflow_service=service,
    )
    assert dispatched == {"accepted_run_ids": ["run-1"], "accepted_count": 1}
    ignored = workflow_tasks.dispatch_workflow_event(
        "alice",
        {"event_id": "event-2", "source": "chat_message", "scope": {"chat_id": "chat-1", "project_id": "project-2"}, "payload": {"text": "rain again"}, "occurred_at": 2},
        runtime_service=FakeRuntime(),
        workflow_service=service,
    )
    assert ignored == {"accepted_run_ids": [], "accepted_count": 0}
