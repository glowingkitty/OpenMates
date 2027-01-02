"""Apple lanes for the isolated GitHub runner (`ci_coordinator.py submit --mode apple-core|apple-build|apple-unit|apple-ui`).

All modes run on a GitHub-hosted `macos-26` arm64 runner with Xcode 26.6 (the
version the release Mac builds with), never on the shared dev host.

  apple-core   target `all`: run the openmates-sdk (packages/openmates-rust) and
               openmates-apple-bindings tests natively on macOS, check the committed
               UniFFI bindings in apple/OpenMatesCore are fresh, build the
               OpenMatesCoreFFI xcframework (iOS, simulator, macOS) and then, as its own
               step, the Watch slices; print the sizes.
  apple-build  target `all`: compile only. `xcodebuild build-for-testing` of the OpenMates_iOS
               scheme (app, embedded Watch app, unit-test and UI-test targets), then, in the
               same job and even when that failed, `xcodebuild build` of the OpenMates_macOS
               scheme. Both keep building after an error, so one run lists the Swift errors of
               every file either build could reach. A target that imports a module which
               failed to compile is not reached.
  apple-unit   targets `all` or `OpenMatesTests[/<Class>[/<test>]]`: generate the design tokens and locales the project
               references, fetch the pinned Whistle link inputs, run the same build step as
               apple-build (a failed build lists all Swift errors and ends the job), then
               `xcodebuild test-without-building` on its products, limited to the
               OpenMatesTests unit target (XCUITest targets are never selected).
  apple-ui     targets `OpenMatesUITests/<Class>[/<test>]` (one or more, never `all`): the same
               generated inputs and build step, then exactly those XCUITests in the
               iOS simulator, serially. Ordinary lanes never talk to the dev backend (owner
               rule): a Debug build defaults to dev, so a server-talking spec (LIVE_GUEST_SEND_SPEC)
               is skipped with a reason unless CI_APPLE_BACKEND_DOMAIN names an isolated CI
               backend host (the app reads OPENMATES_SERVER_DOMAIN in Debug builds). The lane
               passes no secrets. Private Personal DevTest profiles (startup, dev voice, dev
               Watch pairing) sign in to dev with the personal account and need OWNER approval
               (an owner receipt); they are not part of ordinary CI.
               A focused run (at most
               MAX_RECORDED_UI_SPECS targets) runs from a patched copy of the built
               .xctestrun that keeps the screen recording of every test,
               passing ones too, so a UI change has its result video; larger runs keep
               only the recordings of failed tests.

Rounds (ci_coordinator.py): at most 5 Apple jobs run at once (GitHub Free's macOS limit);
the rest wait in the coordinator. With the `apple-shared-build` speedup, the first Xcode job
of one owner's round on one source is the producer: it builds (CI_APPLE_PHASE=build), the
workflow uploads the products, then it runs its own tests (CI_APPLE_PHASE=test). That
owner's other apple-unit/apple-ui jobs on the same source get the products
(CI_APPLE_PRODUCTS_IN), verified against their own source and build identity, and run only
`xcodebuild test-without-building`; anything missing or different makes them build here.

Every step records a result row through ci_rust_checks so the coordinator and
`ci_coordinator.py result` show failing excerpts without opening Actions logs.
"""

from __future__ import annotations

import base64
from contextlib import ExitStack, contextmanager
import functools
import json
import os
import re
import shutil
import subprocess
import sys
import time
import wave
from pathlib import Path

ALL = "all"
RUST_TOOLCHAIN = "1.98.1"
SIMULATOR = "iPhone 17"
IPAD_SIMULATOR = "iPad Pro 13-inch (M5)"
# Hosted simulator data migration can occupy more than three minutes before XCUITest starts.
PINNED_SIMULATOR_BOOT_TIMEOUT = 360
UNIT_TARGET = "OpenMatesTests"
UNIT_SPEC = re.compile(r"OpenMatesTests(?:/[A-Za-z_][A-Za-z0-9_]*){0,2}")
UI_SPEC = re.compile(r"OpenMatesUITests(?:/[A-Za-z_][A-Za-z0-9_]*){1,2}")
WATCH_UI_SPEC = re.compile(r"OpenMatesWatchUITests(?:/[A-Za-z_][A-Za-z0-9_]*){1,2}")
# The Watch UI tests run on a watchOS simulator through their own scheme (it builds the Watch
# app and the Watch UI test bundle); the iOS scheme never contains them.
WATCH_SCHEME = "OpenMatesWatchUITests"
WATCH_SIMULATOR = "Apple Watch Series 11 (46mm)"
MAX_UI_SPECS = 40
# Focused UI runs keep every screen recording (the result video of a UI change); a large
# run would upload hundreds of megabytes of passing-test video nobody watches.
MAX_RECORDED_UI_SPECS = 12
KEEP_RECORDINGS_STEP = "keep screen recordings of passing tests"
SIGN_MAC_STARTUP_STEP = "sign the private macOS startup test app"
LIVE_GUEST_SEND_SPEC = (
    "OpenMatesUITests/ChatFlowRealAccountUITests/"
    "testSignedOutAnonymousWelcomePromptCreatesChatAndReceivesAssistantResponse"
)
IPAD_TYPED_SEND_SPEC = (
    "OpenMatesUITests/MessageInputAudioRecordingUITests/testTypedTextEnablesSendAndAppearsOnceOnIPad"
)
# The opened notification shows its reply field only with a target in the shared Keychain group.
NOTIFICATION_PICTURE_SPEC = "OpenMatesUITests/NotificationPictureUITests"
# Everything in the opened notification has to fit above the keyboard of the smallest supported
# iPhone. XCUITest cannot switch the system's own screens to dark, so this device starts dark.
SMALL_DARK_IPHONE_SPEC = f"{NOTIFICATION_PICTURE_SPEC}/testOnTheSmallestIPhoneInDarkAppearance"
SMALL_IPHONE_NAME = "OpenMates smallest iPhone"
SMALL_IPHONE_TYPE = "com.apple.CoreSimulator.SimDeviceType.iPhone-SE-3rd-generation"
# UI tests that run on the iPad simulator: their own lane, never mixed with
# iPhone specs. The web card parity fixture lays cards out at web's 600 pt
# reference width, which only fits the iPad screen.
IPAD_UI_SPECS = (
    IPAD_TYPED_SEND_SPEC,
    "OpenMatesUITests/WebCardRendererParityUITests",
    "OpenMatesUITests/ChatFlowRealAccountUITests/testSplitViewLaunchLeavesRecentChatClosedUntilTapped",
    f"{NOTIFICATION_PICTURE_SPEC}/testOnIPad",
)


def is_ipad_ui(specs: list[str]) -> bool:
    """True when every spec is (inside) one of the iPad simulator targets."""
    return bool(specs) and all(
        isinstance(spec, str) and any(spec == target or spec.startswith(target + "/") for target in IPAD_UI_SPECS)
        for spec in specs
    )
