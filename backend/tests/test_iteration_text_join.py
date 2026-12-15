"""Text of a later tool iteration starts a new paragraph instead of running into the previous sentence."""

from __future__ import annotations

from backend.apps.ai.processing.main_processor import _iteration_text_join


# contract-test: supporting surface=rest_api assertions=projects.agentic.files-as-code-embeds
def test_a_later_iteration_never_runs_into_the_previous_sentence() -> None:
    assert _iteration_text_join(["I'll look at the project.", ""], "x") == "x"
    assert _iteration_text_join(["Intro", "I'll look at the project."], "The project has") == "\n\nThe project has"


# contract-test: supporting surface=rest_api assertions=projects.agentic.files-as-code-embeds
def test_existing_whitespace_and_the_first_iteration_stay_unchanged() -> None:
    assert _iteration_text_join([], "Hello") == "Hello"
    assert _iteration_text_join(["Done.\n\n"], "Next") == "Next"
    assert _iteration_text_join(["Done."], " next") == " next"
