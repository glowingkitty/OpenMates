# contract-test-file: tooling
import hashlib
import json
from pathlib import Path

from scripts import ci_runtime_images as runtime


PIN = "sha256:" + "a" * 64


def pinned(image: str) -> str:
    return f"FROM {image}@{PIN}"


def write(root: Path, relative: str, value: str) -> None:
    path = root / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(value)


def test_runtime_keys_change_only_for_declared_compatibility_inputs(tmp_path):
    write(tmp_path, "backend/core/api/Dockerfile.selfhost", pinned("python:3.13"))
    write(tmp_path, "backend/core/api/requirements.txt", "fastapi==1")
    write(tmp_path, "backend/core/api/main.py", "candidate source is mounted")
    first = runtime.runtime_key(tmp_path, "api")
    write(tmp_path, "backend/core/api/main.py", "changed source")
    assert runtime.runtime_key(tmp_path, "api") == first
    write(tmp_path, "backend/core/api/requirements.txt", "fastapi==2")
    second = runtime.runtime_key(tmp_path, "api")
    assert second != first
    # The voice engine is compiled into the image, so its source decides which image fits.
    write(tmp_path, "backend/core/voice_engine/src/wire.rs", "pub struct Mark;")
    third = runtime.runtime_key(tmp_path, "api")
    assert third != second
    write(tmp_path, "packages/openmates-answer-picture/src/lib.rs", "pub struct Card;")
    assert runtime.runtime_key(tmp_path, "api") != third


def test_cms_runtime_key_includes_every_extension(tmp_path):
    write(tmp_path, "backend/core/directus/Dockerfile", pinned("directus/directus:11.5"))
    write(tmp_path, "backend/core/directus/extensions/example/src/index.js", "first")
    first = runtime.runtime_key(tmp_path, "cms")
    write(tmp_path, "backend/core/directus/extensions/example/src/index.js", "second")
    assert runtime.runtime_key(tmp_path, "cms") != first


def test_schema_runtime_key_includes_schema_setup_and_directus_runtime(tmp_path):
    write(tmp_path, "scripts/ci_schema_image.Dockerfile", pinned("postgres:13-alpine"))
    write(tmp_path, "scripts/ci_runtime_images.py", "runtime key implementation")
    write(tmp_path, "scripts/ci_schema_bundle.py", "sanitizer = 1")
    write(tmp_path, "scripts/ci_environment.py", "restore = 1")
    write(tmp_path, "backend/core/directus/Dockerfile", pinned("directus/directus:11.5"))
    write(tmp_path, "backend/core/directus/Dockerfile.setup.selfhost", pinned("python:3.13"))
    write(tmp_path, "backend/core/directus/extensions/example/src/index.js", "extension")
    write(tmp_path, "backend/core/directus/schemas/chats.yml", "collection: chats")
    write(tmp_path, "backend/core/directus/setup/setup_schemas.py", "setup = 1")
    first = runtime.runtime_key(tmp_path, "schema")
    write(tmp_path, "backend/core/directus/schemas/chats.yml", "collection: chats-v2")
    assert runtime.runtime_key(tmp_path, "schema") != first
    write(tmp_path, "backend/core/directus/schemas/chats.yml", "collection: chats")
    write(tmp_path, "backend/core/directus/setup/setup_schemas.py", "setup = 2")
    assert runtime.runtime_key(tmp_path, "schema") != first


