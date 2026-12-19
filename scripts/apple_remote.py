#!/usr/bin/env python3
"""Run redacted remote Apple development commands over Tailscale/SSH.

This wrapper keeps private connection details out of repo commands and logs. It
discovers a single online macOS Tailscale peer or reads local-only operator
configuration, then runs SSH with non-interactive safety defaults. Output labels
refer to the target generically as `macos-peer` so hostnames, IPs, usernames,
aliases, device names, and local Mac paths do not leak into committed artifacts.
"""

from __future__ import annotations

import argparse
import base64
import binascii
import hashlib
import importlib.util
import json
import os
import re
import shlex
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Sequence

import apple_no_delete_guard as no_delete_guard
import mac_testflight_queue


REPO_ROOT = Path(__file__).resolve().parent.parent
LOCAL_CONFIG_PATH = Path.home() / ".config" / "openmates" / "apple-remote.json"
REMOTE_LABEL = "macos-peer"
DEFAULT_CONNECT_TIMEOUT_SECONDS = 10
DEFAULT_XCODE_DEVELOPER_DIR = "/Applications/Xcode.app/Contents/Developer"
MIN_TESTFLIGHT_WHATS_NEW_LINES = 2
# The registered Mac is intentionally a single native execution lane. It has
# 8 GB RAM, so simulator, macOS, Watch, sync, and recorded proof commands must
# never start concurrent Xcode workloads.
SIMULATOR_LOCK_PATH = "/tmp/openmates-apple-xcode.lock"
TEST_ACCOUNT_ENV_PATTERN = re.compile(
    r"^OPENMATES_TEST_ACCOUNT(?:_\d+)?_(?:EMAIL|PASSWORD|OTP_KEY|API_KEY)$"
)
CHAT_RENDERING_PARITY_ENV_PATTERN = re.compile(r"^CHAT_RENDERING_PARITY_[A-Z0-9_]+$")
LIVE_TEST_CREDENTIALS_PATH = "apple/.openmates-live-test-account.env"
APPLE_RECORDING_PROFILES = {"apple-iphone-portrait", "apple-ipad-landscape"}
APPLE_PROOF_VIDEO_DIMENSIONS = {
    "apple-iphone-portrait": (393, 852),
    "apple-ipad-landscape": (1366, 1024),
}
APPLE_PROOF_SIMULATORS = {
    "apple-iphone-portrait": {"iPhone 15 Pro", "iPhone 16 Pro"},
    "apple-ipad-landscape": {"iPad Pro 13-inch (M5)"},
}
APPLE_RECORDING_RESULTS_DIR = REPO_ROOT / "test-results" / "apple-recordings"
APPLE_PROOF_BROKER_WORKFLOW = "playwright-spec.yml"
APPLE_PROOF_BROKER_SPEC = "apple-proof-credential-broker.spec.ts"
APPLE_PROOF_BROKER_CERTIFICATE = REPO_ROOT / "deployment/apple-proof-broker-recipient.pem"
APPLE_PROOF_BROKER_COMMITTED_RELAY_PUBLIC_KEY = REPO_ROOT / "deployment/apple-proof-broker-relay-public.pem"
APPLE_PROOF_BROKER_REPOSITORY = "glowingkitty/OpenMates"
APPLE_PROOF_BROKER_LOCAL_ROOT = Path.home() / ".config/openmates/apple-proof-broker"
APPLE_PROOF_BROKER_RELAY_KEY = APPLE_PROOF_BROKER_LOCAL_ROOT / "relay-key.pem"
APPLE_PROOF_BROKER_RELAY_PUBLIC_KEY = APPLE_PROOF_BROKER_LOCAL_ROOT / "relay-public.pem"
APPLE_PROOF_BROKER_POLL_SECONDS = 5
APPLE_PROOF_BROKER_TIMEOUT_SECONDS = 300
APPLE_PROOF_CREDENTIAL_TTL_SECONDS = 900
XCODE_CACHE_TARGETS = {
    "derived-data": "~/Library/Developer/Xcode/DerivedData",
    "module-cache": "~/Library/Developer/Xcode/DerivedData/ModuleCache.noindex",
    "swiftpm-cache": "~/Library/Caches/org.swift.swiftpm",
    "simulator-caches": "~/Library/Developer/CoreSimulator/Caches",
    "device-support": "~/Library/Developer/Xcode/iOS DeviceSupport",
}

SIMULATOR_LOCK_SCRIPT = r'''
import fcntl
import subprocess
import sys

lock_path = sys.argv[1]
command = sys.argv[2:]
print("simulator_lock=waiting", flush=True)
with open(lock_path, "w", encoding="utf-8") as lock_file:
    fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
    print("simulator_lock=acquired", flush=True)
    result = subprocess.run(command)
sys.exit(result.returncode)
'''

APPLE_PROOF_BROKER_RECIPIENT_SCRIPT = r'''
import base64
import os
import pathlib
import subprocess
import sys

root = pathlib.Path.home() / ".config" / "openmates" / "apple-proof-broker"
private_key = root / "recipient-key.pem"
certificate = root / "recipient-cert.pem"
root.mkdir(parents=True, exist_ok=True, mode=0o700)
if not private_key.exists():
    result = subprocess.run([
        "openssl", "req", "-x509", "-newkey", "rsa:3072", "-sha256", "-nodes",
        "-days", "3650", "-subj", "/CN=OpenMates Apple Proof Broker",
        "-keyout", str(private_key), "-out", str(certificate),
    ], capture_output=True, text=True, check=False)
    if result.returncode != 0:
        print("proof_broker_recipient=openssl_failed")
        sys.exit(result.returncode or 1)
elif not certificate.exists():
    result = subprocess.run([
        "openssl", "req", "-x509", "-new", "-sha256", "-days", "3650",
        "-subj", "/CN=OpenMates Apple Proof Broker", "-key", str(private_key),
        "-out", str(certificate),
    ], capture_output=True, text=True, check=False)
    if result.returncode != 0:
        print("proof_broker_recipient=certificate_failed")
        sys.exit(result.returncode or 1)
os.chmod(root, 0o700)
os.chmod(private_key, 0o600)
os.chmod(certificate, 0o644)
payload = base64.b64encode(certificate.read_bytes()).decode("ascii")
print(f"proof_broker_recipient_certificate_b64={payload}")
'''

APPLE_PROOF_BROKER_RELAY_INSTALL_SCRIPT = r'''
import base64
import os
import pathlib
import sys

payload = base64.b64decode(sys.argv[1], validate=True)
if b"BEGIN PUBLIC KEY" not in payload or b"PRIVATE KEY" in payload:
    print("proof_broker_relay=invalid_public_key")
    sys.exit(2)
root = pathlib.Path.home() / ".config" / "openmates" / "apple-proof-broker"
relay_public = root / "relay-public.pem"
root.mkdir(parents=True, exist_ok=True, mode=0o700)
if relay_public.exists() and relay_public.read_bytes() != payload:
    print("proof_broker_relay=pinned_key_mismatch")
    sys.exit(3)
if not relay_public.exists():
    relay_public.write_bytes(payload)
os.chmod(root, 0o700)
os.chmod(relay_public, 0o644)
print("proof_broker_relay=verified")
'''

APPLE_PROOF_BROKER_DECRYPT_SCRIPT = r'''
import os
import pathlib
import subprocess
import sys
import tempfile
import time

encrypted_path = pathlib.Path(sys.argv[1])
signature_path = pathlib.Path(sys.argv[2])
credential_path = pathlib.Path(sys.argv[3])
slot = int(sys.argv[4])
root = pathlib.Path.home() / ".config" / "openmates" / "apple-proof-broker"
private_key = root / "recipient-key.pem"
certificate = root / "recipient-cert.pem"
relay_public = root / "relay-public.pem"
if slot < 14 or slot > 20:
    print("proof_credentials=invalid_slot")
    sys.exit(2)
if not encrypted_path.is_file() or not signature_path.is_file() or not private_key.is_file() or not certificate.is_file() or not relay_public.is_file():
    print("proof_credentials=missing_input")
    sys.exit(3)
verification = subprocess.run([
    "openssl", "dgst", "-sha256", "-verify", str(relay_public),
    "-signature", str(signature_path), str(encrypted_path),
], capture_output=True, text=True, check=False)
if verification.returncode != 0:
    print("proof_credentials=untrusted_relay")
    sys.exit(4)
credential_path.parent.mkdir(parents=True, exist_ok=True)
temporary = pathlib.Path(tempfile.mkstemp(prefix="apple-proof-credentials-", dir=credential_path.parent)[1])
try:
    result = subprocess.run([
        "openssl", "cms", "-decrypt", "-binary", "-inform", "DER",
        "-in", str(encrypted_path), "-recip", str(certificate),
        "-inkey", str(private_key), "-out", str(temporary),
    ], capture_output=True, text=True, check=False)
    if result.returncode != 0:
        print("proof_credentials=decrypt_failed")
        sys.exit(result.returncode or 5)
    values = {}
    for raw_line in temporary.read_text(encoding="utf-8").splitlines():
        key, separator, value = raw_line.partition("=")
        if not separator or not key or not value or "\r" in value or "\n" in value:
            print("proof_credentials=invalid_payload")
            sys.exit(6)
        values[key] = value
    prefix = f"OPENMATES_TEST_ACCOUNT_{slot}"
    expected = {f"{prefix}_EMAIL", f"{prefix}_PASSWORD", f"{prefix}_OTP_KEY"}
    if set(values) != expected:
        print("proof_credentials=unexpected_payload")
        sys.exit(7)
    os.chmod(temporary, 0o600)
    os.replace(temporary, credential_path)
    expiry_script = "import pathlib,sys,time; time.sleep(int(sys.argv[2])); pathlib.Path(sys.argv[1]).unlink(missing_ok=True)"
    try:
        subprocess.Popen(
            [sys.executable, "-c", expiry_script, str(credential_path), sys.argv[5]],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
    except OSError:
        credential_path.unlink(missing_ok=True)
        print("proof_credentials=expiry_failed")
        sys.exit(8)
    print(f"proof_credentials=materialized:slot-{slot}")
finally:
    temporary.unlink(missing_ok=True)
    encrypted_path.unlink(missing_ok=True)
    signature_path.unlink(missing_ok=True)
'''

COMMIT_PINNED_COMMAND_SCRIPT = r'''
import subprocess
import sys

expected_commit = sys.argv[1]
command = sys.argv[2:]

def current_commit():
    return subprocess.run(["git", "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()

if current_commit() != expected_commit:
    print("apple_remote_commit_mismatch", file=sys.stderr)
    sys.exit(4)
result = subprocess.run(command)
if current_commit() != expected_commit:
    print("apple_remote_commit_changed_during_command", file=sys.stderr)
    sys.exit(4)
sys.exit(result.returncode)
'''


RECORDED_IOS_TEST_SCRIPT = r'''
import fcntl
import hashlib
import json
import os
import pathlib
import signal
import subprocess
import sys
import tarfile
import time

simulator, only_testing, profile, run_id, scheme, expected_commit, proof_value = sys.argv[1:8]
proof = proof_value == "true"
root = pathlib.Path.cwd()
run_dir = root / "test-results" / "apple-recordings" / run_id
run_dir.mkdir(parents=True, exist_ok=False)
raw_video = run_dir / "raw.mov"
result_bundle = run_dir / "result.xcresult"
console_log = run_dir / "console.log"
live_log = run_dir / "live-app.log"
attachments = run_dir / "attachments"
manifest_path = run_dir / "artifact-manifest.json"
archive_path = pathlib.Path("/tmp") / f"openmates-apple-recording-{run_id}.tar.gz"
recorder = None
log_stream = None
log_handle = None
xcode_exit = 1
started = time.time()
subject_commit = subprocess.run(["git", "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
if expected_commit and subject_commit != expected_commit:
    print("recording_status=commit_mismatch")
    sys.exit(4)


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def simulator_udid():
    result = subprocess.run(["xcrun", "simctl", "list", "devices", "available", "--json"], capture_output=True, text=True, check=True)
    data = json.loads(result.stdout)
    matches = [item for items in data.get("devices", {}).values() for item in items if item.get("name") == simulator and item.get("isAvailable", True)]
    if not matches:
        raise RuntimeError("requested simulator is unavailable")
    return matches[0]["udid"]


lock_file = open("/tmp/openmates-apple-xcode.lock", "w", encoding="utf-8")
fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
try:
    udid = simulator_udid()
    subprocess.run(["xcrun", "simctl", "boot", udid], capture_output=True, text=True, check=False)
    subprocess.run(["xcrun", "simctl", "bootstatus", udid, "-b"], capture_output=True, text=True, check=True, timeout=180)
    if profile == "apple-ipad-landscape":
        subprocess.run(["xcrun", "simctl", "io", udid, "rotateLeft"], capture_output=True, text=True, check=True)
    recorder = subprocess.Popen(
        ["xcrun", "simctl", "io", udid, "recordVideo", "--codec=h264", "--force", str(raw_video)],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    log_handle = live_log.open("w", encoding="utf-8")
    log_stream = subprocess.Popen(
        [
            "xcrun", "simctl", "spawn", udid, "log", "stream",
            "--style", "compact", "--level", "info",
            "--predicate", 'process == "OpenMates"',
        ],
        stdout=log_handle,
        stderr=subprocess.STDOUT,
        text=True,
    )
    recording_started_unix_ms = str(int(time.time() * 1000))
    command = [
        "xcodebuild", "test", "-project", "apple/OpenMates.xcodeproj",
        "-scheme", scheme, "-destination", f"platform=iOS Simulator,id={udid}",
        "-resultBundlePath", str(result_bundle),
    ]
    if only_testing:
        command.extend(["-only-testing", only_testing])
    test_env = os.environ.copy()
    test_env["OPENMATES_RECORDING_STARTED_UNIX_MS"] = recording_started_unix_ms
    test_env["OPENMATES_PROOF_DEVICE_PROFILE"] = profile
    xcode_exit = subprocess.run(command, check=False, env=test_env).returncode
    if subprocess.run(["git", "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip() != subject_commit:
        xcode_exit = 4
finally:
    if log_stream is not None and log_stream.poll() is None:
        log_stream.terminate()
        try:
            log_stream.wait(timeout=10)
        except subprocess.TimeoutExpired:
            log_stream.kill()
            log_stream.wait(timeout=5)
    if log_handle is not None:
        log_handle.close()
    if recorder is not None and recorder.poll() is None:
        recorder.send_signal(signal.SIGINT)
        try:
            recorder.wait(timeout=20)
        except subprocess.TimeoutExpired:
            recorder.terminate()
            recorder.wait(timeout=10)
    lock_file.close()

attachments.mkdir(exist_ok=True)
if result_bundle.exists():
    subprocess.run(
        ["xcrun", "xcresulttool", "export", "attachments", "--path", str(result_bundle), "--output-path", str(attachments)],
        capture_output=True,
        text=True,
        check=False,
    )
    with console_log.open("w", encoding="utf-8") as handle:
        subprocess.run(
            ["xcrun", "xcresulttool", "get", "log", "--path", str(result_bundle), "--type", "console"],
            stdout=handle,
            stderr=subprocess.STDOUT,
            text=True,
            check=False,
        )

timeline = None
for candidate in attachments.rglob("*.json"):
    try:
        payload = json.loads(candidate.read_text(encoding="utf-8"))
    except Exception:
        continue
    if isinstance(payload, dict) and isinstance(payload.get("contract"), dict):
        timeline = candidate
        break

status = "passed" if (
    xcode_exit == 0
    and raw_video.is_file()
    and raw_video.stat().st_size > 0
    and (not proof or timeline is not None)
) else "failed"
artifacts = []
for path in sorted(run_dir.rglob("*")):
    if not path.is_file() or path == manifest_path:
        continue
    artifacts.append({"path": str(path.relative_to(run_dir)), "size": path.stat().st_size, "sha256": sha256(path)})
manifest = {
    "schema_version": 1,
    "run_id": run_id,
    "status": status,
    "profile": profile,
    "subject_commit": subject_commit,
    "xcode_exit_code": xcode_exit,
    "duration_seconds": round(time.time() - started, 3),
    "raw_video": "raw.mov",
    "result_bundle": "result.xcresult",
    "proof_timeline": str(timeline.relative_to(run_dir)) if timeline else None,
    "artifacts": artifacts,
}
manifest_path.write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8")
with tarfile.open(archive_path, "w:gz") as archive:
    archive.add(run_dir, arcname=run_id)
print(f"recording_status={status}")
print(f"recording_run_id={run_id}")
print(f"recording_archive={archive_path}")
sys.exit(xcode_exit)
'''


DEVICE_STATUS_SCRIPT = r'''
import json
import os
import subprocess
import sys
import tempfile

fd, path = tempfile.mkstemp(suffix=".json")
os.close(fd)
try:
    result = subprocess.run(
        ["xcrun", "devicectl", "list", "devices", "--json-output", path],
        capture_output=True,
        text=True,
        timeout=60,
    )
    print(f"devicectl_exit={result.returncode}")
    if result.returncode != 0:
        print("device_status=devicectl_failed")
        sys.exit(result.returncode)
    with open(path, encoding="utf-8") as handle:
        data = json.load(handle)
finally:
    try:
        os.remove(path)
    except OSError:
        pass

devices = data.get("result", {}).get("devices", []) if isinstance(data, dict) else []
wired = [d for d in devices if d.get("connectionProperties", {}).get("transportType") == "wired"]
print(f"devices={len(devices)}")
print(f"wired_devices={len(wired)}")
for index, device in enumerate(devices, 1):
    properties = device.get("deviceProperties", {})
    connection = device.get("connectionProperties", {})
    print(f"device_{index}_transport={connection.get('transportType', 'unknown')}")
    print(f"device_{index}_pairing={connection.get('pairingState', 'unknown')}")
    print(f"device_{index}_developer_mode={properties.get('developerModeStatus', 'unknown')}")
    print(f"device_{index}_product_type={properties.get('productType', 'unknown')}")
    print(f"device_{index}_os={properties.get('osVersionNumber', properties.get('osVersion', 'unknown'))}")
sys.exit(0 if devices else 3)
'''


INSTALL_IOS_DEVICE_SCRIPT = r'''
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile

configuration = sys.argv[1]
allow_provisioning_updates = sys.argv[2] == "1"
with_associated_domains = sys.argv[3] == "1"
device_index = int(sys.argv[4]) if len(sys.argv) > 4 and sys.argv[4] else None


def print_tail(label, text, device_id, app_path=None, limit=160):
    print(f"{label}=failed")
    sanitized = text.replace(device_id, "<device-id>")
    sanitized = re.sub(r"\b[0-9A-Fa-f]{8}-[0-9A-Fa-f]{16}\b", "<device-id>", sanitized)
    if app_path:
        sanitized = sanitized.replace(app_path, "<app-bundle>")
    for line in sanitized.splitlines()[-limit:]:
        print(line)


def print_build_failure_hint(text):
    lowered = text.lower()
    if "personal development teams" in lowered and "associated domains" in lowered:
        print("build_failure_hint=paid_team_not_selected_in_xcode")
        print("build_failure_action=select_paid_development_team_or_add_app_store_connect_api_key_on_macos_peer")
    if "errsecinternalcomponent" in lowered or "user interaction is not allowed" in lowered:
        print("build_failure_hint=keychain_codesign_access_required")
        print("build_failure_action=unlock_login_keychain_and_allow_codesign_on_macos_peer")
    if "developer disk image could not be mounted" in lowered:
        print("build_failure_hint=developer_disk_image_mount_failed")
        print("build_failure_action=unlock_device_keep_awake_then_retry_or_update_xcode_device_support")


fd, path = tempfile.mkstemp(suffix=".json")
os.close(fd)
try:
    subprocess.run(
        ["xcrun", "devicectl", "list", "devices", "--json-output", path],
        capture_output=True,
        text=True,
        timeout=60,
        check=True,
    )
    with open(path, encoding="utf-8") as handle:
        data = json.load(handle)
finally:
    try:
        os.remove(path)
    except OSError:
        pass

devices = data.get("result", {}).get("devices", []) if isinstance(data, dict) else []
eligible = [
    d
    for d in devices
    if d.get("connectionProperties", {}).get("pairingState") == "paired"
    and d.get("deviceProperties", {}).get("developerModeStatus") == "enabled"
]
if device_index is not None:
    if device_index < 1 or device_index > len(devices):
        print("install_status=device_index_out_of_range")
        sys.exit(3)
    selected = devices[device_index - 1]
    if selected not in eligible:
        print("install_status=device_not_ready")
        sys.exit(3)
elif len(eligible) == 1:
    selected = eligible[0]
else:
    print(f"install_status=ambiguous_device")
    print(f"eligible_devices={len(eligible)}")
    sys.exit(3)

device_id = selected.get("identifier")
if not device_id:
    print("install_status=no_device_identifier")
    sys.exit(4)

derived = tempfile.mkdtemp(prefix="openmates-device-build-")
entitlements_override = None
if with_associated_domains:
    entitlements_override = pathlib.Path("apple/OpenMates/Resources/OpenMatesPasskey.entitlements")
    print("associated_domains=enabled_for_passkey_build")
else:
    print("associated_domains=project_default")

print("translations_status=started")
translations = subprocess.run(
    ["npm", "run", "build:translations"],
    cwd="frontend/packages/ui",
    capture_output=True,
    text=True,
    timeout=180,
)
if translations.returncode != 0:
    print_tail("translations_status", translations.stdout + translations.stderr, derived, limit=120)
    sys.exit(translations.returncode)
print("translations_status=passed")

build_cmd = [
    "xcodebuild",
    "-project",
    "apple/OpenMates.xcodeproj",
    "-scheme",
    "OpenMates_iOS",
    "-configuration",
    configuration,
    "-destination",
    "generic/platform=iOS",
    "-derivedDataPath",
    derived,
]
if allow_provisioning_updates:
    build_cmd.append("-allowProvisioningUpdates")
if entitlements_override is not None:
    build_cmd.append(f"CODE_SIGN_ENTITLEMENTS={entitlements_override}")
build_cmd.append("build")

print("build_status=started")
build = subprocess.run(build_cmd, capture_output=True, text=True, timeout=1800)
if build.returncode != 0:
    build_output = build.stdout + build.stderr
    print_tail("build_status", build_output, device_id)
    print_build_failure_hint(build_output)
    sys.exit(build.returncode)

products = pathlib.Path(derived) / "Build" / "Products" / f"{configuration}-iphoneos"
apps = [path for path in products.glob("*.app") if path.name == "OpenMates.app"]
if not apps:
    apps = [path for path in products.glob("*.app") if not path.name.endswith("Extension.app")]
if not apps:
    print("install_status=no_app_bundle")
    sys.exit(5)

app = str(apps[0])
print("build_status=passed")
print("install_status=started")
install = subprocess.run(
    ["xcrun", "devicectl", "device", "install", "app", "--device", device_id, app],
    capture_output=True,
    text=True,
    timeout=300,
)
if install.returncode != 0:
    print_tail("install_status", install.stdout + install.stderr, device_id, app, limit=100)
    sys.exit(install.returncode)

print("install_status=passed")
for line in (install.stdout + install.stderr).replace(device_id, "<device-id>").replace(app, "<app-bundle>").splitlines()[-20:]:
    print(line)
'''


WATCH_STARTUP_SCRIPT = r'''
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import time

simulator = sys.argv[1]
duration = int(sys.argv[2])
bundle_id = "org.openmates.app.watch"
scheme = "OpenMatesWatch"
project = "apple/OpenMates.xcodeproj"


def print_tail(label, text, limit=120):
    print(f"{label}=failed")
    for line in text.splitlines()[-limit:]:
        sanitized = line.replace(derived, "<derived-data>") if "derived" in globals() else line
        sanitized = sanitized.replace(artifact_dir, "<watch-startup-artifacts>") if "artifact_dir" in globals() else sanitized
        print(sanitized)


def run(label, cmd, *, timeout, cwd=None):
    print(f"{label}=started")
    result = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=timeout)
    if result.returncode != 0:
        print_tail(label, result.stdout + result.stderr)
        sys.exit(result.returncode)
    print(f"{label}=passed")
    return result


if duration < 5 or duration > 300:
    print("startup_status=invalid_duration")
    print("duration must be between 5 and 300 seconds")
    sys.exit(2)

derived = tempfile.mkdtemp(prefix="openmates-watch-startup-derived-")
artifact_dir = tempfile.mkdtemp(prefix="openmates-watch-startup-artifacts-")
print("artifact_dir=<watch-startup-artifacts>")

crash_dir = pathlib.Path.home() / "Library" / "Logs" / "DiagnosticReports"
started_at = time.time()

try:
    run(
        "settings_status",
        [
            "xcodebuild",
            "-showBuildSettings",
            "-project",
            project,
            "-scheme",
            scheme,
            "-destination",
            f"platform=watchOS Simulator,name={simulator}",
            "-derivedDataPath",
            derived,
        ],
        timeout=180,
    )
    run(
        "build_status",
        [
            "xcodebuild",
            "-project",
            project,
            "-scheme",
            scheme,
            "-destination",
            f"platform=watchOS Simulator,name={simulator}",
            "-derivedDataPath",
            derived,
            "build",
        ],
        timeout=1800,
    )

    products = pathlib.Path(derived) / "Build" / "Products" / "Debug-watchsimulator"
    apps = sorted(products.glob("OpenMatesWatch.app"))
    if not apps:
        apps = sorted(products.glob("*.app"))
    if not apps:
        print("install_status=no_app_bundle")
        sys.exit(5)
    app_path = str(apps[0])

    subprocess.run(["xcrun", "simctl", "boot", simulator], capture_output=True, text=True, timeout=120)
    run("boot_status", ["xcrun", "simctl", "bootstatus", simulator, "-b"], timeout=180)
    subprocess.run(["xcrun", "simctl", "uninstall", simulator, bundle_id], capture_output=True, text=True, timeout=120)
    print("uninstall_status=attempted")
    run("install_status", ["xcrun", "simctl", "install", simulator, app_path], timeout=180)
    launch = run("launch_status", ["xcrun", "simctl", "launch", simulator, bundle_id], timeout=120)

    pid = None
    for token in launch.stdout.split():
        if token.isdigit():
            pid = token
    if pid:
        print(f"launch_pid={pid}")
    else:
        print("startup_status=missing_launch_pid")
        sys.exit(5)

    screenshot_points = {5: "screenshot_5s", 30: "screenshot_30s"}
    deadline = time.monotonic() + duration
    captured = set()
    status = "passed"
    while time.monotonic() < deadline:
        elapsed = int(duration - max(0, deadline - time.monotonic()))
        for point, label in screenshot_points.items():
            if elapsed >= point and point not in captured:
                screenshot_path = pathlib.Path(artifact_dir) / f"{label}.png"
                shot = subprocess.run(
                    ["xcrun", "simctl", "io", simulator, "screenshot", str(screenshot_path)],
                    capture_output=True,
                    text=True,
                    timeout=60,
                )
                print(f"{label}={'passed' if shot.returncode == 0 else 'failed'}")
                captured.add(point)

        procinfo = subprocess.run(
            ["xcrun", "simctl", "spawn", simulator, "launchctl", "procinfo", pid],
            capture_output=True,
            text=True,
            timeout=30,
        )
        procinfo_text = procinfo.stdout + procinfo.stderr
        if (
            procinfo.returncode != 0
            or "No such process" in procinfo_text
            or "not managed by launchd" in procinfo_text
        ):
            status = "process_exited"
            break

        recent_crashes = []
        if crash_dir.exists():
            for path in crash_dir.glob("*OpenMatesWatch*"):
                try:
                    if path.stat().st_mtime >= started_at:
                        recent_crashes.append(path)
                except OSError:
                    pass
        if recent_crashes:
            print("crash_report_status=found")
            print("crash_report_count=" + str(len(recent_crashes)))
            status = "crash_report_found"
            break

        time.sleep(2)

    for point, label in screenshot_points.items():
        if point <= duration and point not in captured:
            screenshot_path = pathlib.Path(artifact_dir) / f"{label}.png"
            shot = subprocess.run(
                ["xcrun", "simctl", "io", simulator, "screenshot", str(screenshot_path)],
                capture_output=True,
                text=True,
                timeout=60,
            )
            print(f"{label}={'passed' if shot.returncode == 0 else 'failed'}")

    logs = subprocess.run(
        [
            "xcrun",
            "simctl",
            "spawn",
            simulator,
            "log",
            "show",
            "--last",
            f"{max(duration, 30)}s",
            "--predicate",
            f"process == '{scheme}' OR eventMessage CONTAINS '{bundle_id}'",
            "--style",
            "compact",
        ],
        capture_output=True,
        text=True,
        timeout=120,
    )
    log_path = pathlib.Path(artifact_dir) / "watch-startup.log"
    log_path.write_text(logs.stdout + logs.stderr, encoding="utf-8")
    print("log_capture_status=passed" if logs.returncode == 0 else "log_capture_status=partial")
    print(f"startup_status={status}")
    sys.exit(0 if status == "passed" else 6)
finally:
    shutil.rmtree(derived, ignore_errors=True)
    shutil.rmtree(artifact_dir, ignore_errors=True)
'''


