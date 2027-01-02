#!/usr/bin/env python3
"""Build and select exact-revision images for the managed dev Compose stack."""

from __future__ import annotations

import argparse
import concurrent.futures
import fcntl
import json
import re
import subprocess
import tempfile
import time
import uuid
from contextlib import contextmanager
from pathlib import Path

REPO = "glowingkitty/OpenMates"
REGISTRY = "ghcr.io/glowingkitty"
WORKFLOW = "publish-selfhost-images.yml"
REVISION = re.compile(r"[0-9a-f]{40}")
SERVICE = re.compile(r"[a-z0-9][a-z0-9_-]*")
QUEUE_LIMIT_SECONDS = 90

# Reuse the published packages (including their anonymous pull permissions).
# Development tags/cache are separate from release tags and self-host build caches.
# Compose paths are rooted at the repository, not at backend/core.
IMAGES = {
    "api": (".", "backend/core/api/Dockerfile", "openmates-api"),
    "worker": (".", "backend/core/api/Dockerfile.celery", "openmates-api"),
    "heavy": ("backend/core/api", "Dockerfile.docs", "openmates-docs-worker"),
    "cms": ("backend/core/directus", "Dockerfile", "openmates-directus"),
    "cms-setup": ("backend/core/directus/setup", "Dockerfile", "openmates-cms-setup"),
    "vault-setup": ("backend/core/vault/setup", "Dockerfile", "openmates-vault-setup"),
    "admin": (".", "backend/admin_sidecar/Dockerfile", "openmates-admin-sidecar"),
    "webapp": (".", "frontend/apps/web_app/Dockerfile", "openmates-webapp"),
    "data-layer": ("backend/core/data_layer", "Dockerfile", "openmates-data-layer"),
    # Kept in the data layer's package, as the worker is in the API's, for its pull permission.
    "timeline-service": (".", "backend/core/timeline_service/Dockerfile", "openmates-data-layer"),
}

WEB_ARGS = {
    "VITE_API_URL": "http://localhost:8000",
    "VITE_ENV": "self_hosted",
    "VITE_UPLOAD_URL": "",
}


def image_ref(kind: str, source: str) -> str:
    """Return the registry tag reserved for this build recipe and revision."""
    if not REVISION.fullmatch(source):
        raise RuntimeError("Dev Docker images require a full Git commit SHA")
    return f"{REGISTRY}/{IMAGES[kind][2]}:dev-runtime-{kind}-sha-{source}"


def compose_image_kinds(config: dict, checkout: Path, services: list[str]) -> dict[str, str]:
    """Match resolved Compose build recipes to published images, including both worker layouts."""
    kinds = {}
    recipes = {(context, dockerfile): kind for kind, (context, dockerfile, _) in IMAGES.items()}
    for name in services:
        service = config["services"][name]
        build = service.get("build")
        if not build:
            continue
        context = Path(build["context"]).resolve().relative_to(checkout.resolve()).as_posix()
        recipe = (context, build.get("dockerfile", "Dockerfile"))
        kind = recipes.get(recipe)
        if (
            not kind
            or set(build) - {"context", "dockerfile", "args"}
            or any(value != (WEB_ARGS if kind == "webapp" else {}).get(key)
                   for key, value in (build.get("args") or {}).items())
            or service.get("platform") not in (None, "linux/arm64")
        ):
            raise RuntimeError(f"No matching CI image recipe for dev Compose service {name}")
        kinds[name] = kind
    return kinds


def bake_config(source: str, kinds: list[str]) -> dict:
    """Generate the Buildx definitions used by both hosted and E2B Actions runners."""
    targets = {}
    for kind in sorted(set(kinds)):
        context, dockerfile, package = IMAGES[kind]
        cache = f"type=registry,ref={REGISTRY}/{package}:dev-runtime-{kind}-buildcache"
        args = {"BUILD_COMMIT_SHA": source} if kind in {"api", "worker", "webapp"} else {}
        if kind == "webapp":
            args |= WEB_ARGS
        targets[kind] = {
            "context": context,
            "dockerfile": dockerfile,
            "platforms": ["linux/arm64"],
            "tags": [image_ref(kind, source)],
            "labels": {
                "org.opencontainers.image.revision": source,
                "org.opencontainers.image.source": f"https://github.com/{REPO}",
            },
            "args": args,
            "cache-from": [cache],
            "cache-to": [cache + ",mode=max"],
        }
    return {"group": {"default": {"targets": list(targets)}}, "target": targets}


@contextmanager
def compose_overlay(kinds: dict[str, str], source: str):
    """Use only the staged images for the selected services."""
    if not kinds:
        yield []
        return
    with tempfile.TemporaryDirectory(prefix="openmates-dev-images-") as directory:
        path = Path(directory) / "compose.yml"
        lines = ["services:"]
        for service, kind in sorted(kinds.items()):
            if not SERVICE.fullmatch(service):
                raise RuntimeError(f"Invalid dev Compose service: {service!r}")
            lines.extend((f"  {service}:", "    build: !reset null",
                          f"    image: {image_ref(kind, source)}",
                          "    pull_policy: never"))
        path.write_text("\n".join(lines) + "\n", encoding="utf-8")
        yield ["-f", str(path)]


def _run(*args: str, timeout: int = 60) -> subprocess.CompletedProcess:
    return subprocess.run(args, text=True, capture_output=True, timeout=timeout, check=False)


