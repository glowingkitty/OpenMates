"""Prepare OpenMates beta metadata using the Mac's existing App Store Connect key."""

import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from _apple_asc_auth import app_store_connect_jwt

BUNDLE = "org.openmates.app"
GROUP = "40C3 testers"
APPLE_API = "https://api.appstoreconnect.apple.com/v1/"
INFO_FIELDS = ("description", "feedbackEmail", "marketingUrl", "privacyPolicyUrl")
CONTACT_FIELDS = ("contactFirstName", "contactLastName", "contactEmail", "contactPhone")
REVIEW_FIELDS = ("notes", "demoAccountName", "demoAccountPassword")
OTHER_FIELDS = ("createGroup", "publicLink", "contactEmail", "whatsNew", "submitVersion")
# Apple's maximum number of external testers per app; the public link uses all of it (owner, 22 Dec).
PUBLIC_LINK_LIMIT = 10000
PLATFORMS = ("IOS", "MAC_OS")
KEY_ID = re.compile(r"[a-zA-Z0-9-]{1,64}")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """Keep the signing token and review credentials on Apple's API host."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class ApiError(RuntimeError):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


class Api:
    def __init__(self, token):
        self.token = token
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())

    def request(self, path, *, query=None, method="GET", data=None):
        url = APPLE_API + path
        if query:
            url += "?" + urllib.parse.urlencode(query)
        request = urllib.request.Request(
            url, method=method, data=json.dumps({"data": data}).encode() if data is not None else None,
            headers={"Authorization": "Bearer " + self.token, "Content-Type": "application/json"},
        )
        try:
            with self.opener.open(request, timeout=20) as response:
                body = response.read(2_000_001)
        except urllib.error.HTTPError as error:
            details = json.loads(error.read(65536)) if error.headers.get_content_type() == "application/json" else {}
            codes = [item.get("code", "") for item in details.get("errors", [])]
            safe_codes = ", ".join(code for code in codes if re.fullmatch(r"[A-Z0-9_.-]{1,80}", code))
            raise ApiError(error.code, f"Apple API {method} {path.split('/')[-1]} returned HTTP {error.code} {safe_codes}".strip()) from None
        if len(body) > 2_000_000:
            raise RuntimeError("Unexpected App Store Connect response size")
        return json.loads(body) if body else {}

    def list(self, path, *, query=None):
        document = self.request(path, query={"limit": 200, **(query or {})})
        if document.get("links", {}).get("next"):
            raise RuntimeError("More App Store Connect entries than this operation expects")
        return document["data"]

    def change(self, kind, attributes, *, resource_id=None, app_id=None):
        data = {"type": kind, "attributes": attributes}
        if resource_id:
            data["id"] = resource_id
            return self.request(f"{kind}/{resource_id}", method="PATCH", data=data)
        data["relationships"] = {"app": {"data": {"type": "apps", "id": app_id}}}
        return self.request(kind, method="POST", data=data)


def validate(request):
    if not isinstance(request, dict) or not {"build", "fields", "signing"} <= set(request) <= {"build", "fields", "signing", "platform"}:
        raise ValueError("Invalid beta metadata request")
    if request.get("platform", "IOS") not in PLATFORMS:
        raise ValueError("Unknown TestFlight platform")
    build = request["build"]
    fields = request["fields"]
    if not isinstance(build, str) or (build and not re.fullmatch(r"[0-9]{1,12}", build)):
        raise ValueError("Expected a numeric iPhone build number")
    if not isinstance(fields, dict) or fields.keys() - set(INFO_FIELDS + REVIEW_FIELDS + OTHER_FIELDS):
        raise ValueError("Unexpected beta metadata field")
    for key, value in fields.items():
        if key in ("createGroup", "publicLink"):
            if value is not True:
                raise ValueError("External group creation and the public link require true")
        elif not isinstance(value, str) or not value.strip() or len(value) > 4000:
            raise ValueError("Invalid beta metadata field value")
    if ("demoAccountName" in fields) != ("demoAccountPassword" in fields):
        raise ValueError("Reviewer email and password must be supplied together")
    if "whatsNew" in fields and not build:
        raise ValueError("What to Test needs an exact iPhone build")
    if "submitVersion" in fields and (not build or set(fields) != {"submitVersion"}
                                      or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", fields["submitVersion"])):
        raise ValueError("Submission needs the exact iPhone version and build as a separate operation")
    signing = request["signing"]
    keys = ("api_key_path", "api_key_id", "api_issuer_id")
    if not isinstance(signing, dict) or set(signing) != set(keys) or not all(isinstance(signing[key], str) for key in keys):
        raise ValueError("Invalid App Store Connect signing settings")
    path = Path(signing["api_key_path"]).expanduser().resolve()
    roots = (Path.home() / ".appstoreconnect", Path.home() / "private_keys")
    if path.suffix != ".p8" or not path.is_file() or not any(path.is_relative_to(root) for root in roots):
        raise ValueError("App Store Connect key is outside the Mac signing key directories")
    if not all(KEY_ID.fullmatch(signing[key]) for key in keys[1:]):
        raise ValueError("Invalid App Store Connect signing identifiers")
    return build, fields, (str(path), signing["api_key_id"], signing["api_issuer_id"]), request.get("platform", "IOS")


def submission_status(api, build_id):
    try:
        submission = api.request(f"builds/{build_id}/betaAppReviewSubmission").get("data")
    except ApiError as error:
        if error.status != 404:
            raise
        return None
    return submission["attributes"].get("betaReviewState") if submission else None


def submit_build(api, build, detail, group_id):
    build_id = build["id"]
    attributes = build["attributes"]
    if attributes.get("processingState") != "VALID" or attributes.get("buildAudienceType") != "APP_STORE_ELIGIBLE" or attributes.get("expired"):
        raise RuntimeError("The exact build is not processed and eligible for external testing")
    ready = {"WAITING_FOR_REVIEW", "IN_REVIEW", "APPROVED"}
    status = submission_status(api, build_id)
    if status not in ready and (status is not None or detail["attributes"].get("externalBuildState") != "READY_FOR_BETA_SUBMISSION"):
        raise RuntimeError("Apple does not report this build ready for initial beta submission")
    if detail["attributes"].get("autoNotifyEnabled") is not False:
        api.change("buildBetaDetails", {"autoNotifyEnabled": False}, resource_id=detail["id"])
    group_builds = f"betaGroups/{group_id}/relationships/builds"
    if not any(item["id"] == build_id for item in api.list(group_builds)):
        api.request(group_builds, method="POST", data=[{"type": "builds", "id": build_id}])
        if not any(item["id"] == build_id for item in api.list(group_builds)):
            raise RuntimeError("Apple has not confirmed the event group assignment")
    status = submission_status(api, build_id)
    if status not in ready:
        try:
            api.request("betaAppReviewSubmissions", method="POST", data={
                "type": "betaAppReviewSubmissions",
                "relationships": {"build": {"data": {"type": "builds", "id": build_id}}},
            })
        except ApiError as error:
            if error.status != 409:
                raise
            if submission_status(api, build_id) not in ready:
                raise
        status = submission_status(api, build_id)
    if status not in ready:
        raise RuntimeError("Apple has not confirmed the beta review submission")
    return status


def build_summary(api, app_id, number, locale, whats_new, submission=None, platform="IOS"):
    query = {"filter[app]": app_id, "filter[version]": number, "include": "preReleaseVersion"}
    builds = api.request("builds", query=query)
    ios_versions = {item["id"]: item["attributes"]["version"] for item in builds.get("included", [])
                    if item["type"] == "preReleaseVersions" and item["attributes"]["platform"] == platform}
    for build in builds["data"]:
        release = build["relationships"]["preReleaseVersion"]["data"]["id"]
        if release not in ios_versions:
            continue
        attributes = build["attributes"]
        details = api.request(f"builds/{build['id']}/buildBetaDetail")["data"]
        detail = details["attributes"]
        localization_path = f"builds/{build['id']}/betaBuildLocalizations"
        localizations = api.list(localization_path)
        if whats_new:
            if attributes.get("buildAudienceType") == "INTERNAL_ONLY" or attributes.get("expired"):
                raise RuntimeError("What to Test requires an active external-capable build")
            localized = next((item for item in localizations if item["attributes"]["locale"] == locale), None)
            if localized is None:
                raise RuntimeError("Set the initial What to Test localization through the TestFlight upload")
            api.change("betaBuildLocalizations", {"whatsNew": whats_new}, resource_id=localized["id"])
            localizations = api.list(localization_path)
        result = {"number": number, "version": ios_versions[release], "processing": attributes.get("processingState"),
                "audience": attributes.get("buildAudienceType"), "expired": attributes.get("expired"),
                "non_exempt_encryption": attributes.get("usesNonExemptEncryption"),
                "external_state": detail.get("externalBuildState"),
                "what_to_test": {item["attributes"]["locale"]: bool(item["attributes"].get("whatsNew"))
                                 for item in localizations}}
        if submission:
            version, group_id = submission
            if ios_versions[release] != version or not result["what_to_test"].get(locale):
                raise RuntimeError("The build version or its What to Test localization does not match")
            result["beta_review_state"] = submit_build(api, build, details, group_id)
        return result
    if submission:
        raise RuntimeError("Apple does not list the exact iPhone build")
    return {"number": number, "found": False}


def enable_public_link(api, groups):
    """Open the event group to anyone with the link, up to Apple's tester maximum."""
    event_groups = [item for item in groups if item["attributes"]["isInternalGroup"] is False
                    and item["attributes"]["name"] == GROUP]
    if len(event_groups) != 1:
        raise RuntimeError("The event group must exist exactly once before its public link is enabled")
    attributes = event_groups[0]["attributes"]
    wanted = {"publicLinkEnabled": True, "publicLinkLimitEnabled": True, "publicLinkLimit": PUBLIC_LINK_LIMIT}
    if any(attributes.get(key) != value for key, value in wanted.items()):
        api.change("betaGroups", wanted, resource_id=event_groups[0]["id"])