LIVE_DEV_VOICE_SPEC = (
    "OpenMatesUITests/NativeVoiceCallControlsUITests/"
    "testSignedInWelcomeCallReachesProviderReadyAndHangsUp"
)
ISOLATED_VOICE_SPEC = (
    "OpenMatesUITests/NativeVoiceCallControlsUITests/testIsolatedSignedInCallPlaysSpokenReply"
)
LIVE_DEV_WATCH_SPEC = (
    "OpenMatesWatchUITests/WatchLiveNotificationUITests/testPairsWithNativePhoneApprovalOnDev"
)
LIVE_DEV_WATCH_PHONE_SPEC = (
    "OpenMatesUITests/WatchPairPhoneReadinessUITests/testNativeApprovalOfPairedSimulatorOnDev"
)
KEYCHAIN_SHARING_SPEC = "OpenMatesTests/KeychainSharingTests"
RECORDED_XCTESTRUN = "OpenMates_recorded.xctestrun"
# Attachment lifetimes in an .xctestrun: system attachments and, separately, the automatic
# UI-test screen capture ("On, and keep all" in a test plan).
KEEP_ALL_KEYS = ("SystemAttachmentLifetime", "UITestingScreenshotsLifetime")
STARTUP_BENCHMARK_SPECS = {
    "OpenMatesUITests/ChatFlowRealAccountUITests/testPersonalAccountColdLaunchFirstFrame",
    "OpenMatesUITests/ChatFlowRealAccountUITests/testPersonalAccountColdLaunchToInteractive",
}
MAC_STARTUP_BENCHMARK_SPECS = {
    spec.replace("OpenMatesUITests/", "OpenMatesMacUITests/", 1)
    for spec in STARTUP_BENCHMARK_SPECS
}
MAC_LAUNCH_NAVIGATION_SPEC = (
    "OpenMatesMacUITests/ChatFlowRealAccountUITests/testSplitViewLaunchLeavesRecentChatClosedUntilTapped"
)
MAC_WEB_SHELL_SPEC = (
    "OpenMatesMacUITests/WebShellMacUITests/testMacShowsTheWebAppAndTakesClicksScrollingAndKeys"
)
MAC_UI_SPECS = (
    MAC_LAUNCH_NAVIGATION_SPEC,
    "OpenMatesMacUITests/NotificationServicePackagingTests/testMacAppEmbedsNotificationService",
    MAC_WEB_SHELL_SPEC,
    # The queue adds this Mac test whenever Mac sources change (its selection config "keep"/targets).
    "OpenMatesMacUITests/SettingsMacShellParityUITests/testGuestSettingsShellOpensAndNavigatesOnMacOS",
)
REALISTIC_CHAT_OPEN_BENCHMARK = "OpenMatesUITests/RealisticChatOpenBenchUITests"
PERSONAL_CREDENTIAL_KEYS = tuple(
    f"OPENMATES_PERSONAL_TEST_ACOUNT_{suffix}" for suffix in ("EMAIL", "PASSWORD", "OTP_KEY")
)
DEV_CREDENTIAL_KEYS = tuple(
    f"OPENMATES_TEST_ACCOUNT_{suffix}" for suffix in ("EMAIL", "PASSWORD", "OTP_KEY")
)
ISOLATED_VOICE_HOST = re.compile(r"[0-9]{2,5}-[a-z0-9]{8,40}\.e2b\.app")
# The only credential readable by the candidate besides its synthetic login.
ISOLATED_VOICE_INGRESS_KEY = "OPENMATES_ISOLATED_VOICE_TRAFFIC_TOKEN"
# Release optimisation for the Apple performance benchmarks (the Release defaults).
OPTIMIZED_BENCHMARK_SETTINGS = (
    "SWIFT_OPTIMIZATION_LEVEL=-O",
    "SWIFT_COMPILATION_MODE=wholemodule",
    "GCC_OPTIMIZATION_LEVEL=s",
)
# The benchmark app samples its own main thread (NativeMainThreadSampler) and
# writes symbol-only stacks to its temporary directory: profilers and the host
# `sample` tool record nothing inside the hosted runner's virtual machine.
APP_SAMPLE_FILE_GLOBS = (
    "Library/Developer/CoreSimulator/Devices/*/data/Containers/Data/Application/*/tmp/openmates-main-samples-*.txt",
    "Library/Containers/*/Data/tmp/openmates-main-samples-*.txt",
)
APP_SAMPLE_TEMP_GLOB = "/private/var/folders/*/*/T/openmates-main-samples-*.txt"
TEST_ALLOWANCE_SECONDS = 300
# Private startup preserves all three process relaunches and their independent
# foreground, sidebar, reconciliation and quiet-process measurements.
STARTUP_TEST_ALLOWANCE_SECONDS = 600
XCODE_MODES = ("apple-build", "apple-unit", "apple-ui")
RESULT_BUNDLES = {
    "apple-build": "OpenMatesBuild.xcresult",
    "apple-unit": "OpenMatesTests.xcresult",
    "apple-ui": "OpenMatesUITests.xcresult",
}
# Compiler diagnostics of the build lane: `<path>.swift:<line>:<column>: error: <text>`.
SWIFT_ERROR = re.compile(r"^(?P<path>/\S[^:]*\.swift):(?P<line>\d+):(?P<column>\d+): error: (?P<text>.+)$")
MAX_SWIFT_ERRORS = 400
# Core test fixtures: the Rust feature (Xcode phase) and the Swift compilation condition.
BUILD_STEP = "xcodebuild build-for-testing"
MACOS_BUILD_STEP = "xcodebuild build OpenMates_macOS"
BUILD_STEPS = (BUILD_STEP, MACOS_BUILD_STEP)
TEST_SUPPORT_SETTING = "OPENMATES_CORE_TEST_SUPPORT=YES"
TEST_SUPPORT_SWIFT_FLAGS = "OTHER_SWIFT_FLAGS=$(inherited) -DOPENMATES_CORE_TEST_SUPPORT"
# --no-fail-fast: a failing test binary must not hide the results of the others.
RUST_TEST_FLAGS = ["--locked", "--no-fail-fast", "--lib", "--bins", "--tests"]

Step = tuple[str, list[str], dict, str]


def startup_benchmark_platform(specs: list[str]) -> str | None:
    """Recognize one platform's exact pair of private read-only selectors."""
    if len(specs) != len(STARTUP_BENCHMARK_SPECS) or not all(
        isinstance(spec, str) for spec in specs
    ):
        return None
    if set(specs) == STARTUP_BENCHMARK_SPECS:
        return "iOS"
    if set(specs) == MAC_STARTUP_BENCHMARK_SPECS:
        return "macOS"
    return None


def pick_simulator(devices: dict, platform: str, name: str) -> str | None:
    """UDID of the named available simulator on the newest matching runtime."""
    def version(runtime: str) -> tuple[int, ...]:
        tail = runtime.rsplit(f"{platform}-", 1)[-1]
        return tuple(int(part) for part in tail.split("-") if part.isdigit())

    candidates = [
        (version(runtime), device["udid"])
        for runtime, listed in devices.get("devices", {}).items() if f"{platform}-" in runtime
        for device in listed
        if device.get("name") == name and device.get("isAvailable", True)
    ]
    return max(candidates)[1] if candidates else None


def pick_watch_simulator(devices: dict) -> str | None:
    """UDID of the supported Watch on the newest available runtime."""
    return pick_simulator(devices, "watchOS", WATCH_SIMULATOR)


@functools.lru_cache(maxsize=1)
def watch_destination() -> str:
    """The exact Watch simulator to build and test on (by id when the runner can list them)."""
    if shutil.which("xcrun"):
        listed = subprocess.run(["xcrun", "simctl", "list", "devices", "available", "-j"],
                                capture_output=True, text=True, check=False)
        if listed.returncode == 0:
            udid = pick_watch_simulator(json.loads(listed.stdout))
            if udid:
                return f"platform=watchOS Simulator,id={udid}"
    return f"platform=watchOS Simulator,name={WATCH_SIMULATOR}"


def paired_watch_devices() -> tuple[str, str]:
    """Choose matching hosted simulators and activate their companion link."""
    inventory = json.loads(subprocess.check_output(
        ["xcrun", "simctl", "list", "devices", "available", "-j"], text=True
    ))
    pairs = json.loads(subprocess.check_output(["xcrun", "simctl", "list", "pairs", "-j"], text=True))["pairs"]
    watches = paired_device_preferences(inventory, "watchOS", "Apple Watch", WATCH_SIMULATOR)
    phones = paired_device_preferences(inventory, "iOS", "iPhone", SIMULATOR)
    existing = [
        (watches[watch], phones[phone], pair_id, phone, watch)
        for pair_id, pair in pairs.items()
        if (watch := pair["watch"]["udid"]) in watches and (phone := pair["phone"]["udid"]) in phones
    ]
    if existing:
        _, _, pair_id, phone, watch = max(existing)
        state = str(pairs[pair_id].get("state", "")).partition(",")[0].strip(" ()").lower()
        if state != "active":
            subprocess.run(["xcrun", "simctl", "pair_activate", pair_id], check=True)
        return phone, watch
    occupied = {pair[device]["udid"] for pair in pairs.values() for device in ("watch", "phone")}
    watch = max(watches.keys() - occupied, key=watches.__getitem__, default=None)
    phone = max(phones.keys() - occupied, key=phones.__getitem__, default=None)
    if not watch or not phone:
        raise ValueError("No compatible existing pair or free iPhone and Watch simulators")
    subprocess.run(["xcrun", "simctl", "pair", watch, phone], check=True)
    return phone, watch


def paired_device_preferences(inventory: dict, platform: str, prefix: str,
                              preferred: str) -> dict[str, tuple[bool, tuple[int, ...]]]:
    """Rank supported device families without excluding the runner's default pairs."""
    devices = {}
    for runtime, listed in inventory["devices"].items():
        if f"{platform}-" not in runtime:
            continue
        version = tuple(int(part) for part in runtime.rsplit(f"{platform}-", 1)[-1].split("-") if part.isdigit())
        for device in listed:
            if device.get("name", "").startswith(prefix) and device.get("isAvailable", True):
                devices[device["udid"]] = (device["name"] == preferred, version)
    return devices


def is_watch_ui(specs: list[str]) -> bool:
    """True when the first selector names the Watch UI test target (a Watch run never mixes)."""
    return bool(specs) and isinstance(specs[0], str) and specs[0].startswith("OpenMatesWatchUITests/")


def validate_specs(mode: str, specs: list[str]) -> list[str]:
    """Return the admitted selectors for the Apple mode or refuse the request."""
    if mode == "apple-core":
        if specs != [ALL]:
            raise ValueError("apple-core takes exactly one target: 'all'")
        return [ALL]
    if mode == "apple-build":
        if specs != [ALL]:
            raise ValueError("apple-build takes exactly one target: 'all'")
        return [ALL]
    if mode == "apple-unit":
        if not specs or not all(
            isinstance(spec, str) and (spec == ALL or UNIT_SPEC.fullmatch(spec))
            for spec in specs
        ):
            raise ValueError(
                "apple-unit targets must be 'all' or OpenMatesTests/<Class>[/<test>]"
            )
        if ALL in specs and len(specs) > 1:
            raise ValueError("apple-unit target 'all' cannot be combined with others")
        return list(specs)
    if mode == "apple-ui":
        if startup_benchmark_platform(specs) == "macOS" or (len(specs) == 1 and specs[0] in MAC_UI_SPECS):
            return list(specs)
        if not is_ipad_ui(specs) and any(is_ipad_ui([spec]) for spec in specs if isinstance(spec, str)):
            raise ValueError("iPad simulator tests require their own simulator lane")
        pattern = WATCH_UI_SPEC if is_watch_ui(specs) else UI_SPEC
        if (
            not specs
            or len(specs) > MAX_UI_SPECS
            or not all(isinstance(spec, str) and pattern.fullmatch(spec) for spec in specs)
        ):
            raise ValueError(
                f"apple-ui targets must be 1-{MAX_UI_SPECS} OpenMatesUITests/<Class>[/<test>] selectors "
                "or, without mixing, OpenMatesWatchUITests/<Class>[/<test>] selectors "
                "or one supported OpenMatesMacUITests selector"
            )
        return list(specs)
    raise ValueError("Unknown Apple CI mode")


