# backend/shared/providers/e2b_application_preview.py
#
# Planning utilities for generated application previews in E2B.
# This module deliberately separates deterministic file/command validation from
# sandbox creation so API and worker tests can prove safety constraints without
# making network calls to E2B.

from __future__ import annotations

import base64
import hashlib
import json
import logging
import os
import re
import shlex
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import PurePosixPath
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request, urlopen

from backend.shared.providers.e2b_spend import guarded_e2b_call

from backend.shared.providers.e2b_html_renderer import PLAYWRIGHT_INSTALL_COMMAND


DEPENDENCY_FILENAMES = {"package.json", "package-lock.json", "requirements.txt"}
VITE_ALLOWED_HOSTS_ENV = "__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS"
VITE_OPENMATES_CONFIG_PATH = "vite.config.openmates.mjs"
SVELTE_PREVIEW_DEFAULT_INDEX_HTML = '<div id="app"></div>\n<script type="module" src="/src/main.ts"></script>'
SVELTE_PREVIEW_DEFAULT_MAIN_TS = (
    "import { mount } from 'svelte';\n"
    "import App from './App.svelte';\n\n"
    "const target = document.getElementById('app');\n"
    "if (!target) {\n"
    "  throw new Error('Application root element #app was not found');\n"
    "}\n\n"
    "mount(App, { target });\n"
)
PREVIEW_READINESS_TIMEOUT_SECONDS = 90.0
PREVIEW_READINESS_INTERVAL_SECONDS = 0.1
PREVIEW_READINESS_REQUEST_TIMEOUT_SECONDS = 5.0
PREVIEW_READINESS_REQUIRED_SUCCESSES = 2
APPLICATION_CAPTURE_DIRECTORY = "/home/user/.cache/openmates-application-capture"
APPLICATION_CAPTURE_INSTALL_TIMEOUT_SECONDS = 600
APPLICATION_CAPTURE_TIMEOUT_SECONDS = 100
APPLICATION_CAPTURE_BROWSER_TIMEOUT_SECONDS = 90
APPLICATION_SANDBOX_TIMEOUT_SECONDS = 30 * 60
APPLICATION_PREVIEW_TEMPLATE_ENV = "E2B_APPLICATION_PREVIEW_TEMPLATE"
APPLICATION_PREVIEW_WARM_TEMPLATE_ENV = "E2B_APPLICATION_PREVIEW_WARM_TEMPLATE"
APPLICATION_PREVIEW_WARM_PORT = 5173
# Only public toolchains are cached; each sandbox starts with fresh user state.
PREPARED_PREVIEW_DEPENDENCIES = {
    "svelte": "5.55.7", "vite": "5.4.21",
    "@sveltejs/vite-plugin-svelte": "4.0.4", "typescript": "5.9.2",
}
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
VITE_CONFIG_FILENAMES = {
    "vite.config.js",
    "vite.config.mjs",
    "vite.config.cjs",
    "vite.config.ts",
    "vite.config.mts",
}
SECRET_PATTERNS = [
    re.compile(r"sk-[A-Za-z0-9_-]{20,}"),
    re.compile(r"gh[oprsu]_[A-Za-z0-9_]{20,}"),
    re.compile(r"AKIA[0-9A-Z]{16}"),
    re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?-----END [A-Z ]*PRIVATE KEY-----", re.DOTALL),
    re.compile(r"(?i)(api[_-]?key|token|secret|password)\s*=\s*[^\s]+"),
]

logger = logging.getLogger(__name__)


class ApplicationPreviewPlanningError(ValueError):
    """Raised when generated application preview input is unsafe or incomplete."""


@dataclass(frozen=True)
class ApplicationPreviewFile:
    path: str
    content: str = ""
    content_base64: str | None = None
    mime_type: str | None = None
    source_embed_id: str | None = None


@dataclass(frozen=True)
class ApplicationPreviewEntrypoint:
    name: str
    command: str
    port: int


@dataclass(frozen=True)
class ApplicationPreviewPlan:
    files: list[ApplicationPreviewFile]
    install_commands: list[str]
    start_commands: list[dict[str, object]]


@dataclass(frozen=True)
class ApplicationPreviewRuntime:
    sandbox_id: str
    upstream_base_url: str
    ports: dict[str, int]
    upstream_base_urls: dict[str, str] | None = None
    latest_screenshot_url: str | None = None
    latest_screenshot_bytes: bytes | None = None
    latest_screenshot_mime_type: str | None = None


