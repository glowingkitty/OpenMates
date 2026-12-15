#!/usr/bin/env python3
"""Tests for deterministic Apple remote TestFlight deployment commands.

These tests keep the SSH/App Store Connect workflow from regressing into a
late Xcode archive failure. The remote Mac must not need a logged-in Xcode
account when App Store Connect API credentials and generated profiles are the
intended source of truth.
"""
# contract-test-file: tooling

from __future__ import annotations

import ast
import base64
import importlib.util
import re
import subprocess
import sys
import urllib.parse
from argparse import Namespace
from pathlib import Path

import pytest


ROOT = Path(__file__).resolve().parents[2]
MODULE_PATH = ROOT / "scripts" / "apple_remote.py"
APPLE_PROJECT_YAML = ROOT / "apple" / "project.yml"
WATCH_INFO_PLIST = ROOT / "apple" / "OpenMatesWatch" / "Info.plist"
XCODE_PROJECT_FILE = ROOT / "apple" / "OpenMates.xcodeproj" / "project.pbxproj"
VALID_WHATS_NEW = "\n".join([
    "Improves login reliability for beta users.",
    "Adds safer diagnostics for Apple builds.",
    "Fixes sync state reporting during startup.",
    "Updates TestFlight deployment guardrails.",
    "Documents verification evidence for releases.",
])


def load_apple_remote():
    spec = importlib.util.spec_from_file_location("apple_remote", MODULE_PATH)
    assert spec is not None
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    sys.modules["apple_remote"] = module
    spec.loader.exec_module(module)
    return module


def test_testflight_profiles_are_prepared_before_archive() -> None:
    apple_remote = load_apple_remote()
    script = apple_remote.TESTFLIGHT_IOS_SCRIPT

    archive_index = script.index('print("archive_status=started")')
    assert script.index("if has_app_store_connect_api_auth():") < archive_index
    assert script.index("create_or_download_app_store_profiles()") < archive_index
    assert script.index("load_installed_app_store_profiles()") < archive_index
    assert 'archive_without_signing = False' in script


def test_profile_backup_and_restore_can_cross_the_release_volume(tmp_path, monkeypatch) -> None:
    import errno
    import os
    import pathlib
    import plistlib
    import shutil
    import tempfile
    from types import SimpleNamespace

    script = load_apple_remote().TESTFLIGHT_IOS_SCRIPT
    home = tmp_path / "home"
    release_tmp = tmp_path / "release-tmp"
    release_tmp.mkdir()
    profiles = home / "Library" / "MobileDevice" / "Provisioning Profiles"
    profiles.mkdir(parents=True)
    profile = profiles / "app.mobileprovision"
    profile_bytes = plistlib.dumps({"Entitlements": {"application-identifier": "TEAM.org.openmates.app"}})
    profile.write_bytes(profile_bytes)
    monkeypatch.setattr(pathlib.Path, "home", lambda: home)
    monkeypatch.setattr(tempfile, "tempdir", str(release_tmp))

    def cross_device(*_args):
        raise OSError(errno.EXDEV, "Cross-device link")

    monkeypatch.setattr(os, "rename", cross_device)
    monkeypatch.setattr(os, "replace", cross_device)
    namespace = {
        "pathlib": pathlib, "tempfile": tempfile, "plistlib": plistlib, "shutil": shutil,
        "os": SimpleNamespace(walk=os.walk), "profile_extension": "mobileprovision",
        "subprocess": SimpleNamespace(run=lambda command, **_: SimpleNamespace(
            returncode=0, stdout=Path(command[-1]).read_bytes())),
        "provisioning_profile_dirs": lambda: [profiles],
        "decoded_profile": lambda path: plistlib.loads(path.read_bytes()),
        "profile_bundle_identifier": lambda _: "org.openmates.app",
        "BUNDLE_IDS": ("org.openmates.app",),
    }
    for function in ("clean_openmates_provisioning_profiles", "restore_latest_openmates_profile_backup"):
        start = script.index(f"def {function}():")
        exec(script[start:script.index("\ndef ", start + 1)], namespace)

    namespace["clean_openmates_provisioning_profiles"]()
    assert not profile.exists()
    backup, = release_tmp.glob("openmates-profiles-backup-*/*.mobileprovision")
    assert backup.read_bytes() == profile_bytes

    namespace["restore_latest_openmates_profile_backup"]()
    assert profile.read_bytes() == profile_bytes
    assert not backup.exists()


