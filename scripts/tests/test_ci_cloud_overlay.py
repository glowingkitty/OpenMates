# contract-test-file: tooling
"""Private-cloud overlay staging refuses unsafe archives and wrong branches.

See docs/plans/release-journeys-private-cloud/plan.yml.
"""

import base64
import io
import json
import tarfile
from pathlib import Path

import pytest
import yaml
from scripts import ci_cloud_overlay as overlay

ROOT = Path(__file__).resolve().parents[2]


def archive(*entries: tuple[str, bytes | None, bytes]) -> str:
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as tar:
        for name, link, data in entries:
            info = tarfile.TarInfo(name)
            if link is not None:
                info.type = tarfile.SYMTYPE
                info.linkname = link.decode()
                tar.addfile(info)
            else:
                info.size = len(data)
                tar.addfile(info, io.BytesIO(data))
    return base64.b64encode(buffer.getvalue()).decode()


def test_stage_extracts_only_the_overlay_package(monkeypatch, tmp_path):
    monkeypatch.setenv("GITHUB_REF", "refs/heads/dev")
    destination = tmp_path / "ci-private" / "cloud-overlay"
    overlay.stage(archive(("backend/openmatescloud/api/x.py", None, b"x = 1\n")), destination)
    assert (destination / "backend/openmatescloud/api/x.py").read_text() == "x = 1\n"
    assert (destination.parent.stat().st_mode & 0o777) == 0o700


@pytest.mark.parametrize(
    "entries",
    [
        (("backend/other/x.py", None, b""),),
        (("../escape.py", None, b""),),
        (("/abs.py", None, b""),),
        (("backend/openmatescloud/link", b"/etc/passwd", b""),),
    ],
)
def test_stage_refuses_unsafe_archives(monkeypatch, tmp_path, entries):
    monkeypatch.setenv("GITHUB_REF", "refs/heads/dev")
    with pytest.raises(overlay.OverlayError):
        overlay.stage(archive(*entries), tmp_path)


def test_stage_is_limited_to_the_dev_branch_and_valid_input(monkeypatch, tmp_path):
    good = archive(("backend/openmatescloud/a.py", None, b""))
    monkeypatch.setenv("GITHUB_REF", "refs/heads/feature")
    with pytest.raises(overlay.OverlayError, match="dev branch"):
        overlay.stage(good, tmp_path)
    monkeypatch.setenv("GITHUB_REF", "refs/heads/dev")
    with pytest.raises(overlay.OverlayError):
        overlay.stage("", tmp_path)
    with pytest.raises(overlay.OverlayError):
        overlay.stage("not base64!", tmp_path)


def test_workflow_stages_and_seeds_the_private_cloud_lane_for_exactly_the_group_specs():
    manifest = json.loads((ROOT / "scripts/ci_coverage_manifest.json").read_text())
    group = manifest["groups"]["private_cloud_journeys"]
    specs = group["specs"]
    text = (ROOT / ".github/workflows/isolated-tests.yml").read_text()
    workflow = yaml.safe_load(text)
    steps = workflow["jobs"]["test"]["steps"]
    names = [step.get("name") for step in steps]
    assert names.index("Stage private-cloud overlay") < names.index("Prepare isolated stack")
    assert names.index("Seed private-cloud sandbox providers") < names.index("Start isolated backend")
    for spec in specs:
        assert spec in text
    assert "private-cloud" in workflow["jobs"]["test"]["environment"]
