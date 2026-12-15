"""Fixed SDK build/conformance lane for the existing isolated GitHub runner.

No backend, account provisioning, arbitrary shell command, release or publication.
Raw build/gate diagnostics remain private; public evidence has closed stage codes.
"""
from __future__ import annotations

import hashlib
from contextlib import contextmanager
import json
import math
import os
import platform
from pathlib import Path
import re
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time
import tomllib

TARGET = "sdk-conformance"
BUDGET = 5400  # 90min from workflow start; leaves 30min of the 120min job for setup/upload.
RESERVE = 2 * 1024**3  # runner artifact/cleanup reserve, not the dev-host capacity floor
MAX_LOG = 32 * 1024**2
LIBRARY_UNIT_MANIFESTS = {"sdk-library-units": "packages/openmates-rust/Cargo.toml",
                          "binding-library-units": "packages/openmates-session-bindings/Cargo.toml"}
# The live TLS check reaches deployed endpoints and the timing probe has its
# own benchmark lane. Every other library test must run as part of this gate.
ISOLATED_UNIT_EXCEPTIONS = {
    "sdk-library-units": frozenset({
        "tls::tests::live_handshake_with_openmates_negotiates_the_hybrid_group",
        "client::direct::pq::tests::timing_probe_seal_open_and_v1",
    }),
}


def valid_ignored_unit_tests(stage: str, count: object, names: object) -> bool:
    allowed = ISOLATED_UNIT_EXCEPTIONS.get(stage, frozenset())
    return (
        type(count) is int and isinstance(names, list) and count == len(names)
        and all(isinstance(name, str) and name in allowed for name in names)
        and len(set(names)) == count
    )


BUILD_STAGES = frozenset({*LIBRARY_UNIT_MANIFESTS, "napi-build", "python-native-build",
                          "python-binding-build", "wasm-build"})
# The exact ordered stages of one passing lane run; receipts must match it.
RECIPE_STAGES = ("rust-toolchain", "wasm-target", "wasm-bindgen-install", "python-environment",
                 "node-dependencies", "python-dependencies", *LIBRARY_UNIT_MANIFESTS, "napi-build",
                 "python-native-build", "python-binding-build", "wasm-build", "sdk-facade-build",
                 "sdk-gate-tooling", "napi-load", "python-load", "real-conformance")
# Locked wasm-bindgen crate version; the CLI must match it byte-for-byte in schema.
BINDGEN_VERSION = "0.2.129"
VECTOR_DIAGNOSTIC_CAPABILITY = "session.chat-change-monitor.v1"
VECTOR_DIAGNOSTIC_PHASES = frozenset({"open", "next", "stage", "durable_save", "commit", "close",
                                     "peer_control", "peer_status", "assertion", "list", "discard",
                                     "durable_read", "peer_start", "storage_setup", "client_setup"})
VECTOR_DIAGNOSTIC_CODES = frozenset({"cancelled", "conflict", "forbidden", "expired", "authentication",
                                    "invalid", "protocol", "offline", "unavailable", "assertion",
                                    "timeout", "peer_protocol", "unclassified", "crypto", "storage_io"})
SAVED_READ_DIAGNOSTIC_CAPABILITY = "session.saved-chat-read.v1"
SAVED_READ_DIAGNOSTIC_PHASES = frozenset({"peer_start", "client_setup", "session_import", "cursor_preflight",
    "cursor_assert", "cache_preload", "bounded_read", "bounded_assert", "exact_read", "exact_assert",
    "cache_verify", "peer_control", "peer_status", "close"})
# Reuse the established closed error vocabulary. This grants no new messages.
SAVED_READ_DIAGNOSTIC_CODES = VECTOR_DIAGNOSTIC_CODES
MESSAGE_WINDOW_DIAGNOSTIC_CAPABILITY = "session.message-window.v1"
# Symbolic source coordinates bind to exact fixed checkpoints in the pinned example.
MESSAGE_WINDOW_DIAGNOSTIC_PHASES = frozenset({"peer_start", "client_setup", "session_import", "cursor_preflight", "cursor_assert", "cache_preload", "window_read", "window_assert", "cache_verify", "peer_control", "peer_status", "close"})
FIRST_PAGE_NPM_DIAGNOSTIC_CAPABILITY = "session.chat-first-page-continuation.v1"
FIRST_PAGE_NPM_DIAGNOSTIC_PHASES = frozenset({"suite", "peer_start", "client_setup", "session_import", "session_validate", "store_io", "callback", "stale_a_b", "strict", "continuation", "negative", "vector_complete"})
FIRST_PAGE_NPM_DIAGNOSTIC_CODES = frozenset({"assertion", "cancelled", "conflict", "forbidden", "expired", "authentication", "invalid_argument", "protocol", "offline", "unavailable", "crypto", "native_failure", "native_binding_unavailable", "storage_io", "timeout", "callback", "unclassified"})
MAX_VECTOR_DIAGNOSTIC_BYTES = 512
# Root Cargo workspace: one lockfile and manifest for every Rust member.
LOCKS = ("Cargo.lock", "Cargo.toml")
TOOLING_INPUTS = ('frontend/apps/web_app/tests/helpers', 'frontend/packages/openmates-tui-native', 'frontend/apps/web_app/package.json', 'frontend/apps/web_app/tests/cli-rust-request-performance.spec.ts', 'frontend/apps/web_app/tests/cli-rust-tui-proof.spec.ts', 'scripts/ci_coverage_manifest.json', 'scripts/ci_environment.py', 'scripts/ci_run_tests.py', 'scripts/cli_video_capture.py', 'scripts/pty_terminal_queries.py', 'scripts/tests/test_ci_native_private_profile.py', 'scripts/tests/test_sdk_conformance_gate.py')
INPUTS = ("packages/openmates-rust", "packages/openmates-session-bindings", "packages/openmates-python",
          "packages/openmates-browser-bindings", "packages/third_party",
          "frontend/packages/openmates-cli", "backend/apps", "backend/shared/python_utils/xwing.py",
          "backend/tests/fixtures/encryption_compatibility/legacy_layouts.json", "tests/sdk-conformance", "config/sdk-capabilities.json",
          "config/sdk-capabilities.schema.json", "scripts/check_sdk_conformance.py", "scripts/build_sdk_native.py", "scripts/check_packaged_sdk_v1.py",
          "scripts/sdk_rust_inventory.py", "scripts/generate_sdk_app_skills.py", "scripts/generate_rust_sdk_apps.py",
          "pnpm-lock.yaml", "pnpm-workspace.yaml", "package.json", ".npmrc", ".pnpmfile.cjs", ".pnpmfile.mjs", ".cargo", "rust-toolchain.toml",
          "frontend/packages/pairing-crypto", "frontend/packages/upload-privacy", "shared/config", *LOCKS, *TOOLING_INPUTS)


class Refused(RuntimeError):
    pass


def require(value, code):
    if not value:
        raise Refused(code)


def validate_targets(targets):
    require(targets == [TARGET], "exact_sdk_target_required")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def regular(path, limit=64 * 1024**2):
    require(path.is_absolute() and path.resolve() == path, "unsafe_file")
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
        before = os.fstat(stream.fileno())
        require(stat.S_ISREG(before.st_mode) and before.st_uid == os.getuid()
                and not before.st_mode & 0o002 and before.st_size <= limit, "unsafe_file")
        data = stream.read(limit + 1)
        def identity(value):
            return tuple(getattr(value, key) for key in ("st_dev", "st_ino", "st_mode", "st_uid", "st_gid",
                                                        "st_nlink", "st_size", "st_mtime_ns", "st_ctime_ns"))
        require(len(data) <= limit and identity(before) == identity(os.fstat(stream.fileno()))
                and identity(before) == identity(path.lstat()), "changed_file")
        return data



MATRIX = "config/sdk-capabilities.json"
PACKAGED_FIXTURE = "tests/sdk-conformance/fixtures/api-key-foundation.json"
# Fenced for the duration of one run (start-of-run bytes), not reviewed pins.
RUN_PROGRAMS = ("scripts/check_sdk_conformance.py", "scripts/tests/test_sdk_conformance_gate.py")


def _git_blob(root, source, name, limit=64 * 1024**2):
    require(re.fullmatch(r"[0-9a-f]{40}", source) and ".." not in Path(name).parts, "source_identity")
    data = subprocess.run(["git", "cat-file", "blob", source + ":" + name], cwd=root, capture_output=True,
                          timeout=30).stdout
    require(0 < len(data) <= limit, "source_blob_bound")
    return data


def _exists(root, source, name):
    if source is None:
        return (root / name).is_file()
    return subprocess.run(["git", "cat-file", "-e", source + ":" + name], cwd=root,
                          capture_output=True, timeout=15).returncode == 0


