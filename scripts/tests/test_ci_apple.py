# contract-test-file: tooling
"""Target admission and command shape for the Apple CI lanes (scripts/ci_apple.py)."""

from pathlib import Path
import plistlib

import pytest

from scripts import ci_apple


def test_apple_batch_selects_only_requested_tests_on_their_destination():
    phone_ui = "OpenMatesUITests/LandingOnboardingParityUITests"
    ipad_ui = next(iter(ci_apple.IPAD_UI_SPECS))
    unit = "OpenMatesTests/WebInterfaceShellTests"
    watch_ui = "OpenMatesWatchUITests/WatchNavigationUITests"
    selectors = [phone_ui, ipad_ui, unit, watch_ui]
    assert ci_apple.batch_device_specs(
        {"name": "iphone", "ui": "OpenMatesUITests", "unit": "OpenMatesTests"}, selectors,
    ) == [phone_ui, unit]
    assert ci_apple.batch_device_specs(
        {"name": "ipad", "ui": "OpenMatesUITests"}, selectors,
    ) == [ipad_ui]
    assert ci_apple.batch_device_specs(
        {"name": "watch", "ui": "OpenMatesWatchUITests"}, selectors,
    ) == [watch_ui]


def test_the_smallest_iphone_reuses_the_products_for_its_one_test(tmp_path):
    spec = ci_apple.SMALL_DARK_IPHONE_SPEC
    assert ci_apple.runs_on_small_iphone([spec])
    assert ci_apple.runs_on_small_iphone([ci_apple.NOTIFICATION_PICTURE_SPEC])
    assert not ci_apple.runs_on_small_iphone(["OpenMatesUITests/NotificationPicture", "OpenMatesTests"])
    test = ["xcodebuild", "test-without-building", "-destination", "platform=iOS Simulator,name=iPhone 17",
            "-resultBundlePath", "old", "-only-testing", "OpenMatesUITests/A", "-only-testing:OpenMatesUITests/B",
            "CODE_SIGN_IDENTITY=-", "-skip-testing:" + spec]
    prepare, run = ci_apple.small_iphone_plan(test, tmp_path)
    assert "appearance dark" in prepare[1][-1]
    assert run[1] == ["xcodebuild", "test-without-building", "-destination",
                      f"platform=iOS Simulator,name={ci_apple.SMALL_IPHONE_NAME}", "-resultBundlePath",
                      str(tmp_path / "OpenMatesUITests.xcresult"), "CODE_SIGN_IDENTITY=-", "-only-testing:" + spec]
    assert ci_apple.is_ipad_ui([f"{ci_apple.NOTIFICATION_PICTURE_SPEC}/testOnIPad"])


def test_apple_batch_rejects_unconfigured_destinations_and_private_evidence(tmp_path):
    devices = [{"name": "iphone", "ui": "OpenMatesUITests"}]
    with pytest.raises(ValueError, match="without a configured destination"):
        ci_apple.run_batch(tmp_path, [], "apple-ui", devices, ["OpenMatesWatchUITests/WatchNavigationUITests"])
    with pytest.raises(ValueError, match="requires an exact Apple CI job"):
        ci_apple.run_batch(tmp_path, [], "apple-ui", devices, [ci_apple.LIVE_DEV_VOICE_SPEC])


def test_apple_ui_admits_only_explicit_ui_test_selectors():
    specs = ["OpenMatesUITests/LandingOnboardingParityUITests", "OpenMatesUITests/A/testB"]
    assert ci_apple.validate_specs("apple-ui", specs) == specs
    for refused in (
        [],
        ["all"],
        ["OpenMatesUITests"],
        ["OpenMatesTests/SomeUnitTests"],
        ["OpenMatesUITests/A/testB/extra"],
        ["OpenMatesUITests/A; rm -rf /"],
        ["OpenMatesUITests/A"] * (ci_apple.MAX_UI_SPECS + 1),
    ):
        with pytest.raises(ValueError):
            ci_apple.validate_specs("apple-ui", refused)


def test_apple_unit_never_admits_ui_test_selectors():
    assert ci_apple.validate_specs("apple-unit", ["all"]) == ["all"]
    with pytest.raises(ValueError):
        ci_apple.validate_specs("apple-unit", ["OpenMatesUITests/A"])


def test_notification_service_packaging_selector_runs_on_macos():
    selector = "OpenMatesMacUITests/NotificationServicePackagingTests/testMacAppEmbedsNotificationService"
    specs = [selector]
    assert ci_apple.validate_specs("apple-ui", specs) == specs
    with pytest.raises(ValueError):
        ci_apple.validate_specs("apple-ui", [selector, "OpenMatesUITests/A"])

    plan = ci_apple.xcode_plan("apple-ui", Path("/out"), specs)
    build = next(command for label, command, _, _ in plan if label == ci_apple.BUILD_STEP)
    test = plan[-1][1]
    assert build[build.index("-scheme") + 1] == "OpenMates_macOS"
    assert test[test.index("-destination") + 1] == "platform=macOS"
    assert test[test.index("-only-testing") + 1] == selector


def test_ipad_typed_send_selector_uses_ipad_for_build_and_test():
    specs = [ci_apple.IPAD_TYPED_SEND_SPEC]
    plan = ci_apple.xcode_plan("apple-ui", Path("/out"), specs)
    build = next(command for label, command, _, _ in plan if label == ci_apple.BUILD_STEP)
    test = plan[-1][1]
    for command in (build, test):
        assert command[command.index("-destination") + 1] == f"platform=iOS Simulator,name={ci_apple.IPAD_SIMULATOR}"
    assert test[test.index("-only-testing") + 1] == ci_apple.IPAD_TYPED_SEND_SPEC
    with pytest.raises(ValueError, match="require their own simulator lane"):
        ci_apple.validate_specs("apple-ui", [*specs, "OpenMatesUITests/A"])