def plan_application_preview_startup(
    *,
    files: list[ApplicationPreviewFile],
    entrypoints: list[ApplicationPreviewEntrypoint],
) -> ApplicationPreviewPlan:
    if not entrypoints:
        raise ApplicationPreviewPlanningError("Application preview requires at least one entrypoint")

    normalized_files = [_normalize_file(file) for file in files]
    if not normalized_files:
        raise ApplicationPreviewPlanningError("Application preview requires at least one file")
    if len({file.path for file in normalized_files}) != len(normalized_files):
        raise ApplicationPreviewPlanningError("Application preview file paths must be unique")
    normalized_files = _complete_svelte_preview_scaffold(normalized_files)

    return ApplicationPreviewPlan(
        files=normalized_files,
        install_commands=_dependency_commands(normalized_files),
        start_commands=[_start_command(entrypoint) for entrypoint in entrypoints],
    )


def _complete_svelte_preview_scaffold(files: list[ApplicationPreviewFile]) -> list[ApplicationPreviewFile]:
    """Complete the minimal Svelte/Vite bundle accepted by generation instructions.

    The shared planning boundary covers both new artifacts and saved two-file
    applications. An existing index page owns its bootstrapping.
    """
    by_path = {file.path: file for file in files}
    if "index.html" in by_path or not {"package.json", "src/App.svelte"}.issubset(by_path):
        return files
    try:
        manifest = json.loads(by_path["package.json"].content)
    except (ValueError, TypeError):
        return files
    if not isinstance(manifest, dict):
        return files
    dependencies = {
        name
        for field in ("dependencies", "devDependencies")
        if isinstance(manifest.get(field), dict)
        for name in manifest[field]
    }
    if not {"svelte", "vite", "@sveltejs/vite-plugin-svelte"}.issubset(dependencies):
        return files

    completed = list(files)
    main_path = next((path for path in ("src/main.ts", "src/main.js") if path in by_path), None)
    if main_path is None:
        main_path = "src/main.ts"
        completed.append(ApplicationPreviewFile(path=main_path, content=SVELTE_PREVIEW_DEFAULT_MAIN_TS))
    completed.append(ApplicationPreviewFile(
        path="index.html",
        content=SVELTE_PREVIEW_DEFAULT_INDEX_HTML.replace("/src/main.ts", f"/{main_path}"),
    ))
    return completed


def _normalize_file(file: ApplicationPreviewFile) -> ApplicationPreviewFile:
    path = _safe_application_path(file.path)
    if file.content and _looks_like_secret(file.content):
        raise ApplicationPreviewPlanningError("Application preview files appear to contain secrets")
    return ApplicationPreviewFile(
        path=path,
        content=file.content,
        content_base64=file.content_base64,
        mime_type=file.mime_type,
        source_embed_id=file.source_embed_id,
    )


def _safe_application_path(path: str) -> str:
    raw = path.strip().replace("\\", "/")
    if not raw:
        raise ApplicationPreviewPlanningError("Application preview file path is required")
    pure_path = PurePosixPath(raw)
    if pure_path.is_absolute() or any(part in {"", ".", ".."} for part in pure_path.parts):
        raise ApplicationPreviewPlanningError("Application preview file path is unsafe")
    normalized = pure_path.as_posix()
    if normalized == VITE_OPENMATES_CONFIG_PATH or normalized == ".cache/openmates-application-capture" or normalized.startswith(".cache/openmates-application-capture/"):
        raise ApplicationPreviewPlanningError("Application preview file path is reserved for sandbox tooling")
    return normalized


def _looks_like_secret(value: str) -> bool:
    return any(pattern.search(value) for pattern in SECRET_PATTERNS)


def _dependency_commands(files: list[ApplicationPreviewFile]) -> list[str]:
    names = {file.path.rsplit("/", 1)[-1] for file in files}
    commands: list[str] = []
    if "requirements.txt" in names:
        commands.append("python -m pip install -r requirements.txt")
    if "package.json" in names:
        if "package-lock.json" in names:
            commands.append("npm ci --ignore-scripts --no-audit --no-fund --prefer-offline")
        else:
            commands.append("npm install --ignore-scripts --no-audit --no-fund --prefer-offline")
    return commands


def _start_command(entrypoint: ApplicationPreviewEntrypoint) -> dict[str, object]:
    name = entrypoint.name.strip()
    command = entrypoint.command.strip()
    if not name or not command:
        raise ApplicationPreviewPlanningError("Application preview entrypoint name and command are required")
    if entrypoint.port < 1024 or entrypoint.port > 65_535:
        raise ApplicationPreviewPlanningError("Application preview entrypoint port is invalid")

    normalized_command = _bind_command_to_port(command, entrypoint.port)
    return {"name": name, "command": normalized_command, "port": entrypoint.port}


