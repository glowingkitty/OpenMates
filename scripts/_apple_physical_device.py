#!/usr/bin/env python3
"""Queue-only commands for a single cable-connected iPhone or iPad."""
from __future__ import annotations

import base64
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
import types

POLICY_CODE = None
if POLICY_CODE is None:
    import _apple_repository_policy as policy
else:
    policy = types.ModuleType("_apple_repository_policy")
    exec(POLICY_CODE, policy.__dict__)

XCRUN = "/usr/bin/xcrun"
BUNDLE = "org.openmates.app"
ACTIONS = {"status", "install", "launch", "test", "test-without-building", "screenshot", "logs", "crash-logs",
           "import-app-diagnostics", "profile", "build-report", "symbolicate"}
TEST_ACTIONS = {"test", "test-without-building"}
TEST_SELECTOR = re.compile(r"OpenMates(?:UI)?Tests/[A-Za-z0-9_]+/test[A-Za-z0-9_]+")
# Binary UUID from a hang or crash report plus up to 80 image offsets.
SYMBOLICATE_SELECTOR = re.compile(r"([0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}):(\d{1,10}(?:,\d{1,10}){0,79})")
# Hang reports carry spindumps and often exceed 2 MB; a cable pull must return
# all recent OpenMates reports so they can be grouped by top frames.
MAX_DIAGNOSTIC_BYTES = 12 * 1024 * 1024
MAX_DIAGNOSTIC_REPORTS = 60
MAX_DIAGNOSTIC_TOTAL_BYTES = 96 * 1024 * 1024
DIAGNOSTIC_FILENAME = re.compile(r"[a-zA-Z0-9_.-]+\.(ips|hang|spin|crash)(?:\.ca\.synced)?", re.I)


def validate_request(request: dict) -> dict:
    """Keep arbitrary commands, paths, simulator destinations and device IDs out of the protocol."""
    required = {"repo", "commit", "action", "device", "selector", "job"}
    if not isinstance(request, dict) or set(request) - {"signing"} != required:
        raise ValueError("Invalid physical-device request fields")
    if not all(isinstance(request[key], str) for key in required):
        raise ValueError("Invalid physical-device request values")
    if request["action"] not in ACTIONS or request["device"] not in {"iphone", "ipad"}:
        raise ValueError("Unknown physical-device action or target family")
    if not re.fullmatch(r"[a-f0-9]{40}", request["commit"]) or not re.fullmatch(r"[a-f0-9]{8}", request["job"]):
        raise ValueError("A published commit and queue job are required")
    selector = request["selector"]
    if request["action"] in TEST_ACTIONS:
        valid = TEST_SELECTOR.fullmatch(selector)
    elif request["action"] == "build-report":
        valid = re.fullmatch(r"[a-f0-9]{8}", selector)
    elif request["action"] == "symbolicate":
        valid = SYMBOLICATE_SELECTOR.fullmatch(selector)
    else:
        valid = not selector
    if not valid:
        raise ValueError("Use an exact OpenMates XCTest selector for tests or a job ID for build-report")
    if "signing" in request:
        signing_flags(request["signing"])
    return request


def signing_flags(signing: dict) -> list[str]:
    if not isinstance(signing, dict) or set(signing) != {"api_key_path", "api_key_id", "api_issuer_id"}:
        raise ValueError("Invalid App Store Connect key configuration")
    raw_path, key_id, issuer_id = (signing[key] for key in ("api_key_path", "api_key_id", "api_issuer_id"))
    if not all(isinstance(value, str) for value in (raw_path, key_id, issuer_id)):
        raise ValueError("Invalid App Store Connect key configuration")
    path = Path(raw_path)
    roots = (Path.home() / ".appstoreconnect", Path.home() / "private_keys")
    if ".." in path.parts or path.suffix != ".p8" or not any(path.is_relative_to(root) for root in roots):
        raise ValueError("App Store Connect key must be stored in a configured Mac key directory")
    if not all(re.fullmatch(r"[a-zA-Z0-9-]{1,64}", value) for value in (key_id, issuer_id)):
        raise ValueError("Invalid App Store Connect signing identifiers")
    return ["-authenticationKeyPath", raw_path, "-authenticationKeyID", key_id, "-authenticationKeyIssuerID", issuer_id]


