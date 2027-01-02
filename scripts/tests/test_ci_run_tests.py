# contract-test-file: tooling
"""Protect daily unit coverage and honest failure aggregation in the CI harness.

The harness invokes subprocesses only on GitHub; this unit test substitutes a
recording transport and checks that a failed suite does not hide the SDK gate.
No application requests, browser, Docker or real test account are started here.
See docs/architecture/isolated-github-tests.md.
"""

import json
import sys
from pathlib import Path
from types import SimpleNamespace
import pytest
from scripts import ci_environment


def test_disposable_authenticator_code_matches_rfc_6238_vector(monkeypatch):
    monkeypatch.setitem(sys.modules, "ci_environment", ci_environment)
    from scripts.ci_run_tests import generate_ci_totp

    assert generate_ci_totp("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", timestamp=59) == "287082"


@pytest.mark.parametrize("confirmed", [True, False])
def test_telemetry_admin_fixture_uses_operator_promotion_and_verifies_authority(monkeypatch, confirmed):
    import base64
    import hashlib
    monkeypatch.setitem(sys.modules, "ci_environment", ci_environment)
    from scripts import ci_run_tests as runner
    email = "ci-telemetry@example.com"
    profile = ci_environment.compose_profile("a" * 40, telemetry_proxy=True, account_emails=[email])
    user_id = "synthetic-owner"
    hashed_email = base64.b64encode(hashlib.sha256(email.encode()).digest()).decode()
    hashed_user = hashlib.sha256(user_id.encode()).hexdigest()
    replies = iter([
        {"data": [{"id": user_id, "hashed_email": hashed_email, "is_admin": False}]},
        {"data": [{"id": user_id, "hashed_email": hashed_email, "is_admin": confirmed}]},
        {"data": [{"hashed_user_id": hashed_user, "is_active": True}]},
    ])
    monkeypatch.setattr(runner, "cms_admin_token", lambda _: "synthetic-private-token")
    reads = []
    def read(url, **kwargs):
        reads.append(url)
        assert kwargs == {"token": "synthetic-private-token"}
        return next(replies)
    monkeypatch.setattr(runner, "request", read)
    calls = []
    monkeypatch.setattr(runner, "compose", lambda *args, **kwargs: calls.append((args, kwargs)))
    if confirmed:
        runner.promote_telemetry_admin_fixture(profile, email)
    else:
        with pytest.raises(RuntimeError, match="not confirmed"):
            runner.promote_telemetry_admin_fixture(profile, email)
    assert calls == [(("exec", "-T", "api", "python", "/app/backend/scripts/create_admin.py", email), {"capture": True})]
    assert len(reads) == 3
    assert "/items/server_admins?" in reads[-1]


@pytest.mark.parametrize("case", ["ordinary_profile", "unlisted_identity", "external_network"])
def test_telemetry_admin_fixture_refuses_unscoped_promotion(monkeypatch, case):
    monkeypatch.setitem(sys.modules, "ci_environment", ci_environment)
    from scripts import ci_run_tests as runner
    email = "ci-telemetry@example.com"
    profile = ci_environment.compose_profile("a" * 40, telemetry_proxy=case != "ordinary_profile", account_emails=[email])
    if case == "unlisted_identity":
        email = "ci-other@example.com"
    if case == "external_network":
        profile["networks"]["default"]["internal"] = False
    monkeypatch.setattr(runner, "cms_admin_token", lambda _: pytest.fail("Unscoped fixture must not access CMS"))
    monkeypatch.setattr(runner, "compose", lambda *args, **kwargs: pytest.fail("Unscoped fixture must not promote"))
    with pytest.raises(RuntimeError, match="isolated disposable fixture"):
        runner.promote_telemetry_admin_fixture(profile, email)


def test_focused_pytest_runs_only_exact_targets(tmp_path, monkeypatch):
    monkeypatch.setitem(sys.modules, "ci_environment", ci_environment)
    from scripts import ci_run_tests as runner

    target = "backend/tests/test_example.py::test_regression"
    path = tmp_path / "backend/tests/test_example.py"
    path.parent.mkdir(parents=True)
    path.write_text("def test_regression(): pass\n")
    monkeypatch.setattr(runner, "ROOT", tmp_path)
    monkeypatch.setattr(runner, "RESULTS", tmp_path / "test-results")
    monkeypatch.setattr(runner, "require_runner", lambda: None)
    monkeypatch.setattr(runner.time, "sleep", lambda _: None)
    monkeypatch.setenv("CI_TEST_MODE", "pytest")
    monkeypatch.setenv("CI_SPECS_JSON", json.dumps([target]))
    monkeypatch.setenv("GITHUB_RUN_ID", "8")
    calls = []
    monkeypatch.setattr(
        runner.subprocess,
        "run",
        lambda command, **kwargs: calls.append(command) or SimpleNamespace(returncode=1),
    )
    monkeypatch.setattr(runner.subprocess, "check_output", lambda *a, **k: "b" * 40)

    assert runner.main() == 1
    pytest_calls = [command for command in calls if "pytest" in command]
    assert len(pytest_calls) == 1
    assert target in pytest_calls[0]
    assert "backend/tests" not in pytest_calls[0]
    assert "packages/openmates-python/tests/test_account_import.py" not in pytest_calls[0]
    report = json.loads((runner.RESULTS / "ci-results.json").read_text())
    assert report["results"] == [{
        "suite": "pytest",
        "exit_code": 1,
        "selected_tests": [target],
        "selection_mode": "focused",
        "failed_tests": [],
        "failure": "pytest failed; inspect ci-pytest.json",
    }]