def test_web_card_parity_runs_on_ipad_in_its_own_lane():
    specs = ["OpenMatesUITests/WebCardRendererParityUITests"]
    test = ci_apple.xcode_plan("apple-ui", Path("/out"), specs)[-1][1]
    assert test[test.index("-destination") + 1] == f"platform=iOS Simulator,name={ci_apple.IPAD_SIMULATOR}"
    assert ci_apple.validate_specs("apple-ui", [specs[0] + "/testTapOnWebFolderCardOpensFile"])
    with pytest.raises(ValueError, match="require their own simulator lane"):
        ci_apple.validate_specs("apple-ui", [*specs, "OpenMatesUITests/A"])
    iphone = ci_apple.xcode_plan("apple-ui", Path("/out"), ["OpenMatesUITests/A"])[-1][1]
    assert iphone[iphone.index("-destination") + 1] == f"platform=iOS Simulator,name={ci_apple.SIMULATOR}"


def test_apple_ui_plan_runs_exactly_the_selected_tests_serially():
    specs = ["OpenMatesUITests/A", "OpenMatesUITests/B/testC"]
    plan = ci_apple.xcode_plan("apple-ui", Path("/out"), specs)
    command = plan[-1][1]
    selected = [command[i + 1] for i, arg in enumerate(command) if arg == "-only-testing"]
    assert selected == specs
    assert command[command.index("-parallel-testing-enabled") + 1] == "NO"
    assert "/out/OpenMatesUITests.xcresult" in command
    # The UI fixtures seed the core: Rust feature and Swift condition come together in the build.
    build = next(step[1] for step in plan if step[0] == ci_apple.BUILD_STEP)
    assert "OPENMATES_CORE_TEST_SUPPORT=YES" in build
    assert "OTHER_SWIFT_FLAGS=$(inherited) -DOPENMATES_CORE_TEST_SUPPORT" in build


def test_keychain_cases_share_signed_simulator_products_only_with_each_other():
    guest = [ci_apple.LIVE_GUEST_SEND_SPEC]
    voice = [ci_apple.LIVE_DEV_VOICE_SPEC]
    keychain = [f"{ci_apple.KEYCHAIN_SHARING_SPEC}/testSyntheticItemIsReadableThroughExplicitSharedGroupAndHelper"]
    for mode, specs in (
        ("apple-ui", guest), ("apple-ui", voice), ("apple-unit", keychain),
        ("apple-ui", [ci_apple.NOTIFICATION_PICTURE_SPEC]),
        ("apple-ui", [f"{ci_apple.NOTIFICATION_PICTURE_SPEC}/testAPictureWithANumber"]),
        ("apple-unit", ["all"]), ("apple-unit", [ci_apple.UNIT_TARGET]),
        ("apple-ui", ["OpenMatesUITests", ci_apple.UNIT_TARGET]),
    ):
        plan = ci_apple.xcode_plan(mode, Path("/out"), specs)
        build = next(cmd for name, cmd, _, _ in plan if name == ci_apple.BUILD_STEP)
        assert "CODE_SIGNING_ALLOWED=YES" in build
        assert "CODE_SIGN_IDENTITY=-" in build
    signed_build = ci_apple.build_identity("apple-ui", guest)
    assert signed_build == ci_apple.build_identity("apple-unit", keychain)
    assert signed_build == ci_apple.build_identity("apple-unit", [ci_apple.KEYCHAIN_SHARING_SPEC])
    assert signed_build == ci_apple.build_identity("apple-unit", ["all"])
    assert signed_build != ci_apple.build_identity("apple-ui", ["OpenMatesUITests/A"])


def test_focused_ui_runs_keep_passing_recordings_before_the_tests():
    plan = ci_apple.xcode_plan("apple-ui", Path("/out"), ["OpenMatesUITests/A"])
    names = [step[0] for step in plan]
    keep = names.index(ci_apple.KEEP_RECORDINGS_STEP)
    assert names.index(ci_apple.BUILD_STEP) < keep < len(names) - 1
    assert plan[keep][1][-2:] == ["keep-recordings", "/out/DerivedData/Build/Products"]
    large = ["OpenMatesUITests/A"] * (ci_apple.MAX_RECORDED_UI_SPECS + 1)
    assert ci_apple.KEEP_RECORDINGS_STEP not in [s[0] for s in ci_apple.xcode_plan("apple-ui", Path("/out"), large)]
    unit = [s[0] for s in ci_apple.xcode_plan("apple-unit", Path("/out"), ["all"])]
    assert ci_apple.KEEP_RECORDINGS_STEP not in unit


def test_keep_recordings_writes_a_patched_copy_for_ui_targets_only(tmp_path):
    import plistlib

    run = {
        "TestConfigurations": [{"TestTargets": [
            {"BlueprintName": "OpenMatesUITests", "IsUITestBundle": True, "SystemAttachmentLifetime": "deleteOnSuccess"},
            {"BlueprintName": "OpenMatesTests", "SystemAttachmentLifetime": "deleteOnSuccess"},
        ]}],
        "__xctestrun_metadata__": {"FormatVersion": 2},
    }
    built = tmp_path / "OpenMates_iOS_iphonesimulator26.0-arm64.xctestrun"
    built.write_bytes(plistlib.dumps(run))
    assert ci_apple.keep_recordings(tmp_path) == 1
    assert plistlib.loads(built.read_bytes()) == run  # Xcode's own file is untouched
    copy = plistlib.loads((tmp_path / ci_apple.RECORDED_XCTESTRUN).read_bytes())
    ui, unit = copy["TestConfigurations"][0]["TestTargets"]
    for key in ci_apple.KEEP_ALL_KEYS:
        assert ui[key] == "keepAlways"
    assert ui["PreferredScreenCaptureFormat"] == "screenRecording"
    assert unit["SystemAttachmentLifetime"] == "deleteOnSuccess"
    assert ci_apple.keep_recordings(tmp_path) == 1  # a rerun ignores its own copy
    with pytest.raises(ValueError):
        ci_apple.keep_recordings(tmp_path / "empty")