def core_plan(root: Path, results: Path) -> list[Step]:
    """Ordered (name, argv, extra env, skip reason) steps for apple-core."""
    # macOS temp roots sit behind the /var -> /private/var symlink; the SDK's
    # destination checks (correctly) refuse symlinked paths, so tests get the real path.
    toolchain = {
        "RUSTUP_TOOLCHAIN": RUST_TOOLCHAIN,
        "TMPDIR": os.path.realpath(os.environ.get("RUNNER_TEMP", "/tmp")),
    }
    script = "packages/openmates-apple-bindings/build-xcframework.sh"
    framework_dir = results / "framework"
    swift_dir = results / "swift"
    return [
        (
            "openmates-sdk tests (macOS)",
            ["cargo", "test", "-p", "openmates-sdk", *RUST_TEST_FLAGS],
            toolchain,
            "",
        ),
        (
            "openmates-apple-bindings tests (macOS)",
            ["cargo", "test", "-p", "openmates-apple-bindings", "--locked", "--no-fail-fast"],
            toolchain,
            "",
        ),
        (
            "apple bindings are fresh",
            ["bash", script, "--check-bindings"],
            {},
            "",
        ),
        (
            "OpenMatesCore xcframework (iOS, simulator, macOS)",
            ["bash", script, "--framework-dir", str(framework_dir), str(swift_dir)],
            {},
            "",
        ),
        (
            "OpenMatesCore xcframework WATCH slices",
            ["bash", script, "--watch", "--framework-dir", str(framework_dir), str(swift_dir)],
            {},
            "",
        ),
        (
            "OpenMatesCore sizes",
            [
                "bash", "-c",
                f'du -sh "{framework_dir}"/*.xcframework && '
                f'find "{framework_dir}"/*.xcframework -name "*.a" -exec du -h {{}} +',
            ],
            {},
            "",
        ),
    ]


def xcode_plan(
    mode: str, results: Path, specs: list[str], *, benchmark: bool = False, xctestrun: Path | None = None,
    destination_override: str | None = None, scheme_override: str | None = None,
    batch: bool = False,
) -> list[Step]:
    """Ordered steps for the Xcode lanes: generated inputs, then the build or the selected tests.

    `xctestrun` is the built .xctestrun of verified shared build products (see
    restore_shared_products): the job then tests those products and compiles nothing.
    """
    build_only = mode == "apple-build"
    only = [] if build_only else [UNIT_TARGET] if specs == [ALL] else specs
    startup_platform = startup_benchmark_platform(specs) if benchmark and mode == "apple-ui" else None
    realistic_chat_open = mode == "apple-ui" and any(
        spec == REALISTIC_CHAT_OPEN_BENCHMARK or spec.startswith(f"{REALISTIC_CHAT_OPEN_BENCHMARK}/")
        for spec in only
    )
    mac_startup = startup_platform == "macOS"
    mac_fixture = mode == "apple-ui" and len(specs) == 1 and specs[0] in MAC_UI_SPECS
    mac_ui = mac_startup or mac_fixture
    allowance = STARTUP_TEST_ALLOWANCE_SECONDS if startup_platform else TEST_ALLOWANCE_SECONDS
    watch = mode == "apple-ui" and is_watch_ui(specs)
    scheme = scheme_override or ("OpenMates_macOS" if mac_ui else WATCH_SCHEME if watch else "OpenMates_iOS")
    destination = destination_override or (
        "platform=macOS" if mac_ui
        else watch_destination() if watch
        else f"platform=iOS Simulator,name={IPAD_SIMULATOR}" if mode == "apple-ui" and is_ipad_ui(specs)
        else f"platform=iOS Simulator,name={SIMULATOR}"
    )
    shared = [
        "-project", "apple/OpenMates.xcodeproj",
        "-scheme", scheme,
        "-destination", destination,
        "-derivedDataPath", str(results / "DerivedData"),
        "-clonedSourcePackagesDirPath", str(results / "SourcePackages"),
        "-skipPackagePluginValidation", "-skipMacroValidation",
    ]
    if destination == "platform=macOS":
        shared += ["-configuration", "Debug"]
    # The script phases (OpenMatesCore, LocalModelBridge) run cargo and read repository
    # files, which Xcode's script sandbox denies; the TestFlight build passes the same override.
    # These simulator cases must exercise the app's normal Keychain group.
    # Ad-hoc signing supplies simulator entitlements without a distribution identity.
    signed_ui = {LIVE_GUEST_SEND_SPEC, LIVE_DEV_VOICE_SPEC, ISOLATED_VOICE_SPEC,
                 LIVE_DEV_WATCH_SPEC, LIVE_DEV_WATCH_PHONE_SPEC}
    keychain_test = not signed_ui.isdisjoint(only) or any(
        spec == UNIT_TARGET or spec.split("/")[:2] in (KEYCHAIN_SHARING_SPEC.split("/"), NOTIFICATION_PICTURE_SPEC.split("/"))
        for spec in only
    )
    signing = (
        ["CODE_SIGNING_ALLOWED=YES", "CODE_SIGN_IDENTITY=-"]
        if benchmark or keychain_test
        else ["CODE_SIGNING_ALLOWED=NO", "CODE_SIGN_IDENTITY="]
    )
    settings = [*signing, "ENABLE_USER_SCRIPT_SANDBOXING=NO"]
    # The runner and its simulators are arm64. Without this the embedded Watch app is also
    # built for the x86_64 simulator, whose Rust core is a tier-3 build-std build (about
    # 14 minutes) that no test uses.
    settings += ["EXCLUDED_ARCHS=x86_64"]
    # Every lane builds the Debug app with the core's test fixtures: the OpenMatesCore phase
    # adds `--features test-support` (build-xcframework.sh refuses it outside Debug), and the
    # Swift condition of the same name compiles the fixture glue that links against it (the UI
    # fixtures seed the core's cached chat list). They are always set together; a Release build
    # with the condition fails to compile. The core and TestFlight lanes never set either.
    settings += [TEST_SUPPORT_SETTING, TEST_SUPPORT_SWIFT_FLAGS]
    if startup_platform or realistic_chat_open:
        # Timings must reflect shipped code: the Release optimizer on the Debug
        # configuration that still compiles the benchmark's timing probes.
        settings += list(OPTIMIZED_BENCHMARK_SETTINGS)
    # One build per job, for every lane. Xcode's "Continue building after errors" compiles
    # every reachable file, so a failed build lists all Swift errors instead of the first batch.
    build = [
        "xcodebuild", "build-for-testing", *shared,
        "-resultBundlePath", str(results / RESULT_BUNDLES["apple-build"]),
        "-IDEBuildingContinueBuildingAfterErrors=YES", *settings,
    ]
    steps: list[Step] = [] if xctestrun else [(BUILD_STEP, build, {}, "")]
    products = results / "DerivedData" / "Build" / "Products"
    if mac_ui or (batch and not build_only and destination == "platform=macOS"):
        steps.append((
            SIGN_MAC_STARTUP_STEP,
            [
                sys.executable, str(Path(__file__).resolve()), "sign-macos-startup",
                str(products / "Debug" / "OpenMates.app"),
            ],
            {},
            "",
        ))
    recorded = not batch and mode == "apple-ui" and len(only) <= MAX_RECORDED_UI_SPECS
    if recorded:
        steps.append((
            KEEP_RECORDINGS_STEP,
            [sys.executable, str(Path(__file__).resolve()), "keep-recordings", str(products)],
            {},
            "",
        ))
    if build_only and not batch:
        # The macOS app shares most sources but has its own platform branches; the build lane
        # compiles it too, so macOS-only errors arrive in the same round as the iOS ones.
        steps.append((
            MACOS_BUILD_STEP,
            [
                "xcodebuild", "build",
                "-project", "apple/OpenMates.xcodeproj",
                "-scheme", "OpenMates_macOS",
                "-configuration", "Debug",
                "-destination", "platform=macOS",
                "-derivedDataPath", str(results / "DerivedData"),
                "-clonedSourcePackagesDirPath", str(results / "SourcePackages"),
                "-skipPackagePluginValidation", "-skipMacroValidation",
                "-resultBundlePath", str(results / "OpenMatesMacBuild.xcresult"),
                "-IDEBuildingContinueBuildingAfterErrors=YES", *settings,
            ],
            {},
            "",
        ))
    if not build_only:
        # The tests run on the products of the build above; nothing is compiled twice.
        # A test that never returns (for example audio playback without an output device on
        # the runner) is failed after its allowance instead of stalling the lane.
        # A recorded run tests from the patched copy of the built .xctestrun; `-scheme`
        # would run Xcode's own unpatched one.
        source = (
            ["-xctestrun", str(products / RECORDED_XCTESTRUN), "-destination", destination]
            if recorded
            else ["-xctestrun", str(xctestrun), "-destination", destination]
            if xctestrun
            else shared
        )
        test = [
            "xcodebuild", "test-without-building", *source,
            "-resultBundlePath", str(results / RESULT_BUNDLES[mode]),
            "-test-timeouts-enabled", "YES",
            "-default-test-execution-time-allowance", str(allowance),
            "-maximum-test-execution-time-allowance", str(allowance),
        ]
        if mode == "apple-ui":
            # One simulator, one test at a time: UI tests share the app's on-device state.
            test += ["-parallel-testing-enabled", "NO"]
        for selector in only:
            test += ["-only-testing", selector]
        # Build settings belong to the scheme run; the patched .xctestrun carries the built ones.
        steps.append((
            f"xcodebuild test {' '.join(only)}"[:160],
            test + ([] if recorded or xctestrun else settings),
            {},
            "",
        ))
    return [
        (
            "design tokens and locales",
            [
                "bash", "-c",
                "cd frontend/packages/ui && node scripts/build-tokens.js && node scripts/build-translations.js",
            ],
            {},
            "",
        ),
        (
            "whistle link inputs",
            ["python3", "apple/WhistleBridge/prepare-build.py", "--fetch"],
            {},
            "",
        ),
        *steps,
    ]