def test_ios_archive_entitlements_are_checked_before_upload() -> None:
    apple_remote = load_apple_remote()
    script = apple_remote.TESTFLIGHT_IOS_SCRIPT

    assert script.index("assert_ios_archive_passkey_entitlements()") < script.index('print("upload_status=started")')
    assert "webcredentials:openmates.org" in script
    assert "com.apple.developer.associated-domains" in script
    assert "APP_GROUP_IDENTIFIER" in script


def test_created_profiles_use_decoded_installed_uuid_for_export() -> None:
    apple_remote = load_apple_remote()
    script = apple_remote.TESTFLIGHT_IOS_SCRIPT

    assert "profile_data = decoded_profile(profile_path)" in script
    assert "installed_uuid = profile_data.get(\"UUID\") if profile_data else None" in script
    assert "profile_names[identifier] = installed_uuid or profile_uuid" in script


def test_unified_deploy_stamps_the_same_build_number_into_all_archive_targets() -> None:
    apple_remote = load_apple_remote()
    script = apple_remote.TESTFLIGHT_IOS_SCRIPT

    assert 'requested_build_number = os.environ.get("OPENMATES_UNIFIED_BUILD_NUMBER")' in script
    assert 'export_options["manageAppVersionAndBuildNumber"] = requested_build_number is None' in script
    assert 'archive_cmd.insert(-1, f"CURRENT_PROJECT_VERSION={requested_build_number}")' in script
    assert "assert_ios_archive_embeds_watch_companion()" in script


@pytest.mark.parametrize("app_count", [None, 0])
def test_unified_build_number_selection_requires_one_app(app_count: int | None) -> None:
    apple_remote = load_apple_remote()
    app_line = "" if app_count is None else f"apps={app_count}\n"

    result = subprocess.run(
        [sys.executable, "-c", apple_remote.NEXT_UNIFIED_BUILD_NUMBER_SCRIPT],
        input=f"{app_line}builds=0\nbuild_scan=complete\n",
        capture_output=True,
        text=True,
        check=False,
    )

    assert result.returncode != 0
    assert "app lookup failed" in result.stderr


def test_unified_build_number_selection_uses_the_highest_build_across_platforms() -> None:
    apple_remote = load_apple_remote()
    output = """apps=1
builds=3
build_scan=complete
build=mac appVersion=0.14.0 buildNumber=13 platform=MAC_OS
build=ios-latest appVersion=0.14.0 buildNumber=20 platform=IOS
build=ios-older appVersion=0.14.0 buildNumber=18 platform=IOS
"""

    result = subprocess.run(
        [sys.executable, "-c", apple_remote.NEXT_UNIFIED_BUILD_NUMBER_SCRIPT],
        input=output,
        capture_output=True,
        text=True,
        check=False,
    )

    assert result.returncode == 0
    assert result.stdout.strip() == "21"


@pytest.mark.parametrize("build_number", ["21.1", "9999"])
def test_unified_build_number_selection_rejects_unsafe_values(build_number: str) -> None:
    apple_remote = load_apple_remote()
    output = f"apps=1\nbuilds=1\nbuild_scan=complete\nbuild=x buildNumber={build_number}\n"

    result = subprocess.run(
        [sys.executable, "-c", apple_remote.NEXT_UNIFIED_BUILD_NUMBER_SCRIPT],
        input=output,
        capture_output=True,
        text=True,
        check=False,
    )

    assert result.returncode != 0


def test_release_archive_preflight_is_non_mutating_release_archive() -> None:
    apple_remote = load_apple_remote()

    command = apple_remote.release_archive_preflight_command("ios")

    assert "Release" in command
    assert "xcodebuild" in command
    assert "archive" in command
    assert "CODE_SIGNING_ALLOWED=NO" in command
    assert "CODE_SIGNING_REQUIRED=NO" in command
    assert "release_archive_preflight=passed:" in command
    assert "assert_ios_archive_passkey_entitlements()" in command
    assert "OpenMatesPasskey.entitlements" in command
    assert "assert_ios_archive_embeds_watch_companion()" in command
    for forbidden in (
        "-allowProvisioningUpdates",
        "build:translations",
        "clean_openmates_provisioning_profiles",
        "create_or_download_app_store_profiles",
        "sync_bundle_capabilities",
        "-exportArchive",
        "upsert_testflight_whats_new",
        "--upload-package",
    ):
        assert forbidden not in command