def test_recorded_runs_test_from_the_patched_xctestrun():
    command = ci_apple.xcode_plan("apple-ui", Path("/out"), ["OpenMatesUITests/A"])[-1][1]
    assert command[command.index("-xctestrun") + 1] == f"/out/DerivedData/Build/Products/{ci_apple.RECORDED_XCTESTRUN}"
    assert "-scheme" not in command and "-project" not in command
    assert command[command.index("-destination") + 1] == f"platform=iOS Simulator,name={ci_apple.SIMULATOR}"
    large = ["OpenMatesUITests/A"] * (ci_apple.MAX_RECORDED_UI_SPECS + 1)
    unrecorded = ci_apple.xcode_plan("apple-ui", Path("/out"), large)[-1][1]
    assert "-xctestrun" not in unrecorded and "-scheme" in unrecorded


def test_apple_unit_plan_selects_only_the_unit_target():
    command = ci_apple.xcode_plan("apple-unit", Path("/out"), ["all"])[-1][1]
    selected = [command[i + 1] for i, arg in enumerate(command) if arg == "-only-testing"]
    assert selected == ["OpenMatesTests"]
    assert "-parallel-testing-enabled" not in command
    assert "/out/OpenMatesTests.xcresult" in command
    assert "ENABLE_USER_SCRIPT_SANDBOXING=NO" in command
    assert "OPENMATES_CORE_TEST_SUPPORT=YES" in command
    assert "OTHER_SWIFT_FLAGS=$(inherited) -DOPENMATES_CORE_TEST_SUPPORT" in command
    assert command[command.index("-test-timeouts-enabled") + 1] == "YES"
    assert command[command.index("-maximum-test-execution-time-allowance") + 1] == "300"


def test_apple_core_plan_builds_core_and_the_watch_as_its_own_late_step():
    plan = ci_apple.core_plan(Path("/src"), Path("/out"))
    names = [name for name, *_ in plan]
    commands = {name: " ".join(cmd) for name, cmd, *_ in plan}
    joined = " ".join(commands.values())
    assert "PairOpaque" not in joined and "swift test" not in joined
    assert commands["openmates-apple-bindings tests (macOS)"].endswith("-p openmates-apple-bindings --locked --no-fail-fast")
    assert "--check-bindings" in commands["apple bindings are fresh"]
    watch = [n for n in names if "WATCH" in n]
    assert len(watch) == 1 and "--watch" in commands[watch[0]]
    assert names.index(watch[0]) > names.index("OpenMatesCore xcframework (iOS, simulator, macOS)")
    assert "--watch" not in commands["OpenMatesCore xcframework (iOS, simulator, macOS)"]
    assert all(not skip for *_, skip in plan)


def test_the_core_lane_never_builds_test_fixtures():
    joined = " ".join(" ".join(cmd) for _, cmd, *_ in ci_apple.core_plan(Path("/src"), Path("/out")))
    assert "test-support" not in joined and "OPENMATES_CORE_TEST_SUPPORT" not in joined


def test_apple_build_plan_compiles_all_targets_and_keeps_going():
    assert ci_apple.validate_specs("apple-build", ["all"]) == ["all"]
    with pytest.raises(ValueError):
        ci_apple.validate_specs("apple-build", ["OpenMatesTests/A"])
    plan = ci_apple.xcode_plan("apple-build", Path("/out"), ["all"])
    name, command, *_ = plan[-2]
    assert name == "xcodebuild build-for-testing"
    assert command[:2] == ["xcodebuild", "build-for-testing"]
    assert "-IDEBuildingContinueBuildingAfterErrors=YES" in command
    assert "-only-testing" not in command and "-test-timeouts-enabled" not in command
    assert "/out/OpenMatesBuild.xcresult" in command
    # Same build inputs as the test lanes, so a green build means the test lanes compile.
    assert "OPENMATES_CORE_TEST_SUPPORT=YES" in command
    assert "OTHER_SWIFT_FLAGS=$(inherited) -DOPENMATES_CORE_TEST_SUPPORT" in command
    # The arm64 runner never builds the x86_64 Watch simulator core (tier-3, about 14 minutes).
    assert "EXCLUDED_ARCHS=x86_64" in command
    # The same job also compiles the macOS app, keeping going after errors as well.
    mac_name, mac, *_ = plan[-1]
    assert mac_name == ci_apple.MACOS_BUILD_STEP
    assert mac[:2] == ["xcodebuild", "build"]
    assert mac[mac.index("-scheme") + 1] == "OpenMates_macOS"
    assert mac[mac.index("-destination") + 1] == "platform=macOS"
    assert "-IDEBuildingContinueBuildingAfterErrors=YES" in mac
    assert "OPENMATES_CORE_TEST_SUPPORT=YES" in mac


@pytest.mark.parametrize(
    "mode,specs", [("apple-unit", ["all"]), ("apple-ui", ["OpenMatesUITests/A"])]
)
def test_test_lanes_build_once_then_test_on_those_products(mode, specs):
    build_only = ci_apple.xcode_plan("apple-build", Path("/out"), ["all"])[-2]
    plan = [s for s in ci_apple.xcode_plan(mode, Path("/out"), specs) if s[0] != ci_apple.KEEP_RECORDINGS_STEP]
    build, test = plan[-2], plan[-1]
    # Test lanes use the same compiler inputs, with signing when the tests need entitlements.
    assert build[0] == build_only[0]
    signing_prefixes = ("CODE_SIGNING_ALLOWED=", "CODE_SIGN_IDENTITY=")
    assert [arg for arg in build[1] if not arg.startswith(signing_prefixes)] == [
        arg for arg in build_only[1] if not arg.startswith(signing_prefixes)
    ]
    assert test[1][:2] == ["xcodebuild", "test-without-building"]
    assert "-IDEBuildingContinueBuildingAfterErrors=YES" not in test[1]
    derived = build[1][build[1].index("-derivedDataPath") + 1]
    if "-xctestrun" in test[1]:  # a recorded run uses the products' patched .xctestrun
        assert test[1][test[1].index("-xctestrun") + 1].startswith(f"{derived}/Build/Products/")
    else:
        assert test[1][test[1].index("-derivedDataPath") + 1] == derived
    assert sum(1 for _, command, *_ in plan if command[:2] == ["xcodebuild", "build-for-testing"]) == 1