def sign_macos_startup_app(root: Path, app: Path) -> None:
    """Apply the existing Personal Team signing recipe to the hosted Debug bundle."""
    import plistlib
    import subprocess

    # Match apple_local_macos.sh. taskgated rejects the ordinary paid-team
    # entitlements when the hosted runner ad-hoc signs without a profile.
    app_entitlements = root / "apple/OpenMates/Resources/OpenMatesMacOSPersonalTeam.entitlements"
    extension_entitlements = root / (
        "apple/OpenMatesShareExtensionMacOS/OpenMatesShareExtensionMacOSPersonalTeam.entitlements"
    )
    allowed = {
        app_entitlements: {
            "com.apple.security.files.user-selected.read-only",
            "com.apple.security.device.camera",
            "com.apple.security.device.audio-input",
        },
        extension_entitlements: {
            "com.apple.security.app-sandbox",
            "com.apple.security.network.client",
        },
    }
    for path, allowed_keys in allowed.items():
        entitlements = plistlib.loads(path.read_bytes())
        if (
            not isinstance(entitlements, dict)
            or entitlements.keys() - allowed_keys
            or any(value is not True for value in entitlements.values())
        ):
            raise ValueError("The hosted macOS ad-hoc signature requires unrestricted entitlements")

    contents = app / "Contents"
    info_path = contents / "Info.plist"
    info = plistlib.loads(info_path.read_bytes())
    if info.get("CFBundleIdentifier") != "org.openmates.app":
        raise ValueError("The hosted macOS startup build did not produce the OpenMates app")
    # An ad-hoc app uses its default Keychain access. Leaving the production
    # override in this copy makes KeychainHelper ask for a group it cannot use.
    if "OpenMatesKeychainAccessGroup" in info:
        del info["OpenMatesKeychainAccessGroup"]
        info_path.write_bytes(plistlib.dumps(info, fmt=plistlib.FMT_BINARY))

    # Signing the app fails while embedded code is unsigned (onnxruntime ships so).
    for library in sorted((contents / "Frameworks").glob("*")):
        subprocess.run(["codesign", "--force", "--sign", "-", str(library)], check=True)

    for extension in sorted((contents / "PlugIns").glob("*.appex")):
        subprocess.run(
            ["codesign", "--force", "--sign", "-", "--entitlements", str(extension_entitlements), str(extension)],
            check=True,
        )
    subprocess.run(
        ["codesign", "--force", "--sign", "-", "--entitlements", str(app_entitlements), str(app)], check=True,
    )
    subprocess.run(["codesign", "--verify", "--deep", "--strict", str(app)], check=True)


def keep_recordings(products: Path) -> int:
    """Write RECORDED_XCTESTRUN: the built .xctestrun with passing-test recordings kept.

    The .xctestrun that build-for-testing wrote deletes system attachments (screen
    recordings) of passing tests. The copy sits beside it, so its __TESTROOT__ paths stay
    valid, and the recorded test step runs it with `-xctestrun`. Returns the number of UI
    test targets changed and raises when there is no single built .xctestrun or no UI test
    target in it, so a missing video is a failed step rather than a silent gap.
    """
    import plistlib

    built = [p for p in sorted(products.glob("*.xctestrun")) if p.name != RECORDED_XCTESTRUN]
    if len(built) != 1:
        raise ValueError(f"expected one built .xctestrun under {products}, found {len(built)}")
    data = plistlib.loads(built[0].read_bytes())
    if "TestConfigurations" in data:
        targets = [t for c in data["TestConfigurations"] for t in c.get("TestTargets", [])]
    else:  # format version 1: one top-level dictionary per test target
        targets = [v for v in data.values() if isinstance(v, dict) and "TestBundlePath" in v]
    ui = [t for t in targets if t.get("IsUITestBundle")]
    if not ui:
        raise ValueError(f"no UI test target in {built[0].name}")
    for target in ui:
        # The key names, so a run shows which lifetime settings this Xcode writes.
        print(f"{target.get('BlueprintName', '?')} keys: {', '.join(sorted(target))}", flush=True)
        for key in KEEP_ALL_KEYS:
            target[key] = "keepAlways"
        target["PreferredScreenCaptureFormat"] = "screenRecording"
    (products / RECORDED_XCTESTRUN).write_bytes(plistlib.dumps(data))
    print(f"screen recordings kept for {len(ui)} UI test target(s) in {RECORDED_XCTESTRUN}", flush=True)
    return len(ui)


def swift_errors(lines: list[str], root: Path) -> list[str]:
    """Unique Swift compiler errors of a build log, repository-relative, in first-seen order."""
    prefix = f"{root}/"
    seen: dict[str, None] = {}
    for line in lines:
        match = SWIFT_ERROR.match(line.strip())
        if match:
            path = match["path"].removeprefix(prefix)
            seen.setdefault(f"{path}:{match['line']}:{match['column']}: error: {match['text']}"[:300])
    return list(seen)[:MAX_SWIFT_ERRORS]


@contextmanager
def capture_private_voice_log(command: list[str], samples: Path):
    """Boot the exact Xcode destination and retain its logs even if XCTest shuts it down."""
    destination = command[command.index("-destination") + 1]
    prefix = "platform=iOS Simulator,id="
    if not destination.startswith(prefix):
        raise ValueError("Private voice testing requires a pinned simulator")
    simulator = destination.removeprefix(prefix)
    subprocess.run(["xcrun", "simctl", "bootstatus", simulator, "-b"],
                   check=True, timeout=PINNED_SIMULATOR_BOOT_TIMEOUT)
    with capture_simulator_app_log(simulator, "voice_call", samples / "voice-call.log"):
        yield


@contextmanager
def capture_simulator_app_log(simulator: str, category: str, path: Path):
    """Keep the selected Apple unified logs inside private proof only."""
    path.parent.mkdir(parents=True, exist_ok=True)
    command = [
        "xcrun", "simctl", "spawn", simulator, "log", "stream", "--level", "info",
        "--predicate", f'subsystem == "org.openmates.app" AND eventMessage CONTAINS "[{category}]"',
    ]
    with path.open("w") as log, subprocess.Popen(
        command, stdout=log, stderr=subprocess.STDOUT
    ) as stream:
        try:
            yield
        finally:
            if stream.poll() is None:
                stream.terminate()
                try:
                    stream.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    stream.kill()


def paired_test_app(command: list[str], bundle_id: str) -> Path:
    """Read the exact app Xcode intends to test on the selected companion."""
    import plistlib

    run_file = Path(command[command.index("-xctestrun") + 1])
    products = run_file.parent.resolve()
    contents = plistlib.loads(run_file.read_bytes())
    if "TestConfigurations" in contents:
        targets = [target for config in contents["TestConfigurations"] for target in config.get("TestTargets", [])]
    else:
        targets = [target for target in contents.values() if isinstance(target, dict)]
    apps = set()
    for target in targets:
        relative = target.get("UITargetAppPath")
        if not target.get("IsUITestBundle") or not relative:
            continue
        path = Path(relative.replace("__TESTROOT__", str(products))).resolve()
        info = path / "Info.plist"
        if path.is_relative_to(products) and info.is_file():
            if plistlib.loads(info.read_bytes()).get("CFBundleIdentifier") == bundle_id:
                apps.add(path)
    if len(apps) != 1:
        raise ValueError(f"Expected exactly one paired simulator bundle for {bundle_id}")
    return apps.pop()