@pytest.mark.parametrize(
    ("targets", "expects_sdk_install", "expects_backend_install"),
    [
        (["backend/tests/test_one.py::test_one", "backend/tests/test_two.py"], False, True),
        (["packages/openmates-python/tests/test_sdk.py::test_one"], True, False),
        (["backend/tests/test_one.py", "packages/openmates-python/tests/test_sdk.py"], True, True),
        ([], True, True),
    ],
)
def test_pytest_install_respects_focused_dependency_family(
    tmp_path, monkeypatch, targets, expects_sdk_install, expects_backend_install,
):
    monkeypatch.setitem(sys.modules, "ci_environment", ci_environment)
    from scripts import ci_run_tests as runner

    for target in targets:
        test_file = tmp_path / target.partition("::")[0]
        test_file.parent.mkdir(parents=True, exist_ok=True)
        test_file.write_text("def test_one(): pass\n")
    monkeypatch.setattr(runner, "ROOT", tmp_path)
    monkeypatch.setattr(runner, "RESULTS", tmp_path / "test-results")
    monkeypatch.setattr(runner, "require_runner", lambda: None)
    monkeypatch.setattr(runner.time, "sleep", lambda _: None)
    monkeypatch.setenv("CI_TEST_MODE", "pytest")
    monkeypatch.setenv("CI_SPECS_JSON", json.dumps(targets))
    monkeypatch.setenv("GITHUB_RUN_ID", "8")
    calls = []
    monkeypatch.setattr(
        runner.subprocess,
        "run",
        lambda command, **kwargs: calls.append(command) or SimpleNamespace(returncode=0),
    )
    monkeypatch.setattr(runner.subprocess, "check_output", lambda *a, **k: "b" * 40)

    assert runner.main() == 0
    pip_command = next(command for command in calls if "pip" in command)
    assert "backend/requirements-dev.txt" in pip_command
    assert ("backend/core/api/requirements.txt" in pip_command) is expects_backend_install
    assert ("packages/openmates-python" in pip_command) is expects_sdk_install
    first_pytest_command = next(command for command in calls if "pytest" in command)
    if targets:
        assert all(target in first_pytest_command for target in targets)
    else:
        assert "backend/tests" in first_pytest_command


def test_pytest_target_validation_rejects_options_and_traversal():
    import pytest
    from scripts.ci_pytest_targets import validate_pytest_targets

    for target in ("-k", "../backend/tests/test_x.py", "frontend/test_x.py"):
        with pytest.raises(ValueError):
            validate_pytest_targets([target])


def test_pytest_failure_report_preserves_exact_node_ids(tmp_path):
    monkeypatch_report = tmp_path / "report.json"
    monkeypatch_report.write_text(json.dumps({
        "tests": [
            {"nodeid": "backend/tests/test_x.py::test_failed", "outcome": "failed"},
            {"nodeid": "backend/tests/test_x.py::test_passed", "outcome": "passed"},
        ],
        "collectors": [
            {"nodeid": "backend/tests/test_broken.py", "outcome": "failed"},
        ],
    }))
    from scripts.ci_run_tests import pytest_failures

    assert pytest_failures(monkeypatch_report) == [
        "backend/tests/test_x.py::test_failed",
        "backend/tests/test_broken.py",
    ]