APPLE_REMOTE_DOCTOR_SCRIPT = r'''
import pathlib
import subprocess
import sys

repo_path = sys.argv[1] if len(sys.argv) > 1 else ""


def run(label, cmd, *, cwd=None, timeout=60, required=True):
    result = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=timeout)
    print(f"{label}={'passed' if result.returncode == 0 else 'failed'}")
    if result.returncode != 0:
        for line in (result.stdout + result.stderr).splitlines()[-20:]:
            print(line.replace(repo_path, "<repo-path>") if repo_path else line)
        if required:
            return False
    return result.returncode == 0


ok = True
ok = run("xcode_status", ["xcodebuild", "-version"], timeout=30) and ok
ok = run("simctl_status", ["xcrun", "simctl", "list", "devices", "available"], timeout=60) and ok

if not repo_path:
    print("repo_status=missing_config")
    print("hint=Set OPENMATES_APPLE_REPO_PATH or repo_path in local apple-remote config.")
    sys.exit(3)

repo = pathlib.Path(repo_path)
project = repo / "apple" / "OpenMates.xcodeproj"
project_yml = repo / "apple" / "project.yml"
print(f"repo_path_configured={bool(repo_path)}")
if not project.exists():
    print("project_status=project_not_found")
    sys.exit(3)
print("project_status=passed")

run("git_status", ["git", "status", "--short"], cwd=repo, timeout=30, required=False)
ok = run("scheme_status", ["xcodebuild", "-list", "-project", "apple/OpenMates.xcodeproj"], cwd=repo, timeout=120) and ok

watch_test_status = "unknown"
if project_yml.exists():
    text = project_yml.read_text(encoding="utf-8")
    has_watch_scheme = "OpenMatesWatch:" in text
    has_watch_test_scheme = "OpenMatesWatchUITests" in text
    if has_watch_scheme and not has_watch_test_scheme:
        watch_test_status = "no_dedicated_watch_test_scheme"
    elif has_watch_test_scheme:
        watch_test_status = "dedicated_scheme_present"
    else:
        watch_test_status = "watch_scheme_missing"
print(f"watch_test_status={watch_test_status}")
print("watch_test_hint=Use test-ios --only-testing OpenMatesTests/<Watch...> for current Watch unit tests, or verify-watch-startup for runtime launch checks." if watch_test_status == "no_dedicated_watch_test_scheme" else "watch_test_hint=none")

sys.exit(0 if ok else 4)
'''


IOS_STARTUP_SCRIPT = r'''
import pathlib
import shutil
import subprocess
import sys
import tempfile
import time

simulator = sys.argv[1]
duration = int(sys.argv[2])
fresh_install = sys.argv[3] == "1" if len(sys.argv) > 3 else False
bundle_id = "org.openmates.app"
scheme = "OpenMates_iOS"
project = "apple/OpenMates.xcodeproj"


def print_tail(label, text, limit=120):
    print(f"{label}=failed")
    for line in text.splitlines()[-limit:]:
        sanitized = line.replace(derived, "<derived-data>") if "derived" in globals() else line
        sanitized = sanitized.replace(artifact_dir, "<ios-startup-artifacts>") if "artifact_dir" in globals() else sanitized
        print(sanitized)


def run(label, cmd, *, timeout, cwd=None):
    print(f"{label}=started")
    result = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=timeout)
    if result.returncode != 0:
        print_tail(label, result.stdout + result.stderr)
        sys.exit(result.returncode)
    print(f"{label}=passed")
    return result


if duration < 5 or duration > 300:
    print("startup_status=invalid_duration")
    print("duration must be between 5 and 300 seconds")
    sys.exit(2)

derived = tempfile.mkdtemp(prefix="openmates-ios-startup-derived-")
artifact_dir = tempfile.mkdtemp(prefix="openmates-ios-startup-artifacts-")
print("artifact_dir=<ios-startup-artifacts>")
crash_dir = pathlib.Path.home() / "Library" / "Logs" / "DiagnosticReports"
started_at = time.time()

try:
    run("translations_status", ["npm", "run", "build:translations"], cwd="frontend/packages/ui", timeout=180)
    run(
        "settings_status",
        [
            "xcodebuild",
            "-showBuildSettings",
            "-project",
            project,
            "-scheme",
            scheme,
            "-destination",
            f"platform=iOS Simulator,name={simulator}",
            "-derivedDataPath",
            derived,
        ],
        timeout=180,
    )
    run(
        "build_status",
        [
            "xcodebuild",
            "-project",
            project,
            "-scheme",
            scheme,
            "-destination",
            f"platform=iOS Simulator,name={simulator}",
            "-derivedDataPath",
            derived,
            "build",
        ],
        timeout=1800,
    )
    products = pathlib.Path(derived) / "Build" / "Products" / "Debug-iphonesimulator"
    apps = sorted(products.glob("OpenMates.app")) or sorted(products.glob("*.app"))
    if not apps:
        print("install_status=no_app_bundle")
        sys.exit(5)
    app_path = str(apps[0])
    subprocess.run(["xcrun", "simctl", "boot", simulator], capture_output=True, text=True, timeout=120)
    run("boot_status", ["xcrun", "simctl", "bootstatus", simulator, "-b"], timeout=180)
    if fresh_install:
        uninstall = subprocess.run(["xcrun", "simctl", "uninstall", simulator, bundle_id], capture_output=True, text=True, timeout=120)
        uninstall_text = uninstall.stdout + uninstall.stderr
        if uninstall.returncode != 0 and "No such app" not in uninstall_text and "not installed" not in uninstall_text:
            print_tail("uninstall_status", uninstall_text)
            sys.exit(uninstall.returncode)
        print("uninstall_status=passed" if uninstall.returncode == 0 else "uninstall_status=already_absent")
    else:
        print("uninstall_status=skipped")
    run("install_status", ["xcrun", "simctl", "install", simulator, app_path], timeout=180)
    launch = run("launch_status", ["xcrun", "simctl", "launch", simulator, bundle_id], timeout=120)
    pid = next((token for token in launch.stdout.split() if token.isdigit()), None)
    if not pid:
        print("startup_status=missing_launch_pid")
        sys.exit(5)
    print(f"launch_pid={pid}")

    screenshot_points = {5: "screenshot_5s", 30: "screenshot_30s"}
    deadline = time.monotonic() + duration
    captured = set()
    status = "passed"
    while time.monotonic() < deadline:
        elapsed = int(duration - max(0, deadline - time.monotonic()))
        for point, label in screenshot_points.items():
            if elapsed >= point and point not in captured:
                screenshot_path = pathlib.Path(artifact_dir) / f"{label}.png"
                shot = subprocess.run(["xcrun", "simctl", "io", simulator, "screenshot", str(screenshot_path)], capture_output=True, text=True, timeout=60)
                print(f"{label}={'passed' if shot.returncode == 0 else 'failed'}")
                captured.add(point)
        procinfo = subprocess.run(["xcrun", "simctl", "spawn", simulator, "launchctl", "procinfo", pid], capture_output=True, text=True, timeout=30)
        procinfo_text = procinfo.stdout + procinfo.stderr
        if procinfo.returncode != 0 or "No such process" in procinfo_text or "not managed by launchd" in procinfo_text:
            status = "process_exited"
            break
        recent_crashes = []
        if crash_dir.exists():
            for path in crash_dir.glob("*OpenMates*"):
                try:
                    if path.stat().st_mtime >= started_at:
                        recent_crashes.append(path)
                except OSError:
                    pass
        if recent_crashes:
            print("crash_report_status=found")
            print("crash_report_count=" + str(len(recent_crashes)))
            status = "crash_report_found"
            break
        time.sleep(2)

    for point, label in screenshot_points.items():
        if point <= duration and point not in captured:
            screenshot_path = pathlib.Path(artifact_dir) / f"{label}.png"
            shot = subprocess.run(["xcrun", "simctl", "io", simulator, "screenshot", str(screenshot_path)], capture_output=True, text=True, timeout=60)
            print(f"{label}={'passed' if shot.returncode == 0 else 'failed'}")
    logs = subprocess.run(["xcrun", "simctl", "spawn", simulator, "log", "show", "--last", f"{max(duration, 30)}s", "--predicate", f"process == 'OpenMates' OR eventMessage CONTAINS '{bundle_id}'", "--style", "compact"], capture_output=True, text=True, timeout=120)
    log_path = pathlib.Path(artifact_dir) / "ios-startup.log"
    log_path.write_text(logs.stdout + logs.stderr, encoding="utf-8")
    print("log_capture_status=passed" if logs.returncode == 0 else "log_capture_status=partial")
    print(f"startup_status={status}")
    sys.exit(0 if status == "passed" else 6)
finally:
    shutil.rmtree(derived, ignore_errors=True)
    shutil.rmtree(artifact_dir, ignore_errors=True)
'''


MACOS_STARTUP_SCRIPT = r'''
import pathlib
import shutil
import subprocess
import sys
import tempfile
import time

duration = int(sys.argv[1])
bundle_id = "org.openmates.app"
scheme = "OpenMates_macOS"
project = "apple/OpenMates.xcodeproj"


def print_tail(label, text, limit=120):
    print(f"{label}=failed")
    for line in text.splitlines()[-limit:]:
        sanitized = line.replace(derived, "<derived-data>") if "derived" in globals() else line
        sanitized = sanitized.replace(artifact_dir, "<macos-startup-artifacts>") if "artifact_dir" in globals() else sanitized
        print(sanitized)


def run(label, cmd, *, timeout, cwd=None):
    print(f"{label}=started")
    result = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=timeout)
    if result.returncode != 0:
        print_tail(label, result.stdout + result.stderr)
        sys.exit(result.returncode)
    print(f"{label}=passed")
    return result


if duration < 5 or duration > 300:
    print("startup_status=invalid_duration")
    print("duration must be between 5 and 300 seconds")
    sys.exit(2)

derived = tempfile.mkdtemp(prefix="openmates-macos-startup-derived-")
artifact_dir = tempfile.mkdtemp(prefix="openmates-macos-startup-artifacts-")
print("artifact_dir=<macos-startup-artifacts>")
crash_dir = pathlib.Path.home() / "Library" / "Logs" / "DiagnosticReports"
started_at = time.time()
process = None

try:
    run("translations_status", ["npm", "run", "build:translations"], cwd="frontend/packages/ui", timeout=180)
    run("settings_status", ["xcodebuild", "-showBuildSettings", "-project", project, "-scheme", scheme, "-destination", "platform=macOS", "-derivedDataPath", derived], timeout=180)
    run("build_status", ["xcodebuild", "-project", project, "-scheme", scheme, "-destination", "platform=macOS", "-derivedDataPath", derived, "build"], timeout=1800)
    products = pathlib.Path(derived) / "Build" / "Products" / "Debug"
    apps = sorted(products.glob("OpenMates.app")) or sorted(products.glob("*.app"))
    if not apps:
        print("launch_status=no_app_bundle")
        sys.exit(5)
    app_path = str(apps[0])
    executable = pathlib.Path(app_path) / "Contents" / "MacOS" / "OpenMates"
    if not executable.exists():
        print("launch_status=no_executable")
        sys.exit(5)
    print("launch_status=started")
    process = subprocess.Popen([str(executable)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    print("launch_status=passed")
    print(f"launch_pid={process.pid}")

    screenshot_points = {5: "screenshot_5s", 30: "screenshot_30s"}
    deadline = time.monotonic() + duration
    captured = set()
    status = "passed"
    while time.monotonic() < deadline:
        elapsed = int(duration - max(0, deadline - time.monotonic()))
        for point, label in screenshot_points.items():
            if elapsed >= point and point not in captured:
                print(f"{label}=skipped_privacy")
                captured.add(point)
        if process.poll() is not None:
            status = "process_exited"
            break
        recent_crashes = []
        if crash_dir.exists():
            for path in crash_dir.glob("*OpenMates*"):
                try:
                    if path.stat().st_mtime >= started_at:
                        recent_crashes.append(path)
                except OSError:
                    pass
        if recent_crashes:
            print("crash_report_status=found")
            print("crash_report_count=" + str(len(recent_crashes)))
            status = "crash_report_found"
            break
        time.sleep(2)

    logs = subprocess.run(["log", "show", "--last", f"{max(duration, 30)}s", "--predicate", f"process == 'OpenMates' OR eventMessage CONTAINS '{bundle_id}'", "--style", "compact"], capture_output=True, text=True, timeout=120)
    print("log_capture_status=passed" if logs.returncode == 0 else "log_capture_status=partial")
    print(f"startup_status={status}")
    sys.exit(0 if status == "passed" else 6)
finally:
    if process is not None and process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
    shutil.rmtree(derived, ignore_errors=True)
    shutil.rmtree(artifact_dir, ignore_errors=True)
'''