def _gh(*args: str) -> str:
    result = _run("gh", *args, "--repo", REPO)
    if result.returncode:
        raise RuntimeError(f"GitHub dev image build request failed: {result.stderr.strip()}")
    return result.stdout


def _local_image(ref: str, source: str) -> bool:
    result = _run("docker", "image", "inspect", "--format",
                  '{{.Architecture}} {{index .Config.Labels "org.opencontainers.image.revision"}}', ref)
    if result.returncode:
        return False
    if result.stdout.strip() != f"arm64 {source}":
        raise RuntimeError(f"Dev image {ref} has the wrong architecture or revision label")
    return True


def _pull(kind: str, source: str) -> bool:
    ref = image_ref(kind, source)
    if _local_image(ref, source):
        return True
    result = _run("docker", "pull", "--platform", "linux/arm64", ref, timeout=420)
    if result.returncode:
        # GHCR answers "denied" for a package that has never been published, so the
        # first image of a new service (for example data-layer) is built, not refused.
        if re.search(r"manifest unknown|not found|denied", result.stderr, re.IGNORECASE):
            return False
        raise RuntimeError(f"Could not pull {ref}: {result.stderr.strip()}")
    if not _local_image(ref, source):
        raise RuntimeError(f"Registry pull did not stage {ref}")
    return True


def _dispatch(source: str, kinds: list[str], runner_label: str = "") -> str:
    request = uuid.uuid4().hex
    _gh("workflow", "run", WORKFLOW, "--ref", "dev",
        "-f", f"dev_image_request={request}", "-f", f"dev_image_source={source}",
        "-f", f"dev_image_kinds={','.join(kinds)}", "-f", f"dev_image_runner={runner_label}")
    return request


def _overflow(source: str, kinds: list[str]) -> str | None:
    if __package__:
        from . import ci_e2b_runner
    else:
        import ci_e2b_runner

    if not ci_e2b_runner.overflow_enabled() or not ci_e2b_runner.available():
        return None
    registration = ci_e2b_runner.start(REPO, uuid.uuid4().hex, 60, Path(__file__).resolve().parents[1],
                                       mode="dev-docker-images", specs=kinds)
    return _dispatch(source, kinds, registration["label"]) if registration else None


def _wait_for_build(source: str, kinds: list[str], timeout: int) -> None:
    request = _dispatch(source, kinds)
    deadline = time.monotonic() + timeout
    overflow_at = time.monotonic() + QUEUE_LIMIT_SECONDS
    run_id = None
    while time.monotonic() < deadline:
        if run_id is None:
            runs = json.loads(_gh("run", "list", "--workflow", WORKFLOW, "--branch", "dev",
                                  "--event", "workflow_dispatch", "--limit", "50",
                                  "--json", "databaseId,displayTitle"))
            run_id = next((str(run["databaseId"]) for run in runs
                           if run["displayTitle"] == f"Dev Docker images {request}"), None)
        if run_id:
            run = json.loads(_gh("run", "view", run_id, "--json", "status,conclusion,jobs,url"))
            if run["status"] == "completed":
                if run["conclusion"] == "success":
                    print(f"Dev image build complete: {run['url']}", flush=True)
                    return
                raise RuntimeError(f"Dev image build {run['conclusion']}: {run['url']}")
            job_started = any(job["name"] == "Build dev runtime images" and
                              job["status"] in {"in_progress", "completed"} for job in run["jobs"])
            if not job_started and time.monotonic() >= overflow_at:
                overflow_at = float("inf")
                if fallback := _overflow(source, kinds):
                    # Only cancel this deploy's own queued run, after E2B has accepted a replacement.
                    _gh("run", "cancel", run_id)
                    print("GitHub image job queued; dispatched to E2B", flush=True)
                    request, run_id = fallback, None
        time.sleep(8)
    raise RuntimeError(f"Timed out waiting for dev image build for {source}" +
                       (f" (GitHub run {run_id})" if run_id else ""))


def prepare_images(source: str, kinds: set[str], lock_directory: Path, timeout: int) -> None:
    """Stage selected images before taking a shared runtime operation lease."""
    if not kinds:
        return
    # Coalesce simultaneous restart and release preparation requests for this source.
    image_ref(min(kinds), source)
    lock_directory.mkdir(parents=True, exist_ok=True)
    with (lock_directory / source).open("a") as lock:
        deadline = time.monotonic() + timeout
        while True:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() >= deadline:
                    raise RuntimeError(f"Timed out waiting for another dev image request for {source}") from None
                time.sleep(2)
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            missing = [kind for kind, present in zip(sorted(kinds), pool.map(
                lambda kind: _pull(kind, source), sorted(kinds)
            )) if not present]
            if missing:
                print(f"Waiting for CI images for {source[:12]}: {', '.join(missing)}", flush=True)
                _wait_for_build(source, missing, max(1, int(deadline - time.monotonic())))
                if not all(pool.map(lambda kind: _pull(kind, source), missing)):
                    raise RuntimeError(f"CI completed before all requested images were published for {source}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", required=True)
    parser.add_argument("--kinds", required=True)
    args = parser.parse_args()
    kinds = args.kinds.split(",")
    if not REVISION.fullmatch(args.source) or any(kind not in IMAGES for kind in kinds):
        parser.error("Expected a full dev commit SHA and known comma-separated image kinds")
    print(json.dumps(bake_config(args.source, kinds), indent=2))


if __name__ == "__main__":
    main()