def derive_trust(root, source=None):
    """Derive what the lane runs from the source's own capability matrix.

    No per-file pins and no registration: any committed SHA or ci-source
    snapshot is admissible. The plan, gaps and fixture/matrix hashes come from
    `config/sdk-capabilities.json` at that source (Git objects when `source` is
    given, else the checkout). Publication stays blocked on capability gaps by
    `check_sdk_conformance.py --release` and `releaseEligible`.
    """
    root = Path(root)

    def read(name):
        return regular(root / name) if source is None else _git_blob(root, source, name)

    matrix_bytes = read(MATRIX)
    matrix = json.loads(matrix_bytes)
    plan = execution_plan(root, matrix, read=read)
    contracts = {MATRIX: sha(matrix_bytes), PACKAGED_FIXTURE: sha(read(PACKAGED_FIXTURE))}
    contracts.update({row["fixture"]: row["fixtureSha256"] for row in plan})
    programs = {name: sha(read(name)) for name in RUN_PROGRAMS if _exists(root, source, name)}
    return {"schemaVersion": 2, "derivedFrom": "source", "plan": plan, "gaps": matrix_gaps(matrix),
            "contracts": contracts, "programs": programs}


def load_trust(root=None):
    return derive_trust(Path(__file__).resolve().parents[1] if root is None else root)


def load_trust_for_source(root, source, *, checkout=False, harness=None):
    """Lane (checkout=True) reads the verified checkout; result retrieval reads
    the job's source commit. `harness` is accepted for existing callers only."""
    require(isinstance(source, str) and re.fullmatch(r"[0-9a-f]{40}", source), "source_identity")
    if checkout:
        require(git(root, "rev-parse", "HEAD") == source, "source_identity")
        return derive_trust(root)
    return derive_trust(root, source)


def verify_programs(root, trust):
    for name, digest in trust["programs"].items():
        require(sha(regular(root / name)) == digest, "reviewed_program_changed")
    for name, digest in trust["contracts"].items():
        require(sha(regular(root / name)) == digest, "reviewed_contract_changed")


def matrix_gaps(matrix):
    return [f"{row['id']} [{language}] {row['languages'][language]['status']}: "
            + "; ".join(row["languages"][language]["gaps"])
            for row in matrix["capabilities"] for language in ("rust", "npm", "python")
            if row["languages"][language]["status"] != "implemented"]


def execution_plan(root, matrix, read=None):
    read = (lambda name: regular(root / name)) if read is None else read
    rows = []
    for capability in matrix["capabilities"]:
        fixture = capability.get("fixture", matrix["fixture"])
        require(isinstance(fixture, str) and fixture.startswith("tests/sdk-conformance/")
                and ".." not in Path(fixture).parts, "gate_fixture")
        raw = read(fixture)
        vectors = json.loads(raw)["capabilities"].get(capability["id"], {}).get("vectors", [])
        ids = [value.get("id", value.get("name")) for value in vectors]
        for language in ("rust", "npm", "python"):
            if capability["languages"][language]["conformance"]:
                require(ids and len(ids) == len(set(ids)) and all(isinstance(value, str)
                    and re.fullmatch(r"[A-Za-z0-9._:-]{1,160}", value) for value in ids), "gate_vectors")
                rows.append({"capability": capability["id"], "language": language, "fixture": fixture,
                             "fixtureSha256": sha(raw), "vectors": sorted(ids)})
    return rows


def source_inputs_from_git(root, source):
    """Reconstruct expected compiler-input hashes from immutable coordinator Git objects."""
    require(re.fullmatch(r"[0-9a-f]{40}", source), "source_identity")
    listing = subprocess.check_output(["git", "ls-tree", "-r", "-z", source, "--", *INPUTS], cwd=root, timeout=15)
    entries = []
    for raw in listing.split(b"\0"):
        if not raw:
            continue
        header, name = raw.split(b"\t", 1)
        mode, kind, oid = header.decode().split()
        require(mode in {"100644", "100755"} and kind == "blob", "source_tree_type")
        entries.append((name.decode(), oid))
    require(0 < len(entries) <= 20000, "source_tree_bound")
    request = "".join(oid + "\n" for _, oid in entries).encode()
    sizes = subprocess.run(["git", "cat-file", "--batch-check"], cwd=root, input=request,
                           capture_output=True, check=True, timeout=30).stdout.splitlines()
    require(len(sizes) == len(entries), "source_tree_metadata")
    total = 0
    for line, (_, oid) in zip(sizes, entries):
        actual, kind, size = line.decode().split()
        require(actual == oid and kind == "blob" and 0 <= int(size) <= 64 * 1024**2, "source_blob_bound")
        total += int(size)
    require(total <= 512 * 1024**2, "source_tree_byte_bound")
    blobs = subprocess.run(["git", "cat-file", "--batch"], cwd=root, input=request,
                           capture_output=True, check=True, timeout=60).stdout
    require(len(blobs) <= total + len(entries) * 128, "source_batch_bound")
    offset, rows = 0, {}
    for name, oid in entries:
        end = blobs.index(b"\n", offset)
        actual, kind, size = blobs[offset:end].decode().split()
        require(actual == oid and kind == "blob", "source_blob_identity")
        start = end + 1
        offset = start + int(size) + 1
        require(offset <= len(blobs) and blobs[offset - 1:offset] == b"\n", "source_blob_size")
        rows[name] = sha(blobs[start:offset - 1])
    require(offset == len(blobs), "source_batch_tail")
    return rows


def write(path, value):
    data = (json.dumps(value, sort_keys=True, indent=2) + "\n").encode()
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        os.fchmod(stream.fileno(), 0o600)
        stream.write(data)
        temporary = stream.name
    os.replace(temporary, path)


def git(root, *args):
    return subprocess.check_output(["git", *args], cwd=root, timeout=15).decode().strip()


def snapshot(root):
    require(not git(root, "ls-files", "--others", "--exclude-standard", "--", *INPUTS), "untracked_source_input")
    names = subprocess.check_output(["git", "ls-files", "-z", "--", *INPUTS], cwd=root, timeout=15).decode().split("\0")
    rows = {name: sha(regular(root / name)) for name in names if name}
    require(all(name in rows for name in LOCKS) and "scripts/check_sdk_conformance.py" in rows, "source_inputs_missing")
    return rows


def artifact(path):
    data = regular(path, 256 * 1024**2)
    info = path.stat()
    require(info.st_nlink == 1 and len(data) > 64 and data[:4] == b"\x7fELF", "invalid_native_artifact")
    # GitHub-hosted lane explicitly uses Linux x64; do not accept the dev ARM64 binary.
    require(data[4:6] == b"\x02\x01" and int.from_bytes(data[18:20], "little") == 62, "native_architecture")
    return {"sha256": sha(data), "bytes": len(data), "device": info.st_dev, "inode": info.st_ino,
            "uid": info.st_uid, "mode": stat.S_IMODE(info.st_mode), "nlink": info.st_nlink,
            "mtimeNs": info.st_mtime_ns, "ctimeNs": info.st_ctime_ns, "elf": "linux-x64"}



def wasm_artifact_identity(path):
    """Portable npm artifact: a WebAssembly v1 module, not a platform binary."""
    data = regular(path, 256 * 1024**2)
    info = path.stat()
    require(info.st_nlink == 1 and len(data) > 8 and data[:8] == b"\0asm\x01\0\0\0", "invalid_wasm_artifact")
    return {"sha256": sha(data), "bytes": len(data), "device": info.st_dev, "inode": info.st_ino,
            "uid": info.st_uid, "mode": stat.S_IMODE(info.st_mode), "nlink": info.st_nlink,
            "mtimeNs": info.st_mtime_ns, "ctimeNs": info.st_ctime_ns, "format": "wasm32"}


# Finite source-owned identifiers only. Never export arbitrary matched ERR_* text.
PACKAGE_ERROR_IDS = frozenset({
    "ERR_PNPM_OUTDATED_LOCKFILE", "ERR_PNPM_LOCKFILE_CONFIG_MISMATCH", "ERR_PNPM_NO_LOCKFILE",
    "ERR_PNPM_BROKEN_LOCKFILE", "ERR_PNPM_LOCKFILE_MISSING_DEPENDENCY", "ERR_PNPM_UNSUPPORTED_ENGINE",
    "ERR_PNPM_NO_MATCHING_VERSION", "ERR_PNPM_NO_MATCHING_VERSION_INSIDE_WORKSPACE",
    "ERR_PNPM_FETCH_401", "ERR_PNPM_FETCH_403", "ERR_PNPM_FETCH_404", "ERR_PNPM_FETCH_429",
    "ERR_PNPM_FETCH_500", "ERR_PNPM_FETCH_502", "ERR_PNPM_FETCH_503", "ERR_PNPM_META_FETCH_FAIL",
    "ERR_PNPM_TARBALL_INTEGRITY", "ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL", "ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL",
    "ERR_PNPM_RECURSIVE_INSTALL_FAIL", "ERR_PNPM_BAD_PM_VERSION", "ERR_PNPM_PACKAGE_MANAGER_STRICT",
    "ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY", "ERR_PNPM_UNEXPECTED_STORE", "ERR_PNPM_UNEXPECTED_VIRTUAL_STORE",
    "ERR_PNPM_INCLUDED_DEPS_CONFLICT", "ERR_PNPM_NO_IMPORTER_MANIFEST_FOUND", "ERR_PNPM_WORKSPACE_PKG_NOT_FOUND",
    "ERR_PNPM_PATCH_NOT_APPLIED", "ERR_PNPM_PEER_DEP_ISSUES", "ERR_PNPM_IGNORED_BUILDS", "ELIFECYCLE",
})
NPM_ERROR_IDS = frozenset({"ENOENT", "EACCES", "EPERM", "ENOTEMPTY", "ECONNRESET", "ETIMEDOUT",
    "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENOSPC", "EBADENGINE", "EINTEGRITY", "ELOCKVERIFY",
    "EUSAGE", "ERESOLVE", "E401", "E403", "E404", "E429", "E500", "E502", "E503", "ELIFECYCLE"})