def prepare(api, build, fields, platform="IOS"):
    [app] = api.list("apps", query={"filter[bundleId]": BUNDLE})
    app_id = app["id"]
    locale = app["attributes"]["primaryLocale"]
    groups_path = f"apps/{app_id}/betaGroups"
    localizations_path = f"apps/{app_id}/betaAppLocalizations"
    review_path = f"apps/{app_id}/betaAppReviewDetail"
    groups = api.list(groups_path)
    localizations = api.list(localizations_path)
    existing = next((item for item in localizations if item["attributes"]["locale"] == locale), None)
    review = api.request(review_path)["data"]
    info_patch = {key: fields[key] for key in INFO_FIELDS if key in fields
                  and (existing is None or not existing["attributes"].get(key))}
    if info_patch:
        if existing:
            api.change("betaAppLocalizations", info_patch, resource_id=existing["id"])
        else:
            api.change("betaAppLocalizations", {"locale": locale, **info_patch}, app_id=app_id)
        localizations = api.list(localizations_path)
    review_patch = {key: fields[key] for key in REVIEW_FIELDS if key in fields}
    if fields.get("contactEmail") and not review["attributes"].get("contactEmail"):
        review_patch["contactEmail"] = fields["contactEmail"]
    if "demoAccountName" in review_patch:
        review_patch["demoAccountRequired"] = True
    missing_contact = [key for key in CONTACT_FIELDS if not review_patch.get(key, review["attributes"].get(key))]
    if review_patch and not missing_contact:
        api.change("betaAppReviewDetails", review_patch, resource_id=review["id"])
        review = api.request(review_path)["data"]
    if fields.get("createGroup") and not any(
        item["attributes"]["name"] == GROUP and item["attributes"]["isInternalGroup"] is False for item in groups
    ):
        api.change("betaGroups", {"name": GROUP, "isInternalGroup": False, "publicLinkEnabled": False}, app_id=app_id)
        groups = api.list(groups_path)
    if fields.get("publicLink"):
        enable_public_link(api, groups)
        groups = api.list(groups_path)

    review_fields = CONTACT_FIELDS + REVIEW_FIELDS + ("demoAccountRequired",)
    report = {
        "primary_locale": locale,
        "external_group_count": sum(item["attributes"]["isInternalGroup"] is False for item in groups),
        "event_group": [{"public_link_enabled": item["attributes"].get("publicLinkEnabled")}
                        for item in groups if item["attributes"]["isInternalGroup"] is False
                        and item["attributes"]["name"] == GROUP],
        "test_information": {item["attributes"]["locale"]: {key: bool(item["attributes"].get(key)) for key in INFO_FIELDS}
                             for item in localizations},
        "review_information": {key: bool(review["attributes"].get(key)) for key in review_fields},
    }
    # The public TestFlight link is meant to be shared, so its URL may be reported.
    report["public_link"] = [{"url": item["attributes"].get("publicLink"),
                              "limit_enabled": item["attributes"].get("publicLinkLimitEnabled"),
                              "limit": item["attributes"].get("publicLinkLimit")}
                             for item in groups if item["attributes"]["isInternalGroup"] is False
                             and item["attributes"]["name"] == GROUP and item["attributes"].get("publicLinkEnabled")]
    if review_patch and missing_contact:
        report["review_update_pending_contact"] = missing_contact
    try:
        declarations = api.list("appEncryptionDeclarations", query={"filter[app]": app_id})
        fields_to_report = ("platform", "usesEncryption", "exempt", "containsProprietaryCryptography",
                            "containsThirdPartyCryptography", "availableOnFrenchStore", "appEncryptionDeclarationState")
        report["encryption_declarations"] = [{key: item["attributes"].get(key) for key in fields_to_report}
                                             for item in declarations]
    except RuntimeError as error:
        report["encryption_check_error"] = str(error)
    try:
        app_infos = api.list(f"apps/{app_id}/appInfos", query={"include": "ageRatingDeclaration"})
        report["age_rating"] = [{"state": item["attributes"].get("state"),
                                 "rating": item["attributes"].get("appStoreAgeRating")}
                                for item in app_infos]
    except RuntimeError as error:
        report["age_rating_check_error"] = str(error)
    if build:
        submission = None
        if fields.get("submitVersion"):
            event_groups = [item["id"] for item in groups if item["attributes"]["isInternalGroup"] is False
                            and item["attributes"]["name"] == GROUP]
            if len(event_groups) != 1 or not all(report["review_information"].values()):
                raise RuntimeError("The event group or required reviewer details are incomplete")
            if not all(report["test_information"].get(locale, {}).get(key) for key in INFO_FIELDS):
                raise RuntimeError("The required Test Information is incomplete")
            submission = (fields["submitVersion"], event_groups[0])
        report["build"] = build_summary(api, app_id, build, locale, fields.get("whatsNew"), submission, platform)
    return report


def main():
    try:
        raw = sys.stdin.buffer.read(20001)
        if len(raw) > 20000:
            raise ValueError("Beta metadata request exceeds limit")
        build, fields, signing, platform = validate(json.loads(raw))
        os.environ["PATH"] = "/usr/bin:/bin"
        for key, value in zip(("KEY_PATH", "KEY_ID", "ISSUER_ID"), signing):
            os.environ["APP_STORE_CONNECT_API_" + key] = value
        # Report contains presence flags and Apple status values. No review fields or signing data.
        report = prepare(Api(app_store_connect_jwt()), build, fields, platform)
        print(json.dumps(report))
    except RuntimeError as error:
        print(json.dumps({"error": str(error)}))
        return 2
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        print(json.dumps({"error": "Beta metadata request could not be completed", "kind": type(error).__name__}))
        return 2
    return 2 if report.get("review_update_pending_contact") else 0


if __name__ == "__main__":
    sys.exit(main())
