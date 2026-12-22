# backend/apps/code/skills/run_code_skill.py
#
# Assistant skill for Code Run.
# The skill reuses the existing /v1/code/run collection/start path so assistant,
# web, REST, and SDK surfaces share validation, E2B execution, billing, and
# status semantics instead of creating a second sandbox entrypoint.

from __future__ import annotations

import asyncio
import base64
import hashlib
import inspect
import json
import logging
import random
import re
import time
import uuid
from pathlib import PurePosixPath
from types import SimpleNamespace
from typing import Any, Literal

from pydantic import BaseModel, Field

from backend.apps.base_skill import BaseSkill
from backend.apps.code.cloud_command import (
    MAX_CLOUD_COMMANDS_PER_TURN,
    cloud_command_limits,
    command_budget_key,
    command_display,
    file_command_refusal,
)
from backend.apps.code.skills.dependency_install import with_dependency_install
from backend.apps.code.test_run_target import resolve_test_run_target
from backend.shared.python_utils.chat_recovery_context import SkillRequestRejected
from backend.shared.python_schemas.code_test_run import TestRunSpec

logger = logging.getLogger(__name__)


CODE_RUN_ASSISTANT_AUTH_TTL_SECONDS = 60 * 60
CODE_RUN_ASSISTANT_MAX_UNPROMPTED_RERUNS = 2
CODE_RUN_ASSISTANT_MAX_AUTO_RUNS = 1 + CODE_RUN_ASSISTANT_MAX_UNPROMPTED_RERUNS
CODE_RUN_ASSISTANT_MAX_TEST_RUNS_PER_TURN = 10
CODE_RUN_ASSISTANT_MAX_FILES = 50
CODE_RUN_ASSISTANT_MAX_FILE_CHARS = 1_000_000
CODE_RUN_ASSISTANT_MAX_TOTAL_CHARS = 10_000_000
CODE_RUN_PYTHON_PACKAGE_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*(?:\[[A-Za-z0-9_,.-]+\])?(?:(?:==|~=|!=|<=|>=|<|>)[A-Za-z0-9.*+!_-]+)?$")
CODE_RUN_NPM_PACKAGE_NAME_PATTERN = re.compile(r"^(?:@[a-z0-9][a-z0-9._-]*/[a-z0-9][a-z0-9._-]*|[a-z0-9][a-z0-9._-]*)$")
CODE_RUN_NPM_VERSION_PATTERN = re.compile(r"^[A-Za-z0-9.*^~<>=| &!_-]+$")
CODE_RUN_PACKAGE_JSON_DEPENDENCY_SECTIONS = ("dependencies", "devDependencies")
CODE_RUN_PACKAGE_JSON_UNSUPPORTED_DEPENDENCY_SECTIONS = ("optionalDependencies", "peerDependencies", "bundleDependencies", "bundledDependencies")
CODE_RUN_UNSAFE_DEPENDENCY_PREFIXES = ("http:", "https:", "git:", "git+", "file:", "link:", "workspace:", "npm:")
CODE_RUN_SECRET_PATTERNS = [
    re.compile(r"sk-[A-Za-z0-9_-]{20,}"),
    re.compile(r"gh[oprsu]_[A-Za-z0-9_]{20,}"),
    re.compile(r"AKIA[0-9A-Z]{16}"),
    re.compile(
        r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?-----END [A-Z ]*PRIVATE KEY-----",
        re.DOTALL,
    ),
]


class CodeRunInlineValidationError(ValueError):
    """Validation error for assistant-supplied inline Code Run files."""


class RunCodeInlineFile(BaseModel):
    path: str = Field(description="Relative file path to create and run, such as main.py.")
    code: str = Field(description="UTF-8 source code for this assistant-created file.")
    language: str = Field(default="", description="Programming language for display and execution hints.")
    mime_type: str = Field(default="text/plain", description="MIME type for this text file.")
    is_target: bool = Field(default=False, description="Whether this file is the entrypoint.")


class RunCodeRequest(BaseModel):
    target: Literal["e2b", "remote_source"] = Field(
        default="e2b", description="Run in E2B or in an explicitly authorized remote Project source."
    )
    chat_id: str | None = Field(default=None, description="Chat ID containing the code embeds to run.")
    target_embed_id: str | None = Field(default=None, description="Existing code embed ID to execute as the entrypoint.")
    entry_path: str | None = Field(default=None, description="Entrypoint path when files are supplied inline.")
    files: list[RunCodeInlineFile] = Field(default_factory=list, description="Assistant-created code files to create as embeds and run.")
    enable_internet: bool = Field(default=True, description="Allow outbound internet access from the E2B sandbox.")
    selected_embed_ids: list[str] | None = Field(default=None, description="Optional related embed IDs to include in the run.")
    dependency_installs: list[dict[str, Any]] = Field(default_factory=list, description="Selected package installs for this run.")
    project_id: str | None = Field(default=None, description="Active Project id for remote_source execution.")
    source_id: str | None = Field(default=None, description="Attached remote Project source id.")
    argv: list[str] = Field(default_factory=list, description="Exact argument vector for remote_source execution.")
    cwd: str = Field(default=".", description="Project-relative working directory for remote_source execution.")
    wait_for_completion: bool = Field(default=True, description="Wait for the tracked remote job when practical.")
    background: bool = Field(default=False, description="Run as a finite tracked background job.")
    timeout_seconds: int = Field(default=600, ge=1, le=86_400, description="Finite remote execution deadline.")
    source_access: Literal["read_only", "read_write"] = Field(default="read_only")
    read_only_analysis: bool = Field(default=False, description="Use a confined read-only cloud Project view.")
    writable_profiles: list[str] = Field(default_factory=list)
    network_profile: str | None = None
    credential_profiles: list[str] = Field(default_factory=list)
    test_run: TestRunSpec | None = Field(
        default=None,
        description="Test-run mode: run a Project's tests (unit, browser or cli) and return a structured, recorded result.",
    )
    ready_url: str | None = Field(
        default=None,
        description="Background cloud command only: localhost URL that answers once the dev server is ready.",
    )
    # Set by the pipeline when it injected the client's Project snapshot as files.
    project_snapshot: bool = Field(default=False, exclude=True)
    # Set by the pipeline when the command runs in the chat's hosted Project sandbox: no snapshot is sent.
    project_sandbox: bool = Field(default=False, exclude=True)