def wired_device(devices: list[dict], family: str) -> dict:
    matches = []
    for device in devices:
        connection = device.get("connectionProperties", {})
        hardware = device.get("hardwareProperties", {})
        properties = device.get("deviceProperties", {})
        product = hardware.get("productType") or properties.get("productType") or ""
        if connection.get("transportType") == "wired" and product.lower().startswith(family):
            matches.append(device)
    if len(matches) != 1:
        raise ValueError(f"Expected one cable-connected {family}, found {len(matches)}")
    return matches[0]


def command(argv: list[str], cwd: Path, env: dict, timeout: int = 60) -> subprocess.CompletedProcess:
    return subprocess.run(argv, cwd=cwd, env=env, capture_output=True, timeout=timeout, check=False)


def run_checked(argv: list[str], cwd: Path, env: dict, log: Path, timeout: int = 60) -> None:
    with log.open("ab") as output:
        result = subprocess.run(argv, cwd=cwd, env=env, stdout=output, stderr=subprocess.STDOUT,
                                timeout=timeout, check=False)
    if result.returncode:
        raise ValueError(f"{Path(argv[0]).name} failed (exit {result.returncode}); see private queue log")


EXTRA_ROOTS: list = []  # the SSD build folder when a data root is configured


def make_directory(root: Path, path: Path) -> Path:
    policy.require_descendant(path, [root, *EXTRA_ROOTS])
    if path.is_symlink():
        raise policy.ScopeError("Physical-device output symlink refused")
    path.mkdir(mode=0o700, exist_ok=True)
    return policy.canonical_directory(path)


def checked_id(value: str) -> str:
    if not isinstance(value, str) or not re.fullmatch(r"[A-Fa-f0-9-]{15,64}", value):
        raise ValueError("Apple did not report a valid physical device identifier")
    return value


def pnpm_command(source: Path, env: dict) -> list[str]:
    pnpm = shutil.which("pnpm", path=env["PATH"])
    if pnpm:
        return [pnpm]
    for candidate in (Path.home() / "Library/pnpm/pnpm", Path.home() / ".local/share/pnpm/pnpm"):
        if os.access(candidate, os.X_OK):
            return [str(candidate)]
    manager = json.loads((source / "package.json").read_text()).get("packageManager", "")
    version = re.fullmatch(r"pnpm@(\d+\.\d+\.\d+)(?:\+.*)?", manager)
    if version is None:
        raise ValueError("The published source does not pin pnpm")
    package = "pnpm@" + version.group(1)
    corepack = shutil.which("corepack", path=env["PATH"])
    if corepack:
        return [corepack, package]
    npm = shutil.which("npm", path=env["PATH"])
    if npm:
        return [npm, "exec", "--yes", package, "--"]
    raise ValueError("No pnpm, Corepack or npm is available on the Mac")


def build_report(lane: Path, evidence_job: str) -> None:
    evidence = policy.canonical_directory(lane / evidence_job) / "device.log"
    if evidence.is_symlink() or not evidence.is_file():
        raise ValueError("The physical-device build log is unavailable")
    errors = []
    failed_commands = 0
    with evidence.open(encoding="utf-8", errors="replace") as log:
        for line in log:
            if "The following build commands failed" in line:
                failed_commands = 6
            if not failed_commands and not re.search(
                r"(^|\s)(?:fatal )?error:|failed (?:to|with)|\*\* BUILD FAILED|No profiles for|command not found|"
                r"No such file|errSec|User interaction is not allowed|keychain|unable to build chain|"
                r"^\s*(?:Command \S+|\S+Compile\S*) .*(?:failed|nonzero)|signal \d|Killed|"
                r"\*\* TEST (?:FAILED|SUCCEEDED|EXECUTE FAILED)|Testing failed|Test Case .* (?:failed|skipped)|"
                r"XCTAssert|XCTSkip|Failing tests|Testing cancelled",
                line, re.I
            ):
                continue
            failed_commands = max(0, failed_commands - 1)
            line = re.sub(r'(?:/[^\s"\']+)+', '<path>', line.strip())
            line = re.sub(r'\b[A-Fa-f0-9-]{15,64}\b|\S+@\S+', '<redacted>', line)
            line = line[:380]
            if line and line not in errors:
                errors.append(line)
                del errors[:-20]
    print(json.dumps({"build_errors": errors[-20:]}), flush=True)


