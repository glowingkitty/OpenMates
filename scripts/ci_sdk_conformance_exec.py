"""Trusted controller around the reviewed existing SDK aggregate and real drivers.

Candidate main()/aggregate JSON is never executed or accepted as an oracle.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
import re
import selectors
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import types
from concurrent.futures import ThreadPoolExecutor

try:
    from ci_sdk_conformance import (
        Refused,
        regular,
        require,
        sha,
        write,
        execution_plan,
        matrix_gaps,
        verify_programs,
        load_trust_for_source,
        git,
        compiler_diagnostics,
        snapshot,
        project_vector_diagnostic,
    )
except ModuleNotFoundError:
    from scripts.ci_sdk_conformance import (
        Refused,
        regular,
        require,
        sha,
        write,
        execution_plan,
        matrix_gaps,
        verify_programs,
        load_trust_for_source,
        git,
        compiler_diagnostics,
        snapshot,
        project_vector_diagnostic,
    )

LIMIT = 4 * 1024**2


def unique_failure_object(pairs):
    """Ambiguous duplicate fields cannot authorize a public diagnostic."""
    value = {}
    for key, item in pairs:
        if key in value:
            raise ValueError("duplicate failure field")
        value[key] = item
    return value


class Driver:
    def __init__(self, root, trust, plan, deadline):
        self.root, self.trust, self.plan, self.deadline = root, trust, plan, deadline
        self.launches = []
        self.failure = None
        self.inputs = {}
        self.started = time.monotonic()
        # Non-adapter launches (prebuild, packaging) timed by executor phase.
        self.steps = []
        self.phase = "driver"
        self.active = None
        # Called after timing changes so a killed stage still leaves durations.
        self.progress = None
        # Plan index -> Future of an adapter pre-run by AdapterPool.
        self.prefetched = {}
        # Set when a failure makes still-running pooled adapters irrelevant.
        self.stop = None

    def run(self, command, **options):
        """Time each admitted launch (public: durations only, no output)."""
        count, began = len(self.launches), time.monotonic()
        self.active = (count, began)
        if self.progress is not None:
            self.progress()
        status = "failed"
        try:
            result = self.launch(command, **options)
            status = "passed"
            return result
        finally:
            self.active = None
            if len(self.launches) > count:
                # A replayed pooled adapter keeps its own measured timing.
                if "elapsedSeconds" not in self.launches[-1]:
                    self.launches[-1]["startedOffsetSeconds"] = round(
                        began - self.started, 3
                    )
                    self.launches[-1]["elapsedSeconds"] = round(
                        time.monotonic() - began, 3
                    )
            else:
                self.steps.append(
                    {
                        "phase": self.phase,
                        "status": status,
                        "startedOffsetSeconds": round(began - self.started, 3),
                        "elapsedSeconds": round(time.monotonic() - began, 3),
                    }
                )
            if self.progress is not None:
                self.progress()

    def replay(self, index, command, *, timeout, env, check):
        """Return one pooled adapter's outcome at its sequential plan position.

        The pooled launch used this same Driver.launch path; replay only checks
        that the aggregate asked for exactly what was pre-run.
        """
        child, admitted, outcome = self.prefetched.pop(index).result()
        require(
            command == self.commands[index] and admitted == (timeout, env, check),
            "driver_prefetch_mismatch",
        )
        if len(child.launches) > index:
            self.launches.append(child.launches[index])
        if isinstance(outcome, BaseException):
            self.failure = child.failure
            raise outcome
        require(len(self.launches) == index + 1, "driver_count")
        return outcome

    def launch(
        self, command, *, cwd, capture_output, text, timeout, env=None, check=False
    ):
        # Only the three externally admitted fixed share adapters use this
        # separate owned lifecycle; every old dispatch path below stays literal.
        if (
            len(self.launches) < len(self.plan)
            and self.plan[len(self.launches)]["capability"]
            == "session.embeds.admitted-share-url.v1"
        ):
            try:
                from ci_sdk_share_dispatch import run_share
            except ModuleNotFoundError:
                from scripts.ci_sdk_share_dispatch import run_share
            return run_share(
                self,
                command,
                cwd=cwd,
                capture_output=capture_output,
                text=text,
                timeout=timeout,
                env=env,
                check=check,
            )
        # Only the three externally admitted fixed Workflow file adapters.
        if (
            len(self.launches) < len(self.plan)
            and self.plan[len(self.launches)]["capability"]
            == "work.project-workflow-file-sync.v1"
        ):
            try:
                from ci_sdk_workflow_dispatch import run_workflow
            except ModuleNotFoundError:
                from scripts.ci_sdk_workflow_dispatch import run_workflow
            return run_workflow(
                self,
                command,
                cwd=cwd,
                capture_output=capture_output,
                text=text,
                timeout=timeout,
                env=env,
                check=check,
            )
        require(cwd == self.root and capture_output and text, "driver_contract")
        if len(self.launches) in self.prefetched:
            return self.replay(
                len(self.launches), command, timeout=timeout, env=env, check=check
            )
        verify_programs(self.root, self.trust)
        identity = None
        if "--capability" in command:
            require(len(self.launches) < len(self.plan), "driver_count")
            identity = self.plan[len(self.launches)]
            require(command == self.commands[len(self.launches)], "driver_order")
            self.launches.append(
                {
                    "capability": identity["capability"],
                    "language": identity["language"],
                    "status": "started",
                    "commandSha256": sha(json.dumps(command).encode()),
                }
            )
        deadline = min(self.deadline, time.monotonic() + timeout)
        process = subprocess.Popen(
            command,
            cwd=cwd,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        outputs = {"stdout": bytearray(), "stderr": bytearray()}
        selector = selectors.DefaultSelector()
        selector.register(process.stdout, selectors.EVENT_READ, "stdout")
        selector.register(process.stderr, selectors.EVENT_READ, "stderr")
        try:
            while selector.get_map():
                require(time.monotonic() < deadline, "driver_deadline")
                require(self.stop is None or not self.stop.is_set(), "driver_cancelled")
                for key, _ in selector.select(
                    timeout=min(0.25, max(0, deadline - time.monotonic()))
                ):
                    chunk = os.read(key.fileobj.fileno(), 65536)
                    if not chunk:
                        selector.unregister(key.fileobj)
                    else:
                        outputs[key.data].extend(chunk)
                        require(len(outputs[key.data]) <= LIMIT, "driver_output_bound")
            process.wait(timeout=max(0.001, deadline - time.monotonic()))
            result = subprocess.CompletedProcess(
                command,
                process.returncode,
                outputs["stdout"].decode("utf-8"),
                outputs["stderr"].decode("utf-8"),
            )
            require(process.returncode == 0, "driver_failed")
            if identity:
                parsed = json.loads(result.stdout)
                actual = parsed.get("results", [])
                require(
                    parsed.get("capability") == identity["capability"]
                    and parsed.get("language") == identity["language"]
                    and parsed.get("fixtureSha256") == identity["fixtureSha256"]
                    and parsed.get("status") == "passed"
                    and isinstance(actual, list)
                    and len(actual) == len(identity["vectors"])
                    and all(
                        isinstance(row, dict) and row.get("status") == "passed"
                        for row in actual
                    )
                    and {row.get("id") for row in actual} == set(identity["vectors"]),
                    "driver_vector_result",
                )
                self.launches[-1]["status"] = "passed"
            verify_programs(self.root, self.trust)
            return result
        except Exception as error:
            failed_ids = []
            diagnostic = None
            if identity:
                try:
                    parsed = json.loads(
                        outputs["stdout"], object_pairs_hook=unique_failure_object
                    )
                    if (
                        isinstance(parsed, dict)
                        and parsed.get("capability") == identity["capability"]
                    ):
                        failed_ids = sorted(
                            {
                                value["id"]
                                for value in parsed.get("results", [])
                                if isinstance(value, dict)
                                and value.get("id") in identity["vectors"]
                                and value.get("status") == "failed"
                            }
                        )
                        if (
                            parsed.get("language") == identity["language"]
                            and parsed.get("fixtureSha256") == identity["fixtureSha256"]
                            and parsed.get("status") == "failed"
                        ):
                            diagnostic = project_vector_diagnostic(
                                parsed.get("diagnostic"), identity, failed_ids
                            )
                except (ValueError, TypeError):
                    pass
                if not failed_ids and identity["capability"] == "session.project-source-authoring.v1":
                    markers = re.findall(
                        rb"(?m)^source_case_failed:([a-z0-9-]{1,80})(?::[A-Za-z0-9_]{1,64})?$",
                        outputs["stderr"],
                    )
                    failed_ids = sorted({name.decode("ascii") for name in markers} & set(identity["vectors"]))
            code = (
                str(error)
                if isinstance(error, Refused)
                else "driver_deadline"
                if isinstance(error, subprocess.TimeoutExpired)
                else "driver_unclassified"
            )
            if code == "driver_failed" and identity and identity["capability"] == "session.settings-reminders-read":
                for line in outputs["stderr"].splitlines():
                    if line.startswith(b"reminders_gate_failed:") and len(line) < 70 and line.isascii():
                        code = line.removeprefix(b"reminders_gate_failed:").decode("ascii")
                        break
            self.failure = {
                "code": code,
                "adapter": {
                    key: identity[key] for key in ("capability", "language", "vectors")
                }
                if identity
                else "inventory",
                "returncode": process.poll(),
                "failedVectorIds": failed_ids,
                "stdoutBytes": len(outputs["stdout"]),
                "stderrBytes": len(outputs["stderr"]),
                "stdoutSha256": sha(outputs["stdout"]),
                "stderrSha256": sha(outputs["stderr"]),
                "compiler": compiler_diagnostics(
                    outputs["stderr"], self.root, self.inputs
                ),
            }
            if diagnostic is not None:
                self.failure["diagnostic"] = diagnostic
            raise
        finally:
            selector.close()
            if process.poll() is None:
                if (
                    identity is not None
                    and identity["capability"] == "session.settings-reminders-read"
                ):
                    # Verified fixed adapter owns a separate native process group.
                    # Failure remains failure; this grace permits only its cleanup.
                    process.terminate()
                    try:
                        process.wait(timeout=3)
                    except subprocess.TimeoutExpired:
                        process.kill()
                elif (
                    identity is not None
                    and identity["capability"] == "protocol.project-remote-crypto.v1"
                    and identity["language"] in ("rust", "npm", "python")
                    and command
                    == [
                        sys.executable,
                        "tests/sdk-conformance/runners/project-remote-crypto.py",
                        "--language",
                        identity["language"],
                        "--fixture",
                        str(
                            self.root
                            / "tests/sdk-conformance/fixtures/project-remote-crypto.json"
                        ),
                        "--capability",
                        "protocol.project-remote-crypto.v1",
                    ]
                ):
                    # Only this exact verified future gate owns its nested worker group.
                    # This grace is cleanup of a failed/partial launch, not acceptance time.
                    process.terminate()
                    try:
                        process.wait(timeout=3)
                    except subprocess.TimeoutExpired:
                        process.kill()
                elif (
                    identity is not None
                    and identity["capability"] == "session.initial-startup-sync.v1"
                    and identity["language"] in ("rust", "npm", "python")
                    and command
                    == [
                        sys.executable,
                        "tests/sdk-conformance/runners/session-initial-startup-sync-gate.py",
                        "--language",
                        identity["language"],
                        "--fixture",
                        str(
                            self.root
                            / "tests/sdk-conformance/fixtures/session-initial-startup-sync.json"
                        ),
                        "--capability",
                        "session.initial-startup-sync.v1",
                    ]
                ):
                    # Exact startup wrapper uses the maintained owned native group.
                    # Cleanup cannot turn any expired or failed launch into success.
                    process.terminate()
                    try:
                        process.wait(timeout=3)
                    except subprocess.TimeoutExpired:
                        process.kill()
                elif (
                    identity is not None
                    and identity["capability"]
                    == "session.ephemeral-metadata-startup.v1"
                    and identity["language"] in ("rust", "npm", "python")
                    and command
                    == [
                        sys.executable,
                        "tests/sdk-conformance/runners/session-ephemeral-metadata-gate.py",
                        "--language",
                        identity["language"],
                        "--fixture",
                        str(
                            self.root
                            / "tests/sdk-conformance/fixtures/session-ephemeral-metadata.json"
                        ),
                        "--capability",
                        "session.ephemeral-metadata-startup.v1",
                    ]
                ):
                    # Exact metadata gate retires its reserved native worker group.
                    # This grace only drains a failed launch; it grants no success.
                    process.terminate()
                    try:
                        process.wait(timeout=3)
                    except subprocess.TimeoutExpired:
                        process.kill()
                else:
                    process.kill()
            process.wait(timeout=3)
            if self.failure is not None:
                self.failure["terminatedReturncode"] = process.returncode
            process.stdout.close()
            process.stderr.close()
            # The outer owned stage group handles descendant cleanup on failure.


# Concurrency of real adapters (reviewed independence):
# - Every adapter is its own process tree started from the fixed plan command.
#   Its fixture peers and servers bind 127.0.0.1 port 0, durable stores live in
#   per-run mkdtemp/TemporaryDirectory/uuid temp paths, and fixtures are only
#   read, so adapters share no ports, files or peers.
# - Rust adapters share one prebuilt CARGO_TARGET_DIR; Cargo's own build lock
#   serializes the freshness check, and each binary then runs on its own.
# - SDK clients keep per-user state under HOME, TMPDIR and OPENMATES_STATE_DIR
#   (for example ~/.openmates/sdk-device-id written non-atomically by the npm
#   and Python clients, and fixed-name lock/journal roots under tmpdir()).
#   Every pooled adapter therefore gets its own fresh HOME, TMPDIR and
#   OPENMATES_STATE_DIR inside the stage's private TMPDIR; the stage
#   environment is otherwise passed through unchanged.
# - The share and Workflow file adapters install process-wide signal handlers
#   in their protected dispatch, which only the main thread may do. They stay
#   serial and run live on the main thread, in plan order.
# Every pooled adapter keeps its deadline, output limit, verify_programs and
# cleanup, because it runs through the unchanged Driver.launch path.
SERIAL_CAPABILITIES = frozenset(
    {"session.embeds.admitted-share-url.v1", "work.project-workflow-file-sync.v1"}
)
# Same arguments check_sdk_conformance.conformance() passes; replay refuses
# any difference, so the pooled run is exactly the launch the aggregate asks for.
ADAPTER_TIMEOUT = 600


def adapter_workers():
    """Pool size: the cores this runner process may actually use."""
    return max(1, len(os.sched_getaffinity(0)))


def adapter_environment():
    return {
        **os.environ,
        "OPENMATES_SDK_CONFORMANCE_PYTHON": sys.executable,
        "CARGO_INCREMENTAL": "0",
    }


ISOLATED_STATE = ("HOME", "TMPDIR", "OPENMATES_STATE_DIR")


def isolated_environment(env, index):
    """Same environment with fresh per-adapter user-state directories."""
    parent = env.get("TMPDIR") or tempfile.gettempdir()
    directory = Path(tempfile.mkdtemp(prefix=f"sdk-adapter-{index}-", dir=parent))
    isolated = dict(env)
    # A native crash in a pooled Python adapter dumps its Python frames to
    # stderr, where the driver projects tracked file:line frames only. This is
    # launch-only, like the user-state directories below.
    isolated["PYTHONFAULTHANDLER"] = "1"
    for name in ISOLATED_STATE:
        path = directory / name.lower()
        path.mkdir(mode=0o700)
        isolated[name] = str(path)
    return isolated


class AdapterPool:
    """Pre-run independent plan adapters on a bounded worker pool.

    Results are consumed only by Driver.replay, in plan order, so the gate
    output and the first reported failure stay deterministic.
    """

    def __init__(self, driver, workers):
        self.driver, self.workers = driver, workers
        self.lock = threading.Lock()
        self.state = {}
        self.stop = threading.Event()
        self.pool = ThreadPoolExecutor(
            max_workers=workers, thread_name_prefix="sdk-adapter"
        )

    def start(self):
        env = adapter_environment()
        for index, identity in enumerate(self.driver.plan):
            if identity["capability"] not in SERIAL_CAPABILITIES:
                self.driver.prefetched[index] = self.pool.submit(self.job, index, env)

    def job(self, index, env):
        parent = self.driver
        child = Driver(parent.root, parent.trust, parent.plan, parent.deadline)
        child.started, child.inputs = parent.started, parent.inputs
        child.commands, child.phase = parent.commands, "adapters"
        child.stop = self.stop
        # Positional placeholders: launch admits exactly plan[index].
        child.launches = [None] * index
        began = time.monotonic()
        with self.lock:
            self.state[index] = {"began": began, "status": "running"}
        self.progress()
        status = "failed"
        try:
            outcome = child.run(
                parent.commands[index],
                cwd=parent.root,
                capture_output=True,
                text=True,
                timeout=ADAPTER_TIMEOUT,
                env=isolated_environment(env, index),
            )
            status = "passed"
        except Exception as error:  # re-raised by Driver.replay at its plan position
            outcome = error
        with self.lock:
            self.state[index].update(status=status, elapsed=time.monotonic() - began)
        self.progress()
        # Replay compares the aggregate's call with the shared stage environment;
        # only the isolated user-state directories differ in the actual launch.
        return child, (ADAPTER_TIMEOUT, env, False), outcome

    def progress(self):
        if self.driver.progress is not None:
            self.driver.progress()

    def close(self):
        """Cancel queued adapters, stop running ones, wait for their cleanup."""
        self.stop.set()
        self.pool.shutdown(wait=True, cancel_futures=True)

    def snapshot(self):
        with self.lock:
            return {index: dict(value) for index, value in self.state.items()}


def launch_timings(driver, pool):
    """Names and durations only: no output, command, path or environment."""
    started = driver.started
    adapters = {}
    for index, value in (pool.snapshot() if pool else {}).items():
        row = {
            "status": value["status"],
            "startedOffsetSeconds": round(value["began"] - started, 3),
        }
        if "elapsed" in value:
            row["elapsedSeconds"] = round(value["elapsed"], 3)
        adapters[index] = row
    for index, record in enumerate(driver.launches):
        if record is not None and "elapsedSeconds" in record:
            adapters.setdefault(
                index,
                {
                    "status": "passed" if record["status"] == "passed" else "failed",
                    "startedOffsetSeconds": record["startedOffsetSeconds"],
                    "elapsedSeconds": record["elapsedSeconds"],
                },
            )
    steps = [dict(value) for value in driver.steps]
    active = driver.active
    if active is not None:
        index, began = active
        offset = round(began - started, 3)
        if (
            driver.phase == "adapters"
            and index < len(driver.plan)
            and index not in driver.prefetched
        ):
            adapters.setdefault(
                index, {"status": "running", "startedOffsetSeconds": offset}
            )
        else:
            steps.append(
                {
                    "phase": driver.phase,
                    "status": "running",
                    "startedOffsetSeconds": offset,
                }
            )
    return {
        "workers": pool.workers if pool else 1,
        "elapsedSeconds": round(time.monotonic() - started, 3),
        "steps": steps,
        "adapters": [
            {
                "planIndex": index,
                "capability": driver.plan[index]["capability"],
                "language": driver.plan[index]["language"],
                **adapters[index],
            }
            for index in sorted(adapters)
        ],
    }


# Literal `cargo run --example` coordinates inside the fixed Python gate runners.
RUNNER_EXAMPLE = re.compile(
    r'"--manifest-path",\s*(?:str\(ROOT\s*/\s*)?"(packages/[A-Za-z0-9_.-]+/Cargo\.toml)"\)?,'
    r'\s*"--example",\s*"([A-Za-z0-9_-]+)"'
)
EXAMPLE_MANIFEST = re.compile(r"packages/[A-Za-z0-9_.-]+/Cargo\.toml")
EXAMPLE_NAME = re.compile(r"[A-Za-z0-9_-]{1,128}")


def rust_example_targets(root, commands):
    """Every Rust example the fixed plan will `cargo run`, grouped per manifest.

    Sources: the plan's own `cargo run` adapters plus literal coordinates in the
    fixed Python gate runners the plan launches. Nothing here selects or skips
    an adapter; it only names what the adapters compile anyway.
    """
    targets = {}
    for command in commands:
        found = []
        if command[:2] == ["cargo", "run"]:
            found.append(
                (
                    command[command.index("--manifest-path") + 1],
                    command[command.index("--example") + 1],
                )
            )
        elif (
            len(command) > 1
            and command[0] == sys.executable
            and command[1].startswith("tests/sdk-conformance/runners/")
            and command[1].endswith(".py")
        ):
            found.extend(RUNNER_EXAMPLE.findall(regular(root / command[1]).decode()))
        for manifest, example in found:
            require(
                EXAMPLE_MANIFEST.fullmatch(manifest)
                and EXAMPLE_NAME.fullmatch(example)
                and (root / manifest).is_file(),
                "prebuild_target",
            )
            targets.setdefault(manifest, set()).add(example)
    return {manifest: sorted(names) for manifest, names in sorted(targets.items())}


def prebuild_rust_examples(driver):
    """Compile every plan example once per manifest INSIDE the bounded stage.

    Same dev profile, default features, --locked flag, private CARGO_HOME,
    CARGO_TARGET_DIR and environment as the later literal `cargo run --locked
    --example` adapters, which still re-check freshness and then execute the
    already built binaries. One invocation per manifest keeps each package's
    feature resolution identical to its `cargo run`. No adapter, vector,
    assertion or deadline changes; a compile failure fails this stage exactly
    as the first affected adapter would have.
    """
    jobs = str(max(1, min(4, os.cpu_count() or 1)))
    for manifest, examples in rust_example_targets(
        driver.root, driver.commands
    ).items():
        command = ["cargo", "build", "--quiet", "--locked", "--manifest-path", manifest]
        command += ["--jobs", jobs]
        for example in examples:
            command += ["--example", example]
        driver.run(
            command, cwd=driver.root, capture_output=True, text=True, timeout=1500
        )


def run_packaged_sdk_v1(driver, destination):
    """Fixed real package/native23 step INSIDE the existing bounded stage.

    No new capability launch, candidate aggregate, tool installation or skip.
    Driver/outer owned stage retain the same deadline/output/group cleanup.
    """
    root = driver.root
    package = root / "frontend/packages/openmates-cli"
    require(
        (package / "dist/sdk-session-v1-entry.js").is_file()
        and (package / "dist/sdk-session-v1-entry.d.ts").is_file(),
        "sdk_dist_missing",
    )
    npm = shutil.which("npm", path=os.environ.get("PATH", ""))
    require(npm, "npm_setup_missing")
    directory = destination.parent / "sdk-v1-package"
    directory.mkdir(mode=0o700)
    driver.run(
        [
            npm,
            "pack",
            str(package),
            "--ignore-scripts",
            "--json",
            "--pack-destination",
            str(directory),
        ],
        cwd=root,
        capture_output=True,
        text=True,
        timeout=120,
    )
    archives = list(directory.glob("*.tgz"))
    require(len(archives) == 1, "gate_result_identity")
    archive = archives[0]
    archive_hash = sha(regular(archive, 256 * 1024**2))
    native_hash = sha(regular(package / "native/linux-x64.node", 256 * 1024**2))
    output = destination.parent / "packaged-sdk-v1.json"
    driver.run(
        [
            sys.executable,
            str(root / "scripts/check_packaged_sdk_v1.py"),
            str(archive),
            "--output",
            str(output),
        ],
        cwd=root,
        capture_output=True,
        text=True,
        timeout=300,
    )
    value = json.loads(regular(output, LIMIT))
    require(
        sha(regular(archive, 256 * 1024**2)) == archive_hash
        and value.get("artifactSha256") == archive_hash
        and value.get("nativeSha256") == native_hash,
        "artifact_changed",
    )
    verify_programs(root, driver.trust)
    return value


def execute(root, destination, deadline):
    source = git(root, "rev-parse", "HEAD")
    trust = load_trust_for_source(root, source, checkout=True)
    verify_programs(root, trust)
    matrix = json.loads(regular(root / "config/sdk-capabilities.json"))
    plan = execution_plan(root, matrix)
    require(
        plan == trust["plan"] and matrix_gaps(matrix) == trust["gaps"],
        "reviewed_contract",
    )
    driver = Driver(root, trust, plan, deadline)
    driver.inputs = snapshot(root)
    # Execute immutable verified bytes; candidate __main__/JSON cannot replace
    # this call sequence. __file__ retains existing generator/path semantics.
    namespace = {
        "__file__": str(root / "scripts/check_sdk_conformance.py"),
        "__name__": "reviewed_sdk_gate",
    }
    code = regular(root / "scripts/check_sdk_conformance.py")
    require(
        sha(code) == trust["programs"]["scripts/check_sdk_conformance.py"],
        "program_changed",
    )
    exec(compile(code, namespace["__file__"], "exec"), namespace)
    driver.commands = [
        namespace["ADAPTER_OVERRIDES"].get(
            (row["language"], row["capability"]), namespace["RUNNERS"][row["language"]]
        )
        + ["--fixture", str(root / row["fixture"]), "--capability", row["capability"]]
        for row in plan
    ]
    namespace["subprocess"] = types.SimpleNamespace(run=driver.run)
    pool = None
    timings_lock = threading.Lock()

    def export_timings():
        # Rewritten after every timing change: an outer stage kill keeps them.
        with timings_lock:
            write(timings, launch_timings(driver, pool))

    timings = destination.with_name("driver-timings.json")
    driver.progress = export_timings
    phase = driver.phase = "prebuild"
    try:
        prebuild_rust_examples(driver)
        phase = driver.phase = "packaged"
        packaged = run_packaged_sdk_v1(driver, destination)
        phase = driver.phase = "generated"
        namespace["check_generated"](root)
        phase = driver.phase = "inventory"
        inventory = namespace["discover_inventory"](root)
        phase = driver.phase = "matrix"
        independently_derived_gaps = namespace["validate_matrix"](
            matrix, inventory, root
        )
        require(independently_derived_gaps == trust["gaps"], "independent_gap_set")
        phase = driver.phase = "adapters"
        pool = AdapterPool(driver, adapter_workers())
        pool.start()
        results = namespace["conformance"](matrix, root)
        require(
            not driver.prefetched
            and len(driver.launches) == len(plan)
            and all(row["status"] == "passed" for row in driver.launches),
            "drivers_not_executed",
        )
        pool.close()
        verify_programs(root, trust)
        write(
            destination,
            {
                "packagedSdkV1": packaged,
                "matrixSha256": sha(regular(root / "config/sdk-capabilities.json")),
                "openGaps": independently_derived_gaps,
                "releaseEligible": not independently_derived_gaps,
                "conformance": results,
                "actualLaunches": driver.launches,
                "trustedProgramsSha256": sha(
                    json.dumps(trust["programs"], sort_keys=True).encode()
                ),
                "expectedPlan": plan,
            },
        )
    except Exception as error:
        failure = driver.failure or {"code": "trusted_" + phase + "_failed"}
        if phase == "matrix" and isinstance(error, namespace.get("MatrixValidationError", ())):
            failure = {"code": error.code}
        elif phase == "matrix" and isinstance(error, namespace["jsonschema"].ValidationError):
            failure = {"code": "matrix_schema_invalid"}
        elif phase == "matrix" and isinstance(error, Refused) and str(error) == "independent_gap_set":
            failure = {"code": "matrix_gap_set_mismatch"}
        write(
            destination.with_name("driver-failure.json"),
            failure,
        )
        export_timings()
        if pool is not None:
            pool.close()
        raise
    finally:
        export_timings()


def main():
    try:
        require(len(sys.argv) == 4, "executor_arguments")
        execute(Path(sys.argv[1]), Path(sys.argv[2]), float(sys.argv[3]))
        return 0
    except Exception:
        # Public parent reads only the structured, closed private failure record.
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