def _bind_command_to_port(command: str, port: int) -> str:
    if command.startswith("uvicorn "):
        bound = command
        if " --host " not in f" {bound} ":
            bound = f"{bound} --host 0.0.0.0"
        if " --port " not in f" {bound} ":
            bound = f"{bound} --port {port}"
        return bound

    if command == "npm run dev" or command.startswith("npm run dev "):
        if "--host" not in command:
            return f"{command} -- --host 0.0.0.0"
        return command

    return command if shlex.split(command) else command


def start_application_preview_in_e2b(
    *,
    files: list[ApplicationPreviewFile],
    entrypoints: list[ApplicationPreviewEntrypoint],
    api_key: str,
    enable_internet: bool = True,
    on_runtime_ready: Callable[[ApplicationPreviewRuntime], None] | None = None,
) -> ApplicationPreviewRuntime:
    """Start untrusted app code in E2B; never compile or render it on this host."""
    try:
        from e2b import Sandbox
    except ImportError as exc:  # pragma: no cover - deployment dependency guard
        raise RuntimeError("E2B SDK is not installed in the API worker image") from exc

    if not api_key.strip():
        raise RuntimeError("E2B API key is not configured")

    plan = plan_application_preview_startup(files=files, entrypoints=entrypoints)
    warm_template = os.getenv(APPLICATION_PREVIEW_WARM_TEMPLATE_ENV) if _can_warm_start_preview(plan) else None
    template = warm_template or os.getenv(APPLICATION_PREVIEW_TEMPLATE_ENV) or None
    sandbox = guarded_e2b_call(
        Sandbox.create,
        template=template,
        envs={"PLAYWRIGHT_BROWSERS_PATH": f"{APPLICATION_CAPTURE_DIRECTORY}/browsers"} if template else None,
        api_key=api_key,
        timeout=APPLICATION_SANDBOX_TIMEOUT_SECONDS,
        secure=True,
        allow_internet_access=enable_internet,
        network={"allow_public_traffic": True},
    )
    ports = {str(command["name"]): int(command["port"]) for command in plan.start_commands}
    upstream_base_urls = {name: _sandbox_host(sandbox, port) for name, port in ports.items()}
    vite_allowed_hosts = _vite_allowed_hosts(upstream_base_urls)
    primary_name = "frontend" if "frontend" in upstream_base_urls else next(iter(upstream_base_urls))
    try:
        if warm_template:
            revision = _activate_warm_preview(sandbox, plan, vite_allowed_hosts)
            _wait_for_warm_preview_ready(sandbox, upstream_base_urls[primary_name], revision)
        elif template and _can_batch_prepared_vite_preview(plan):
            _start_batched_vite_preview(sandbox, plan, vite_allowed_hosts)
            # Two local successes already established server stability. Verify
            # public reachability as well before publishing running status.
            _wait_for_preview_ready(upstream_base_urls[primary_name], required_successes=1)
        else:
            _write_files(sandbox, plan.files)
            for command in plan.install_commands:
                sandbox.commands.run(command, timeout=180)
            vite_config_path = _write_vite_allowed_hosts_config(sandbox, plan.files, vite_allowed_hosts)
            for command in plan.start_commands:
                # Bound startup with the readiness check and the server's lifetime with the sandbox.
                sandbox.commands.run(
                    _with_vite_preview_settings(str(command["command"]), vite_allowed_hosts, vite_config_path),
                    background=True, timeout=0,
                )
            _wait_for_preview_ready(upstream_base_urls[primary_name])
    except Exception:
        try:
            Sandbox.kill(sandbox_id=str(getattr(sandbox, "sandbox_id", "")), api_key=api_key)
        except Exception:
            logger.warning("Could not stop failed application startup sandbox", exc_info=True)
        raise
    runtime = ApplicationPreviewRuntime(
        sandbox_id=str(getattr(sandbox, "sandbox_id", "")),
        upstream_base_url=upstream_base_urls[primary_name],
        upstream_base_urls=upstream_base_urls, ports=ports,
    )
    try:
        if on_runtime_ready:
            on_runtime_ready(runtime)
        screenshot_bytes = _warm_preview_screenshot(sandbox) if warm_template else _sandbox_screenshot_bytes(sandbox, ports[primary_name])
    except Exception:
        # A capture failure is a failed preview, not a successfully rendered
        # thumbnail. Release the sandbox so a failed browser install cannot
        # leave an unbilled preview running.
        try:
            Sandbox.kill(sandbox_id=str(getattr(sandbox, "sandbox_id", "")), api_key=api_key)
        except Exception:
            logger.warning("Could not stop application preview sandbox after screenshot failure", exc_info=True)
        raise
    return ApplicationPreviewRuntime(
        sandbox_id=str(getattr(sandbox, "sandbox_id", "")),
        upstream_base_url=upstream_base_urls[primary_name],
        upstream_base_urls=upstream_base_urls,
        ports=ports,
        latest_screenshot_url=_sandbox_screenshot_url(sandbox),
        latest_screenshot_bytes=screenshot_bytes,
        latest_screenshot_mime_type="image/png",
    )