def test_upload_testflight_preflights_immediately_before_upload() -> None:
    apple_remote = load_apple_remote()

    command = apple_remote.upload_testflight_ios_command(True, whats_new=VALID_WHATS_NEW)

    assert command.index("release_archive_preflight=passed:") < command.index("upload_status=started")
    assert " && " in command


def test_upload_testflight_ios_can_attach_whats_new_text() -> None:
    apple_remote = load_apple_remote()

    command = apple_remote.upload_testflight_ios_command(
        True,
        whats_new=VALID_WHATS_NEW,
        whats_new_locale="en-US",
    )
    encoded = base64.b64encode(VALID_WHATS_NEW.encode("utf-8")).decode("ascii")
    script = apple_remote.TESTFLIGHT_IOS_SCRIPT

    assert encoded in command
    assert "en-US" in command
    assert "upsert_testflight_whats_new()" in script
    assert "previous_testflight_build_ids" in script
    assert "excluded_build_ids=previous_testflight_build_ids" in script
    assert "betaBuildLocalizations" in script
    assert "whats_new_previous_build_count=" in script
    assert script.index('print("upload_status=passed")') < script.rindex("upsert_testflight_whats_new()")


def test_release_scripts_are_the_embedded_release_constants() -> None:
    apple_remote = load_apple_remote()

    scripts = apple_remote.release_scripts()

    assert set(scripts) == {"APP_STORE_BUILDS_SCRIPT", "NEXT_UNIFIED_BUILD_NUMBER_SCRIPT",
                            "RELEASE_ARCHIVE_PREFLIGHT_SCRIPT", "TESTFLIGHT_IOS_SCRIPT"}
    assert scripts["TESTFLIGHT_IOS_SCRIPT"] is apple_remote.TESTFLIGHT_IOS_SCRIPT
    assert "whats_new_status=skipped_watchos" in scripts["TESTFLIGHT_IOS_SCRIPT"]
    assert not hasattr(apple_remote, "deploy_latest_testflight_command")


def test_unified_notes_select_the_exact_build_and_platform() -> None:
    tree = ast.parse(load_apple_remote().TESTFLIGHT_IOS_SCRIPT)
    lookup = next(node for node in tree.body if isinstance(node, ast.FunctionDef)
                  and node.name == "latest_app_store_build_for_notes")
    requested_filters = []

    def request(path):
        if path.startswith("apps?"):
            return {"data": [{"id": "app"}]}
        requested_filters.append(urllib.parse.parse_qs(path.partition("?")[2]))
        data = [
            {"id": key, "attributes": {"version": number},
             "relationships": {"preReleaseVersion": {"data": {"id": platform}}}}
            for key, number, platform in [("newer", "112", "IOS"), ("other", "111", "MAC_OS"), ("expected", "111", "IOS")]
        ]
        return {"data": data, "included": [
            {"id": platform, "type": "preReleaseVersions", "attributes": {"platform": platform}}
            for platform in ("IOS", "MAC_OS")
        ]}

    namespace = {"urllib": urllib, "asc_request": request, "target_platform": "ios", "requested_build_number": "111"}
    exec(compile(ast.Module(body=[lookup], type_ignores=[]), "<notes lookup>", "exec"), namespace)
    assert namespace[lookup.name](wait_for_new=False)["id"] == "expected"
    assert requested_filters[0]["filter[version]"] == ["111"]


def test_ios_testflight_archive_requires_embedded_watch_companion() -> None:
    apple_remote = load_apple_remote()
    script = apple_remote.TESTFLIGHT_IOS_SCRIPT

    assert '"org.openmates.app.watch",' in script
    assert '"org.openmates.app.watch.watchkitextension",' not in script
    assert '"provisioningProfiles": profile_names' in script
    assert "assert_ios_archive_embeds_watch_companion()" in script
    assert "archive_watch_companion=missing" in script
    assert 'app_path / "Watch"' in script
    assert 'app_path / "PlugIns"' not in script
    assert "WKCompanionAppBundleIdentifier" in script
    assert "WKApplication" in script
    assert "WKRunsIndependentlyOfCompanionApp" in script
    assert "archive_watch_companion=missing_executable_metadata" in script
    assert "archive_watch_companion=unexpected_extension" in script
    assert script.index("assert_ios_archive_embeds_watch_companion()") < script.index('print("upload_status=started")')