def test_only_private_startup_uses_the_multi_relaunch_allowance():
    plans = [
        (ci_apple.STARTUP_BENCHMARK_SPECS, True, "600"),
        (ci_apple.MAC_STARTUP_BENCHMARK_SPECS, True, "600"),
        (ci_apple.STARTUP_BENCHMARK_SPECS, False, "300"),
        ({"OpenMatesUITests/A"}, False, "300"),
    ]
    for specs, private, allowance in plans:
        command = ci_apple.xcode_plan("apple-ui", Path("/out"), sorted(specs), benchmark=private)[-1][1]
        for flag in ("default", "maximum"):
            option = f"-{flag}-test-execution-time-allowance"
            assert command[command.index(option) + 1] == allowance


def test_private_mac_startup_uses_hosted_macos_and_preserves_recordings():
    specs = sorted(ci_apple.MAC_STARTUP_BENCHMARK_SPECS)
    assert ci_apple.validate_specs("apple-ui", specs) == specs
    plan = ci_apple.xcode_plan("apple-ui", Path("/out"), specs, benchmark=True)
    build = next(command for name, command, *_ in plan if name == ci_apple.BUILD_STEP)
    assert build[build.index("-scheme") + 1] == "OpenMates_macOS"
    assert build[build.index("-destination") + 1] == "platform=macOS"
    assert "CODE_SIGNING_ALLOWED=YES" in build
    assert build[build.index("-configuration") + 1] == "Debug"
    names = [name for name, *_ in plan]
    signing = names.index(ci_apple.SIGN_MAC_STARTUP_STEP)
    assert names.index(ci_apple.BUILD_STEP) < signing < names.index(ci_apple.KEEP_RECORDINGS_STEP)
    assert plan[signing][1][-2:] == [
        "sign-macos-startup", "/out/DerivedData/Build/Products/Debug/OpenMates.app",
    ]
    ios = ci_apple.xcode_plan("apple-ui", Path("/out"), sorted(ci_apple.STARTUP_BENCHMARK_SPECS), benchmark=True)
    release_build = ci_apple.xcode_plan("apple-build", Path("/out"), ["all"])
    assert all(name != ci_apple.SIGN_MAC_STARTUP_STEP for name, *_ in ios + release_build)
    test = plan[-1][1]
    assert test[test.index("-destination") + 1] == "platform=macOS"
    assert {test[index + 1] for index, field in enumerate(test) if field == "-only-testing"} == set(specs)


def test_private_mac_signing_replaces_profile_bound_app_signature(tmp_path, monkeypatch):
    import plistlib
    import subprocess

    root = Path(__file__).resolve().parents[2]
    app = tmp_path / "OpenMates.app"
    contents = app / "Contents"
    extension = contents / "PlugIns" / "Share.appex"
    extension.mkdir(parents=True)
    framework = contents / "Frameworks" / "onnxruntime.framework"
    framework.mkdir(parents=True)
    plist = contents / "Info.plist"
    plist.write_bytes(plistlib.dumps({
        "CFBundleIdentifier": "org.openmates.app",
        "OpenMatesKeychainAccessGroup": "TEAM.example.keychain",
    }))
    calls = []
    monkeypatch.setattr(subprocess, "run", lambda arguments, *, check: calls.append((arguments, check)))

    ci_apple.sign_macos_startup_app(root, app)

    assert plistlib.loads(plist.read_bytes()) == {"CFBundleIdentifier": "org.openmates.app"}
    assert [Path(arguments[-1]) for arguments, _ in calls] == [framework, extension, app, app]
    assert calls[0] == (["codesign", "--force", "--sign", "-", str(framework)], True)
    for arguments, check in calls[1:3]:
        assert check and arguments[:5] == ["codesign", "--force", "--sign", "-", "--entitlements"]
        entitlements = plistlib.loads(Path(arguments[5]).read_bytes())
        assert "com.apple.security.application-groups" not in entitlements
        assert "keychain-access-groups" not in entitlements
        assert "com.apple.developer.associated-domains" not in entitlements
    assert calls[-1] == (["codesign", "--verify", "--deep", "--strict", str(app)], True)


@pytest.mark.parametrize("restricted", [
    "keychain-access-groups",
    "com.apple.security.application-groups",
    "com.apple.developer.associated-domains",
])
def test_private_mac_signing_rejects_entitlements_from_a_profile_bound_build(tmp_path, restricted):
    import plistlib

    app_entitlements = tmp_path / "apple/OpenMates/Resources/OpenMatesMacOSPersonalTeam.entitlements"
    app_entitlements.parent.mkdir(parents=True)
    app_entitlements.write_bytes(plistlib.dumps({restricted: ["TEAM.example.group"]}))

    # Fail before any codesign call or mutation of the built app. The hosted
    # app was rejected by taskgated when ad-hoc signed with its normal settings.
    with pytest.raises(ValueError, match="requires unrestricted entitlements"):
        ci_apple.sign_macos_startup_app(tmp_path, tmp_path / "OpenMates.app")


def test_mac_startup_rejects_unencrypted_execution_and_mixed_platforms(monkeypatch, tmp_path):
    monkeypatch.delenv("CI_APPLE_PRIVATE_STARTUP", raising=False)
    specs = sorted(ci_apple.MAC_STARTUP_BENCHMARK_SPECS)
    with pytest.raises(ValueError, match="requires private evidence"):
        ci_apple.run(tmp_path, [], "apple-ui", specs)
    for refused in (specs[:1], [specs[0], sorted(ci_apple.STARTUP_BENCHMARK_SPECS)[1]]):
        with pytest.raises(ValueError, match="apple-ui targets"):
            ci_apple.validate_specs("apple-ui", refused)


