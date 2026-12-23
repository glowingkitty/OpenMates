#!/usr/bin/env python3
"""Build, upload, and verify one unified OpenMates TestFlight release.

The workflow is deliberately receipt based. Re-running the same command skips a
completed stage only after its input fingerprint and output artifacts still
match. It never deletes DerivedData, archives, simulators, or installed apps.
"""

from __future__ import annotations

import argparse
import fcntl
import hashlib
import json
import os
import plistlib
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterable, Sequence

import apple_remote
import apple_watch_thinned_size


REPO_ROOT = Path(__file__).resolve().parents[1]
PROJECT_PATH = REPO_ROOT / "apple" / "OpenMates.xcodeproj"
PROJECT_SPEC = REPO_ROOT / "apple" / "project.yml"
BUNDLE_ID = "org.openmates.app"
TEAM_ID_PATTERN = re.compile(r"(?m)^\s*DEVELOPMENT_TEAM:\s*[\"']?([^\s\"']+)")
VERSION_PATTERN = re.compile(r"(?m)^\s*MARKETING_VERSION:\s*[\"']?([^\s\"']+)")
BUILD_PATTERN = re.compile(r"(?m)^\s*CURRENT_PROJECT_VERSION:\s*(\d+)")
SOURCE_INPUTS = (
    "scripts/apple_testflight_release.py",
    "scripts/apple_watch_thinned_size.py",
    "package.json",
    "pnpm-lock.yaml",
    "apple/project.yml",
    "apple/LocalModelBridge",
    "apple/WhistleBridge",
    # The shared Rust core and its Apple bindings; Cargo build caches stay out.
    "Cargo.toml",
    "Cargo.lock",
    "packages/openmates-apple-bindings/Cargo.toml",
    "packages/openmates-apple-bindings/uniffi.toml",
    "packages/openmates-apple-bindings/uniffi-bindgen.rs",
    "packages/openmates-apple-bindings/build-xcframework.sh",
    "packages/openmates-apple-bindings/local-runtime-symbols.txt",
    "packages/openmates-apple-bindings/src",
    "packages/openmates-rust/Cargo.toml",
    "packages/openmates-rust/src",
    "apple/OpenMatesCore",
    "frontend/packages/chatCategoryTheme.ts",
    "apple/OpenMates.xcodeproj",
    "apple/OpenMates",
    "apple/OpenMatesShared",
    "apple/OpenMatesNotificationService",
    "apple/OpenMatesNotificationContent",
    "apple/OpenMatesShareExtension",
    "apple/OpenMatesShareExtensionMacOS",
    "apple/OpenMatesWatch",
    "apple/OpenMatesWatchExtension",
    "apple/OpenMatesWidget",
    "apple/AppIcon",
    "frontend/packages/ui/package.json",
    "frontend/packages/ui/scripts/build-translations.js",
    "frontend/packages/ui/scripts/build-tokens.js",
    "frontend/packages/ui/static/images/mates",
    "frontend/packages/ui/src/demo_chats/data/example_chats",
    "frontend/packages/ui/src/i18n/sources",
    "frontend/packages/ui/src/i18n/locales",
    "frontend/packages/ui/src/tokens",
)
SOURCE_EXCLUDED_PARTS = {"xcuserdata", ".DS_Store", "__pycache__"}
PROJECT_PATH_PATTERN = re.compile(r"^\s*(?:-\s*)?path:\s*([^#]+?)\s*(?:#.*)?$")
RECEIPT_SCHEMA = 1
DEFAULT_MIN_FREE_GB = 12.0
DEFAULT_TIMEOUT_SECONDS = 45 * 60
DEFAULT_POLL_SECONDS = 30
VALID_PROCESSING_STATE = "VALID"
FAILED_PROCESSING_STATES = {"FAILED", "INVALID"}


QUEUE_WORKER_ENV = "MAC_TESTFLIGHT_QUEUE_WORKER"  # set by scripts/mac_testflight_queue.py for its own steps

class ReleaseError(RuntimeError):
    """An expected, actionable release failure."""


def prepare_build_keychain(home: Path | None = None) -> bool:
    """Unlock the existing signing keychain for unattended Xcode archives."""
    home = home or Path.home()
    password_path = home / ".config/openmates/apple-build-keychain-password"
    keychain = home / "Library/Keychains/openmates-build.keychain-db"
    if not password_path.is_file() or not keychain.is_file():
        return False
    password = password_path.read_text(encoding="utf-8").strip()
    if not password:
        raise ReleaseError("Apple build keychain password file is empty")
    commands = (
        ("unlock", ["security", "unlock-keychain", "-p", password, str(keychain)]),
        ("keep unlocked", ["security", "set-keychain-settings", "-lut", "21600", str(keychain)]),
        ("permit codesign", [
            "security", "set-key-partition-list", "-S", "apple-tool:,apple:,codesign:",
            "-s", "-k", password, str(keychain),
        ]),
    )
    for label, command in commands:
        result = subprocess.run(command, capture_output=True, text=True, timeout=90)
        if result.returncode:
            raise ReleaseError(f"Could not {label} Apple build keychain (exit {result.returncode})")
    return True


@dataclass(frozen=True)
class ProjectSettings:
    version: str
    configured_build: int
    team_id: str


@dataclass(frozen=True)
class Credentials:
    key_path: Path
    key_id: str
    issuer_id: str

    def environment(self) -> dict[str, str]:
        return {
            "APP_STORE_CONNECT_API_KEY_PATH": str(self.key_path),
            "APP_STORE_CONNECT_API_KEY_ID": self.key_id,
            "APP_STORE_CONNECT_API_ISSUER_ID": self.issuer_id,
        }

    def xcode_arguments(self) -> list[str]:
        return [
            "-authenticationKeyPath", str(self.key_path),
            "-authenticationKeyID", self.key_id,
            "-authenticationKeyIssuerID", self.issuer_id,
        ]


@dataclass(frozen=True)
class BuildRecord:
    identifier: str
    version: str
    build_number: int
    processing_state: str
    platform: str


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def read_project_settings(path: Path = PROJECT_SPEC) -> ProjectSettings:
    text = path.read_text(encoding="utf-8")
    version = VERSION_PATTERN.search(text)
    build = BUILD_PATTERN.search(text)
    team = TEAM_ID_PATTERN.search(text)
    if not version or not build or not team:
        raise ReleaseError(f"Could not read release settings from {path.relative_to(REPO_ROOT)}")
    return ProjectSettings(version.group(1), int(build.group(1)), team.group(1))


def project_external_inputs(repo_root: Path = REPO_ROOT) -> list[str]:
    project_spec = repo_root / "apple" / "project.yml"
    if not project_spec.is_file():
        raise ReleaseError("Apple project specification is missing")
    apple_root = (repo_root / "apple").resolve()
    external: set[str] = set()
    for line in project_spec.read_text(encoding="utf-8").splitlines():
        match = PROJECT_PATH_PATTERN.match(line)
        if not match:
            continue
        raw = match.group(1).strip().strip('"').strip("'")
        candidate = (apple_root / raw).resolve()
        try:
            candidate.relative_to(repo_root.resolve())
        except ValueError as exc:
            raise ReleaseError(f"Apple project input escapes the repository: {raw}") from exc
        try:
            candidate.relative_to(apple_root)
            continue
        except ValueError:
            pass
        if not candidate.exists():
            raise ReleaseError(f"External Apple project input is missing: {raw}")
        external.add(candidate.relative_to(repo_root.resolve()).as_posix())
    return sorted(external)


def source_files(repo_root: Path = REPO_ROOT) -> list[Path]:
    files: set[Path] = set()
    for relative in (*SOURCE_INPUTS, *project_external_inputs(repo_root)):
        candidate = repo_root / relative
        if candidate.is_file():
            files.add(candidate)
            continue
        if not candidate.is_dir():
            raise ReleaseError(f"Apple release input is missing: {relative}")
        for path in candidate.rglob("*"):
            if not path.is_file() or any(part in SOURCE_EXCLUDED_PARTS for part in path.relative_to(repo_root).parts):
                continue
            files.add(path)
    return sorted(files, key=lambda item: item.as_posix())