def test_watch_distribution_is_embedded_companion_not_separate_upload() -> None:
    project_yaml = APPLE_PROJECT_YAML.read_text(encoding="utf-8")
    watch_info = WATCH_INFO_PLIST.read_text(encoding="utf-8")
    xcode_project = XCODE_PROJECT_FILE.read_text(encoding="utf-8")

    assert "- target: OpenMatesWatch" in project_yaml
    assert "platforms: [iOS]" in project_yaml
    assert "embed: true" in project_yaml
    assert "WKCompanionAppBundleIdentifier" in project_yaml
    assert "WKRunsIndependentlyOfCompanionApp" in project_yaml
    assert "PRODUCT_NAME: OpenMatesWatch" in project_yaml
    assert "SKIP_INSTALL: YES" in project_yaml
    assert "CFBundlePackageType: APPL" in project_yaml
    assert "CFBundleExecutable: $(EXECUTABLE_NAME)" in project_yaml
    assert "ASSETCATALOG_COMPILER_APPICON_NAME: WatchAppIcon" in project_yaml
    assert "OpenMatesWatch/Assets.xcassets" in project_yaml
    assert "type: application" in project_yaml
    assert "platform: watchOS" in project_yaml
    assert "OpenMatesWatchExtension:" not in project_yaml
    assert "type: watchkit2-extension" not in project_yaml
    assert "WKApplication" in watch_info
    assert "CFBundleExecutable" in watch_info
    assert "CFBundleIconName" not in watch_info
    assert "NSMicrophoneUsageDescription" in watch_info
    assert "ITSAppUsesNonExemptEncryption" in watch_info
    assert "WKWatchOnly" not in watch_info
    assert "WKCompanionAppBundleIdentifier" in watch_info
    assert "WKRunsIndependentlyOfCompanionApp" in watch_info
    assert "CFBundlePackageType" in watch_info
    assert "OpenMatesWatch.app in Embed Watch Content" in xcode_project
    assert 'dstPath = "$(CONTENTS_FOLDER_PATH)/Watch";' in xcode_project
    assert "dstSubfolderSpec = 16;" in xcode_project
    assert re.search(r"[0-9A-F]{24} /\* OpenMatesWatch \*/ = \{\n\s+isa = PBXNativeTarget;", xcode_project)
    assert "PRODUCT_NAME = OpenMatesWatch;" in xcode_project
    assert 'productType = "com.apple.product-type.application";' in xcode_project
    assert 'productType = "com.apple.product-type.application.watchapp2-container";' not in xcode_project
    assert 'productType = "com.apple.product-type.application.watchapp2";' not in xcode_project
    assert "SKIP_INSTALL = YES;" in xcode_project
    assert "ASSETCATALOG_COMPILER_APPICON_NAME = WatchAppIcon;" in xcode_project
    watch_target = re.search(
        r"/\* OpenMatesWatch \*/ = \{\n\s+isa = PBXNativeTarget;.*?\n\t\t\};", xcode_project, re.S
    )
    assert watch_target
    resources_id = re.search(r"([0-9A-F]{24}) /\* Resources \*/", watch_target.group(0))
    assert resources_id
    watch_resources = xcode_project[
        xcode_project.index(f"{resources_id.group(1)} /* Resources */ = {{") : xcode_project.index(
            "/* End PBXResourcesBuildPhase section */"
        )
    ]
    watch_resources = watch_resources[: watch_resources.index("\n\t\t};")]
    assert "Assets.xcassets in Resources" in watch_resources
    assert "OpenMatesWatchExtension.appex in Embed App Extensions" not in xcode_project
    watch_bundle_index = xcode_project.index("PRODUCT_BUNDLE_IDENTIFIER = org.openmates.app.watch;")
    watch_icon_index = xcode_project.rindex("ASSETCATALOG_COMPILER_APPICON_NAME = WatchAppIcon;", 0, watch_bundle_index)
    assert watch_icon_index < watch_bundle_index
    assert "Assets.xcassets in Resources" in xcode_project