def test_schema_ignores_only_chat_recovery_request_handlers_and_tests(tmp_path):
    write(tmp_path, "scripts/ci_schema_image.Dockerfile", pinned("postgres:13-alpine"))
    write(tmp_path, "scripts/ci_runtime_images.py", "runtime key implementation")
    write(tmp_path, "scripts/ci_schema_bundle.py", "sanitizer = 1")
    write(tmp_path, "scripts/ci_environment.py", "restore = 1")
    write(tmp_path, "backend/core/directus/Dockerfile", pinned("directus/directus:11.5"))
    write(tmp_path, "backend/core/directus/Dockerfile.setup.selfhost", pinned("python:3.13"))
    extension = "backend/core/directus/extensions/chat-recovery-transaction/"
    for relative in ("src/index.js", "src/operations.js", "src/metadata_operations.js",
                     "test/operations.test.js", "package.json"):
        write(tmp_path, extension + relative, "first")
    schema = runtime.runtime_key(tmp_path, "schema")
    cms = runtime.runtime_key(tmp_path, "cms")
    for relative in ("src/operations.js", "src/metadata_operations.js", "test/operations.test.js"):
        path = tmp_path / extension / relative
        path.write_text("second")
        assert runtime.runtime_key(tmp_path, "schema") == schema
        assert runtime.runtime_key(tmp_path, "cms") != cms
        path.write_text("first")
    for relative in ("src/index.js", "package.json"):
        path = tmp_path / extension / relative
        path.write_text("second")
        assert runtime.runtime_key(tmp_path, "schema") != schema
        path.write_text("first")
    write(tmp_path, "backend/core/directus/setup/migrate.py", "migration")
    assert runtime.runtime_key(tmp_path, "schema") != schema


def test_schema_runtime_key_includes_producer_sanitizer_and_restore_code(tmp_path):
    write(tmp_path, "scripts/ci_schema_image.Dockerfile", pinned("postgres:13-alpine"))
    write(tmp_path, "scripts/ci_runtime_images.py", "runtime key implementation")
    write(tmp_path, "scripts/ci_schema_bundle.py", "sanitizer = 1")
    write(tmp_path, "scripts/ci_environment.py", "restore = 1")
    write(tmp_path, "backend/core/directus/Dockerfile", pinned("directus/directus:11.5"))
    write(tmp_path, "backend/core/directus/Dockerfile.setup.selfhost", pinned("python:3.13"))
    write(tmp_path, "backend/core/directus/setup/setup_schemas.py", "activation = 1")
    first = runtime.runtime_key(tmp_path, "schema")
    write(tmp_path, "scripts/ci_schema_bundle.py", "sanitizer = 2")
    assert runtime.runtime_key(tmp_path, "schema") != first
    write(tmp_path, "scripts/ci_schema_bundle.py", "sanitizer = 1")
    write(tmp_path, "scripts/ci_environment.py", "restore = 2")
    assert runtime.runtime_key(tmp_path, "schema") != first


def test_runtime_key_ignores_untracked_python_cache(tmp_path):
    write(tmp_path, "scripts/ci_schema_image.Dockerfile", pinned("postgres:13-alpine"))
    write(tmp_path, "scripts/ci_runtime_images.py", "runtime key implementation")
    write(tmp_path, "scripts/ci_schema_bundle.py", "sanitizer = 1")
    write(tmp_path, "scripts/ci_environment.py", "restore = 1")
    write(tmp_path, "backend/core/directus/Dockerfile", pinned("directus/directus:11.5"))
    write(tmp_path, "backend/core/directus/Dockerfile.setup.selfhost", pinned("python:3.13"))
    write(tmp_path, "backend/core/directus/setup/setup_schemas.py", "activation = 1")
    first = runtime.runtime_key(tmp_path, "schema")
    write(tmp_path, "backend/core/directus/setup/__pycache__/setup_schemas.pyc", "changing cache")
    assert runtime.runtime_key(tmp_path, "schema") == first


def test_runtime_key_rejects_mutable_vendor_base(tmp_path):
    write(tmp_path, "backend/core/api/Dockerfile.selfhost", "FROM python:3.13-slim")
    write(tmp_path, "backend/core/api/requirements.txt", "fastapi==1")
    try:
        runtime.runtime_key(tmp_path, "api")
    except RuntimeError as exc:
        assert "digest-pinned" in str(exc)
    else:
        raise AssertionError("mutable base image unexpectedly accepted")