def _can_batch_prepared_vite_preview(plan: ApplicationPreviewPlan) -> bool:
    if len(plan.start_commands) != 1 or not _is_vite_dev_command(str(plan.start_commands[0]["command"])):
        return False
    if any(file.content_base64 is not None or file.path.startswith("node_modules/") for file in plan.files):
        return False
    if any(file.path.rsplit("/", 1)[-1] in (DEPENDENCY_FILENAMES - {"package.json"}) | VITE_CONFIG_FILENAMES for file in plan.files):
        return False
    manifests = [file for file in plan.files if file.path.rsplit("/", 1)[-1] == "package.json"]
    if len(manifests) != 1 or manifests[0].path != "package.json":
        return False
    try:
        manifest = json.loads(manifests[0].content)
        if not isinstance(manifest, dict) or set(manifest) - {
            "name", "version", "private", "type", "scripts", "dependencies", "devDependencies",
        }:
            return False
        fields = [manifest.get(name, {}) for name in ("dependencies", "devDependencies")]
        if not all(isinstance(field, dict) for field in fields):
            return False
        dependencies = {name: version for field in fields for name, version in field.items()}
        return {"svelte", "vite", "@sveltejs/vite-plugin-svelte"}.issubset(dependencies) and all(
            name in PREPARED_PREVIEW_DEPENDENCIES and isinstance(version, str) and version in {
                PREPARED_PREVIEW_DEPENDENCIES[name], "^" + PREPARED_PREVIEW_DEPENDENCIES[name],
                "~" + PREPARED_PREVIEW_DEPENDENCIES[name],
            }
            for name, version in dependencies.items()
        )
    except (ValueError, TypeError):
        return False


def _can_warm_start_preview(plan: ApplicationPreviewPlan) -> bool:
    if not _can_batch_prepared_vite_preview(plan):
        return False
    # The template snapshots an already-listening server on this port. Other
    # entrypoints keep their requested port through the ordinary prepared path.
    if plan.start_commands[0]["port"] != APPLICATION_PREVIEW_WARM_PORT:
        return False
    # A running server has already resolved these settings. Keep user-owned
    # compiler/environment/style configuration on the ordinary prepared path.
    for file in plan.files:
        name = file.path.rsplit("/", 1)[-1]
        if name in {"tsconfig.json", "jsconfig.json", ".browserslistrc"} or name.startswith(
            (".env", "svelte.config.", "postcss.config.", ".postcssrc")
        ):
            return False
    by_path = {file.path: file.content for file in plan.files}
    if ("src/App.svelte" not in by_path or by_path.get("index.html") != SVELTE_PREVIEW_DEFAULT_INDEX_HTML
            or by_path.get("src/main.ts") != SVELTE_PREVIEW_DEFAULT_MAIN_TS):
        return False
    # Programmatic Vite startup must not replace a custom npm dev script.
    manifest = json.loads(next(file.content for file in plan.files if file.path == "package.json"))
    scripts = manifest.get("scripts", {})
    if isinstance(scripts, dict) and {"predev", "postdev"}.intersection(scripts):
        return False
    dev = scripts.get("dev") if isinstance(scripts, dict) else None
    return isinstance(dev, str) and dev in {"vite", "vite --host 0.0.0.0"} and str(plan.start_commands[0]["command"]) in {
        "npm run dev", "npm run dev -- --host 0.0.0.0",
    }


def _activate_warm_preview(sandbox: Any, plan: ApplicationPreviewPlan, allowed_hosts: list[str]) -> str:
    revision = uuid.uuid4().hex
    # Upload may write files concurrently. The restored runtime verifies every
    # content digest before activation; a partially uploaded revision cannot run.
    _upload_prepared_vite_files(sandbox, plan.files, allowed_hosts,
                               activation={"revision": revision, "port": plan.start_commands[0]["port"],
                                           "allowed_hosts": allowed_hosts})
    return revision