def test_testflight_notes_options_rejects_duplicate_sources() -> None:
    apple_remote = load_apple_remote()

    with pytest.raises(apple_remote.AppleRemoteError, match="either --whats-new or --whats-new-file"):
        apple_remote.testflight_notes_options(
            Namespace(whats_new="Inline", whats_new_file="notes.txt", whats_new_locale="en-US")
        )


def test_testflight_notes_options_requires_changelog() -> None:
    apple_remote = load_apple_remote()

    with pytest.raises(apple_remote.AppleRemoteError, match="require --whats-new or --whats-new-file"):
        apple_remote.testflight_notes_options(
            Namespace(whats_new=None, whats_new_file=None, whats_new_locale="en-US")
        )


def test_testflight_notes_options_requires_five_non_empty_lines() -> None:
    apple_remote = load_apple_remote()

    with pytest.raises(apple_remote.AppleRemoteError, match="at least 5 non-empty lines"):
        apple_remote.testflight_notes_options(
            Namespace(
                whats_new="One\n\nTwo\nThree\nFour",
                whats_new_file=None,
                whats_new_locale="en-US",
            )
        )


def test_upload_testflight_command_requires_changelog() -> None:
    apple_remote = load_apple_remote()

    with pytest.raises(apple_remote.AppleRemoteError, match="require --whats-new or --whats-new-file"):
        apple_remote.upload_testflight_ios_command(True)


def test_upload_testflight_command_rejects_short_changelog() -> None:
    apple_remote = load_apple_remote()

    with pytest.raises(apple_remote.AppleRemoteError, match="at least 5 non-empty lines"):
        apple_remote.upload_testflight_ios_command(True, whats_new="Line one\nLine two\nLine three\nLine four")


def test_upload_testflight_watch_uses_watch_scheme_and_profile_contract() -> None:
    apple_remote = load_apple_remote()
    command = apple_remote.upload_testflight_watch_command(True, whats_new=VALID_WHATS_NEW)
    script = apple_remote.TESTFLIGHT_IOS_SCRIPT

    assert "watchos" in command
    assert 'scheme_name = "OpenMatesWatch"' in script
    assert 'archive_destination = "generic/platform=watchOS"' in script
    assert '"org.openmates.app.watch"' in script
    assert "REQUIRED_KEYCHAIN_GROUP_BUNDLE_IDS = set(BUNDLE_IDS)" not in script
    assert 'enable_bundle_capability(bundle_id, "KEYCHAIN_SHARING")' not in script
    assert 'if target_platform == "watchos":' in script
    assert "PROVISIONING_PROFILE_SPECIFIER={watch_profile}" in script
    assert "CODE_SIGN_STYLE=Manual" in script
    assert '"destination": "export" if target_platform == "watchos" else "upload"' in script
    assert '"method": "app-store-connect"' in script
    assert '"--upload-package"' in script
    assert '"--p8-file-path"' in script


def test_deploy_latest_testflight_parser_has_no_platform_override() -> None:
    apple_remote = load_apple_remote()

    parser = apple_remote.build_parser()

    with pytest.raises(SystemExit):
        parser.parse_args(["deploy-latest-testflight", "--commit", "a" * 40, "--platform", "ios"])


def test_app_store_connect_options_resolve_from_config() -> None:
    apple_remote = load_apple_remote()

    options = apple_remote.app_store_connect_api_options(
        Namespace(api_key_path=None, api_key_id=None, api_issuer_id=None),
        {
            "app_store_connect_api_key_path": "/remote/AuthKey.p8",
            "app_store_connect_api_key_id": "CONFIGKEY",
            "app_store_connect_api_issuer_id": "CONFIGISSUER",
        },
        env={},
    )

    assert options == {
        "api_key_path": "/remote/AuthKey.p8",
        "api_key_id": "CONFIGKEY",
        "api_issuer_id": "CONFIGISSUER",
    }