COREPACK_SIGNATURES = {
    "Cannot find matching keyid": "corepack_signature_key_missing",
    "Signature does not match": "corepack_signature_invalid",
    "Invalid package manager specification": "corepack_package_manager_invalid",
    "This project is configured to use": "corepack_package_manager_mismatch",
}


def package_diagnostics(data):
    text = re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]", "", data[-65536:].decode("utf-8", errors="replace"))
    observed = set(re.findall(r"(?<![A-Z0-9_])(ERR_PNPM_[A-Z0-9_]+|ELIFECYCLE)(?![A-Z0-9_])", text))
    pnpm = sorted(observed.intersection(PACKAGE_ERROR_IDS))
    npm = sorted(set(re.findall(r"(?im)(?:^|: )npm (?:ERR!|error) code ([A-Z0-9_]+)\s*$", text)).intersection(NPM_ERROR_IDS))
    corepack = sorted(value for signature, value in COREPACK_SIGNATURES.items() if signature in text)
    if "Error when performing the request" in text and "nodejs/corepack#troubleshooting" in text:
        corepack.append("corepack_network_request_failed")
    missing_npm = bool(re.search(r"(?m)(?:^|: )(?:/bin/sh|sh): (?:[0-9]+: )?npm: (?:not found|command not found)\s*$", text))
    return {"pnpm": pnpm, "npm": npm, "corepack": corepack, "npmCommandMissing": missing_npm,
            "classification": "recognized" if pnpm or npm or corepack or missing_npm else "unclassified"}


def tool_search_path(node, rustup, pnpm, npm, python):
    directories = [str(Path(value).parent) for value in (node, rustup, pnpm, npm, python)]
    return os.pathsep.join(dict.fromkeys([*directories, *os.defpath.split(os.pathsep)]))


def command_tool(stage, command=None):
    if stage in LIBRARY_UNIT_MANIFESTS:
        return "cargo"
    # The Rust WASM lane compiles with cargo under the SDK lane's python-built
    # "wasm-build" stage name; the executable, not the stage, decides the tool.
    if stage == "wasm-build" and command and Path(command[0]).name == "cargo":
        return "cargo"
    tools = {"rust-toolchain": "rustup", "wasm-target": "rustup", "wasm-bindgen-install": "cargo",
             "node-dependencies": "pnpm", "sdk-facade-build": "pnpm", "napi-load": "node", "wasm-load": "node"}
    return tools.get(stage, "python" if stage in {"python-environment", "python-dependencies", "napi-build",
                     "python-native-build", "python-binding-build", "wasm-build", "python-load",
                     "sdk-gate-tooling", "real-conformance"} else "other")


def library_unit_command(stage):
    return ["cargo", "+1.98.1", "test", "--locked", "--manifest-path", LIBRARY_UNIT_MANIFESTS[stage], "--lib"]


def file_identity(value):
    return tuple(getattr(value, key) for key in ("st_dev", "st_ino", "st_size", "st_mode", "st_uid", "st_gid",
                                               "st_nlink", "st_mtime_ns", "st_ctime_ns"))


def running_python_image(info):
    # Literal kernel observer, never an arbitrary proc path or caller-supplied PID.
    try:
        descriptor = os.open("/proc/self/exe", os.O_RDONLY | os.O_NONBLOCK)
    except OSError:
        raise Refused("command_python_kernel_unavailable") from None
    try:
        kernel = os.fstat(descriptor)
        return stat.S_ISREG(kernel.st_mode) and (kernel.st_dev, kernel.st_ino) == (info.st_dev, info.st_ino)
    finally:
        os.close(descriptor)


def command_policy(info, *, python, kernel_match):
    require(stat.S_ISREG(info.st_mode), "command_executable_not_regular")
    require(0 <= info.st_size <= 256 * 1024**2, "command_executable_size")
    require(info.st_mode & 0o111, "command_executable_not_executable")
    if python:
        require(kernel_match, "command_python_kernel_mismatch")
    else:
        require(info.st_uid in (0, os.getuid()), "command_executable_owner")
        require(not info.st_mode & 0o002, "command_executable_world_writable")


class CommandEntry:
    def __init__(self, selected, executable, descriptor, before, metadata, python):
        self.selected, self.executable, self.descriptor = selected, executable, descriptor
        self.before, self.metadata, self.python = before, metadata, python

    def held(self):
        require(file_identity(self.before) == file_identity(os.fstat(self.descriptor)), "command_executable_fd_changed")
        try:
            alias = Path(self.selected).stat()
            leaf = self.executable.lstat()
        except OSError:
            raise Refused("command_executable_alias_changed") from None
        require(file_identity(self.before) == file_identity(alias) == file_identity(leaf), "command_executable_alias_changed")

    def execution(self):
        # Preserve argv[0] (including a venv alias), while the kernel executes the
        # exact already-approved Python inode. This closes alias replacement after
        # admission without chmod/copy/relocation of the managed interpreter.
        return {"executable": f"/proc/self/fd/{self.descriptor}", "pass_fds": (self.descriptor,)} if self.python else {}