class RunCodeResponse(BaseModel):
    execution_id: str | None = None
    task_id: str | None = None
    embed_id: str | None = None
    target_embed_id: str | None = None
    created_embed_ids: list[str] = Field(default_factory=list)
    status: str = "processing"
    target_filename: str | None = None
    files: list[str] = Field(default_factory=list)
    credits_per_minute: int | None = None
    stream_path: str | None = None
    status_path: str | None = None
    error: str | None = None
    # A same-turn repeat of a command that already succeeded (cloud_command_repeat).
    note: str | None = None
    previous_result: dict[str, Any] | None = None


def assistant_code_run_authorization_key(chat_id: str, message_id: str, target_embed_id: str) -> str:
    return f"code_run_assistant_authorized:{chat_id}:{message_id}:{target_embed_id}"


def assistant_code_run_attempt_key(chat_id: str, message_id: str, target_embed_id: str) -> str:
    return f"code_run_assistant_attempts:{chat_id}:{message_id}:{target_embed_id}"


def assistant_code_run_inline_attempt_key(chat_id: str, message_id: str, target_path: str) -> str:
    return f"code_run_assistant_inline_attempts:{chat_id}:{message_id}:{target_path}"


def assistant_test_run_budget_key(chat_id: str, message_id: str) -> str:
    return f"code_run_assistant_test_runs:{chat_id}:{message_id}"


async def _maybe_await(value: Any) -> Any:
    if inspect.isawaitable(value):
        return await value
    return value


async def _cache_get(cache_service: Any, key: str) -> Any:
    if cache_service is None:
        return None
    getter = getattr(cache_service, "get", None)
    if callable(getter):
        return await _maybe_await(getter(key))
    client_attr = getattr(cache_service, "client", None)
    client = await _maybe_await(client_attr) if client_attr is not None else None
    if client and hasattr(client, "get"):
        raw = await client.get(key)
        if isinstance(raw, bytes):
            return raw.decode("utf-8")
        return raw
    return None


async def _cache_set(cache_service: Any, key: str, value: Any, ttl: int) -> bool:
    if cache_service is None:
        return False
    setter = getattr(cache_service, "set", None)
    if callable(setter):
        return bool(await _maybe_await(setter(key, value, ttl=ttl)))
    client_attr = getattr(cache_service, "client", None)
    client = await _maybe_await(client_attr) if client_attr is not None else None
    if client and hasattr(client, "set"):
        return bool(await client.set(key, value, ex=ttl))
    return False


async def _increment_cache_counter(cache_service: Any, key: str, ttl: int) -> int:
    client_attr = getattr(cache_service, "client", None) if cache_service is not None else None
    client = await _maybe_await(client_attr) if client_attr is not None else None
    if client and hasattr(client, "incr"):
        count = int(await client.incr(key))
        if count == 1 and hasattr(client, "expire"):
            await client.expire(key, ttl)
        return count
    current = await _cache_get(cache_service, key)
    try:
        count = int(current or 0) + 1
    except (TypeError, ValueError):
        count = 1
    await _cache_set(cache_service, key, count, ttl)
    return count


async def mark_assistant_code_run_authorized(
    cache_service: Any,
    *,
    chat_id: str,
    message_id: str,
    target_embed_id: str,
    action: str,
) -> bool:
    """Mark an assistant-created/edited code embed as runnable without user confirmation."""
    if not chat_id or not message_id or not target_embed_id:
        return False
    return await _cache_set(
        cache_service,
        assistant_code_run_authorization_key(chat_id, message_id, target_embed_id),
        {"action": action, "created_at": int(time.time())},
        CODE_RUN_ASSISTANT_AUTH_TTL_SECONDS,
    )


async def _authorize_assistant_code_run(
    cache_service: Any,
    *,
    chat_id: str,
    message_id: str,
    target_embed_id: str,
) -> tuple[bool, str]:
    marker = await _cache_get(
        cache_service,
        assistant_code_run_authorization_key(chat_id, message_id, target_embed_id),
    )
    if not marker:
        return False, "Code Run can auto-run only code the assistant created or edited in this turn. Ask the user before running unmodified user code."
    attempt_count = await _increment_cache_counter(
        cache_service,
        assistant_code_run_attempt_key(chat_id, message_id, target_embed_id),
        CODE_RUN_ASSISTANT_AUTH_TTL_SECONDS,
    )
    if attempt_count > CODE_RUN_ASSISTANT_MAX_AUTO_RUNS:
        return False, "Code Run already used the initial run and two unprompted reruns for this code. Ask the user before running it again."
    return True, "assistant_current_turn"


async def _authorize_assistant_test_run(
    cache_service: Any,
    *,
    chat_id: str,
    message_id: str,
) -> tuple[bool, str]:
    """Count one automatic E2B test run against the turn's own budget of ten.

    The counter is independent of the tool-call budget and of the per-code rerun limit.
    """
    run_count = await _increment_cache_counter(
        cache_service,
        assistant_test_run_budget_key(chat_id, message_id),
        CODE_RUN_ASSISTANT_AUTH_TTL_SECONDS,
    )
    if run_count > CODE_RUN_ASSISTANT_MAX_TEST_RUNS_PER_TURN:
        return False, (
            f"Code Run already used {CODE_RUN_ASSISTANT_MAX_TEST_RUNS_PER_TURN} automatic test runs "
            "in this turn. Ask the user before running tests again."
        )
    return True, "assistant_test_run_current_turn"