def test_daily_pytest_preserves_sdk_gate_after_unit_failure(tmp_path, monkeypatch):
    monkeypatch.setitem(sys.modules, "ci_environment", ci_environment)
    from scripts import ci_run_tests as runner

    monkeypatch.setattr(runner, "ROOT", tmp_path)
    monkeypatch.setattr(runner, "RESULTS", tmp_path / "test-results")
    monkeypatch.setattr(runner, "require_runner", lambda: None)
    monkeypatch.setenv("CI_TEST_MODE", "pytest")
    monkeypatch.setenv("GITHUB_RUN_ID", "7")
    calls = []

    def run(command, **kwargs):
        calls.append(command)
        return SimpleNamespace(returncode=1 if "backend/tests" in command else 0)

    monkeypatch.setattr(runner.subprocess, "run", run)
    monkeypatch.setattr(
        runner.subprocess, "check_output", lambda *args, **kwargs: "a" * 40
    )
    assert runner.main() == 1
    assert any(
        "packages/openmates-python/tests/test_account_import.py" in command
        for command in calls
    )
    assert any(
        "packages/openmates-python/tests/test_account_export.py" in command
        for command in calls
    )
    report = json.loads((runner.RESULTS / "ci-results.json").read_text())
    assert report["success"] is False
    assert [item["exit_code"] for item in report["results"]] == [1, 0]


def test_fixture_cms_auth_uses_generated_credentials_and_checks_identity(monkeypatch):
    monkeypatch.setitem(sys.modules, "ci_environment", ci_environment)
    from scripts import ci_run_tests as runner

    profile = ci_environment.compose_profile("a" * 40)
    environment = profile["services"]["api"]["environment"]
    calls = []

    def request(url, data=None, token=None):
        calls.append((url, data, token))
        if url.endswith("/auth/login"):
            assert data["password"] == environment["DATABASE_ADMIN_PASSWORD"]
            return {"data": {"access_token": "synthetic-access"}}
        assert token == "synthetic-access"
        return {"data": {"email": environment["DATABASE_ADMIN_EMAIL"]}}

    monkeypatch.setattr(runner, "request", request)
    assert runner.cms_admin_token(profile) == "synthetic-access"
    assert len(calls) == 2

    monkeypatch.setattr(runner, "request", lambda *args, **kwargs: {"data": {}})
    import pytest

    with pytest.raises(RuntimeError, match="did not issue"):
        runner.cms_admin_token(profile)


def test_artifact_profile_rejects_application_specs_and_shared_dev(monkeypatch):
    import pytest
    from scripts import ci_coverage
    monkeypatch.setitem(sys.modules, "ci_environment", ci_environment)
    monkeypatch.setitem(sys.modules, "ci_coverage", ci_coverage)
    from scripts import ci_run_tests as runner
    with pytest.raises(ValueError, match="cannot run application"):
        runner.verify_artifact_profile(["tasks-flow.spec.ts"])
    monkeypatch.setattr(runner.socket, "gethostbyname_ex", lambda host: (host, [], ["192.0.2.1"]))
    with pytest.raises(RuntimeError, match="DNS"):
        runner.verify_artifact_profile(["security-reporting-email-proof.spec.ts"])
    monkeypatch.setattr(runner.socket, "gethostbyname_ex", lambda host: (host, [], [runner.SHARED_DEV_SINK]))
    monkeypatch.setattr(runner.socket, "create_connection", lambda *args, **kwargs: SimpleNamespace(close=lambda: None))
    with pytest.raises(RuntimeError, match="HTTPS"):
        runner.verify_artifact_profile(["security-reporting-email-proof.spec.ts"])


def test_artifact_browser_never_starts_stack_web_or_accounts(tmp_path, monkeypatch):
    import pytest
    monkeypatch.setitem(sys.modules, "ci_environment", ci_environment)
    from scripts import ci_run_tests as runner
    monkeypatch.setattr(runner, "playwright_command", lambda: ["/synthetic/node", "/synthetic/playwright/cli.js"])
    web = tmp_path / "web"
    (web / "tests").mkdir(parents=True)
    spec = "security-reporting-email-proof.spec.ts"
    (web / "tests" / spec).write_text("// synthetic artifact")
    results = tmp_path / "results"
    results.mkdir()
    monkeypatch.setattr(runner, "WEB", web)
    monkeypatch.setattr(runner, "RESULTS", results)
    monkeypatch.setattr(runner, "verify_artifact_profile", lambda specs: None)
    monkeypatch.setattr(runner, "provision_account", lambda *args: pytest.fail("Artifact proof must not provision accounts"))
    monkeypatch.setattr(runner.subprocess, "Popen", lambda *args, **kwargs: pytest.fail("Artifact proof must not launch an app server"))
    monkeypatch.setenv("PLAYWRIGHT_TEST_API_URL", "https://shared.invalid")
    def browser(command, **kwargs):
        assert command[:3] == ["/synthetic/node", "/synthetic/playwright/cli.js", "test"]
        assert kwargs["env"]["PLAYWRIGHT_TEST_API_URL"] == "http://localhost:8000"
        Path(kwargs["env"]["PLAYWRIGHT_JSON_OUTPUT_NAME"]).write_text(json.dumps({"stats": {"expected": 1}}))
        return SimpleNamespace(returncode=0)
    from pathlib import Path
    monkeypatch.setattr(runner.subprocess, "run", browser)
    result = runner.run_e2e([spec], artifact=True)
    assert result[0]["exit_code"] == 0
    def partial_browser(command, **kwargs):
        Path(kwargs["env"]["PLAYWRIGHT_JSON_OUTPUT_NAME"]).write_text(json.dumps({"stats": {"expected": 1, "skipped": 1}}))
        return SimpleNamespace(returncode=0)
    monkeypatch.setattr(runner.subprocess, "run", partial_browser)
    incomplete = runner.run_e2e([spec], artifact=True)[0]
    assert incomplete["exit_code"] == 1
    assert incomplete["coverage_complete"] is False
    assert "incomplete" in incomplete["error"]