TESTFLIGHT_IOS_SCRIPT = r'''
import base64
import hashlib
import json
import os
import pathlib
import plistlib
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

internal_only = sys.argv[1] == "1"
target_platform = sys.argv[2] if len(sys.argv) > 2 else "ios"
MIN_TESTFLIGHT_WHATS_NEW_LINES = 2
testflight_whats_new = ""
testflight_whats_new_locale = "en-US"
notes_mode = sys.argv[5] if len(sys.argv) > 5 else ""
requested_build_number = os.environ.get("OPENMATES_UNIFIED_BUILD_NUMBER")
if requested_build_number:
    requested_build_number = requested_build_number.strip()
    if not re.fullmatch(r"\d{1,4}(?:\.\d{1,2}){0,2}", requested_build_number):
        print("build_number_status=invalid")
        sys.exit(2)
    print(f"build_number_status=unified:{requested_build_number}")
else:
    requested_build_number = None
if len(sys.argv) > 3 and sys.argv[3]:
    testflight_whats_new = base64.b64decode(sys.argv[3]).decode("utf-8").strip()
if len(sys.argv) > 4 and sys.argv[4]:
    testflight_whats_new_locale = sys.argv[4]
if len([line for line in testflight_whats_new.splitlines() if line.strip()]) < MIN_TESTFLIGHT_WHATS_NEW_LINES:
    print("whats_new_status=too_short")
    print(f"hint=App Store Connect TestFlight What to Test text must contain at least {MIN_TESTFLIGHT_WHATS_NEW_LINES} non-empty lines.")
    sys.exit(2)
if len(testflight_whats_new) > 4000:
    print("whats_new_status=too_long")
    print("hint=App Store Connect TestFlight What to Test text must be 4000 characters or less.")
    sys.exit(2)
build_keychain_path = None
distribution_identity_name = ""
distribution_identity_sha1 = ""
installer_identity_sha1 = ""
profile_names = {}
previous_testflight_build_ids = set()
APP_GROUP_IDENTIFIER = "group.org.openmates.app.shared"
if target_platform == "ios":
    scheme_name = "OpenMates_iOS"
    archive_filename = "OpenMates.xcarchive"
    archive_destination = "generic/platform=iOS"
    profile_type = "IOS_APP_STORE"
    certificate_type_filter = "IOS_DISTRIBUTION"
    profile_extension = "mobileprovision"
    bundle_id_platform = "IOS"
    archive_without_signing = False
    BUNDLE_IDS = (
        "org.openmates.app",
        "org.openmates.app.share",
        "org.openmates.app.notification-service",
        "org.openmates.app.notification-content",
        "org.openmates.app.broadcast",
        "org.openmates.app.widget",
        "org.openmates.app.watch",
    )
    REQUIRED_APP_GROUP_BUNDLE_IDS = set(BUNDLE_IDS) - {
        "org.openmates.app.watch",
    }
    REQUIRED_KEYCHAIN_GROUP_BUNDLE_IDS = set()
    REQUIRED_PUSH_NOTIFICATION_BUNDLE_IDS = {"org.openmates.app"}
elif target_platform == "macos":
    scheme_name = "OpenMates_macOS"
    archive_filename = "OpenMatesMac.xcarchive"
    archive_destination = "generic/platform=macOS"
    profile_type = "MAC_APP_STORE"
    certificate_type_filter = "DISTRIBUTION"
    profile_extension = "provisionprofile"
    bundle_id_platform = "MAC_OS"
    archive_without_signing = True
    BUNDLE_IDS = (
        "org.openmates.app",
        "org.openmates.app.sharemacos",
        "org.openmates.app.widgetmacos",
        "org.openmates.app.notification-servicemacos",
    )
    REQUIRED_APP_GROUP_BUNDLE_IDS = set(BUNDLE_IDS)
    REQUIRED_KEYCHAIN_GROUP_BUNDLE_IDS = set()
    REQUIRED_PUSH_NOTIFICATION_BUNDLE_IDS = set()
elif target_platform == "watchos":
    scheme_name = "OpenMatesWatch"
    archive_filename = "OpenMatesWatch.xcarchive"
    archive_destination = "generic/platform=watchOS"
    profile_type = "IOS_APP_STORE"
    certificate_type_filter = "IOS_DISTRIBUTION"
    profile_extension = "mobileprovision"
    bundle_id_platform = "IOS"
    archive_without_signing = False
    BUNDLE_IDS = (
        "org.openmates.app.watch",
    )
    REQUIRED_APP_GROUP_BUNDLE_IDS = set()
    REQUIRED_KEYCHAIN_GROUP_BUNDLE_IDS = set()
    REQUIRED_PUSH_NOTIFICATION_BUNDLE_IDS = set()
else:
    print(f"unsupported_target_platform={target_platform}")
    sys.exit(2)


def auth_args():
    key_path = os.environ.get("APP_STORE_CONNECT_API_KEY_PATH")
    key_id = os.environ.get("APP_STORE_CONNECT_API_KEY_ID")
    issuer_id = os.environ.get("APP_STORE_CONNECT_API_ISSUER_ID")
    if key_path and key_id and issuer_id:
        return [
            "-authenticationKeyPath",
            os.path.expanduser(key_path),
            "-authenticationKeyID",
            key_id,
            "-authenticationKeyIssuerID",
            issuer_id,
        ]
    return []


def print_tail(label, text, tmp_dir=None, limit=160):
    print(f"{label}=failed")
    sanitized = text
    if tmp_dir:
        sanitized = sanitized.replace(tmp_dir, "<macos-peer-tmp>")
    api_key_path = os.environ.get("APP_STORE_CONNECT_API_KEY_PATH")
    if api_key_path:
        sanitized = sanitized.replace(api_key_path, "<app-store-connect-api-key>")
    sanitized = re.sub(r"/Users/[^\s]+", "<macos-peer-path>", sanitized)
    for line in sanitized.splitlines()[-limit:]:
        print(line)


def build_translations():
    print("translations_status=started")
    result = subprocess.run(
        ["npm", "run", "build:translations"],
        cwd="frontend/packages/ui",
        capture_output=True,
        text=True,
        timeout=180,
    )
    if result.returncode != 0:
        print_tail("translations_status", result.stdout + result.stderr, limit=120)
        sys.exit(result.returncode)
    print("translations_status=passed")


def build_tokens():
    print("tokens_status=started")
    result = subprocess.run(
        ["npm", "run", "build:tokens"],
        cwd="frontend/packages/ui",
        capture_output=True,
        text=True,
        timeout=180,
    )
    if result.returncode != 0:
        print_tail("tokens_status", result.stdout + result.stderr, limit=120)
        sys.exit(result.returncode)
    print("tokens_status=passed")


def b64url(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def der_ecdsa_to_raw_jws_signature(der_signature):
    if len(der_signature) < 8 or der_signature[0] != 0x30:
        raise ValueError("Unexpected ECDSA signature format")
    index = 2
    if der_signature[1] & 0x80:
        length_bytes = der_signature[1] & 0x7F
        index = 2 + length_bytes
    if der_signature[index] != 0x02:
        raise ValueError("Missing ECDSA R integer")
    r_length = der_signature[index + 1]
    r_start = index + 2
    r = der_signature[r_start:r_start + r_length].lstrip(b"\x00")
    s_index = r_start + r_length
    if der_signature[s_index] != 0x02:
        raise ValueError("Missing ECDSA S integer")
    s_length = der_signature[s_index + 1]
    s_start = s_index + 2
    s = der_signature[s_start:s_start + s_length].lstrip(b"\x00")
    return r.rjust(32, b"\x00") + s.rjust(32, b"\x00")


def app_store_connect_jwt():
    key_path = os.path.expanduser(os.environ.get("APP_STORE_CONNECT_API_KEY_PATH", ""))
    key_id = os.environ.get("APP_STORE_CONNECT_API_KEY_ID")
    issuer_id = os.environ.get("APP_STORE_CONNECT_API_ISSUER_ID")
    if not key_path or not key_id or not issuer_id:
        print("profile_create=missing_app_store_connect_api_auth")
        sys.exit(2)
    now = int(time.time())
    header = {"alg": "ES256", "kid": key_id, "typ": "JWT"}
    payload = {"iss": issuer_id, "iat": now, "exp": now + 1200, "aud": "appstoreconnect-v1"}
    signing_input = ".".join([
        b64url(json.dumps(header, separators=(",", ":")).encode("utf-8")),
        b64url(json.dumps(payload, separators=(",", ":")).encode("utf-8")),
    ])
    signer = subprocess.run(
        ["openssl", "dgst", "-sha256", "-sign", key_path, "-binary"],
        input=signing_input.encode("ascii"),
        capture_output=True,
        timeout=30,
    )
    if signer.returncode != 0:
        print_tail("jwt_signing", signer.stderr.decode("utf-8", "replace"), limit=80)
        sys.exit(signer.returncode)
    signature = der_ecdsa_to_raw_jws_signature(signer.stdout)
    return f"{signing_input}.{b64url(signature)}"


def asc_request(path, method="GET", body=None):
    data = None if body is None else json.dumps(body).encode("utf-8")
    request = urllib.request.Request(
        f"https://api.appstoreconnect.apple.com/v1/{path}",
        data=data,
        headers={
            "Authorization": f"Bearer {app_store_connect_jwt()}",
            "Content-Type": "application/json",
        },
        method=method,
    )
    for attempt in range(3):
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                content = response.read().decode("utf-8")
                return json.loads(content) if content else {}
        except urllib.error.HTTPError as exc:
            body_text = exc.read().decode("utf-8", "replace")
            print(f"asc_http_status={exc.code}")
            print_tail("asc_request", body_text, limit=120)
            sys.exit(1)
        except (TimeoutError, socket.timeout, urllib.error.URLError):
            if attempt == 2:
                print("asc_request=timeout")
                sys.exit(1)
            time.sleep(3)
    print("asc_request=failed")
    sys.exit(1)


def latest_app_store_build_for_notes(excluded_build_ids=None, wait_for_new=True):
    excluded_build_ids = set(excluded_build_ids or [])
    apps_query = urllib.parse.urlencode({"filter[bundleId]": "org.openmates.app", "limit": "10"})
    apps = asc_request(f"apps?{apps_query}").get("data", [])
    if not apps:
        print("whats_new_status=missing_app")
        sys.exit(1)

    expected_platform = "MAC_OS" if target_platform == "macos" else "IOS"
    attempts = 20 if wait_for_new else 1
    for attempt in range(attempts):
        for app in apps:
            app_id = app.get("id")
            builds_query = urllib.parse.urlencode({
                "filter[app]": app_id,
                **({"filter[version]": requested_build_number} if requested_build_number else {}),
                "include": "preReleaseVersion",
                "limit": "20",
                "sort": "-uploadedDate",
            })
            response = asc_request(f"builds?{builds_query}")
            pre_release_versions = {
                item.get("id"): item.get("attributes", {})
                for item in response.get("included", [])
                if item.get("type") == "preReleaseVersions"
            }
            for build in response.get("data", []):
                pre_release_id = build.get("relationships", {}).get("preReleaseVersion", {}).get("data", {}).get("id")
                platform = pre_release_versions.get(pre_release_id, {}).get("platform")
                number = build.get("attributes", {}).get("version")
                if (platform == expected_platform and build.get("id") not in excluded_build_ids
                        and (requested_build_number is None or number == requested_build_number)):
                    return build
        if attempt < attempts - 1:
            time.sleep(30)

    if not wait_for_new:
        return None

    print(f"whats_new_status=missing_build:{expected_platform}")
    sys.exit(1)


def upsert_testflight_whats_new():
    if not testflight_whats_new:
        return
    if target_platform == "watchos":
        print("whats_new_status=skipped_watchos")
        return

    build = latest_app_store_build_for_notes(excluded_build_ids=previous_testflight_build_ids)
    build_id = build.get("id")
    if not build_id:
        print("whats_new_status=missing_build_id")
        sys.exit(1)

    localizations = asc_request(f"builds/{build_id}/betaBuildLocalizations?limit=200").get("data", [])
    existing = next(
        (
            item for item in localizations
            if item.get("attributes", {}).get("locale") == testflight_whats_new_locale
        ),
        None,
    )
    if existing and existing.get("id"):
        asc_request(
            f"betaBuildLocalizations/{existing['id']}",
            method="PATCH",
            body={
                "data": {
                    "type": "betaBuildLocalizations",
                    "id": existing["id"],
                    "attributes": {"whatsNew": testflight_whats_new},
                }
            },
        )
        print(f"whats_new_status=updated:{testflight_whats_new_locale}")
        return

    asc_request(
        "betaBuildLocalizations",
        method="POST",
        body={
            "data": {
                "type": "betaBuildLocalizations",
                "attributes": {
                    "locale": testflight_whats_new_locale,
                    "whatsNew": testflight_whats_new,
                },
                "relationships": {
                    "build": {"data": {"type": "builds", "id": build_id}}
                },
            }
        },
    )
    print(f"whats_new_status=created:{testflight_whats_new_locale}")


def parse_keychain_list(output):
    keychains = []
    for line in output.splitlines():
        cleaned = line.strip().strip('"')
        if cleaned:
            keychains.append(cleaned)
    return keychains


def use_build_keychain_if_present():
    global build_keychain_path
    password_path = pathlib.Path.home() / ".config" / "openmates" / "apple-build-keychain-password"
    keychain = pathlib.Path.home() / "Library" / "Keychains" / "openmates-build.keychain-db"
    if not password_path.exists() or not keychain.exists():
        return []
    password = password_path.read_text(encoding="utf-8").strip()
    unlock = subprocess.run(["security", "unlock-keychain", "-p", password, str(keychain)], capture_output=True, text=True, timeout=30)
    if unlock.returncode != 0:
        print_tail("build_keychain_unlock", unlock.stdout + unlock.stderr, limit=80)
        sys.exit(unlock.returncode)
    partition_list = subprocess.run(
        ["security", "set-key-partition-list", "-S", "apple-tool:,apple:,codesign:", "-s", "-k", password, str(keychain)],
        capture_output=True,
        text=True,
        timeout=60,
    )
    if partition_list.returncode != 0:
        print_tail("build_keychain_partition_list", partition_list.stdout + partition_list.stderr, limit=80)
        sys.exit(partition_list.returncode)
    build_keychain_path = str(keychain)
    return [build_keychain_path]


def preflight_signing():
    global distribution_identity_name, distribution_identity_sha1, installer_identity_sha1
    keychain_args = use_build_keychain_if_present()
    identities = subprocess.run(
        ["security", "find-identity", "-v", "-p", "codesigning", *keychain_args],
        capture_output=True,
        text=True,
        timeout=30,
    )
    if identities.returncode != 0:
        print_tail("preflight_status", identities.stdout + identities.stderr, limit=80)
        sys.exit(identities.returncode)

    identity_lines = identities.stdout.splitlines()
    development_identity = next((line.split('"')[0].split(")", 1)[-1].strip() for line in identity_lines if "Apple Development:" in line or "iPhone Developer:" in line), "")
    if target_platform == "macos":
        distribution_identity_line = next((line for line in identity_lines if "Apple Distribution:" in line), "")
    else:
        distribution_identity_line = next((line for line in identity_lines if "Apple Distribution:" in line or "iPhone Distribution:" in line), "")
    if distribution_identity_line:
        distribution_identity_sha1 = distribution_identity_line.split()[1].upper()
        distribution_identity_name = distribution_identity_line.split('"')[1]
    distribution_identity = bool(distribution_identity_name)

    if not distribution_identity:
        print("distribution_identity=missing")
        print("hint=Create or download an Apple Distribution certificate in Xcode before TestFlight upload.")

    if target_platform == "macos":
        installer_certificate = subprocess.run(
            ["security", "find-certificate", "-a", "-Z", "-c", "3rd Party Mac Developer Installer", *keychain_args],
            capture_output=True,
            text=True,
            timeout=30,
        )
        if installer_certificate.returncode != 0 or "3rd Party Mac Developer Installer" not in installer_certificate.stdout:
            print("installer_distribution_identity=missing")
            print("hint=Run ensure-mac-installer-distribution-certificate --create before macOS TestFlight upload.")
            sys.exit(1)
        for line in installer_certificate.stdout.splitlines():
            if line.strip().startswith("SHA-1 hash:"):
                installer_identity_sha1 = line.split(":", 1)[1].strip().upper()
                break
        if not installer_identity_sha1:
            print("installer_distribution_identity=missing_sha1")
            sys.exit(1)

    probe_identity = distribution_identity_name or development_identity
    if probe_identity:
        probe_dir = tempfile.mkdtemp(prefix="openmates-codesign-preflight-")
        probe_path = pathlib.Path(probe_dir) / "probe"
        try:
            subprocess.run(["cp", "/bin/ls", str(probe_path)], check=True, capture_output=True, text=True, timeout=30)
            probe = subprocess.run(
                ["codesign", "--force", "--sign", probe_identity, "--timestamp=none", str(probe_path)],
                capture_output=True,
                text=True,
                timeout=60,
            )
        finally:
            shutil.rmtree(probe_dir, ignore_errors=True)
        if probe.returncode != 0:
            print_tail("preflight_status", probe.stdout + probe.stderr, probe_dir, limit=80)
            print("hint=Allow codesign private-key access in Keychain Access or archive once from Xcode and choose Always Allow.")
            sys.exit(probe.returncode)

    if not distribution_identity:
        sys.exit(1)

    print("preflight_status=passed")


def sha1_for_der_base64(content):
    der = base64.b64decode(content)
    return subprocess.run(["shasum", "-a", "1"], input=der, capture_output=True, timeout=30).stdout.decode("utf-8").split()[0].upper()


def matching_distribution_certificate_id():
    query = urllib.parse.urlencode({"filter[certificateType]": certificate_type_filter, "limit": "200"})
    response = asc_request(f"certificates?{query}")
    for certificate in response.get("data", []):
        content = certificate.get("attributes", {}).get("certificateContent")
        if content and sha1_for_der_base64(content) == distribution_identity_sha1:
            return certificate.get("id")
    print("profile_create=matching_distribution_certificate_missing")
    sys.exit(1)


def bundle_id_record_id(identifier):
    # filter[identifier] also returns partial matches (org.openmates.app finds
    # org.openmates.app.broadcast), so only an exact identifier counts.
    query = urllib.parse.urlencode({"filter[identifier]": identifier, "limit": "200"})
    response = asc_request(f"bundleIds?{query}")
    data = [record for record in response.get("data", [])
            if record.get("attributes", {}).get("identifier") == identifier]
    if not data:
        name = "OpenMates" if identifier == "org.openmates.app" else f"OpenMates {identifier.rsplit('.', 1)[-1]}"
        created = asc_request("bundleIds", method="POST", body={
            "data": {
                "type": "bundleIds",
                "attributes": {
                    "identifier": identifier,
                    "name": name,
                    "platform": bundle_id_platform,
                },
            }
        })
        bundle_id = created.get("data", {}).get("id")
        if not bundle_id:
            print(f"profile_create=bundle_id_missing:{identifier}")
            sys.exit(1)
        print(f"bundle_id_create=passed:{identifier}")
        return bundle_id
    return data[0].get("id")


def capability_attributes(capability_type):
    attributes = {"capabilityType": capability_type}
    return attributes


def existing_capability_id(bundle_id, capability_type):
    response = asc_request(f"bundleIds/{bundle_id}/bundleIdCapabilities")
    for capability in response.get("data", []):
        if capability.get("attributes", {}).get("capabilityType") == capability_type:
            return capability.get("id")
    return None


def enable_bundle_capability(bundle_id, capability_type):
    capability_id = existing_capability_id(bundle_id, capability_type)
    if capability_id:
        asc_request(f"bundleIdCapabilities/{capability_id}", method="PATCH", body={
            "data": {
                "type": "bundleIdCapabilities",
                "id": capability_id,
                "attributes": capability_attributes(capability_type),
            }
        })
        return
    asc_request("bundleIdCapabilities", method="POST", body={
        "data": {
            "type": "bundleIdCapabilities",
            "attributes": capability_attributes(capability_type),
            "relationships": {"bundleId": {"data": {"type": "bundleIds", "id": bundle_id}}},
        }
    })


def sync_bundle_capabilities():
    for identifier in BUNDLE_IDS:
        bundle_id = bundle_id_record_id(identifier)
        if identifier in REQUIRED_APP_GROUP_BUNDLE_IDS:
            enable_bundle_capability(bundle_id, "APP_GROUPS")
            print(f"capability_sync=passed:{identifier}:APP_GROUPS")
        if identifier in REQUIRED_KEYCHAIN_GROUP_BUNDLE_IDS:
            # App Store Connect does not expose KEYCHAIN_SHARING as a Bundle ID
            # capability. Keep validating the generated provisioning profile
            # entitlement below, but do not attempt an ASC capability mutation.
            print(f"capability_sync=skipped:{identifier}:KEYCHAIN_SHARING:not_app_store_connect_capability")
        if identifier == "org.openmates.app":
            enable_bundle_capability(bundle_id, "ASSOCIATED_DOMAINS")
            print(f"capability_sync=passed:{identifier}:ASSOCIATED_DOMAINS")
        if identifier in REQUIRED_PUSH_NOTIFICATION_BUNDLE_IDS:
            enable_bundle_capability(bundle_id, "PUSH_NOTIFICATIONS")
            print(f"capability_sync=passed:{identifier}:PUSH_NOTIFICATIONS")


def existing_profile(profile_name):
    query = urllib.parse.urlencode({"filter[name]": profile_name, "limit": "1"})
    response = asc_request(f"profiles?{query}")
    data = response.get("data", [])
    if not data:
        return None
    profile_id = data[0].get("id")
    if not profile_id:
        return None
    return asc_request(f"profiles/{profile_id}")


def delete_existing_profile(profile_name):
    query = urllib.parse.urlencode({"filter[name]": profile_name, "limit": "200"})
    response = asc_request(f"profiles?{query}")
    for profile in response.get("data", []):
        profile_id = profile.get("id")
        if not profile_id:
            continue
        asc_request(f"profiles/{profile_id}", method="DELETE")


def assert_profile_supports_required_entitlements(identifier, profile_path):
    decoded = subprocess.run(["security", "cms", "-D", "-i", str(profile_path)], capture_output=True, timeout=30)
    if decoded.returncode != 0:
        print(f"profile_entitlements=decode_failed:{identifier}")
        print_tail("profile_decode", decoded.stderr.decode("utf-8", "replace"), limit=80)
        sys.exit(decoded.returncode)
    data = plistlib.loads(decoded.stdout)
    entitlements = data.get("Entitlements", {}) if isinstance(data, dict) else {}
    if identifier in REQUIRED_APP_GROUP_BUNDLE_IDS:
        app_groups = entitlements.get("com.apple.security.application-groups", [])
        if APP_GROUP_IDENTIFIER not in app_groups:
            print(f"profile_app_group=missing:{identifier}:{APP_GROUP_IDENTIFIER}")
            print("manual_action=assign_app_group_to_bundle_id_in_apple_developer_portal")
            print("manual_path=Certificates, Identifiers & Profiles > Identifiers > App IDs > bundle ID > App Groups")
            sys.exit(1)
        print(f"profile_app_group=passed:{identifier}")
    if identifier in REQUIRED_KEYCHAIN_GROUP_BUNDLE_IDS:
        keychain_groups = entitlements.get("keychain-access-groups", [])
        keychain_group = required_keychain_group(identifier, entitlements)
        if keychain_group not in keychain_groups:
            print(f"profile_keychain_group=missing:{identifier}:{keychain_group}")
            print("manual_action=assign_keychain_sharing_group_to_bundle_id_in_apple_developer_portal")
            print("manual_path=Certificates, Identifiers & Profiles > Identifiers > App IDs > bundle ID > Keychain Sharing")
            sys.exit(1)
        print(f"profile_keychain_group=passed:{identifier}")
    if identifier in REQUIRED_PUSH_NOTIFICATION_BUNDLE_IDS:
        if entitlements.get("aps-environment") not in {"development", "production"}:
            print(f"profile_push_notifications=missing:{identifier}")
            sys.exit(1)
        print(f"profile_push_notifications=passed:{identifier}")


def create_or_download_app_store_profiles():
    certificate_id = matching_distribution_certificate_id()
    profile_dirs = provisioning_profile_dirs()
    for profiles_dir in profile_dirs:
        profiles_dir.mkdir(parents=True, exist_ok=True)
    for identifier in BUNDLE_IDS:
        profile_name = f"OpenMates {target_platform} App Store {identifier}"
        delete_existing_profile(profile_name)
        response = asc_request("profiles", method="POST", body={
            "data": {
                "type": "profiles",
                "attributes": {
                    "name": profile_name,
                    "profileType": profile_type,
                },
                "relationships": {
                    "bundleId": {"data": {"type": "bundleIds", "id": bundle_id_record_id(identifier)}},
                    "certificates": {"data": [{"type": "certificates", "id": certificate_id}]},
                },
            }
        })
        attributes = response.get("data", {}).get("attributes", {})
        profile_content = attributes.get("profileContent")
        profile_uuid = attributes.get("uuid") or response.get("data", {}).get("id")
        if not profile_content or not profile_uuid:
            print(f"profile_create=missing_content:{identifier}")
            sys.exit(1)
        profile_bytes = base64.b64decode(profile_content)
        profile_path = profile_dirs[0] / f"{profile_uuid}.{profile_extension}"
        for profiles_dir in profile_dirs:
            (profiles_dir / f"{profile_uuid}.{profile_extension}").write_bytes(profile_bytes)
        assert_profile_supports_required_entitlements(identifier, profile_path)
        profile_data = decoded_profile(profile_path)
        installed_uuid = profile_data.get("UUID") if profile_data else None
        profile_names[identifier] = installed_uuid or profile_uuid
        print(f"profile_create=passed:{identifier}")


def clean_openmates_provisioning_profiles():
    profile_dirs = [
        pathlib.Path.home() / "Library" / "MobileDevice" / "Provisioning Profiles",
        pathlib.Path.home() / "Library" / "Developer" / "Xcode" / "UserData" / "Provisioning Profiles",
    ]
    backup_dir = pathlib.Path(tempfile.mkdtemp(prefix="openmates-profiles-backup-"))
    moved = 0
    existing_dirs = [profiles_dir for profiles_dir in profile_dirs if profiles_dir.exists()]
    if not existing_dirs:
        print("provisioning_profile_cleanup=profiles_dir_missing")
        return
    for profiles_dir in existing_dirs:
        for profile in [*profiles_dir.glob("*.mobileprovision"), *profiles_dir.glob("*.provisionprofile")]:
            decoded = subprocess.run(["security", "cms", "-D", "-i", str(profile)], capture_output=True, timeout=30)
            if decoded.returncode != 0:
                continue
            try:
                data = plistlib.loads(decoded.stdout)
            except Exception:
                continue
            entitlements = data.get("Entitlements", {}) if isinstance(data, dict) else {}
            app_identifier = str(entitlements.get("application-identifier", ""))
            profile_name = str(data.get("Name", "")) if isinstance(data, dict) else ""
            if ".org.openmates.app" not in app_identifier and "org.openmates.app" not in profile_name:
                continue
            target = backup_dir / profile.name
            try:
                # The release TMPDIR can be on a different volume from the Xcode profiles.
                shutil.move(profile, target)
            except FileNotFoundError:
                continue
            moved += 1
    print(f"provisioning_profile_cleanup=moved:{moved}")


def has_app_store_connect_api_auth():
    return all(
        os.environ.get(name)
        for name in (
            "APP_STORE_CONNECT_API_KEY_PATH",
            "APP_STORE_CONNECT_API_KEY_ID",
            "APP_STORE_CONNECT_API_ISSUER_ID",
        )
    )


def provisioning_profile_dirs():
    return [
        pathlib.Path.home() / "Library" / "MobileDevice" / "Provisioning Profiles",
        pathlib.Path.home() / "Library" / "Developer" / "Xcode" / "UserData" / "Provisioning Profiles",
    ]


def decoded_profile(profile_path):
    decoded = subprocess.run(["security", "cms", "-D", "-i", str(profile_path)], capture_output=True, timeout=30)
    if decoded.returncode != 0:
        return None
    try:
        data = plistlib.loads(decoded.stdout)
    except Exception:
        return None
    return data if isinstance(data, dict) else None


def profile_bundle_identifier(profile_data):
    entitlements = profile_data.get("Entitlements", {}) if isinstance(profile_data, dict) else {}
    app_identifier = str(entitlements.get("application-identifier", ""))
    for identifier in BUNDLE_IDS:
        if app_identifier.endswith(f".{identifier}"):
            return identifier
    profile_name = str(profile_data.get("Name", ""))
    return next((identifier for identifier in BUNDLE_IDS if identifier in profile_name), None)


def profile_has_required_entitlements(identifier, profile_data):
    entitlements = profile_data.get("Entitlements", {}) if isinstance(profile_data, dict) else {}
    if identifier in REQUIRED_APP_GROUP_BUNDLE_IDS:
        app_groups = entitlements.get("com.apple.security.application-groups", [])
        if APP_GROUP_IDENTIFIER not in app_groups:
            print(f"profile_app_group=missing:{identifier}:{APP_GROUP_IDENTIFIER}")
            return False
    if identifier in REQUIRED_KEYCHAIN_GROUP_BUNDLE_IDS:
        keychain_groups = entitlements.get("keychain-access-groups", [])
        keychain_group = required_keychain_group(identifier, entitlements)
        if keychain_group not in keychain_groups:
            print(f"profile_keychain_group=missing:{identifier}:{keychain_group}")
            return False
    return True


def required_keychain_group(identifier, entitlements):
    app_identifier = str(entitlements.get("application-identifier", ""))
    if app_identifier.endswith(f".{identifier}"):
        return app_identifier
    return identifier


def load_installed_app_store_profiles():
    profile_names.clear()
    found = {}
    for profile_dir in provisioning_profile_dirs():
        if not profile_dir.exists():
            continue
        for profile_path in profile_dir.glob(f"*.{profile_extension}"):
            profile_data = decoded_profile(profile_path)
            if not profile_data:
                continue
            identifier = profile_bundle_identifier(profile_data)
            if not identifier or not profile_has_required_entitlements(identifier, profile_data):
                continue
            profile_uuid = profile_data.get("UUID")
            if not profile_uuid:
                continue
            found[identifier] = profile_uuid

    missing = [identifier for identifier in BUNDLE_IDS if identifier not in found]
    if missing:
        print(f"installed_profiles=missing:{','.join(missing)}")
        return False
    profile_names.update(found)
    for identifier in BUNDLE_IDS:
        print(f"installed_profile=passed:{identifier}")
    return True


def restore_latest_openmates_profile_backup():
    backup_roots = [pathlib.Path(tempfile.gettempdir()), pathlib.Path("/var/folders")]
    backups_by_path = {}
    for root in backup_roots:
        if not root.exists():
            continue
        for dirpath, dirnames, _filenames in os.walk(root):
            path = pathlib.Path(dirpath)
            if path.name.startswith("openmates-profiles-backup-"):
                backups_by_path[str(path)] = path
                dirnames[:] = []
    backups = sorted(
        backups_by_path.values(),
        key=lambda path: path.stat().st_mtime if path.exists() else 0,
        reverse=True,
    )
    if not backups:
        print("provisioning_profile_restore=backup_missing")
        return
    target_dir = provisioning_profile_dirs()[0]
    target_dir.mkdir(parents=True, exist_ok=True)
    restored = 0
    restored_identifiers = set()
    for backup in backups:
        for profile_path in backup.glob(f"*.{profile_extension}"):
            profile_data = decoded_profile(profile_path)
            identifier = profile_bundle_identifier(profile_data) if profile_data else None
            if not identifier:
                continue
            target = target_dir / profile_path.name
            if not target.exists():
                shutil.move(profile_path, target)
                restored += 1
            restored_identifiers.add(identifier)
        if all(identifier in restored_identifiers for identifier in BUNDLE_IDS):
            break
    print(f"provisioning_profile_restore=restored:{restored}")


def stamp_unsigned_macos_archive_entitlements():
    if target_platform != "macos":
        return
    from contextlib import redirect_stderr
    from io import StringIO

    sys.path.insert(0, str(pathlib.Path.cwd() / "scripts"))
    from apple_testflight_release import ReleaseError, stamp_unsigned_macos_archive

    diagnostics = StringIO()
    try:
        with redirect_stderr(diagnostics):
            stamp_unsigned_macos_archive(
                archive_path, pathlib.Path(derived) / "macos-entitlements.log", export_options["teamID"]
            )
    except (ReleaseError, subprocess.TimeoutExpired) as exc:
        print_tail("archive_entitlements_stamp", f"{diagnostics.getvalue()}\n{exc}", derived, limit=120)
        sys.exit(1)
    print("archive_entitlements_stamp=passed")


def assert_ios_archive_passkey_entitlements():
    if target_platform != "ios":
        return
    app_binary = archive_path / "Products" / "Applications" / "OpenMates.app" / "OpenMates"
    entitlements = subprocess.run(
        ["codesign", "-d", "--entitlements", ":-", str(app_binary)],
        capture_output=True,
        text=True,
        timeout=60,
    )
    if entitlements.returncode != 0:
        print_tail("archive_entitlements_check", entitlements.stdout + entitlements.stderr, derived, limit=120)
        sys.exit(entitlements.returncode)
    text = entitlements.stdout + entitlements.stderr
    required = {
        "associated_domains": "com.apple.developer.associated-domains",
        "openmates_webcredentials": "webcredentials:openmates.org",
        "app_group": APP_GROUP_IDENTIFIER,
    }
    missing = [name for name, marker in required.items() if marker not in text]
    if missing:
        print(f"archive_entitlements_check=missing:{','.join(missing)}")
        print("hint=iOS archive is not signed with OpenMates passkey/app-group entitlements; do not upload this build.")
        sys.exit(1)
    print("archive_entitlements_check=passed")


def assert_ios_archive_embeds_watch_companion():
    if target_platform != "ios":
        return
    app_path = archive_path / "Products" / "Applications" / "OpenMates.app"
    watch_apps = sorted((app_path / "Watch").glob("*.app"))
    if not watch_apps:
        print("archive_watch_companion=missing")
        print("hint=iOS TestFlight uploads must carry the OpenMates Watch companion app; do not upload a watchOS-only archive separately.")
        sys.exit(1)
    info_path = watch_apps[0] / "Info.plist"
    if not info_path.exists():
        print("archive_watch_companion=missing_info_plist")
        sys.exit(1)
    try:
        with info_path.open("rb") as handle:
            info = plistlib.load(handle)
    except Exception as exc:
        print(f"archive_watch_companion=invalid_info_plist:{type(exc).__name__}")
        sys.exit(1)
    bundle_id = info.get("CFBundleIdentifier")
    companion_id = info.get("WKCompanionAppBundleIdentifier")
    executable = info.get("CFBundleExecutable")
    modern_watch_app = info.get("WKApplication") is True
    legacy_watchkit_app = info.get("WKWatchKitApp") is True
    runs_independently = info.get("WKRunsIndependentlyOfCompanionApp")
    if bundle_id != "org.openmates.app.watch" or companion_id != "org.openmates.app":
        print("archive_watch_companion=invalid_metadata")
        print(f"watch_bundle_id={bundle_id or 'missing'}")
        print(f"watch_companion_bundle_id={companion_id or 'missing'}")
        sys.exit(1)
    if not executable:
        print("archive_watch_companion=missing_executable_metadata")
        sys.exit(1)
    if modern_watch_app:
        if runs_independently is not True:
            print("archive_watch_companion=invalid_modern_metadata")
            print(f"watch_runs_independently={runs_independently!r}")
            sys.exit(1)
        if (watch_apps[0] / "PlugIns" / "OpenMatesWatchExtension.appex").exists():
            print("archive_watch_companion=unexpected_extension")
            sys.exit(1)
        print("archive_watch_companion=passed")
        return
    if not legacy_watchkit_app:
        print("archive_watch_companion=missing_watch_application_marker")
        sys.exit(1)
    extension_path = watch_apps[0] / "PlugIns" / "OpenMatesWatchExtension.appex" / "Info.plist"
    if not extension_path.exists():
        print("archive_watch_companion=missing_extension")
        sys.exit(1)
    try:
        with extension_path.open("rb") as handle:
            extension_info = plistlib.load(handle)
    except Exception as exc:
        print(f"archive_watch_companion=invalid_extension_info_plist:{type(exc).__name__}")
        sys.exit(1)
    extension_id = extension_info.get("CFBundleIdentifier")
    extension_executable = extension_info.get("CFBundleExecutable")
    extension_attributes = extension_info.get("NSExtension", {}).get("NSExtensionAttributes", {})
    runs_independently = extension_info.get("WKRunsIndependentlyOfCompanionApp")
    if extension_id != "org.openmates.app.watch.watchkitextension" or not extension_executable or extension_attributes.get("WKAppBundleIdentifier") != "org.openmates.app.watch" or runs_independently is not True:
        print("archive_watch_companion=invalid_extension_metadata")
        print(f"watch_extension_bundle_id={extension_id or 'missing'}")
        print(f"watch_extension_executable={extension_executable or 'missing'}")
        print(f"watch_extension_app_bundle_id={extension_attributes.get('WKAppBundleIdentifier') or 'missing'}")
        print(f"watch_extension_runs_independently={runs_independently!r}")
        sys.exit(1)
    print("archive_watch_companion=passed")


WATCH_SIZE_STATUS = "archive_status"

# A cold Release archive (no Cargo target, e.g. after the low-disk cleanup) builds the
# Rust core for iOS and, with fat LTO (apple-watch profile), for the Watch device; it
# exceeded 30 minutes in request c898dd1e. The release archive itself allows 45 minutes.
ARCHIVE_TIMEOUT_SECONDS = 60 * 60


def assert_ios_archive_watch_thinned_size():
    # ITMS-90389: App Store Connect rejects the iOS build when the Watch app is over 75 MB
    # after thinning (iOS build 101: 76-77 MB). scripts/apple_watch_thinned_size.py bounds the
    # thinned size from the archive; fail above its 70 MB limit, before anything is uploaded.
    if target_platform != "ios":
        return
    result = subprocess.run([sys.executable, "scripts/apple_watch_thinned_size.py", str(archive_path)],
                            capture_output=True, text=True, timeout=300)
    print(result.stdout.strip() or result.stderr.strip()[-2000:])
    if result.returncode != 0:
        print("%s=watch_over_thinned_size_limit" % WATCH_SIZE_STATUS)
        sys.exit(1)


if notes_mode == "notes-only":
    if not requested_build_number:
        sys.exit("Notes-only publication requires the exact uploaded build number")
    upsert_testflight_whats_new()
    sys.exit(0)

preflight_signing()
build_translations()
build_tokens()
if has_app_store_connect_api_auth():
    clean_openmates_provisioning_profiles()
    sync_bundle_capabilities()
    create_or_download_app_store_profiles()
else:
    print("profile_create=missing_app_store_connect_api_auth")
    if not load_installed_app_store_profiles():
        restore_latest_openmates_profile_backup()
        if not load_installed_app_store_profiles():
            print("hint=Set App Store Connect API credentials in ~/.config/openmates/apple-remote.json or keep valid OpenMates App Store profiles installed on the Mac.")
            sys.exit(2)


derived = tempfile.mkdtemp(prefix="openmates-testflight-")
archive_path = pathlib.Path(derived) / archive_filename
export_path = pathlib.Path(derived) / "export"
export_options_path = pathlib.Path(derived) / "ExportOptions.plist"

export_options = {
    "destination": "export" if target_platform == "watchos" else "upload",
    "method": "app-store-connect",
    "provisioningProfiles": profile_names,
    "signingCertificate": distribution_identity_sha1 if target_platform == "macos" else distribution_identity_name,
    "signingStyle": "manual",
    "teamID": "Z9B2YFKN2X",
    "testFlightInternalTestingOnly": internal_only,
    "uploadSymbols": True,
}
export_options["manageAppVersionAndBuildNumber"] = requested_build_number is None
if target_platform == "macos":
    export_options["installerSigningCertificate"] = installer_identity_sha1
with export_options_path.open("wb") as handle:
    plistlib.dump(export_options, handle)

common_auth_args = auth_args()
archive_cmd = [
    "xcodebuild",
    "-jobs", "2",
    "-project",
    "apple/OpenMates.xcodeproj",
    "-scheme",
    scheme_name,
    "-configuration",
    "Release",
    "-destination",
    archive_destination,
    # Keep processed ONNX inputs and outputs within the checkout, like preflight.
    "-derivedDataPath",
    str(pathlib.Path(derived) / "DerivedData"),
    "-archivePath",
    str(archive_path),
    "DEVELOPMENT_TEAM=Z9B2YFKN2X",
    # Same as the archive preflight and apple_testflight_release.py: the Build OpenMatesCore
    # phases run cargo outside the sandbox's declared outputs (Watch target included).
    "ENABLE_USER_SCRIPT_SANDBOXING=NO",
    "archive",
]
if archive_without_signing:
    archive_cmd.insert(-1, "CODE_SIGNING_ALLOWED=NO")
else:
    archive_cmd.insert(-2, "-allowProvisioningUpdates")
    archive_cmd[-2:-2] = common_auth_args
if build_keychain_path and not archive_without_signing:
    archive_cmd.insert(-1, f"OTHER_CODE_SIGN_FLAGS=--keychain {build_keychain_path}")
if requested_build_number:
    archive_cmd.insert(-1, f"CURRENT_PROJECT_VERSION={requested_build_number}")
if target_platform == "macos":
    archive_cmd[-1:-1] = [
        f"AppIdentifierPrefix={export_options['teamID']}.",
        f"OPENMATES_ONNX_DERIVED_DATA={pathlib.Path(derived).resolve() / 'DerivedData'}",
    ]
if target_platform == "watchos":
    watch_profile = profile_names.get("org.openmates.app.watch")
    if not watch_profile:
        print("archive_status=missing_watch_profile")
        sys.exit(1)
    archive_cmd[-1:-1] = [
        "CODE_SIGN_STYLE=Manual",
        f"CODE_SIGN_IDENTITY={distribution_identity_name}",
        f"PROVISIONING_PROFILE_SPECIFIER={watch_profile}",
    ]

print("archive_status=started")
archive = subprocess.run(archive_cmd, capture_output=True, text=True, timeout=ARCHIVE_TIMEOUT_SECONDS)
if archive.returncode != 0:
    print_tail("archive_status", archive.stdout + archive.stderr, derived)
    sys.exit(archive.returncode)
print("archive_status=passed")


def repair_ios_onnx_minimum_os():
    # Same repair as apple_testflight_release.normalize_ios_onnx_packaging: ORT 1.20's
    # framework plist lacks MinimumOSVersion, which App Store Connect rejects (90530/90360).
    # The value comes from the binary's own LC_BUILD_VERSION; framework and app are re-signed
    # with the app's identity, keeping identifiers, entitlements and flags.
    if target_platform != "ios":
        return
    app = archive_path / "Products" / "Applications" / "OpenMates.app"
    framework = app / "Frameworks" / "onnxruntime.framework"
    info = framework / "Info.plist"
    if not info.exists():
        return
    metadata = plistlib.loads(info.read_bytes())
    if metadata.get("MinimumOSVersion"):
        return
    shown = subprocess.run(["xcrun", "vtool", "-show-build", str(framework / "onnxruntime")],
                           capture_output=True, text=True, timeout=60)
    minima = sorted(set(re.findall(r"(?m)^\s*minos ([0-9.]+)\s*$", shown.stdout)))
    if shown.returncode or re.findall(r"(?m)^\s*platform (\S+)\s*$", shown.stdout) != ["IOS"] or len(minima) != 1:
        print_tail("onnx_minimum_os", shown.stdout + shown.stderr, limit=40)
        sys.exit(1)
    certificates = pathlib.Path(tempfile.mkdtemp(prefix="onnx-cert-", dir=derived)) / "certificate"
    subprocess.run(["codesign", "-d", f"--extract-certificates={certificates}", str(app)],
                   capture_output=True, text=True, timeout=120)
    leaf = pathlib.Path(f"{certificates}0")
    if not leaf.is_file():
        print("onnx_minimum_os=missing_signing_certificate")
        sys.exit(1)
    identity = hashlib.sha1(leaf.read_bytes()).hexdigest().upper()
    metadata["MinimumOSVersion"] = minima[0]
    info.write_bytes(plistlib.dumps(metadata, fmt=plistlib.FMT_BINARY))
    keychain = ["--keychain", build_keychain_path] if build_keychain_path else []
    for bundle, verify in ((framework, []), (app, ["--deep"])):
        for command in (["codesign", "--force", "--sign", identity, *keychain,
                         "--preserve-metadata=identifier,entitlements,requirements,flags,runtime",
                         "--generate-entitlement-der", str(bundle)],
                        ["codesign", "--verify", *verify, "--strict", str(bundle)]):
            result = subprocess.run(command, capture_output=True, text=True, timeout=120)
            if result.returncode:
                print_tail("onnx_minimum_os", result.stdout + result.stderr, limit=40)
                sys.exit(1)
    print(f"onnx_minimum_os=repaired:{minima[0]}")


repair_ios_onnx_minimum_os()
stamp_unsigned_macos_archive_entitlements()
assert_ios_archive_passkey_entitlements()
assert_ios_archive_embeds_watch_companion()
assert_ios_archive_watch_thinned_size()

export_cmd = [
    "xcodebuild",
    "-exportArchive",
    "-archivePath",
    str(archive_path),
    "-exportPath",
    str(export_path),
    "-exportOptionsPlist",
    str(export_options_path),
    "-allowProvisioningUpdates",
    *common_auth_args,
]

if testflight_whats_new and not requested_build_number and target_platform != "watchos":
    while len(previous_testflight_build_ids) < 20:
        previous_build = latest_app_store_build_for_notes(
            excluded_build_ids=previous_testflight_build_ids,
            wait_for_new=False,
        )
        if not previous_build or not previous_build.get("id"):
            break
        previous_testflight_build_ids.add(previous_build["id"])
    print(f"whats_new_previous_build_count={len(previous_testflight_build_ids)}")

print("upload_status=started")
export = subprocess.run(export_cmd, capture_output=True, text=True, timeout=1800)
if export.returncode != 0:
    export_output = export.stdout + export.stderr
    print_tail("upload_status", export_output, derived)
    distribution_log_dirs = [pathlib.Path(derived)]
    for match in re.findall(r'Created bundle at path "([^"]+)"', export_output):
        distribution_log_dirs.append(pathlib.Path(match))
    for log_dir in distribution_log_dirs:
        for log_path in log_dir.glob("**/*.log"):
            try:
                log_text = log_path.read_text(encoding="utf-8", errors="replace")
            except OSError:
                continue
            if "requires a provisioning profile" in log_text or "Provisioning" in log_text:
                print_tail("export_log", log_text, derived, limit=220)
    sys.exit(export.returncode)
if target_platform == "watchos":
    ipa_candidates = sorted(export_path.rglob("*.ipa"))
    if not ipa_candidates:
        print("upload_status=no_watch_ipa")
        sys.exit(1)
    upload = subprocess.run(
        [
            "xcrun",
            "altool",
            "--upload-package",
            str(ipa_candidates[0]),
            "--api-key",
            os.environ["APP_STORE_CONNECT_API_KEY_ID"],
            "--api-issuer",
            os.environ["APP_STORE_CONNECT_API_ISSUER_ID"],
            "--p8-file-path",
            os.environ["APP_STORE_CONNECT_API_KEY_PATH"],
        ],
        capture_output=True,
        text=True,
        timeout=1800,
    )
    if upload.returncode != 0:
        print_tail("upload_status", upload.stdout + upload.stderr, derived)
        sys.exit(upload.returncode)
print("upload_status=passed")
if notes_mode != "defer-notes":
    upsert_testflight_whats_new()
for line in (export.stdout + export.stderr).replace(derived, "<macos-peer-tmp>").splitlines()[-40:]:
    print(line)
'''