def _wait_for_warm_preview_ready(sandbox: Any, url: str, revision: str) -> None:
    """Wait next to the compiler, then prove the current app is public.

    One host-initiated SDK stream avoids slow repeated requests through the
    public proxy while Vite is still compiling. This constant command carries
    no source or credentials and runs only inside the disposable E2B VM.
    """
    deadline = time.monotonic() + PREVIEW_READINESS_TIMEOUT_SECONDS
    command = """python3 - <<'OPENMATES_READY_WAIT'
import json,re,time
from pathlib import Path
deadline=time.monotonic()+90
while time.monotonic()<deadline:
    try:
        with Path('/tmp/openmates-preview-status.json').open() as handle:
            state=json.loads(handle.read(65536))
        status=state.get('status')
        revision=state.get('revision')
        if status=='failed':
            print('{"status":"failed"}',flush=True)
            break
        if status in ('running','captured') and isinstance(revision,str) and re.fullmatch('[a-f0-9]{32}',revision):
            print(json.dumps({'status':status,'revision':revision}),flush=True)
            break
    except (OSError,ValueError,AttributeError):
        pass
    time.sleep(.025)
else:
    raise SystemExit(2)
OPENMATES_READY_WAIT"""
    result = sandbox.commands.run(command, timeout=PREVIEW_READINESS_TIMEOUT_SECONDS)
    try:
        state = json.loads(result.stdout)
    except (ValueError, TypeError, AttributeError) as exc:
        raise RuntimeError("Application preview warm readiness returned invalid state") from exc
    if (getattr(result, "exit_code", 0) not in (0, None) or not isinstance(state, dict)
            or state.get("status") not in {"running", "captured"} or state.get("revision") != revision):
        raise RuntimeError("Application preview warm startup failed to verify current revision")
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise RuntimeError("Application preview warm startup timed out")
    _wait_for_preview_ready(
        url, timeout_seconds=remaining, required_successes=1,
        fetch_status=lambda target: _fetch_warm_preview_status(sandbox, target, revision),
    )


def _fetch_warm_preview_status(sandbox: Any, url: str, revision: str, *, inspect_failure: bool = True) -> int:
    request = Request(url, headers={"User-Agent": "OpenMates application preview readiness"}, method="GET")
    try:
        with urlopen(request, timeout=PREVIEW_READINESS_REQUEST_TIMEOUT_SECONDS) as response:
            if response.headers.get("X-OpenMates-Preview-Ready") == revision:
                return int(response.status)
    except (HTTPError, URLError, TimeoutError, OSError):
        pass
    if inspect_failure:
        status = json.loads(sandbox.files.read("/tmp/openmates-preview-status.json"))
        if status.get("status") == "failed":
            raise RuntimeError("Application preview warm startup failed")
    return 503


def _warm_preview_screenshot(sandbox: Any) -> bytes:
    deadline = time.monotonic() + APPLICATION_CAPTURE_TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        status = json.loads(sandbox.files.read("/tmp/openmates-preview-status.json"))
        if status.get("status") == "failed":
            raise RuntimeError("Application preview warm capture failed")
        if status.get("status") == "captured":
            image = bytes(sandbox.files.read("/tmp/openmates-preview-capture.png", format="bytes"))
            if not _is_png(image):
                raise RuntimeError("Application preview warm capture returned invalid PNG")
            return image
        time.sleep(0.1)
    raise RuntimeError("Application preview warm capture timed out")


def _upload_prepared_vite_files(sandbox: Any, files: list[ApplicationPreviewFile], allowed_hosts: list[str], *, activation: dict[str, Any] | None = None) -> str | None:
    payload = [{"path": file.path, "data": file.content} for file in files]

    class ConfigCollector:
        def write_files(self, entries: list[dict[str, str]]) -> None:
            payload.extend(entries)

    class CollectorSandbox:
        files = ConfigCollector()

    config = _write_vite_allowed_hosts_config(CollectorSandbox(), files, allowed_hosts)
    if activation:
        request = {**activation, "files": {file["path"]: hashlib.sha256(file["data"].encode()).hexdigest() for file in payload}}
        payload.append({"path": "/tmp/openmates-preview-request.json", "data": json.dumps(request)})
    # Keep private source on the existing file-upload surface. Embedding it in a
    # shell command could expose it through process/audit metadata at E2B.
    sandbox.files.write_files(payload)
    return config