async def _authorize_assistant_inline_code_run(
    cache_service: Any,
    *,
    chat_id: str,
    message_id: str,
    target_path: str,
) -> tuple[bool, str]:
    attempt_count = await _increment_cache_counter(
        cache_service,
        assistant_code_run_inline_attempt_key(chat_id, message_id, target_path),
        CODE_RUN_ASSISTANT_AUTH_TTL_SECONDS,
    )
    if attempt_count > CODE_RUN_ASSISTANT_MAX_AUTO_RUNS:
        return False, "Code Run already used the initial run and two unprompted reruns for this code. Ask the user before running it again."
    return True, "assistant_inline_current_turn"


def create_directus_service(*, cache_service: Any, encryption_service: Any) -> Any:
    from backend.core.api.app.services.directus import DirectusService

    return DirectusService(cache_service=cache_service, encryption_service=encryption_service)


async def create_code_embeds_for_assistant(
    *,
    files: list[dict[str, Any]],
    target_path: str,
    chat_id: str,
    message_id: str,
    user_id: str,
    user_vault_key_id: str,
    cache_service: Any,
    directus_service: Any,
    encryption_service: Any,
) -> tuple[str, list[str]]:
    from backend.core.api.app.services.embed_service import EmbedService

    embed_service = EmbedService(
        cache_service=cache_service,
        directus_service=directus_service,
        encryption_service=encryption_service,
    )
    user_id_hash = hashlib.sha256(user_id.encode()).hexdigest()
    created_embed_ids: list[str] = []
    target_embed_id: str | None = None
    for file in files:
        path = str(file.get("path") or "")
        language = str(file.get("language") or _language_for_path(path))
        embed_data = await embed_service.create_code_embed_placeholder(
            language=language,
            chat_id=chat_id,
            message_id=message_id,
            user_id=user_id,
            user_id_hash=user_id_hash,
            user_vault_key_id=user_vault_key_id,
            filename=path,
            code_content=str(file.get("content") or ""),
            log_prefix="[assistant_code_run] ",
        )
        if not embed_data or not embed_data.get("embed_id"):
            raise RuntimeError("Code Run could not create a chat code embed for assistant-created code.")
        embed_id = str(embed_data["embed_id"])
        updated = await embed_service.update_code_embed_content(
            embed_id=embed_id,
            code_content=str(file.get("content") or ""),
            chat_id=chat_id,
            user_id=user_id,
            user_id_hash=user_id_hash,
            user_vault_key_id=user_vault_key_id,
            status="finished",
            log_prefix="[assistant_code_run] ",
        )
        if not updated:
            raise RuntimeError("Code Run could not finalize the assistant-created code embed.")
        await mark_assistant_code_run_authorized(
            cache_service,
            chat_id=chat_id,
            message_id=message_id,
            target_embed_id=embed_id,
            action="created",
        )
        created_embed_ids.append(embed_id)
        if path == target_path:
            target_embed_id = embed_id
    if not target_embed_id:
        raise RuntimeError("Code Run could not identify the target assistant-created code embed.")
    return target_embed_id, created_embed_ids


async def collect_code_files_for_assistant(**kwargs: Any) -> tuple[list[dict[str, Any]], str]:
    from backend.core.api.app.routes.code_execution import _collect_code_files

    return await _collect_code_files(**kwargs)


# Sandbox creates are limited to one per E2B_CREATE_RATE_WINDOW_SECONDS across the server, so two
# code.run calls of one turn (tests and build side by side) collide; the later one waits its turn.
START_RATE_LIMIT_ATTEMPTS = 6


async def start_code_run_for_assistant(**kwargs: Any) -> Any:
    """Start a Code Run for the assistant; a refusal that started nothing never fails the turn.

    A ``rate_limited`` refusal is retried after the create window. Any refusal left over is raised
    as ``SkillRequestRejected``, which the model receives as an ordinary tool error (dev promo
    run, 30 Nov: a parallel test and build call aborted the reply and left it "Working" forever).
    """
    from backend.core.api.app.routes.code_execution import (
        E2B_CREATE_RATE_WINDOW_SECONDS,
        CodeRunNotStarted,
        start_code_run_execution,
    )

    for attempt in range(START_RATE_LIMIT_ATTEMPTS):
        try:
            return await start_code_run_execution(**kwargs)
        except CodeRunNotStarted as refused:
            if refused.reason != "rate_limited" or attempt == START_RATE_LIMIT_ATTEMPTS - 1:
                raise SkillRequestRejected(refused.detail) from refused
            # Jitter keeps two waiting calls of the same turn from colliding again.
            await asyncio.sleep(E2B_CREATE_RATE_WINDOW_SECONDS + random.uniform(0.05, 0.5))
    raise RuntimeError("unreachable: the last attempt either returns or raises")


def _dependency_installs(items: list[dict[str, Any]]) -> list[Any]:
    if not items:
        return []
    from backend.core.api.app.routes.code_execution import CodeRunDependencyInstall

    return [CodeRunDependencyInstall.model_validate(item) for item in items]


def _coerce_credit_balance(value: Any) -> int | None:
    try:
        credits = int(value)
    except (TypeError, ValueError):
        return None
    return credits if credits >= 0 else None