def test_private_dev_voice_scrubs_test_account_before_running_the_build(monkeypatch, tmp_path):
    observed = {}

    def execute(_root, _out, _results, _mode, _specs, _plan, private, credentials):
        assert private
        assert all(key not in ci_apple.os.environ for key in (*ci_apple.DEV_CREDENTIAL_KEYS, *ci_apple.PERSONAL_CREDENTIAL_KEYS))
        assert all("platform=iOS Simulator,id=PHONE" in argv for _, argv, _, _ in _plan if argv[0] == "xcodebuild")
        observed.update(credentials)
        return False

    monkeypatch.setenv("CI_APPLE_PRIVATE_DEV_VOICE", "1")
    for key in (*ci_apple.DEV_CREDENTIAL_KEYS, *ci_apple.PERSONAL_CREDENTIAL_KEYS):
        monkeypatch.setenv(key, key)
    devices = {"devices": {
        "com.apple.CoreSimulator.SimRuntime.iOS-26-2": [{"name": ci_apple.SIMULATOR, "udid": "OLDER-PHONE"}],
        "com.apple.CoreSimulator.SimRuntime.iOS-26-6": [{"name": ci_apple.SIMULATOR, "udid": "PHONE"}],
    }}
    monkeypatch.setattr(ci_apple.subprocess, "check_output", lambda *_, **__: ci_apple.json.dumps(devices))
    monkeypatch.setattr(ci_apple, "execute", execute)
    ci_apple.run(tmp_path, [], "apple-ui", [ci_apple.LIVE_DEV_VOICE_SPEC])
    assert observed == {key: key for key in ci_apple.DEV_CREDENTIAL_KEYS}


def test_private_voice_logs_go_only_into_encrypted_evidence(monkeypatch, tmp_path):
    from contextlib import contextmanager
    from types import SimpleNamespace

    (tmp_path / "apple").mkdir()
    credential_file = tmp_path / "apple/.openmates-live-test-account.env"
    commands = []

    def run(command, **_):
        commands.append(command)
        if command[0] == "xcodebuild":
            assert credential_file.is_file()
        else:
            assert not credential_file.exists()
        return ci_apple.subprocess.CompletedProcess(command, 0)

    @contextmanager
    def stream(command, *, stdout, **_):
        assert not credential_file.exists()
        commands.append(command)
        stdout.write("native_call_notice_entered\n")
        yield SimpleNamespace(poll=lambda: None, terminate=lambda: commands.append("terminate"),
                              wait=lambda timeout: commands.append("wait"))

    monkeypatch.setattr(ci_apple.subprocess, "run", run)
    monkeypatch.setattr(ci_apple.subprocess, "Popen", stream)
    monkeypatch.setattr(ci_apple, "collect_app_samples", lambda folder: folder.mkdir(exist_ok=True))
    code = ci_apple.run_private_apple_test(
        tmp_path, ["xcodebuild", "test-without-building", "-destination", "platform=iOS Simulator,id=PHONE"], tmp_path, {},
        capture_voice_diagnostics=True,
    )
    assert code == 0
    assert commands[0] == ["xcrun", "simctl", "bootstatus", "PHONE", "-b"]
    assert commands[1][:-1] == [
        "xcrun", "simctl", "spawn", "PHONE", "log", "stream", "--level", "info", "--predicate",
    ]
    assert "[voice_call]" in commands[1][-1]
    assert commands[-2:] == ["terminate", "wait"]
    assert (tmp_path / "private-samples/voice-call.log").read_text() == "native_call_notice_entered\n"


@pytest.mark.parametrize("marks,expected", [
    (["1275"], 1275), (["2000"], 2000), (["2001"], None), ([], None), (["871", "1210"], None),
])
def test_isolated_voice_requires_one_played_buffer_below_the_ceiling(tmp_path, marks, expected):
    log = tmp_path / "voice-call.log"
    log.write_text("".join(f"isolated_voice_first_non_silent_buffer_played_ms={mark}\n" for mark in marks))
    if expected is None:
        with pytest.raises(ValueError, match="within 2,000 ms"):
            ci_apple.verify_isolated_voice_playback(log)
    else:
        assert ci_apple.verify_isolated_voice_playback(log) == expected


@pytest.mark.parametrize("mode,exit_code", [("fast", 1), ("baseline", 0)])
def test_isolated_voice_matrix_keeps_all_twelve_samples_and_their_private_scope(
    monkeypatch, tmp_path, mode, exit_code,
):
    coding = [f"00000000-0000-4000-8000-{index:012d}" for index in range(1, 4)]
    overview = [f"00000000-0000-4000-8000-{index:012d}" for index in range(4, 7)]
    matrix = {"mode": mode, "saved_chats": {"coding": coding, "overview": overview}}
    with pytest.raises(ValueError, match="distinct"):
        ci_apple.validate_isolated_voice_matrix({"mode": mode, "saved_chats": {"coding": coding, "overview": coding}})
    monkeypatch.setattr(ci_apple, "isolated_voice_pcm", lambda _, scenario: scenario + "-pcm")
    seen = []

    def run_sample(_root, command, folder, settings, *, capture_voice_diagnostics):
        assert capture_voice_diagnostics
        assert command[command.index("-resultBundlePath") + 1] == str(folder / "OpenMatesUITests.xcresult")
        name = settings["OPENMATES_ISOLATED_VOICE_CASE"]
        assert settings["OPENMATES_TEST_VOICE_PCM"] == name + "-pcm"
        index = int(folder.name)
        expected = matrix["saved_chats"].get(name, [None] * 3)[index - 1]
        assert settings.get("OPENMATES_ISOLATED_VOICE_CHAT_ID") == expected
        seen.append((name, index))
        logs = folder / "private-samples"
        logs.mkdir()
        milliseconds = 2_001 if len(seen) == 1 else 1_477
        (logs / "voice-call.log").write_text(
            f"isolated_voice_first_non_silent_buffer_played_ms={milliseconds}\n"
            "isolated_voice_last_buffer_played_ms=9562\n",
        )
        return 0

    monkeypatch.setattr(ci_apple, "run_private_apple_test", run_sample)
    assert ci_apple.run_isolated_voice_matrix(
        tmp_path, ["xcodebuild", "test-without-building", "-resultBundlePath", "unused"],
        tmp_path, {}, ci_apple.json.dumps(matrix),
    ) == exit_code
    result = ci_apple.json.loads((tmp_path / "private-samples/voice-matrix.json").read_text())
    assert len(result["samples"]) == 12
    assert result["samples"][0]["first_ms"] == 2_001
    assert result["samples"][0]["last_ms"] == 9_562


