# backend/tests/test_workflow_core_ui_contract.py
#
# Contract tests for core workflow editor and list behavior.
#
# These cases use the in-memory workflow repository and test payload cipher.
#
# Spec: docs/specs/workflows-v1/spec.yml

from backend.core.api.app.services.workflow_models import WorkflowStatus
from backend.core.api.app.services.workflow_service import InMemoryWorkflowRepository
from backend.tests.workflow_test_utils import workflow_service


def manual_title_draft_graph() -> dict:
    return {
        "version": 1,
        "trigger_node_id": "manual",
        "nodes": [{"id": "manual", "type": "manual_trigger", "config": {}}],
        "edges": [],
    }


def scheduled_title_draft_graph() -> dict:
    return {
        "version": 1,
        "trigger_node_id": "schedule",
        "nodes": [
            {
                "id": "schedule",
                "type": "schedule_trigger",
                "config": {"schedule": {"type": "daily", "time": "09:00", "timezone": "UTC"}},
            }
        ],
        "edges": [],
    }


def ready_scheduled_graph() -> dict:
    graph = scheduled_title_draft_graph()
    graph["nodes"].append({"id": "notify", "type": "send_notification", "config": {"title": "Ready", "body": "Ready"}})
    graph["edges"].append({"from": "schedule", "to": "notify"})
    return graph


def ready_manual_graph() -> dict:
    graph = manual_title_draft_graph()
    graph["nodes"].append({"id": "notify", "type": "send_notification", "config": {"title": "Ready", "body": "Ready"}})
    graph["edges"].append({"from": "manual", "to": "notify"})
    return graph


# contract-test: supporting surface=rest_api assertions=workflows-ui.workspace.title-first-draft
def test_title_only_manual_draft_is_persisted_disabled_with_exact_title() -> None:
    repository = InMemoryWorkflowRepository()
    service = workflow_service(repository=repository)

    workflow = service.create_workflow("alice", "Plan weekly review", manual_title_draft_graph())
    record = repository.workflows[workflow.id]

    assert workflow.title == "Plan weekly review"
    assert workflow.enabled is False
    assert workflow.status == WorkflowStatus.DISABLED
    assert record["enabled"] is False
    assert record["status"] == WorkflowStatus.DISABLED.value
    assert [node.type.value for node in workflow.graph.nodes] == ["manual_trigger"]
    assert workflow.graph.edges == []


# contract-test: supporting surface=rest_api assertions=workflows.content.encrypted-retained
def test_workflow_description_round_trips_without_plaintext_record_storage() -> None:
    repository = InMemoryWorkflowRepository()
    service = workflow_service(repository=repository)

    workflow = service.create_workflow(
        "alice",
        "Plan weekly review",
        manual_title_draft_graph(),
        description="Review priorities every Friday.",
    )
    updated = service.update_workflow(
        workflow.id,
        "alice",
        description="Review priorities and decisions every Friday.",
    )
    record = repository.workflows[workflow.id]

    assert updated.description == "Review priorities and decisions every Friday."
    assert "encrypted_description_ref" in record
    assert "description" not in record


# contract-test: supporting surface=rest_api assertions=workflows-ui.workspace.recommendation-led-composition
def test_workflow_list_prioritizes_next_scheduled_runs_then_recent_remaining_entries() -> None:
    repository = InMemoryWorkflowRepository()
    service = workflow_service(repository=repository)
    scheduled_later = service.create_workflow("alice", "Scheduled later", ready_scheduled_graph(), enabled=True)
    scheduled_earlier = service.create_workflow("alice", "Scheduled earlier", ready_scheduled_graph(), enabled=True)
    disabled = service.create_workflow("alice", "Disabled", scheduled_title_draft_graph())
    draft = service.create_workflow("alice", "Draft", manual_title_draft_graph())
    manual = service.create_workflow("alice", "Manual", ready_manual_graph())

    # The list projects next_run_at from the durable trigger, never from record JSON.
    for workflow_id, next_run_at in ((scheduled_later.id, 300), (scheduled_earlier.id, 100)):
        trigger = next(item for item in repository.triggers.values() if item["workflow_id"] == workflow_id)
        trigger.update({"enabled": True, "next_run_at": next_run_at})
    repository.workflows[scheduled_later.id]["updated_at"] = 10
    repository.workflows[scheduled_earlier.id]["updated_at"] = 20
    repository.workflows[disabled.id]["updated_at"] = 400
    repository.workflows[draft.id].update({"status": WorkflowStatus.DRAFT.value, "updated_at": 300})
    repository.workflows[manual.id]["updated_at"] = 200

    workflows = service.list_workflows("alice")

    assert [workflow.id for workflow in workflows] == [
        scheduled_earlier.id,
        scheduled_later.id,
        disabled.id,
        draft.id,
        manual.id,
    ]