RELEASE_ARCHIVE_PREFLIGHT_SCRIPT = r'''
import pathlib
import plistlib
import shutil
import subprocess
import sys
import tempfile

target_platform = sys.argv[1]
platforms = {
    "ios": ("OpenMates_iOS", "generic/platform=iOS", "OpenMates.xcarchive"),
    "macos": ("OpenMates_macOS", "generic/platform=macOS", "OpenMatesMac.xcarchive"),
    "watchos": ("OpenMatesWatch", "generic/platform=watchOS", "OpenMatesWatch.xcarchive"),
}
if target_platform not in platforms:
    print(f"release_archive_preflight=unsupported:{target_platform}")
    sys.exit(2)

scheme_name, archive_destination, archive_filename = platforms[target_platform]
derived = tempfile.mkdtemp(prefix="openmates-release-preflight-")
archive_path = pathlib.Path(derived) / archive_filename

def fail(label, result):
    print(f"release_archive_preflight={label}")
    lines = (result.stdout + "\n" + result.stderr).replace(derived, "<macos-peer-tmp>").splitlines()
    tail = lines[-120:]
    for line in lines[:-120]:
        if any(marker in line.lower() for marker in ("error:", "fatal error", "signal ", "killed", "stack dump")):
            print(line)
    for line in tail:
        print(line)
    sys.exit(result.returncode or 1)

def assert_ios_archive_passkey_entitlements():
    if target_platform != "ios":
        return
    entitlements_path = pathlib.Path("apple/OpenMates/Resources/OpenMatesPasskey.entitlements")
    try:
        with entitlements_path.open("rb") as handle:
            entitlements = plistlib.load(handle)
    except (OSError, plistlib.InvalidFileException):
        print("release_archive_preflight=invalid_ios_entitlements")
        sys.exit(1)
    domains = entitlements.get("com.apple.developer.associated-domains", [])
    groups = entitlements.get("com.apple.security.application-groups", [])
    if "webcredentials:openmates.org" not in domains or "group.org.openmates.app.shared" not in groups:
        print("release_archive_preflight=missing_ios_entitlements")
        sys.exit(1)

def assert_ios_archive_embeds_watch_companion():
    if target_platform != "ios":
        return
    watch_apps = sorted((archive_path / "Products" / "Applications" / "OpenMates.app" / "Watch").glob("*.app"))
    if not watch_apps:
        print("release_archive_preflight=missing_watch_companion")
        sys.exit(1)
    info_path = watch_apps[0] / "Info.plist"
    try:
        with info_path.open("rb") as handle:
            info = plistlib.load(handle)
    except (OSError, plistlib.InvalidFileException):
        print("release_archive_preflight=invalid_watch_companion")
        sys.exit(1)
    if info.get("CFBundleIdentifier") != "org.openmates.app.watch" or info.get("WKCompanionAppBundleIdentifier") != "org.openmates.app":
        print("release_archive_preflight=invalid_watch_companion")
        sys.exit(1)

WATCH_SIZE_STATUS = "release_archive_preflight"

# A cold Release archive (no Cargo target, e.g. after the low-disk cleanup) builds the
# Rust core for iOS and, with fat LTO (apple-watch profile), for the Watch device; it
# exceeded 30 minutes in request c898dd1e. The release archive itself allows 45 minutes.
ARCHIVE_TIMEOUT_SECONDS = 60 * 60

def assert_ios_archive_watch_thinned_size():
    # ITMS-90389: App Store Connect rejects the iOS build when the Watch app is over 75 MB
    # after thinning (iOS build 101: 76-77 MB). scripts/apple_watch_thinned_size.py bounds the
    # thinned size from the archive; fail above its 70 MB limit, before anything is uploaded.
    if target_platform != "ios":
        return
    result = subprocess.run([sys.executable, "scripts/apple_watch_thinned_size.py", str(archive_path)],
                            capture_output=True, text=True, timeout=300)
    print(result.stdout.strip() or result.stderr.strip()[-2000:])
    if result.returncode != 0:
        print("%s=watch_over_thinned_size_limit" % WATCH_SIZE_STATUS)
        sys.exit(1)

try:
    archive_cmd = [
        "xcodebuild", "-jobs", "2", "-project", "apple/OpenMates.xcodeproj", "-scheme", scheme_name,
        "-configuration", "Release", "-destination", archive_destination,
        "-derivedDataPath", str(pathlib.Path(derived) / "DerivedData"),
        "-archivePath", str(archive_path),
        # Same as the release archive (apple_testflight_release.py): the Build
        # OpenMatesCore phases run cargo and write the core into DERIVED_FILE_DIR.
        "ENABLE_USER_SCRIPT_SANDBOXING=NO",
        "CODE_SIGNING_ALLOWED=NO", "CODE_SIGNING_REQUIRED=NO", "archive",
    ]
    if target_platform == "macos":
        archive_cmd.insert(-1, f"OPENMATES_ONNX_DERIVED_DATA={pathlib.Path(derived).resolve() / 'DerivedData'}")
    result = subprocess.run(archive_cmd, capture_output=True, text=True, timeout=ARCHIVE_TIMEOUT_SECONDS)
    if result.returncode != 0:
        fail("archive_failed", result)
    assert_ios_archive_passkey_entitlements()
    assert_ios_archive_embeds_watch_companion()
    assert_ios_archive_watch_thinned_size()
    print(f"release_archive_preflight=passed:{target_platform}")
finally:
    shutil.rmtree(derived, ignore_errors=True)
'''


XCODE_CACHE_REPORT_SCRIPT = r'''
import os
import subprocess
from pathlib import Path

paths = {
    "derived-data": "~/Library/Developer/Xcode/DerivedData",
    "module-cache": "~/Library/Developer/Xcode/DerivedData/ModuleCache.noindex",
    "swiftpm-cache": "~/Library/Caches/org.swift.swiftpm",
    "simulator-caches": "~/Library/Developer/CoreSimulator/Caches",
    "archives": "~/Library/Developer/Xcode/Archives",
    "device-support": "~/Library/Developer/Xcode/iOS DeviceSupport",
}


def size_mb(path):
    expanded = Path(os.path.expanduser(path))
    if not expanded.exists():
        return None
    result = subprocess.run(["du", "-sk", str(expanded)], capture_output=True, text=True, check=False)
    if result.returncode != 0:
        return None
    return int(result.stdout.split()[0]) // 1024


disk = subprocess.run(["df", "-H", os.path.expanduser("~")], capture_output=True, text=True, check=False)
print("disk_usage_home_start")
for line in disk.stdout.splitlines():
    print(line)
print("disk_usage_home_end")
for label, path in paths.items():
    value = size_mb(path)
    print(f"cache_{label}_mb={value if value is not None else 'missing'}")
'''


XCODE_CACHE_CLEAN_SCRIPT = r'''
import os
import shutil
import sys
from pathlib import Path

targets = {
    "derived-data": "~/Library/Developer/Xcode/DerivedData",
    "module-cache": "~/Library/Developer/Xcode/DerivedData/ModuleCache.noindex",
    "swiftpm-cache": "~/Library/Caches/org.swift.swiftpm",
    "simulator-caches": "~/Library/Developer/CoreSimulator/Caches",
    "device-support": "~/Library/Developer/Xcode/iOS DeviceSupport",
}

requested = sys.argv[1:]
if not requested:
    print("clean_status=no_targets")
    sys.exit(2)

for target in requested:
    if target not in targets:
        print(f"clean_status=unknown_target:{target}")
        sys.exit(2)

for target in requested:
    path = Path(os.path.expanduser(targets[target]))
    if not path.exists():
        print(f"clean_{target}=missing")
        continue
    if path.is_dir():
        shutil.rmtree(path)
    else:
        path.unlink()
    print(f"clean_{target}=removed")
print("clean_status=passed")
'''


ENSURE_IOS_DISTRIBUTION_CERTIFICATE_SCRIPT = r'''
import base64
import json
import os
import pathlib
import shutil
import secrets
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

create = sys.argv[1] == "1"
certificate_type = sys.argv[2] if len(sys.argv) > 2 else "IOS_DISTRIBUTION"
team_id = "Z9B2YFKN2X"
if certificate_type == "IOS_DISTRIBUTION":
    identity_label = "distribution_identity"
    identity_markers = ("Apple Distribution:", "iPhone Distribution:")
    certificate_common_name = "OpenMates iOS Distribution"
elif certificate_type == "DISTRIBUTION":
    identity_label = "distribution_identity"
    identity_markers = ("Apple Distribution:",)
    certificate_common_name = "OpenMates Apple Distribution"
elif certificate_type == "MAC_INSTALLER_DISTRIBUTION":
    identity_label = "installer_distribution_identity"
    identity_markers = ("3rd Party Mac Developer Installer", "Mac Installer Distribution")
    certificate_common_name = "OpenMates Mac Installer Distribution"
elif certificate_type == "DEVELOPMENT":
    identity_label = "development_identity"
    identity_markers = ("Apple Development:",)
    certificate_common_name = "OpenMates Apple Development"
elif certificate_type == "IOS_DEVELOPMENT":
    identity_label = "development_identity"
    identity_markers = ("iPhone Developer:",)
    certificate_common_name = "OpenMates iOS Development"
else:
    print(f"unsupported_certificate_type={certificate_type}")
    sys.exit(2)


def print_tail(label, text, tmp_dir=None, limit=80):
    print(f"{label}=failed")
    sanitized = text
    if tmp_dir:
        sanitized = sanitized.replace(tmp_dir, "<macos-peer-tmp>")
    api_key_path = os.environ.get("APP_STORE_CONNECT_API_KEY_PATH")
    if api_key_path:
        sanitized = sanitized.replace(api_key_path, "<app-store-connect-api-key>")
    for line in sanitized.splitlines()[-limit:]:
        print(line)


def parse_keychain_list(output):
    keychains = []
    for line in output.splitlines():
        cleaned = line.strip().strip('"')
        if cleaned:
            keychains.append(cleaned)
    return keychains


def build_keychain():
    config_dir = pathlib.Path.home() / ".config" / "openmates"
    config_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    password_path = config_dir / "apple-build-keychain-password"
    if password_path.exists():
        password = password_path.read_text(encoding="utf-8").strip()
    else:
        password = secrets.token_urlsafe(32)
        password_path.write_text(password, encoding="utf-8")
        password_path.chmod(0o600)

    keychain = pathlib.Path.home() / "Library" / "Keychains" / "openmates-build.keychain-db"
    if not keychain.exists():
        create_keychain = subprocess.run(["security", "create-keychain", "-p", password, str(keychain)], capture_output=True, text=True, timeout=30)
        if create_keychain.returncode != 0:
            print_tail("build_keychain_create", create_keychain.stdout + create_keychain.stderr)
            sys.exit(create_keychain.returncode)

    unlock = subprocess.run(["security", "unlock-keychain", "-p", password, str(keychain)], capture_output=True, text=True, timeout=30)
    if unlock.returncode != 0:
        print_tail("build_keychain_unlock", unlock.stdout + unlock.stderr)
        sys.exit(unlock.returncode)

    settings = subprocess.run(["security", "set-keychain-settings", "-lut", "21600", str(keychain)], capture_output=True, text=True, timeout=30)
    if settings.returncode != 0:
        print_tail("build_keychain_settings", settings.stdout + settings.stderr)
        sys.exit(settings.returncode)

    current = subprocess.run(["security", "list-keychains", "-d", "user"], capture_output=True, text=True, timeout=30)
    existing = parse_keychain_list(current.stdout) if current.returncode == 0 else []
    ordered = [str(keychain), *[item for item in existing if item != str(keychain)]]
    search_list = subprocess.run(["security", "list-keychains", "-d", "user", "-s", *ordered], capture_output=True, text=True, timeout=30)
    if search_list.returncode != 0:
        print_tail("build_keychain_search_list", search_list.stdout + search_list.stderr)
        sys.exit(search_list.returncode)

    return keychain, password


def existing_build_keychain_args():
    password_path = pathlib.Path.home() / ".config" / "openmates" / "apple-build-keychain-password"
    keychain = pathlib.Path.home() / "Library" / "Keychains" / "openmates-build.keychain-db"
    if not keychain.exists() or not password_path.exists():
        return []
    password = password_path.read_text(encoding="utf-8").strip()
    unlock = subprocess.run(["security", "unlock-keychain", "-p", password, str(keychain)], capture_output=True, text=True, timeout=30)
    if unlock.returncode != 0:
        print_tail("build_keychain_unlock", unlock.stdout + unlock.stderr)
        sys.exit(unlock.returncode)
    return [str(keychain)]


def has_requested_identity():
    keychain_args = existing_build_keychain_args()
    if certificate_type == "MAC_INSTALLER_DISTRIBUTION":
        certificate = subprocess.run(
            ["security", "find-certificate", "-a", "-c", "3rd Party Mac Developer Installer", *keychain_args],
            capture_output=True,
            text=True,
            timeout=30,
        )
        if certificate.returncode not in (0, 44):
            print_tail("identity_check", certificate.stdout + certificate.stderr)
            sys.exit(certificate.returncode)
        return any(marker in certificate.stdout for marker in identity_markers)
    identities = subprocess.run(
        ["security", "find-identity", "-v", "-p", "codesigning", *keychain_args],
        capture_output=True,
        text=True,
        timeout=30,
    )
    if identities.returncode != 0:
        print_tail("identity_check", identities.stdout + identities.stderr)
        sys.exit(identities.returncode)
    return any(any(marker in line for marker in identity_markers) for line in identities.stdout.splitlines())


def require_env(name):
    value = os.environ.get(name)
    if not value:
        print(f"missing_env={name}")
        sys.exit(2)
    return value


def b64url(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def der_ecdsa_to_raw_jws_signature(der_signature):
    if len(der_signature) < 8 or der_signature[0] != 0x30:
        raise ValueError("Unexpected ECDSA signature format")
    index = 2
    if der_signature[1] & 0x80:
        length_bytes = der_signature[1] & 0x7F
        index = 2 + length_bytes
    if der_signature[index] != 0x02:
        raise ValueError("Missing ECDSA R integer")
    r_length = der_signature[index + 1]
    r_start = index + 2
    r = der_signature[r_start:r_start + r_length].lstrip(b"\x00")
    s_index = r_start + r_length
    if der_signature[s_index] != 0x02:
        raise ValueError("Missing ECDSA S integer")
    s_length = der_signature[s_index + 1]
    s_start = s_index + 2
    s = der_signature[s_start:s_start + s_length].lstrip(b"\x00")
    return r.rjust(32, b"\x00") + s.rjust(32, b"\x00")


def app_store_connect_jwt(key_path, key_id, issuer_id):
    now = int(time.time())
    header = {"alg": "ES256", "kid": key_id, "typ": "JWT"}
    payload = {"iss": issuer_id, "iat": now, "exp": now + 1200, "aud": "appstoreconnect-v1"}
    signing_input = ".".join([
        b64url(json.dumps(header, separators=(",", ":")).encode("utf-8")),
        b64url(json.dumps(payload, separators=(",", ":")).encode("utf-8")),
    ])
    signer = subprocess.run(
        ["openssl", "dgst", "-sha256", "-sign", key_path, "-binary"],
        input=signing_input.encode("ascii"),
        capture_output=True,
        timeout=30,
    )
    if signer.returncode != 0:
        print_tail("jwt_signing", signer.stderr.decode("utf-8", "replace"))
        sys.exit(signer.returncode)
    try:
        signature = der_ecdsa_to_raw_jws_signature(signer.stdout)
    except ValueError as exc:
        print(f"jwt_signing=failed:{exc}")
        sys.exit(1)
    return f"{signing_input}.{b64url(signature)}"


def create_certificate(csr_content):
    key_path = os.path.expanduser(require_env("APP_STORE_CONNECT_API_KEY_PATH"))
    key_id = require_env("APP_STORE_CONNECT_API_KEY_ID")
    issuer_id = require_env("APP_STORE_CONNECT_API_ISSUER_ID")
    token = app_store_connect_jwt(key_path, key_id, issuer_id)
    body = json.dumps({
        "data": {
            "type": "certificates",
            "attributes": {
                "certificateType": certificate_type,
                "csrContent": csr_content,
            },
        }
    }).encode("utf-8")
    request = urllib.request.Request(
        "https://api.appstoreconnect.apple.com/v1/certificates",
        data=body,
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body_text = exc.read().decode("utf-8", "replace")
        print(f"certificate_create_http_status={exc.code}")
        print_tail("certificate_create", body_text)
        if exc.code == 403:
            print("hint=App Store Connect API key needs certificate access, or an Account Holder/Admin must create the Apple Distribution certificate.")
        if exc.code == 409:
            print("hint=Apple may already have the maximum active distribution certificates; revoke an unused one or download/import an existing certificate with its private key.")
        sys.exit(1)


if has_requested_identity():
    print(f"{identity_label}=present")
    sys.exit(0)

print(f"{identity_label}=missing")
if not create:
    print(f"hint=Run with --create to generate a local private key, request an {certificate_type} certificate, and import both into the Mac build keychain.")
    sys.exit(1)

tmp_dir = tempfile.mkdtemp(prefix="openmates-ios-distribution-cert-")
try:
    private_key = pathlib.Path(tmp_dir) / "openmates-ios-distribution.key"
    csr_path = pathlib.Path(tmp_dir) / "openmates-ios-signing.csr"
    cert_path = pathlib.Path(tmp_dir) / "openmates-ios-signing.cer"

    keygen = subprocess.run(["openssl", "genrsa", "-out", str(private_key), "2048"], capture_output=True, text=True, timeout=30)
    if keygen.returncode != 0:
        print_tail("private_key_create", keygen.stdout + keygen.stderr, tmp_dir)
        sys.exit(keygen.returncode)

    csr = subprocess.run(
        ["openssl", "req", "-new", "-key", str(private_key), "-out", str(csr_path), "-subj", f"/CN={certificate_common_name}/OU={team_id}/O=OpenMates"],
        capture_output=True,
        text=True,
        timeout=30,
    )
    if csr.returncode != 0:
        print_tail("csr_create", csr.stdout + csr.stderr, tmp_dir)
        sys.exit(csr.returncode)

    keychain, keychain_password = build_keychain()
    import_key = subprocess.run(
        ["security", "import", str(private_key), "-k", str(keychain), "-T", "/usr/bin/codesign", "-T", "/usr/bin/productbuild", "-T", "/usr/bin/xcodebuild", "-T", "/usr/bin/security"],
        capture_output=True,
        text=True,
        timeout=60,
    )
    if import_key.returncode != 0:
        print_tail("private_key_import", import_key.stdout + import_key.stderr, tmp_dir)
        print("hint=The dedicated OpenMates build keychain could not import the private key.")
        sys.exit(import_key.returncode)

    partition_list = subprocess.run(
        ["security", "set-key-partition-list", "-S", "apple-tool:,apple:,codesign:", "-s", "-k", keychain_password, str(keychain)],
        capture_output=True,
        text=True,
        timeout=60,
    )
    if partition_list.returncode != 0:
        print_tail("private_key_partition_list", partition_list.stdout + partition_list.stderr, tmp_dir)
        sys.exit(partition_list.returncode)

    response = create_certificate(csr_path.read_text(encoding="utf-8"))
    certificate_content = response.get("data", {}).get("attributes", {}).get("certificateContent")
    if not certificate_content:
        print("certificate_create=missing_certificate_content")
        sys.exit(1)
    cert_path.write_bytes(base64.b64decode(certificate_content))

    import_cert = subprocess.run(["security", "import", str(cert_path), "-k", str(keychain)], capture_output=True, text=True, timeout=60)
    if import_cert.returncode != 0:
        print_tail("certificate_import", import_cert.stdout + import_cert.stderr, tmp_dir)
        sys.exit(import_cert.returncode)
finally:
    shutil.rmtree(tmp_dir, ignore_errors=True)

if has_requested_identity():
    print("certificate_create=passed")
    print(f"{identity_label}=present")
    sys.exit(0)

print("certificate_create=imported_but_identity_missing")
print("hint=Open Keychain Access and verify the Apple signing certificate is paired with its private key.")
sys.exit(1)
'''