def _start_batched_vite_preview(sandbox: Any, plan: ApplicationPreviewPlan, allowed_hosts: list[str]) -> None:
    config = _upload_prepared_vite_files(sandbox, plan.files, allowed_hosts)
    command = plan.start_commands[0]
    setup = {
        "expected": PREPARED_PREVIEW_DEPENDENCIES,
        "install": plan.install_commands,
        "command": _with_vite_preview_settings(str(command["command"]), allowed_hosts, config),
        "port": command["port"],
    }
    encoded = base64.b64encode(json.dumps(setup).encode()).decode()
    script = r"""
const fs = require('fs');
const { spawn, spawnSync } = require('child_process');
const setup = JSON.parse(Buffer.from('__SETUP__', 'base64').toString('utf8'));
let prepared = true;
try {
  for (const [name, version] of Object.entries(setup.expected)) {
    if (JSON.parse(fs.readFileSync('node_modules/' + name + '/package.json', 'utf8')).version !== version)
      prepared = false;
  }
} catch (_) { prepared = false; }
if (!prepared) {
  for (const command of setup.install) {
    const result = spawnSync('bash', ['-lc', command], { stdio: 'inherit', timeout: 180000 });
    if (result.error || result.status !== 0) throw new Error('Application dependency installation failed');
  }
}
const log = fs.openSync('/tmp/openmates-preview-startup.log', 'a');
const child = spawn('bash', ['-lc', setup.command], { detached: true, stdio: ['ignore', log, log] });
child.unref();
(async () => {
  let successes = 0;
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch('http://127.0.0.1:' + setup.port + '/', { signal: AbortSignal.timeout(3000) });
      await response.text();
      successes = response.ok ? successes + 1 : 0;
      if (successes >= 2) return;
    } catch (_) { successes = 0; }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('Application local readiness timed out');
})().catch(error => { console.error(error.message); process.exitCode = 1; });
""".replace("__SETUP__", encoded)
    result = sandbox.commands.run("node - <<'OPENMATES_PREVIEW_SETUP'\n" + script + "\nOPENMATES_PREVIEW_SETUP", timeout=300)
    if getattr(result, "exit_code", 0) not in (0, None):
        raise RuntimeError("Application batched startup failed")


def kill_application_preview_sandbox_in_e2b(*, sandbox_id: str, api_key: str) -> bool:
    """Kill a running E2B sandbox for an application preview session."""
    try:
        from e2b import Sandbox
    except ImportError as exc:  # pragma: no cover - deployment dependency guard
        raise RuntimeError("E2B SDK is not installed in the API worker image") from exc

    if not sandbox_id.strip():
        raise RuntimeError("E2B sandbox id is required")
    if not api_key.strip():
        raise RuntimeError("E2B API key is not configured")
    return bool(Sandbox.kill(sandbox_id=sandbox_id, api_key=api_key))


def _write_files(sandbox: Any, files: list[ApplicationPreviewFile]) -> None:
    payload = []
    for file in files:
        content = file.content_base64 if file.content_base64 is not None else file.content
        payload.append({"path": file.path, "data": content})
    sandbox.files.write_files(payload)


def _sandbox_host(sandbox: Any, port: int) -> str:
    if hasattr(sandbox, "get_host"):
        host = sandbox.get_host(port)
        return str(host if str(host).startswith("http") else f"https://{host}")
    ports = getattr(sandbox, "ports", None)
    if ports and hasattr(ports, "get_host"):
        host = ports.get_host(port)
        return str(host if str(host).startswith("http") else f"https://{host}")
    raise RuntimeError("E2B sandbox does not expose a preview host helper")


def _wait_for_preview_ready(
    url: str,
    *,
    timeout_seconds: float = PREVIEW_READINESS_TIMEOUT_SECONDS,
    interval_seconds: float = PREVIEW_READINESS_INTERVAL_SECONDS,
    required_successes: int = PREVIEW_READINESS_REQUIRED_SUCCESSES,
    fetch_status: Callable[[str], int] | None = None,
    sleep: Callable[[float], None] = time.sleep,
) -> None:
    deadline = time.monotonic() + timeout_seconds
    last_status: int | None = None
    last_error: Exception | None = None
    status_fetcher = fetch_status or _fetch_preview_status
    consecutive_successes = 0
    successes_needed = max(1, required_successes)

    while True:
        try:
            status = status_fetcher(url)
            if 200 <= status < 400:
                consecutive_successes += 1
                if consecutive_successes >= successes_needed:
                    return
            else:
                consecutive_successes = 0
                last_status = status
                last_error = None
        except (TimeoutError, OSError, URLError) as exc:
            consecutive_successes = 0
            last_error = exc

        remaining = deadline - time.monotonic()
        if remaining <= 0:
            detail = f"last status {last_status}" if last_status is not None else f"last error {last_error}"
            raise RuntimeError(f"Application preview did not become ready at {url}: {detail}")
        sleep(min(interval_seconds, remaining))