def test_component_browser_uses_vite_dev_without_backend_or_accounts(tmp_path, monkeypatch):
    import pytest
    from pathlib import Path
    from scripts import ci_coverage

    monkeypatch.setitem(sys.modules, "ci_environment", ci_environment)
    monkeypatch.setitem(sys.modules, "ci_coverage", ci_coverage)
    from scripts import ci_run_tests as runner
    monkeypatch.setattr(runner, "playwright_command", lambda: ["/synthetic/node", "/synthetic/playwright/cli.js"])

    web = tmp_path / "web"
    (web / "tests/components").mkdir(parents=True)
    spec = "components/example.spec.ts"
    (web / "tests" / spec).write_text(ci_coverage.COMPONENT_MARKER)
    results = tmp_path / "results"
    results.mkdir()
    monkeypatch.setattr(runner, "WEB", web)
    monkeypatch.setattr(runner, "RESULTS", results)
    monkeypatch.setattr(
        runner,
        "provision_account",
        lambda *args, **kwargs: pytest.fail("Component mode must not provision accounts"),
    )
    launched = []

    class Process:
        def poll(self):
            return None

        def terminate(self):
            return None

        def wait(self, timeout=None):
            return 0

    def popen(command, **kwargs):
        launched.append(command)
        return Process()

    monkeypatch.setattr(runner.subprocess, "Popen", popen)
    monkeypatch.setattr(runner, "wait_component_web", lambda child: None)
    warmed = []
    monkeypatch.setattr(runner, "warm_component_preview", warmed.append)

    def browser(command, **kwargs):
        assert command[:3] == ["/synthetic/node", "/synthetic/playwright/cli.js", "test"]
        Path(kwargs["env"]["PLAYWRIGHT_JSON_OUTPUT_NAME"]).write_text(
            json.dumps({"stats": {"expected": 1}})
        )
        return SimpleNamespace(returncode=0)

    monkeypatch.setattr(runner.subprocess, "run", browser)
    result = runner.run_e2e([spec], component=True)
    assert result[0]["exit_code"] == 0
    assert len(launched) == 1
    assert launched[0][:4] == ["pnpm", "exec", "vite", "dev"]
    assert warmed == [[spec]]


# contract-test: infrastructure
def test_component_warmup_visits_the_spec_preview_and_fails_loudly(tmp_path, monkeypatch):
    import pytest
    from types import SimpleNamespace

    monkeypatch.setitem(sys.modules, "ci_environment", ci_environment)
    from scripts import ci_run_tests as runner

    web = tmp_path / "web"
    (web / "tests/components").mkdir(parents=True)
    (web / "tests/components/a.spec.ts").write_text(
        "const preview = '/dev/preview/embeds/slides/SlidesEditor';\n"
    )
    (web / "tests/components/b.spec.ts").write_text("const preview = (c) => `/dev/preview/${c}`;\n")
    monkeypatch.setattr(runner, "WEB", web)
    monkeypatch.setattr(runner, "pinned_node", lambda: "/synthetic/node")
    assert runner.component_warmup_route(["components/a.spec.ts"]) == "/dev/preview/embeds/slides/SlidesEditor"
    assert runner.component_warmup_route(["components/b.spec.ts"]) == runner.COMPONENT_WARMUP_DEFAULT_ROUTE
    # A route a template literal continues is skipped for the next complete one.
    (web / "tests/components/c.spec.ts").write_text(
        "const p = (c) => `/dev/preview/embeds/diagrams/DiagramHtmlEmbed${c}`;\n"
        "// also /dev/preview/embeds/diagrams/DiagramHtmlEmbedFullscreen?chrome=0\n"
    )
    assert runner.component_warmup_route(["components/c.spec.ts"]) == "/dev/preview/embeds/diagrams/DiagramHtmlEmbedFullscreen"
    (web / "tests/components/d.spec.ts").write_text("const p = (c) => `/dev/preview/embeds/diagrams/DiagramHtmlEmbed${c}`;\n")
    assert runner.component_warmup_route(["components/d.spec.ts"]) == runner.COMPONENT_WARMUP_DEFAULT_ROUTE

    calls = []

    def run(command, **kwargs):
        calls.append((command, kwargs))
        return SimpleNamespace(returncode=calls[0][0] and len(calls) - 1, stdout="", stderr="")

    monkeypatch.setattr(runner.subprocess, "run", run)
    monkeypatch.setenv("CI_LANE_WEB_RUST_CORE", "true")
    runner.warm_component_preview(["components/a.spec.ts"])
    command, kwargs = calls[0]
    assert command[0] == "/synthetic/node" and command[1] == "-e"
    assert "data-preview-ready=true" in command[2]
    assert command[3] == f"{runner.APP}/dev/preview/embeds/slides/SlidesEditor?chrome=0"
    assert command[4] == "180000" and command[5] == "1"
    assert kwargs["cwd"] == web
    monkeypatch.delenv("CI_LANE_WEB_RUST_CORE")
    with pytest.raises(RuntimeError, match="did not reach data-preview-ready=true"):
        runner.warm_component_preview(["components/a.spec.ts"])
    assert calls[1][0][5] == "0"