def source_content_identity(repo_root: Path = REPO_ROOT) -> dict[str, object]:
    digest = hashlib.sha256()
    count = 0
    for path in source_files(repo_root):
        if not path.is_file():
            continue
        relative = path.relative_to(repo_root).as_posix()
        digest.update(relative.encode("utf-8") + b"\0")
        digest.update(bytes.fromhex(sha256_file(path)))
        count += 1
    return {"content_sha256": digest.hexdigest(), "file_count": count}


def source_identity(repo_root: Path = REPO_ROOT) -> dict[str, object]:
    head = subprocess.run(
        ["git", "rev-parse", "HEAD"], cwd=repo_root,
        capture_output=True, text=True, check=False,
    )
    if head.returncode != 0:
        raise ReleaseError("Could not determine the source commit")
    content = source_content_identity(repo_root)
    return {
        "commit": head.stdout.strip(),
        **content,
    }


def archive_paths(release_dir: Path) -> dict[str, Path]:
    return {
        "ios": release_dir / "OpenMates-iOS.xcarchive",
        "macos": release_dir / "OpenMates-macOS.xcarchive",
    }


def load_plist(path: Path) -> dict[str, object]:
    try:
        with path.open("rb") as handle:
            value = plistlib.load(handle)
    except (OSError, plistlib.InvalidFileException) as exc:
        raise ReleaseError(f"Invalid or missing plist: {path}") from exc
    if not isinstance(value, dict):
        raise ReleaseError(f"Expected a plist dictionary: {path}")
    return value


def require_equal(actual: object, expected: object, label: str) -> None:
    if actual != expected:
        raise ReleaseError(f"{label} mismatch: expected {expected!r}, found {actual!r}")


def archive_identity(path: Path, platform: str) -> dict[str, object]:
    app = path / "Products" / "Applications" / "OpenMates.app"
    if platform == "macos":
        app_info = app / "Contents" / "Info.plist"
        executable = app / "Contents" / "MacOS" / "OpenMates"
        extra_files: list[Path] = []
    else:
        app_info = app / "Info.plist"
        executable = app / "OpenMates"
        watch_apps = sorted((app / "Watch").glob("*.app"))
        if len(watch_apps) != 1:
            raise ReleaseError("iOS archive must contain exactly one Watch companion app")
        watch_info = watch_apps[0] / "Info.plist"
        watch_plist = load_plist(watch_info)
        watch_executable_name = str(watch_plist.get("CFBundleExecutable") or "")
        extra_files = [watch_info, watch_apps[0] / watch_executable_name]
    required_files = [path / "Info.plist", app_info, executable, *extra_files]
    missing = [item for item in required_files if not item.is_file()]
    if missing:
        raise ReleaseError(f"Archive identity files are missing: {missing[0]}")
    digest = hashlib.sha256()
    file_count = 0
    total_bytes = 0
    for item in sorted(path.rglob("*"), key=lambda entry: entry.relative_to(path).as_posix()):
        relative = item.relative_to(path).as_posix()
        if item.is_symlink():
            digest.update(b"link\0" + relative.encode("utf-8") + b"\0" + os.readlink(item).encode("utf-8") + b"\0")
            continue
        if not item.is_file():
            continue
        size = item.stat().st_size
        digest.update(b"file\0" + relative.encode("utf-8") + b"\0" + str(size).encode("ascii") + b"\0")
        digest.update(bytes.fromhex(sha256_file(item)))
        file_count += 1
        total_bytes += size
    try:
        display_path = str(path.relative_to(REPO_ROOT))
    except ValueError:
        display_path = str(path)
    return {
        "path": display_path,
        "file_count": file_count,
        "total_bytes": total_bytes,
        "tree_sha256": digest.hexdigest(),
    }


def validate_archive(path: Path, platform: str, version: str, build_number: int) -> dict[str, object]:
    archive_info = load_plist(path / "Info.plist")
    properties = archive_info.get("ApplicationProperties")
    if not isinstance(properties, dict):
        raise ReleaseError(f"Archive ApplicationProperties missing: {path}")
    require_equal(properties.get("CFBundleIdentifier"), BUNDLE_ID, f"{platform} bundle ID")
    require_equal(properties.get("CFBundleShortVersionString"), version, f"{platform} marketing version")
    require_equal(str(properties.get("CFBundleVersion")), str(build_number), f"{platform} build number")
    architectures = set(properties.get("Architectures") or [])
    if platform == "macos":
        require_equal(architectures, {"arm64", "x86_64"}, "macOS archive architectures")
    elif "arm64" not in architectures:
        raise ReleaseError("iOS archive does not contain arm64")

    app = path / "Products" / "Applications" / "OpenMates.app"
    app_info_path = app / ("Contents/Info.plist" if platform == "macos" else "Info.plist")
    app_info = load_plist(app_info_path)
    require_equal(app_info.get("CFBundleIdentifier"), BUNDLE_ID, f"{platform} app bundle ID")
    require_equal(app_info.get("CFBundleShortVersionString"), version, f"{platform} app version")
    require_equal(str(app_info.get("CFBundleVersion")), str(build_number), f"{platform} app build")

    if platform == "ios":
        watch_apps = sorted((app / "Watch").glob("*.app"))
        if len(watch_apps) != 1:
            raise ReleaseError("iOS archive must contain exactly one Watch companion app")
        watch = load_plist(watch_apps[0] / "Info.plist")
        require_equal(watch.get("CFBundleIdentifier"), "org.openmates.app.watch", "Watch bundle ID")
        require_equal(watch.get("WKCompanionAppBundleIdentifier"), BUNDLE_ID, "Watch companion bundle ID")
        require_equal(watch.get("CFBundleShortVersionString"), version, "Watch marketing version")
        require_equal(str(watch.get("CFBundleVersion")), str(build_number), "Watch build number")
        # ITMS-90389: App Store Connect rejects a Watch app over 75 MB after thinning
        # (iOS build 101: 76-77 MB). Fail above the 70 MB bound before any upload.
        size = apple_watch_thinned_size.measure(watch_apps[0])
        limit = apple_watch_thinned_size.LIMIT_MB * apple_watch_thinned_size.MB
        print(f"stage=watch-thinned-size bytes={size['thinned_bytes']} limit_mb={apple_watch_thinned_size.LIMIT_MB:g}")
        if int(size["thinned_bytes"]) > limit:
            raise ReleaseError(
                f"Watch app is {int(size['thinned_bytes']) / apple_watch_thinned_size.MB:.1f} MB after thinning; "
                f"the release limit is {apple_watch_thinned_size.LIMIT_MB:g} MB (App Store Connect rejects over 75 MB)"
            )
    return archive_identity(path, platform)


def release_fingerprint(source: dict[str, object], version: str, build_number: int, export_sha: str) -> str:
    payload = {
        "source": source,
        "version": version,
        "build_number": build_number,
        "export_options_sha256": export_sha,
    }
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode("utf-8")).hexdigest()


def receipt_path(release_dir: Path, stage: str) -> Path:
    return release_dir / "receipts" / f"{stage}.json"


def read_receipt(release_dir: Path, stage: str, fingerprint: str) -> dict[str, object] | None:
    path = receipt_path(release_dir, stage)
    if not path.is_file():
        return None
    try:
        receipt = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    if receipt.get("schema") != RECEIPT_SCHEMA or receipt.get("fingerprint") != fingerprint:
        return None
    return receipt


