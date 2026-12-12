"""Admission tests for a Project operation that derives sensitive text from media."""

from backend.apps.ai.processing.project_transcription_intent import requests_project_transcription
from backend.apps.ai.processing.project_file_tools import build_project_file_tools


# contract-test: supporting surface=rest_api assertions=projects.sandbox.document-locations
def test_project_transcription_requires_an_explicit_request():
    assert requests_project_transcription("Please transcribe this audio.")
    assert requests_project_transcription("Could you make a transcript of interviews/intro.mp4?")
    assert not requests_project_transcription("Cut these two clips together.")
    assert not requests_project_transcription("What is a transcript?")
    assert not requests_project_transcription("Play this video without transcription.")
    assert not requests_project_transcription("Transcribe intro.mp4. Actually, do not transcribe it.")
    ordinary = {tool["function"]["name"] for tool in build_project_file_tools(load_cloud_media=True)}
    explicit = {tool["function"]["name"] for tool in build_project_file_tools(transcribe_cloud_media=True)}
    assert "project_transcribe_file" not in ordinary
    assert "project_transcribe_file" in explicit
