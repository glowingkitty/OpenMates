"""A continuation keeps the Project-file marker of the reply's earlier code cards."""

import json

from backend.apps.ai.processing.carried_reply_references import extract_reply_references, reference_block


def _fence(payload):
    return f"```json\n{json.dumps(payload)}\n```\n\n"


# contract-test: supporting surface=rest_api assertions=projects.agentic.folder-card
def test_project_file_marker_survives_a_continuation():
    text = _fence({"type": "code", "embed_id": "e1", "project_path": "web-app/src/overview.js", "project_change": "new"})
    text += _fence({"type": "code", "embed_id": "e2", "project_path": "README.md", "project_change": "changed"})
    refs = extract_reply_references(text)
    assert refs[0] == {"type": "code", "embed_id": "e1", "project_path": "web-app/src/overview.js", "project_change": "new"}
    # Re-emitted in the same form the first stream used, so the client groups and marks it again.
    assert reference_block(refs[1]) == _fence({"type": "code", "embed_id": "e2", "project_path": "README.md", "project_change": "changed"})


# contract-test: supporting surface=rest_api assertions=projects.agentic.folder-card
def test_unsafe_or_foreign_markers_are_dropped():
    for extra in ({"project_path": "/etc/passwd", "project_change": "new"},
                  {"project_path": "a/../../b", "project_change": "new"},
                  {"project_path": "a\nb", "project_change": "new"},
                  {"project_path": "a.js", "project_change": "deleted"},
                  {"project_path": "a.js"}):
        assert extract_reply_references(_fence({"type": "code", "embed_id": "e1", **extra})) == [{"type": "code", "embed_id": "e1"}]
    assert extract_reply_references(_fence({"type": "app_skill_use", "embed_id": "e2", "project_path": "a.js", "project_change": "new"})) == [
        {"type": "app_skill_use", "embed_id": "e2"}]