def test_isolated_voice_uses_only_synthetic_credentials_before_the_build(monkeypatch, tmp_path):
    specs = [ci_apple.ISOLATED_VOICE_SPEC]
    with pytest.raises(ValueError, match="requires private evidence"):
        ci_apple.run(tmp_path, [], "apple-ui", specs)
    monkeypatch.setenv("CI_APPLE_PRIVATE_ISOLATED_VOICE", "1")
    monkeypatch.setenv("CI_APPLE_BACKEND_DOMAIN", "api.dev.openmates.org")
    with pytest.raises(ValueError, match="source-bound backend ticket"):
        ci_apple.run(tmp_path, [], "apple-ui", specs)
    monkeypatch.delenv("CI_APPLE_BACKEND_DOMAIN")
    for key in ci_apple.DEV_CREDENTIAL_KEYS:
        monkeypatch.setenv(key, key)
    source = "e" * 40
    host = "8000-sandboxtest.e2b.app"
    monkeypatch.setenv("CI_APPLE_ISOLATED_SOURCE", source)
    ticket_field = "OPENMATES_ISOLATED_VOICE_TICKET"
    ticket = dict(source=source, host=host, selector=specs[0], expires_at=int(ci_apple.time.time()) + 600,
                  email="ci-voice@example.com", password="test-pw", otp_key="otp-key",
                  traffic_token="fixture")
    monkeypatch.setenv(ticket_field, ci_apple.json.dumps({**ticket, "source": "f" * 40}))
    with pytest.raises(ValueError, match="exact source and selector"):
        ci_apple.run(tmp_path, [], "apple-ui", specs)
    monkeypatch.setenv(ticket_field, ci_apple.json.dumps(ticket))
    devices = {"devices": {
        "com.apple.CoreSimulator.SimRuntime.iOS-26-6": [{"name": ci_apple.SIMULATOR, "udid": "PHONE"}],
    }}
    monkeypatch.setattr(ci_apple.subprocess, "check_output", lambda *_, **__: ci_apple.json.dumps(devices))
    monkeypatch.setattr(ci_apple, "isolated_voice_pcm", lambda _: "cGNt")
    calls = []

    def execute(_root, _out, _results, _mode, _specs, plan, private, credentials):
        assert private
        assert all(key not in ci_apple.os.environ for key in (*ci_apple.DEV_CREDENTIAL_KEYS, ticket_field))
        assert "CODE_SIGNING_ALLOWED=YES" in next(argv for _, argv, _, _ in plan if "build-for-testing" in argv)
        assert credentials == {
            **dict(zip(ci_apple.DEV_CREDENTIAL_KEYS, (ticket["email"], ticket["password"], ticket["otp_key"]))),
            ci_apple.ISOLATED_VOICE_INGRESS_KEY: ticket["traffic_token"],
            "OPENMATES_ISOLATED_VOICE_HOST": host,
            "OPENMATES_TEST_VOICE_PCM": "cGNt",
        }
        calls.append(True)
        return False

    monkeypatch.setattr(ci_apple, "execute", execute)
    ci_apple.run(tmp_path, [], "apple-ui", specs)
    assert calls == [True]


@pytest.mark.parametrize("changes", [
    {"expires_at": 999}, {"expires_at": 9_000}, {"selector": "arbitrary-test"},
    {"host": "api.dev.openmates.org"}, {"host": "8000-sandboxtest.e2b.app.example.com"},
    {"email": "someone@example.com"}, {"password": None},
])
def test_isolated_voice_rejects_tickets_outside_the_run_scope(changes):
    source = "e" * 40
    valid_ticket = dict(
        source=source, host="8000-sandboxtest.e2b.app", selector=ci_apple.ISOLATED_VOICE_SPEC,
        expires_at=1_900, email="ci-voice@example.com", password="test-pw",
        otp_key="otp-key", traffic_token="fixture",
    )
    with pytest.raises(ValueError, match="exact source and selector"):
        ci_apple.parse_isolated_voice_ticket(
            ci_apple.json.dumps({**valid_ticket, **changes}), now=1_000, source=source,
        )


def test_paired_watch_rejects_public_execution_and_uses_only_the_reserved_test_credentials(monkeypatch, tmp_path):
    with pytest.raises(ValueError, match="requires private paired"):
        ci_apple.run(tmp_path, [], "apple-ui", [ci_apple.LIVE_DEV_WATCH_SPEC])
    observed = {}

    def run_pair(_root, _out, _results, credentials):
        assert all(key not in ci_apple.os.environ for key in (*ci_apple.DEV_CREDENTIAL_KEYS, *ci_apple.PERSONAL_CREDENTIAL_KEYS))
        observed.update(credentials)

    monkeypatch.setenv("CI_APPLE_PRIVATE_DEV_WATCH", "1")
    for key in (*ci_apple.DEV_CREDENTIAL_KEYS, *ci_apple.PERSONAL_CREDENTIAL_KEYS):
        monkeypatch.setenv(key, key)
    monkeypatch.setattr(ci_apple, "run_private_paired_apple_lane", run_pair)
    ci_apple.run(tmp_path, [], "apple-ui", [ci_apple.LIVE_DEV_WATCH_SPEC])
    assert observed == {key: key for key in ci_apple.DEV_CREDENTIAL_KEYS}