def test_reserved_account_policy_is_read_from_candidate_without_import(tmp_path, monkeypatch):
    monkeypatch.setitem(sys.modules, "ci_environment", ci_environment)
    from scripts import ci_run_tests as runner
    (tmp_path / "scripts").mkdir()
    (tmp_path / "scripts/run_tests.py").write_text(
        "raise RuntimeError('old dispatcher must not execute')\n"
        "RESERVED_PLAYWRIGHT_ACCOUNTS_BY_SPEC = {'security.spec.ts': 18}\n"
    )
    monkeypatch.setattr(runner, "ROOT", tmp_path)
    assert runner.reserved_account_slot("security.spec.ts") == 18
    assert runner.reserved_account_slot("ordinary.spec.ts") == 1


def test_mixed_browser_batch_uses_three_private_dm_accounts_without_identity_overlap(tmp_path, monkeypatch):
    from pathlib import Path
    monkeypatch.setitem(sys.modules, "ci_environment", ci_environment)
    from scripts import ci_run_tests as runner
    monkeypatch.setattr(runner, "playwright_command", lambda: ["/synthetic/node", "/synthetic/playwright/cli.js"])

    web = tmp_path / "web"
    (web / "tests").mkdir(parents=True)
    specs = ["ordinary-before.spec.ts", "teams-direct-chat.spec.ts", "storage-capacity-replay.spec.ts", "telemetry-proxy-api.spec.ts"]
    for spec in specs:
        (web / "tests" / spec).write_text("// isolated browser test\n")
    results = tmp_path / "results"
    results.mkdir()
    compose_path = tmp_path / "compose.json"
    compose_path.write_text(json.dumps({"services": {"api": {"environment": {"SIGNUP_TEST_EMAIL_DOMAINS": "example.com"}}}}))
    monkeypatch.setattr(runner, "WEB", web)
    monkeypatch.setattr(runner, "RESULTS", results)
    monkeypatch.setattr(runner, "COMPOSE_PATH", compose_path)
    monkeypatch.setattr(runner, "wait_web", lambda child: None)
    calls = []
    environments = []
    capacity_starts = []

    class Process:
        def terminate(self): pass
        def wait(self, timeout=None): return 0

    monkeypatch.setattr(runner.subprocess, "Popen", lambda *args, **kwargs: Process())

    def provision(slot, *, identity_index, admin=False):
        calls.append((slot, identity_index, admin))
        return {
            "OPENMATES_TEST_ACCOUNT_EMAIL": f"ci-{identity_index}@example.com",
            "OPENMATES_TEST_ACCOUNT_PASSWORD": f"password-{identity_index}",
            "OPENMATES_TEST_ACCOUNT_OTP_KEY": f"otp-{identity_index}",
        }

    def browser(command, **kwargs):
        env = kwargs["env"]
        environments.append(env)
        Path(env["PLAYWRIGHT_JSON_OUTPUT_NAME"]).write_text(json.dumps({"stats": {"expected": 1}}))
        return SimpleNamespace(returncode=0)

    monkeypatch.setattr(runner, "provision_account", provision)
    monkeypatch.setattr(runner.subprocess, "run", browser)
    monkeypatch.setattr(runner, "run_isolated_legacy_claim_probe", lambda: None)
    monkeypatch.setattr(runner, "activate_isolated_recovery_epoch", lambda: {"protocol_epoch": "test"})
    monkeypatch.setattr(runner, "run_storage_capacity", lambda *, identity_start, **kwargs:
                        capacity_starts.append(identity_start) or {"suite": "storage-capacity", "exit_code": 0})
    receipts = runner.run_e2e(specs)
    assert calls == [(14, 0, False), (15, 1, False), (14, 2, False), (15, 3, False), (16, 4, False), (14, 5, False), (15, 6, False), (14, 7, True), (15, 8, False)]
    browser_receipts = [item for item in receipts if "accounts" in item]
    assert [len(item["accounts"]["identity_hashes"]) for item in browser_receipts] == [2, 3, 2, 2]
    assert len({identity for item in browser_receipts for identity in item["accounts"]["identity_hashes"]}) == 9
    assert capacity_starts == [9]
    assert environments[1]["OPENMATES_TEST_ACCOUNT_3_EMAIL"] == "ci-4@example.com"
    assert environments[1]["OPENMATES_TEST_ACCOUNT_3_OTP_KEY"] == "otp-4"
    assert "OPENMATES_TEST_ACCOUNT_3_EMAIL" not in environments[0]
    assert "OPENMATES_TEST_ACCOUNT_3_EMAIL" not in environments[2]