def test_restore_rejects_mutable_tag_without_matching_label(tmp_path, monkeypatch):
    write(tmp_path, "backend/core/api/Dockerfile.selfhost", pinned("python:3.13"))
    write(tmp_path, "backend/core/api/requirements.txt", "fastapi==1")
    calls = []

    class Result:
        def __init__(self, code=0, output=""):
            self.returncode = code
            self.stdout = output

    def docker(*args, check=True):
        calls.append(args)
        if args[:2] == ("image", "inspect"):
            return Result(output=json.dumps(["ghcr.io/example/openmates-api@sha256:" + "b" * 64]) if args[-1] == "{{json .RepoDigests}}" else "wrong-key\n")
        return Result()

    monkeypatch.setattr(runtime, "docker", docker)
    result = runtime.restore(tmp_path, "api", "ghcr.io/example")
    assert result["reused"] is False
    assert "mismatch" in result["reason"]
    assert not any(call[0] == "tag" for call in calls)


def test_e2b_template_loads_only_an_exact_candidate_runtime(tmp_path, monkeypatch):
    template = tmp_path / "template"
    monkeypatch.setattr(runtime, "TEMPLATE_IMAGE_DIR", template)
    monkeypatch.setenv("RUNNER_NAME", "openmates-e2b-ci-ci-test")
    write(tmp_path, "backend/core/api/Dockerfile.selfhost", pinned("python:3.13"))
    write(tmp_path, "backend/core/api/requirements.txt", "fastapi==1")
    key = runtime.runtime_key(tmp_path, "api")
    image = {"runtime_key": key, "local_tag": "openmates-ci-api:local",
             "repository_digest": f"ghcr.io/example/openmates-api@{PIN}"}
    write(template, "manifest.json", json.dumps({"api": image}))
    calls = []
    monkeypatch.setattr(runtime, "docker", lambda *args: calls.append(args))
    def verify(*args):
        if not calls:
            raise RuntimeError("image not present")
        return {}

    monkeypatch.setattr(runtime, "verify_loaded_image", verify)
    assert runtime.restore(tmp_path, "api", "ghcr.io/example")["source"] == "e2b-template"
    assert calls == [("load", "--input", str(template / "api.tar"))]
    assert runtime.restore(tmp_path, "api", "ghcr.io/example")["source"] == "e2b-template-image-store"
    assert runtime.restore_template_image(tmp_path, "api", "b" * 64, "ghcr.io/example/openmates-api") is None
    assert len(calls) == 1


def test_manifest_archive_restore_checks_hash_key_and_standard_tag(tmp_path, monkeypatch):
    write(tmp_path, "backend/core/api/Dockerfile.selfhost", pinned("python:3.13"))
    write(tmp_path, "backend/core/api/requirements.txt", "fastapi==1")
    archive = tmp_path / "bundle/images/api.tar"
    archive.parent.mkdir(parents=True)
    archive.write_bytes(b"docker archive")
    key = runtime.runtime_key(tmp_path, "api")
    calls = []

    class Result:
        returncode = 0

        def __init__(self, output=""):
            self.stdout = output

    def docker(*args, check=True):
        calls.append(args)
        if args[:2] == ("image", "inspect"):
            return Result(key + "\n")
        return Result()

    monkeypatch.setattr(runtime, "docker", docker)
    result = runtime.restore_manifest_entry(
        tmp_path,
        {
            "kind": "api",
            "runtime_key": key,
            "archive_path": "images/api.tar",
            "archive_sha256": hashlib.sha256(archive.read_bytes()).hexdigest(),
            "image_ref": "openmates-ci-api:local",
        },
        tmp_path / "bundle/manifest.json",
    )
    assert result["reused"] is True
    assert result["source"] == "verified-archive"
    assert ("load", "--input", str(archive)) in calls