def _fetch_preview_status(url: str) -> int:
    request = Request(url, headers={"User-Agent": "OpenMates application preview readiness"}, method="GET")
    try:
        with urlopen(request, timeout=PREVIEW_READINESS_REQUEST_TIMEOUT_SECONDS) as response:
            return int(response.status)
    except HTTPError as exc:
        return int(exc.code)


def _vite_allowed_hosts(upstream_base_urls: dict[str, str]) -> list[str]:
    hosts = []
    for url in upstream_base_urls.values():
        hostname = urlparse(url).hostname
        if hostname and hostname not in hosts:
            hosts.append(hostname)
    return hosts


def _with_vite_allowed_hosts(command: str, allowed_hosts: list[str]) -> str:
    if not allowed_hosts or VITE_ALLOWED_HOSTS_ENV in command:
        return command
    return f"{VITE_ALLOWED_HOSTS_ENV}={shlex.quote(','.join(allowed_hosts))} {command}"


def _with_vite_preview_settings(command: str, allowed_hosts: list[str], vite_config_path: str | None) -> str:
    configured = _with_vite_allowed_hosts(command, allowed_hosts)
    if not vite_config_path or not _is_vite_dev_command(command) or "--config" in command:
        return configured
    return f"{configured} --config {shlex.quote(vite_config_path)}"


def _is_vite_dev_command(command: str) -> bool:
    parts = shlex.split(command)
    if not parts:
        return False
    return parts[:3] == ["npm", "run", "dev"] or parts[0].endswith("vite") or parts[0] == "vite"


def _write_vite_allowed_hosts_config(sandbox: Any, files: list[ApplicationPreviewFile], allowed_hosts: list[str]) -> str | None:
    if not allowed_hosts or not _has_vite_dependency(files):
        return None
    hosts = ", ".join(repr(host) for host in allowed_hosts)
    uses_svelte = _has_svelte_vite_plugin_dependency(files)
    imports = "import { defineConfig } from 'vite';\n"
    plugin_entries = ["openmatesStaticPreview()"]
    if uses_svelte:
        imports += "import { svelte } from '@sveltejs/vite-plugin-svelte';\n"
        plugin_entries.insert(0, "svelte()")
    plugins = f"  plugins: [{', '.join(plugin_entries)}],\n"
    sandbox.files.write_files([
        {
            "path": VITE_OPENMATES_CONFIG_PATH,
            "data": (
                f"{imports}\n"
                "function openmatesStaticPreview() {\n"
                "  return {\n"
                "    name: 'openmates-static-preview',\n"
                "    transformIndexHtml: {\n"
                "      order: 'post',\n"
                "      handler(html) {\n"
                "        return html.replace(/<script\\b[^>]*\\bsrc=[\"']\\/@vite\\/client[\"'][^>]*><\\/script>\\s*/g, '');\n"
                "      },\n"
                "    },\n"
                "  };\n"
                "}\n\n"
                "export default defineConfig({\n"
                f"{plugins}"
                "  server: {\n"
                f"    allowedHosts: [{hosts}],\n"
                "    hmr: false,\n"
                "  },\n"
                "});\n"
            ),
        }
    ])
    return VITE_OPENMATES_CONFIG_PATH


def _has_vite_dependency(files: list[ApplicationPreviewFile]) -> bool:
    for file in files:
        if file.path.rsplit("/", 1)[-1] == "package.json" and "vite" in file.content:
            return True
    return False


def _has_svelte_vite_plugin_dependency(files: list[ApplicationPreviewFile]) -> bool:
    for file in files:
        if file.path.rsplit("/", 1)[-1] == "package.json" and "@sveltejs/vite-plugin-svelte" in file.content:
            return True
    return False


def _has_existing_vite_config(files: list[ApplicationPreviewFile]) -> bool:
    return any(file.path.rsplit("/", 1)[-1] in VITE_CONFIG_FILENAMES for file in files)


def _sandbox_screenshot_url(sandbox: Any) -> str | None:
    value = getattr(sandbox, "latest_screenshot_url", None) or getattr(sandbox, "screenshot_url", None)
    return str(value) if value else None