def test_inherited_legacy_credentials_fail_before_account_setup(monkeypatch):
    import pytest
    monkeypatch.setitem(sys.modules, "ci_environment", ci_environment)
    from scripts import ci_run_tests as runner
    monkeypatch.setenv("TEST_ACCOUNT1", "synthetic-forbidden")
    with pytest.raises(RuntimeError, match="Inherited test credentials"):
        runner.reject_inherited_accounts()


def fresh_fixture_for_sdk_transport(tmp_path, runner, monkeypatch):
    import base64
    import hashlib
    root = tmp_path / "ci-private"
    root.mkdir(mode=0o700)
    state = root / ("state-14-" + "a" * 16)
    state.mkdir(mode=0o700)
    email = "ci-synthetic@example.com"
    session = {"apiUrl": runner.API, "sessionId": "synthetic-session", "wsToken": None,
               "cookies": {"auth_refresh_token": "synthetic-cookie"},
               "masterKeyStorage": "file", "masterKeyExportedB64": base64.b64encode(bytes([7]) * 32).decode(),
               "hashedEmail": base64.b64encode(hashlib.sha256(email.encode()).digest()).decode(),
               "userEmailSalt": "synthetic-salt", "createdAt": 12345, "activeTeamId": None}
    path = state / "session.json"
    path.write_text(json.dumps(session))
    path.chmod(0o600)
    monkeypatch.setattr(runner, "COMPOSE_PATH", root / "compose.json")
    return {"OPENMATES_STATE_DIR": str(state), "OPENMATES_TEST_ACCOUNT_EMAIL": email}


def test_fresh_sdk_key_uses_private_session_and_bounded_lifetime(monkeypatch, tmp_path):
    monkeypatch.setenv("OPENMATES_CI_NODE", "/tmp/openmates-ci-node-Synthetic/node")
    monkeypatch.setitem(sys.modules, "ci_environment", ci_environment)
    from scripts import ci_run_tests as runner
    import pytest
    monkeypatch.setattr(runner, "require_runner", lambda: None)
    account = fresh_fixture_for_sdk_transport(tmp_path, runner, monkeypatch)
    monkeypatch.setattr(runner.time, "sleep", lambda seconds: None)

    calls = []
    def run(command, **kwargs):
        calls.append((command, kwargs))
        return SimpleNamespace(returncode=0, stdout=json.dumps({"api_key":"sk-api-synthetic", "sessionUpdate":{"cookies":{"auth_refresh_token":"synthetic-refreshed"},"wsToken":None}}))
    monkeypatch.setattr(runner.subprocess, "run", run)
    account["OPENMATES_TEST_ACCOUNT_OTP_KEY"] = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
    assert runner.provision_api_key(account) == "sk-api-synthetic"
    command, kwargs = calls[0]
    assert kwargs["env"]["OPENMATES_STATE_DIR"] != account["OPENMATES_STATE_DIR"]
    assert len(kwargs["env"]["OPENMATES_CI_SENSITIVE_TOTP_CODE"]) == 6
    assert "client.verifyTotpForCurrentSession" in command[3]
    assert "client.createApiKey" in command[3]
    assert "FIXTURE_CREDIT_LIMIT = 1000" in command[3] and "expiresAt:" in command[3]
    assert kwargs["capture_output"] is True
    assert "d.api_key_id === result.key.id && d.machine_identifier === deviceId" in command[3]
    assert "api.chats.list({limit: 1})" in command[3]
    assert "chats.send" not in command[3]
    monkeypatch.setattr(runner.subprocess, "run", lambda *a, **k: SimpleNamespace(returncode=1))
    with pytest.raises(RuntimeError, match="no shared-key fallback"):
        runner.provision_api_key(account)