def test_manifest_archive_restore_rejects_corruption_before_docker(tmp_path, monkeypatch):
    write(tmp_path, "backend/core/api/Dockerfile.selfhost", pinned("python:3.13"))
    write(tmp_path, "backend/core/api/requirements.txt", "fastapi==1")
    archive = tmp_path / "bundle/images/api.tar"
    archive.parent.mkdir(parents=True)
    archive.write_bytes(b"corrupt")
    calls = []
    monkeypatch.setattr(runtime, "docker", lambda *args, **kwargs: calls.append(args))
    entry = {
        "kind": "api",
        "runtime_key": runtime.runtime_key(tmp_path, "api"),
        "archive_path": "images/api.tar",
        "archive_sha256": "0" * 64,
        "image_ref": "openmates-ci-api:local",
    }
    try:
        runtime.restore_manifest_entry(
            tmp_path, entry, tmp_path / "bundle/manifest.json"
        )
    except RuntimeError as exc:
        assert "checksum mismatch" in str(exc)
    else:
        raise AssertionError("corrupt archive unexpectedly accepted")
    assert calls == []


def test_manifest_registry_restore_pulls_exact_digest_and_rechecks_identity(
    tmp_path, monkeypatch
):
    write(tmp_path, "backend/core/api/Dockerfile.selfhost", pinned("python:3.13"))
    write(tmp_path, "backend/core/api/requirements.txt", "fastapi==1")
    key = runtime.runtime_key(tmp_path, "api")
    digest = "ghcr.io/example/openmates-api@sha256:" + "b" * 64
    calls = []

    class Result:
        returncode = 0

        def __init__(self, output=""):
            self.stdout = output

    def docker(*args, check=True):
        calls.append(args)
        if args[:2] == ("image", "inspect") and args[-1] == "{{json .RepoDigests}}":
            return Result(json.dumps([digest]))
        if args[:2] == ("image", "inspect"):
            return Result(key)
        return Result()

    monkeypatch.setattr(runtime, "docker", docker)
    result = runtime.restore_manifest_entry(
        tmp_path,
        {"kind": "api", "runtime_key": key, "repository_digest": digest},
        tmp_path / "manifest.json",
    )
    assert result["source"] == "immutable-registry"
    assert calls[0] == ("pull", digest)
    assert ("tag", digest, "openmates-ci-api:local") in calls


def test_load_manifest_requires_versioned_atomic_image_list(tmp_path):
    path = tmp_path / "manifest.json"
    path.write_text(json.dumps({"format_version": 2, "images": []}))
    assert runtime.load_manifest(path)["images"] == []
    path.write_text(json.dumps({"format_version": 1, "images": []}))
    try:
        runtime.load_manifest(path)
    except RuntimeError as exc:
        assert "unsupported format" in str(exc)
    else:
        raise AssertionError("stale manifest unexpectedly accepted")
    path.write_text(
        json.dumps(
            {
                "format_version": 1,
                "runtime_images": {"format_version": 2, "images": []},
            }
        )
    )
    assert runtime.load_manifest(path)["images"] == []


def test_content_key_discovery_pins_digest_and_survives_source_sha_change(tmp_path, monkeypatch):
    write(tmp_path, "backend/core/api/Dockerfile.selfhost", pinned("python:3.13"))
    write(tmp_path, "backend/core/api/requirements.txt", "fastapi==1")
    key = runtime.runtime_key(tmp_path, "api")
    digest = "ghcr.io/example/openmates-api@sha256:" + "b" * 64
    calls = []
    class Result:
        returncode = 0
        def __init__(self, stdout=""):
            self.stdout = stdout
    def docker(*args, **kwargs):
        calls.append(args)
        return Result(json.dumps([digest]) if args[-1] == "{{json .RepoDigests}}" else key)
    monkeypatch.setattr(runtime, "docker", docker)
    for source in ("first candidate", "second candidate"):
        write(tmp_path, "backend/core/api/main.py", source)
        result = runtime.restore(tmp_path, "api", "ghcr.io/example")
        assert result["reused"] is True
        assert result["source"] == "content-key-discovery"
    assert calls[0] == ("pull", "ghcr.io/example/openmates-api:runtime-" + key)
    assert all(call[1] == digest for call in calls if call[0] == "tag")
    assert not any(":dev" in arg for call in calls for arg in call)


