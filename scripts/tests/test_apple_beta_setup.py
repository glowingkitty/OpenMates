"""Verify TestFlight metadata preparation and its boundary with submission."""
# contract-test-file: tooling

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import _apple_beta_setup_remote as beta  # noqa: E402
import apple_no_delete_guard as guard  # noqa: E402


class Store:
    def __init__(self):
        self.changes = []
        self.groups = []
        self.info = {"description": "Existing description", "locale": "en-US"}
        self.review = {"contactFirstName": "Existing name", "contactLastName": "Existing last name",
                       "contactPhone": "Existing contact value", "contactEmail": "existing@example.org"}

    def list(self, path, *, query=None):
        if path == "apps":
            assert query == {"filter[bundleId]": beta.BUNDLE}
            return [{"id": "app", "attributes": {"primaryLocale": "en-US"}}]
        if path.endswith("/betaGroups"):
            return self.groups
        if path.endswith("/betaAppLocalizations"):
            return [{"id": "info", "attributes": self.info}]
        return []

    def request(self, path):
        assert path == "apps/app/betaAppReviewDetail"
        return {"data": {"id": "review", "attributes": self.review}}

    def change(self, kind, attributes, *, resource_id=None, app_id=None):
        self.changes.append((kind, attributes))
        if kind == "betaAppLocalizations":
            assert resource_id == "info"
            self.info.update(attributes)
        elif kind == "betaAppReviewDetails":
            assert resource_id == "review"
            self.review.update(attributes)
        else:
            assert kind == "betaGroups" and app_id == "app"
            self.groups.append({"attributes": attributes})


def test_setup_preserves_existing_info_and_never_submits_or_reveals_review_credentials():
    store = Store()
    fields = {"createGroup": True, "description": "Proposed description", "feedbackEmail": "feedback@example.org",
              "notes": "Review instructions", "demoAccountName": "review@example.org", "demoAccountPassword": "fixture-password"}
    report = beta.prepare(store, "", fields)
    assert store.info["description"] == "Existing description"
    assert report["test_information"]["en-US"]["feedbackEmail"]
    assert report["review_information"]["demoAccountRequired"]
    assert report["event_group"] == [{"public_link_enabled": False}]
    assert [kind for kind, _ in store.changes] == ["betaAppLocalizations", "betaAppReviewDetails", "betaGroups"]
    assert all(value not in json.dumps(report) for value in ("review@example.org", "fixture-password", "Existing name"))
    assert "contactFirstName" not in store.changes[1][1]
    assert "contactPhone" not in store.changes[1][1]
    beta.prepare(store, "", {"createGroup": True})
    assert len(store.changes) == 3


def test_missing_owner_contact_does_not_prevent_preparing_public_metadata():
    store = Store()
    store.review.clear()
    report = beta.prepare(store, "", {"notes": "Draft notes", "createGroup": True})
    assert report["review_update_pending_contact"] == list(beta.CONTACT_FIELDS)
    assert [kind for kind, _ in store.changes] == ["betaGroups"]


@pytest.mark.parametrize("fields", [
    {"demoAccountPassword": "fixture-password"},
    {"createGroup": False},
    {"contactPhone": "protected"},
    {"submit": True},
])
def test_request_rejects_partial_credentials_and_fields_outside_beta_preparation(fields):
    with pytest.raises(ValueError):
        beta.validate({"build": "", "fields": fields, "signing": {}})


def test_guard_accepts_only_the_fixed_beta_helper_under_the_filesystem_write_ban(monkeypatch):
    monkeypatch.setattr(guard, "require_unlatched", lambda: None)
    command = guard.beta_setup_command()
    assert "(deny file-write*)" in command
    guard.require_safe_operation("testflight-beta-setup")
    guard.require_safe_command(command)
    with pytest.raises(guard.UnsupportedRemoteOperation):
        guard.require_safe_command(command + " --submit")


@pytest.mark.parametrize("auto_submits", [False, True])
def test_submission_links_only_the_event_group_and_does_not_duplicate_review(auto_submits):
    class SubmissionStore:
        group = []
        state = None
        posts = []

        def request(self, path, *, method="GET", data=None):
            if method == "GET":
                assert path == "builds/iphone/betaAppReviewSubmission"
                if self.state is None:
                    raise beta.ApiError(404, "absent")
                return {"data": {"attributes": {"betaReviewState": self.state}}}
            self.posts.append(path)
            if path == "betaGroups/event/relationships/builds":
                assert data == [{"type": "builds", "id": "iphone"}]
                self.group = [{"id": "iphone"}]
                if auto_submits:
                    self.state = "WAITING_FOR_REVIEW"
            else:
                assert path == "betaAppReviewSubmissions"
                assert data["relationships"]["build"]["data"]["id"] == "iphone"
                self.state = "WAITING_FOR_REVIEW"

        def list(self, path):
            assert path == "betaGroups/event/relationships/builds"
            return self.group

    store = SubmissionStore()
    build = {"id": "iphone", "attributes": {"processingState": "VALID", "buildAudienceType": "APP_STORE_ELIGIBLE"}}
    detail = {"attributes": {"externalBuildState": "READY_FOR_BETA_SUBMISSION", "autoNotifyEnabled": False}}
    assert beta.submit_build(store, build, detail, "event") == "WAITING_FOR_REVIEW"
    assert beta.submit_build(store, build, detail, "event") == "WAITING_FOR_REVIEW"
    assert store.posts == ["betaGroups/event/relationships/builds"] + ([] if auto_submits else ["betaAppReviewSubmissions"])
    build["attributes"]["buildAudienceType"] = "INTERNAL_ONLY"
    with pytest.raises(RuntimeError, match="eligible"):
        beta.submit_build(store, build, detail, "event")


def test_public_link_opens_only_the_event_group_at_apples_tester_maximum():
    store = Store()
    store.groups = [{"id": "internal", "attributes": {"name": beta.GROUP, "isInternalGroup": True}},
                    {"id": "event", "attributes": {"name": beta.GROUP, "isInternalGroup": False, "publicLinkEnabled": False}}]
    patched = []

    def change(kind, attributes, *, resource_id=None, app_id=None):
        assert kind == "betaGroups" and resource_id == "event"
        patched.append(attributes)
        store.groups[1]["attributes"].update(attributes, publicLink="https://testflight.apple.com/join/EXAMPLE1")

    store.change = change
    report = beta.prepare(store, "", {"publicLink": True})
    assert patched == [{"publicLinkEnabled": True, "publicLinkLimitEnabled": True, "publicLinkLimit": 10000}]
    assert report["public_link"] == [{"url": "https://testflight.apple.com/join/EXAMPLE1", "limit_enabled": True, "limit": 10000}]
    beta.prepare(store, "", {"publicLink": True})
    assert len(patched) == 1


def test_public_link_requires_the_event_group():
    with pytest.raises(RuntimeError):
        beta.prepare(Store(), "", {"publicLink": True})