async def get_assistant_user_credit_balance(cache_service: Any, directus_service: Any, user_id: str) -> int:
    cached_getter = getattr(cache_service, "get_user_by_id", None)
    if callable(cached_getter):
        cached_user = await _maybe_await(cached_getter(user_id))
        if isinstance(cached_user, dict):
            cached_credits = _coerce_credit_balance(cached_user.get("credits"))
            if cached_credits is not None:
                return cached_credits

    profile_getter = getattr(directus_service, "get_user_profile", None)
    if callable(profile_getter):
        profile_result = await _maybe_await(profile_getter(user_id))
        if isinstance(profile_result, tuple) and len(profile_result) >= 2:
            success, profile = profile_result[0], profile_result[1]
            if success and isinstance(profile, dict):
                profile_credits = _coerce_credit_balance(profile.get("credits"))
                if profile_credits is not None:
                    return profile_credits

    raise RuntimeError("Code Run could not verify the current user credit balance.")


def _language_for_path(path: str) -> str:
    suffix = PurePosixPath(path).suffix.lower()
    return {
        ".py": "python",
        ".js": "javascript",
        ".mjs": "javascript",
        ".cjs": "javascript",
        ".ts": "typescript",
        ".sh": "bash",
        ".c": "c",
        ".cc": "cpp",
        ".cpp": "cpp",
        ".cxx": "cpp",
        ".rs": "rust",
        ".go": "go",
    }.get(suffix, "")


def _looks_like_secret(value: str) -> bool:
    return any(pattern.search(value) for pattern in CODE_RUN_SECRET_PATTERNS)


def _validate_inline_code_run_path(raw_path: str) -> str:
    path = raw_path.strip().replace("\\", "/")
    if (
        not path
        or "\x00" in path
        or path.startswith(("/", "~/"))
        or re.match(r"^[A-Za-z]:/", path)
    ):
        raise CodeRunInlineValidationError("Unsafe Code Run path")
    parts = PurePosixPath(path).parts
    if any(part in ("", ".", "..") for part in parts):
        raise CodeRunInlineValidationError("Unsafe Code Run path")
    cleaned = "/".join(parts)
    if not cleaned or cleaned != path:
        raise CodeRunInlineValidationError("Unsafe Code Run path")
    return cleaned


def _validate_python_requirements_manifest(content: str) -> None:
    for raw_line in content.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        requirement = line.split(" #", 1)[0].strip()
        lower = requirement.lower()
        if (
            not requirement
            or requirement.startswith(("-", ".", "/"))
            or "://" in requirement
            or lower.startswith(("git+", "hg+", "svn+", "bzr+"))
            or not CODE_RUN_PYTHON_PACKAGE_PATTERN.match(requirement)
        ):
            raise CodeRunInlineValidationError("requirements.txt contains unsupported dependency entries")


def _is_safe_npm_version(value: str) -> bool:
    version = value.strip()
    lower = version.lower()
    return (
        bool(version)
        and not lower.startswith(CODE_RUN_UNSAFE_DEPENDENCY_PREFIXES)
        and "://" not in lower
        and ".." not in version
        and bool(CODE_RUN_NPM_VERSION_PATTERN.match(version))
    )


def _validate_package_json_manifest(content: str, *, allow_scripts: bool = False) -> None:
    try:
        package_json = json.loads(content)
    except json.JSONDecodeError as exc:
        raise CodeRunInlineValidationError("package.json is not valid JSON") from exc
    if not isinstance(package_json, dict):
        raise CodeRunInlineValidationError("package.json must be an object")
    # Plain Code Run executes one entry file, so npm scripts would be a hidden
    # second entry point. A test run already executes its own declared commands
    # (setup, server, test) in the sandbox, and every hosted app has scripts.
    if package_json.get("scripts") and not allow_scripts:
        raise CodeRunInlineValidationError("package.json scripts are not supported in Code Run")
    for section in CODE_RUN_PACKAGE_JSON_UNSUPPORTED_DEPENDENCY_SECTIONS:
        if package_json.get(section):
            raise CodeRunInlineValidationError(f"package.json {section} are not supported in Code Run")
    for section in CODE_RUN_PACKAGE_JSON_DEPENDENCY_SECTIONS:
        dependencies = package_json.get(section)
        if dependencies is None:
            continue
        if not isinstance(dependencies, dict):
            raise CodeRunInlineValidationError(f"package.json {section} must be an object")
        for package_name, package_version in dependencies.items():
            if not isinstance(package_name, str) or not CODE_RUN_NPM_PACKAGE_NAME_PATTERN.match(package_name):
                raise CodeRunInlineValidationError("package.json contains unsupported package names")
            if not isinstance(package_version, str) or not _is_safe_npm_version(package_version):
                raise CodeRunInlineValidationError("package.json contains unsupported dependency versions")


def _validate_dependency_manifest(path: str, content: str, *, allow_scripts: bool = False) -> None:
    filename = path.rsplit("/", 1)[-1]
    if filename == "requirements.txt":
        _validate_python_requirements_manifest(content)
    elif filename == "package.json":
        _validate_package_json_manifest(content, allow_scripts=allow_scripts)


def collect_inline_code_files_for_assistant(request: RunCodeRequest) -> tuple[list[dict[str, Any]], str]:
    if not request.files:
        raise CodeRunInlineValidationError("Direct Code Run requires at least one file")
    if len(request.files) > CODE_RUN_ASSISTANT_MAX_FILES:
        raise CodeRunInlineValidationError("Code Run file bundle contains too many files")

    used_paths: set[str] = set()
    files: list[dict[str, Any]] = []
    total_chars = 0
    entry_path = _validate_inline_code_run_path(request.entry_path or "") if request.entry_path else None

    for file in request.files:
        path = _validate_inline_code_run_path(file.path)
        if path in used_paths:
            raise CodeRunInlineValidationError("Duplicate Code Run file path")
        used_paths.add(path)
        content = file.code
        if len(content) > CODE_RUN_ASSISTANT_MAX_FILE_CHARS:
            raise CodeRunInlineValidationError("One Code Run file is too large")
        total_chars += len(content)
        if total_chars > CODE_RUN_ASSISTANT_MAX_TOTAL_CHARS:
            raise CodeRunInlineValidationError("Code Run file bundle is too large")
        if _looks_like_secret(content):
            raise CodeRunInlineValidationError(f"Code Run file {path} appears to contain a secret")
        _validate_dependency_manifest(path, content, allow_scripts=request.test_run is not None)
        content_bytes = content.encode("utf-8")
        files.append({
            "path": path,
            "content_base64": base64.b64encode(content_bytes).decode("ascii"),
            "content": content,
            "language": file.language or _language_for_path(path),
            "is_target": file.is_target,
            "mime_type": file.mime_type,
        })

    target_path = entry_path or next((file["path"] for file in files if file.get("is_target")), None)
    if not target_path:
        target_path = files[0]["path"]
        files[0]["is_target"] = True
    target_path = _validate_inline_code_run_path(target_path)
    if target_path not in used_paths:
        raise CodeRunInlineValidationError("Code Run entry file is not included in uploaded files")
    for file in files:
        file["is_target"] = file["path"] == target_path
    return files, target_path