def export_app_diagnostics(reports: Path, *, airdrop: bool = False) -> None:
    """Return only OpenMates reports from the cable copy or recent manual export."""
    candidates = []
    copied_files = 0
    inventory = []
    paths = reports.iterdir() if airdrop else reports.rglob("*")
    for path in paths:
        if path.is_symlink() or not path.is_file():
            continue
        policy.require_descendant(path, [reports])
        copied_files += 1
        info = path.stat()
        if len(inventory) < 400:
            inventory.append({"name": path.name[:120], "bytes": info.st_size})
        if not DIAGNOSTIC_FILENAME.fullmatch(path.name):
            continue
        if not 0 < info.st_size <= MAX_DIAGNOSTIC_BYTES:
            continue
        named_for_app = bool(re.match(r"(?:UIKit-runloop-|ExcUserFault_)?OpenMates[-_.]", path.name, re.I))
        if airdrop and (
            time.time() - info.st_ctime > 3600 or
            (not named_for_app and not re.match(r"(?:UIKit|hang|spin|watchdog)[-_.]", path.name, re.I))
        ):
            continue
        with path.open("rb") as report:
            header = report.read(8192)
        if (named_for_app or re.search(rb"\borg\.openmates\.app\b(?!\.)", header)
                or re.search(rb"^(?:Command|Process):[ \t]+OpenMates(?:[ \t]+\[|\r?$)", header, re.M)):
            candidates.append((info.st_mtime, path))
    exported_bytes = 0
    for _, path in sorted(candidates, reverse=True)[:MAX_DIAGNOSTIC_REPORTS]:
        exported_bytes += path.stat().st_size
        if exported_bytes > MAX_DIAGNOSTIC_TOTAL_BYTES:
            break
        print(json.dumps({"app_diagnostic_name": path.name,
                          "app_diagnostic_data": base64.b64encode(path.read_bytes()).decode("ascii")}), flush=True)
    evidence = {"app_diagnostics_found": len(candidates)}
    if not airdrop:
        evidence["device_diagnostics_copied"] = copied_files
        evidence["device_diagnostics_inventory"] = inventory
    print(json.dumps(evidence), flush=True)


def symbol_candidates(root: Path, lane: Path) -> list[Path]:
    """Mach-O files whose symbols this Mac kept: device-lane Debug builds and archive dSYMs."""
    found = list(lane.glob("*/DerivedData/Build/Products/Debug-iphoneos/OpenMates.app/OpenMates.debug.dylib"))
    found += list(lane.glob("*/DerivedData/Build/Products/Debug-iphoneos/OpenMates.app/OpenMates"))
    for base in (Path.home() / "Library/Developer/Xcode/Archives", lane.parent):
        if base.is_dir():
            found += list(base.glob("**/OpenMates.app.dSYM/Contents/Resources/DWARF/*"))
    return [path for path in found if path.is_file() and not path.is_symlink()]


def text_vmaddr(binary: Path, env: dict) -> int:
    listing = subprocess.run([XCRUN, "otool", "-l", str(binary)], capture_output=True, text=True,
                             env=env, timeout=120, check=True).stdout
    segment = re.search(r"segname __TEXT\s+vmaddr (0x[0-9a-f]+)", listing)
    return int(segment.group(1), 16) if segment else 0