def _sandbox_screenshot_bytes(sandbox: Any, port: int) -> bytes:
    hook_bytes = _sandbox_hook_screenshot_bytes(sandbox)
    if hook_bytes is not None:
        if _is_png(hook_bytes):
            return hook_bytes
        logger.warning("E2B screenshot hook returned invalid PNG; using browser capture")

    install_command = (
        f"mkdir -p {shlex.quote(APPLICATION_CAPTURE_DIRECTORY)} && "
        f"cd {shlex.quote(APPLICATION_CAPTURE_DIRECTORY)} && "
        "if ! node -e \"const fs = require('fs'); const { chromium } = require('playwright'); "
        "process.exit(fs.existsSync(chromium.executablePath()) ? 0 : 1)\" >/dev/null 2>&1; then\n"
        f"{PLAYWRIGHT_INSTALL_COMMAND}\n"
        "fi"
    )
    install = sandbox.commands.run(
        f"bash -lc {shlex.quote(install_command)}",
        timeout=APPLICATION_CAPTURE_INSTALL_TIMEOUT_SECONDS,
    )
    if getattr(install, "exit_code", 0) not in (0, None):
        detail = str(getattr(install, "stderr", "") or "browser installation failed").strip()[-500:]
        raise RuntimeError(f"Application screenshot browser install failed: {detail}")

    capture_command = (
        f"cd {shlex.quote(APPLICATION_CAPTURE_DIRECTORY)} && "
        f"{_application_screenshot_command(port)}"
    )
    result = sandbox.commands.run(
        f"bash -lc {shlex.quote(capture_command)}",
        timeout=APPLICATION_CAPTURE_TIMEOUT_SECONDS,
    )
    stdout = str(getattr(result, "stdout", "") or "").strip()
    if getattr(result, "exit_code", 0) not in (0, None) or not stdout:
        detail = str(getattr(result, "stderr", "") or "empty screenshot output").strip()[-500:]
        raise RuntimeError(f"Application screenshot capture failed: {detail}")
    try:
        screenshot_bytes = base64.b64decode(stdout, validate=True)
    except ValueError as exc:
        raise RuntimeError("Application screenshot capture returned invalid base64") from exc
    if not _is_png(screenshot_bytes):
        raise RuntimeError("Application screenshot capture returned invalid PNG")
    return screenshot_bytes


def _application_screenshot_command(port: int) -> str:
    if not isinstance(port, int) or port < 1024 or port > 65_535:
        raise ApplicationPreviewPlanningError("Application screenshot port is invalid")
    return f"""timeout {APPLICATION_CAPTURE_BROWSER_TIMEOUT_SECONDS}s node - <<'NODE'
const {{ chromium }} = require('playwright');
(async () => {{
  const browser = await chromium.launch({{
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--disable-background-networking',
      '--no-zygote',
      '--single-process',
      '--js-flags=--jitless',
    ],
  }});
  try {{
    const page = await browser.newPage({{ viewport: {{ width: 1440, height: 900 }}, deviceScaleFactor: 1 }});
    await page.goto('http://127.0.0.1:{port}/', {{ waitUntil: 'load', timeout: 60000 }});
    try {{ await page.waitForLoadState('networkidle', {{ timeout: 5000 }}); }} catch (_) {{}}
    try {{ await page.evaluate(() => document.fonts && document.fonts.ready); }} catch (_) {{}}
    await page.waitForTimeout(500);
    const png = await page.screenshot({{ type: 'png', fullPage: true }});
    process.stdout.write(png.toString('base64'));
  }} finally {{
    await browser.close();
  }}
}})().catch((error) => {{
  console.error(error && error.stack ? error.stack : String(error));
  process.exit(1);
}});
NODE"""


def _is_png(value: bytes) -> bool:
    return len(value) > len(PNG_SIGNATURE) and value.startswith(PNG_SIGNATURE)


def _sandbox_hook_screenshot_bytes(sandbox: Any) -> bytes | None:
    screenshot = getattr(sandbox, "take_screenshot", None)
    if not callable(screenshot):
        return None

    try:
        value = screenshot(format="bytes")
    except TypeError:
        try:
            value = screenshot()
        except Exception as exc:  # pragma: no cover - depends on E2B runtime capabilities.
            logger.warning("E2B screenshot capture failed: %s", exc, exc_info=True)
            return None
    except Exception as exc:  # pragma: no cover - depends on E2B runtime capabilities.
        logger.warning("E2B screenshot capture failed: %s", exc, exc_info=True)
        return None

    return _coerce_screenshot_bytes(value)


def _coerce_screenshot_bytes(value: Any) -> bytes | None:
    if isinstance(value, bytes):
        return value
    if isinstance(value, bytearray):
        return bytes(value)
    for attr in ("bytes", "data", "content"):
        nested = getattr(value, attr, None)
        if isinstance(nested, bytes):
            return nested
        if isinstance(nested, bytearray):
            return bytes(nested)
    if isinstance(value, str):
        try:
            return base64.b64decode(value, validate=True)
        except ValueError:
            return None
    return None