class RunCodeSkill(BaseSkill):
    """Run assistant-created or explicitly confirmed code in an E2B sandbox."""

    async def execute(self, request: RunCodeRequest, **kwargs: Any) -> RunCodeResponse:
        context_chat_id = kwargs.get("chat_id") or self._current_chat_id
        if request.chat_id and context_chat_id and str(request.chat_id) != str(context_chat_id):
            return RunCodeResponse(status="error", error="Code Run chat_id does not match the current chat context.")
        chat_id = context_chat_id or request.chat_id
        message_id = kwargs.get("message_id") or self._current_message_id
        user_id = kwargs.get("user_id")
        user_vault_key_id = kwargs.get("user_vault_key_id")
        cache_service = kwargs.get("cache_service")
        encryption_service = kwargs.get("encryption_service")
        if not chat_id or not message_id or not user_id or not user_vault_key_id or cache_service is None or encryption_service is None:
            return RunCodeResponse(status="error", error="Code Run requires chat, message, user, cache, and encryption context.")

        if request.target != "remote_source":
            # Defence in depth: the assistant pipeline already paused for consent; nothing may
            # reach E2B (embeds, uploads, runs) without the account's allowed decision.
            from backend.core.api.app.services import e2b_upload_consent

            consent_state = await e2b_upload_consent.get_decision(str(user_id))
            if consent_state["decision"] == "declined":
                from backend.apps.ai.processing.e2b_upload_consent_request import DECLINED_INSTRUCTION

                return RunCodeResponse(status="e2b_consent_declined", error=DECLINED_INSTRUCTION)
            if consent_state["decision"] != "allowed":
                return RunCodeResponse(
                    status="e2b_consent_required",
                    error="The user has not yet decided whether files may be sent to E2B; nothing was uploaded.",
                )

        if request.read_only_analysis and not (
            request.target == "e2b" and request.project_sandbox and request.argv
            and request.argv[0] in {"rg", "jq", "python3", "python", "node"}
            and request.source_access == "read_only"
            and not (request.test_run or request.files or request.background or request.ready_url
                     or request.target_embed_id or request.entry_path or request.selected_embed_ids or request.dependency_installs
                     or request.writable_profiles or request.credential_profiles or request.network_profile)
        ):
            return RunCodeResponse(status="error", error=(
                "Read-only analysis needs a focused cloud Project and a foreground rg, jq, or short script command. "
                "Choose a Project-relative folder or use the Project file tools."
            ))
        if request.argv and request.test_run is None:
            refusal = file_command_refusal(request.argv)
            if refusal:
                return RunCodeResponse(status="error", error=refusal)
            if request.target == "e2b":
                return await self._execute_cloud_command(
                    request, chat_id=str(chat_id), message_id=str(message_id), user_id=str(user_id),
                    user_vault_key_id=str(user_vault_key_id), cache_service=cache_service,
                    encryption_service=encryption_service, kwargs=kwargs,
                )

        if request.test_run is not None:
            request, rejection = await self._prepare_test_run(
                request, chat_id=str(chat_id), user_id=str(user_id),
                cache_service=cache_service, encryption_service=encryption_service,
            )
            if rejection is not None:
                return rejection
            if request.target == "e2b":
                authorized, reason = await _authorize_assistant_test_run(
                    cache_service, chat_id=str(chat_id), message_id=str(message_id),
                )
                if not authorized:
                    return RunCodeResponse(status="requires_confirmation", error=reason)

        if request.target == "remote_source":
            return await self._execute_remote(
                request,
                chat_id=str(chat_id),
                message_id=str(message_id),
                user_id=str(user_id),
                user_vault_key_id=str(user_vault_key_id),
                cache_service=cache_service,
                encryption_service=encryption_service,
                secrets_manager=kwargs.get("secrets_manager"),
            )

        created_embed_ids: list[str] = []
        target_embed_id = request.target_embed_id
        if request.files:
            try:
                files, target_path = collect_inline_code_files_for_assistant(request)
            except CodeRunInlineValidationError as exc:
                return RunCodeResponse(status="error", error=str(exc))
            # Test runs are limited by their own per-turn budget above, not by the per-code rerun limit.
            authorized, reason = (True, "assistant_test_run_current_turn") if request.test_run is not None else await _authorize_assistant_inline_code_run(
                cache_service,
                chat_id=str(chat_id),
                message_id=str(message_id),
                target_path=target_path,
            )
            if not authorized:
                return RunCodeResponse(status="requires_confirmation", error=reason)
        else:
            if not target_embed_id:
                return RunCodeResponse(
                    status="error",
                    error="Code Run requires either target_embed_id for an existing code embed or files for assistant-created code.",
                )
            authorized, reason = await _authorize_assistant_code_run(
                cache_service,
                chat_id=str(chat_id),
                message_id=str(message_id),
                target_embed_id=target_embed_id,
            )
            if not authorized:
                return RunCodeResponse(status="requires_confirmation", error=reason)

        directus_service = create_directus_service(cache_service=cache_service, encryption_service=encryption_service)
        try:
            credits = await get_assistant_user_credit_balance(cache_service, directus_service, str(user_id))
        except RuntimeError as exc:
            return RunCodeResponse(status="error", error=str(exc))
        current_user = SimpleNamespace(
            id=str(user_id),
            username="assistant-code-run-user",
            vault_key_id=str(user_vault_key_id),
            credits=credits,
        )

        # Test runs execute the Project snapshot; it must not be duplicated as chat code embeds.
        # The test_result embed records the paths (and revisions) instead.
        if request.files and request.test_run is None:
            target_embed_id, created_embed_ids = await create_code_embeds_for_assistant(
                files=files,
                target_path=target_path,
                chat_id=str(chat_id),
                message_id=str(message_id),
                user_id=str(user_id),
                user_vault_key_id=str(user_vault_key_id),
                cache_service=cache_service,
                directus_service=directus_service,
                encryption_service=encryption_service,
            )
        elif not request.files:
            files, target_path = await collect_code_files_for_assistant(
                chat_id=str(chat_id),
                target_embed_id=target_embed_id,
                client_files=[],
                client_attachments=[],
                selected_embed_ids=request.selected_embed_ids,
                current_user=current_user,
                cache_service=cache_service,
                directus_service=directus_service,
                encryption_service=encryption_service,
            )
        test_parent_embed_id = (kwargs.get("placeholder_embed_ids") or [None])[0] if request.test_run else None
        if test_parent_embed_id:
            from backend.apps.code.tasks.command_parent_embed import (
                publish_running_command_parent, test_run_parent_payload,
            )

            running = test_run_parent_payload({
                "test_run": request.test_run.model_dump(), "parent_embed_id": test_parent_embed_id,
                "chat_id": str(chat_id), "message_id": str(message_id), "user_id": str(user_id),
                "user_id_hash": hashlib.sha256(str(user_id).encode()).hexdigest(),
            })
            try:
                # The test command on the "Run" card while it runs; the worker closes the card.
                if running:
                    await publish_running_command_parent(running, cache_service)
            except (RuntimeError, ValueError) as card_exc:
                logger.error("Test run card %s not published while running: %s", test_parent_embed_id, card_exc, exc_info=True)
        inline_parent_embed_id = (kwargs.get("placeholder_embed_ids") or [None])[0] if request.test_run is None else None
        if inline_parent_embed_id:
            from backend.apps.code.tasks.command_parent_embed import (
                inline_run_parent_payload, publish_running_command_parent,
            )

            running = inline_run_parent_payload({
                "parent_embed_id": inline_parent_embed_id, "target_path": target_path,
                "target_embed_id": target_embed_id, "chat_id": str(chat_id), "message_id": str(message_id),
                "user_id": str(user_id), "user_id_hash": hashlib.sha256(str(user_id).encode()).hexdigest(),
            })
            try:
                # The file it runs on the "Run" card while it runs; the worker closes the card.
                if running:
                    await publish_running_command_parent(running, cache_service)
            except (RuntimeError, ValueError) as card_exc:
                logger.error("Run card %s not published while running: %s", inline_parent_embed_id, card_exc, exc_info=True)
        execution = await start_code_run_for_assistant(
            current_user=current_user,
            cache_service=cache_service,
            files=files,
            target_path=target_path,
            enable_internet=request.enable_internet,
            chat_id=str(chat_id),
            target_embed_id=target_embed_id,
            message_id=str(message_id),
            dependency_installs=_dependency_installs(request.dependency_installs),
            api_key_hash=kwargs.get("api_key_hash"),
            device_hash=kwargs.get("device_hash"),
            assistant_async_task=True,
            same_turn_batch_id=kwargs.get("same_turn_batch_id"),
            **({"test_run": request.test_run.model_dump(), "parent_embed_id": test_parent_embed_id}
               if request.test_run is not None
               else {"parent_embed_id": (kwargs.get("placeholder_embed_ids") or [None])[0]}),
        )
        return RunCodeResponse(
            execution_id=execution.execution_id,
            task_id=execution.execution_id,
            embed_id=target_embed_id,
            target_embed_id=target_embed_id,
            created_embed_ids=created_embed_ids,
            status="processing",
            target_filename=execution.target_filename,
            files=list(execution.files),
            credits_per_minute=execution.credits_per_minute,
            stream_path=f"/v1/code/run/{execution.execution_id}/stream",
            status_path=f"/v1/code/run/{execution.execution_id}",
        )

    async def _execute_cloud_command(
        self,
        request: RunCodeRequest,
        *,
        chat_id: str,
        message_id: str,
        user_id: str,
        user_vault_key_id: str,
        cache_service: Any,
        encryption_service: Any,
        kwargs: dict[str, Any],
    ) -> RunCodeResponse:
        """Run one argv in the focused cloud Project's E2B workspace (code-run.cloud.commands)."""
        from backend.core.api.app.services.project_write_authorization_service import (
            ProjectWriteAuthorizationService,
        )

        timeout_seconds, limit_error = cloud_command_limits(
            background=request.background, timeout_seconds=request.timeout_seconds, ready_url=request.ready_url,
        )
        if request.read_only_analysis:
            timeout_seconds, limit_error = min(request.timeout_seconds, 10), None
        if limit_error:
            return RunCodeResponse(status="error", error=limit_error)
        if not request.project_snapshot:
            return RunCodeResponse(
                status="error",
                error="Cloud commands need an active cloud Project focus; its file snapshot is attached automatically.",
            )
        directus_service = create_directus_service(cache_service=cache_service, encryption_service=encryption_service)
        focus = await ProjectWriteAuthorizationService(directus_service, cache_service).get_active_focus(
            user_id=user_id, chat_id=chat_id,
        )
        project_id = str((focus or {}).get("project_id") or "")
        if not project_id:
            return RunCodeResponse(status="error", error="Cloud commands need an active cloud Project focus.")
        from backend.apps.code import cloud_command_repeat

        fingerprint = cloud_command_repeat.command_fingerprint(
            list(request.argv), request.cwd, [(file.path, file.code) for file in request.files],
            read_only_analysis=request.read_only_analysis,
        )
        previous = await cloud_command_repeat.previous_success(
            cache_service, chat_id=chat_id, message_id=message_id, fingerprint=fingerprint,
        )
        if previous is not None:
            return RunCodeResponse(
                status="already_succeeded", note=cloud_command_repeat.repeat_note(previous),
                previous_result=previous,
            )
        count = await _increment_cache_counter(
            cache_service, command_budget_key(chat_id, message_id), CODE_RUN_ASSISTANT_AUTH_TTL_SECONDS,
        )
        if count > MAX_CLOUD_COMMANDS_PER_TURN:
            return RunCodeResponse(status="requires_confirmation", error=(
                f"This turn already ran {MAX_CLOUD_COMMANDS_PER_TURN} cloud commands. Ask the user before running more."
            ))
        files: list[dict[str, Any]] = []
        total_chars = 0
        for file in request.files:
            try:
                path = _validate_inline_code_run_path(file.path)
            except CodeRunInlineValidationError as exc:
                return RunCodeResponse(status="error", error=str(exc))
            total_chars += len(file.code)
            if total_chars > CODE_RUN_ASSISTANT_MAX_TOTAL_CHARS:
                return RunCodeResponse(status="error", error="The Project snapshot is too large for a cloud command.")
            if _looks_like_secret(file.code):
                return RunCodeResponse(status="error", error=f"Project file {path} appears to contain a secret; it is not sent to the sandbox.")
            files.append({"path": path, "content": file.code, "language": file.language or _language_for_path(path)})
        try:
            credits = await get_assistant_user_credit_balance(cache_service, directus_service, user_id)
        except RuntimeError as exc:
            return RunCodeResponse(status="error", error=str(exc))
        current_user = SimpleNamespace(
            id=user_id, username="assistant-code-run-user", vault_key_id=user_vault_key_id, credits=credits,
        )
        card_path = "terminal.sh"
        target_embed_id, created_embed_ids = await create_code_embeds_for_assistant(
            files=[{"path": card_path, "content": command_display(request.argv, request.cwd), "language": "bash"}],
            target_path=card_path, chat_id=chat_id, message_id=message_id, user_id=user_id,
            user_vault_key_id=user_vault_key_id, cache_service=cache_service,
            directus_service=directus_service, encryption_service=encryption_service,
        )
        parent_embed_id = (kwargs.get("placeholder_embed_ids") or [None])[0]
        from backend.apps.code.tasks.command_parent_embed import publish_running_command_parent

        try:
            # Before the worker starts, so a fast run's finished card is never overwritten.
            await publish_running_command_parent({
                "command_run": {"argv": list(request.argv), "cwd": request.cwd, "parent_embed_id": parent_embed_id},
                "target_embed_id": target_embed_id, "chat_id": chat_id, "message_id": message_id,
                "user_id": user_id, "user_id_hash": hashlib.sha256(user_id.encode()).hexdigest(),
            }, cache_service)
        except (RuntimeError, ValueError) as card_exc:
            logger.error("Cloud command card for %s not published while running: %s", target_embed_id, card_exc, exc_info=True)
        execution = await start_code_run_for_assistant(
            current_user=current_user, cache_service=cache_service, files=files, target_path=card_path,
            enable_internet=not request.read_only_analysis, chat_id=chat_id, target_embed_id=target_embed_id, message_id=message_id,
            dependency_installs=[], api_key_hash=kwargs.get("api_key_hash"), device_hash=kwargs.get("device_hash"),
            assistant_async_task=True, same_turn_batch_id=kwargs.get("same_turn_batch_id"),
            command_run={
                "argv": list(request.argv), "cwd": request.cwd, "timeout_seconds": timeout_seconds,
                "background": request.background, "ready_url": request.ready_url, "project_id": project_id,
                "read_only_analysis": request.read_only_analysis,
                "repeat_fingerprint": fingerprint,
                "parent_embed_id": (kwargs.get("placeholder_embed_ids") or [None])[0],
                "focus_id_hash": (focus or {}).get("focus_id_hash"),
                **({"project_sandbox": True, "team_id": (focus or {}).get("team_id")}
                   if request.project_sandbox else {}),
            },
        )
        return RunCodeResponse(
            execution_id=execution.execution_id, task_id=execution.execution_id, embed_id=target_embed_id,
            target_embed_id=target_embed_id, created_embed_ids=created_embed_ids, status="processing",
            target_filename=execution.target_filename, files=list(execution.files),
            credits_per_minute=execution.credits_per_minute,
            stream_path=f"/v1/code/run/{execution.execution_id}/stream",
            status_path=f"/v1/code/run/{execution.execution_id}",
        )

    async def _prepare_test_run(
        self,
        request: RunCodeRequest,
        *,
        chat_id: str,
        user_id: str,
        cache_service: Any,
        encryption_service: Any,
    ) -> tuple[RunCodeRequest, RunCodeResponse | None]:
        """Resolve the target and map a test run onto the E2B or remote path."""
        from backend.core.api.app.services.project_write_authorization_service import (
            ProjectWriteAuthorizationService,
        )

        spec = request.test_run
        assert spec is not None
        # Ids the model gave on the request itself still count; the remote path authorizes them.
        spec = spec.model_copy(update={
            "project_id": spec.project_id or request.project_id,
            "source_id": spec.source_id or request.source_id,
        })
        directus_service = create_directus_service(cache_service=cache_service, encryption_service=encryption_service)
        focus = await ProjectWriteAuthorizationService(directus_service, cache_service).get_active_focus(
            user_id=user_id, chat_id=chat_id,
        )
        target, project_id, source_id = await resolve_test_run_target(
            spec, directus_service=directus_service, focus=focus, user_id=user_id,
        )
        resolved = spec.model_copy(update={"target": target, "project_id": project_id, "source_id": source_id})
        if target == "remote_source":
            if resolved.setup_commands or resolved.server is not None:
                return request, RunCodeResponse(
                    status="error",
                    error="Remote test runs accept only test_command until multi-command remote runs ship; use target e2b for setup or server steps.",
                )
            command = resolved.test_command
            return request.model_copy(update={
                "target": "remote_source", "test_run": resolved, "project_id": project_id,
                "source_id": source_id, "argv": command.argv, "cwd": command.cwd,
                "timeout_seconds": command.timeout_seconds,
            }), None
        if not request.files:
            return request, RunCodeResponse(status="error", error="E2B test runs require the Project snapshot as files.")
        # A fresh sandbox has no node_modules; add the install the model often omits.
        resolved = with_dependency_install(resolved, (file.path for file in request.files))
        return request.model_copy(update={"target": "e2b", "test_run": resolved, "enable_internet": resolved.enable_internet}), None

    async def _execute_remote(
        self,
        request: RunCodeRequest,
        *,
        chat_id: str,
        message_id: str,
        user_id: str,
        user_vault_key_id: str,
        cache_service: Any,
        encryption_service: Any,
        secrets_manager: Any,
    ) -> RunCodeResponse:
        """Create a review episode; command execution remains entirely client-side."""
        del user_vault_key_id
        from backend.core.api.app.schemas.remote_command_schemas import RemoteCommandPolicy
        from backend.core.api.app.services.project_write_authorization_service import (
            ProjectWriteAuthorizationService,
        )
        from backend.core.api.app.services.project_remote_access_service import (
            ProjectRemoteAccessError,
            ProjectRemoteAccessService,
        )
        from backend.core.api.app.services.remote_command_service import (
            RemoteCommandError,
            RemoteCommandService,
            explain_remote_command,
        )
        from backend.apps.code.terminal_command_risk import assess_terminal_command_risk

        if not request.project_id or not request.source_id:
            return RunCodeResponse(status="error", error="Remote Code Run requires project_id and source_id.")
        try:
            policy = RemoteCommandPolicy(
                argv=request.argv,
                cwd=request.cwd,
                mode="background" if request.background else "foreground",
                source_access=request.source_access,
                deadline_ms=request.timeout_seconds * 1000,
                writable_profiles=request.writable_profiles,
                network_profile=request.network_profile,
                credential_profiles=request.credential_profiles,
            )
        except ValueError:
            return RunCodeResponse(status="error", error="Remote Code Run request is invalid.")

        directus_service = create_directus_service(
            cache_service=cache_service, encryption_service=encryption_service
        )
        focus = await ProjectWriteAuthorizationService(
            directus_service, cache_service
        ).get_active_focus(user_id=user_id, chat_id=chat_id)
        if not focus or focus.get("project_id") != request.project_id:
            return RunCodeResponse(status="error", error="An active matching Project focus is required.")
        team_id = focus.get("team_id") if isinstance(focus.get("team_id"), str) else None
        source = await directus_service.project.get_source(
            request.project_id, user_id, request.source_id, team_id=team_id
        )
        if (
            not source
            or source.get("status") == "revoked"
            or "run_command" not in set(source.get("capabilities") or [])
        ):
            return RunCodeResponse(status="error", error="The selected Project source cannot run commands.")
        settings = await directus_service.project.get_project_settings(
            request.project_id, user_id, team_id=team_id
        )
        stored_write_mode = settings.get("write_mode") if settings else None
        write_mode = "apply_and_show" if stored_write_mode == "auto_approve_safe_writes" else stored_write_mode
        if request.source_access == "read_write" and write_mode not in {"apply_and_show", "always_ask"}:
            return RunCodeResponse(status="error", error="Project write mode must be explicitly configured.")
        try:
            await ProjectRemoteAccessService(cache_service).get_active_binding(
                user_id,
                request.project_id,
                request.source_id,
                team_id=team_id,
                now=int(time.time()),
            )
        except ProjectRemoteAccessError as exc:
            return RunCodeResponse(status="error", error=exc.code)

        execution_id = str(uuid.uuid4())
        command = policy.model_dump()
        # This can only tighten approval. Exact grants, resource confinement and
        # runtime identity remain deterministic checks on the origin/source.
        risk = await assess_terminal_command_risk(
            policy=policy, secrets_manager=secrets_manager, task_id=execution_id,
        )
        try:
            explanation = await explain_remote_command(
                task_id=execution_id,
                command={
                    "execution_id": execution_id,
                    "project_id": request.project_id,
                    "source_id": request.source_id,
                    "policy": command,
                },
                secrets_manager=secrets_manager,
            )
            await RemoteCommandService(cache_service).create_review(
                user_id=user_id,
                chat_id=chat_id,
                project_id=request.project_id,
                focus_id=str(focus["focus_id"]),
                source_id=request.source_id,
                command=command,
                explanation=explanation,
                continuation_task_id=execution_id,
                message_id=message_id,
                wait_for_completion=request.wait_for_completion,
                one_run_required=risk.requires_one_run_review or (
                    request.source_access == "read_write" and write_mode == "always_ask"
                ),
                team_id=team_id,
                execution_id=execution_id,
            )
        except RemoteCommandError as exc:
            return RunCodeResponse(status="error", error=exc.code)
        return RunCodeResponse(
            execution_id=execution_id,
            task_id=execution_id,
            status="processing",
        )
