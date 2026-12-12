"""A Project file block that closes empty is reported as not applied, never dropped silently."""

from types import SimpleNamespace

import pytest

try:
    from backend.apps.ai.tasks import stream_consumer
except ImportError as exc:
    pytestmark = pytest.mark.skip(reason=f"Backend dependencies not installed: {exc}")


def _request(**overrides):
    values = {
        "project_code_fences": True,
        "project_fence_source_id": "machine-source",
        "active_project_focus": {"project_id": "project-1", "focus_id": "focus-1"},
        "project_fence_pending": None,
    }
    values.update(overrides)
    return SimpleNamespace(**values)


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
def test_empty_project_diff_block_gets_not_applied_note() -> None:
    note = stream_consumer._skipped_project_fence_note(_request(), "README.md", None)
    assert note == "_README.md: not applied: check the current Project file and retry the diff._\n\n"


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
def test_empty_block_waiting_on_machine_says_so() -> None:
    request = _request(project_fence_pending={"README.md": "operation-1"})
    note = stream_consumer._skipped_project_fence_note(request, "README.md", None)
    assert note == "_README.md: waiting for the Project machine._\n\n"


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.parametrize("request_overrides,filename,replacement_ref", [
    ({"project_code_fences": False}, "README.md", None),
    ({}, None, None),
    ({}, "../outside.md", None),
    ({}, "README.md", "embed-ref-1"),
])
def test_non_project_or_replacement_blocks_stay_silent(request_overrides, filename, replacement_ref) -> None:
    request = _request(**request_overrides)
    assert stream_consumer._skipped_project_fence_note(request, filename, replacement_ref) == ""