def write_receipt(release_dir: Path, stage: str, fingerprint: str, details: dict[str, object]) -> None:
    path = receipt_path(release_dir, stage)
    path.parent.mkdir(parents=True, exist_ok=True)
    receipt = {
        "schema": RECEIPT_SCHEMA,
        "stage": stage,
        "status": "complete",
        "fingerprint": fingerprint,
        "completed_at": datetime.now(timezone.utc).isoformat(),
        **details,
    }
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(receipt, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    temporary.replace(path)


def validate_export_options(path: Path, team_id: str) -> str:
    options = load_plist(path)
    required = {
        "destination": "upload",
        "manageAppVersionAndBuildNumber": False,
        "method": "app-store-connect",
        "teamID": team_id,
        "testFlightInternalTestingOnly": True,
        "uploadSymbols": True,
    }
    for key, expected in required.items():
        require_equal(options.get(key), expected, f"ExportOptions {key}")
    return sha256_file(path)


def find_export_options(release_dir: Path, explicit: Path | None) -> Path:
    candidates: list[Path] = []
    if explicit:
        candidates.append(explicit)
    candidates.extend([
        release_dir / "ExportOptions.plist",
        release_dir / "ExportOptions-iOS.plist",
        release_dir / "ExportOptions-macOS.plist",
    ])
    candidates.extend(
        sorted(
            (REPO_ROOT / ".runtime").glob("testflight-build-*/ExportOptions-iOS.plist"),
            key=lambda item: item.stat().st_mtime,
            reverse=True,
        )
    )
    for candidate in candidates:
        if candidate.is_file():
            return candidate.resolve()
    raise ReleaseError("No existing ExportOptions plist found; pass --export-options")


def credentials_from_options(args: argparse.Namespace, *, required: bool) -> Credentials | None:
    local_config = apple_remote.load_local_config()
    options = apple_remote.app_store_connect_api_options(args, local_config)
    present = [bool(value) for value in options.values()]
    if any(present) and not all(present):
        apple_remote.require_app_store_connect_api_options(options, "apple_testflight_release")
    if not all(present):
        if required:
            apple_remote.require_app_store_connect_api_options(options, "apple_testflight_release")
        return None
    key_path = Path(str(options["api_key_path"])).expanduser().resolve()
    if not getattr(args, "dry_run", False) and not key_path.is_file():
        raise ReleaseError("App Store Connect API key file does not exist")
    return Credentials(key_path, str(options["api_key_id"]), str(options["api_issuer_id"]))


def run_logged(command: Sequence[str], log_path: Path, timeout: int = DEFAULT_TIMEOUT_SECONDS) -> None:
    log_path.parent.mkdir(parents=True, exist_ok=True)
    with log_path.open("w", encoding="utf-8") as log:
        result = subprocess.run(
            list(command), cwd=REPO_ROOT, stdout=log, stderr=subprocess.STDOUT,
            text=True, timeout=timeout, check=False,
        )
    if result.returncode == 0:
        return
    lines = log_path.read_text(encoding="utf-8", errors="replace").splitlines()[-30:]
    for line in lines:
        print(line[:500], file=sys.stderr)
    log_label = log_path.relative_to(REPO_ROOT) if log_path.is_relative_to(REPO_ROOT) else log_path.name
    raise ReleaseError(f"Command failed; bounded tail shown, full log: {log_label}")


def whistle_prepare_command() -> list[str]:
    # Release builds always use the preparer's offline default. Fetching is an
    # explicit, separate preparation command and is never an archive fallback.
    return [sys.executable, "apple/WhistleBridge/prepare-build.py"]


def prepare_whistle_inputs(release_dir: Path) -> None:
    log_path = release_dir / "prepare-whistle.log"
    print("stage=prepare-whistle status=started log=prepare-whistle.log")
    try:
        run_logged(whistle_prepare_command(), log_path, timeout=10 * 60)
    except ReleaseError as error:
        raise ReleaseError(
            "Whistle offline preparation failed; inspect prepare-whistle.log. "
            "Reconstruct the pinned cache explicitly with python3 apple/WhistleBridge/prepare-build.py --fetch before retrying."
        ) from error
    try:
        result = json.loads(log_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise ReleaseError("Whistle preparation did not produce a valid verification report") from error
    platforms = ["iphoneos", "iphonesimulator", "watchos"]
    packages = result.get("receipts") if isinstance(result, dict) else None
    if (not isinstance(result, dict) or result.get("verified") is not True
            or result.get("offline") is not True or result.get("platforms") != platforms
            or not isinstance(packages, dict) or set(packages) != set(platforms)):
        raise ReleaseError("Whistle offline preparation report is incomplete")
    if any(not isinstance(packages[name], dict) or packages[name].get("platform") != name
           or packages[name].get("nativeActivationAllowed") is not True for name in platforms):
        raise ReleaseError("Whistle preparation report contains an invalid platform package")
    inputs = {name: sha256_file(REPO_ROOT / "apple/WhistleBridge" / name) for name in
              ("prepare-build.py", "prepare.py", "whistle-assets.lock.json")}
    fingerprint = hashlib.sha256(json.dumps(inputs, sort_keys=True).encode("utf-8")).hexdigest()
    write_receipt(release_dir, "prepare-whistle", fingerprint, {"offline": True, "inputs": inputs, "packages": packages})
    print("stage=prepare-whistle status=complete platforms=iphoneos,iphonesimulator,watchos")


def generate_release_inputs(release_dir: Path) -> None:
    package = "frontend/packages/ui"
    commands = (
        ("translations", ["npm", "--prefix", package, "run", "build:translations"]),
        ("tokens", ["npm", "--prefix", package, "run", "build:tokens"]),
    )
    for name, command in commands:
        if name == "translations":
            outputs = list((REPO_ROOT / package / "src/i18n/locales").glob("*.json"))
        else:
            swift = REPO_ROOT / package / "src/tokens/generated/swift"
            outputs = [swift / filename for filename in (
                "ColorTokens.generated.swift", "TypographyTokens.generated.swift", "SpacingTokens.generated.swift",
                "GradientTokens.generated.swift", "Tokens.generated.swift", "IconMapping.generated.swift",
                "ComponentTokens.generated.swift",
            )]
        unchanged_candidates = {}
        for output in outputs:
            if output.is_file() and not output.is_symlink():
                stat = output.stat()
                unchanged_candidates[output] = (output.read_bytes(), stat.st_dev, stat.st_ino, stat.st_mtime_ns)
        print(f"stage=generate-{name} status=started log=generate-{name}.log")
        run_logged(command, release_dir / f"generate-{name}.log", timeout=10 * 60)
        # Generators overwrite these known Apple inputs even when their content
        # is unchanged. Restore only the same file's byte-identical mtime so a
        # tooling-only archive retry can use Xcode's validated incremental work.
        # Changed/new/replaced/deleted outputs keep their new state, and archive
        # fingerprints still hash all generated content after generation.
        for output, (content, device, inode, mtime) in unchanged_candidates.items():
            if output.is_file() and not output.is_symlink():
                stat = output.stat()
                if (stat.st_dev, stat.st_ino) == (device, inode) and output.read_bytes() == content:
                    os.utime(output, ns=(stat.st_atime_ns, mtime))
        print(f"stage=generate-{name} status=complete")


def archive_command(platform: str, release_dir: Path, build_number: int, team_id: str, credentials: Credentials | None) -> list[str]:
    path = archive_paths(release_dir)[platform]
    command = [
        "xcodebuild", "-project", str(PROJECT_PATH.relative_to(REPO_ROOT)),
        "-scheme", "OpenMates_iOS" if platform == "ios" else "OpenMates_macOS",
        "-configuration", "Release",
        "-destination", "generic/platform=iOS" if platform == "ios" else "generic/platform=macOS",
        "-archivePath", str(path),
        "-derivedDataPath", str(release_dir / ("ios-derived" if platform == "ios" else "mac-derived")),
        "-allowProvisioningUpdates",
        f"DEVELOPMENT_TEAM={team_id}", f"CURRENT_PROJECT_VERSION={build_number}",
        # Cargo needs the bridge sources and its configured toolchain/cache paths.
        "ENABLE_USER_SCRIPT_SANDBOXING=NO",
        # Keep the actual Swift compiler serial as well as Xcode's build queue.
        # Release WMO otherwise defaults to eight backend threads, which can
        # exhaust memory and swap space on the 8 GB release Mac.
        "-jobs", "1",
        "SWIFT_USE_PARALLEL_WHOLE_MODULE_OPTIMIZATION=NO",
        "SWIFT_USE_PARALLEL_WMO_TARGETS=NO",
        "OTHER_SWIFT_FLAGS=$(inherited) -j1 -num-threads 1",
    ]
    if credentials:
        command[command.index(f"DEVELOPMENT_TEAM={team_id}"):command.index(f"DEVELOPMENT_TEAM={team_id}")] = credentials.xcode_arguments()
    if platform == "macos":
        # Limit concurrent universal-architecture Swift compiles on 8 GB Macs.
        # With signing disabled Xcode otherwise expands this to empty in Info.plist.
        command.extend(["ARCHS=arm64 x86_64", "ONLY_ACTIVE_ARCH=NO", "CODE_SIGNING_ALLOWED=NO",
                        f"AppIdentifierPrefix={macos_app_identifier_prefix(team_id)}"])
    command.append("archive")
    return command


def export_command(platform: str, release_dir: Path, export_options: Path, credentials: Credentials | None) -> list[str]:
    command = [
        "xcodebuild", "-exportArchive",
        "-archivePath", str(archive_paths(release_dir)[platform]),
        "-exportPath", str(release_dir / f"{platform}-upload"),
        "-exportOptionsPlist", str(export_options),
        "-allowProvisioningUpdates",
    ]
    if credentials:
        command.extend(credentials.xcode_arguments())
    return command


def run_build_listing(credentials: Credentials) -> list[BuildRecord]:
    env = {**os.environ, **credentials.environment()}
    command = [
        sys.executable, "-c", apple_remote.APP_STORE_BUILDS_SCRIPT,
        BUNDLE_ID, "50", "0", "en-US", "1",
    ]
    result = subprocess.run(command, cwd=REPO_ROOT, env=env, capture_output=True, text=True, timeout=120, check=False)
    if result.returncode != 0:
        raise ReleaseError("App Store Connect build lookup failed")
    records: list[BuildRecord] = []
    pattern = re.compile(
        r"^build=(\S+) appVersion=(\S+) buildNumber=(\d+) "
        r"processingState=(\S+) uploadedDate=\S+ platform=(\S+) train=\S+$"
    )
    for line in result.stdout.splitlines():
        match = pattern.match(line)
        if match:
            records.append(BuildRecord(match.group(1), match.group(2), int(match.group(3)), match.group(4), match.group(5)))
    if "build_scan=complete" not in result.stdout:
        raise ReleaseError("App Store Connect did not complete the build scan")
    return records


def platform_record(records: Iterable[BuildRecord], version: str, build_number: int, platform: str) -> BuildRecord | None:
    expected = "IOS" if platform == "ios" else "MAC_OS"
    return next(
        (item for item in records if item.version == version and item.build_number == build_number and item.platform == expected),
        None,
    )


def prove_existing_upload(
    existing: BuildRecord,
    receipt: dict[str, object] | None,
    platform: str,
    *,
    archive_path: Path | None = None,
    archive_identity_value: dict[str, object] | None = None,
) -> dict[str, object]:
    if not receipt:
        raise ReleaseError(
            f"App Store Connect already has {platform} build {existing.build_number}, "
            "but this source fingerprint has no upload receipt; choose another build number"
        )
    receipt_build_id = receipt.get("build_id")
    if receipt_build_id:
        if receipt_build_id != existing.identifier:
            raise ReleaseError(
                f"App Store Connect {platform} build ID does not match the source-bound upload receipt"
            )
    else:
        archive_hash = (archive_identity_value or {}).get("tree_sha256")
        if (
            receipt.get("upload_provenance") != "xcarchive_distribution"
            or not archive_hash
            or receipt.get("archive_tree_sha256") != archive_hash
            or archive_path is None
            or not archive_reports_successful_upload(archive_path, existing.build_number)
        ):
            raise ReleaseError(
                f"App Store Connect {platform} build has no matching build ID or proven xcarchive upload receipt"
            )
    if existing.platform != ("IOS" if platform == "ios" else "MAC_OS"):
        raise ReleaseError(
            f"App Store Connect build platform does not match the {platform} upload receipt"
        )
    return {
        "build_id": existing.identifier,
        "upload_accepted": True,
        "observed_in_app_store_connect": True,
    }


def next_build_number(records: Iterable[BuildRecord]) -> int:
    values = [record.build_number for record in records]
    result = max(values, default=0) + 1
    if result > 9999:
        raise ReleaseError("App Store Connect build number range is exhausted")
    return result


def ensure_disk_space(path: Path, minimum_gb: float) -> None:
    free = shutil.disk_usage(path).free
    if free < minimum_gb * 1024 ** 3:
        raise ReleaseError(f"Insufficient disk space: {free / 1024 ** 3:.1f} GiB free, {minimum_gb:.1f} GiB required")


def acquire_release_lock(release_dir: Path):
    release_dir.mkdir(parents=True, exist_ok=True)
    handle = (release_dir / ".release.lock").open("a+", encoding="utf-8")
    try:
        fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError as exc:
        handle.close()
        raise ReleaseError(f"Another TestFlight process holds the release lock for {release_dir.name}") from exc
    return handle


def archive_reports_successful_upload(path: Path, build_number: int) -> bool:
    info = load_plist(path / "Info.plist")
    distributions = info.get("Distributions") or []
    return any(
        str(item.get("uploadedBuildNumber")) == str(build_number)
        and isinstance(item.get("uploadEvent"), dict)
        and item["uploadEvent"].get("state") == "success"
        for item in distributions
        if isinstance(item, dict)
    )


def preserve_stale_archive(path: Path, release_dir: Path, platform: str) -> Path:
    stale_dir = release_dir / "stale"
    stale_dir.mkdir(parents=True, exist_ok=True)
    suffix = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    target = stale_dir / f"{path.name}.{suffix}.{platform}"
    counter = 1
    while target.exists():
        target = stale_dir / f"{path.name}.{suffix}.{platform}.{counter}"
        counter += 1
    path.rename(target)
    return target


def signed_entitlements(bundle: Path) -> dict[str, object]:
    result = subprocess.run(
        ["codesign", "-d", "--entitlements", ":-", str(bundle)],
        capture_output=True, check=False,
    )
    raw = result.stdout if b"<?xml" in result.stdout else result.stderr
    start = raw.find(b"<?xml")
    if result.returncode != 0 or start < 0:
        raise ReleaseError(f"Could not inspect signed entitlements for {bundle.name}")
    try:
        value = plistlib.loads(raw[start:])
    except Exception as exc:
        raise ReleaseError(f"Invalid signed entitlements for {bundle.name}") from exc
    if not isinstance(value, dict):
        raise ReleaseError(f"Signed entitlements are not a dictionary for {bundle.name}")
    return value


def macos_app_identifier_prefix(team_id: str) -> str:
    """This unsigned archive pipeline explicitly uses the configured team prefix.

    App Identifier Prefix and Team ID can differ for other Apple accounts. Here
    the same explicit prefix must feed Xcode Info.plist expansion and our ad hoc
    entitlements; final signed entitlements are checked against that contract.
    """
    if not re.fullmatch(r"[A-Z0-9]+", team_id):
        raise ReleaseError("macOS archive requires a concrete configured signing team")
    return f"{team_id}."


def validate_macos_shared_keychain(bundle: Path, entitlements: dict[str, object], team_id: str) -> None:
    info = load_plist(bundle / "Contents" / "Info.plist")
    prefix = macos_app_identifier_prefix(team_id)
    expected = f"{prefix}{BUNDLE_ID}"
    if info.get("OpenMatesKeychainAccessGroup") != expected:
        raise ReleaseError(f"macOS {bundle.name} OpenMatesKeychainAccessGroup must equal {expected}")
    granted = entitlements.get("keychain-access-groups")
    if not isinstance(granted, list) or expected not in granted:
        raise ReleaseError(f"macOS {bundle.name} configured shared keychain group is not granted by its entitlements")
    # Ad hoc stamping has no signing-team entitlement; distribution signing does.
    signed_team = entitlements.get("com.apple.developer.team-identifier")
    if signed_team is not None and signed_team != team_id:
        raise ReleaseError(f"macOS {bundle.name} signing team does not match the configured team")
    signed_identifier = entitlements.get("com.apple.application-identifier")
    if signed_identifier is not None and signed_identifier != f"{prefix}{info.get('CFBundleIdentifier')}":
        raise ReleaseError(f"macOS {bundle.name} signed App Identifier Prefix does not match the archive configuration")


def validate_ios_notification_extensions(app: Path, app_entitlements: dict[str, object]) -> None:
    """Prove the source-bound archive contains usable private reply extensions."""
    app_info = load_plist(app / "Info.plist")
    group = app_info.get("OpenMatesKeychainAccessGroup")
    app_grants = app_entitlements.get("keychain-access-groups")
    if (not isinstance(group, str) or not group.endswith(f".{BUNDLE_ID}")
            or "$" in group or not isinstance(app_grants, list) or group not in app_grants):
        raise ReleaseError("iOS app is missing its resolved shared notification keychain group")
    for name, suffix, point in (
        ("OpenMatesNotificationService", "notification-service", "com.apple.usernotifications.service"),
        ("OpenMatesNotificationContent", "notification-content", "com.apple.usernotifications.content-extension"),
    ):
        bundle = app / "PlugIns" / f"{name}.appex"
        info = load_plist(bundle / "Info.plist")
        require_equal(info.get("CFBundleIdentifier"), f"{BUNDLE_ID}.{suffix}", f"{name} bundle ID")
        for key in ("CFBundleShortVersionString", "CFBundleVersion"):
            require_equal(info.get(key), app_info.get(key), f"{name} {key}")
        require_equal(info.get("OpenMatesKeychainAccessGroup"), group, f"{name} shared keychain group")
        extension = info.get("NSExtension")
        if not isinstance(extension, dict) or extension.get("NSExtensionPointIdentifier") != point:
            raise ReleaseError(f"{name} has an invalid notification extension point")
        if name == "OpenMatesNotificationContent":
            attributes = extension.get("NSExtensionAttributes")
            if (not isinstance(attributes, dict)
                    or attributes.get("UNNotificationExtensionCategory") != "OPENMATES_CHAT_MESSAGE"
                    or attributes.get("UNNotificationExtensionUserInteractionEnabled") is not True):
                raise ReleaseError("iOS notification reply extension must be interactive and message-only")
        signed = signed_entitlements(bundle)
        grants = signed.get("keychain-access-groups")
        groups = signed.get("com.apple.security.application-groups")
        if (not isinstance(grants, list) or group not in grants
                or not isinstance(groups, list) or "group.org.openmates.app.shared" not in groups):
            raise ReleaseError(f"{name} is missing shared notification keychain or app-group entitlements")


def validate_release_entitlements(path: Path, platform: str, team_id: str | None = None) -> None:
    app = path / "Products" / "Applications" / "OpenMates.app"
    entitlements = signed_entitlements(app)
    if platform == "ios":
        associated = entitlements.get("com.apple.developer.associated-domains") or []
        groups = entitlements.get("com.apple.security.application-groups") or []
        if "webcredentials:openmates.org" not in associated or "group.org.openmates.app.shared" not in groups:
            raise ReleaseError("iOS archive is missing passkey or app-group entitlements")
        validate_shared_link_domains(associated)
        validate_ios_notification_extensions(app, entitlements)
        return
    extension = app / "Contents" / "PlugIns" / "OpenMatesShareExtension_macOS.appex"
    extension_entitlements = signed_entitlements(extension)
    associated = entitlements.get("com.apple.developer.associated-domains") or []
    if "webcredentials:app.dev.openmates.org" not in associated:
        raise ReleaseError("macOS app archive is missing the dev passkey associated domain")
    validate_shared_link_domains(associated)
    if entitlements.get("com.apple.security.app-sandbox") is not True:
        raise ReleaseError("macOS app archive is missing the App Sandbox entitlement")
    if entitlements.get("com.apple.developer.aps-environment") != "production":
        raise ReleaseError("macOS app archive is missing a concrete production APNs entitlement")
    for key in (
        "com.apple.security.files.user-selected.read-only",
        "com.apple.security.device.audio-input",
    ):
        if entitlements.get(key) is not True:
            raise ReleaseError(f"macOS app archive is missing required entitlement: {key}")
    if extension_entitlements.get("com.apple.security.app-sandbox") is not True:
        raise ReleaseError("macOS share extension archive is missing the App Sandbox entitlement")
    widget = app / "Contents" / "PlugIns" / "OpenMatesWidget_macOS.appex"
    widget_entitlements = signed_entitlements(widget)
    for key in ("com.apple.security.app-sandbox", "com.apple.security.network.client"):
        if widget_entitlements.get(key) is not True:
            raise ReleaseError(f"macOS widget archive is missing required entitlement: {key}")
    widget_groups = widget_entitlements.get("com.apple.security.application-groups")
    if not isinstance(widget_groups, list) or "group.org.openmates.app.shared" not in widget_groups:
        raise ReleaseError("macOS widget archive is missing the shared app-group entitlement")
    keychains = widget_entitlements.get("keychain-access-groups")
    if (not isinstance(keychains, list) or len(keychains) != 2
            or not isinstance(keychains[0], str) or not keychains[0].endswith(f".{BUNDLE_ID}.widgetmacos")
            or keychains[1] != keychains[0].removesuffix(".widgetmacos")):
        raise ReleaseError("macOS widget archive is missing its scoped and shared keychain entitlements")

    notification = app / "Contents" / "PlugIns" / "OpenMatesNotificationService_macOS.appex"
    notification_entitlements = signed_entitlements(notification)
    if notification_entitlements.get("com.apple.security.app-sandbox") is not True:
        raise ReleaseError("macOS notification service archive is missing the App Sandbox entitlement")
    notification_groups = notification_entitlements.get("com.apple.security.application-groups")
    if not isinstance(notification_groups, list) or "group.org.openmates.app.shared" not in notification_groups:
        raise ReleaseError("macOS notification service archive is missing the shared app-group entitlement")
    notification_keychains = notification_entitlements.get("keychain-access-groups")
    app_keychains = entitlements.get("keychain-access-groups") or []
    if (not isinstance(notification_keychains, list) or len(notification_keychains) != 2
            or not isinstance(notification_keychains[0], str)
            or not notification_keychains[0].endswith(f".{BUNDLE_ID}.notification-servicemacos")
            or notification_keychains[1] != notification_keychains[0].removesuffix(".notification-servicemacos")
            or notification_keychains[1] not in app_keychains):
        raise ReleaseError("macOS notification service archive is missing its scoped and shared keychain entitlements")
    team_id = team_id if team_id is not None else read_project_settings().team_id
    for bundle, signed in ((app, entitlements), (extension, extension_entitlements),
                           (widget, widget_entitlements), (notification, notification_entitlements)):
        validate_macos_shared_keychain(bundle, signed, team_id)


def validate_shared_link_domains(associated: object) -> None:
    required = {"applinks:openmates.org", "applinks:app.openmates.org", "applinks:app.dev.openmates.org"}
    if not isinstance(associated, list) or not required.issubset(associated):
        raise ReleaseError("App archive is missing shared-link associated domains")


def validate_resumed_archive(
    path: Path, platform: str, version: str, build_number: int, receipt: dict[str, object],
    team_id: str | None = None,
) -> dict[str, object]:
    identity = validate_archive(path, platform, version, build_number)
    if identity != receipt.get("archive_identity"):
        raise ReleaseError(f"{platform} archive changed after its receipt was written")
    validate_release_entitlements(path, platform, team_id)
    return identity


def resolved_macos_entitlements(source: Path, team_id: str, bundle_id: str) -> dict[str, object]:
    """Expand Xcode build variables before ad hoc signing an unsigned archive."""
    variables = {
        "$(APS_ENVIRONMENT)": "production",
        "$(AppIdentifierPrefix)": macos_app_identifier_prefix(team_id),
        "$(CFBundleIdentifier)": bundle_id,
        "$(OPENMATES_DEV_WEBCREDENTIALS)": "webcredentials:app.dev.openmates.org",
    }

    def resolve(value: object) -> object:
        if isinstance(value, str):
            for name, replacement in variables.items():
                value = value.replace(name, replacement)
            if "$(" in value:
                raise ReleaseError("Unresolved macOS entitlement build variable")
            return value
        if isinstance(value, list):
            return [resolved for item in value if (resolved := resolve(item)) is not None]
        if isinstance(value, dict):
            return {key: resolve(item) for key, item in value.items()}
        return value

    entitlements = resolve(load_plist(source))
    if not isinstance(entitlements, dict):
        raise ReleaseError("macOS entitlements must be a dictionary")
    return entitlements


def macho_section_identity(binary: Path) -> dict[str, object]:
    """Hash arm64 compiled sections, excluding code signature/linkedit changes."""
    data = binary.read_bytes()
    # Some device frameworks retain a universal container with one arm64 slice.
    # Section offsets are relative to that slice, never to the FAT container.
    fat_formats = {
        b"\xca\xfe\xba\xbe": (">", False), b"\xbe\xba\xfe\xca": ("<", False),
        b"\xca\xfe\xba\xbf": (">", True), b"\xbf\xba\xfe\xca": ("<", True),
    }
    fat_architecture = None
    if data[:4] in fat_formats:
        endian, fat64 = fat_formats[data[:4]]
        entry_size = 32 if fat64 else 20
        if len(data) < 8 or struct.unpack_from(endian + "I", data, 4)[0] != 1:
            raise ReleaseError("iOS packaging normalization requires exactly one FAT arm64 slice")
        if len(data) < 8 + entry_size:
            raise ReleaseError("Truncated Mach-O FAT architecture")
        if fat64:
            cpu, subtype, offset, size, alignment, reserved = struct.unpack_from(endian + "iiQQII", data, 8)
            if reserved:
                raise ReleaseError("Invalid Mach-O FAT reserved field")
        else:
            cpu, subtype, offset, size, alignment = struct.unpack_from(endian + "iiIII", data, 8)
        if cpu != 0x100000C:
            raise ReleaseError("iOS packaging normalization requires an arm64 FAT slice")
        if (alignment > 63 or offset < 8 + entry_size or offset % (1 << alignment)
                or size < 32 or offset > len(data) or size > len(data) - offset):
            raise ReleaseError("Invalid Mach-O FAT slice bounds or alignment")
        fat_architecture = (cpu, subtype)
        data = data[offset:offset + size]
    if len(data) < 32 or struct.unpack_from("<I", data)[0] != 0xFEEDFACF:
        raise ReleaseError("iOS packaging normalization requires a 64-bit Mach-O arm64 slice")
    architecture = struct.unpack_from("<ii", data, 4)
    if architecture[0] != 0x100000C or (fat_architecture is not None and architecture != fat_architecture):
        raise ReleaseError("Invalid Mach-O arm64 architecture")
    commands = struct.unpack_from("<I", data, 16)[0]
    cursor = 32
    digest = hashlib.sha256()
    count = 0
    for _ in range(commands):
        if cursor + 8 > len(data):
            raise ReleaseError("Truncated Mach-O load command")
        command, length = struct.unpack_from("<II", data, cursor)
        if length < 8 or cursor + length > len(data):
            raise ReleaseError("Invalid Mach-O load command")
        if command == 0x19:  # LC_SEGMENT_64
            if length < 72:
                raise ReleaseError("Truncated Mach-O segment")
            nsections = struct.unpack_from("<I", data, cursor + 64)[0]
            if 72 + nsections * 80 > length:
                raise ReleaseError("Truncated Mach-O sections")
            for index in range(nsections):
                name, segment, address, size, offset, _, _, _, flags, *_ = struct.unpack_from(
                    "<16s16sQQIIIIIIII", data, cursor + 72 + index * 80,
                )
                if flags & 0xFF in (1, 0xC, 0x12):  # zero-fill sections have no file bytes
                    continue
                if offset + size > len(data):
                    raise ReleaseError("Mach-O section exceeds binary")
                digest.update(name + segment + struct.pack("<QQ", address, size) + data[offset:offset + size])
                count += 1
        cursor += length
    if not count:
        raise ReleaseError("Mach-O compiled sections missing")
    return {"sha256": digest.hexdigest(), "section_count": count}


def normalize_ios_onnx_packaging(path: Path, log_path: Path) -> dict[str, object] | None:
    """Repair ORT 1.20's missing plist minimum from its actual Mach-O, then seal it.

    Only fresh archives pass here, before their source-bound receipt is written.
    Resumed archives keep their historical identity and are never silently repaired.
    """
    app = path / "Products/Applications/OpenMates.app"
    framework = app / "Frameworks/onnxruntime.framework"
    info = framework / "Info.plist"
    metadata = load_plist(info)
    if metadata.get("MinimumOSVersion"):
        return None
    binary = framework / "onnxruntime"
    result = subprocess.run(["xcrun", "vtool", "-show-build", str(binary)],
                            capture_output=True, text=True, check=False)
    minima = re.findall(r"(?m)^\s*minos ([0-9.]+)\s*$", result.stdout)
    platforms = re.findall(r"(?m)^\s*platform (\S+)\s*$", result.stdout)
    app_minimum = load_plist(app / "Info.plist").get("MinimumOSVersion")
    supported_minimum = minima == ["17.0"] or (minima == ["26.2"] and app_minimum == "26.2")
    if result.returncode or platforms != ["IOS"] or not supported_minimum:
        raise ReleaseError("ONNX iOS packaging minimum is not the supported Mach-O iOS 17.0 or app-matched 26.2")
    sections = {"runtime": macho_section_identity(binary), "app": macho_section_identity(app / "OpenMates")}
    before_entitlements = signed_entitlements(app)
    before_identity = archive_identity(path, "ios")
    backup = Path(tempfile.mkdtemp(prefix="onnx-ios-packaging-", dir=log_path.parent))
    shutil.copy2(info, backup / "framework-Info-original.plist")
    for label, bundle in (("framework", framework), ("app", app)):
        if (bundle / "_CodeSignature").is_dir():
            shutil.copytree(bundle / "_CodeSignature", backup / f"{label}-CodeSignature")
    (backup / "pre-repair-entitlements.plist").write_bytes(plistlib.dumps(before_entitlements))
    prefix = str(backup / "certificate")
    run_logged(["codesign", "-d", f"--extract-certificates={prefix}", str(app)],
               backup / "certificate.log", timeout=120)
    certificate = Path(prefix + "0")
    if not certificate.is_file():
        raise ReleaseError("Cannot preserve iOS archive signing identity without its certificate")
    identity = hashlib.sha1(certificate.read_bytes()).hexdigest().upper()
    metadata["MinimumOSVersion"] = minima[0]
    info.write_bytes(plistlib.dumps(metadata, fmt=plistlib.FMT_BINARY))
    for index, bundle in enumerate((framework, app), 1):
        run_logged(["codesign", "--force", "--sign", identity,
                    "--preserve-metadata=identifier,entitlements,requirements,flags,runtime",
                    "--generate-entitlement-der", str(bundle)],
                   backup / f"sign-{index}.log", timeout=120)
    run_logged(["codesign", "--verify", "--deep", "--strict", str(app)], log_path, timeout=120)
    if signed_entitlements(app) != before_entitlements:
        raise ReleaseError("ONNX iOS normalization changed app entitlements")
    if {"runtime": macho_section_identity(binary), "app": macho_section_identity(app / "OpenMates")} != sections:
        raise ReleaseError("ONNX iOS normalization changed compiled sections")
    receipt = {"minimum_os_version": minima[0], "derived_from": "Mach-O LC_BUILD_VERSION",
               "release_helper_sha256": sha256_file(Path(__file__)),
               "before_archive_identity": before_identity, "after_archive_identity": archive_identity(path, "ios"),
               "compiled_sections": sections, "app_entitlements_unchanged": True, "deep_signature_verified": True}
    (backup / "repair-receipt.json").write_text(json.dumps(receipt, indent=2) + "\n")
    return receipt


def stamp_unsigned_macos_archive(path: Path, log_path: Path, team_id: str) -> None:
    app = path / "Products" / "Applications" / "OpenMates.app"
    plugins = app / "Contents" / "PlugIns"
    targets = (
        (plugins / "OpenMatesShareExtension_macOS.appex", f"{BUNDLE_ID}.sharemacos",
         "apple/OpenMatesShareExtensionMacOS/OpenMatesShareExtensionMacOS.entitlements", "macos-share-entitlements.plist"),
        (plugins / "OpenMatesWidget_macOS.appex", f"{BUNDLE_ID}.widgetmacos",
         "apple/OpenMatesWidget/MacWidget.entitlements", "macos-widget-entitlements.plist"),
        (plugins / "OpenMatesNotificationService_macOS.appex", f"{BUNDLE_ID}.notification-servicemacos",
         "apple/OpenMatesNotificationService/OpenMatesNotificationServiceMacOS.entitlements", "macos-notification-entitlements.plist"),
        (app, BUNDLE_ID, "apple/OpenMates/Resources/OpenMatesMacOS.entitlements", "macos-app-entitlements.plist"),
    )
    # Validate all identities before mutating a signature. Extensions keep their
    # own entitlements and must be signed before their containing app.
    for bundle, bundle_id, source, _ in targets:
        if load_plist(bundle / "Contents" / "Info.plist").get("CFBundleIdentifier") != bundle_id:
            raise ReleaseError(f"macOS archive bundle identifiers do not match the signing targets: {bundle.name}")
        validate_macos_shared_keychain(bundle, resolved_macos_entitlements(REPO_ROOT / source, team_id, bundle_id), team_id)
    commands = []
    framework = app / "Contents" / "Frameworks" / "onnxruntime.framework"
    for bundle, bundle_id, source, destination_name in targets:
        destination = log_path.with_name(destination_name)
        with destination.open("wb") as handle:
            plistlib.dump(resolved_macos_entitlements(REPO_ROOT / source, team_id, bundle_id), handle)
        if bundle == app and framework.is_dir():
            # The embedding phase leaves this archive copy unsigned. Sign it
            # before sealing the app; the SwiftPM source framework stays intact.
            commands.append([
                "codesign", "--force", "--sign", "-", "--timestamp=none", str(framework),
            ])
        commands.append([
            "codesign", "--force", "--sign", "-", "--timestamp=none", "--entitlements",
            str(destination), str(bundle),
        ])
    for index, command in enumerate(commands, 1):
        run_logged(command, log_path.with_name(f"{log_path.stem}-{index}{log_path.suffix}"), timeout=120)


def print_dry_run(commands: Iterable[tuple[str, Sequence[str]]], version: str, build_number: int) -> None:
    for stage, command in commands:
        redacted = list(command)
        if "-authenticationKeyPath" in redacted:
            redacted[redacted.index("-authenticationKeyPath") + 1] = "<api-key>"
        print(f"dry_run_stage={stage} command={subprocess.list2cmdline(redacted)}")
    print(f"testflight_release_status=dry_run version={version} build={build_number} platforms=ios+watch,macos")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Build, upload, resume, and verify one unified iOS+Watch and universal macOS TestFlight release.",
        epilog=(
            "Credentials come from APP_STORE_CONNECT_API_* or ~/.config/openmates/apple-remote.json. "
            "No Vercel credential is read. Artifacts and receipts stay in .runtime/testflight-build-N/."
        ),
    )
    parser.add_argument("--build-number", type=int, help="Unified build number; default is max App Store Connect build + 1")
    parser.add_argument("--version", help="Marketing version; default comes from apple/project.yml")
    parser.add_argument("--release-dir", type=Path, help="Artifact directory; default .runtime/testflight-build-N")
    parser.add_argument("--export-options", type=Path, help="Existing validated ExportOptions plist to reuse")
    parser.add_argument("--rebuild-stale-archives", action="store_true", help="Preserve mismatched archives under release-dir/stale and rebuild them")
    parser.add_argument("--verify-only", action="store_true", help="Only verify that both uploaded platform builds finished processing; requires API credentials")
    parser.add_argument("--dry-run", action="store_true", help="Print bounded stage commands without writing, building, uploading, or polling")
    parser.add_argument("--min-free-gb", type=float, default=DEFAULT_MIN_FREE_GB, help=f"Required free disk space; default {DEFAULT_MIN_FREE_GB:g} GiB")
    parser.add_argument("--processing-timeout", type=int, default=DEFAULT_TIMEOUT_SECONDS, help="Seconds to wait for both builds; default 2700")
    parser.add_argument("--poll-seconds", type=int, default=DEFAULT_POLL_SECONDS, help="App Store Connect poll interval; default 30")
    parser.add_argument("--api-key-path", help="Local path to the App Store Connect API .p8 key")
    parser.add_argument("--api-key-id", help="App Store Connect API key ID")
    parser.add_argument("--api-issuer-id", help="App Store Connect API issuer ID")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        if not (args.dry_run or args.verify_only) and os.environ.get(QUEUE_WORKER_ENV) != "1":
            # A build by hand would skip the queue's checks (one build at a time, real app start on the commit).
            raise ReleaseError("TestFlight builds run only through the build queue: "
                               "python3 scripts/mac_testflight_queue.py enqueue --app openmates --commit <sha>")
        settings = read_project_settings()
        version = args.version or settings.version
        credentials = credentials_from_options(args, required=args.verify_only)
        records = run_build_listing(credentials) if credentials else []
        if not args.build_number and not credentials and not args.dry_run:
            raise ReleaseError("Without App Store Connect API credentials, pass the intended --build-number explicitly")
        build_number = args.build_number or (next_build_number(records) if records else settings.configured_build)
        if not 1 <= build_number <= 9999:
            raise ReleaseError("Build number must be between 1 and 9999")
        release_dir = (args.release_dir or REPO_ROOT / ".runtime" / f"testflight-build-{build_number}").resolve()
        try:
            release_dir.relative_to(REPO_ROOT / ".runtime")
        except ValueError as exc:
            raise ReleaseError("Release directory must stay inside repository .runtime") from exc
        export_options = find_export_options(release_dir, args.export_options)
        export_sha = validate_export_options(export_options, settings.team_id)
        if args.dry_run:
            commands = [
                ("prepare-whistle", whistle_prepare_command()),
                ("generate-translations", ["npm", "--prefix", "frontend/packages/ui", "run", "build:translations"]),
                ("generate-tokens", ["npm", "--prefix", "frontend/packages/ui", "run", "build:tokens"]),
                ("archive-ios", archive_command("ios", release_dir, build_number, settings.team_id, credentials)),
                ("upload-ios", export_command("ios", release_dir, export_options, credentials)),
                ("archive-macos", archive_command("macos", release_dir, build_number, settings.team_id, credentials)),
                ("upload-macos", export_command("macos", release_dir, export_options, credentials)),
            ]
            print_dry_run(commands, version, build_number)
            return 0

        _release_lock = acquire_release_lock(release_dir)
        ensure_disk_space(REPO_ROOT, args.min_free_gb)
        if not args.verify_only:
            # Xcode/project external-path validation requires verified bundle
            # and linker inputs to exist before source identity is collected.
            prepare_whistle_inputs(release_dir)
            if prepare_build_keychain():
                print("build_keychain=unlocked")
            generate_release_inputs(release_dir)
        source = source_identity()
        fingerprint = release_fingerprint(source, version, build_number, export_sha)
        selected_options = release_dir / "ExportOptions.plist"
        if export_options != selected_options:
            shutil.copy2(export_options, selected_options)
        export_options = selected_options

        if args.verify_only:
            assert credentials is not None
            upload_receipts = {
                platform: read_receipt(release_dir, f"upload-{platform}", fingerprint)
                for platform in ("ios", "macos")
            }
            missing_receipts = [platform for platform, receipt in upload_receipts.items() if not receipt]
            if missing_receipts:
                raise ReleaseError(
                    "Processing verification requires matching source-bound upload receipts for: "
                    + ", ".join(missing_receipts)
                )
            for platform in ("ios", "macos"):
                validate_release_entitlements(archive_paths(release_dir)[platform], platform, settings.team_id)
            deadline = time.monotonic() + args.processing_timeout
            while True:
                records = run_build_listing(credentials)
                ios = platform_record(records, version, build_number, "ios")
                macos = platform_record(records, version, build_number, "macos")
                if ios and macos and ios.processing_state == VALID_PROCESSING_STATE and macos.processing_state == VALID_PROCESSING_STATE:
                    prove_existing_upload(
                        ios, upload_receipts["ios"], "ios",
                        archive_path=archive_paths(release_dir)["ios"],
                        archive_identity_value=validate_archive(
                            archive_paths(release_dir)["ios"], "ios", version, build_number,
                        ),
                    )
                    prove_existing_upload(
                        macos, upload_receipts["macos"], "macos",
                        archive_path=archive_paths(release_dir)["macos"],
                        archive_identity_value=validate_archive(
                            archive_paths(release_dir)["macos"], "macos", version, build_number,
                        ),
                    )
                    write_receipt(
                        release_dir, "processed", fingerprint,
                        {"ios_build_id": ios.identifier, "macos_build_id": macos.identifier, "processing_state": "VALID"},
                    )
                    print(f"testflight_release_status=complete version={version} build={build_number} ios=VALID watch=embedded macos=VALID")
                    return 0
                failed = [item for item in (ios, macos) if item and item.processing_state in FAILED_PROCESSING_STATES]
                if failed:
                    raise ReleaseError(f"App Store Connect processing failed for {failed[0].platform}")
                if time.monotonic() >= deadline:
                    raise ReleaseError("Timed out waiting for both iOS and macOS builds to finish processing")
                time.sleep(max(5, args.poll_seconds))

        identities: dict[str, object] = {}
        for platform in ("ios", "macos"):
            stage = f"archive-{platform}"
            path = archive_paths(release_dir)[platform]
            receipt = read_receipt(release_dir, stage, fingerprint)
            if receipt:
                identity = validate_resumed_archive(path, platform, version, build_number, receipt, settings.team_id)
                identities[platform] = identity
                print(f"stage={stage} status=resumed")
            else:
                if path.exists():
                    any_receipt = receipt_path(release_dir, stage).exists()
                    if any_receipt and args.rebuild_stale_archives:
                        preserved = preserve_stale_archive(path, release_dir, platform)
                        print(f"stage={stage} stale_archive_preserved={preserved.relative_to(REPO_ROOT)}")
                        path = archive_paths(release_dir)[platform]
                    elif any_receipt:
                        raise ReleaseError(f"{platform} archive receipt does not match current source; pass --rebuild-stale-archives")
                    elif args.rebuild_stale_archives:
                        preserved = preserve_stale_archive(path, release_dir, platform)
                        print(f"stage={stage} stale_archive_preserved={preserved.relative_to(REPO_ROOT)}")
                    else:
                        raise ReleaseError(
                            f"Unreceipted {platform} archive has no trusted source provenance; "
                            "pass --rebuild-stale-archives"
                        )
                if not path.exists():
                    print(f"stage={stage} status=started log={platform}-archive.log")
                    run_logged(archive_command(platform, release_dir, build_number, settings.team_id, credentials), release_dir / f"{platform}-archive.log")
                    if platform == "macos":
                        stamp_unsigned_macos_archive(path, release_dir / "macos-entitlements.log", settings.team_id)
                    else:
                        normalize_ios_onnx_packaging(path, release_dir / "ios-onnx-packaging.log")
                    if source_identity()["content_sha256"] != source["content_sha256"]:
                        raise ReleaseError("Apple release source changed during archive creation")
                    identity = validate_archive(path, platform, version, build_number)
                validate_release_entitlements(path, platform, settings.team_id)
                write_receipt(release_dir, stage, fingerprint, {"source": source, "archive_identity": identity})
                identities[platform] = identity
                print(f"stage={stage} status=complete")

            # Publish iOS (including Watch) before starting the macOS archive.
            records = run_build_listing(credentials) if credentials else []
            stage = f"upload-{platform}"
            existing = platform_record(records, version, build_number, platform) if credentials else None
            upload_receipt = read_receipt(release_dir, stage, fingerprint)
            if existing:
                archive_path = archive_paths(release_dir)[platform]
                details = prove_existing_upload(
                    existing, upload_receipt, platform,
                    archive_path=archive_path,
                    archive_identity_value=validate_archive(archive_path, platform, version, build_number),
                )
                write_receipt(release_dir, stage, fingerprint, details)
                print(f"stage={stage} status=resumed_from_app_store_connect")
                continue
            if upload_receipt:
                print(f"stage={stage} status=resumed")
                continue
            if not credentials and archive_reports_successful_upload(archive_paths(release_dir)[platform], build_number):
                current_identity = validate_archive(
                    archive_paths(release_dir)[platform], platform, version, build_number,
                )
                write_receipt(release_dir, stage, fingerprint, {
                    "build_id": None,
                    "upload_accepted": True,
                    "upload_provenance": "xcarchive_distribution",
                    "archive_tree_sha256": current_identity["tree_sha256"],
                })
                print(f"stage={stage} status=resumed_from_xcarchive")
                continue
            validate_archive(archive_paths(release_dir)[platform], platform, version, build_number)
            print(f"stage={stage} status=started log={platform}-upload.log")
            run_logged(export_command(platform, release_dir, export_options, credentials), release_dir / f"{platform}-upload.log")
            refreshed_identity = validate_archive(
                archive_paths(release_dir)[platform], platform, version, build_number,
            )
            validate_release_entitlements(archive_paths(release_dir)[platform], platform, settings.team_id)
            write_receipt(
                release_dir, f"archive-{platform}", fingerprint,
                {"source": source, "archive_identity": refreshed_identity},
            )
            records = run_build_listing(credentials) if credentials else []
            uploaded = platform_record(records, version, build_number, platform) if credentials else None
            write_receipt(
                release_dir, stage, fingerprint,
                {
                    "build_id": uploaded.identifier if uploaded else None,
                    "upload_accepted": True,
                    "upload_provenance": "app_store_connect" if uploaded else "xcarchive_distribution",
                    "archive_tree_sha256": refreshed_identity["tree_sha256"],
                },
            )
            print(f"stage={stage} status=complete")

        if not credentials:
            verify_command = (
                f"python3 scripts/apple_testflight_release.py --build-number {build_number} "
                f"--version {version} --release-dir {release_dir.relative_to(REPO_ROOT)} --verify-only"
            )
            print(
                f"testflight_release_status=uploaded_processing_unverified version={version} build={build_number} "
                f"ios=uploaded watch=embedded macos=uploaded resume_command={json.dumps(verify_command)}"
            )
            return 0

        deadline = time.monotonic() + args.processing_timeout
        previous_processing: tuple[str, str] | None = None
        while True:
            records = run_build_listing(credentials)
            ios = platform_record(records, version, build_number, "ios")
            macos = platform_record(records, version, build_number, "macos")
            failed = [item for item in (ios, macos) if item and item.processing_state in FAILED_PROCESSING_STATES]
            if failed:
                raise ReleaseError(f"App Store Connect processing failed for {failed[0].platform}")
            if ios and macos and ios.processing_state == VALID_PROCESSING_STATE and macos.processing_state == VALID_PROCESSING_STATE:
                ios_upload = read_receipt(release_dir, "upload-ios", fingerprint)
                macos_upload = read_receipt(release_dir, "upload-macos", fingerprint)
                prove_existing_upload(
                    ios, ios_upload, "ios",
                    archive_path=archive_paths(release_dir)["ios"],
                    archive_identity_value=validate_archive(
                        archive_paths(release_dir)["ios"], "ios", version, build_number,
                    ),
                )
                prove_existing_upload(
                    macos, macos_upload, "macos",
                    archive_path=archive_paths(release_dir)["macos"],
                    archive_identity_value=validate_archive(
                        archive_paths(release_dir)["macos"], "macos", version, build_number,
                    ),
                )
                write_receipt(
                    release_dir, "processed", fingerprint,
                    {"ios_build_id": ios.identifier, "macos_build_id": macos.identifier, "processing_state": "VALID"},
                )
                print(f"testflight_release_status=complete version={version} build={build_number} ios=VALID watch=embedded macos=VALID")
                return 0
            current_processing = (
                ios.processing_state if ios else "NOT_FOUND",
                macos.processing_state if macos else "NOT_FOUND",
            )
            if current_processing != previous_processing:
                print(f"stage=processing ios={current_processing[0]} macos={current_processing[1]}")
                previous_processing = current_processing
            if time.monotonic() >= deadline:
                raise ReleaseError("Timed out waiting for both iOS and macOS builds to finish processing")
            time.sleep(max(5, args.poll_seconds))
    except (ReleaseError, apple_remote.AppleRemoteError, subprocess.TimeoutExpired) as exc:
        print(f"testflight_release_status=failed reason={str(exc)}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