def test_swift_errors_are_unique_relative_and_complete():
    log = [
        "/w/subject/apple/A.swift:3:5: error: cannot find 'x' in scope",
        "    let y = x",
        "/w/subject/apple/A.swift:3:5: error: cannot find 'x' in scope",
        "/w/subject/apple/B.swift:10:1: warning: unused",
        "/w/subject/apple/Tests/C.swift:7:9: error: missing argument",
    ]
    assert ci_apple.swift_errors(log, Path("/w/subject")) == [
        "apple/A.swift:3:5: error: cannot find 'x' in scope",
        "apple/Tests/C.swift:7:9: error: missing argument",
    ]


def test_apple_build_compiles_macos_even_when_the_ios_build_fails(tmp_path, monkeypatch):
    import sys
    import types

    rows: list[dict] = []
    logs = {
        ci_apple.BUILD_STEP: f"{tmp_path}/apple/A.swift:1:2: error: ios only\n",
        ci_apple.MACOS_BUILD_STEP: f"{tmp_path}/apple/B.swift:3:4: error: mac only\n",
    }
    fake = types.ModuleType("ci_rust_checks")
    fake.slug = lambda name: name.replace(" ", "-")

    def run(name, command, *, blocking, cwd):
        code = 65 if name in logs else 0
        if name in logs:
            log = tmp_path / "test-results" / "apple-build" / "rows" / f"{fake.slug(name)}.log"
            log.parent.mkdir(parents=True, exist_ok=True)
            log.write_text(logs[name])
        rows.append({"excerpt": [], "seconds": 1, "diagnostics": 0})
        return code

    fake.run = run
    fake.load_rows = lambda: rows
    monkeypatch.setitem(sys.modules, "ci_rust_checks", fake)
    results: list[dict] = []
    ci_apple.run(tmp_path, results, "apple-build", ["all"])
    names = [row["suite"] for row in results]
    assert names[-2:] == [f"apple-build:{ci_apple.BUILD_STEP}", f"apple-build:{ci_apple.MACOS_BUILD_STEP}"]
    assert results[-2]["failures"] == ["apple/A.swift:1:2: error: ios only"]
    assert results[-1]["failures"] == ["apple/B.swift:3:4: error: mac only"]
    errors = (tmp_path / "test-results" / "apple-build" / "swift-errors.txt").read_text().splitlines()
    assert errors == ["apple/A.swift:1:2: error: ios only", "apple/B.swift:3:4: error: mac only"]


def test_apple_performance_benchmarks_build_with_the_release_optimizer():
    for specs in (sorted(ci_apple.STARTUP_BENCHMARK_SPECS), sorted(ci_apple.MAC_STARTUP_BENCHMARK_SPECS)):
        build = ci_apple.xcode_plan("apple-ui", Path("/out"), specs, benchmark=True)[2][1]
        assert all(setting in build for setting in ci_apple.OPTIMIZED_BENCHMARK_SETTINGS)
    bench = ci_apple.REALISTIC_CHAT_OPEN_BENCHMARK
    for spec in (bench, f"{bench}/testRealisticChatsOpenFromSidebarUnderOneSecondWithoutPopInAndScrollSmoothly"):
        build = ci_apple.xcode_plan("apple-ui", Path("/out"), [spec])[2][1]
        assert all(setting in build for setting in ci_apple.OPTIMIZED_BENCHMARK_SETTINGS)
    ordinary_spec = ["OpenMatesUITests/A/testB"]
    ordinary = ci_apple.xcode_plan("apple-ui", Path("/out"), ordinary_spec)[2][1]
    assert not any(setting in ordinary for setting in ci_apple.OPTIMIZED_BENCHMARK_SETTINGS)
    assert ci_apple.build_identity("apple-ui", [bench]) != ci_apple.build_identity("apple-ui", ordinary_spec)


def test_benchmark_collects_the_apps_own_main_thread_samples(tmp_path):
    simulator = tmp_path / "home/Library/Developer/CoreSimulator/Devices/D/data/Containers/Data/Application/A/tmp"
    macos = tmp_path / "temp/T"
    for folder in (simulator, macos):
        folder.mkdir(parents=True)
    (simulator / "openmates-main-samples-11.txt").write_text("E 1")
    (macos / "openmates-main-samples-22.txt").write_text("E 2")
    (macos / "unrelated.txt").write_text("x")
    evidence = tmp_path / "evidence"
    ci_apple.collect_app_samples(evidence, home=tmp_path / "home",
                                 temp_glob=str(tmp_path / "temp/*/openmates-main-samples-*.txt"))
    assert sorted(path.name for path in evidence.iterdir()) == [
        "openmates-main-samples-11.txt", "openmates-main-samples-22.txt", "sampler.log"]
    assert not (simulator / "openmates-main-samples-11.txt").exists()
    assert (macos / "unrelated.txt").exists()




def test_watch_simulator_is_picked_by_id_on_the_newest_runtime():
    listed = {"devices": {
        "com.apple.CoreSimulator.SimRuntime.watchOS-26-2": [
            {"name": "Apple Watch Series 11 (46mm)", "udid": "OLD", "isAvailable": True}],
        "com.apple.CoreSimulator.SimRuntime.watchOS-26-5": [
            {"name": "Apple Watch Series 11 (46mm)", "udid": "NEW", "isAvailable": True},
            {"name": "Apple Watch SE 3 (40mm)", "udid": "SE", "isAvailable": True}],
        "com.apple.CoreSimulator.SimRuntime.iOS-26-5": [
            {"name": "iPhone 17", "udid": "PHONE", "isAvailable": True}],
    }}
    assert ci_apple.pick_watch_simulator(listed) == "NEW"
    assert ci_apple.pick_watch_simulator({"devices": {}}) is None