def test_testflight_crashes_command_uses_beta_feedback_api() -> None:
    apple_remote = load_apple_remote()

    command = apple_remote.testflight_crashes_command(
        "org.openmates.app",
        3,
        "IOS",
        api_key_path="/private/key.p8",
        api_key_id="KEY123",
        api_issuer_id="ISSUER123",
    )
    script = apple_remote.TESTFLIGHT_CRASHES_SCRIPT

    assert "APP_STORE_CONNECT_API_KEY_PATH=/private/key.p8" in command
    assert "org.openmates.app" in command
    assert "IOS" in command
    assert "betaFeedbackCrashSubmissions" in script
    assert "crashLog?fields[betaCrashLogs]=logText" in script
    assert "<tester-email>" in script


def test_app_store_builds_command_can_require_valid_testflight_changelogs() -> None:
    apple_remote = load_apple_remote()

    command = apple_remote.app_store_builds_command(
        "org.openmates.app",
        limit=5,
        require_changelogs=True,
        whats_new_locale="en-US",
        api_key_path="/private/key.p8",
        api_key_id="KEY123",
        api_issuer_id="ISSUER123",
    )
    script = apple_remote.APP_STORE_BUILDS_SCRIPT

    assert command.endswith(" org.openmates.app 5 1 en-US 0")
    assert "builds/{build_id}/betaBuildLocalizations?limit=200" in script
    assert "MIN_TESTFLIGHT_WHATS_NEW_LINES = 5" in script
    assert "changelog_status=failed" in script


def test_testflight_crashes_command_limits_output() -> None:
    apple_remote = load_apple_remote()

    with pytest.raises(apple_remote.AppleRemoteError, match="between 1 and 10"):
        apple_remote.testflight_crashes_command("org.openmates.app", 20, None)


def test_testflight_crashes_parser_exists() -> None:
    apple_remote = load_apple_remote()

    parser = apple_remote.build_parser()
    args = parser.parse_args(["testflight-crashes", "--limit", "2", "--platform", "IOS"])

    assert args.command == "testflight-crashes"
    assert args.limit == 2
    assert args.platform == "IOS"


def test_deploy_latest_requires_complete_app_store_connect_options() -> None:
    apple_remote = load_apple_remote()

    with pytest.raises(apple_remote.AppleRemoteError, match="deploy-latest-testflight requires App Store Connect API settings"):
        apple_remote.require_app_store_connect_api_options(
            {"api_key_path": None, "api_key_id": "KEY", "api_issuer_id": "ISSUER"},
            "deploy-latest-testflight",
        )


def test_deploy_latest_requires_commit() -> None:
    apple_remote = load_apple_remote()

    with pytest.raises(SystemExit):
        apple_remote.build_parser().parse_args(["deploy-latest-testflight"])


def test_release_archive_disables_user_script_sandboxing_like_the_preflight() -> None:
    """The Build OpenMatesCore phase (Watch target too) runs cargo; a sandboxed archive fails."""
    apple_remote = load_apple_remote()
    release = apple_remote.TESTFLIGHT_IOS_SCRIPT
    archive = release[release.index("archive_cmd = ["):release.index('"archive",\n]')]
    assert '"ENABLE_USER_SCRIPT_SANDBOXING=NO"' in archive
    assert '"ENABLE_USER_SCRIPT_SANDBOXING=NO"' in apple_remote.RELEASE_ARCHIVE_PREFLIGHT_SCRIPT


def test_release_archive_keeps_derived_data_in_its_release_directory() -> None:
    """The macOS ONNX phases reject Xcode's default DerivedData outside the checkout."""
    release = load_apple_remote().TESTFLIGHT_IOS_SCRIPT
    archive = release[release.index("archive_cmd = ["):release.index('"archive",\n]')]
    assert '"-derivedDataPath",\n    str(pathlib.Path(derived) / "DerivedData"),' in archive


