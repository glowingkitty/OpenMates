# contract-test-file: infrastructure
# backend/tests/test_workflow_control_runtime.py
#
# Contracts for YAML-authored Workflow controls and isolated real step-test runs.
# These tests cover the CLI runtime slice without requiring browser UI.
#
# Spec: docs/specs/workflows-cli-runtime/spec.yml

import pytest

from backend.core.api.app.services.workflow_models import WorkflowRunStatus, WorkflowValidationError
from backend.core.api.app.services.workflow_runner import WorkflowRunner
from backend.core.api.app.services.workflow_yaml_compiler import compile_workflow_yaml
from backend.tests.test_workflow_runner import FakeActionAdapter, FakeAppSkillAdapter
from backend.tests.workflow_test_utils import workflow_service


CONTROL_WORKFLOW_YAML = """
title: Control workflow
start_when:
  schedule:
    type: daily
    time: "07:00"
    timezone: Europe/Berlin
steps:
  - id: forecast
    use_app_skill: weather.forecast
    input:
      location: Berlin
      mock_rain_probability: 70
  - id: check
    if:
      left: "{{ steps.forecast.rain_probability }}"
      op: gte
      right: 60
    if_true:
      - id: wait
        wait:
          seconds: 1
    if_false: []
"""


# Workflows V1 keeps repeat/wait/event steps non-executable (readiness rejects them),
# so the runtime proof of an if branch uses a V1-supported app skill step instead.
V1_BRANCH_WORKFLOW_YAML = CONTROL_WORKFLOW_YAML.replace(
    """      - id: wait
        wait:
          seconds: 1
""",
    """      - id: detail
        use_app_skill: weather.forecast
        input:
          location: Hamburg
          mock_rain_probability: 80
      - id: notify
        send_notification:
          title: Rain today
          body: Take an umbrella.
""",
)

def test_yaml_compiler_maps_plain_language_controls_to_runtime_nodes() -> None:
    compilation = compile_workflow_yaml(CONTROL_WORKFLOW_YAML)

    node_types = {node.id: node.type.value for node in compilation.graph.nodes}
    assert node_types["check"] == "decision"
    assert node_types["wait"] == "wait"
    assert next(node for node in compilation.graph.nodes if node.id == "check").config["predicate"]["left"] == "$nodes.forecast.output.rain_probability"
    assert ("check", "wait", "true") in [
        (edge.from_node, edge.to_node, edge.branch)
        for edge in compilation.graph.edges
    ]


@pytest.mark.asyncio
async def test_workflow_v1_rejects_wait_step_before_running() -> None:
    service = workflow_service()
    workflow = service.create_workflow("alice", "Control workflow", compile_workflow_yaml(CONTROL_WORKFLOW_YAML).graph, enabled=False)

    with pytest.raises(WorkflowValidationError, match="wait, which is not executable in Workflows V1"):
        await WorkflowRunner(service, app_skill_adapter=FakeAppSkillAdapter(), action_adapter=FakeActionAdapter()).run_workflow(workflow, "alice", trigger_type="schedule")

@pytest.mark.asyncio
async def test_yaml_if_branch_executes_with_inspectable_step_outputs() -> None:
    service = workflow_service()
    workflow = service.create_workflow("alice", "Control workflow", compile_workflow_yaml(V1_BRANCH_WORKFLOW_YAML).graph, enabled=False)

    run = await WorkflowRunner(service, app_skill_adapter=FakeAppSkillAdapter(), action_adapter=FakeActionAdapter()).run_workflow(workflow, "alice", trigger_type="schedule")

    assert run.status == WorkflowRunStatus.COMPLETED
    assert [node.node_id for node in run.node_runs] == ["trigger", "forecast", "check", "detail", "notify"]
    assert run.node_runs[2].output_summary == {"matched": True, "branch": "yes"}
    assert run.node_runs[3].status.value == "completed"
    assert run.node_runs[3].output_summary["rain_probability"] == 80


@pytest.mark.asyncio
async def test_step_test_runs_real_selected_action_even_when_workflow_is_disabled() -> None:
    service = workflow_service()
    workflow = service.create_workflow("alice", "Disabled test workflow", compile_workflow_yaml(CONTROL_WORKFLOW_YAML).graph, enabled=False)
    app_adapter = FakeAppSkillAdapter()

    run = await WorkflowRunner(service, app_skill_adapter=app_adapter, action_adapter=FakeActionAdapter()).run_step_test(
        workflow,
        "alice",
        "forecast",
        input_override={"location": "Paris", "mock_rain_probability": 5},
    )

    assert run.trigger_type == "step_test"
    assert run.status == WorkflowRunStatus.COMPLETED
    assert run.node_runs[0].node_id == "forecast"
    assert app_adapter.calls == [
        {
            "app_id": "weather",
            "skill_id": "forecast",
            "request": {"location": "Paris", "mock_rain_probability": 5},
            "billing_context": {
                "workflow_id": workflow.id,
                "run_id": run.id,
                "node_id": "forecast",
                "source": "workflow_test",
            },
        }
    ]