def symbolicate(root: Path, lane: Path, selector: str) -> None:
    """Resolve report offsets against the kept build whose Mach-O UUID matches (read-only)."""
    uuid, offsets = SYMBOLICATE_SELECTOR.fullmatch(selector).groups()
    env = {**os.environ, "DEVELOPER_DIR": "/Applications/Xcode.app/Contents/Developer"}
    for binary in symbol_candidates(root, lane):
        uuids = subprocess.run([XCRUN, "dwarfdump", "--uuid", str(binary)], capture_output=True, text=True,
                               env=env, timeout=120, check=False).stdout.upper()
        if uuid not in uuids:
            continue
        base = text_vmaddr(binary, env)
        values = [int(value) for value in offsets.split(",")]
        names = subprocess.run([XCRUN, "atos", "-o", str(binary), "-arch", "arm64", "-l", hex(base),
                                *[hex(base + value) for value in values]],
                               capture_output=True, text=True, env=env, timeout=300, check=True).stdout.splitlines()
        for value, name in zip(values, names):
            print(json.dumps({"symbol_offset": value, "symbol": name[:400]}), flush=True)
        print(json.dumps({"symbolicated": len(values), "binary_kind": binary.parent.name if binary.suffix else "dsym"}),
              flush=True)
        return
    print(json.dumps({"symbolicated": 0, "reason": "no kept build matches the UUID",
                      "candidates_checked": len(symbol_candidates(root, lane))}), flush=True)