def test_remote_macos_release_uses_shared_archive_signing(tmp_path, monkeypatch) -> None:
    import pathlib
    from types import SimpleNamespace

    script = load_apple_remote().TESTFLIGHT_IOS_SCRIPT
    start = script.index("def stamp_unsigned_macos_archive_entitlements():")
    source = script[start:script.index("\ndef ", start + 1)]
    calls = []

    def stamp(archive, log, team_id):
        calls.append((archive, log, team_id))

    monkeypatch.setattr(sys, "path", sys.path.copy())
    monkeypatch.setitem(sys.modules, "apple_testflight_release", SimpleNamespace(
        ReleaseError=RuntimeError, stamp_unsigned_macos_archive=stamp,
    ))
    archive = tmp_path / "OpenMatesMac.xcarchive"
    namespace = {
        "target_platform": "macos", "archive_path": archive, "derived": str(tmp_path),
        "export_options": {"teamID": "TEAMID"}, "pathlib": pathlib, "sys": sys,
    }
    exec(source, namespace)
    namespace["stamp_unsigned_macos_archive_entitlements"]()
    assert calls == [(archive, tmp_path / "macos-entitlements.log", "TEAMID")]

    macos_profiles = script[script.index('elif target_platform == "macos":'):
                            script.index('elif target_platform == "watchos":')]
    for identifier in ("org.openmates.app.sharemacos", "org.openmates.app.widgetmacos",
                       "org.openmates.app.notification-servicemacos"):
        assert f'"{identifier}"' in macos_profiles
    archive_options = script[script.index("archive_cmd = ["):script.index('print("archive_status=started")')]
    assert 'f"AppIdentifierPrefix={export_options[\'teamID\']}."' in archive_options


def test_bundle_id_lookup_takes_only_the_exact_identifier() -> None:
    """App Store Connect's filter[identifier] also returns partial matches (org.openmates.app finds
    org.openmates.app.broadcast); a profile made for the wrong record fails the export."""
    import urllib.parse

    script = load_apple_remote().TESTFLIGHT_IOS_SCRIPT
    start = script.index("def bundle_id_record_id(identifier):")
    source = script[start:script.index("\ndef ", start + 1)]
    records = [
        {"id": "broadcast", "attributes": {"identifier": "org.openmates.app.broadcast"}},
        {"id": "nsmac", "attributes": {"identifier": "org.openmates.app.notification-servicemacos"}},
        {"id": "app", "attributes": {"identifier": "org.openmates.app"}},
        {"id": "ns", "attributes": {"identifier": "org.openmates.app.notification-service"}},
    ]
    calls = []

    def asc_request(path, method="GET", body=None):
        calls.append((path, method))
        return {"data": records} if method == "GET" else {"data": {"id": "created"}}

    namespace = {"urllib": urllib, "asc_request": asc_request, "bundle_id_platform": "IOS", "sys": sys}
    exec(source, namespace)
    lookup = namespace["bundle_id_record_id"]
    assert lookup("org.openmates.app") == "app"
    assert lookup("org.openmates.app.notification-service") == "ns"
    assert lookup("org.openmates.app.watchkitapp") == "created"
    assert calls[-1] == ("bundleIds", "POST")


def test_ios_release_signs_every_shipped_ios_bundle_id() -> None:
    """Each embedded iOS target needs its own App Store profile, or the export fails."""
    script = load_apple_remote().TESTFLIGHT_IOS_SCRIPT
    ios_block = script[script.index('if target_platform == "ios"'):script.index('elif target_platform == "macos"')]
    pbxproj = (MODULE_PATH.parents[1] / "apple/OpenMates.xcodeproj/project.pbxproj").read_text()
    shipped = {
        match.strip('"')
        for match in re.findall(r"PRODUCT_BUNDLE_IDENTIFIER = ([^;]+);", pbxproj)
        if not match.strip('"').endswith(("tests", "macos"))
    }
    assert shipped
    for identifier in sorted(shipped):
        assert f'"{identifier}",' in ios_block, identifier


def test_ios_release_repairs_the_onnx_minimum_os_before_export() -> None:
    """ORT 1.20's framework plist lacks MinimumOSVersion; App Store Connect rejects the upload."""
    script = load_apple_remote().TESTFLIGHT_IOS_SCRIPT
    compile(script, "TESTFLIGHT_IOS_SCRIPT", "exec")
    assert "\nimport hashlib\n" in script
    repair = script.index("\nrepair_ios_onnx_minimum_os()\n")
    assert script.index('print("archive_status=passed")') < repair < script.index('print("upload_status=started")')
    body = script[script.index("def repair_ios_onnx_minimum_os():"):repair]
    assert '"vtool", "-show-build"' in body and 'metadata["MinimumOSVersion"] = minima[0]' in body
    assert "--preserve-metadata=identifier,entitlements,requirements,flags,runtime" in body