@pytest.mark.parametrize("existing", [True, False])
def test_paired_watch_reuses_the_matching_companion_or_pairs_the_latest_devices(monkeypatch, existing):
    listed = {"devices": {
        "com.apple.CoreSimulator.SimRuntime.watchOS-26-5": [
            {"name": ci_apple.WATCH_SIMULATOR, "udid": "WATCH"}],
        "com.apple.CoreSimulator.SimRuntime.iOS-26-2": [
            {"name": ci_apple.SIMULATOR, "udid": "OLDER-PHONE"}],
        "com.apple.CoreSimulator.SimRuntime.iOS-26-5": [
            {"name": ci_apple.SIMULATOR, "udid": "PHONE"}],
    }}
    pairs = {"pairs": {"PAIR": {"watch": {"udid": "WATCH"}, "phone": {"udid": "OLDER-PHONE"}}} if existing else {}}
    commands = []
    monkeypatch.setattr(ci_apple.subprocess, "check_output",
                        lambda args, **_: ci_apple.json.dumps(pairs if "pairs" in args else listed))
    monkeypatch.setattr(ci_apple.subprocess, "run", lambda args, **_: commands.append(args))
    assert ci_apple.paired_watch_devices() == ("OLDER-PHONE" if existing else "PHONE", "WATCH")
    assert commands == [(["xcrun", "simctl", "pair_activate", "PAIR"] if existing else
                         ["xcrun", "simctl", "pair", "WATCH", "PHONE"])]


def test_paired_watch_prefers_an_existing_active_pair_with_a_different_iphone_model(monkeypatch):
    listed = {"devices": {
        "com.apple.CoreSimulator.SimRuntime.watchOS-26-6": [
            {"name": ci_apple.WATCH_SIMULATOR, "udid": "WATCH"}],
        "com.apple.CoreSimulator.SimRuntime.iOS-26-6": [
            {"name": ci_apple.SIMULATOR, "udid": "PHONE"},
            {"name": "iPhone 17 Pro", "udid": "PAIRED-PHONE"}],
    }}
    pairs = {"pairs": {"PAIR": {"watch": {"udid": "WATCH"}, "phone": {"udid": "PAIRED-PHONE"},
                                "state": "(active, disconnected)"}}}
    commands = []
    monkeypatch.setattr(ci_apple.subprocess, "check_output",
                        lambda args, **_: ci_apple.json.dumps(pairs if "pairs" in args else listed))
    monkeypatch.setattr(ci_apple.subprocess, "run", lambda args, **_: commands.append(args))
    assert ci_apple.paired_watch_devices() == ("PAIRED-PHONE", "WATCH")
    assert commands == []


@pytest.mark.parametrize("configured_format", [False, True])
def test_paired_preinstall_finds_only_the_matching_xcode_ui_app(tmp_path, configured_format):
    products = tmp_path / "Products"
    products.mkdir()
    app = products / "Debug-watchsimulator" / "OpenMatesWatch.app"
    app.mkdir(parents=True)
    (app / "Info.plist").write_bytes(plistlib.dumps({"CFBundleIdentifier": "org.openmates.app.watch"}))
    run_file = products / "watch.xctestrun"
    target = {
        "IsUITestBundle": True,
        "UITargetAppPath": "__TESTROOT__/Debug-watchsimulator/OpenMatesWatch.app",
    }
    data = {"TestConfigurations": [{"TestTargets": [target]}]} if configured_format else {"WatchUI": target}
    run_file.write_bytes(plistlib.dumps(data))
    command = ["xcodebuild", "test-without-building", "-xctestrun", str(run_file)]
    assert ci_apple.paired_test_app(command, "org.openmates.app.watch") == app
    with pytest.raises(ValueError, match="Expected exactly one paired simulator bundle"):
        ci_apple.paired_test_app(command, "org.openmates.app")


def test_paired_run_waits_for_phone_sign_in_past_the_previous_host_deadline(monkeypatch, tmp_path, capsys):
    class PhoneProcess:
        def __enter__(self):
            return self

        def __exit__(self, *_args):
            pass

        def poll(self):
            return None if not self.finished else 0

        def wait(self, *, timeout):
            self.finished = True
            return 0

        finished = False

    (tmp_path / "watch").mkdir()
    ready_file = tmp_path / "phone-ready"
    phone = PhoneProcess()
    times = iter((0, 195))
    monkeypatch.setattr(ci_apple.time, "monotonic", lambda: next(times))
    monkeypatch.setattr(ci_apple.time, "sleep", lambda _seconds: ready_file.touch())
    monkeypatch.setattr(ci_apple.subprocess, "Popen", lambda *_args, **_kwargs: phone)

    def run_watch(command, **_kwargs):
        assert command == ["watch-test"]
        assert ready_file.is_file()
        _kwargs["stdout"].write("private XCTest output\n")
        return ci_apple.subprocess.CompletedProcess(command, 0)

    monkeypatch.setattr(ci_apple.subprocess, "run", run_watch)
    with (tmp_path / "phone.log").open("w") as log:
        assert ci_apple.run_paired_watch_tests(tmp_path, ["phone-test"], ["watch-test"], tmp_path, ready_file, log) == 0
    assert capsys.readouterr().out.splitlines() == [
        "Paired Watch proof: starting iPhone sign-in and sync",
        "Paired Watch proof: iPhone synced, starting Watch test",
        "Paired Watch proof: Watch XCTest exited with status 0",
        "Paired Watch proof: iPhone XCTest exited with status 0",
    ]
    assert (tmp_path / "watch" / "private-xcode.log").read_text() == "private XCTest output\n"


def test_server_talking_specs_are_skipped_without_an_isolated_ci_backend():
    guest, other = ci_apple.LIVE_GUEST_SEND_SPEC, "OpenMatesUITests/A"
    assert ci_apple.split_server_specs([guest, other], False, "") == ([other], [guest])
    assert ci_apple.split_server_specs([guest, other], False, "ci.example.org") == ([guest, other], [])
    assert ci_apple.split_server_specs([guest], True, "") == ([guest], [])