def test_signup_pacing_respects_real_rate_limit(monkeypatch):
    monkeypatch.setitem(sys.modules, "ci_environment", ci_environment)
    from scripts import ci_run_tests as runner
    monkeypatch.setattr(runner, "_last_signup_started", None)
    now = [100.0]
    sleeps = []
    monkeypatch.setattr(runner.time, "monotonic", lambda: now[0])
    def sleep(delay):
        sleeps.append(delay)
        now[0] += delay
    monkeypatch.setattr(runner.time, "sleep", sleep)
    for _ in range(6):
        runner.pace_signup()
    assert sleeps == [15] * 5
    assert now[0] - 100 >= 60


def test_later_harness_failure_preserves_completed_results(tmp_path, monkeypatch):
    monkeypatch.setitem(sys.modules, "ci_environment", ci_environment)
    from scripts import ci_run_tests as runner
    monkeypatch.setattr(runner, "verify_pinned_node_runtime", lambda: None)
    monkeypatch.setattr(runner, "require_runner", lambda: None)
    monkeypatch.setattr(runner, "RESULTS", tmp_path)
    monkeypatch.setenv("CI_TEST_MODE", "e2e")
    monkeypatch.setenv("GITHUB_RUN_ID", "unit-fixture")
    monkeypatch.setenv("CI_SPECS_JSON", '["first.spec.ts","second.spec.ts"]')
    monkeypatch.setattr(runner.subprocess, "check_output", lambda *a, **k: "a" * 40)
    def fail(specs, *, artifact, component, results):
        results.append({"spec": specs[0], "exit_code": 0})
        raise RuntimeError("second account fixture failed")
    monkeypatch.setattr(runner, "run_e2e", fail)
    assert runner.main() == 1
    report = json.loads((tmp_path / "ci-results.json").read_text())
    assert report["results"] == [{"spec":"first.spec.ts", "exit_code":0}]
    assert report["success"] is False


def test_proof_dimensions_use_full_canonical_frame(monkeypatch):
    monkeypatch.setitem(sys.modules, "ci_environment", ci_environment)
    from scripts import ci_run_tests as runner

    for profile, expected in (("web-phone", {"width": 390, "height": 844}),
                              ("web-laptop", {"width": 1440, "height": 900})):
        monkeypatch.setenv("PLAYWRIGHT_PROOF_VIDEO_PROFILE", profile)
        monkeypatch.setenv("PLAYWRIGHT_VIDEO_HEIGHT", "630")
        monkeypatch.setenv("PLAYWRIGHT_VIDEO_WIDTH", "390")
        assert runner.configure_proof_dimensions() == expected
        assert runner.os.environ["PLAYWRIGHT_VIDEO_HEIGHT"] == str(expected["height"])
        assert runner.os.environ["PLAYWRIGHT_VIDEO_WIDTH"] == str(expected["width"])


def test_proof_dimensions_reject_unknown_profile(monkeypatch):
    import pytest
    monkeypatch.setitem(sys.modules, "ci_environment", ci_environment)
    from scripts import ci_run_tests as runner

    monkeypatch.setenv("PLAYWRIGHT_PROOF_VIDEO_PROFILE", "unknown")
    with pytest.raises(ValueError, match="Unsupported"):
        runner.configure_proof_dimensions()


def test_fresh_credit_fixture_uses_real_gift_and_rejects_wrong_balance(tmp_path, monkeypatch):
    monkeypatch.setenv("OPENMATES_CI_NODE", "/tmp/openmates-ci-node-Synthetic/node")
    import pytest
    monkeypatch.setitem(sys.modules, "ci_environment", ci_environment)
    from scripts import ci_run_tests as runner
    monkeypatch.setattr(runner, "require_runner", lambda: None)
    account = fresh_fixture_for_sdk_transport(tmp_path, runner, monkeypatch)

    monkeypatch.setattr(runner, "ROOT", tmp_path)
    internal = tmp_path / "frontend/packages/openmates-cli/dist/cli-internal-client.js"
    internal.parent.mkdir(parents=True)
    internal.write_text("", encoding="utf-8")
    calls = []
    def run(command, **kwargs):
        calls.append((command, kwargs))
        return SimpleNamespace(returncode=0, stdout=json.dumps({"credits": runner.FIXTURE_CREDITS, "sessionUpdate":{"cookies":{"auth_refresh_token":"synthetic-refreshed"},"wsToken":None}}))
    monkeypatch.setattr(runner.subprocess, "run", run)
    assert runner.accept_fixture_credits(account) == 1000
    command, kwargs = calls[0]
    assert "/v1/auth/accept-gift" in command[3]
    assert command[4] == internal.as_uri()
    assert "client.getSession().cookies" in command[3]
    assert kwargs["env"]["OPENMATES_STATE_DIR"] != account["OPENMATES_STATE_DIR"]
    assert kwargs["capture_output"] is True
    monkeypatch.setattr(runner.subprocess, "run", lambda *a, **k: SimpleNamespace(returncode=0, stdout='{"credits": 0}'))
    with pytest.raises(RuntimeError, match="balance mismatch"):
        runner.accept_fixture_credits(account)


