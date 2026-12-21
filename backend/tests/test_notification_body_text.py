"""The one notification body rule: embeds as [Type] labels, surrounding text kept.

The vectors are shared with the client core (Rust, used by web and Apple local
notifications), so every channel shows the same body for the same message.
"""
import json
from pathlib import Path

import pytest

from backend.shared.python_utils.notification_body_text import notification_body_text

VECTORS = json.loads((Path(__file__).resolve().parents[2]
                      / "packages/openmates-rust/src/notification_body_vectors.json").read_text())["vectors"]


@pytest.mark.parametrize("vector", VECTORS, ids=[vector["id"] for vector in VECTORS])
# contract-test: direct surface=rest_api assertions=notifications.body.embed-labels
def test_notification_body_matches_the_shared_vector(vector):
    assert notification_body_text(vector["content"]) == vector["body"]


# contract-test: direct surface=rest_api assertions=notifications.body.embed-labels
def test_every_listed_embed_type_has_its_label():
    labels = {vector["body"] for vector in VECTORS}
    for label in ("Code", "Diff", "Sheet", "Doc", "Image", "Video", "Audio", "File", "Map", "Event"):
        assert any(f"[{label}]" in body for body in labels), label


# contract-test: direct surface=rest_api assertions=notifications.body.embed-labels
def test_raw_syntax_never_reaches_a_body():
    for vector in VECTORS:
        body = vector["body"]
        for syntax in ("```", "~~~", "+++ ", "@@ -", '{"', "](", "|---", "\x00"):
            assert syntax not in body, (vector["id"], syntax)


# contract-test: direct surface=rest_api assertions=notifications.body.embed-labels
def test_formatting_a_body_twice_changes_nothing():
    for vector in VECTORS:
        assert notification_body_text(vector["body"]) == vector["body"], vector["id"]