REVOKE_APPLE_CERTIFICATE_SCRIPT = r'''
import base64
import hashlib
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

target_sha1 = sys.argv[1].replace(":", "").upper()
list_only = target_sha1 == "LIST"


def require_env(name):
    value = os.environ.get(name)
    if not value:
        print(f"missing_env={name}")
        sys.exit(2)
    return value


def b64url(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def der_ecdsa_to_raw_jws_signature(der_signature):
    if len(der_signature) < 8 or der_signature[0] != 0x30:
        raise ValueError("Unexpected ECDSA signature format")
    index = 2
    if der_signature[1] & 0x80:
        length_bytes = der_signature[1] & 0x7F
        index = 2 + length_bytes
    if der_signature[index] != 0x02:
        raise ValueError("Missing ECDSA R integer")
    r_length = der_signature[index + 1]
    r_start = index + 2
    r = der_signature[r_start:r_start + r_length].lstrip(b"\x00")
    s_index = r_start + r_length
    if der_signature[s_index] != 0x02:
        raise ValueError("Missing ECDSA S integer")
    s_length = der_signature[s_index + 1]
    s_start = s_index + 2
    s = der_signature[s_start:s_start + s_length].lstrip(b"\x00")
    return r.rjust(32, b"\x00") + s.rjust(32, b"\x00")


def app_store_connect_jwt(key_path, key_id, issuer_id):
    now = int(time.time())
    header = {"alg": "ES256", "kid": key_id, "typ": "JWT"}
    payload = {"iss": issuer_id, "iat": now, "exp": now + 1200, "aud": "appstoreconnect-v1"}
    signing_input = ".".join([
        b64url(json.dumps(header, separators=(",", ":")).encode("utf-8")),
        b64url(json.dumps(payload, separators=(",", ":")).encode("utf-8")),
    ])
    signer = subprocess.run(
        ["openssl", "dgst", "-sha256", "-sign", os.path.expanduser(key_path), "-binary"],
        input=signing_input.encode("ascii"),
        capture_output=True,
        timeout=30,
    )
    if signer.returncode != 0:
        print("jwt_signing=failed")
        sys.exit(signer.returncode)
    signature = der_ecdsa_to_raw_jws_signature(signer.stdout)
    return f"{signing_input}.{b64url(signature)}"


def api_request(token, method, path):
    request = urllib.request.Request(
        f"https://api.appstoreconnect.apple.com{path}",
        headers={"Authorization": f"Bearer {token}"},
        method=method,
    )
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            body = response.read()
            return json.loads(body.decode("utf-8")) if body else {}
    except urllib.error.HTTPError as exc:
        print(f"api_http_status={exc.code}")
        print(exc.read().decode("utf-8", "replace"))
        sys.exit(1)


token = app_store_connect_jwt(
    require_env("APP_STORE_CONNECT_API_KEY_PATH"),
    require_env("APP_STORE_CONNECT_API_KEY_ID"),
    require_env("APP_STORE_CONNECT_API_ISSUER_ID"),
)

query = urllib.parse.urlencode({"limit": "200"})
certificates = api_request(token, "GET", f"/v1/certificates?{query}").get("data", [])
for certificate in certificates:
    attributes = certificate.get("attributes", {})
    content = attributes.get("certificateContent")
    if not content:
        continue
    der = base64.b64decode(content)
    sha1 = hashlib.sha1(der).hexdigest().upper()
    if list_only:
        print(f"certificate={sha1} type={attributes.get('certificateType', 'unknown')} name={attributes.get('name', attributes.get('displayName', 'unknown'))}")
        continue
    if sha1 != target_sha1:
        continue
    certificate_id = certificate.get("id")
    certificate_type = attributes.get("certificateType", "unknown")
    api_request(token, "DELETE", f"/v1/certificates/{certificate_id}")
    print(f"certificate_revoked={target_sha1}")
    print(f"certificate_type={certificate_type}")
    sys.exit(0)

if list_only:
    sys.exit(0)

print(f"certificate_not_found={target_sha1}")
sys.exit(1)
'''


APP_STORE_BUILDS_SCRIPT = r'''
import base64
import json
import os
import subprocess
import sys
import time
import urllib.parse
import urllib.request

bundle_id = sys.argv[1]
build_limit = sys.argv[2] if len(sys.argv) > 2 else "10"
require_changelogs = len(sys.argv) > 3 and sys.argv[3] == "1"
whats_new_locale = sys.argv[4] if len(sys.argv) > 4 and sys.argv[4] else "en-US"
scan_all_builds = len(sys.argv) > 5 and sys.argv[5] == "1"
MIN_TESTFLIGHT_WHATS_NEW_LINES = 2


def require_env(name):
    value = os.environ.get(name)
    if not value:
        print(f"missing_env={name}")
        sys.exit(2)
    return value


def b64url(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def der_ecdsa_to_raw_jws_signature(der_signature):
    index = 2
    if der_signature[1] & 0x80:
        index = 2 + (der_signature[1] & 0x7F)
    r_length = der_signature[index + 1]
    r_start = index + 2
    r = der_signature[r_start:r_start + r_length].lstrip(b"\x00")
    s_index = r_start + r_length
    s_length = der_signature[s_index + 1]
    s_start = s_index + 2
    s = der_signature[s_start:s_start + s_length].lstrip(b"\x00")
    return r.rjust(32, b"\x00") + s.rjust(32, b"\x00")


def app_store_connect_jwt():
    now = int(time.time())
    key_path = os.path.expanduser(require_env("APP_STORE_CONNECT_API_KEY_PATH"))
    header = {"alg": "ES256", "kid": require_env("APP_STORE_CONNECT_API_KEY_ID"), "typ": "JWT"}
    payload = {"iss": require_env("APP_STORE_CONNECT_API_ISSUER_ID"), "iat": now, "exp": now + 1200, "aud": "appstoreconnect-v1"}
    signing_input = ".".join([
        b64url(json.dumps(header, separators=(",", ":")).encode("utf-8")),
        b64url(json.dumps(payload, separators=(",", ":")).encode("utf-8")),
    ])
    signer = subprocess.run(
        ["openssl", "dgst", "-sha256", "-sign", key_path, "-binary"],
        input=signing_input.encode("ascii"),
        capture_output=True,
        timeout=30,
        check=True,
    )
    return f"{signing_input}.{b64url(der_ecdsa_to_raw_jws_signature(signer.stdout))}"


def asc_get_url(url):
    request = urllib.request.Request(
        url,
        headers={"Authorization": f"Bearer {app_store_connect_jwt()}"},
    )
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.loads(response.read().decode("utf-8"))


def asc_get(path):
    return asc_get_url(f"https://api.appstoreconnect.apple.com/v1/{path}")


def collect_build_pages(path):
    pages = []
    response = asc_get(path)
    while True:
        pages.append(response)
        next_url = response.get("links", {}).get("next") if scan_all_builds else None
        if not next_url:
            return pages
        response = asc_get_url(next_url)


def whats_new_line_count(text):
    return len([line for line in text.splitlines() if line.strip()])


apps_query = urllib.parse.urlencode({"filter[bundleId]": bundle_id, "limit": "1"})
apps = asc_get(f"apps?{apps_query}").get("data", [])
print(f"apps={len(apps)}")
if not apps:
    sys.exit(0)

app_id = apps[0].get("id")
print(f"app_id={app_id}")
builds_query = urllib.parse.urlencode({
    "filter[app]": app_id,
    "include": "preReleaseVersion",
    "limit": "200" if scan_all_builds else build_limit,
    "sort": "-uploadedDate",
})
responses = collect_build_pages(f"builds?{builds_query}")
if not any(response.get("data") for response in responses):
    relationship_query = urllib.parse.urlencode({
        "include": "preReleaseVersion",
        "limit": "200" if scan_all_builds else build_limit,
        "sort": "-uploadedDate",
    })
    responses = collect_build_pages(f"apps/{app_id}/builds?{relationship_query}")
included = [item for response in responses for item in response.get("included", [])]
pre_release_versions = {
    item.get("id"): item.get("attributes", {})
    for item in included
    if item.get("type") == "preReleaseVersions"
}
builds = [item for response in responses for item in response.get("data", [])]
print(f"builds={len(builds)}")
if scan_all_builds:
    print("build_scan=complete")
changelog_failures = []
for build in builds:
    attributes = build.get("attributes", {})
    build_id = build.get("id")
    pre_release_id = build.get("relationships", {}).get("preReleaseVersion", {}).get("data", {}).get("id")
    pre_release = pre_release_versions.get(pre_release_id, {})
    print(
        "build="
        f"{build_id} "
        f"appVersion={pre_release.get('version')} "
        f"buildNumber={attributes.get('version')} "
        f"processingState={attributes.get('processingState')} "
        f"uploadedDate={attributes.get('uploadedDate')} "
        f"platform={pre_release.get('platform')} "
        f"train={pre_release.get('version')}"
    )
    if require_changelogs and build_id:
        localizations = asc_get(f"builds/{build_id}/betaBuildLocalizations?limit=200").get("data", [])
        matching = next(
            (
                item for item in localizations
                if item.get("attributes", {}).get("locale") == whats_new_locale
            ),
            None,
        )
        whats_new = (matching or {}).get("attributes", {}).get("whatsNew") or ""
        line_count = whats_new_line_count(whats_new)
        print(f"build_changelog_lines={build_id}:{line_count}:{whats_new_locale}")
        if line_count < MIN_TESTFLIGHT_WHATS_NEW_LINES:
            changelog_failures.append(
                f"{pre_release.get('version')}({attributes.get('version')}) lines={line_count} locale={whats_new_locale}"
            )

if require_changelogs:
    if changelog_failures:
        print("changelog_status=failed")
        for failure in changelog_failures:
            print(f"changelog_failure={failure}")
        sys.exit(1)
    print("changelog_status=passed")
'''


NEXT_UNIFIED_BUILD_NUMBER_SCRIPT = r'''
import re
import sys

output = sys.stdin.read()
apps_match = re.search(r"(?m)^apps=(\d+)$", output)
if not apps_match or int(apps_match.group(1)) < 1:
    sys.exit("App Store Connect app lookup failed")
if not re.search(r"(?m)^build_scan=complete$", output):
    sys.exit("App Store Connect build scan did not complete")

raw_build_numbers = re.findall(r"buildNumber=([^\s]+)", output)
if any(not re.fullmatch(r"\d{1,4}", value) for value in raw_build_numbers):
    sys.exit("App Store Connect contains a non-integer build number")

build_numbers = [int(value) for value in raw_build_numbers]
next_build_number = max(build_numbers, default=0) + 1
if next_build_number > 9999:
    sys.exit("App Store Connect build number range is exhausted")
print(next_build_number)
'''


TESTFLIGHT_CRASHES_SCRIPT = r'''
import base64
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

bundle_id = sys.argv[1]
limit = sys.argv[2]
platform = sys.argv[3]

key_path = os.environ.get("APP_STORE_CONNECT_API_KEY_PATH")
key_id = os.environ.get("APP_STORE_CONNECT_API_KEY_ID")
issuer_id = os.environ.get("APP_STORE_CONNECT_API_ISSUER_ID")
if not key_path or not key_id or not issuer_id:
    print("testflight_crashes_status=missing_app_store_connect_api_credentials")
    sys.exit(2)


def b64url(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def der_ecdsa_to_raw_jws_signature(der):
    if len(der) < 8 or der[0] != 0x30:
        raise ValueError("Unexpected DER signature")
    index = 2
    if der[index] != 0x02:
        raise ValueError("Missing r integer")
    r_len = der[index + 1]
    r = der[index + 2:index + 2 + r_len]
    index += 2 + r_len
    if der[index] != 0x02:
        raise ValueError("Missing s integer")
    s_len = der[index + 1]
    s = der[index + 2:index + 2 + s_len]
    return r.lstrip(b"\x00").rjust(32, b"\x00")[-32:] + s.lstrip(b"\x00").rjust(32, b"\x00")[-32:]


def app_store_connect_jwt():
    header = {"alg": "ES256", "kid": key_id, "typ": "JWT"}
    now = int(time.time())
    payload = {"iss": issuer_id, "iat": now, "exp": now + 600, "aud": "appstoreconnect-v1"}
    signing_input = f"{b64url(json.dumps(header, separators=(',', ':')).encode('utf-8'))}.{b64url(json.dumps(payload, separators=(',', ':')).encode('utf-8'))}"
    signer = subprocess.run(
        ["openssl", "dgst", "-sha256", "-sign", key_path, "-binary"],
        input=signing_input.encode("ascii"),
        capture_output=True,
        timeout=30,
        check=True,
    )
    return f"{signing_input}.{b64url(der_ecdsa_to_raw_jws_signature(signer.stdout))}"


def asc_get(path):
    request = urllib.request.Request(
        f"https://api.appstoreconnect.apple.com/v1/{path}",
        headers={"Authorization": f"Bearer {app_store_connect_jwt()}"},
    )
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        print(f"asc_http_status={exc.code}")
        body = exc.read().decode("utf-8", errors="replace")[:400]
        if body:
            print("asc_error=" + re.sub(r"\s+", " ", body))
        raise


def safe(value):
    text = str(value or "unknown")
    text = re.sub(r"[\w.+-]+@[\w.-]+", "<tester-email>", text)
    return re.sub(r"\s+", " ", text).strip()[:120]


def crash_summary(log_text):
    if not log_text:
        return "crash_log=unavailable"
    interesting_prefixes = (
        "Exception Type:",
        "Exception Subtype:",
        "Exception Codes:",
        "Termination Reason:",
        "Triggered by Thread:",
    )
    summaries = []
    lines = log_text.splitlines()
    for line in lines:
        stripped = line.strip()
        if stripped.startswith(interesting_prefixes):
            summaries.append(safe(stripped))
        if len(summaries) >= 3:
            break
    for index, line in enumerate(lines):
        if " Crashed:" in line or line.strip().endswith(" Crashed"):
            summaries.append(safe(line.strip()))
            for frame in lines[index + 1:index + 7]:
                if "OpenMates" in frame or "org.openmates" in frame:
                    summaries.append("top_openmates_frame=" + safe(frame.strip()))
                    break
            break
    if not summaries:
        return "crash_log=present"
    return " | ".join(summaries[:5])


try:
    apps_query = urllib.parse.urlencode({"filter[bundleId]": bundle_id, "limit": "1"})
    apps = asc_get(f"apps?{apps_query}").get("data", [])
    if not apps:
        print("testflight_crashes_status=no_app_for_bundle")
        print(f"bundle_id={bundle_id}")
        sys.exit(0)

    app_id = apps[0].get("id")
    query = {
        "limit": limit,
        "sort": "-createdDate",
        "include": "build",
        "fields[betaFeedbackCrashSubmissions]": "createdDate,deviceModel,osVersion,appPlatform,devicePlatform,deviceFamily,buildBundleId,build,crashLog",
        "fields[builds]": "version,uploadedDate,processingState,preReleaseVersion",
    }
    if platform:
        query["filter[appPlatform]"] = platform
    response = asc_get(f"apps/{app_id}/betaFeedbackCrashSubmissions?{urllib.parse.urlencode(query)}")
    submissions = response.get("data", [])
    builds = {
        item.get("id"): item.get("attributes", {})
        for item in response.get("included", [])
        if item.get("type") == "builds"
    }
    print("testflight_crashes_status=ok")
    print(f"crash_submission_count={len(submissions)}")
    for index, submission in enumerate(submissions, 1):
        attrs = submission.get("attributes", {})
        build_id = submission.get("relationships", {}).get("build", {}).get("data", {}).get("id")
        build = builds.get(build_id, {})
        print(
            f"crash_{index}=id={safe(submission.get('id'))} "
            f"created={safe(attrs.get('createdDate'))} "
            f"platform={safe(attrs.get('appPlatform'))} "
            f"device={safe(attrs.get('deviceModel') or attrs.get('deviceFamily'))} "
            f"os={safe(attrs.get('osVersion'))} "
            f"build={safe(build.get('version') or build_id)} "
            f"bundle={safe(attrs.get('buildBundleId'))}"
        )
        crash_log = asc_get(
            "betaFeedbackCrashSubmissions/"
            f"{urllib.parse.quote(str(submission.get('id')))}"
            "/crashLog?fields[betaCrashLogs]=logText"
        )
        log_text = crash_log.get("data", {}).get("attributes", {}).get("logText", "")
        print(f"crash_{index}_summary={crash_summary(log_text)}")
except Exception as exc:
    print("testflight_crashes_status=failed")
    print("error=" + safe(type(exc).__name__))
    sys.exit(1)
'''


class AppleRemoteError(RuntimeError):
    """Raised for expected operator/configuration errors."""


@dataclass(frozen=True)
class RemoteConfig:
    target: str
    repo_path: str | None
    source: str


CommandRunner = Callable[[Sequence[str]], subprocess.CompletedProcess[str]]


def default_runner(command: Sequence[str]) -> subprocess.CompletedProcess[str]:
    # Direct callers cannot smuggle SSH options around the guarded constructor.
    if command and Path(command[0]).name in {"ssh", "scp", "sftp", "rsync"}:
        expected_prefix = ["ssh", "-o", "BatchMode=yes", "-o", f"ConnectTimeout={DEFAULT_CONNECT_TIMEOUT_SECONDS}"]
        if (len(command) != 7 or list(command[:5]) != expected_prefix
                or not command[5] or command[5].startswith("-")):
            raise no_delete_guard.UnsupportedRemoteOperation("Unreviewed remote transport argv is prohibited.")
        no_delete_guard.require_safe_command(command[-1])
    return subprocess.run(command, capture_output=True, text=True, check=False)


def load_local_config(path: Path = LOCAL_CONFIG_PATH) -> dict[str, str]:
    if not path.exists():
        return {}
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise AppleRemoteError(f"Local config must be a JSON object: {path}")
    return {str(key): str(value) for key, value in data.items() if value is not None}


def _macos_peers(status: dict[str, Any]) -> list[dict[str, Any]]:
    peers = status.get("Peer", {})
    if not isinstance(peers, dict):
        return []
    matches: list[dict[str, Any]] = []
    for peer in peers.values():
        if not isinstance(peer, dict) or not peer.get("Online"):
            continue
        os_name = str(peer.get("OS", "")).lower()
        if os_name in {"macos", "darwin"} or "mac" in os_name:
            matches.append(peer)
    return matches


def discover_macos_tailscale_ip(
    *,
    runner: CommandRunner = default_runner,
) -> str:
    result = runner(["tailscale", "status", "--json"])
    if result.returncode != 0:
        raise AppleRemoteError("Tailscale status failed or Tailscale is not running")
    status = json.loads(result.stdout)
    peers = _macos_peers(status)
    if not peers:
        raise AppleRemoteError("No online macOS Tailscale peer found")
    if len(peers) > 1:
        raise AppleRemoteError("Multiple online macOS Tailscale peers found; set OPENMATES_APPLE_SSH_TARGET")
    ips = peers[0].get("TailscaleIPs", [])
    if not isinstance(ips, list) or not ips:
        raise AppleRemoteError("Online macOS peer has no Tailscale IP")
    return str(ips[0])


def resolve_remote_config(
    *,
    env: dict[str, str] | None = None,
    local_config: dict[str, str] | None = None,
    runner: CommandRunner = default_runner,
) -> RemoteConfig:
    env = env if env is not None else dict(os.environ)
    local_config = local_config if local_config is not None else load_local_config()

    target = env.get("OPENMATES_APPLE_SSH_TARGET") or local_config.get("ssh_target")
    repo_path = env.get("OPENMATES_APPLE_REPO_PATH") or local_config.get("repo_path")

    if target:
        return RemoteConfig(target=target, repo_path=repo_path, source="configured")

    user = env.get("OPENMATES_APPLE_SSH_USER") or local_config.get("ssh_user")
    if not user:
        raise AppleRemoteError(
            "Set OPENMATES_APPLE_SSH_TARGET or OPENMATES_APPLE_SSH_USER for auto-discovered Tailscale IP"
        )
    ip = discover_macos_tailscale_ip(runner=runner)
    return RemoteConfig(target=f"{user}@{ip}", repo_path=repo_path, source="tailscale")


def ssh_command(config: RemoteConfig, remote_command: str) -> list[str]:
    no_delete_guard.require_safe_command(remote_command)
    if not config.target or config.target.startswith("-"):
        raise no_delete_guard.UnsupportedRemoteOperation("SSH target must not introduce command-line options.")
    return [
        "ssh",
        "-o",
        "BatchMode=yes",
        "-o",
        f"ConnectTimeout={DEFAULT_CONNECT_TIMEOUT_SECONDS}",
        config.target,
        remote_command,
    ]


def redact_output(text: str, config: RemoteConfig) -> str:
    redacted = text
    for value in {config.target, config.repo_path or ""}:
        if value:
            redacted = redacted.replace(value, f"<{REMOTE_LABEL}>")
    redacted = re.sub(r"/Users/[^\s:'\"]+", f"<{REMOTE_LABEL}-path>", redacted)
    redacted = re.sub(r"/var/folders/[^\s:'\"]+", f"<{REMOTE_LABEL}-tmp>", redacted)
    return redacted


def run_remote(
    config: RemoteConfig,
    remote_command: str,
    *,
    runner: CommandRunner = default_runner,
    allow_destructive: bool = False,
) -> int:
    # Legacy keyword is accepted for callers but can never authorize deletion.
    no_delete_guard.require_safe_command(remote_command)
    result = runner(ssh_command(config, remote_command))
    stdout = redact_output(result.stdout, config)
    stderr = redact_output(result.stderr, config)
    if stdout:
        print(stdout, end="" if stdout.endswith("\n") else "\n")
    if stderr:
        print(stderr, end="" if stderr.endswith("\n") else "\n", file=sys.stderr)
    print(f"remote={REMOTE_LABEL} exit_code={result.returncode}")
    return result.returncode


def reviewed_remote_patch(config: RemoteConfig, args: argparse.Namespace) -> int:
    """Send only a fixed reviewed helper plus bounded JSON data to the Mac."""
    no_delete_guard.require_safe_operation(args.command)
    request: dict[str, Any] = {"repo": args.repo}
    if args.command == "patch-snapshot":
        request.update(action="snapshot", files=args.file)
    else:
        patch_path, manifest_path = Path(args.patch), Path(args.expected)
        if patch_path.stat().st_size > 1024 * 1024 or manifest_path.stat().st_size > 65536:
            raise AppleRemoteError("Patch or hash manifest exceeds the bounded request size")
        manifest = json.loads(manifest_path.read_text())
        if not isinstance(manifest, dict):
            raise AppleRemoteError("Hash manifest must be a JSON object")
        request.update(action="apply", patch=patch_path.read_text(),
                       expected=manifest.get("files", manifest), apply=args.apply)
    helper = Path(__file__).with_name("_apple_remote_patch.py").read_text()
    result = subprocess.run(ssh_command(config, shell_join(["python3", "-c", helper])),
                            input=json.dumps(request), capture_output=True, text=True, timeout=90, check=False)
    if result.stdout:
        print(redact_output(result.stdout, config).strip())
    if result.stderr:
        print(redact_output(result.stderr, config).strip(), file=sys.stderr)
    return result.returncode


def shell_join(parts: Sequence[str]) -> str:
    return " ".join(shlex.quote(part) for part in parts)


def strip_command_separator(parts: Sequence[str]) -> list[str]:
    if parts and parts[0] == "--":
        return list(parts[1:])
    return list(parts)