def test_legacy_discovery_is_opt_in_and_only_after_content_key_miss(tmp_path, monkeypatch):
    write(tmp_path, "backend/core/api/Dockerfile.selfhost", pinned("python:3.13"))
    write(tmp_path, "backend/core/api/requirements.txt", "fastapi==1")
    calls = []
    class Result:
        returncode = 1
    monkeypatch.setattr(runtime, "docker", lambda *args, **kwargs: (calls.append(args) or Result()))
    runtime.restore(tmp_path, "api", "ghcr.io/example")
    assert len(calls) == 1
    calls.clear()
    result = runtime.restore(tmp_path, "api", "ghcr.io/example", allow_legacy=True)
    assert len(calls) == 2
    assert calls[-1] == ("pull", "ghcr.io/example/openmates-api:dev")
    assert len(result["discovery_misses"]) == 2


def test_schema_workflow_labels_use_executed_contract():
    import yaml
    root = Path(__file__).resolve().parents[2]
    isolated = yaml.safe_load((root / ".github/workflows/isolated-tests.yml").read_text())
    publisher = yaml.safe_load((root / ".github/workflows/publish-selfhost-images.yml").read_text())
    receipts = [step["with"]["path"] for job in isolated["jobs"].values()
                for step in job.get("steps", [])
                if step.get("uses", "").startswith("actions/upload-artifact@")]
    assert any("subject/test-results/ci-startup-phases.json" in path.splitlines()
               for path in receipts)
    for workflow, step_name, output in (
        (isolated, "Build missing prepared schema carrier", "runtime_keys"),
        (publisher, "Build candidate CI schema image locally", "runtime-key"),
    ):
        steps = [step for job in workflow["jobs"].values() for step in job.get("steps", [])]
        carrier = next(step for step in steps if step.get("name") == step_name)
        labels = carrier["with"]["labels"]
        assert f"org.openmates.ci.schema-bundle-format=${{{{ steps.{output}.outputs.schema_format }}}}" in labels
        assert f"org.openmates.ci.schema-restore-semantics=${{{{ steps.{output}.outputs.schema_restore }}}}" in labels
        producer = next(step for step in steps if step.get("id") == output and "schema-contract" in step.get("run", ""))
        assert "ci_runtime_images.py schema-contract" in producer["run"]


def test_schema_cache_producer_survives_unrelated_pushes_and_serializes_by_key():
    import yaml
    root = Path(__file__).resolve().parents[2]
    text = (root / ".github/workflows/publish-ci-schema.yml").read_text()
    workflow = yaml.safe_load(text)
    trigger = yaml.load(text, Loader=yaml.BaseLoader)["on"]
    assert trigger["push"]["branches"] == ["dev"]
    for pattern in runtime.RUNTIME_INPUTS["schema"]:
        assert pattern.replace("/**/*", "/**") in trigger["push"]["paths"]
    assert "concurrency" not in workflow
    publish = workflow["jobs"]["publish"]
    assert publish["concurrency"] == {
        "group": "ci-schema-${{ needs.key.outputs.schema }}", "cancel-in-progress": False}
    for job in workflow["jobs"].values():
        checkout = next(step for step in job["steps"] if step.get("uses", "").startswith("actions/checkout@"))
        assert checkout["with"]["ref"] == "${{ github.sha }}"
    carrier = next(step for step in publish["steps"] if step.get("name") == "Build missing prepared schema carrier")
    assert "org.openmates.ci.schema-bundle-format=${{ needs.key.outputs.schema_format }}" in carrier["with"]["labels"]
    assert "org.openmates.ci.schema-restore-semantics=${{ needs.key.outputs.schema_restore }}" in carrier["with"]["labels"]
    verifier = next(step for step in publish["steps"] if step.get("name") == "Verify schema in two fresh consumers")
    assert "verify-image" in verifier["run"]
    uploader = next(step for step in publish["steps"] if step.get("name") == "Publish exact verified schema identity")
    assert publish["steps"].index(verifier) < publish["steps"].index(uploader)
    assert ":runtime-${RUNTIME_KEY}" in uploader["run"]
    assert ":dev" not in uploader["run"] and ":sha-" not in uploader["run"]
