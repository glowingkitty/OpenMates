"""Contracts for dev image builds, staging and Compose selection."""

import argparse
import json
from pathlib import Path
from subprocess import CompletedProcess

import pytest

from scripts import dev_docker_images as images
from scripts import sessions

# contract-test-file: infrastructure

SOURCE = "a" * 40


def test_workers_share_images_by_recipe_and_selfhost_tags_are_separate(tmp_path):
    services = {
        "task-worker": {"build": {"context": str(tmp_path), "dockerfile": "backend/core/api/Dockerfile.celery"}},
        "interactive-worker": {"build": {"context": str(tmp_path), "dockerfile": "backend/core/api/Dockerfile.celery"}},
        "heavy-worker": {"build": {"context": str(tmp_path / "backend/core/api"), "dockerfile": "Dockerfile.docs"}},
        "cache": {"image": "redis:7"},
    }
    kinds = images.compose_image_kinds({"services": services}, tmp_path, list(services))
    assert kinds == {"task-worker": "worker", "interactive-worker": "worker", "heavy-worker": "heavy"}
    builds = images.bake_config(SOURCE, list(kinds.values()))["target"]
    assert set(builds) == {"worker", "heavy"}
    for kind, build in builds.items():
        assert build["platforms"] == ["linux/arm64"]
        assert build["tags"] == [images.image_ref(kind, SOURCE)]
        assert build["labels"]["org.opencontainers.image.revision"] == SOURCE
        assert build["cache-to"] == [build["cache-from"][0] + ",mode=max"]
    with images.compose_overlay(kinds, SOURCE) as args:
        overlay = Path(args[1])
        assert overlay.read_text().count("build: !reset null") == 3
        assert overlay.read_text().count("pull_policy: never") == 3
    assert not overlay.exists()


def test_override_with_different_worker_build_inputs_is_rejected(tmp_path):
    config = {"services": {"task-worker": {
        "build": {"context": str(tmp_path), "dockerfile": "backend/core/api/Dockerfile.celery",
                  "args": {"BUILD_COMMIT_SHA": "local"}},
    }}}
    with pytest.raises(RuntimeError, match="No matching CI image recipe"):
        images.compose_image_kinds(config, tmp_path, ["task-worker"])


def test_pull_checks_architecture_and_source_label(monkeypatch):
    commands = []
    results = iter([CompletedProcess([], 1, "", "missing"),
                    CompletedProcess([], 0, "", ""),
                    CompletedProcess([], 0, "amd64 " + SOURCE, "")])
    monkeypatch.setattr(images, "_run", lambda *args, **_kwargs: commands.append(args) or next(results))
    with pytest.raises(RuntimeError, match="wrong architecture or revision"):
        images._pull("worker", SOURCE)
    assert commands[1][0:4] == ("docker", "pull", "--platform", "linux/arm64")


def test_pull_treats_unpublished_package_as_missing(monkeypatch):
    results = iter([CompletedProcess([], 1, "", "missing"),
                    CompletedProcess([], 1, "", 'Error response from daemon: Head "https://ghcr.io/v2/x": denied')])
    monkeypatch.setattr(images, "_run", lambda *_args, **_kwargs: next(results))
    assert images._pull("data-layer", SOURCE) is False


def test_staging_builds_only_missing_images_and_pulls_again(tmp_path, monkeypatch):
    results = {"worker": iter([True]), "heavy": iter([False, True])}
    builds = []
    monkeypatch.setattr(images, "_pull", lambda kind, source: source == SOURCE and next(results[kind]))
    monkeypatch.setattr(images, "_wait_for_build", lambda source, kinds, timeout: builds.append((source, kinds)))
    images.prepare_images(SOURCE, {"heavy", "worker"}, tmp_path, 120)
    assert builds == [(SOURCE, ["heavy"])]


def test_queued_build_uses_e2b_then_waits_for_its_result(monkeypatch):
    calls = []
    jobs = iter([
        {"status": "queued", "conclusion": "", "jobs": [], "url": "hosted"},
        {"status": "completed", "conclusion": "success", "jobs": [], "url": "overflow"},
    ])
    runs = iter([
        [{"databaseId": 1, "displayTitle": "Dev Docker images hosted"}],
        [{"databaseId": 2, "displayTitle": "Dev Docker images overflow"}],
    ])

    def gh(*args):
        calls.append(args[:3])
        if args[:2] == ("run", "list"):
            return json.dumps(next(runs))
        if args[:2] == ("run", "view"):
            return json.dumps(next(jobs))
        return ""

    monkeypatch.setattr(images, "_dispatch", lambda *_args: "hosted")
    monkeypatch.setattr(images, "_overflow", lambda *_args: "overflow")
    monkeypatch.setattr(images, "_gh", gh)
    monkeypatch.setattr(images, "QUEUE_LIMIT_SECONDS", 0)
    monkeypatch.setattr(images.time, "sleep", lambda _seconds: None)
    images._wait_for_build(SOURCE, ["worker"], 10)
    assert ("run", "cancel", "1") in calls
    assert ("run", "view", "2") in calls


def test_failed_image_preflight_does_not_acquire_runtime_lease(monkeypatch, tmp_path):
    def fail_images(*_args, **_kwargs):
        raise RuntimeError("image unavailable")

    monkeypatch.setattr(sessions, "_docker_checkout_root", lambda _session: tmp_path)
    monkeypatch.setattr(sessions, "available_docker_services", lambda _root: {"api"})
    monkeypatch.setattr(sessions, "_prestage_dev_runtime_images", fail_images)
    monkeypatch.setattr(sessions, "request_docker_restart", lambda *_args: pytest.fail("dev stack was drained"))
    with pytest.raises(RuntimeError, match="image unavailable"):
        sessions.cmd_docker_restart(argparse.Namespace(session="abc1", service=["api"]))


def test_dev_data_layer_service_uses_the_published_data_layer_recipe(tmp_path):
    services = {"data-layer": {"build": {"context": str(tmp_path / "backend/core/data_layer"), "dockerfile": "Dockerfile"}}}
    kinds = images.compose_image_kinds({"services": services}, tmp_path, list(services))
    assert kinds == {"data-layer": "data-layer"}
    build = images.bake_config(SOURCE, ["data-layer"])["target"]["data-layer"]
    assert build["context"] == "backend/core/data_layer"
    assert build["tags"] == [f"ghcr.io/glowingkitty/openmates-data-layer:dev-runtime-data-layer-sha-{SOURCE}"]
    assert build["args"] == {}


def test_the_timeline_service_is_built_in_ci_too(tmp_path) -> None:
    build = {"context": str(tmp_path), "dockerfile": "backend/core/timeline_service/Dockerfile"}
    kinds = images.compose_image_kinds({"services": {"timeline-service": {"build": build}}}, tmp_path, ["timeline-service"])
    assert kinds == {"timeline-service": "timeline-service"}
    assert images.image_ref("timeline-service", SOURCE).endswith(f"openmates-data-layer:dev-runtime-timeline-service-sha-{SOURCE}")