def run(root: Path, request: dict) -> None:
    output = policy.build_output_dir(root)  # DataRootError when the configured SSD is missing
    EXTRA_ROOTS[:] = [] if output == root / "build" else [output]
    # build_output_dir already verified and created the external cache root.
    # Only its children go through the descendant-only write check.
    parent = output if EXTRA_ROOTS else make_directory(root, output)
    lane = make_directory(root, parent / "physical-device")
    if request["action"] == "build-report":
        build_report(lane, request["selector"])
        return
    if request["action"] == "symbolicate":
        symbolicate(root, lane, request["selector"])
        return
    if request["action"] == "import-app-diagnostics":
        export_app_diagnostics(policy.canonical_directory(Path.home() / "Downloads"), airdrop=True)
        return
    job = policy.exclusive_directory(lane / request["job"])
    home = Path.home()
    tool_paths = [home / ".local/bin", home / ".cargo/bin", home / "Library/pnpm",
                  Path("/opt/homebrew/bin"), Path("/usr/local/bin")]
    env = {**os.environ, "TMPDIR": str(make_directory(root, job / "tmp")),
           "DEVELOPER_DIR": "/Applications/Xcode.app/Contents/Developer",
           "PATH": os.pathsep.join([*map(str, tool_paths), os.environ.get("PATH", "/usr/bin:/bin")])}
    inventory = job / "inventory.json"
    result = command([XCRUN, "devicectl", "list", "devices", "--json-output", str(inventory)], root, env)
    if result.returncode:
        raise ValueError(f"Apple device discovery failed (exit {result.returncode})")
    family = request["device"]
    device = wired_device(json.loads(inventory.read_text())["result"]["devices"], family)
    properties = device.get("deviceProperties", {})
    pairing = device.get("connectionProperties", {}).get("pairingState")
    developer_mode = properties.get("developerModeStatus")
    print(json.dumps({"transport": "wired", "device": family, "paired": pairing == "paired",
                      "developer_mode": developer_mode == "enabled", "os_version": properties.get("osVersionNumber")}),
          flush=True)
    action = request["action"]
    if action == "status":
        return
    if pairing != "paired" or developer_mode != "enabled":
        raise ValueError("The cabled device must be trusted and Developer Mode enabled")

    identifier = checked_id(device.get("identifier"))
    udid = checked_id(device.get("hardwareProperties", {}).get("udid"))
    log = job / "device.log"
    device_cli = [XCRUN, "devicectl", "device"]
    if action == "launch":
        run_checked([*device_cli, "process", "launch", "--device", identifier, BUNDLE], root, env, log)
        return
    if action == "screenshot":
        tool = shutil.which("idevicescreenshot", path=env["PATH"])
        if not tool:
            raise ValueError("No CLI screenshot tool is installed; capture in Xcode Device Hub")
        proof = job / "screenshot.png"
        run_checked([tool, "-u", udid, str(proof)], root, env, log)
        if not proof.is_file() or not 8 <= proof.stat().st_size <= 16 * 1024 * 1024:
            raise ValueError("The physical-device screenshot is missing or exceeds the size limit")
        image = proof.read_bytes()
        if not image.startswith(b"\x89PNG\r\n\x1a\n"):
            raise ValueError("The physical-device screenshot is not PNG")
        print(json.dumps({"screenshot_png": base64.b64encode(image).decode("ascii")}), flush=True)
        return
    if action == "logs":
        run_checked(["/usr/bin/log", "collect", "--device-udid", udid, "--last", "5m", "--output",
                     str(job / "device.logarchive")], root, env, log, 120)
        return
    if action == "crash-logs":
        reports = make_directory(root, job / "crash-reports")
        run_checked([*device_cli, "copy", "from", "--device", identifier, "--domain-type", "systemCrashLogs",
                     "--source", ".", "--destination", str(reports)], root, env, log, 120)
        export_app_diagnostics(reports)
        return
    if action == "profile":
        trace = job / "OpenMates.trace"
        print("stage=record_openmates_time_profile duration_seconds=30", flush=True)
        run_checked([XCRUN, "xctrace", "record", "--device", udid, "--template", "Time Profiler",
                     "--attach", "OpenMates", "--time-limit", "30s", "--output", str(trace)],
                    root, env, log, 120)
        run_checked([XCRUN, "xctrace", "export", "--input", str(trace), "--toc",
                     "--output", str(job / "trace-tables.xml")], root, env, log, 60)
        return

    commit = request["commit"]
    work = make_directory(root, lane / commit)
    source = work / "source"
    git = ["/usr/bin/git", "-c", "core.hooksPath=/dev/null"]
    if not source.exists():
        run_checked([*git, "fetch", "origin", "dev"], root, env, log, 120)
        run_checked([*git, "merge-base", "--is-ancestor", commit, "FETCH_HEAD"], root, env, log)
        # The Mac disk policy removes old commit folders (physical-device-builds); forget their
        # worktree registrations first. `prune` only drops entries whose folder is already gone.
        run_checked([*git, "worktree", "prune"], root, env, log, 60)
        run_checked([*git, "worktree", "add", "--detach", str(source), commit], root, env, log, 240)
    policy.require_descendant(source, [root, *EXTRA_ROOTS])
    policy.canonical_directory(source)
    identity = command([*git, "rev-parse", "HEAD"], source, env)
    if identity.returncode or identity.stdout.decode().strip() != commit:
        raise ValueError("Physical-device checkout does not match the requested commit")
    clean = command([*git, "status", "--porcelain", "--untracked-files=no"], source, env)
    if clean.returncode or clean.stdout:
        raise ValueError("Physical-device checkout contains tracked local changes")

    derived = make_directory(root, work / "DerivedData")
    env.update({"COREPACK_HOME": str(make_directory(root, lane / "corepack-cache")),
                "npm_config_cache": str(make_directory(root, lane / "npm-cache"))})
    xcode = [XCRUN, "xcodebuild", "-project", "apple/OpenMates.xcodeproj", "-scheme", "OpenMates_iOS",
             "-configuration", "Debug", "-destination", f"platform=iOS,id={udid}",
             "-derivedDataPath", str(derived), "-allowProvisioningUpdates", "-allowProvisioningDeviceRegistration",
             "ENABLE_USER_SCRIPT_SANDBOXING=NO"]
    if "signing" in request:
        xcode.extend(signing_flags(request["signing"]))
    # Reuse the release's unattended Keychain setup on the same Mac. The code
    # is from the exact published checkout selected above.
    prepare_signing = (
        "import sys; sys.path.insert(0,sys.argv[1]); "
        "from apple_testflight_release import prepare_build_keychain; "
        "print('build_keychain_prepared=' + str(prepare_build_keychain()).lower())"
    )
    run_checked([sys.executable, "-I", "-B", "-c", prepare_signing, str(source / "scripts")],
                source, env, log, 120)
    hosted_keychain = Path.home() / "Library/Keychains/openmates-build.keychain-db"
    if hosted_keychain.is_file():
        identities = command(["/usr/bin/security", "find-identity", "-v", "-p", "codesigning", str(hosted_keychain)],
                             source, env)
        if identities.returncode == 0 and b"Apple Development:" in identities.stdout:
            xcode.append(f"OTHER_CODE_SIGN_FLAGS=--keychain {hosted_keychain}")
    if action != "test-without-building":
        pnpm = pnpm_command(source, env)
        store = make_directory(root, lane / "pnpm-store")
        print("stage=web_dependencies", flush=True)
        run_checked([*pnpm, "install", "--frozen-lockfile", "--ignore-scripts", "--store-dir", str(store)],
                    source, env, log, 600)
        ui = source / "frontend" / "packages" / "ui"
        run_checked([*pnpm, "run", "build:tokens"], ui, env, log, 180)
        run_checked([*pnpm, "run", "build:translations"], ui, env, log, 180)
        run_checked([sys.executable, "apple/WhistleBridge/prepare-build.py", "--fetch"], source, env, log, 600)
    if action == "install":
        print("stage=build_signed_ios_app", flush=True)
        run_checked([*xcode, "build"], source, env, log, 3600)
        app = derived / "Build" / "Products" / "Debug-iphoneos" / "OpenMates.app"
        policy.require_descendant(app, [root, *EXTRA_ROOTS])
        service = app / "PlugIns" / "OpenMatesNotificationService.appex" / "Info.plist"
        if not service.is_file():
            raise ValueError("The built iOS app is missing its notification service extension")
        print("stage=install_ios_app_with_notification_extension", flush=True)
        run_checked([*device_cli, "install", "app", "--device", identifier, str(app)], root, env, log, 300)
        run_checked([*device_cli, "process", "launch", "--device", identifier, BUNDLE], root, env, log, 120)
        return
    selector = request["selector"]
    result = ["-only-testing:" + selector, "-resultBundlePath", str(job / "result.xcresult"),
              "-parallel-testing-enabled", "NO"]
    if selector.startswith("OpenMatesUITests/"):
        if action == "test":
            run_checked([*xcode, "-only-testing:" + selector, "build-for-testing"], source, env, log, 3600)
        products = derived / "Build" / "Products"
        run_checked([sys.executable, "scripts/ci_apple.py", "keep-recordings", str(products)],
                    source, env, log)
        run_checked([XCRUN, "xcodebuild", "test-without-building", "-destination", f"platform=iOS,id={udid}",
                     "-xctestrun", str(products / "OpenMates_recorded.xctestrun"), *result],
                    source, env, log, 3600)
    else:
        run_checked([*xcode, *result, action], source, env, log, 3600)


def main() -> int:
    try:
        raw = sys.stdin.read(4097)
        if len(raw) > 4096:
            raise ValueError("Physical-device request is too large")
        request = validate_request(json.loads(raw))
        root = policy.verify_checkout(request["repo"], "OpenMates")
        run(root, request)
        action = request["action"]
        print(json.dumps({"status": "ok", "action": action}), flush=True)
    except policy.DataRootError as exc:
        print(json.dumps({"status": "failed", "detail": str(exc)}), flush=True)
        return 1
    except policy.ScopeError:
        print(json.dumps({"status": "scope_stop"}), flush=True)
        return 77
    except (OSError, ValueError, KeyError, subprocess.TimeoutExpired) as exc:
        details = str(exc) if type(exc) is ValueError else type(exc).__name__
        print(json.dumps({"status": "failed", "detail": details}), flush=True)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
