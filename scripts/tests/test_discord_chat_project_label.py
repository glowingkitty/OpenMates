"""A trusted host service can state the project label of a push it sends for another chat or for itself."""
# contract-test-file: tooling
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import discord_chat  # noqa: E402


def test_stated_project_replaces_the_working_folder_label(monkeypatch):
    monkeypatch.setenv(discord_chat.PROJECT_ENV, "my_project")
    monkeypatch.setattr(discord_chat, "_project", lambda *_: "OpenMates")
    project, _ = discord_chat.identity("dev-connector-scheduler", "Smart default")
    assert project == "my_project"


def test_connector_label_with_a_space_is_kept(monkeypatch):
    monkeypatch.setenv(discord_chat.PROJECT_ENV, "Dev connector")
    assert discord_chat.stated_project() == "Dev connector"


def test_unsafe_labels_are_ignored(monkeypatch):
    for value in ("", "bad]label", "x" * 80, "line\nbreak"):
        monkeypatch.setenv(discord_chat.PROJECT_ENV, value)
        assert discord_chat.stated_project() == ""