def test_session_client_entry_matches_the_subject_cli_build(tmp_path, monkeypatch):
    """The newer harness must serve older subjects that predate the CLI-internal entry."""
    monkeypatch.setitem(sys.modules, "ci_environment", ci_environment)
    from scripts import ci_run_tests as runner
    monkeypatch.setattr(runner, "ROOT", tmp_path)
    dist = tmp_path / "frontend/packages/openmates-cli/dist"
    dist.mkdir(parents=True)
    with pytest.raises(RuntimeError, match="no first-party session client entry"):
        runner.cli_session_client_entry()
    (dist / "index.js").write_text("", encoding="utf-8")
    assert runner.cli_session_client_entry() == (dist / "index.js").as_uri()
    (dist / "cli-internal-client.js").write_text("", encoding="utf-8")
    assert runner.cli_session_client_entry() == (dist / "cli-internal-client.js").as_uri()


def test_failure_diagnostics_are_separate_and_do_not_run_an_application(tmp_path, monkeypatch):
    monkeypatch.setitem(sys.modules, "ci_environment", ci_environment)
    from scripts import ci_run_tests as runner
    calls = []
    monkeypatch.setattr(runner.subprocess, "run", lambda command, **kw: calls.append((command, kw)) or SimpleNamespace(returncode=0))
    runner.capture_failed_spec_diagnostics(2)
    command, options = calls[0]
    assert command[-1] == "logs"
    assert options["env"]["CI_DIAGNOSTIC_LABEL"] == "spec-2"
    assert options["timeout"] == 90
    assert options["capture_output"] is True


def test_rust_data_layer_fixtures_never_touch_directus(monkeypatch):
    """The step environment lacks CI_DATA_LAYER; the profile alone selects the route."""
    monkeypatch.setitem(sys.modules, "ci_environment", ci_environment)
    monkeypatch.delenv("CI_DATA_LAYER", raising=False)
    from scripts import ci_data_layer
    from scripts import ci_run_tests as runner

    profile = ci_environment.compose_profile("a" * 40)
    ci_data_layer.apply_profile(profile, ci_data_layer.build_plan(), "/src")
    tokens = profile["services"]["data-layer"]["environment"]
    calls = []
    monkeypatch.setattr(runner, "request", lambda url, data=None, token=None: calls.append((url, data, token)) or {"data": []})
    monkeypatch.setattr(runner, "cms_admin_token", lambda _: pytest.fail("Directus login started"))
    store = runner.FixtureStore(profile)
    store.request("/items/invite_codes", {"code": "SYNTHETIC"})
    store.request("/items/gift_cards", {"code": "SYNTHETIC"})
    store.request("/users?limit=2")
    assert calls == [
        ("http://localhost:8073/items/invite_codes", {"code": "SYNTHETIC"}, tokens["OPENMATES_DATA_ITEMS_WRITE_TOKEN"]),
        ("http://localhost:8073/internal/v1/billing-items/gift_cards", {"code": "SYNTHETIC"},
         tokens["OPENMATES_DATA_BILLING_ITEMS_WRITE_TOKEN"]),
        ("http://localhost:8073/users?limit=2", None, tokens["OPENMATES_DATA_ITEMS_TOKEN"]),
    ]


def test_billing_only_data_layer_keeps_fixtures_on_directus(monkeypatch):
    """Private-cloud Directus runs carry a billing-only data layer; Directus still runs."""
    monkeypatch.setitem(sys.modules, "ci_environment", ci_environment)
    from scripts import ci_data_layer
    from scripts import ci_run_tests as runner
    from scripts.ci_rust_billing import configure_rust_billing, remove_rust_billing

    profile = ci_environment.compose_profile("a" * 40)
    configure_rust_billing(profile["services"], Path(runner.__file__).resolve().parents[1], "synthetic-password")
    assert "data-layer" in profile["services"]
    monkeypatch.setattr(runner, "cms_admin_token", lambda _: "synthetic-admin")
    calls = []
    monkeypatch.setattr(runner, "request", lambda url, data=None, token=None: calls.append((url, data, token)) or {"data": []})
    runner.FixtureStore(profile).request("/items/invite_codes", {"code": "SYNTHETIC"})
    assert calls == [("http://localhost:8055/items/invite_codes", {"code": "SYNTHETIC"}, "synthetic-admin")]

    remove_rust_billing(profile["services"])
    ci_data_layer.apply_profile(profile, ci_data_layer.build_plan(), "/src")
    assert runner.rust_data_layer(profile) is True