def add_app_store_connect_api_args(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--api-key-path", help="Remote Mac path to the App Store Connect API .p8 key")
    parser.add_argument("--api-key-id", help="App Store Connect API key ID")
    parser.add_argument("--api-issuer-id", help="App Store Connect API issuer ID")


def add_testflight_notes_args(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--whats-new",
        help=(
            "Required TestFlight What to Test text to attach to the uploaded build; "
            f"must contain at least {MIN_TESTFLIGHT_WHATS_NEW_LINES} non-empty lines"
        ),
    )
    parser.add_argument(
        "--whats-new-file",
        help=(
            "Required local file containing TestFlight What to Test text; "
            f"must contain at least {MIN_TESTFLIGHT_WHATS_NEW_LINES} non-empty lines"
        ),
    )
    parser.add_argument("--whats-new-locale", default="en-US", help="Locale for TestFlight What to Test text, default: en-US")


def testflight_whats_new_line_count(whats_new: str) -> int:
    return len([line for line in whats_new.splitlines() if line.strip()])


def validate_testflight_whats_new(whats_new: str | None) -> str:
    if not whats_new or not whats_new.strip():
        raise AppleRemoteError("TestFlight uploads require --whats-new or --whats-new-file")
    whats_new = whats_new.strip()
    if testflight_whats_new_line_count(whats_new) < MIN_TESTFLIGHT_WHATS_NEW_LINES:
        raise AppleRemoteError(
            "TestFlight What to Test text must contain at least "
            f"{MIN_TESTFLIGHT_WHATS_NEW_LINES} non-empty lines"
        )
    if len(whats_new) > 4000:
        raise AppleRemoteError("TestFlight What to Test text must be 4000 characters or less")
    return whats_new


def testflight_notes_options(args: argparse.Namespace) -> dict[str, str | None]:
    whats_new = getattr(args, "whats_new", None)
    whats_new_file = getattr(args, "whats_new_file", None)
    if whats_new and whats_new_file:
        raise AppleRemoteError("Pass either --whats-new or --whats-new-file, not both")
    if whats_new_file:
        whats_new = Path(whats_new_file).read_text(encoding="utf-8")
    whats_new = validate_testflight_whats_new(whats_new)
    return {
        "whats_new": whats_new,
        "whats_new_locale": getattr(args, "whats_new_locale", "en-US") or "en-US",
    }


def first_config_value(config: dict[str, str], *keys: str) -> str | None:
    for key in keys:
        value = config.get(key)
        if value:
            return value
    return None


def app_store_connect_api_options(
    args: argparse.Namespace,
    local_config: dict[str, str],
    *,
    env: dict[str, str] | None = None,
) -> dict[str, str | None]:
    env = env if env is not None else dict(os.environ)
    return {
        "api_key_path": (
            getattr(args, "api_key_path", None)
            or env.get("APP_STORE_CONNECT_API_KEY_PATH")
            or first_config_value(local_config, "app_store_connect_api_key_path", "api_key_path")
        ),
        "api_key_id": (
            getattr(args, "api_key_id", None)
            or env.get("APP_STORE_CONNECT_API_KEY_ID")
            or first_config_value(local_config, "app_store_connect_api_key_id", "api_key_id")
        ),
        "api_issuer_id": (
            getattr(args, "api_issuer_id", None)
            or env.get("APP_STORE_CONNECT_API_ISSUER_ID")
            or first_config_value(local_config, "app_store_connect_api_issuer_id", "api_issuer_id")
        ),
    }


def require_app_store_connect_api_options(options: dict[str, str | None], command_name: str) -> None:
    missing = [
        label
        for label, value in (
            ("api_key_path", options.get("api_key_path")),
            ("api_key_id", options.get("api_key_id")),
            ("api_issuer_id", options.get("api_issuer_id")),
        )
        if not value
    ]
    if missing:
        raise AppleRemoteError(
            f"{command_name} requires App Store Connect API settings: {', '.join(missing)}. "
            "Set app_store_connect_api_key_path, app_store_connect_api_key_id, and "
            "app_store_connect_api_issuer_id in ~/.config/openmates/apple-remote.json, "
            "or pass --api-key-path/--api-key-id/--api-issuer-id."
        )


def encoded_testflight_whats_new(whats_new: str | None) -> str:
    return base64.b64encode(validate_testflight_whats_new(whats_new).encode("utf-8")).decode("ascii")


def repo_command(config: RemoteConfig, parts: Sequence[str]) -> str:
    if not config.repo_path:
        raise AppleRemoteError("Set OPENMATES_APPLE_REPO_PATH or local repo_path for repo commands")
    return f"cd {shlex.quote(config.repo_path)} && {shell_join(parts)}"


def sync_repo_command(branch: str, commit: str = "") -> str:
    if not re.fullmatch(r"[A-Za-z0-9._/-]+", branch):
        raise AppleRemoteError(f"Invalid branch name for sync-repo: {branch}")
    quoted_branch = shlex.quote(branch)
    commands = [
        f"git fetch origin {quoted_branch}",
        "git reset --hard",
        "git clean -fd",
        f"git checkout -B {quoted_branch} origin/{quoted_branch}",
        f"git reset --hard origin/{quoted_branch}",
        "git clean -fd",
    ]
    if commit:
        if not re.fullmatch(r"[0-9a-fA-F]{7,40}", commit):
            raise AppleRemoteError("Invalid commit for sync-repo")
        quoted_commit = shlex.quote(commit)
        commands.extend([
            f"git merge-base --is-ancestor {quoted_commit} origin/{quoted_branch}",
            f"git checkout --detach {quoted_commit}",
        ])
    commands.extend(["git status --short", "git rev-parse --short HEAD"])
    return " && ".join(commands)


def simulator_locked_command(parts: Sequence[str]) -> str:
    return shell_join(["python3", "-c", SIMULATOR_LOCK_SCRIPT, SIMULATOR_LOCK_PATH, *parts])


def with_xcode_developer_dir(command: str) -> str:
    return f"DEVELOPER_DIR={shlex.quote(DEFAULT_XCODE_DEVELOPER_DIR)} {command}"


def build_ios_command(simulator: str) -> str:
    build_translations = shell_join(["npm", "run", "build:translations"])
    xcodebuild = with_xcode_developer_dir(simulator_locked_command([
        "xcodebuild",
        "-project",
        "apple/OpenMates.xcodeproj",
        "-scheme",
        "OpenMates_iOS",
        "-destination",
        f"platform=iOS Simulator,name={simulator}",
        "build",
    ]))
    return f"cd frontend/packages/ui && {build_translations} && cd ../../.. && {xcodebuild}"


def load_local_dotenv(path: Path = REPO_ROOT / ".env") -> dict[str, str]:
    if not path.exists():
        return {}
    values: dict[str, str] = {}
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if TEST_ACCOUNT_ENV_PATTERN.fullmatch(key) and value:
            values[key] = value
    return values


def local_test_account_env(env: dict[str, str] | None = None) -> dict[str, str]:
    merged = load_local_dotenv()
    source = env if env is not None else dict(os.environ)
    for key, value in source.items():
        if (TEST_ACCOUNT_ENV_PATTERN.fullmatch(key) or CHAT_RENDERING_PARITY_ENV_PATTERN.fullmatch(key)) and value:
            merged[key] = value
    return merged


def reserved_test_account_env(slot: int, env: dict[str, str] | None = None) -> dict[str, str]:
    """Materialize only one reserved slot from direct or expanded account secrets."""
    source = env if env is not None else dict(os.environ)
    direct = local_test_account_env(source)
    raw_bundle = source.get("OPENMATES_TEST_ACCOUNTS_EXPANDED_JSON") or source.get("EXPANDED_ACCOUNTS_JSON") or "{}"
    try:
        parsed = json.loads(raw_bundle)
    except json.JSONDecodeError as exc:
        raise AppleRemoteError("Expanded test-account bundle is not valid JSON") from exc
    account = parsed.get(str(slot), {}) if isinstance(parsed, dict) else {}
    account = account if isinstance(account, dict) else {}
    prefix = f"OPENMATES_TEST_ACCOUNT_{slot}"
    values = {
        f"{prefix}_EMAIL": direct.get(f"{prefix}_EMAIL") or str(account.get("email") or ""),
        f"{prefix}_PASSWORD": direct.get(f"{prefix}_PASSWORD") or str(account.get("password") or ""),
        f"{prefix}_OTP_KEY": direct.get(f"{prefix}_OTP_KEY") or str(account.get("otpKey") or ""),
    }
    if any(not value for value in values.values()):
        raise AppleRemoteError(f"Reserved Apple proof account slot {slot} is incomplete")
    values["OPENMATES_APPLE_PROOF_ACCOUNT_SLOT"] = str(slot)
    return values


def with_env_assignments(command: str, env: dict[str, str]) -> str:
    simulator_env = {
        f"SIMCTL_CHILD_{key}": value
        for key, value in env.items()
        if TEST_ACCOUNT_ENV_PATTERN.fullmatch(key)
    }
    merged_env = {**env, **simulator_env}
    assignments = [f"{key}={shlex.quote(merged_env[key])}" for key in sorted(merged_env)]
    return f"{' '.join(assignments)} {command}" if assignments else command


def write_live_test_credentials_command(env: dict[str, str]) -> str:
    script = """
import os
import pathlib
import sys

path = pathlib.Path(sys.argv[1])
lines = []
for key in sys.argv[2:]:
    value = os.environ.get(key)
    if value:
        lines.append(f"{key}={value.replace(chr(10), '')}")
path.write_text("\\n".join(lines) + ("\\n" if lines else ""), encoding="utf-8")
path.chmod(0o600)
""".strip()
    keys = sorted(key for key in env if TEST_ACCOUNT_ENV_PATTERN.fullmatch(key))
    command = shell_join(["python3", "-c", script, LIVE_TEST_CREDENTIALS_PATH, *keys])
    return with_env_assignments(command, env)


def cleanup_live_test_credentials_command() -> str:
    script = """
import pathlib
import sys

pathlib.Path(sys.argv[1]).unlink(missing_ok=True)
""".strip()
    return shell_join(["python3", "-c", script, LIVE_TEST_CREDENTIALS_PATH])


def test_ios_command(
    simulator: str,
    only_testing: str | None,
    test_account_env: dict[str, str] | None = None,
    expected_commit: str = "",
) -> str:
    build_translations = shell_join(["npm", "run", "build:translations"])
    scheme = "OpenMates_iOS"
    if only_testing and only_testing.startswith("OpenMatesUITests/"):
        scheme = "OpenMates_iOS_UI_Tests"
    elif only_testing and only_testing.startswith("OpenMatesTests/"):
        scheme = "OpenMates_iOS_Unit_Tests"
    parts = [
        "xcodebuild",
        "test",
        "-project",
        "apple/OpenMates.xcodeproj",
        "-scheme",
        scheme,
        "-destination",
        f"platform=iOS Simulator,name={simulator}",
    ]
    if only_testing:
        parts.extend(["-only-testing", only_testing])
    locked_parts = parts
    if expected_commit:
        locked_parts = ["python3", "-c", COMMIT_PINNED_COMMAND_SCRIPT, expected_commit, *parts]
    xcodebuild = with_xcode_developer_dir(simulator_locked_command(locked_parts))
    if test_account_env is not None:
        xcodebuild = with_env_assignments(xcodebuild, test_account_env)
    if test_account_env:
        write_credentials = write_live_test_credentials_command(test_account_env)
        cleanup_credentials = cleanup_live_test_credentials_command()
        xcodebuild = f"{write_credentials} && trap {shlex.quote(cleanup_credentials)} EXIT && {xcodebuild}"
    return f"cd frontend/packages/ui && {build_translations} && cd ../../.. && {xcodebuild}"


def recorded_test_ios_command(
    simulator: str,
    only_testing: str | None,
    profile: str,
    run_id: str,
    expected_commit: str = "",
    test_account_env: dict[str, str] | None = None,
    proof: bool = False,
    preprovisioned_credentials: bool = False,
) -> str:
    """Build a remote command that records one exact-profile Apple test run."""
    if profile not in APPLE_RECORDING_PROFILES:
        raise AppleRemoteError(f"Unsupported Apple recording profile: {profile}")
    scheme = "OpenMates_iOS_UI_Tests" if only_testing and only_testing.startswith("OpenMatesUITests/") else "OpenMates_iOS_Unit_Tests"
    build_translations = shell_join(["npm", "run", "build:translations"])
    command = shell_join([
        "python3",
        "-c",
        RECORDED_IOS_TEST_SCRIPT,
        simulator,
        only_testing or "",
        profile,
        run_id,
        scheme,
        expected_commit,
        "true" if proof else "false",
    ])
    command = with_xcode_developer_dir(command)
    if test_account_env is not None:
        command = with_env_assignments(command, test_account_env)
    workflow = f"cd frontend/packages/ui && {build_translations} && cd ../../.. && {command}"
    if preprovisioned_credentials:
        if not expected_commit:
            raise AppleRemoteError("Preprovisioned Apple proof credentials require an exact commit")
        cleanup_credentials = cleanup_live_test_credentials_command()
        pinned_workflow = shell_join([
            "python3", "-c", COMMIT_PINNED_COMMAND_SCRIPT,
            expected_commit, "bash", "-lc", workflow,
        ])
        return f"trap {shlex.quote(cleanup_credentials)} EXIT && {pinned_workflow}"
    elif test_account_env:
        write_credentials = write_live_test_credentials_command(test_account_env)
        cleanup_credentials = cleanup_live_test_credentials_command()
        workflow = f"{write_credentials} && trap {shlex.quote(cleanup_credentials)} EXIT && {workflow}"
    return workflow


def scp_command(config: RemoteConfig, remote_path: str, local_path: Path) -> list[str]:
    no_delete_guard.require_safe_operation("scp-download")
    return [
        "scp",
        "-q",
        "-o",
        "BatchMode=yes",
        "-o",
        f"ConnectTimeout={DEFAULT_CONNECT_TIMEOUT_SECONDS}",
        f"{config.target}:{remote_path}",
        str(local_path),
    ]


def scp_upload_command(config: RemoteConfig, local_path: Path, remote_path: str) -> list[str]:
    no_delete_guard.require_safe_operation("scp-upload")
    return [
        "scp",
        "-q",
        "-o",
        "BatchMode=yes",
        "-o",
        f"ConnectTimeout={DEFAULT_CONNECT_TIMEOUT_SECONDS}",
        str(local_path),
        f"{config.target}:{remote_path}",
    ]


def proof_broker_recipient_certificate(
    config: RemoteConfig,
    *,
    runner: CommandRunner = default_runner,
) -> bytes:
    """Create or read the registered Mac recipient and return only its public certificate."""
    no_delete_guard.require_safe_operation("proof-broker-recipient")
    command = shell_join(["python3", "-c", APPLE_PROOF_BROKER_RECIPIENT_SCRIPT])
    result = runner(ssh_command(config, command))
    if result.returncode != 0:
        raise AppleRemoteError("Could not initialize the registered Mac proof-broker recipient")
    match = re.search(r"(?m)^proof_broker_recipient_certificate_b64=([A-Za-z0-9+/=]+)$", result.stdout)
    if match is None:
        raise AppleRemoteError("Registered Mac did not return its public proof-broker certificate")
    try:
        return base64.b64decode(match.group(1), validate=True)
    except (ValueError, binascii.Error) as exc:
        raise AppleRemoteError("Registered Mac proof-broker certificate is invalid base64") from exc


def proof_broker_relay_public_key(
    config: RemoteConfig,
    *,
    runner: CommandRunner = default_runner,
) -> bytes:
    """Create the dev-server relay identity and pin only its public key on the Mac."""
    no_delete_guard.require_safe_operation("proof-broker-relay")
    APPLE_PROOF_BROKER_LOCAL_ROOT.mkdir(parents=True, exist_ok=True, mode=0o700)
    if not APPLE_PROOF_BROKER_RELAY_KEY.is_file():
        creation = runner([
            "openssl", "genpkey", "-algorithm", "RSA",
            "-pkeyopt", "rsa_keygen_bits:3072", "-out", str(APPLE_PROOF_BROKER_RELAY_KEY),
        ])
        if creation.returncode != 0:
            raise AppleRemoteError("Could not create the dev-server Apple proof relay identity")
    os.chmod(APPLE_PROOF_BROKER_RELAY_KEY, 0o600)
    export = runner([
        "openssl", "pkey", "-in", str(APPLE_PROOF_BROKER_RELAY_KEY),
        "-pubout", "-out", str(APPLE_PROOF_BROKER_RELAY_PUBLIC_KEY),
    ])
    if export.returncode != 0 or not APPLE_PROOF_BROKER_RELAY_PUBLIC_KEY.is_file():
        raise AppleRemoteError("Could not derive the dev-server Apple proof relay public key")
    os.chmod(APPLE_PROOF_BROKER_RELAY_PUBLIC_KEY, 0o644)
    public_key = APPLE_PROOF_BROKER_RELAY_PUBLIC_KEY.read_bytes()
    if (
        not APPLE_PROOF_BROKER_COMMITTED_RELAY_PUBLIC_KEY.is_file()
        or public_key != APPLE_PROOF_BROKER_COMMITTED_RELAY_PUBLIC_KEY.read_bytes()
    ):
        raise AppleRemoteError("Dev-server proof relay identity does not match the committed public key")
    encoded = base64.b64encode(public_key).decode("ascii")
    install = runner(ssh_command(config, shell_join([
        "python3", "-c", APPLE_PROOF_BROKER_RELAY_INSTALL_SCRIPT, encoded,
    ])))
    if install.returncode != 0 or "proof_broker_relay=verified" not in install.stdout:
        raise AppleRemoteError("Registered Mac rejected the dev-server Apple proof relay identity")
    return public_key


def _find_github_proof_broker_run(
    request_id: str,
    *,
    runner: CommandRunner,
) -> dict[str, Any] | None:
    result = runner([
        "gh", "run", "list", "--repo", APPLE_PROOF_BROKER_REPOSITORY,
        "--workflow", APPLE_PROOF_BROKER_WORKFLOW, "--event", "workflow_dispatch",
        "--limit", "20", "--json", "databaseId,displayTitle,status,conclusion,headSha",
    ])
    if result.returncode != 0:
        raise AppleRemoteError("Could not inspect the Apple proof credential-broker run")
    try:
        runs = json.loads(result.stdout)
    except json.JSONDecodeError as exc:
        raise AppleRemoteError("Apple proof credential-broker run list is invalid JSON") from exc
    title = f"Playwright: {APPLE_PROOF_BROKER_SPEC} account 14 {request_id}"
    return next((item for item in runs if item.get("displayTitle") == title), None)


def _github_proof_broker_run(
    request_id: str,
    *,
    expected_commit: str,
    runner: CommandRunner,
) -> int:
    deadline = time.monotonic() + APPLE_PROOF_BROKER_TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        run = _find_github_proof_broker_run(request_id, runner=runner)
        if run is None:
            time.sleep(APPLE_PROOF_BROKER_POLL_SECONDS)
            continue
        if run.get("headSha") != expected_commit:
            raise AppleRemoteError("Apple proof credential broker ran against the wrong commit")
        if run.get("status") != "completed":
            time.sleep(APPLE_PROOF_BROKER_POLL_SECONDS)
            continue
        if run.get("conclusion") != "success":
            raise AppleRemoteError("Apple proof credential broker did not complete successfully")
        return int(run["databaseId"])
    raise AppleRemoteError("Timed out waiting for the Apple proof credential broker")


def _delete_github_proof_broker_artifact(
    run_id: int,
    artifact_name: str,
    *,
    runner: CommandRunner,
    allow_missing: bool = False,
) -> None:
    result = runner([
        "gh", "api", f"repos/{APPLE_PROOF_BROKER_REPOSITORY}/actions/runs/{run_id}/artifacts",
    ])
    if result.returncode != 0:
        raise AppleRemoteError("Could not inspect encrypted Apple proof credential artifacts for cleanup")
    try:
        artifacts = json.loads(result.stdout).get("artifacts", [])
    except (AttributeError, json.JSONDecodeError) as exc:
        raise AppleRemoteError("Encrypted Apple proof credential artifact cleanup returned invalid JSON") from exc
    artifact = next((item for item in artifacts if item.get("name") == artifact_name), None)
    if artifact is None and allow_missing:
        return
    if not artifact or not isinstance(artifact.get("id"), int):
        raise AppleRemoteError("Encrypted Apple proof credential artifact was not found for cleanup")
    deletion = runner([
        "gh", "api", "--method", "DELETE",
        f"repos/{APPLE_PROOF_BROKER_REPOSITORY}/actions/artifacts/{artifact['id']}",
    ])
    if deletion.returncode != 0:
        raise AppleRemoteError("Could not delete encrypted Apple proof credential artifact")


def provision_github_proof_credentials(
    config: RemoteConfig,
    *,
    slot: int,
    expected_commit: str,
    runner: CommandRunner = default_runner,
) -> str:
    """Encrypt one repository-secret account to the Mac and materialize it only there."""
    no_delete_guard.require_safe_operation("proof-broker-provision")
    if config.source != "configured" or not config.repo_path:
        raise AppleRemoteError("GitHub proof credentials may only relay through the configured dev server")
    if not 14 <= slot <= 20:
        raise AppleRemoteError("GitHub proof credential broker requires reserved slot 14-20")
    if not re.fullmatch(r"[0-9a-f]{40}", expected_commit):
        raise AppleRemoteError("GitHub proof credential broker requires one exact full commit")
    if not APPLE_PROOF_BROKER_CERTIFICATE.is_file():
        raise AppleRemoteError("Committed Apple proof-broker recipient certificate is missing")
    remote_certificate = proof_broker_recipient_certificate(config, runner=runner)
    if remote_certificate != APPLE_PROOF_BROKER_CERTIFICATE.read_bytes():
        raise AppleRemoteError("Committed proof-broker certificate does not match the registered Mac")
    proof_broker_relay_public_key(config, runner=runner)

    request_id = uuid.uuid4().hex[:16]
    artifact_name = f"playwright-{APPLE_PROOF_BROKER_SPEC}"
    remote_encrypted = f"/tmp/openmates-apple-proof-credentials-{request_id}.cms"
    remote_signature = f"/tmp/openmates-apple-proof-credentials-{request_id}.sig"
    run_id: int | None = None
    dispatched = False
    artifact_downloaded = False
    cleanup_errors: list[str] = []
    try:
        dispatch = runner([
            "gh", "workflow", "run", APPLE_PROOF_BROKER_WORKFLOW,
            "--repo", APPLE_PROOF_BROKER_REPOSITORY, "--ref", "dev",
            "-f", f"checkout_ref={expected_commit}", "-f", f"account={slot}",
            "-f", f"spec={APPLE_PROOF_BROKER_SPEC}", "-f", f"dispatch_token={request_id}",
            "-f", "use_mocks=true", "-f", "use_live_mocks=true",
        ])
        if dispatch.returncode != 0:
            raise AppleRemoteError("Could not dispatch the Apple proof credential broker")
        dispatched = True
        run_id = _github_proof_broker_run(request_id, expected_commit=expected_commit, runner=runner)
        with tempfile.TemporaryDirectory(prefix="apple-proof-broker-") as temporary_value:
            temporary = Path(temporary_value)
            download = runner([
                "gh", "run", "download", str(run_id), "--repo", APPLE_PROOF_BROKER_REPOSITORY,
                "--name", artifact_name, "--dir", str(temporary),
            ])
            encrypted_matches = list(temporary.rglob("credentials.cms"))
            encrypted = encrypted_matches[0] if len(encrypted_matches) == 1 else temporary / "missing.cms"
            if download.returncode != 0 or len(encrypted_matches) != 1 or not 256 <= encrypted.stat().st_size <= 65_536:
                raise AppleRemoteError("Encrypted Apple proof credential artifact is missing or invalid")
            artifact_downloaded = True
            signature = temporary / "credentials.sig"
            signing = runner([
                "openssl", "dgst", "-sha256", "-sign", str(APPLE_PROOF_BROKER_RELAY_KEY),
                "-out", str(signature), str(encrypted),
            ])
            if signing.returncode != 0 or not signature.is_file() or not 256 <= signature.stat().st_size <= 1024:
                raise AppleRemoteError("Dev server could not sign the Apple proof credential ciphertext")
            transfer = runner(scp_upload_command(config, encrypted, remote_encrypted))
            if transfer.returncode != 0:
                raise AppleRemoteError("Could not transfer encrypted Apple proof credentials to the registered Mac")
            signature_transfer = runner(scp_upload_command(config, signature, remote_signature))
            if signature_transfer.returncode != 0:
                raise AppleRemoteError("Could not transfer the dev-server proof relay signature")
            decrypt = repo_command(config, [
                "python3", "-c", APPLE_PROOF_BROKER_DECRYPT_SCRIPT,
                remote_encrypted, remote_signature, LIVE_TEST_CREDENTIALS_PATH, str(slot),
                str(APPLE_PROOF_CREDENTIAL_TTL_SECONDS),
            ])
            result = runner(ssh_command(config, decrypt))
            if result.returncode != 0 or f"proof_credentials=materialized:slot-{slot}" not in result.stdout:
                raise AppleRemoteError("Registered Mac could not materialize encrypted Apple proof credentials")
    finally:
        cleanup_script = "import pathlib,sys; [pathlib.Path(value).unlink(missing_ok=True) for value in sys.argv[1:]]"
        cleanup = runner(ssh_command(config, shell_join([
            "python3", "-c", cleanup_script, remote_encrypted, remote_signature,
        ])))
        if cleanup.returncode != 0:
            cleanup_errors.append("registered Mac ciphertext cleanup failed")
        if dispatched and run_id is None:
            try:
                run = _find_github_proof_broker_run(request_id, runner=runner)
                run_id = int(run["databaseId"]) if run and run.get("databaseId") is not None else None
                if run_id is not None and run.get("status") != "completed":
                    cancellation = runner([
                        "gh", "run", "cancel", str(run_id), "--repo", APPLE_PROOF_BROKER_REPOSITORY,
                    ])
                    if cancellation.returncode != 0:
                        cleanup_errors.append("GitHub broker cancellation failed")
            except (AppleRemoteError, TypeError, ValueError):
                cleanup_errors.append("GitHub broker run cleanup lookup failed")
        if run_id is not None:
            try:
                _delete_github_proof_broker_artifact(
                    run_id,
                    artifact_name,
                    runner=runner,
                    allow_missing=not artifact_downloaded,
                )
            except AppleRemoteError:
                cleanup_errors.append("GitHub encrypted artifact cleanup failed")
        elif dispatched:
            cleanup_errors.append("dispatched GitHub broker run could not be located for cleanup")
        if cleanup_errors:
            raise AppleRemoteError("; ".join(cleanup_errors))
    return request_id


def extract_and_validate_recording_archive(archive_path: Path, destination: Path) -> tuple[Path, dict[str, Any]]:
    """Extract an Apple recording archive without traversal and verify every hash."""
    destination.mkdir(parents=True, exist_ok=True, mode=0o700)
    destination_root = destination.resolve()
    with tarfile.open(archive_path, "r:gz") as archive:
        for member in archive.getmembers():
            member_path = (destination_root / member.name).resolve()
            if destination_root != member_path and destination_root not in member_path.parents:
                raise AppleRemoteError(f"Recording archive contains unsafe path: {member.name}")
        archive.extractall(destination_root, filter="data")
    manifests = list(destination_root.glob("*/artifact-manifest.json"))
    if len(manifests) != 1:
        raise AppleRemoteError("Recording archive must contain exactly one artifact manifest")
    manifest_path = manifests[0]
    run_dir = manifest_path.parent
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    declared_artifacts: set[Path] = set()
    for artifact in manifest.get("artifacts") or []:
        relative_path = Path(str(artifact.get("path") or ""))
        artifact_path = (run_dir / relative_path).resolve()
        if run_dir.resolve() not in artifact_path.parents or not artifact_path.is_file():
            raise AppleRemoteError(f"Recording manifest contains unsafe path: {relative_path}")
        digest = hashlib.sha256(artifact_path.read_bytes()).hexdigest()
        if digest != artifact.get("sha256"):
            raise AppleRemoteError(f"Recording artifact hash mismatch: {relative_path}")
        declared_artifacts.add(relative_path)

    for key in ("raw_video", "proof_timeline"):
        value = manifest.get(key)
        if not value:
            continue
        relative_path = Path(str(value))
        artifact_path = (run_dir / relative_path).resolve()
        if relative_path not in declared_artifacts or run_dir.resolve() not in artifact_path.parents:
            raise AppleRemoteError(f"Recording manifest {key} is not a declared run-local artifact")
    if manifest.get("proof_video"):
        raise AppleRemoteError("Remote recording manifest must not provide a derived proof video")
    result_bundle = Path(str(manifest.get("result_bundle") or ""))
    result_path = (run_dir / result_bundle).resolve()
    if run_dir.resolve() not in result_path.parents or not result_path.is_dir():
        raise AppleRemoteError("Recording manifest result_bundle is not a run-local directory")
    result_prefix = result_bundle.as_posix().rstrip("/") + "/"
    if not any(path.as_posix().startswith(result_prefix) for path in declared_artifacts):
        raise AppleRemoteError("Recording result bundle has no declared hash-verified artifacts")
    return run_dir, manifest


def video_dimensions(video_path: Path) -> tuple[int, int]:
    """Read video dimensions without trusting filename or container metadata."""
    result = subprocess.run(
        [
            "ffprobe", "-v", "error", "-select_streams", "v:0",
            "-show_entries", "stream=width,height", "-of", "json", str(video_path),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode != 0:
        raise AppleRemoteError(f"Could not inspect Apple proof video: {result.stderr.strip()[-500:]}")
    try:
        stream = json.loads(result.stdout)["streams"][0]
        return int(stream["width"]), int(stream["height"])
    except (IndexError, KeyError, TypeError, ValueError, json.JSONDecodeError) as exc:
        raise AppleRemoteError("Apple proof video has incomplete dimension metadata") from exc


def normalize_apple_proof_video(
    run_dir: Path,
    manifest: dict[str, Any],
    *,
    runner: CommandRunner = default_runner,
    dimensions_reader: Callable[[Path], tuple[int, int]] = video_dimensions,
) -> Path:
    """Derive an exact logical-size proof source while retaining the raw Retina recording."""
    profile = str(manifest.get("profile") or "")
    dimensions = APPLE_PROOF_VIDEO_DIMENSIONS.get(profile)
    if dimensions is None:
        raise AppleRemoteError(f"Unsupported Apple proof profile: {profile}")
    source = run_dir / str(manifest.get("raw_video") or "")
    if not source.is_file():
        raise AppleRemoteError("Apple proof normalization requires the raw recording")
    if dimensions_reader(source) == dimensions:
        manifest["proof_video"] = source.name
        return source

    output = run_dir / "proof-source.mp4"
    width, height = dimensions
    result = runner([
        "ffmpeg", "-y", "-i", str(source),
        "-vf", f"scale={width}:{height}:flags=lanczos,setsar=1",
        "-c:v", "libx264", "-pix_fmt", "yuv444p", "-crf", "18",
        "-fps_mode", "passthrough", "-movflags", "+faststart", "-an", str(output),
    ])
    if result.returncode != 0 or not output.is_file():
        raise AppleRemoteError("Could not derive exact-size Apple proof video")
    if dimensions_reader(output) != dimensions:
        raise AppleRemoteError("Derived Apple proof video does not match its exact device profile")
    manifest["proof_video"] = output.name
    manifest["raw_video_sha256"] = hashlib.sha256(source.read_bytes()).hexdigest()
    return output


def finalize_local_apple_proof(run_id: str, *, session_id: str) -> int:
    """Retry proof derivation and review for an already transferred passing run."""
    if not re.fullmatch(r"apple-[0-9a-f]{16}", run_id):
        raise AppleRemoteError("Apple proof run ID has an invalid format")
    run_dir = APPLE_RECORDING_RESULTS_DIR / run_id
    manifest_path = run_dir / "artifact-manifest.json"
    if not manifest_path.is_file():
        raise AppleRemoteError(f"Apple recording manifest not found for {run_id}")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("status") != "passed":
        raise AppleRemoteError("Only a passing Apple recording can be finalized as proof")
    normalize_apple_proof_video(run_dir, manifest)

    spec = importlib.util.spec_from_file_location("apple_proof_tests_control", REPO_ROOT / "scripts/tests.py")
    if spec is None or spec.loader is None:
        raise AppleRemoteError("Could not load Apple proof finalizer")
    tests_control = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = tests_control
    spec.loader.exec_module(tests_control)
    record_path = tests_control.record_apple_proof_source_attestation(run_dir, manifest)
    finalizations = tests_control.auto_finalize_proof_video_sources(
        {"git_sha": manifest.get("subject_commit"), "run_id": run_id, "environment": "apple-simulator"},
        [record_path],
        session_id=session_id,
    )
    if not finalizations or finalizations[0].get("status") != "delivered":
        raise AppleRemoteError("Apple proof recording did not pass review and publication")
    print(f"proof_finalization_status=delivered:{run_id}")
    return 0


def run_recorded_ios_test(
    config: RemoteConfig,
    *,
    simulator: str,
    only_testing: str | None,
    profile: str,
    proof: bool,
    expected_commit: str | None,
    test_account_slot: int | None,
    github_secret_broker: bool,
    runner: CommandRunner = default_runner,
) -> int:
    """Run, transfer, and validate one recorded remote Apple test."""
    if proof and not only_testing:
        raise AppleRemoteError("--proof requires --only-testing")
    if proof and not expected_commit:
        raise AppleRemoteError("--proof requires --expected-commit")
    if proof and (test_account_slot is None or not 14 <= test_account_slot <= 20):
        raise AppleRemoteError("--proof requires --test-account-slot in the reserved Apple range 14-20")
    if proof and simulator not in APPLE_PROOF_SIMULATORS.get(profile, set()):
        approved = ", ".join(sorted(APPLE_PROOF_SIMULATORS.get(profile, set())))
        raise AppleRemoteError(f"{profile} proof requires an approved simulator: {approved}")
    if github_secret_broker and not proof:
        raise AppleRemoteError("--github-secret-broker is only supported with --proof")
    no_delete_guard.require_safe_operation("recorded-ios-test")
    test_account_env: dict[str, str]
    preprovisioned_credentials = False
    if proof:
        if github_secret_broker:
            provision_github_proof_credentials(
                config,
                slot=test_account_slot,
                expected_commit=str(expected_commit),
                runner=runner,
            )
            test_account_env = {"OPENMATES_APPLE_PROOF_ACCOUNT_SLOT": str(test_account_slot)}
            preprovisioned_credentials = True
        else:
            test_account_env = reserved_test_account_env(test_account_slot)
    else:
        test_account_env = local_test_account_env()
    run_id = f"apple-{uuid.uuid4().hex[:16]}"
    command = repo_command(config, [
        "bash",
        "-lc",
        recorded_test_ios_command(
            simulator,
            only_testing,
            profile,
            run_id,
            expected_commit or "",
            test_account_env,
            proof,
            preprovisioned_credentials,
        ),
    ])
    try:
        result = runner(ssh_command(config, command))
    finally:
        if preprovisioned_credentials:
            cleanup = runner(ssh_command(config, repo_command(config, [
                "python3", "-c",
                "import pathlib,sys; pathlib.Path(sys.argv[1]).unlink(missing_ok=True)",
                LIVE_TEST_CREDENTIALS_PATH,
            ])))
            if cleanup.returncode != 0:
                raise AppleRemoteError("Could not confirm registered Mac proof credential cleanup")
    stdout = redact_output(result.stdout, config)
    stderr = redact_output(result.stderr, config)
    if stdout:
        print(stdout, end="" if stdout.endswith("\n") else "\n")
    if stderr:
        print(stderr, end="" if stderr.endswith("\n") else "\n", file=sys.stderr)
    archive_match = re.search(r"(?m)^recording_archive=(.+)$", result.stdout)
    if archive_match is None:
        print(f"remote={REMOTE_LABEL} exit_code={result.returncode}")
        return result.returncode or 1

    APPLE_RECORDING_RESULTS_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    with tempfile.TemporaryDirectory(prefix="apple-recording-", dir=APPLE_RECORDING_RESULTS_DIR) as staging_value:
        staging = Path(staging_value)
        archive_path = staging / "bundle.tar.gz"
        transfer = runner(scp_command(config, archive_match.group(1).strip(), archive_path))
        if transfer.returncode != 0:
            raise AppleRemoteError("Apple recording artifact transfer failed")
        run_dir, manifest = extract_and_validate_recording_archive(archive_path, staging / "extracted")
        if proof:
            manifest["test_account_provenance"] = f"reserved Apple E2E account slot {test_account_slot}"
            (run_dir / "artifact-manifest.json").write_text(
                json.dumps(manifest, indent=2, sort_keys=True) + "\n",
                encoding="utf-8",
            )
        final_dir = APPLE_RECORDING_RESULTS_DIR / run_id
        if final_dir.exists():
            shutil.rmtree(final_dir)
        shutil.move(str(run_dir), final_dir)
    print(f"recording_artifacts={final_dir.relative_to(REPO_ROOT)}")
    print(f"recording_manifest_status={manifest.get('status')}")
    if proof and manifest.get("status") == "passed":
        finalize_local_apple_proof(run_id, session_id=os.getenv("OPENMATES_SESSION_ID", "2172"))
    cleanup_script = "import pathlib,shutil,sys; pathlib.Path(sys.argv[1]).unlink(missing_ok=True); shutil.rmtree(pathlib.Path(sys.argv[2]), ignore_errors=True)"
    remote_run_dir = f"{config.repo_path}/test-results/apple-recordings/{run_id}"
    runner(ssh_command(config, shell_join(["python3", "-c", cleanup_script, archive_match.group(1).strip(), remote_run_dir])))
    exit_code = result.returncode or (0 if manifest.get("status") == "passed" else 1)
    print(f"remote={REMOTE_LABEL} exit_code={exit_code}")
    return exit_code


def simulator_cleanup_command(simulator: str) -> str:
    return simulator_locked_command(["xcrun", "simctl", "shutdown", simulator])


def simctl_remote_command(simctl_args: Sequence[str]) -> str:
    return simulator_locked_command(["xcrun", "simctl", *simctl_args])


def build_macos_command() -> str:
    build_translations = shell_join(["npm", "run", "build:translations"])
    xcodebuild = simulator_locked_command([
        "xcodebuild",
        "-project",
        "apple/OpenMates.xcodeproj",
        "-scheme",
        "OpenMates_macOS",
        "-destination",
        "platform=macOS",
        "build",
    ])
    return f"cd frontend/packages/ui && {build_translations} && cd ../../.. && {xcodebuild}"


def test_macos_command(only_testing: str | None, expected_commit: str = "") -> str:
    build_translations = shell_join(["npm", "run", "build:translations"])
    parts = [
        "xcodebuild",
        "test",
        "-project",
        "apple/OpenMates.xcodeproj",
        "-scheme",
        "OpenMates_macOS",
        "-destination",
        "platform=macOS",
        "-allowProvisioningUpdates",
    ]
    if only_testing:
        parts.extend(["-only-testing", only_testing])
    locked_parts = ["python3", "-c", COMMIT_PINNED_COMMAND_SCRIPT, expected_commit, *parts] if expected_commit else parts
    return f"cd frontend/packages/ui && {build_translations} && cd ../../.. && {simulator_locked_command(locked_parts)}"


def build_watch_command(simulator: str) -> str:
    return simulator_locked_command([
        "xcodebuild",
        "-project",
        "apple/OpenMates.xcodeproj",
        "-scheme",
        "OpenMatesWatch",
        "-destination",
        f"platform=watchOS Simulator,name={simulator}",
        "build",
    ])


def test_watch_command(simulator: str, only_testing: str | None) -> str:
    parts = [
        "xcodebuild",
        "test",
        "-project",
        "apple/OpenMates.xcodeproj",
        "-scheme",
        "OpenMatesWatchUITests",
        "-destination",
        f"platform=watchOS Simulator,name={simulator}",
    ]
    if only_testing:
        parts.extend(["-only-testing", only_testing])
    return simulator_locked_command(parts)


def verify_watch_startup_command(simulator: str, duration: int, expected_commit: str = "") -> str:
    if duration < 5 or duration > 300:
        raise AppleRemoteError("verify-watch-startup duration must be between 5 and 300 seconds")
    parts = ["python3", "-c", WATCH_STARTUP_SCRIPT, simulator, str(duration)]
    if expected_commit:
        parts = ["python3", "-c", COMMIT_PINNED_COMMAND_SCRIPT, expected_commit, *parts]
    return simulator_locked_command(parts)


def apple_remote_doctor_command(repo_path: str | None) -> str:
    return with_xcode_developer_dir(
        shell_join(["python3", "-c", APPLE_REMOTE_DOCTOR_SCRIPT, repo_path or ""])
    )


def verify_ios_startup_command(simulator: str, duration: int, fresh_install: bool = False) -> str:
    if duration < 5 or duration > 300:
        raise AppleRemoteError("verify-ios-startup duration must be between 5 and 300 seconds")
    return simulator_locked_command(["python3", "-c", IOS_STARTUP_SCRIPT, simulator, str(duration), "1" if fresh_install else "0"])


def verify_macos_startup_command(duration: int) -> str:
    if duration < 5 or duration > 300:
        raise AppleRemoteError("verify-macos-startup duration must be between 5 and 300 seconds")
    return simulator_locked_command(["python3", "-c", MACOS_STARTUP_SCRIPT, str(duration)])


def device_status_command() -> str:
    return shell_join(["python3", "-c", DEVICE_STATUS_SCRIPT])


def install_ios_device_command(
    configuration: str,
    allow_provisioning_updates: bool,
    with_associated_domains: bool,
    device_index: int | None = None,
) -> str:
    parts = [
        "python3",
        "-c",
        INSTALL_IOS_DEVICE_SCRIPT,
        configuration,
        "1" if allow_provisioning_updates else "0",
        "1" if with_associated_domains else "0",
    ]
    if device_index is not None:
        parts.append(str(device_index))
    return shell_join(parts)


def app_store_connect_env_prefix(
    command: str,
    *,
    api_key_path: str | None,
    api_key_id: str | None,
    api_issuer_id: str | None,
) -> str:
    env_parts: list[str] = []
    if api_key_path:
        env_parts.append(f"APP_STORE_CONNECT_API_KEY_PATH={shlex.quote(api_key_path)}")
    if api_key_id:
        env_parts.append(f"APP_STORE_CONNECT_API_KEY_ID={shlex.quote(api_key_id)}")
    if api_issuer_id:
        env_parts.append(f"APP_STORE_CONNECT_API_ISSUER_ID={shlex.quote(api_issuer_id)}")
    if not env_parts:
        return command
    return " ".join([*env_parts, command])


def release_archive_preflight_command(platform: str) -> str:
    if platform not in {"ios", "macos", "watchos"}:
        raise AppleRemoteError(f"Unsupported release archive platform: {platform}")
    return shell_join(["python3", "-c", RELEASE_ARCHIVE_PREFLIGHT_SCRIPT, platform])


def release_preflight_then_upload_command(preflight_command: str, upload_command: str) -> str:
    """Require the non-mutating archive check immediately before an upload."""
    return f"{with_xcode_developer_dir(preflight_command)} && {with_xcode_developer_dir(upload_command)}"


def upload_testflight_ios_command(
    internal_only: bool,
    *,
    api_key_path: str | None = None,
    api_key_id: str | None = None,
    api_issuer_id: str | None = None,
    whats_new: str | None = None,
    whats_new_locale: str = "en-US",
) -> str:
    encoded_whats_new = encoded_testflight_whats_new(whats_new)
    command = shell_join([
        "python3",
        "-c",
        TESTFLIGHT_IOS_SCRIPT,
        "1" if internal_only else "0",
        "ios",
        encoded_whats_new,
        whats_new_locale,
    ])
    upload_command = app_store_connect_env_prefix(
        command,
        api_key_path=api_key_path,
        api_key_id=api_key_id,
        api_issuer_id=api_issuer_id,
    )
    return release_preflight_then_upload_command(release_archive_preflight_command("ios"), upload_command)


def upload_testflight_macos_command(
    internal_only: bool,
    *,
    api_key_path: str | None = None,
    api_key_id: str | None = None,
    api_issuer_id: str | None = None,
    whats_new: str | None = None,
    whats_new_locale: str = "en-US",
) -> str:
    encoded_whats_new = encoded_testflight_whats_new(whats_new)
    command = shell_join([
        "python3",
        "-c",
        TESTFLIGHT_IOS_SCRIPT,
        "1" if internal_only else "0",
        "macos",
        encoded_whats_new,
        whats_new_locale,
    ])
    upload_command = app_store_connect_env_prefix(
        command,
        api_key_path=api_key_path,
        api_key_id=api_key_id,
        api_issuer_id=api_issuer_id,
    )
    return release_preflight_then_upload_command(release_archive_preflight_command("macos"), upload_command)


def upload_testflight_watch_command(
    internal_only: bool,
    *,
    api_key_path: str | None = None,
    api_key_id: str | None = None,
    api_issuer_id: str | None = None,
    whats_new: str | None = None,
    whats_new_locale: str = "en-US",
) -> str:
    encoded_whats_new = encoded_testflight_whats_new(whats_new)
    command = shell_join([
        "python3",
        "-c",
        TESTFLIGHT_IOS_SCRIPT,
        "1" if internal_only else "0",
        "watchos",
        encoded_whats_new,
        whats_new_locale,
    ])
    upload_command = app_store_connect_env_prefix(
        command,
        api_key_path=api_key_path,
        api_key_id=api_key_id,
        api_issuer_id=api_issuer_id,
    )
    return release_preflight_then_upload_command(release_archive_preflight_command("watchos"), upload_command)


def release_scripts() -> dict[str, str]:
    """Embedded scripts the fixed release helper runs on the Mac, keyed by constant name."""
    return {
        "APP_STORE_BUILDS_SCRIPT": APP_STORE_BUILDS_SCRIPT,
        "NEXT_UNIFIED_BUILD_NUMBER_SCRIPT": NEXT_UNIFIED_BUILD_NUMBER_SCRIPT,
        "RELEASE_ARCHIVE_PREFLIGHT_SCRIPT": RELEASE_ARCHIVE_PREFLIGHT_SCRIPT,
        "TESTFLIGHT_IOS_SCRIPT": TESTFLIGHT_IOS_SCRIPT,
    }


def ensure_ios_distribution_certificate_command(
    create: bool,
    *,
    api_key_path: str | None = None,
    api_key_id: str | None = None,
    api_issuer_id: str | None = None,
    certificate_type: str = "IOS_DISTRIBUTION",
) -> str:
    command = shell_join([
        "python3",
        "-c",
        ENSURE_IOS_DISTRIBUTION_CERTIFICATE_SCRIPT,
        "1" if create else "0",
        certificate_type,
    ])
    return app_store_connect_env_prefix(
        command,
        api_key_path=api_key_path,
        api_key_id=api_key_id,
        api_issuer_id=api_issuer_id,
    )


def revoke_apple_certificate_command(
    sha1: str,
    *,
    api_key_path: str | None = None,
    api_key_id: str | None = None,
    api_issuer_id: str | None = None,
) -> str:
    command = shell_join([
        "python3",
        "-c",
        REVOKE_APPLE_CERTIFICATE_SCRIPT,
        sha1,
    ])
    return app_store_connect_env_prefix(
        command,
        api_key_path=api_key_path,
        api_key_id=api_key_id,
        api_issuer_id=api_issuer_id,
    )


def app_store_builds_command(
    bundle_id: str,
    limit: int = 10,
    require_changelogs: bool = False,
    whats_new_locale: str = "en-US",
    scan_all_builds: bool = False,
    *,
    api_key_path: str | None = None,
    api_key_id: str | None = None,
    api_issuer_id: str | None = None,
) -> str:
    if limit < 1 or limit > 50:
        raise AppleRemoteError("app-store-builds limit must be between 1 and 50")
    command = shell_join([
        "python3",
        "-c",
        APP_STORE_BUILDS_SCRIPT,
        bundle_id,
        str(limit),
        "1" if require_changelogs else "0",
        whats_new_locale,
        "1" if scan_all_builds else "0",
    ])
    return app_store_connect_env_prefix(
        command,
        api_key_path=api_key_path,
        api_key_id=api_key_id,
        api_issuer_id=api_issuer_id,
    )


def testflight_crashes_command(
    bundle_id: str,
    limit: int,
    platform: str | None,
    *,
    api_key_path: str | None = None,
    api_key_id: str | None = None,
    api_issuer_id: str | None = None,
) -> str:
    if limit < 1 or limit > 10:
        raise AppleRemoteError("testflight-crashes limit must be between 1 and 10")
    platform_value = platform or ""
    command = shell_join([
        "python3",
        "-c",
        TESTFLIGHT_CRASHES_SCRIPT,
        bundle_id,
        str(limit),
        platform_value,
    ])
    return app_store_connect_env_prefix(
        command,
        api_key_path=api_key_path,
        api_key_id=api_key_id,
        api_issuer_id=api_issuer_id,
    )


def xcode_cache_report_command() -> str:
    return shell_join(["python3", "-c", XCODE_CACHE_REPORT_SCRIPT])


def xcode_cache_clean_command(targets: Sequence[str]) -> str:
    unknown = sorted(set(targets) - set(XCODE_CACHE_TARGETS))
    if unknown:
        raise AppleRemoteError(f"Unknown Xcode cache target(s): {', '.join(unknown)}")
    return shell_join(["python3", "-c", XCODE_CACHE_CLEAN_SCRIPT, *targets])


def print_status(config: RemoteConfig, *, runner: CommandRunner = default_runner) -> int:
    print(f"remote={REMOTE_LABEL}")
    print(f"source={config.source}")
    print(f"repo_path_configured={bool(config.repo_path)}")
    result = runner(ssh_command(config, "true"))
    print(f"ssh_reachable={result.returncode == 0}")
    return 0 if result.returncode == 0 else 1


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Run redacted remote Apple development commands")
    parser.add_argument("--allow-destructive", action="store_true", help="Deprecated; never authorizes Mac deletion or bypasses the safety guard")
    subparsers = parser.add_subparsers(dest="command", required=True)

    subparsers.add_parser("status", help="Check redacted SSH reachability")

    subparsers.add_parser("doctor", help="Check redacted remote Mac, Xcode, repo, schemes, simulator, and Watch-test readiness")

    snapshot_parser = subparsers.add_parser("patch-snapshot", help="Read source hashes before preparing a remote patch")
    snapshot_parser.add_argument("--repo", required=True, help="Explicit absolute remote Git checkout root")
    snapshot_parser.add_argument("--file", action="append", required=True, help="Repository-relative source file; repeat as needed")
    patch_parser = subparsers.add_parser("apply-patch", help="Check a reviewed remote patch; writes only with --apply")
    patch_parser.add_argument("--repo", required=True, help="Explicit absolute remote Git checkout root")
    patch_parser.add_argument("--patch", required=True, help="Local reviewed unified diff")
    patch_parser.add_argument("--expected", required=True, help="Local JSON file of snapshot hashes")
    patch_parser.add_argument("--apply", action="store_true", help="Apply after all paths, hashes and patch checks pass")

    run_parser = subparsers.add_parser("run", help="Run a raw remote command")
    run_parser.add_argument("remote_command", nargs=argparse.REMAINDER)

    repo_parser = subparsers.add_parser("repo", help="Run a command in the remote repo checkout")
    repo_parser.add_argument("repo_command", nargs=argparse.REMAINDER)

    sync_parser = subparsers.add_parser("sync-repo", help="Force-sync the remote repo checkout to origin/<branch>")
    sync_parser.add_argument("--branch", default="dev")
    sync_parser.add_argument("--commit", help="Optionally detach at this commit after verifying it belongs to the branch")

    build_parser_ = subparsers.add_parser("build-ios", help="Build OpenMates_iOS remotely")
    build_parser_.add_argument("--simulator", default="iPhone 17")

    test_parser = subparsers.add_parser("test-ios", help="Run OpenMates_iOS tests remotely")
    test_parser.add_argument("--simulator", default="iPhone 17")
    test_parser.add_argument("--only-testing")
    test_parser.add_argument("--record-profile", choices=sorted(APPLE_RECORDING_PROFILES))
    test_parser.add_argument("--proof", action="store_true", help="Finalize a passed recorded native test as proof")
    test_parser.add_argument("--expected-commit", help="Require the remote checkout to match this full commit")
    test_parser.add_argument("--test-account-slot", type=int, help="Reserved Apple proof account slot (14-20)")
    test_parser.add_argument(
        "--github-secret-broker",
        action="store_true",
        help="Encrypt the selected repository-secret account to the registered Mac before proof execution",
    )

    subparsers.add_parser(
        "init-proof-broker-recipient",
        help="Initialize the registered Mac proof-broker key and print only its public certificate",
    )

    finalize_parser = subparsers.add_parser(
        "finalize-proof",
        help="Retry exact-size rendering, review, and publication for a transferred passing Apple recording",
    )
    finalize_parser.add_argument("--run-id", required=True)
    finalize_parser.add_argument("--session", default=os.getenv("OPENMATES_SESSION_ID", "2172"))

    verify_ios_parser = subparsers.add_parser(
        "verify-ios-startup",
        help="Build, install, launch, screenshot, log, and poll OpenMates_iOS for startup crashes",
    )
    verify_ios_parser.add_argument("--simulator", default="iPhone 17")
    verify_ios_parser.add_argument("--duration", type=int, default=60)
    verify_ios_parser.add_argument(
        "--fresh-install",
        action="store_true",
        help="Uninstall the app before install/launch for first-run or state-dependent startup checks",
    )

    subparsers.add_parser("build-macos", help="Build OpenMates_macOS remotely")

    test_macos_parser = subparsers.add_parser("test-macos", help="Run OpenMates_macOS tests remotely")
    test_macos_parser.add_argument("--only-testing")
    test_macos_parser.add_argument("--expected-commit", help="Require the remote checkout to remain at this commit")

    verify_macos_parser = subparsers.add_parser(
        "verify-macos-startup",
        help="Build, launch, screenshot, log, and poll OpenMates_macOS for startup crashes",
    )
    verify_macos_parser.add_argument("--duration", type=int, default=60)

    build_watch_parser = subparsers.add_parser("build-watch", help="Build OpenMatesWatch remotely")
    build_watch_parser.add_argument("--simulator", default="Apple Watch Series 11 (46mm)")

    test_watch_parser = subparsers.add_parser("test-watch", help="Run OpenMatesWatch tests remotely")
    test_watch_parser.add_argument("--simulator", default="Apple Watch Series 11 (46mm)")
    test_watch_parser.add_argument("--only-testing")

    verify_watch_parser = subparsers.add_parser(
        "verify-watch-startup",
        help="Build, install, launch, and poll OpenMatesWatch for startup crashes",
    )
    verify_watch_parser.add_argument("--simulator", default="Apple Watch Series 11 (46mm)")
    verify_watch_parser.add_argument("--duration", type=int, default=60)
    verify_watch_parser.add_argument("--expected-commit", help="Require the remote checkout to remain at this commit")

    device_parser = subparsers.add_parser("device-status", help="Show sanitized physical iOS device readiness")
    device_parser.set_defaults(_uses_repo=True)

    install_parser = subparsers.add_parser("install-ios-device", help="Build and install OpenMates_iOS to a paired iOS/iPadOS device")
    install_parser.add_argument("--configuration", default="Debug", choices=["Debug", "Release"])
    install_parser.add_argument("--device-index", type=int, help="Sanitized index from device-status output")
    install_parser.add_argument("--allow-provisioning-updates", action="store_true")
    install_parser.add_argument(
        "--with-associated-domains",
        action="store_true",
        help="Use passkey/webcredentials Associated Domains entitlements for paid-team builds",
    )

    release_preflight_parser = subparsers.add_parser(
        "release-archive-preflight",
        help="Run a non-uploading Release archive preflight before Apple distribution",
    )
    release_preflight_parser.add_argument("--platform", choices=["ios", "macos", "watchos"], required=True)

    testflight_parser = subparsers.add_parser("upload-testflight-ios", help="Archive and upload OpenMates_iOS to TestFlight")
    testflight_parser.add_argument(
        "--external-capable",
        action="store_true",
        help="Do not mark the uploaded build as internal-testing-only",
    )
    add_testflight_notes_args(testflight_parser)
    add_app_store_connect_api_args(testflight_parser)

    testflight_macos_parser = subparsers.add_parser("upload-testflight-macos", help="Archive and upload OpenMates_macOS to TestFlight")
    testflight_macos_parser.add_argument(
        "--external-capable",
        action="store_true",
        help="Do not mark the uploaded build as internal-testing-only",
    )
    add_testflight_notes_args(testflight_macos_parser)
    add_app_store_connect_api_args(testflight_macos_parser)

    testflight_watch_parser = subparsers.add_parser("upload-testflight-watch", help="Archive and upload OpenMatesWatch to TestFlight")
    testflight_watch_parser.add_argument(
        "--external-capable",
        action="store_true",
        help="Do not mark the uploaded build as internal-testing-only",
    )
    add_testflight_notes_args(testflight_watch_parser)
    add_app_store_connect_api_args(testflight_watch_parser)

    deploy_testflight_parser = subparsers.add_parser(
        "deploy-latest-testflight",
        help="Force-sync the remote checkout and upload latest iOS, watchOS, and macOS builds to TestFlight",
    )
    deploy_testflight_parser.add_argument("--branch", default="dev", help="Remote origin branch to deploy, default: dev")
    deploy_testflight_parser.add_argument("--commit", required=True, help="Full 40-character commit to build and upload")
    deploy_testflight_parser.add_argument(
        "--external-capable",
        action="store_true",
        help="Do not mark uploaded builds as internal-testing-only",
    )
    add_testflight_notes_args(deploy_testflight_parser)
    add_app_store_connect_api_args(deploy_testflight_parser)

    maintenance_parser = subparsers.add_parser(
        "mac-maintenance",
        help="Queue worker only: allowlisted Mac disk cleanup toward a free-space target, with a usage report",
    )
    maintenance_parser.add_argument("--target-gib", type=int, default=40,
                                    help="Free space to reach on the Mac home volume (GiB), default 40")

    certificate_parser = subparsers.add_parser(
        "ensure-ios-distribution-certificate",
        help="Check or create the local Apple Distribution certificate needed for TestFlight signing",
    )
    certificate_parser.add_argument(
        "--create",
        action="store_true",
        help="Create a durable Apple Developer distribution certificate via App Store Connect API and import it into the Mac keychain",
    )
    add_app_store_connect_api_args(certificate_parser)

    apple_distribution_certificate_parser = subparsers.add_parser(
        "ensure-apple-distribution-certificate",
        help="Check or create a cross-platform Apple Distribution certificate in the build keychain",
    )
    apple_distribution_certificate_parser.add_argument(
        "--create",
        action="store_true",
        help="Create a durable Apple Distribution certificate via App Store Connect API and import it into the Mac build keychain",
    )
    add_app_store_connect_api_args(apple_distribution_certificate_parser)

    mac_installer_certificate_parser = subparsers.add_parser(
        "ensure-mac-installer-distribution-certificate",
        help="Check or create a Mac Installer Distribution certificate in the build keychain",
    )
    mac_installer_certificate_parser.add_argument(
        "--create",
        action="store_true",
        help="Create a durable Mac Installer Distribution certificate via App Store Connect API and import it into the Mac build keychain",
    )
    add_app_store_connect_api_args(mac_installer_certificate_parser)

    development_certificate_parser = subparsers.add_parser(
        "ensure-ios-development-certificate",
        help="Check or create a local Apple Development certificate in the build keychain for SSH archives",
    )
    development_certificate_parser.add_argument(
        "--create",
        action="store_true",
        help="Create a durable Apple Developer development certificate via App Store Connect API and import it into the Mac build keychain",
    )
    add_app_store_connect_api_args(development_certificate_parser)

    revoke_certificate_parser = subparsers.add_parser(
        "revoke-apple-certificate",
        help="Revoke one Apple Developer certificate by SHA-1 fingerprint via App Store Connect API",
    )
    revoke_certificate_parser.add_argument("--sha1", required=True, help="Certificate SHA-1 fingerprint to revoke")
    add_app_store_connect_api_args(revoke_certificate_parser)

    app_store_builds_parser = subparsers.add_parser(
        "app-store-builds",
        help="List recent App Store Connect builds and processing state for a bundle ID",
    )
    app_store_builds_parser.add_argument("--bundle-id", default="org.openmates.app")
    app_store_builds_parser.add_argument("--limit", type=int, default=10, help="Number of recent builds to inspect, 1-50")
    app_store_builds_parser.add_argument(
        "--require-changelogs",
        action="store_true",
        help="Fail if any inspected build lacks TestFlight What to Test text with at least 2 non-empty lines",
    )
    app_store_builds_parser.add_argument("--whats-new-locale", default="en-US", help="Locale to audit, default: en-US")
    add_app_store_connect_api_args(app_store_builds_parser)

    testflight_crashes_parser = subparsers.add_parser(
        "testflight-crashes",
        help="List recent sanitized TestFlight beta crash submissions for a bundle ID",
    )
    testflight_crashes_parser.add_argument("--bundle-id", default="org.openmates.app")
    testflight_crashes_parser.add_argument("--limit", type=int, default=3, help="Number of recent crash submissions to show, 1-10")
    testflight_crashes_parser.add_argument(
        "--platform",
        choices=["IOS", "MAC_OS", "TV_OS", "VISION_OS"],
        help="Optional App Store Connect app platform filter",
    )
    add_app_store_connect_api_args(testflight_crashes_parser)

    simctl_parser = subparsers.add_parser("simctl", help="Run xcrun simctl remotely")
    simctl_parser.add_argument("simctl_args", nargs=argparse.REMAINDER)

    cleanup_parser = subparsers.add_parser("cleanup", help="Shutdown booted simulators after verification")
    cleanup_parser.add_argument("--simulator", default="booted")

    subparsers.add_parser("xcode-cache-report", help="Report sanitized Xcode cache sizes on the Mac")

    cache_clean_parser = subparsers.add_parser("xcode-cache-clean", help="Remove selected Xcode caches on the Mac")
    cache_clean_parser.add_argument("targets", nargs="+", choices=sorted(XCODE_CACHE_TARGETS))

    remotion = subparsers.add_parser("remotion-op", help="Typed source/metadata/sandbox operations; no arbitrary render command")
    remotion.add_argument("--request", required=True, help="Local JSON request file")
    remotion.add_argument("--output", help="Local response JSON file (may contain private source paths)")

    native = subparsers.add_parser("native-op", help="Fixed repository-scoped static Apple readiness metadata")
    native.add_argument("--request", required=True, help="Bounded local JSON request with action workspace-info or doctor")
    native.add_argument("--bundle", help="Unsupported while native workloads remain closed")
    native.add_argument("--output", required=True, help="Local JSON result file; may contain private Mac paths")

    physical = subparsers.add_parser("physical-device-op", help="Run a typed operation from the shared Mac queue")
    for field in ("job", "commit", "action", "device", "selector"):
        physical.add_argument("--" + field, required=True)

    data_status = subparsers.add_parser(
        "build-data-status",
        help="Read-only: is the Xcode data SSD mounted, internal free space, launchd build-data guard state")
    data_status.add_argument("--volume-uuid", default="",
                             help="Check this volume UUID instead of the recorded one (simulated-unmount test)")
    reminders = subparsers.add_parser("reminders-op", help="Fixed Apple Reminders read/create/complete/reschedule/move/batch; no delete")
    reminders.add_argument("--request", required=True, help="Local JSON request file (see scripts/mac_reminders.py)")

    diagnostic = subparsers.add_parser("render-diagnostic", help="Read-only evidence for the named authorized Chrome failure; does not clear its stop")
    diagnostic.add_argument("--output", required=True, help="Local diagnostic JSON output")

    return parser


def validated_native_request(path: str, bundle: str | None) -> dict[str, str]:
    """Reject unavailable actions and hostile input before config or SSH."""
    if bundle is not None:
        raise no_delete_guard.UnsupportedRemoteOperation(
            "Native source staging is unavailable while Xcode workloads are closed; no SSH dispatched.")
    request_path = Path(path)
    try:
        descriptor = os.open(request_path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except OSError as exc:
        raise AppleRemoteError("Native request must be a regular, non-symlink file") from exc
    try:
        info = os.fstat(descriptor)
        if not stat.S_ISREG(info.st_mode):
            raise AppleRemoteError("Native request must be a regular, non-symlink file")
        if info.st_size > 4096:
            raise AppleRemoteError("Native request exceeds 4 KiB")
        raw = os.read(descriptor, 4097)
        if len(raw) > 4096:
            raise AppleRemoteError("Native request exceeds 4 KiB")
    finally:
        os.close(descriptor)
    def no_duplicate_fields(pairs):
        values = {}
        for key, value in pairs:
            if key in values:
                raise AppleRemoteError("Duplicate native request field")
            values[key] = value
        return values
    try:
        request = json.loads(raw, object_pairs_hook=no_duplicate_fields)
    except AppleRemoteError:
        raise
    except (ValueError, UnicodeError) as exc:
        raise AppleRemoteError("Invalid native request JSON") from exc
    if not isinstance(request, dict) or set(request) != {"action"}:
        raise no_delete_guard.UnsupportedRemoteOperation(
            "Native request must contain exactly one typed action; no SSH dispatched.")
    if not isinstance(request["action"], str) or request["action"] not in {"workspace-info", "doctor"}:
        raise no_delete_guard.UnsupportedRemoteOperation(
            "Native Xcode/Simulator workloads are unavailable: descendant Seatbelt stops cannot be reliably observed; no SSH dispatched.")
    return request


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        mac_testflight_queue.refuse_mac_test(
            args.command, shell_join(strip_command_separator(getattr(args, "remote_command", None) or getattr(args, "repo_command", None) or [])))
        mac_testflight_queue.require_queue_worker(args.command)
        if args.command == "physical-device-op":
            mac_testflight_queue.require_physical_entry(args.job, args.action, args.device, args.commit, args.selector)
    except mac_testflight_queue.QueueError as exc:
        print(str(exc), file=sys.stderr)
        return 2
    no_delete_guard.require_safe_operation(args.command)
    if args.command == "run":
        no_delete_guard.require_safe_command(shell_join(strip_command_separator(args.remote_command)))
    try:
        native_request = validated_native_request(args.request, args.bundle) if args.command == "native-op" else None
        if args.command == "finalize-proof":
            return finalize_local_apple_proof(args.run_id, session_id=args.session)
        local_config = load_local_config()
        config = resolve_remote_config(local_config=local_config)
        if args.command == "physical-device-op":
            if not config.repo_path:
                raise AppleRemoteError("A verified Mac OpenMates checkout is required")
            request = {"repo": config.repo_path, "job": args.job, "commit": args.commit, "action": args.action,
                       "device": args.device, "selector": args.selector}
            if args.action in {"install", "test", "test-without-building"}:
                options = app_store_connect_api_options(args, local_config)
                if all(options.values()):
                    request["signing"] = options
            result = subprocess.run(ssh_command(config, no_delete_guard.physical_device_command()),
                                    input=json.dumps(request), text=True, capture_output=True,
                                    timeout=90 * 60, check=False)
            for line in result.stdout.splitlines():
                if args.action == "screenshot" and line.startswith('{"screenshot_png":'):
                    encoded = json.loads(line)["screenshot_png"]
                    if len(encoded) > 24 * 1024 * 1024:
                        raise AppleRemoteError("Physical-device screenshot exceeds the transfer limit")
                    image = base64.b64decode(encoded, validate=True)
                    if not image.startswith(b"\x89PNG\r\n\x1a\n"):
                        raise AppleRemoteError("Invalid physical-device screenshot format")
                    destination = mac_testflight_queue.state_dir() / f"{args.job}-screenshot.png"
                    with os.fdopen(os.open(destination, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "wb") as screenshot:
                        screenshot.write(image)
                    print(f"physical_screenshot={destination}")
                elif args.action in {"crash-logs", "import-app-diagnostics"} and line.startswith('{"app_diagnostic_name":'):
                    report = json.loads(line)
                    name = report["app_diagnostic_name"]
                    encoded = report["app_diagnostic_data"]
                    if (not re.fullmatch(r"[a-zA-Z0-9_.-]{1,120}\.(ips|hang|spin|crash)(?:\.ca\.synced)?", name, re.I)
                            or len(encoded) > 17 * 1024 * 1024):  # 12 MB hang reports, base64-encoded
                        raise AppleRemoteError("Invalid physical-device app diagnostic")
                    destination = mac_testflight_queue.state_dir() / f"{args.job}-{name}"
                    with os.fdopen(os.open(destination, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "wb") as saved:
                        saved.write(base64.b64decode(encoded, validate=True))
                    print(f"physical_app_diagnostic={destination}")
                else:
                    print(line)
            if result.returncode == 77:
                no_delete_guard.block("Physical-device operation failed the verified repository scope")
            if result.stderr:
                print(redact_output(result.stderr, config), file=sys.stderr)
            return result.returncode
        if args.command == "render-diagnostic":
            result = subprocess.run(ssh_command(config, no_delete_guard.diagnostic_command()),
                                    capture_output=True, text=True, timeout=60, check=False)
            Path(args.output).write_text(result.stdout)
            if result.stderr:
                print(redact_output(result.stderr, config), file=sys.stderr)
            return result.returncode
        if args.command == "remotion-op":
            raw = Path(args.request).read_bytes()
            if len(raw) > 2 * 1024 * 1024:
                raise AppleRemoteError("Remotion request too large")
            request = json.loads(raw)
            if not isinstance(request, dict) or request.get("action") not in {"inspect", "source-read", "source-put", "sandbox-probe", "media-probe", "config-read", "relocation-info", "relocate-original", "supervisor-probe", "render-check", "render-report", "workspace-info", "workspace-clone", "scope-probe"}:
                raise no_delete_guard.UnsupportedRemoteOperation("Unknown typed Remotion action")
            request["_task_identity"] = no_delete_guard.task_identity()
            result = subprocess.run(ssh_command(config, no_delete_guard.remotion_command()),
                                    input=json.dumps(request), capture_output=True, text=True, timeout=240, check=False)
            if args.output:
                Path(args.output).write_text(result.stdout)
                print(f"remotion_response={args.output} exit_code={result.returncode}")
            elif result.stdout:
                print(result.stdout)
            if result.stderr:
                print(redact_output(result.stderr, config), file=sys.stderr)
            if result.returncode == 77:
                no_delete_guard.block("Typed Mac operation encountered a deletion stop; retained remote evidence: " + result.stdout[:4000])
            return result.returncode
        if args.command == "build-data-status":
            request = {"volume_uuid": args.volume_uuid} if args.volume_uuid else {}
            result = subprocess.run(ssh_command(config, no_delete_guard.build_data_status_command()),
                                    input=json.dumps(request), capture_output=True, text=True,
                                    timeout=120, check=False)
            if result.stdout:
                print(result.stdout.strip())
            if result.stderr:
                print(redact_output(result.stderr, config), file=sys.stderr)
            return result.returncode
        if args.command == "reminders-op":
            raw = Path(args.request).read_bytes()
            if len(raw) > 256 * 1024:
                raise AppleRemoteError("Reminders request too large")
            result = subprocess.run(ssh_command(config, no_delete_guard.reminders_command()),
                                    input=raw.decode("utf-8"), capture_output=True, text=True,
                                    timeout=180, check=False)
            if result.stdout:
                print(result.stdout.strip())
            if result.stderr:
                print(redact_output(result.stderr, config), file=sys.stderr)
            return result.returncode
        if args.command == "native-op":
            if not config.repo_path:
                raise AppleRemoteError("Set OPENMATES_APPLE_REPO_PATH or local repo_path for native operations")
            request = {**native_request, "repo": config.repo_path}
            result = subprocess.run(ssh_command(config, no_delete_guard.native_command()),
                                    input=json.dumps(request), capture_output=True, text=True,
                                    timeout=60, check=False)
            Path(args.output).write_text(result.stdout, encoding="utf-8")
            print(f"native_action={request['action']} native_response={args.output} exit_code={result.returncode}")
            if result.stderr:
                print(redact_output(result.stderr, config), file=sys.stderr)
            if result.returncode == 77:
                no_delete_guard.block("Typed native operation encountered a repository-scope stop; retained remote evidence: " + result.stdout[:4000])
            return result.returncode
        api_options = app_store_connect_api_options(args, local_config)
        if args.command == "init-proof-broker-recipient":
            certificate = proof_broker_recipient_certificate(config)
            proof_broker_relay_public_key(config)
            sys.stdout.write(certificate.decode("ascii"))
            return 0
        if args.command == "status":
            return print_status(config)
        if args.command == "doctor":
            return run_remote(config, apple_remote_doctor_command(config.repo_path))
        if args.command in {"patch-snapshot", "apply-patch"}:
            return reviewed_remote_patch(config, args)
        if args.command == "run":
            remote_command = strip_command_separator(args.remote_command)
            if not remote_command:
                raise AppleRemoteError("run requires a command after --")
            return run_remote(config, shell_join(remote_command), allow_destructive=args.allow_destructive)
        if args.command == "repo":
            remote_command = strip_command_separator(args.repo_command)
            if not remote_command:
                raise AppleRemoteError("repo requires a command after --")
            return run_remote(config, repo_command(config, remote_command), allow_destructive=args.allow_destructive)
        if args.command == "sync-repo":
            return run_remote(
                config,
                repo_command(config, [
                    "bash",
                    "-lc",
                    simulator_locked_command(["bash", "-lc", sync_repo_command(args.branch, args.commit or "")]),
                ]),
                allow_destructive=True,
            )
        if args.command == "build-ios":
            return run_remote(config, repo_command(config, ["bash", "-lc", build_ios_command(args.simulator)]))
        if args.command == "test-ios":
            if args.record_profile:
                return run_recorded_ios_test(
                    config,
                    simulator=args.simulator,
                    only_testing=args.only_testing,
                    profile=args.record_profile,
                    proof=args.proof,
                    expected_commit=args.expected_commit,
                    test_account_slot=args.test_account_slot,
                    github_secret_broker=args.github_secret_broker,
                )
            if args.proof:
                raise AppleRemoteError("--proof requires --record-profile")
            return run_remote(
                config,
                repo_command(config, [
                    "bash",
                    "-lc",
                    test_ios_command(
                        args.simulator,
                        args.only_testing,
                        local_test_account_env(),
                        args.expected_commit or "",
                    ),
                ]),
            )
        if args.command == "verify-ios-startup":
            return run_remote(config, repo_command(config, ["bash", "-lc", verify_ios_startup_command(args.simulator, args.duration, args.fresh_install)]))
        if args.command == "build-macos":
            return run_remote(config, repo_command(config, ["bash", "-lc", build_macos_command()]))
        if args.command == "test-macos":
            return run_remote(config, repo_command(config, ["bash", "-lc", test_macos_command(args.only_testing, args.expected_commit or "")]))
        if args.command == "verify-macos-startup":
            return run_remote(config, repo_command(config, ["bash", "-lc", verify_macos_startup_command(args.duration)]))
        if args.command == "build-watch":
            return run_remote(config, repo_command(config, ["bash", "-lc", build_watch_command(args.simulator)]))
        if args.command == "test-watch":
            return run_remote(config, repo_command(config, ["bash", "-lc", test_watch_command(args.simulator, args.only_testing)]))
        if args.command == "verify-watch-startup":
            return run_remote(config, repo_command(config, ["bash", "-lc", verify_watch_startup_command(args.simulator, args.duration, args.expected_commit or "")]))
        if args.command == "device-status":
            return run_remote(config, repo_command(config, ["bash", "-lc", device_status_command()]))
        if args.command == "install-ios-device":
            return run_remote(
                config,
                repo_command(config, [
                    "bash",
                    "-lc",
                    install_ios_device_command(
                        args.configuration,
                        args.allow_provisioning_updates,
                        args.with_associated_domains,
                        args.device_index,
                    ),
                ]),
            )
        if args.command == "release-archive-preflight":
            return run_remote(
                config,
                repo_command(config, ["bash", "-lc", release_archive_preflight_command(args.platform)]),
            )
        if args.command == "upload-testflight-ios":
            notes_options = testflight_notes_options(args)
            require_app_store_connect_api_options(api_options, "upload-testflight-ios --whats-new")
            return run_remote(
                config,
                repo_command(config, [
                    "bash",
                    "-lc",
                    upload_testflight_ios_command(
                        not args.external_capable,
                        **api_options,
                        **notes_options,
                    ),
                ]),
            )
        if args.command == "upload-testflight-macos":
            notes_options = testflight_notes_options(args)
            require_app_store_connect_api_options(api_options, "upload-testflight-macos --whats-new")
            return run_remote(
                config,
                repo_command(config, [
                    "bash",
                    "-lc",
                    upload_testflight_macos_command(
                        not args.external_capable,
                        **api_options,
                        **notes_options,
                    ),
                ]),
            )
        if args.command == "upload-testflight-watch":
            notes_options = testflight_notes_options(args)
            require_app_store_connect_api_options(api_options, "upload-testflight-watch --whats-new")
            return run_remote(
                config,
                repo_command(config, [
                    "bash",
                    "-lc",
                    upload_testflight_watch_command(
                        not args.external_capable,
                        **api_options,
                        **notes_options,
                    ),
                ]),
            )
        if args.command == "deploy-latest-testflight":
            notes_options = testflight_notes_options(args)
            require_app_store_connect_api_options(api_options, "deploy-latest-testflight --whats-new")
            if not config.repo_path:
                raise AppleRemoteError("Set OPENMATES_APPLE_REPO_PATH or local repo_path for release operations")
            request = {
                "repo": config.repo_path,
                "branch": args.branch,
                "commit": args.commit,
                "internal_only": not args.external_capable,
                "whats_new_b64": encoded_testflight_whats_new(notes_options["whats_new"]),
                "whats_new_locale": notes_options["whats_new_locale"],
                **api_options,
            }
            result = subprocess.run(ssh_command(config, no_delete_guard.release_command()),
                                    input=json.dumps(request), capture_output=True, text=True,
                                    timeout=3 * 60 * 60, check=False)
            if result.stdout:
                print(result.stdout.strip())
            if result.stderr:
                print(redact_output(result.stderr, config), file=sys.stderr)
            if result.returncode == 77:
                no_delete_guard.block("Typed release operation encountered a repository-scope stop; retained remote evidence: " + result.stdout[:4000])
            return result.returncode
        if args.command == "mac-maintenance":
            if not config.repo_path:
                raise AppleRemoteError("Set OPENMATES_APPLE_REPO_PATH or local repo_path for Mac maintenance")
            request = {"mode": "maintenance", "repo": config.repo_path, "target_free_gib": args.target_gib}
            result = subprocess.run(ssh_command(config, no_delete_guard.release_command()),
                                    input=json.dumps(request), capture_output=True, text=True,
                                    timeout=2 * 60 * 60, check=False)
            if result.stdout:
                print(result.stdout.strip())
            if result.stderr:
                print(redact_output(result.stderr, config), file=sys.stderr)
            if result.returncode == 77:
                no_delete_guard.block("Mac maintenance encountered a repository-scope stop; retained remote evidence: "
                                      + result.stdout[:4000])
            return result.returncode
        if args.command == "ensure-ios-distribution-certificate":
            return run_remote(
                config,
                repo_command(config, [
                    "bash",
                    "-lc",
                    ensure_ios_distribution_certificate_command(
                        args.create,
                        **api_options,
                    ),
                ]),
            )
        if args.command == "ensure-ios-development-certificate":
            return run_remote(
                config,
                repo_command(config, [
                    "bash",
                    "-lc",
                    ensure_ios_distribution_certificate_command(
                        args.create,
                        **api_options,
                        certificate_type="DEVELOPMENT",
                    ),
                ]),
            )
        if args.command == "ensure-apple-distribution-certificate":
            return run_remote(
                config,
                repo_command(config, [
                    "bash",
                    "-lc",
                    ensure_ios_distribution_certificate_command(
                        args.create,
                        **api_options,
                        certificate_type="DISTRIBUTION",
                    ),
                ]),
            )
        if args.command == "ensure-mac-installer-distribution-certificate":
            return run_remote(
                config,
                repo_command(config, [
                    "bash",
                    "-lc",
                    ensure_ios_distribution_certificate_command(
                        args.create,
                        **api_options,
                        certificate_type="MAC_INSTALLER_DISTRIBUTION",
                    ),
                ]),
            )
        if args.command == "revoke-apple-certificate":
            return run_remote(
                config,
                repo_command(config, [
                    "bash",
                    "-lc",
                    revoke_apple_certificate_command(
                        args.sha1,
                        **api_options,
                    ),
                ]),
            )
        if args.command == "app-store-builds":
            if args.require_changelogs:
                require_app_store_connect_api_options(api_options, "app-store-builds --require-changelogs")
            return run_remote(
                config,
                repo_command(config, [
                    "bash",
                    "-lc",
                    app_store_builds_command(
                        args.bundle_id,
                        args.limit,
                        args.require_changelogs,
                        args.whats_new_locale,
                        **api_options,
                    ),
                ]),
            )
        if args.command == "testflight-crashes":
            require_app_store_connect_api_options(api_options, "testflight-crashes")
            return run_remote(
                config,
                repo_command(config, [
                    "bash",
                    "-lc",
                    testflight_crashes_command(
                        args.bundle_id,
                        args.limit,
                        args.platform,
                        **api_options,
                    ),
                ]),
            )
        if args.command == "simctl":
            simctl_args = strip_command_separator(args.simctl_args)
            if not simctl_args:
                raise AppleRemoteError("simctl requires arguments after --")
            return run_remote(config, simctl_remote_command(simctl_args), allow_destructive=args.allow_destructive)
        if args.command == "cleanup":
            return run_remote(
                config,
                simulator_cleanup_command(args.simulator),
                allow_destructive=True,
            )
        if args.command == "xcode-cache-report":
            return run_remote(config, shell_join(["bash", "-lc", xcode_cache_report_command()]))
        if args.command == "xcode-cache-clean":
            if not args.allow_destructive:
                raise AppleRemoteError("xcode-cache-clean requires --allow-destructive")
            return run_remote(
                config,
                shell_join(["bash", "-lc", xcode_cache_clean_command(args.targets)]),
                allow_destructive=True,
            )
        raise AppleRemoteError(f"Unsupported command: {args.command}")
    except AppleRemoteError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (no_delete_guard.MacDeletionStop, no_delete_guard.UnsupportedRemoteOperation) as exc:
        print(str(exc), file=sys.stderr)
        raise SystemExit(exc.code)