@contextmanager
def admitted_command(stage, command, env):
    require(command and all(isinstance(value, str) for value in command), "command_identity")
    selected = command[0] if Path(command[0]).is_absolute() else shutil.which(command[0], path=env["PATH"])
    require(selected, "command_executable_missing")
    try:
        executable = Path(selected).resolve(strict=True)
        descriptor = os.open(executable, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except (OSError, RuntimeError):
        raise Refused("command_executable_open") from None
    try:
        before = os.fstat(descriptor)
        python = command_tool(stage, command) == "python"
        kernel_match = running_python_image(before) if python and stat.S_ISREG(before.st_mode) else False
        command_policy(before, python=python, kernel_match=kernel_match)
        digest, size, prefix = hashlib.sha256(), 0, b""
        while chunk := os.read(descriptor, 128 * 1024):
            if not prefix:
                prefix = chunk[:4]
            size += len(chunk)
            require(size <= 256 * 1024**2, "command_executable_bound")
            digest.update(chunk)
        require(not python or prefix == b"\x7fELF", "command_python_not_elf")
        result = {"tool": command_tool(stage, command), "argvSha256": sha(json.dumps(command, separators=(",", ":")).encode()),
                  "executableSha256": digest.hexdigest(), "executableBytes": size,
                  "executableKind": "elf" if prefix == b"\x7fELF" else "script" if prefix.startswith(b"#!") else "regular",
                  "admission": "current-python-kernel-fd" if python else "strict-owner-mode",
                  "entryPackage": None}
        for directory in list(executable.parents)[:3]:
            package = directory / "package.json"
            try:
                info = json.loads(regular(package, 65536))
            except (OSError, ValueError, Refused):
                continue
            if (isinstance(info, dict) and info.get("name") in {"pnpm", "npm", "corepack"}
                    and isinstance(info.get("version"), str) and re.fullmatch(r"[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}", info["version"])):
                result["entryPackage"] = {"name": info["name"], "version": info["version"]}
                break
        entry = CommandEntry(selected, executable, descriptor, before, result, python)
        entry.held()
        yield entry
    finally:
        os.close(descriptor)


def command_identity(stage, command, env):
    """Read-only identity probe; actual launches retain the descriptor context."""
    with admitted_command(stage, command, env) as entry:
        return entry.metadata


def terminate(child):
    # Every stage owns a fresh process group; includes Cargo, gate and fixture peers.
    try:
        os.killpg(child.pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
    try:
        child.wait(timeout=3)
    except subprocess.TimeoutExpired:
        pass
    try:
        os.killpg(child.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    child.wait(timeout=3)


class Commands:
    def __init__(self, root, private, env, deadline):
        self.root, self.private, self.env, self.deadline = root, private, env, deadline
        self.steps = []
        self.minimum_free = shutil.disk_usage(root).free

    def check(self):
        require(time.monotonic() < self.deadline, "deadline")
        free = shutil.disk_usage(self.root).free
        self.minimum_free = min(self.minimum_free, free)
        require(free >= RESERVE, "artifact_reserve")

    def run(self, stage, command, *, seconds=900):
        self.check()
        began = time.monotonic()
        record = {"stage": stage, "status": "failed", "started": False,
                  "command": {"tool": command_tool(stage, command), "argvSha256": sha(json.dumps(command, separators=(",", ":")).encode())}}
        self.steps.append(record)
        child = None
        try:
            with admitted_command(stage, command, self.env) as entry:
                record["command"] = entry.metadata
                with (self.private / (stage + ".log")).open("xb") as log:
                    os.fchmod(log.fileno(), 0o600)
                    child = subprocess.Popen(command, cwd=self.root, env=self.env, stdin=subprocess.DEVNULL,
                                             stdout=log, stderr=subprocess.STDOUT, start_new_session=True,
                                             **entry.execution())
                    record["started"] = True
                    while child.poll() is None:
                        self.check()
                        require(time.monotonic() - began < seconds, "stage_deadline")
                        require(log.tell() <= MAX_LOG, "diagnostic_bound")
                        time.sleep(0.5)
                    require(child.returncode == 0, "child_failed")
                    require(log.tell() <= MAX_LOG, "diagnostic_bound")
                    self.check()
                    if entry.python:
                        entry.held()
                    if stage in LIBRARY_UNIT_MANIFESTS:
                        log.flush()
                        text = regular(self.private / (stage + ".log"), MAX_LOG).decode("utf-8", errors="replace")
                        counts = re.findall(r"(?m)^test result: ok\. ([0-9]+) passed; ([0-9]+) failed; ([0-9]+) ignored; ([0-9]+) measured; ([0-9]+) filtered out(?:; finished in [0-9.]+s)?$", text)
                        require(len(counts) == 1, "unit_test_summary_missing_or_ambiguous")
                        passed, failed, ignored, measured, filtered = map(int, counts[0])
                        ignored_tests = re.findall(r"(?m)^test (\S+) \.\.\. ignored(?:, [^\n]*)?$", text)
                        require(passed > 0 and failed == measured == filtered == 0, "unit_test_evidence")
                        require(valid_ignored_unit_tests(stage, ignored, ignored_tests), "unexpected_ignored_unit_tests")
                        record["unitTests"] = dict(passed=passed, failed=failed, ignored=ignored,
                                                   measured=measured, filteredOut=filtered)
                        if ignored_tests:
                            record["ignoredUnitTests"] = sorted(ignored_tests)
                    record["status"] = "passed"
        except Refused as error:
            if str(error).startswith("command_"):
                record["identityFacet"] = str(error)
            raise
        finally:
            record["returncode"] = child.poll() if child is not None else None
            if child is not None:
                terminate(child)
                record["terminatedReturncode"] = child.returncode
            record["elapsedSeconds"] = round(time.monotonic() - began, 3)
        return self.private / (stage + ".log")


def packaged_sdk_v1_receipt(root, value, *, trust):
    """Closed packaging-only proof, separate from unchanged capability plans."""
    fixture = "tests/sdk-conformance/fixtures/api-key-foundation.json"
    raw = regular(root / fixture)
    require(sha(raw) == trust["contracts"].get(fixture), "gate_reviewed_expectations")
    ids = [row["id"] for row in json.loads(raw)["capabilities"]["sdk.configuration"]["vectors"]]
    require(len(ids) == 23 and len(set(ids)) == 23 and isinstance(value, dict)
            and value.get("status") == "passed" and value.get("entrypoint") == "openmates/sdk/v1"
            and value.get("fixtureSha256") == sha(raw) and value.get("vectorIds") == ids
            and value.get("nativeAdapter") == "actual-rust-api-key-library"
            and value.get("ambientSyntheticCliStateAccess") is False
            and value.get("explicitFixtureCredentials") is True
            and value.get("cliLauncherObserved") is False and value.get("rawTracePublished") is False
            and all(isinstance(value.get(key), str) and re.fullmatch(r"[0-9a-f]{64}", value[key])
                    for key in ("artifactSha256", "nativeSha256")), "gate_result_vectors")
    return {"status": "passed", "entrypoint": "openmates/sdk/v1", "fixtureSha256": sha(raw),
            "artifactSha256": value["artifactSha256"], "nativeSha256": value["nativeSha256"],
            "vectorCount": len(ids), "vectorIdsSha256": sha(json.dumps(ids, separators=(",", ":")).encode()),
            "ambientSyntheticCliStateAccess": False, "explicitFixtureCredentials": True,
            "cliLauncherObserved": False}


def gate_receipt(root, report, *, trust):
    """Retain only complete reviewed matrix/fixture results, never raw output fields."""
    matrix_bytes = regular(root / "config/sdk-capabilities.json")
    matrix = json.loads(matrix_bytes)
    require(report.get("matrixSha256") == sha(matrix_bytes), "gate_matrix")
    require(sha(matrix_bytes) == trust["contracts"]["config/sdk-capabilities.json"], "gate_reviewed_matrix")
    expected = {}
    for capability in matrix["capabilities"]:
        name = capability["id"]
        require(re.fullmatch(r"[A-Za-z0-9._:-]{1,160}", name), "gate_identity")
        fixture = capability.get("fixture", matrix["fixture"])
        require(isinstance(fixture, str) and fixture.startswith("tests/sdk-conformance/")
                and ".." not in Path(fixture).parts, "gate_fixture")
        raw = regular(root / fixture)
        suite = json.loads(raw)["capabilities"].get(name, {})
        ids = [vector.get("id", vector.get("name")) for vector in suite.get("vectors", [])]
        for language in ("rust", "npm", "python"):
            if capability["languages"][language]["conformance"]:
                require(ids and all(isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9._:-]{1,160}", value)
                                    for value in ids) and len(ids) == len(set(ids)), "gate_vectors")
                expected[(name, language)] = (sha(raw), set(ids))
    rows, seen = [], set()
    for result in report.get("conformance", []):
        key = (result.get("capability"), result.get("language"))
        require(key in expected and key not in seen, "gate_result_identity")
        fixture_hash, ids = expected[key]
        results = result.get("results")
        require(result.get("status") == "passed" and result.get("fixtureSha256") == fixture_hash
                and isinstance(results, list) and len(results) == len(ids)
                and all(isinstance(value, dict) and value.get("status") == "passed" for value in results)
                and {value.get("id") for value in results} == ids, "gate_result_vectors")
        seen.add(key)
        rows.append({"capability": key[0], "language": key[1], "fixtureSha256": fixture_hash,
                     "vectors": sorted(ids), "status": "passed"})
    gaps = report.get("openGaps")
    require(seen == set(expected) and bool(rows) and gaps == matrix_gaps(matrix)
            and report.get("releaseEligible") is (not gaps), "gate_incomplete")
    plan = execution_plan(root, matrix)
    require(plan == trust["plan"] and gaps == trust["gaps"]
            and report.get("trustedProgramsSha256") == sha(json.dumps(trust["programs"], sort_keys=True).encode()),
            "gate_reviewed_expectations")
    launches = report.get("actualLaunches")
    require(report.get("expectedPlan") == plan and isinstance(launches, list) and len(launches) == len(plan)
            and all(value.get("capability") == expected_row["capability"]
                    and value.get("language") == expected_row["language"] and value.get("status") == "passed"
                    and re.fullmatch(r"[0-9a-f]{64}", value.get("commandSha256", ""))
                    for value, expected_row in zip(launches, plan)), "gate_launches")
    packaged = packaged_sdk_v1_receipt(root, report.get("packagedSdkV1"), trust=trust)
    return {"packagedSdkV1": packaged, "matrixSha256": sha(matrix_bytes), "status": "migration-gaps" if gaps else "synchronized",
            "openGapCount": len(gaps), "releaseEligible": not gaps,
            "conformance": rows, "plan": plan, "actualLaunches": launches,
            "trustedProgramsSha256": report.get("trustedProgramsSha256"), "realRunCount": len(rows),
            "vectorOutcomeCount": sum(len(row["vectors"]) for row in rows)}



def compiler_diagnostics(data, root, inputs):
    report = {"compiler": []}
    text = data[-65536:].decode("utf-8", errors="replace")
    # Plain Cargo/rustc output: spans belong to the current diagnostic only.
    # Keep primary arrows ahead of secondary context, even across repeated codes.
    errors = {}
    current = None
    for row in text.splitlines():
        header = re.match(r"^error\[(E[0-9]{4})\]:", row)
        if header:
            code = header.group(1)
            if code not in errors and len(errors) < 16:
                errors[code] = {"primary": [], "secondary": []}
            current = errors.get(code)
            continue
        if re.match(r"^(?:error|warning)(?:\[[^\]\r\n]*\])?:", row):
            current = None
            continue
        if current is None:
            continue
        span = re.fullmatch(r"\s*(-->|:::) ([^\n]{1,512}):([0-9]{1,8}):([0-9]{1,8})\s*", row)
        if not span:
            continue
        arrow, path, line, column = span.groups()
        candidates = [Path(path)] if Path(path).is_absolute() else [base / path for base in
            (root, root / "packages/openmates-session-bindings", root / "packages/openmates-rust")]
        for candidate in candidates:
            try:
                relative = candidate.resolve().relative_to(root).as_posix()
            except ValueError:
                continue
            location = {"path": relative, "line": int(line), "column": int(column)}
            if relative not in inputs:
                continue
            primary, secondary = current["primary"], current["secondary"]
            if arrow == "-->":
                if location not in primary and len(primary) < 16:
                    primary.append(location)
                if location in secondary:
                    secondary.remove(location)
            elif location not in primary and location not in secondary and len(secondary) < 16:
                secondary.append(location)
    report["compiler"] = [{"kind": "rustc", "code": code,
                           "locations": (spans["primary"] + spans["secondary"])[:16]}
                          for code, spans in errors.items()]
    for match in re.finditer(r"(?m)^([^\n]{1,512})\(([0-9]{1,8}),([0-9]{1,8})\): error (TS[0-9]{4,5}):", text):
        path, line, column, code = match.groups()
        for candidate in (root / path, root / "frontend/packages/openmates-cli" / path):
            try:
                relative = candidate.relative_to(root).as_posix()
            except ValueError:
                continue
            if relative in inputs and len(report["compiler"]) < 32:
                report["compiler"].append({"kind": "typescript", "code": code,
                    "locations": [{"path": relative, "line": int(line), "column": int(column)}]})
                break
    python = python_traceback_diagnostics(text, root, inputs)
    if python is not None and len(report["compiler"]) < 32:
        report["compiler"].append(python)
    if len(report["compiler"]) < 24:
        fatal = re.search(r"Fatal Python error: ([A-Za-z_]{1,40})", text)
        if fatal:
            report["compiler"].append({"kind": "python_fatal", "code": fatal.group(1), "locations": []})
        stdlib = re.findall(
            r'(?m)^\s*File "[^"\n]*/(?:python3\.12|site-packages)/([A-Za-z0-9_./-]{1,80})", line ([0-9]{1,6})',
            text,
        )
        for name, line in stdlib[-8:]:
            report["compiler"].append({"kind": "python_frame", "code": f"{name}:{line}", "locations": []})
    exits = re.findall(r"child-exit=(-?[0-9]{1,3})\b", text)
    if exits and len(report["compiler"]) < 32:
        report["compiler"].append({"kind": "child_exit", "code": exits[-1], "locations": []})
    return report["compiler"]


# Closed exception vocabulary: only these class names ever leave the runner.
PYTHON_TRACE_EXCEPTIONS = (
    "AssertionError", "AttributeError", "BrokenPipeError", "ConnectionError",
    "ConnectionResetError", "FileNotFoundError", "ImportError", "JSONDecodeError",
    "KeyError", "ModuleNotFoundError", "OSError", "PermissionError", "RuntimeError",
    "SessionClientError", "TimeoutError", "TypeError", "ValueError",
    "BlockingIOError", "CancelledError", "EOFError", "InvalidStateError",
    "NotImplementedError", "PanicException", "UnicodeDecodeError",
)
PYTHON_TRACE_FRAMES = 8


def python_traceback_diagnostics(text, root, inputs):
    """Project a Python traceback or faulthandler dump to tracked file:line frames.

    Only a closed exception class name and line numbers of tracked inputs are
    exported; messages, locals and untracked paths stay private.
    """
    frames = []
    for match in re.finditer(r'(?m)^\s*File "([^"\n]{1,512})", line ([0-9]{1,8})', text):
        path, line = match.groups()
        try:
            candidate = Path(path) if Path(path).is_absolute() else root / path
            relative = candidate.resolve().relative_to(root).as_posix()
        except ValueError:
            continue
        if relative in inputs:
            frames.append({"path": relative, "line": int(line), "column": 0})
    names = "|".join(PYTHON_TRACE_EXCEPTIONS)
    named = re.findall(rf"(?m)^(?:[A-Za-z_.]*\.)?({names})\b", text)
    if re.search(r"Fatal Python error:", text):
        code = "FatalPythonError"
    elif named:
        code = named[-1]
    else:
        return None
    return {"kind": "python", "code": code, "locations": frames[-PYTHON_TRACE_FRAMES:]}


# Diagnostics are projections, never a replacement for Cargo's actual exit.
MAX_UNIT_DIAGNOSTIC_LOCATIONS = 16
MAX_UNIT_SOURCE_FILES = 2048
MAX_UNIT_SOURCE_BYTES = 16 * 1024**2
MAX_UNIT_DIAGNOSTIC_COUNT = 1_000_000


def rust_unit_diagnostics(data, root, inputs, stage):
    """Project only held panic coordinates and a trailing libtest FAILED count.

    No Rust syntax/test/module parsing and no thread/test identifiers are exported.
    Counts are diagnostic observations, never proof of execution or acceptance.
    """
    if stage not in LIBRARY_UNIT_MANIFESTS:
        return None
    text = data[-65536:].decode("utf-8", errors="replace")
    prefixes = tuple(str(Path(manifest).parent / "src") + "/" for manifest in LIBRARY_UNIT_MANIFESTS.values())
    widths, source_bytes, locations = {}, 0, []
    for match in re.finditer(r"(?m)^thread '[^'\n]{1,512}'(?: \([0-9]{1,10}\))? panicked at ([^\n]{1,512}):([0-9]{1,8}):([0-9]{1,8}):\r?$", text):
        filename, line, column = match.groups()
        path = Path(filename)
        candidates = [path] if path.is_absolute() else [root / path, root / Path(LIBRARY_UNIT_MANIFESTS[stage]).parent / path]
        for candidate in candidates:
            try:
                relative = candidate.resolve().relative_to(root).as_posix()
            except (ValueError, OSError, RuntimeError):
                continue
            if relative not in inputs or not relative.startswith(prefixes) or not relative.endswith(".rs") or len(relative) > 512:
                continue
            if relative not in widths:
                if len(widths) >= MAX_UNIT_SOURCE_FILES or source_bytes >= MAX_UNIT_SOURCE_BYTES:
                    continue
                widths[relative] = ()
                try:
                    raw = regular(root / relative, MAX_UNIT_SOURCE_BYTES - source_bytes)
                    source_bytes += len(raw)
                    if sha(raw) != inputs[relative]:
                        continue
                    # UTF-8 byte width plus one bounds both byte/character
                    # coordinate conventions and permits the end-of-line point.
                    widths[relative] = tuple(len(value.encode("utf-8")) + 1 for value in raw.decode("utf-8").splitlines())
                except (OSError, UnicodeError, Refused):
                    continue
            held_lines = widths[relative]
            if (0 < int(line) <= len(held_lines)
                    and 0 < int(column) <= min(MAX_UNIT_DIAGNOSTIC_COUNT, held_lines[int(line) - 1])):
                location = {"path": relative, "line": int(line), "column": int(column)}
                if location not in locations and len(locations) < MAX_UNIT_DIAGNOSTIC_LOCATIONS:
                    locations.append(location)
                break
    rows = text.splitlines()
    summaries = [index for index, row in enumerate(rows) if row.startswith("test result:")]
    report = {"panicLocations": locations}
    if summaries:
        index = summaries[-1]
        summary = re.fullmatch(r"test result: FAILED\. ([0-9]{1,7}) passed; ([0-9]{1,7}) failed; ([0-9]{1,7}) ignored; ([0-9]{1,7}) measured; ([0-9]{1,7}) filtered out; finished in [0-9]{1,8}(?:\.[0-9]{1,8})?s", rows[index])
        # Only the actual trailing complete summary, optionally followed by
        # Cargo's closed rerun hint/blank lines, can supply numeric counts.
        trailing = all(not row.strip() or re.fullmatch(
            r"error: test failed, to rerun pass `(?:-p [A-Za-z0-9_.-]+ )?--lib`", row)
            for row in rows[index + 1:])
        if summary is not None and trailing:
            values = [int(value) for value in summary.groups()]
            running = [re.fullmatch(r"running ([0-9]{1,7}) tests?", row) for row in rows[:index]]
            running = [int(match.group(1)) for match in running if match is not None]
            if (all(value <= MAX_UNIT_DIAGNOSTIC_COUNT for value in values) and values[1] > 0
                    and (not running or (running[-1] <= MAX_UNIT_DIAGNOSTIC_COUNT and sum(values[:4]) == running[-1]))):
                report["reportedCounts"] = dict(zip(("passed", "failed", "ignored", "measured", "filteredOut"), values))
    return report if locations or "reportedCounts" in report else None



def rust_unit_progress_diagnostics(data, stage):
    """Closed numeric progress and hashed identifiers; never acceptance proof.

    No Rust source inventory or raw name/message/path leaves this boundary.
    Missing start evidence does not establish that compilation failed or no test ran.
    """
    if stage not in LIBRARY_UNIT_MANIFESTS:
        return None
    total = None
    finished, warned = {}, {}
    compiled = binary = False
    identifier = r"[A-Za-z_][A-Za-z0-9_]*(?:::[A-Za-z_][A-Za-z0-9_]*)*"

    def identifier_hashes(name):
        return {
            "fullSha256": sha(name.encode("ascii")),
            "leafSha256": sha(name.rsplit("::", 1)[-1].encode("ascii")),
        }

    for row in data[:MAX_LOG].decode("utf-8", errors="replace").splitlines():
        if re.fullmatch(
            r"\s*Finished `test` profile \[[^\n]{1,80}\] target\(s\) in [0-9hms. ]{1,32}",
            row,
        ):
            compiled = True
        if re.fullmatch(r"\s*Running unittests [^\n]{1,1024}", row):
            binary = True
        start = re.fullmatch(r"running ([0-9]{1,7}) tests?", row)
        if start is not None and int(start[1]) <= MAX_UNIT_DIAGNOSTIC_COUNT:
            total = int(start[1])
            finished.clear()
            warned.clear()
        if total is None:
            continue
        complete = re.fullmatch(
            r"test (" + identifier + r") \.\.\. (ok|FAILED|ignored(?:, [^\n]*)?)", row
        )
        slow = re.fullmatch(
            r"test (" + identifier + r") has been running for over [0-9]{1,7} seconds",
            row,
        )
        if (
            complete is not None
            and len(complete[1]) <= 240
            and len(finished) < MAX_UNIT_DIAGNOSTIC_COUNT
        ):
            finished.setdefault(complete[1], None)
        if (
            slow is not None
            and len(slow[1]) <= 240
            and len(warned) < MAX_UNIT_DIAGNOSTIC_COUNT
        ):
            warned.setdefault(slow[1], None)
    report = {
        "cargoCompilationFinishedObserved": compiled,
        "testBinaryObserved": binary,
        "libtestStartObserved": total is not None,
    }
    if total is not None:
        active = [name for name in warned if name not in finished]
        # Inconsistent producer text supplies no fabricated completion evidence.
        if len(finished) > total or len(active) > total - len(finished):
            return {**report, "countsConsistent": False}
        slow_names = active[-16:]
        complete_names = (
            list(finished)[-(16 - len(slow_names)) :] if len(slow_names) < 16 else []
        )
        report.update(
            reportedTotal=total,
            observedCompleted=len(finished),
            observedLongRunning=len(active),
            countsConsistent=True,
            longRunningIdentifiers=[identifier_hashes(name) for name in slow_names],
            lastCompletedIdentifiers=[
                identifier_hashes(name) for name in complete_names
            ],
        )
    return report


def project_vector_diagnostic(value, expected, failed_ids):
    """Accept capability-specific closed diagnostics for an actually failed vector."""
    capability = expected.get("capability")
    if capability == FIRST_PAGE_NPM_DIAGNOSTIC_CAPABILITY:
        keys = ("vectorId", "phase", "errorCode", "sourceCoordinate")
        if (expected.get("language") != "npm" or not isinstance(value, dict)
                or set(value) != set(keys)
                or any(not isinstance(value[key], str) or len(value[key]) > 160 for key in keys)
                or value["vectorId"] not in expected["vectors"] or value["vectorId"] not in failed_ids
                or value["phase"] not in FIRST_PAGE_NPM_DIAGNOSTIC_PHASES
                or value["errorCode"] not in FIRST_PAGE_NPM_DIAGNOSTIC_CODES
                or value["sourceCoordinate"] != "runner." + value["phase"]
                or len(json.dumps(value, separators=(",", ":")).encode()) > MAX_VECTOR_DIAGNOSTIC_BYTES):
            return None
        return {key: value[key] for key in keys}
    if capability == VECTOR_DIAGNOSTIC_CAPABILITY:
        phases, codes = VECTOR_DIAGNOSTIC_PHASES, VECTOR_DIAGNOSTIC_CODES
    elif capability == SAVED_READ_DIAGNOSTIC_CAPABILITY:
        phases, codes = SAVED_READ_DIAGNOSTIC_PHASES, SAVED_READ_DIAGNOSTIC_CODES
    elif capability == MESSAGE_WINDOW_DIAGNOSTIC_CAPABILITY:
        phases, codes = MESSAGE_WINDOW_DIAGNOSTIC_PHASES, VECTOR_DIAGNOSTIC_CODES
    else:
        return None
    keys = ("vectorId", "phase", "errorCode")
    if capability == MESSAGE_WINDOW_DIAGNOSTIC_CAPABILITY:
        keys += ("sourceCoordinate",)
    if (expected.get("language") != "rust" or not isinstance(value, dict)
            or set(value) != set(keys)
            or any(not isinstance(value[key], str) or len(value[key]) > 160 for key in keys)
            or value["vectorId"] not in expected["vectors"] or value["vectorId"] not in failed_ids
            or value["phase"] not in phases
            or value["errorCode"] not in codes
            or len(json.dumps(value, separators=(",", ":")).encode()) > MAX_VECTOR_DIAGNOSTIC_BYTES):
        return None
    if (capability == MESSAGE_WINDOW_DIAGNOSTIC_CAPABILITY
            and value["sourceCoordinate"] != "run_vector." + value["phase"]):
        return None
    return {key: value[key] for key in keys}


TIMING_PHASES = frozenset({"driver", "prebuild", "packaged", "generated", "inventory", "matrix", "adapters"})
TIMING_STATUSES = frozenset({"running", "passed", "failed"})


def timing_seconds(value):
    return type(value) in (int, float) and math.isfinite(value) and 0 <= value <= 86400


def launch_timing_diagnostics(private, plan):
    """Closed per-launch durations from the executor: names and seconds only.

    The executor rewrites driver-timings.json after every launch, so this also
    covers a stage killed at its deadline. Unknown or malformed rows are dropped.
    """
    path = private / "driver-timings.json"
    if not path.exists():
        return None
    try:
        value = json.loads(regular(path, 1024**2))
    except (Refused, OSError, ValueError):
        return {"status": "unavailable"}
    if not isinstance(value, dict):
        return {"status": "unavailable"}
    report = {"status": "recorded", "steps": [], "adapters": []}
    if type(value.get("workers")) is int and 1 <= value["workers"] <= 1024:
        report["workers"] = value["workers"]
    if timing_seconds(value.get("elapsedSeconds")):
        report["elapsedSeconds"] = value["elapsedSeconds"]

    def times(row):
        kept = {"status": row.get("status")}
        for key in ("startedOffsetSeconds", "elapsedSeconds"):
            if timing_seconds(row.get(key)):
                kept[key] = row[key]
        return kept if kept["status"] in TIMING_STATUSES and "startedOffsetSeconds" in kept else None

    for row in value.get("steps", [])[:256] if isinstance(value.get("steps"), list) else []:
        kept = times(row) if isinstance(row, dict) else None
        if kept and row.get("phase") in TIMING_PHASES:
            report["steps"].append({"phase": row["phase"], **kept})
    seen = set()
    for row in value.get("adapters", [])[:4096] if isinstance(value.get("adapters"), list) else []:
        if not isinstance(row, dict):
            continue
        index = row.get("planIndex")
        if type(index) is not int or not 0 <= index < len(plan) or index in seen:
            continue
        expected = plan[index]
        kept = times(row)
        if kept and row.get("capability") == expected["capability"] and row.get("language") == expected["language"]:
            seen.add(index)
            report["adapters"].append({"planIndex": index, "capability": expected["capability"],
                                       "language": expected["language"], **kept})
    report["slowest"] = [row["planIndex"] for row in sorted(
        (row for row in report["adapters"] if "elapsedSeconds" in row),
        key=lambda row: (-row["elapsedSeconds"], row["planIndex"]))[:10]]
    return report


def failure_diagnostics(private, root, stage, inputs, plan):
    """Retain raw bytes privately; export only closed codes and tracked locations."""
    report = {"category": "adapter_conformance" if stage == "real-conformance" else
              "native_load" if stage in {"napi-load", "python-load"} else
              "rust_compile_or_unit" if stage in {*LIBRARY_UNIT_MANIFESTS, "napi-build", "python-binding-build"} else
              "typescript_compile" if stage == "sdk-facade-build" else "setup_or_fence",
              "compiler": [], "rawUpload": False}
    log = private / (stage + ".log")
    if log.exists():
        with os.fdopen(os.open(log, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as source:
            info = os.fstat(source.fileno())
            require(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid(), "diagnostic_file")
            data = source.read(MAX_LOG)
        directory = Path(tempfile.mkdtemp(prefix="failure-sdk-", dir=private.parent))
        destination = directory / (stage + ".log")
        with destination.open("xb") as output:
            os.fchmod(output.fileno(), 0o600)
            output.write(data)
        report["privateRetained"] = {"bytes": len(data), "sha256": sha(data),
                                     "truncated": info.st_size > len(data), "lifetime": "isolated-runner-only"}
        report["compiler"] = compiler_diagnostics(data, root, inputs)
        if stage in LIBRARY_UNIT_MANIFESTS:
            report["rustUnitProgress"] = rust_unit_progress_diagnostics(data, stage)
            units = rust_unit_diagnostics(data, root, inputs, stage)
            if units is not None:
                report["rustUnits"] = units
        if stage in {"node-dependencies", "sdk-facade-build"}:
            report["packageManager"] = package_diagnostics(data)
        if stage in {"napi-load", "python-load"}:
            text = data[-65536:].decode("utf-8", errors="replace")
            names = {"ImportError": "import_error", "ModuleNotFoundError": "module_missing",
                     "AttributeError": "export_missing", "AssertionError": "load_identity_or_export_assertion",
                     "OSError": "os_loader_error", "RuntimeError": "runtime_loader_error"}
            found = re.findall(r"(?m)^(ImportError|ModuleNotFoundError|AttributeError|AssertionError|OSError|RuntimeError):", text)
            if found:
                report["loadError"] = names[found[-1]]
            elif "ERR_DLOPEN_FAILED" in text:
                report["loadError"] = "dynamic_library_load_failed"
            elif "MODULE_NOT_FOUND" in text:
                report["loadError"] = "module_missing"
    timings = launch_timing_diagnostics(private, plan) if stage == "real-conformance" else None
    if timings is not None:
        report["launchTimings"] = timings
    driver_file = private / "driver-failure.json"
    if driver_file.exists():
        driver = json.loads(regular(driver_file, 65536))
        allowed = {"driver_deadline", "driver_output_bound", "driver_failed", "driver_vector_result",
                   "driver_unclassified", "trusted_gate_validation_failed", "reviewed_program_changed", "reviewed_contract_changed",
                   "driver_contract", "driver_count", "driver_order", "driver_cancelled", "driver_prefetch_mismatch", "trusted_generated_failed", "trusted_inventory_failed",
                   "trusted_matrix_failed", "trusted_adapters_failed", "matrix_evidence_not_executable",
                   "matrix_rust_inventory_drift", "matrix_npm_inventory_drift", "matrix_python_inventory_drift",
                   "matrix_schema_invalid", "matrix_gap_set_mismatch", "reminders_stdout_limit",
                   "reminders_stderr_limit", "reminders_cancelled", "reminders_deadline",
                   "reminders_retained_pipes", "reminders_child_failed"}
        report["driverCode"] = driver.get("code") if driver.get("code") in allowed else "unclassified"
        identity = driver.get("adapter")
        if isinstance(identity, dict):
            expected = next((row for row in plan if row["capability"] == identity.get("capability")
                             and row["language"] == identity.get("language")), None)
            if expected:
                report["adapter"] = {key: expected[key] for key in ("capability", "language", "fixtureSha256")}
                report["knownVectorIds"] = expected["vectors"]
                failed_ids = [value for value in driver.get("failedVectorIds", [])
                              if isinstance(value, str) and value in expected["vectors"]]
                report["failedVectorIds"] = sorted(set(failed_ids))
                report["vectorAttribution"] = "exact-known-ids" if failed_ids else "adapter-suite-only"
                diagnostic = (project_vector_diagnostic(driver.get("diagnostic"), expected, failed_ids)
                              if stage == "real-conformance" else None)
                if diagnostic is not None:
                    report["diagnostic"] = diagnostic
        for entry in driver.get("compiler", []):
            if not isinstance(entry, dict) or not isinstance(entry.get("code"), str):
                continue
            kind, code = entry.get("kind"), entry["code"]
            if not ((kind == "rustc" and re.fullmatch(r"E[0-9]{4}", code))
                    or (kind == "typescript" and re.fullmatch(r"TS[0-9]{4,5}", code))
                    or (kind == "python" and code in (*PYTHON_TRACE_EXCEPTIONS, "FatalPythonError"))
                    or (kind == "child_exit" and re.fullmatch(r"-?[0-9]{1,3}", code))
                    or (kind == "python_fatal" and re.fullmatch(r"[A-Za-z_]{1,40}", code))
                    or (kind == "python_frame" and re.fullmatch(r"[A-Za-z0-9_./-]{1,80}:[0-9]{1,6}", code))):
                continue
            locations = [{key: value[key] for key in ("path", "line", "column")}
                         for value in entry.get("locations", []) if isinstance(value, dict)
                         and value.get("path") in inputs and type(value.get("line")) is int
                         and type(value.get("column")) is int and 0 <= value["line"] < 100000000
                         and 0 <= value["column"] < 100000000][:16]
            if len(report["compiler"]) < 32:
                report["compiler"].append({"kind": kind, "code": code, "locations": locations})
        for stream in ("stdout", "stderr"):
            count, digest = driver.get(stream + "Bytes"), driver.get(stream + "Sha256")
            if (type(count) is int and 0 <= count <= 4 * 1024**2 + 65536
                    and isinstance(digest, str) and re.fullmatch(r"[0-9a-f]{64}", digest)):
                report[stream + "Bytes"] = count
                report[stream + "Sha256"] = digest
        returncode = driver.get("terminatedReturncode", driver.get("returncode"))
        if type(returncode) is int:
            report["driverReturncode"] = returncode
    return report


def run(root, results, node, *, verify_node, environ=None):
    ambient = os.environ if environ is None else environ
    output = root / "test-results"
    evidence = {"schemaVersion": 1, "status": "failed", "stage": "admission", "code": "unclassified",
                "runtime_profile": TARGET, "services": {}, "publication": False, "cleanupVerified": False}
    commands = None
    owned_private = None
    stage = "admission"
    try:
        require(ambient.get("GITHUB_ACTIONS") == "true" and ambient.get("RUNNER_ENVIRONMENT") == "github-hosted"
                and ambient.get("OPENMATES_CI_ISOLATED") == "1", "github_runner_required")
        require(sys.version_info[:2] == (3, 12) and callable(verify_node), "python_or_node_attestation")
        require(sys.platform == "linux" and platform.machine() == "x86_64", "runner_architecture")
        validate_targets(json.loads(ambient.get("CI_SPECS_JSON", "[]")))
        source = git(root, "rev-parse", "HEAD")
        require(source == ambient.get("BUILD_COMMIT_SHA") and re.fullmatch(r"[0-9a-f]{40}", source)
                and git(root, "rev-parse", "HEAD^{tree}") == ambient.get("CI_CANDIDATE_TREE")
                and subprocess.run(["git", "symbolic-ref", "-q", "HEAD"], cwd=root, capture_output=True).returncode == 1,
                "source_identity")
        start, deadline = float(ambient["CI_SDK_STARTED_MONOTONIC"]), float(ambient["CI_SDK_DEADLINE_MONOTONIC"])
        require(math.isfinite(start) and math.isfinite(deadline) and abs(deadline - start - BUDGET) < 0.000001
                and start <= time.monotonic() < deadline, "deadline_identity")
        trust = load_trust_for_source(root, source, checkout=True, harness=ambient.get("CI_HARNESS_COMMIT"))
        verify_programs(root, trust)
        before = snapshot(root)
        require(before == source_inputs_from_git(root, source), "source_checkout_changed")
        evidence.update(source_commit=source, harness_commit=ambient.get("CI_HARNESS_COMMIT"),
                        run_id=ambient.get("GITHUB_RUN_ID"), inputs=before,
                        inputSetSha256=sha(json.dumps(before, sort_keys=True).encode()),
                        locks={name: before[name] for name in LOCKS})
        private_root = output / "ci-private"
        private_root.mkdir(mode=0o700, exist_ok=True)
        private_info = private_root.lstat()
        require(private_root.resolve() == private_root and stat.S_ISDIR(private_info.st_mode)
                and private_info.st_uid == os.getuid() and not private_info.st_mode & 0o077, "private_boundary")
        with tempfile.TemporaryDirectory(prefix="sdk-", dir=private_root) as temporary:
            private = Path(temporary)
            owned_private = private
            home = private / "home"
            home.mkdir(mode=0o700)
            temporary_files = private / "tmp"
            temporary_files.mkdir(mode=0o700)
            rustup, pnpm, npm = shutil.which("rustup"), shutil.which("pnpm"), shutil.which("npm")
            require(rustup and pnpm, "setup_tools_missing")
            require(npm, "npm_setup_missing")
            search_path = tool_search_path(node, rustup, pnpm, npm, sys.executable)
            env = {"PATH": search_path, "TMPDIR": str(temporary_files),
                   "OPENMATES_STATE_DIR": str(home / "state"),
                   "HOME": str(home), "LANG": "C.UTF-8", "CI": "true", "GITHUB_ACTIONS": "true",
                   "OPENMATES_CI_ISOLATED": "1", "RUNNER_ENVIRONMENT": "github-hosted",
                   "PYTHONNOUSERSITE": "1", "PIP_DISABLE_PIP_VERSION_CHECK": "1",
                   "RUSTUP_HOME": ambient.get("RUSTUP_HOME", str(Path.home() / ".rustup")),
                   "RUSTUP_TOOLCHAIN": "1.98.1", "CARGO_HOME": str(private / "cargo"),
                   "CARGO_TARGET_DIR": str(private / "target"), "CARGO_BUILD_JOBS": "2",
                   "CARGO_INCREMENTAL": "0", "CARGO_PROFILE_DEV_DEBUG": "0", "CARGO_PROFILE_TEST_DEBUG": "0"}
            commands = Commands(root, private, env, deadline)
            def step(name, command, seconds=2400):
                nonlocal stage
                stage = name
                if name in BUILD_STAGES:
                    require(snapshot(root) == before, "source_changed")
                if name == "sdk-gate-tooling":
                    require("scripts/tests/test_sdk_conformance_gate.py" in trust["programs"], "tooling_test_unpinned")
                    verify_programs(root, trust)
                    require(snapshot(root) == before, "source_changed")
                if name == "sdk-gate-tooling":
                    previous_plugin_policy = commands.env.get("PYTEST_DISABLE_PLUGIN_AUTOLOAD")
                    commands.env["PYTEST_DISABLE_PLUGIN_AUTOLOAD"] = "1"
                    try:
                        result = commands.run(name, command, seconds=seconds)
                    finally:
                        if previous_plugin_policy is None:
                            commands.env.pop("PYTEST_DISABLE_PLUGIN_AUTOLOAD", None)
                        else:
                            commands.env["PYTEST_DISABLE_PLUGIN_AUTOLOAD"] = previous_plugin_policy
                else:
                    result = commands.run(name, command, seconds=seconds)
                if name == "sdk-gate-tooling":
                    verify_programs(root, trust)
                    require(snapshot(root) == before, "source_changed")
                if name in BUILD_STAGES:
                    require(snapshot(root) == before, "source_changed")
                return result
            try:
                step("rust-toolchain", [rustup, "toolchain", "install", "1.98.1", "--profile", "minimal", "--component", "rustfmt"], 300)
                step("wasm-target", [rustup, "target", "add", "--toolchain", "1.98.1", "wasm32-unknown-unknown"], 300)
                # wasm-bindgen-cli must equal the locked wasm-bindgen crate; private root, never the checkout.
                bindgen = private / "bindgen"
                step("wasm-bindgen-install", ["cargo", "+1.98.1", "install", "wasm-bindgen-cli", "--version", "=" + BINDGEN_VERSION,
                                              "--locked", "--root", str(bindgen), "--target-dir", str(private / "bindgen-target")], 1200)
                env["PATH"] = str(bindgen / "bin") + os.pathsep + env["PATH"]
                step("python-environment", [sys.executable, "-m", "venv", str(private / "venv")], 60)
                python = str(private / "venv/bin/python")
                env["PYO3_PYTHON"] = python
                env["OPENMATES_SDK_CONFORMANCE_PYTHON"] = python
                step("node-dependencies", [pnpm, "install", "--frozen-lockfile"], 300)
                dependencies = tomllib.loads(regular(root / "packages/openmates-python/pyproject.toml").decode())["project"]["dependencies"]
                require(isinstance(dependencies, list) and all(isinstance(value, str) and len(value) <= 256
                        and not value.startswith("-") and "\n" not in value for value in dependencies), "sdk_dependency_contract")
                step("python-dependencies", [python, "-m", "pip", "install", "jsonschema", "pytest", "pyyaml", *dependencies], 300)
                for unit_stage in LIBRARY_UNIT_MANIFESTS:
                    step(unit_stage, library_unit_command(unit_stage))
                node_artifact = root / "frontend/packages/openmates-cli/native/linux-x64.node"
                python_artifact = root / "packages/openmates-python/openmates/_native.abi3.so"
                wasm_artifact = root / "frontend/packages/openmates-cli/wasm/openmates_sdk_bg.wasm"
                require(not node_artifact.exists() and not python_artifact.exists() and not wasm_artifact.exists(),
                        "preexisting_native_artifact")
                verify_node()
                step("napi-build", [python, "scripts/build_sdk_native.py", "--language", "npm", "--debug"])
                node_before = artifact(node_artifact)
                shutil.copyfile(node_artifact, private / "napi-preserved.node")
                (private / "napi-preserved.node").chmod(0o600)
                require(artifact(private / "napi-preserved.node")["sha256"] == node_before["sha256"], "napi_preservation")
                # The PyPI build backend stays pure setuptools; the PyO3 extension is
                # built explicitly into the package directory before the editable install.
                step("python-native-build", [python, "scripts/build_sdk_native.py", "--language", "python", "--debug"])
                step("python-binding-build", [python, "-m", "pip", "install", "-e", "packages/openmates-python"])
                # The editable source module must exist independently of the Cargo lib
                # that was overwritten by the Python feature build.
                python_before = artifact(python_artifact)
                shutil.copyfile(python_artifact, private / "python-preserved.so")
                (private / "python-preserved.so").chmod(0o600)
                require(artifact(private / "python-preserved.so")["sha256"] == python_before["sha256"], "python_preservation")
                # Portable npm artifact: privacy, task order and embed-version reconstruction.
                step("wasm-build", [python, "scripts/build_sdk_native.py", "--language", "wasm", "--debug"])
                wasm_before = wasm_artifact_identity(wasm_artifact)
                step("sdk-facade-build", [pnpm, "--filter", "openmates", "build:sdk"], 300)
                dist = {str(path.relative_to(root)): sha(regular(path))
                        for path in sorted((root / "frontend/packages/openmates-cli/dist").rglob("*")) if path.is_file()}
                require("frontend/packages/openmates-cli/dist/sdk-entry.js" in dist, "sdk_dist_missing")
                step("sdk-gate-tooling", [python, "-m", "pytest", "--noconftest", "-q", "-p", "no:cacheprovider", "scripts/tests/test_sdk_conformance_gate.py"], 60)
                verify_node()
                step("napi-load", [node, "-e", "const m=require(process.argv[1]);if(typeof m.privacy!=='function'||typeof m.taskOrder!=='function'||typeof m.NativeSessionClient?.prototype.chatMonitorOpen!=='function'||typeof m.NativeSessionClient?.prototype.completionRecoveryEnable!=='function')process.exit(1)", str(node_artifact)], 30)
                step("python-load", [python, "-c", "import pathlib,sys;import openmates._native as m;assert pathlib.Path(m.__file__).resolve()==pathlib.Path(sys.argv[1]);assert callable(m.privacy) and callable(m.task_order);assert callable(m.NativeSessionClient.chat_monitor_open) and callable(m.NativeSessionClient.completion_recovery_enable)", str(python_artifact)], 30)
                report = private / "gate.json"
                step("real-conformance", [python, str(Path(__file__).with_name("ci_sdk_conformance_exec.py")),
                                          str(root), str(report), str(deadline)], 1500)
                stage = "final-fences"
                verify_node()
                verify_programs(root, trust)
                require(before == snapshot(root) and source == git(root, "rev-parse", "HEAD"), "source_changed")
                require(node_before == artifact(node_artifact) and python_before == artifact(python_artifact)
                        and wasm_before == wasm_artifact_identity(wasm_artifact), "artifact_changed")
                require(dist == {str(path.relative_to(root)): sha(regular(path))
                                 for path in sorted((root / "frontend/packages/openmates-cli/dist").rglob("*")) if path.is_file()}, "dist_changed")
                gate = gate_receipt(root, json.loads(regular(report, 16 * 1024**2)), trust=trust)
                require(gate["packagedSdkV1"]["nativeSha256"] == node_before["sha256"], "gate_result_identity")
                evidence.update(gate=gate, launchTimings=launch_timing_diagnostics(private, trust["plan"]),
                                artifacts={"npm": node_before, "python": python_before, "wasm": wasm_before}, dist=dist,
                                loadIdentityVerified=True, sourceHeld=True, status="passed", stage="complete", code=None)
            except Exception:
                try:
                    evidence["diagnostics"] = failure_diagnostics(private, root, stage, before, trust["plan"])
                except Exception:
                    evidence["diagnostics"] = {"category": "diagnostic_unavailable", "rawUpload": False}
                raise
        evidence["cleanupVerified"] = True
    except Exception as error:
        evidence.update(status="failed", stage=stage, code=str(error) if isinstance(error, Refused) else "unclassified")
        # TemporaryDirectory owns all homes/logs/caches and removes them on unwind.
        evidence["cleanupVerified"] = owned_private is None or not owned_private.exists()
    finally:
        if commands is not None:
            evidence.update(steps=commands.steps, minimumFreeBytes=commands.minimum_free)
        write(output / "ci-sdk-conformance.json", evidence)
    results.append({"suite": TARGET, "exit_code": 0 if evidence["status"] == "passed" else 1,
                    "failed_stage": None if evidence["status"] == "passed" else evidence["stage"],
                    "failure_code": evidence["code"]})