def run_private_apple_test(
    root: Path, command: list[str], output: Path, credentials: dict[str, str],
    *, watch_command: list[str] | None = None, capture_voice_diagnostics: bool = False,
) -> int:
    """Never stream real-account XCTest output to the public Actions log."""
    import subprocess

    credential_file = root / "apple/.openmates-live-test-account.env"
    if watch_command is not None:
        ready_file = output / "phone-ready"
        credentials = {**credentials, "OPENMATES_WATCH_PAIRED_PHONE_READY": str(ready_file)}
    if any("\n" in value or "\r" in value for value in credentials.values()):
        raise ValueError("Invalid private Apple test credential format")
    samples = output / "private-samples"
    with ExitStack() as logs:
        if capture_voice_diagnostics:
            logs.enter_context(capture_private_voice_log(command, samples))
        if watch_command is not None:
            for test_command, file in ((command, "phone-pair.log"), (watch_command, "watch-pair.log")):
                destination = test_command[test_command.index("-destination") + 1]
                simulator = destination.split(",id=", 1)[1]
                logs.enter_context(capture_simulator_app_log(simulator, "watch_pair_login", samples / file))
        with os.fdopen(os.open(credential_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as handle:
            handle.writelines(f"{key}={value}\n" for key, value in credentials.items())
        try:
            with (output / "private-xcode.log").open("w") as log:
                if watch_command is not None:
                    return run_paired_watch_tests(root, command, watch_command, output, ready_file, log)
                return subprocess.run(command, cwd=root, stdout=log, stderr=subprocess.STDOUT, check=False).returncode
        finally:
            credential_file.unlink()
            collect_app_samples(samples)


ISOLATED_VOICE_CASES = {
    "simple": "How are you today?",
    "search": "Find the official website of Berlin Zoo.",
    "coding": "Create menu dot H T M L with a blue Dinner heading.",
    "overview": "Give me an overview of my chats.",
}
ISOLATED_VOICE_SAMPLES = 3


def isolated_voice_pcm(output: Path, scenario: str = "simple") -> str:
    """Create a short spoken fixture for the authenticated simulator microphone path."""
    fixture = output / "voice-stimulus.wav"
    speed = ["-r", "255"] if scenario != "simple" else []
    subprocess.run(
        ["say", "-v", "Samantha", *speed, "--file-format=WAVE", "--data-format=LEI16@16000",
         "-o", str(fixture), ISOLATED_VOICE_CASES[scenario]], check=True, timeout=30,
    )
    with wave.open(str(fixture), "rb") as wav:
        if (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) != (16_000, 1, 2):
            raise ValueError("Isolated voice fixture requires mono 16 kHz PCM16")
        frames = wav.readframes(wav.getnframes())
    audible = [
        offset for offset in range(0, len(frames), 2)
        if abs(int.from_bytes(frames[offset:offset + 2], "little", signed=True)) >= 120
    ]
    if not audible or audible[-1] - audible[0] > 79_998:
        raise ValueError("Isolated voice fixture requires short audible speech")
    return base64.b64encode(frames[audible[0]:audible[-1] + 2]).decode("ascii")


def validate_isolated_voice_matrix(matrix: object) -> dict:
    """Allow only the four fixed cases and six distinct authorized fixture chat IDs."""
    if not isinstance(matrix, dict) or set(matrix) != {"mode", "saved_chats"} or matrix["mode"] not in ("fast", "baseline"):
        raise ValueError("Invalid isolated voice matrix")
    saved = matrix["saved_chats"]
    if not isinstance(saved, dict) or set(saved) != {"coding", "overview"}:
        raise ValueError("Invalid isolated voice Project fixtures")
    all_ids = []
    for chat_ids in saved.values():
        if (not isinstance(chat_ids, list) or len(chat_ids) != ISOLATED_VOICE_SAMPLES
                or any(not isinstance(chat_id, str) or not re.fullmatch(
                    r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", chat_id,
                ) for chat_id in chat_ids)):
            raise ValueError("Invalid isolated voice Project chat IDs")
        all_ids.extend(chat_ids)
    if len(set(all_ids)) != len(all_ids):
        raise ValueError("Isolated voice samples require distinct Project chats")
    return matrix


def parse_isolated_voice_ticket(raw: str, *, source: str, now: float) -> tuple[str, dict[str, str]]:
    """Admit a short-lived backend ticket for this exact synthetic iPhone run."""
    try:
        ticket = json.loads(raw)
        if (not isinstance(ticket, dict) or set(ticket) - {"matrix"} != {
                "source", "selector", "expires_at", "host", "email", "password", "otp_key", "traffic_token",
        } or not re.fullmatch(r"[a-f0-9]{40}", source)
                or ticket["source"] != source or ticket["selector"] != ISOLATED_VOICE_SPEC
                or type(ticket["expires_at"]) is not int or not now + 120 <= ticket["expires_at"] <= now + 7200):
            raise ValueError
        host = ticket["host"]
        if not isinstance(host, str) or not ISOLATED_VOICE_HOST.fullmatch(host):
            raise ValueError
        credentials = {
            **{name: ticket[field] for name, field in zip(DEV_CREDENTIAL_KEYS, ("email", "password", "otp_key"))},
            ISOLATED_VOICE_INGRESS_KEY: ticket["traffic_token"],
        }
        if any(not isinstance(value, str) or not re.fullmatch(r"[!-~]{1,2048}", value)
               for value in credentials.values()):
            raise ValueError
        if not re.fullmatch(r"ci-[a-z0-9-]+@example\.com", credentials[DEV_CREDENTIAL_KEYS[0]]):
            raise ValueError
        if "matrix" in ticket:
            credentials["OPENMATES_ISOLATED_VOICE_MATRIX"] = json.dumps(
                validate_isolated_voice_matrix(ticket["matrix"]), separators=(",", ":"),
            )
        return host, credentials
    except (ValueError, KeyError):
        raise ValueError("Invalid isolated voice ticket for the exact source and selector") from None


def verify_isolated_voice_playback(log: Path) -> int:
    """Enforce the per-sample ceiling against a completed non-silent audio buffer."""
    marks = re.findall(r"isolated_voice_first_non_silent_buffer_played_ms=(-?\d+)\b", log.read_text())
    if len(marks) != 1 or not 0 < int(marks[0]) <= 2_000:
        raise ValueError("The isolated voice sample must play non-silent audio within 2,000 ms")
    return int(marks[0])


def isolated_voice_matrix_timing(log: Path) -> tuple[int, int]:
    """Collect both a real rendered onset and the completed stream for a sample."""
    contents = log.read_text()
    first = re.findall(r"isolated_voice_first_non_silent_buffer_played_ms=(-?\d+)\b", contents)
    last = re.findall(r"isolated_voice_last_buffer_played_ms=(-?\d+)\b", contents)
    if len(first) != 1 or len(last) != 1 or not 0 < int(first[0]) <= int(last[0]):
        raise ValueError("Expected one complete rendered voice response")
    return int(first[0]), int(last[0])


def run_isolated_voice_matrix(
    root: Path, command: list[str], output: Path, credentials: dict[str, str], raw_matrix: str,
) -> int:
    """Use one compiled candidate with a separate private XCTest result per sample."""
    matrix = validate_isolated_voice_matrix(json.loads(raw_matrix))
    results = []
    private_output = output / "private-samples"
    private_output.mkdir(parents=True, exist_ok=True)
    (output / "private-xcode.log").write_text("See each isolated sample's private XCTest log and result bundle.\n")
    for scenario in ISOLATED_VOICE_CASES:
        fixture_output = private_output / scenario
        fixture_output.mkdir()
        pcm = isolated_voice_pcm(fixture_output, scenario)
        for index in range(ISOLATED_VOICE_SAMPLES):
            folder = fixture_output / str(index + 1)
            folder.mkdir()
            settings = {**credentials, "OPENMATES_TEST_VOICE_PCM": pcm,
                        "OPENMATES_ISOLATED_VOICE_CASE": scenario}
            if scenario in matrix["saved_chats"]:
                settings["OPENMATES_ISOLATED_VOICE_CHAT_ID"] = matrix["saved_chats"][scenario][index]
            sample_command = command.copy()
            sample_command[sample_command.index("-resultBundlePath") + 1] = str(folder / "OpenMatesUITests.xcresult")
            code = run_private_apple_test(root, sample_command, folder, settings, capture_voice_diagnostics=True)
            first = last = None
            try:
                first, last = isolated_voice_matrix_timing(folder / "private-samples/voice-call.log")
            except (OSError, ValueError):
                code = code or 1
            if matrix["mode"] == "fast" and first is not None and first > 2_000:
                code = code or 1
            results.append({"case": scenario, "sample": index + 1, "first_ms": first, "last_ms": last, "exit": code})
    (private_output / "voice-matrix.json").write_text(json.dumps({"mode": matrix["mode"], "samples": results}))
    return int(any(row["exit"] for row in results))


def run_paired_watch_tests(root: Path, phone_command: list[str], watch_command: list[str],
                           output: Path, ready_file: Path, phone_log) -> int:
    """Keep the phone approval test active while starting the Watch receiver."""
    print("Paired Watch proof: starting iPhone sign-in and sync", flush=True)
    with subprocess.Popen(phone_command, cwd=root, stdout=phone_log, stderr=subprocess.STDOUT) as phone:
        try:
            # This clock starts before XCTest launches. Hosted runners can spend
            # over a minute on launch and then another two on sign-in and sync.
            deadline = time.monotonic() + 330
            while not ready_file.is_file():
                phone_status = phone.poll()
                if phone_status is not None:
                    print(f"Paired Watch proof: iPhone exited before sync (status {phone_status})", flush=True)
                    phone_log.write("\nPhone did not reach authenticated dev sync before Watch launch.\n")
                    return 1
                if time.monotonic() >= deadline:
                    print("Paired Watch proof: timed out waiting for iPhone sync", flush=True)
                    phone_log.write("\nPhone did not reach authenticated dev sync before Watch launch.\n")
                    return 1
                time.sleep(1)
            print("Paired Watch proof: iPhone synced, starting Watch test", flush=True)
            with (output / "watch" / "private-xcode.log").open("w") as watch_log:
                watch = subprocess.run(watch_command, cwd=root, stdout=watch_log, stderr=subprocess.STDOUT,
                                       timeout=420, check=False)
            print(f"Paired Watch proof: Watch XCTest exited with status {watch.returncode}", flush=True)
            phone_status = phone.wait(timeout=150)
            print(f"Paired Watch proof: iPhone XCTest exited with status {phone_status}", flush=True)
            return phone_status or watch.returncode
        finally:
            if phone.poll() is None:
                phone.terminate()
                try:
                    phone.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    phone.kill()


def run_private_paired_apple_lane(root: Path, out: Path, results: list[dict], credentials: dict[str, str]) -> None:
    phone, watch = paired_watch_devices()
    phone_plan = xcode_plan("apple-ui", out, [LIVE_DEV_WATCH_PHONE_SPEC],
                            destination_override=f"platform=iOS Simulator,id={phone}")
    watch_out = out / "watch"
    watch_plan = xcode_plan("apple-ui", watch_out, [LIVE_DEV_WATCH_SPEC],
                            destination_override=f"platform=watchOS Simulator,id={watch}")
    for destination in (phone, watch):
        subprocess.run(["xcrun", "simctl", "bootstatus", destination, "-b"],
                       check=True, timeout=PINNED_SIMULATOR_BOOT_TIMEOUT)
    if execute(root, out, results, "apple-ui", [LIVE_DEV_WATCH_PHONE_SPEC], phone_plan[:-1], False, {}):
        return
    # The phone build already generated the shared design tokens and link inputs.
    if execute(root, out, results, "apple-ui", [LIVE_DEV_WATCH_SPEC], watch_plan[2:-1], False, {}):
        return
    for device, plan, bundle in (
        (phone, phone_plan, "org.openmates.app"), (watch, watch_plan, "org.openmates.app.watch"),
    ):
        app = paired_test_app(plan[-1][1], bundle)
        subprocess.run(["xcrun", "simctl", "install", device, str(app)], check=True, timeout=120)
    started = time.monotonic()
    code = run_private_apple_test(root, phone_plan[-1][1], out, credentials, watch_command=watch_plan[-1][1])
    results.append({
        "suite": "apple-ui:private paired simulators", "target": LIVE_DEV_WATCH_SPEC,
        "command": "xcodebuild test-without-building", "exit_code": code,
        "seconds": round(time.monotonic() - started, 1), "diagnostics": 0, "failures": [],
    })


def collect_app_samples(folder: Path, home: Path | None = None, temp_glob: str = APP_SAMPLE_TEMP_GLOB) -> None:
    """Move the benchmark app's own main-thread samples into the private evidence."""
    import glob
    import shutil

    home = home or Path.home()
    found = [Path(path) for pattern in APP_SAMPLE_FILE_GLOBS for path in glob.glob(str(home / pattern))]
    found += [Path(path) for path in glob.glob(temp_glob)]
    folder.mkdir(parents=True, exist_ok=True)
    for source in found:
        shutil.move(str(source), folder / source.name)
    (folder / "sampler.log").write_text(f"app sample files {len(found)}\n")


# Build once, test many (ci_coordinator.py): the first Xcode job of one owner's round on one
# source publishes its build products; that owner's other apple-unit/apple-ui jobs on the same
# source test them instead of compiling the same tree again. The producer runs in two phases
# (CI_APPLE_PHASE=build, then =test) so the workflow uploads the products between them.
PRODUCTS_FORMAT = 1
PRODUCTS_ARCHIVE = "products.tar"
PRODUCTS_MANIFEST = "apple-products.json"
REUSE_STEP = "reuse shared build products"
PHASE_STATE = "phase-results.json"
SHARE_MODES = ("apple-unit", "apple-ui")


def build_identity(mode: str, specs: list[str]) -> str:
    """Digest of the build command with this job's output folder blanked out.

    Two jobs share products only when they would run exactly this build: same scheme,
    destination, configuration and settings. The private benchmark never shares.
    """
    import hashlib

    marker = Path("/__results__")
    build = next(cmd for name, cmd, _, _ in xcode_plan(mode, marker, specs) if name == BUILD_STEP)
    normalized = [arg.replace(str(marker), "<results>") for arg in build]
    return hashlib.sha256(json.dumps(normalized).encode()).hexdigest()


def source_identity(root: Path) -> dict:
    import subprocess

    def git(*args: str) -> str:
        return subprocess.check_output(["git", *args], cwd=root, text=True).strip()

    return {"source_commit": git("rev-parse", "HEAD"), "tree": git("rev-parse", "HEAD^{tree}")}


def pack_shared_products(root: Path, out: Path, mode: str, specs: list[str], dest: Path) -> None:
    """Archive the built products (symlinks and modes kept) with the identity they were built for."""
    import subprocess

    dest.mkdir(parents=True, exist_ok=True)
    build_dir = out / "DerivedData" / "Build"
    subprocess.run(["tar", "-cf", str(dest / PRODUCTS_ARCHIVE), "-C", str(build_dir), "Products"], check=True)
    manifest = {"format": PRODUCTS_FORMAT, "build": build_identity(mode, specs), **source_identity(root)}
    (dest / PRODUCTS_MANIFEST).write_text(json.dumps(manifest, indent=2))
    size = (dest / PRODUCTS_ARCHIVE).stat().st_size
    print(f"shared build products: {size / 1e9:.2f} GB for {manifest['source_commit']}", flush=True)


def restore_shared_products(root: Path, out: Path, mode: str, specs: list[str], folder: Path) -> tuple[Path | None, str]:
    """Unpack verified shared products into this job's DerivedData; (built .xctestrun, note).

    Returns (None, reason) whenever the products are missing or were built for another
    source or build, so the job builds itself exactly as before; a mismatch is never used.
    """
    import subprocess

    manifest_path = folder / PRODUCTS_MANIFEST
    if not manifest_path.is_file() or not (folder / PRODUCTS_ARCHIVE).is_file():
        return None, "shared build products were not downloaded; building here"
    manifest = json.loads(manifest_path.read_text())
    expected = {"format": PRODUCTS_FORMAT, "build": build_identity(mode, specs), **source_identity(root)}
    mismatched = sorted(key for key, value in expected.items() if manifest.get(key) != value)
    if mismatched:
        return None, f"shared build products differ in {', '.join(mismatched)}; building here"
    build_dir = out / "DerivedData" / "Build"
    build_dir.mkdir(parents=True, exist_ok=True)
    subprocess.run(["tar", "-xf", str(folder / PRODUCTS_ARCHIVE), "-C", str(build_dir)], check=True)
    products = build_dir / "Products"
    built = [p for p in sorted(products.glob("*.xctestrun")) if p.name != RECORDED_XCTESTRUN]
    if len(built) != 1:
        return None, f"shared build products hold {len(built)} .xctestrun files; building here"
    return built[0], f"tests the products built for {manifest['source_commit']} by the round's first job"


SERVER_TALKING_SPECS = (LIVE_GUEST_SEND_SPEC,)
NO_CI_BACKEND_SKIP = "needs an isolated CI backend (CI_APPLE_BACKEND_DOMAIN); ordinary Apple lanes never use dev"


def split_server_specs(specs: list[str], private: bool, backend: str) -> tuple[list[str], list[str]]:
    """Specs to run and specs skipped because no isolated CI backend is configured."""
    if private or backend:
        return specs, []
    return ([s for s in specs if s not in SERVER_TALKING_SPECS],
            [s for s in specs if s in SERVER_TALKING_SPECS])


def run(root: Path, results: list[dict], mode: str, specs: list[str]) -> None:
    specs = validate_specs(mode, specs)
    benchmark = os.environ.get("CI_APPLE_PRIVATE_STARTUP") == "1"
    live_dev = os.environ.get("CI_APPLE_PRIVATE_DEV_VOICE") == "1"
    isolated_voice = os.environ.get("CI_APPLE_PRIVATE_ISOLATED_VOICE") == "1"
    paired = os.environ.get("CI_APPLE_PRIVATE_DEV_WATCH") == "1"
    personal = {key: os.environ.pop(key, "") for key in PERSONAL_CREDENTIAL_KEYS}
    dev = {key: os.environ.pop(key, "") for key in DEV_CREDENTIAL_KEYS}
    raw_ticket = os.environ.pop("OPENMATES_ISOLATED_VOICE_TICKET", "")
    if live_dev and (benchmark or paired or mode != "apple-ui" or specs != [LIVE_DEV_VOICE_SPEC]):
        raise ValueError("Private Apple dev voice requires its exact iPhone selector")
    if LIVE_DEV_VOICE_SPEC in specs and not live_dev:
        raise ValueError("The signed-in voice selector requires private dev evidence")
    backend = os.environ.get("CI_APPLE_BACKEND_DOMAIN", "")
    if isolated_voice and (benchmark or paired or live_dev or mode != "apple-ui"
                           or specs != [ISOLATED_VOICE_SPEC] or backend):
        raise ValueError("Isolated voice requires an exact iPhone selector and a source-bound backend ticket")
    if ISOLATED_VOICE_SPEC in specs and not isolated_voice:
        raise ValueError("Isolated voice requires private evidence")
    if paired and (benchmark or mode != "apple-ui" or specs != [LIVE_DEV_WATCH_SPEC]):
        raise ValueError("Private Apple dev Watch pairing requires its exact Watch selector")
    if not {LIVE_DEV_WATCH_PHONE_SPEC, LIVE_DEV_WATCH_SPEC}.isdisjoint(specs) and not paired:
        raise ValueError("Live pairing requires private paired-simulator evidence")
    credentials = personal if benchmark else dev if live_dev or paired else {}
    if isolated_voice:
        backend, credentials = parse_isolated_voice_ticket(
            raw_ticket, source=os.environ.get("CI_APPLE_ISOLATED_SOURCE", ""), now=time.time(),
        )
    del raw_ticket
    benchmark_platform = startup_benchmark_platform(specs)
    if benchmark and (mode != "apple-ui" or benchmark_platform is None):
        raise ValueError("Private Apple startup runs require both exact benchmark selectors for one platform")
    if benchmark_platform == "macOS" and not benchmark:
        raise ValueError("The macOS startup benchmark requires private evidence")
    private = benchmark or live_dev or paired or isolated_voice
    if private and not all(credentials.values()):
        raise ValueError("The private Apple lane requires repository test credentials")

    if backend:
        os.environ["TEST_RUNNER_OPENMATES_SERVER_DOMAIN"] = backend
    specs, skipped_specs = split_server_specs(specs, private, backend)
    out = root / "test-results" / mode
    out.mkdir(parents=True, exist_ok=True)
    if isolated_voice:
        credentials["OPENMATES_ISOLATED_VOICE_HOST"] = backend
        if "OPENMATES_ISOLATED_VOICE_MATRIX" not in credentials:
            credentials["OPENMATES_TEST_VOICE_PCM"] = isolated_voice_pcm(out)
    for spec in skipped_specs:
        print(f"::notice title=skipped::{spec}: {NO_CI_BACKEND_SKIP}", flush=True)
        results.append({
            "suite": f"{mode}:server-talking spec", "target": spec, "command": "skipped",
            "exit_code": 0, "seconds": 0, "skipped": NO_CI_BACKEND_SKIP, "diagnostics": 0, "failures": [],
        })
    if not specs:
        return
    os.environ["RUST_CI_RESULTS"] = str(out / "rows")
    phase = os.environ.get("CI_APPLE_PHASE", "")
    shared_in = os.environ.get("CI_APPLE_PRODUCTS_IN", "")
    shared_out = os.environ.get("CI_APPLE_PRODUCTS_OUT", "")
    if phase not in ("", "build", "test") or (phase and mode not in XCODE_MODES):
        raise ValueError("CI_APPLE_PHASE must be build or test, and only for an Xcode lane")
    if (shared_in or shared_out) and (private or mode == "apple-core" or (shared_in and mode not in SHARE_MODES)):
        raise ValueError("Shared build products are only for ordinary Xcode lanes")
    if paired:
        if phase:
            raise ValueError("Private paired simulators must build and test in one job")
        run_private_paired_apple_lane(root, out, results, credentials)
        return
    xctestrun = None
    if shared_in and phase != "test":
        started = time.monotonic()
        xctestrun, note = restore_shared_products(root, out, mode, specs, Path(shared_in))
        print(f"::notice title={REUSE_STEP}::{note}", flush=True)
        results.append({
            "suite": f"{mode}:{REUSE_STEP}", "target": specs[0], "command": REUSE_STEP,
            "exit_code": 0, "seconds": round(time.monotonic() - started, 1), "diagnostics": 0,
            "failures": [], **({} if xctestrun else {"skipped": note}),
        })
    if mode == "apple-core":
        plan = core_plan(root, out)
    else:
        destination = None
        if live_dev or isolated_voice:
            inventory = json.loads(subprocess.check_output(
                ["xcrun", "simctl", "list", "devices", "available", "-j"], text=True
            ))
            phone = pick_simulator(inventory, "iOS", SIMULATOR)
            if phone is None:
                raise ValueError(f"No supported iPhone simulator ({SIMULATOR})")
            destination = f"platform=iOS Simulator,id={phone}"
        plan = xcode_plan(mode, out, specs, benchmark=benchmark, xctestrun=xctestrun,
                          destination_override=destination)
    if phase:
        # The producer's two phases: the build (generated inputs and the build step), and
        # after the workflow uploaded the products, the rest of the same plan.
        cut = next(i for i, step in enumerate(plan) if step[0] == BUILD_STEP) + 1
        state = out / PHASE_STATE
        if phase == "build":
            stopped = execute(root, out, results, mode, specs, plan[:cut], private, credentials)
            state.write_text(json.dumps({"results": results, "stopped": stopped}))
            if not stopped and results and results[-1]["exit_code"] == 0 and shared_out:
                try:
                    pack_shared_products(root, out, mode, specs, Path(shared_out))
                except (OSError, subprocess.CalledProcessError) as exc:
                    # This job's own tests still run; the round's other jobs then build
                    # themselves because no products were published.
                    print(f"::warning title=shared build products::not published: {exc}", flush=True)
            return
        saved = json.loads(state.read_text())
        results.extend(saved["results"])
        if saved.get("error"):
            raise ValueError(saved["error"])
        if not saved["stopped"]:
            execute(root, out, results, mode, specs, plan[cut:], private, credentials)
        return
    execute(root, out, results, mode, specs, plan, private, credentials)



def batch_device_specs(device: dict, selectors: list[str]) -> list[str]:
    """Keep requested tests on their eligible destination."""
    name = device["name"]
    targets = {device.get("unit"), device.get("ui")} - {None}
    specs = []
    for spec in selectors:
        target = spec.split("/", 1)[0]
        if target not in targets:
            continue
        if name in {"iphone", "ipad"} and target == "OpenMatesUITests":
            if is_ipad_ui([spec]) != (name == "ipad"):
                continue
        specs.append(spec)
    return specs


def run_batch(
    root: Path, results: list[dict], mode: str, devices: list[dict], selectors: list[str] | None = None,
) -> None:
    """Run the connector's device list on one hosted runner using the existing Xcode plans."""
    if mode not in XCODE_MODES or not devices:
        raise ValueError("Apple batch requires a build, unit or UI lane and configured devices")
    selected = None
    if selectors is not None:
        if not isinstance(selectors, list) or not all(isinstance(spec, str) for spec in selectors):
            raise ValueError("Invalid Apple batch test selectors")
        for spec in selectors:
            if spec == UNIT_TARGET or UNIT_SPEC.fullmatch(spec):
                continue
            validate_specs("apple-ui", [spec])
            if (spec in {*SERVER_TALKING_SPECS, LIVE_DEV_VOICE_SPEC, ISOLATED_VOICE_SPEC,
                         LIVE_DEV_WATCH_SPEC, LIVE_DEV_WATCH_PHONE_SPEC} or startup_benchmark_platform([spec])
                    or spec == REALISTIC_CHAT_OPEN_BENCHMARK or spec.startswith(REALISTIC_CHAT_OPEN_BENCHMARK + "/")):
                raise ValueError(f"{spec} requires an exact Apple CI job")
        selected = {device["name"]: batch_device_specs(device, selectors) for device in devices}
        if set(selectors) != {spec for specs in selected.values() for spec in specs}:
            raise ValueError("Apple batch contains selectors without a configured destination")
    output = root / "test-results" / mode
    built = {}
    failed = set()
    prepared = False
    for device in devices:
        target = device.get("unit" if mode == "apple-unit" else "ui")
        platform_mode = mode if target else "apple-build"
        name, scheme, destination = (device[key] for key in ("name", "scheme", "destination"))
        if not re.fullmatch(r"[a-z0-9-]+", name):
            raise ValueError(f"Invalid Apple batch destination name: {name}")
        # iPhone and iPad share the same built simulator products.
        platform = destination.split(",", 1)[0]
        build_key = (scheme, platform)
        chosen = selected[name] if selected is not None else None
        if chosen is not None:
            platform_mode = mode if chosen else "apple-build"
        if build_key in failed or (platform_mode == "apple-build" and build_key in built):
            continue
        build_out = built.get(build_key, output / name)
        out = output / name
        rows = out / "rows"
        rows.mkdir(parents=True, exist_ok=True)
        os.environ["RUST_CI_RESULTS"] = str(rows)
        if platform == "platform=watchOS Simulator":
            inventory = json.loads(subprocess.check_output(
                ["xcrun", "simctl", "list", "devices", "available", "-j"], text=True
            ))
            simulator = pick_simulator(inventory, "watchOS", destination.split("name=", 1)[1])
            if not simulator:
                raise ValueError(f"Required Watch simulator unavailable: {destination}")
            destination = f"{platform},id={simulator}"
        specs = (chosen or [ALL]) if chosen is not None else [target or ALL]
        if chosen is None and mode == "apple-ui" and device.get("unit"):
            specs.append(device["unit"])
        plan = xcode_plan(platform_mode, build_out, specs, scheme_override=scheme,
                          destination_override=destination, batch=True)
        # Both generated-input steps are shared by all simulator and macOS builds.
        preparation_steps = plan[:2]
        build_step = plan[2:3]
        tests = plan[3:]
        if selected is not None and build_key not in built:
            platform_specs = list(dict.fromkeys(
                spec for sibling in devices
                if sibling["scheme"] == scheme and sibling["destination"].split(",", 1)[0] == platform
                for spec in selected[sibling["name"]]
            ))
            if platform_specs != chosen:
                # The shared build needs signing settings for tests on either simulator.
                build_step = xcode_plan(mode, build_out, platform_specs, scheme_override=scheme,
                                        destination_override=destination, batch=True)[2:3]
        if not prepared:
            if execute(root, out, results, mode, specs, preparation_steps, False, {}):
                return
            prepared = True
        if build_key not in built:
            if execute(root, out, results, mode, specs, build_step, False, {}):
                failed.add(build_key)
                continue
            if results[-1]["exit_code"]:
                failed.add(build_key)
                continue
            built[build_key] = build_out
        if tests:
            test = tests[-1][1]
            test[test.index("-resultBundlePath") + 1] = str(out / RESULT_BUNDLES[mode])
            if mode == "apple-ui" and target:
                # Ordinary hosted runs use fixture state. Explicit private runs
                # continue to own real accounts, paired Watch and performance proof.
                skips = [*SERVER_TALKING_SPECS, LIVE_DEV_VOICE_SPEC, ISOLATED_VOICE_SPEC, LIVE_DEV_WATCH_SPEC,
                         LIVE_DEV_WATCH_PHONE_SPEC, *STARTUP_BENCHMARK_SPECS, *MAC_STARTUP_BENCHMARK_SPECS]
                if name == "iphone":
                    skips.extend((*IPAD_UI_SPECS, SMALL_DARK_IPHONE_SPEC))
                test.extend(f"-skip-testing:{spec}" for spec in sorted(skips) if spec.startswith(target + "/"))
            execute(root, out, results, mode, specs, tests, False, {})
            if mode == "apple-ui" and name == "iphone" and runs_on_small_iphone(specs):
                small = output / "iphone-small"
                (small / "rows").mkdir(parents=True, exist_ok=True)
                os.environ["RUST_CI_RESULTS"] = str(small / "rows")
                execute(root, small, results, mode, [SMALL_DARK_IPHONE_SPEC],
                        small_iphone_plan(tests[-1][1], small), False, {})


def runs_on_small_iphone(specs: list[str]) -> bool:
    """True when the requested tests contain the one for the smallest iPhone."""
    return any(spec == ALL or SMALL_DARK_IPHONE_SPEC == spec or SMALL_DARK_IPHONE_SPEC.startswith(spec + "/")
               for spec in specs)


def small_iphone_plan(test: list[str], out: Path) -> list[Step]:
    """The products already built, tested once more on a small iPhone in dark appearance."""
    command, skip = [], False
    for part in test:
        if skip or part.startswith("-skip-testing:") or part.startswith("-only-testing:"):
            skip = False
        elif part == "-only-testing":
            skip = True
        else:
            command.append(part)
    command[command.index("-destination") + 1] = f"platform=iOS Simulator,name={SMALL_IPHONE_NAME}"
    command[command.index("-resultBundlePath") + 1] = str(out / RESULT_BUNDLES["apple-ui"])
    prepare = (f"id=$(xcrun simctl create '{SMALL_IPHONE_NAME}' {SMALL_IPHONE_TYPE}) && "
               'xcrun simctl bootstatus "$id" -b && xcrun simctl ui "$id" appearance dark')
    return [("start the smallest iPhone", ["bash", "-c", prepare], {}, ""),
            (f"xcodebuild test {SMALL_DARK_IPHONE_SPEC}", [*command, f"-only-testing:{SMALL_DARK_IPHONE_SPEC}"], {}, "")]


def execute(
    root: Path, out: Path, results: list[dict], mode: str, specs: list[str],
    plan: list[Step], private: bool, credentials: dict[str, str],
) -> bool:
    """Run the steps in order, appending result rows; True when a failure ended the lane."""
    import ci_rust_checks as checks

    for name, command, extra_env, skip in plan:
        if skip:
            print(f"::notice title={name}::{skip}", flush=True)
            results.append(
                {
                    "suite": f"{mode}:{name}", "target": specs[0],
                    "command": " ".join(command), "exit_code": 0, "seconds": 0,
                    "skipped": skip, "diagnostics": 0, "failures": [],
                }
            )
            continue
        if private and command[:2] == ["xcodebuild", "test-without-building"]:
            started = time.monotonic()
            capture_voice = specs in ([LIVE_DEV_VOICE_SPEC], [ISOLATED_VOICE_SPEC])
            voice_matrix = credentials.get("OPENMATES_ISOLATED_VOICE_MATRIX") if specs == [ISOLATED_VOICE_SPEC] else None
            if voice_matrix is not None:
                scope = {key: value for key, value in credentials.items() if key != "OPENMATES_ISOLATED_VOICE_MATRIX"}
                code = run_isolated_voice_matrix(root, command, out, scope, voice_matrix)
            else:
                code = run_private_apple_test(root, command, out, credentials, capture_voice_diagnostics=capture_voice)
            diagnostics = []
            if code == 0 and specs == [ISOLATED_VOICE_SPEC] and voice_matrix is None:
                try:
                    played_ms = verify_isolated_voice_playback(out / "private-samples/voice-call.log")
                except (ValueError, OSError) as exc:
                    code = 1
                    diagnostics.append(exc.strerror if isinstance(exc, OSError) else str(exc))
                else:
                    print(f"Isolated voice first non-silent buffer played by {played_ms} ms", flush=True)
            results.append({
                "suite": f"{mode}:private Apple test", "target": specs[0],
                "command": "xcodebuild test-without-building", "exit_code": code,
                "seconds": round(time.monotonic() - started, 1), "diagnostics": len(diagnostics), "failures": diagnostics,
            })
            return False
        saved = {key: os.environ.get(key) for key in extra_env}
        os.environ.update(extra_env)
        try:
            code = checks.run(name, command, blocking=True, cwd=str(root))
        finally:
            for key, value in saved.items():
                if value is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = value
        if mode == "apple-ui" and command[:2] == ["xcodebuild", "test-without-building"]:
            # Seeded runs started with --ui-test-main-thread-samples leave
            # symbol-only main-thread stacks of synthetic data; keep them.
            collect_app_samples(out / "rows" / "app-samples")
        row = checks.load_rows()[-1]
        failures = [line[:300] for line in row["excerpt"][:40]]
        if name in BUILD_STEPS and code != 0:
            log = out / "rows" / f"{checks.slug(name)}.log"
            found = swift_errors(log.read_text(errors="replace").splitlines(), root) if log.is_file() else []
            if found:
                with (out / "swift-errors.txt").open("a") as errors:
                    errors.write("\n".join(found) + "\n")
                print(f"::group::Swift errors ({len(found)})\n" + "\n".join(found) + "\n::endgroup::", flush=True)
                failures = found
        results.append(
            {
                "suite": f"{mode}:{name}", "target": specs[0],
                "command": " ".join(command), "exit_code": code,
                "seconds": row["seconds"], "diagnostics": row["diagnostics"],
                "failures": failures,
            }
        )
        if mode in XCODE_MODES and code != 0 and not (mode == "apple-build" and name == BUILD_STEP):
            return True  # the test run cannot proceed without its generated inputs or its build
    return False


def main() -> None:
    """Runner entrypoint: execute the mode and write the coordinator's ci-results.json."""
    import subprocess

    root = Path.cwd()
    mode = os.environ["CI_TEST_MODE"]
    results: list[dict] = []
    error = None
    try:
        selection = json.loads(os.environ["CI_SPECS_JSON"])
        if isinstance(selection, dict):
            if set(selection) not in ({"devices"}, {"devices", "selectors"}) or os.environ.get("CI_APPLE_PROOF_PROFILE"):
                raise ValueError("Invalid shared Apple CI device selection")
            run_batch(root, results, mode, selection["devices"], selection.get("selectors"))
        else:
            run(root, results, mode, selection)
    except (ValueError, OSError, subprocess.SubprocessError) as exc:
        error = str(exc)  # reported in the result payload, never swallowed
    if os.environ.get("CI_APPLE_PHASE") == "build":
        # The test phase writes the one result payload, including a build-phase error.
        if error:
            state = root / "test-results" / mode / PHASE_STATE
            state.parent.mkdir(parents=True, exist_ok=True)
            state.write_text(json.dumps({"results": results, "stopped": True, "error": error}))
        raise SystemExit(0)
    payload = {
        "source_commit": subprocess.check_output(
            ["git", "rev-parse", "HEAD"], cwd=root, text=True
        ).strip(),
        "run_id": os.environ["GITHUB_RUN_ID"],
        "environment": "github-isolated",
        "harness_commit": os.environ.get("CI_HARNESS_COMMIT"),
        "runtime_profile": mode,
        "case_title": "",
        "coverage_scope": "full-spec",
        "artifact_shared_dev_rejected": False,
        "proof_dimensions": None,
        "proof_profile": os.environ.get("CI_APPLE_PROOF_PROFILE", ""),
        "results": results,
        "error": error,
        "success": bool(results)
        and not error
        and all(r["exit_code"] == 0 for r in results),
    }
    (root / "test-results").mkdir(exist_ok=True)
    (root / "test-results" / "ci-results.json").write_text(json.dumps(payload, indent=2))
    raise SystemExit(0 if payload["success"] else 1)


if __name__ == "__main__":
    if sys.argv[1:2] == ["keep-recordings"]:
        keep_recordings(Path(sys.argv[2]))
    elif sys.argv[1:2] == ["sign-macos-startup"]:
        sign_macos_startup_app(Path.cwd(), Path(sys.argv[2]))
    else:
        main()
