"""Executable contracts for the templates offered by the web workflow browser."""

import json
from pathlib import Path

import pytest

from backend.core.api.app.services.workflow_capability_registry import _load_workflow_classifications
from backend.core.api.app.services.workflow_models import WorkflowGraph, WorkflowValidationError
from backend.core.api.app.services.workflow_runner import WorkflowRunner
from backend.tests.test_workflow_runner import FakeActionAdapter, FakeAppSkillAdapter
from backend.tests.workflow_test_utils import workflow_service


CATALOG_PATH = (
    Path(__file__).resolve().parents[2]
    / "frontend/packages/ui/src/components/workflows/workflowTemplates.json"
)


class RecordingMessageAdapter(FakeActionAdapter):
    async def send_chat_message(self, config, context, user_id):
        del context, user_id
        self.calls.append({"type": "send_chat_message", "config": config})
        return {"chat_id": "isolated-test-chat", "message": config["message"]}


class ListingSkillAdapter(FakeAppSkillAdapter):
    async def execute(self, app_id, skill_id, request, *, user_id=None, billing_context=None):
        result = await super().execute(
            app_id, skill_id, request, user_id=user_id, billing_context=billing_context
        )
        return {**result, "results": [{"title": "First result"}, {"title": "Second result"}]}


# contract-test: supporting surface=rest_api assertions=workflows-ui.workspace.owned-library-and-templates,workflows.mvp.steps
@pytest.mark.asyncio
async def test_browse_templates_create_disabled_and_execute_with_real_graph_runner() -> None:
    catalog = json.loads(CATALOG_PATH.read_text())
    assert {item["id"] for item in catalog} == {
        "berlin-ai-events",
        "morning-weather",
        "munich-apartments",
        "website-changes",
        "weekly-dinner-inspiration",
    }

    classifications = _load_workflow_classifications()
    for template in catalog:
        graph = WorkflowGraph.model_validate(template["graph"])
        service = workflow_service()
        workflow = service.create_workflow("template-owner", template["title"], graph, enabled=False)
        assert workflow.enabled is False

        if any(node.type == "check" for node in graph.nodes):
            # Check steps call the AI service, which the isolated runner does not provide.
            continue

        actions = RecordingMessageAdapter()
        skills = ListingSkillAdapter()
        unavailable = [
            node.config["app_id"] + "." + node.config["skill_id"]
            for node in graph.nodes
            if node.type == "app_skill_action"
            and classifications.get(f"{node.config['app_id']}.{node.config['skill_id']}", {}).get("available") is False
        ]
        if unavailable:
            # Needs an operator-installed provider: running it must be refused
            # up front instead of reaching the skill adapter.
            with pytest.raises(WorkflowValidationError, match="WORKFLOW_SKILL_NOT_REGISTERED"):
                await WorkflowRunner(
                    service, app_skill_adapter=skills, action_adapter=actions
                ).run_workflow(workflow, "template-owner", trigger_type="schedule")
            assert skills.calls == [] and actions.calls == []
            continue
        run = await WorkflowRunner(
            service, app_skill_adapter=skills, action_adapter=actions
        ).run_workflow(workflow, "template-owner", trigger_type="schedule")

        assert run.status == "completed", template["id"]
        assert [node.node_id for node in run.node_runs] == [node.id for node in graph.nodes]
        assert [call["type"] for call in actions.calls] == ["send_chat_message"]
        assert len(skills.calls) == 1
