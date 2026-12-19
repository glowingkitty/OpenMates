# contract-test-file: tooling
# backend/tests/test_apple_ui_contracts.py
#
# Unit coverage for the Apple UI contract/audit script. These tests build small
# temporary web/native source trees so deterministic parity checks can be
# verified without depending on generated fixtures in the working tree.
# Architecture context: scripts/apple_ui_contracts.py

import sys
import json
from pathlib import Path
from datetime import UTC, datetime


REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_DIR = REPO_ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import apple_ui_contracts  # noqa: E402


def _write_repo_fixture(
    tmp_path: Path,
    registry_keys: list[str],
    *,
    content_cases: list[str],
    fullscreen_keys: list[str] | None = None,
    generic_cases: list[str] | None = None,
) -> None:
    registry_entries = "\n".join(f'  "{key}": "Demo.svelte",' for key in registry_keys)
    fullscreen_entries = "\n".join(
        f'  "{key}": "DemoFullscreen.svelte",' for key in (fullscreen_keys if fullscreen_keys is not None else registry_keys)
    )
    registry_path = tmp_path / "frontend/packages/ui/src/data/embedRegistry.generated.ts"
    registry_path.parent.mkdir(parents=True)
    registry_path.write_text(
        "export const EMBED_PREVIEW_COMPONENTS: Record<string, string> = {\n"
        f"{registry_entries}\n"
        "};\n"
        "export const EMBED_FULLSCREEN_COMPONENTS: Record<string, string> = {\n"
        f"{fullscreen_entries}\n"
        "};\n",
        encoding="utf-8",
    )

    apps = sorted(apple_ui_contracts.REQUIRED_EMBED_SHOWCASE_APPS)
    showcase_path = tmp_path / "frontend/apps/web_app/src/routes/dev/preview/embeds/[app=embedApp]/+page.svelte"
    showcase_path.parent.mkdir(parents=True)
    showcase_path.write_text(
        "<script>\n"
        "import { EMBED_APP_SLUGS } from '$lib/devPreviewEmbedApps';\n"
        "</script>\n",
        encoding="utf-8",
    )
    slugs_path = tmp_path / "frontend/apps/web_app/src/lib/devPreviewEmbedApps.ts"
    slugs_path.parent.mkdir(parents=True)
    slug_lines = "\n".join(f"\t'{app}'," for app in apps)
    slugs_path.write_text(
        f"export const EMBED_APP_SLUGS = [\n{slug_lines}\n] as const;\n",
        encoding="utf-8",
    )

    enum_cases = {
        "app:images:generate_draft": "imagesGenerateDraft",
        "app:travel:search_connections": "travelConnections",
        "app:travel:search_stays": "travelStays",
        "app:travel:get_flight": "travelFlight",
        "focus-mode-activation": "focusModeActivation",
        "image": "image",
        "images-image-result": "imagesImageResult",
        "maps-place": "mapsPlace",
        "app:demo:unknown": "demoUnknown",
    }
    embed_model_cases = "\n".join(f'    case {enum_cases[key]} = "{key}"' for key in registry_keys)
    embed_models_path = tmp_path / "apple/OpenMates/Sources/Core/Models/EmbedModels.swift"
    embed_models_path.parent.mkdir(parents=True)
    embed_models_path.write_text(
        "enum EmbedType: String {\n"
        f"{embed_model_cases}\n"
        "}\n",
        encoding="utf-8",
    )

    app_cases = "\n".join(
        f'    case {apple_ui_contracts._swift_case_name_for_app(app)} = "{app}"'
        if "_" in app
        else f"    case {app}"
        for app in apps
    )
    switch_cases = "\n".join(f"        case .{apple_ui_contracts._swift_case_name_for_app(app)}: return []" for app in apps)
    fixture_ids = [
        "images-generate",
        "travel-search",
        "travel-stays",
        "travel-get-flight",
        "images-upload",
        "images-result",
        "images-search",
        "maps-search",
    ]
    fixture_returns = "\n".join(f'func fixture_{index}() {{ return skill(id: "{fixture_id}") }}' for index, fixture_id in enumerate(fixture_ids))
    fixtures_path = tmp_path / "apple/OpenMates/Sources/DevPreview/DevEmbedPreviewFixtures.swift"
    fixtures_path.parent.mkdir(parents=True)
    fixtures_path.write_text(
        "enum DevEmbedPreviewApp: String {\n"
        f"{app_cases}\n"
        "}\n"
        "func skills(for app: DevEmbedPreviewApp) -> [String] {\n"
        "    switch app {\n"
        f"{switch_cases}\n"
        "    }\n"
        "}\n"
        f"{fixture_returns}\n",
        encoding="utf-8",
    )

    content_path = tmp_path / "apple/OpenMates/Sources/Features/Embeds/Views/EmbedContentView.swift"
    content_path.parent.mkdir(parents=True)
    dedicated_dispatch = "\n".join(
        f"        case .{case}: DedicatedRenderer(embed: embed, mode: mode)" for case in content_cases
    )
    generic_dispatch = "\n".join(f"        case .{case}: GenericEmbedRenderer()" for case in (generic_cases or []))
    app_specific_identifiers = "\n".join(
        f'let identifier_{index} = "{identifier}"'
        for index, identifier in enumerate(sorted(apple_ui_contracts.REQUIRED_APP_SPECIFIC_EMBED_IDENTIFIERS))
    )
    content_path.write_text(
        "var shouldUseCompositeRenderer: Bool { embed.isAppSkillUse }\n"
        "var body: some View {\n"
        "    if embed.isAppSkillUse {\n"
        "        AppSkillUseRenderer(embed: embed, mode: mode)\n"
        "    } else {\n"
        "        switch embedType {\n"
        f"{dedicated_dispatch}\n"
        f"{generic_dispatch}\n"
        "        default: DefaultRenderer(embed: embed, mode: mode)\n"
        "        }\n"
        "    }\n"
        "}\n"
        f"{app_specific_identifiers}\n",
        encoding="utf-8",
    )

    parent_path = tmp_path / "apple/OpenMates/Sources/Features/Embeds/Renderers/AppSkillUseRenderer.swift"
    parent_path.parent.mkdir(parents=True)
    parent_routes = "\n".join(
        f"""    private var {mode}: some View {{
        if appId == "images" && skillId == "generate_draft" {{
            ImagesRenderer(mode: .{mode})
        }} else if appId == "travel" && ["search_connections", "search_stays", "get_flight"].contains(skillId) {{
            TravelRenderer(mode: .{mode})
        }}
    }}"""
        for mode in ("preview", "fullscreen")
    )
    parent_path.write_text(f"struct AppSkillUseRenderer {{\n{parent_routes}\n}}\n", encoding="utf-8")


def test_embed_audit_allows_explicit_fixture_aliases_and_renderer_only_keys(tmp_path, monkeypatch) -> None:
    """Known equivalent fixture IDs should not produce drift warnings."""

    registry_keys = [
        "app:images:generate_draft",
        "app:travel:search_connections",
        "app:travel:search_stays",
        "app:travel:get_flight",
        "focus-mode-activation",
        "image",
        "images-image-result",
        "maps-place",
    ]
    _write_repo_fixture(tmp_path, registry_keys, content_cases=["focusModeActivation"])
    monkeypatch.setattr(apple_ui_contracts, "REPO_ROOT", tmp_path)

    errors, warnings = apple_ui_contracts.audit_embeds()

    assert errors == []
    assert warnings == [
        "structural registry coverage: 8 web previews, 8 web fullscreens; visual/functional parity is not established",
        "visual/style contract checks are agent-reviewed for embeds until specific surfaces are promoted",
    ]


def test_embed_audit_fails_for_unclassified_registry_key(tmp_path, monkeypatch) -> None:
    """New registry keys require a fixture and cannot pass as a warning."""

    _write_repo_fixture(tmp_path, ["app:demo:unknown"], content_cases=[])
    monkeypatch.setattr(apple_ui_contracts, "REPO_ROOT", tmp_path)

    errors, warnings = apple_ui_contracts.audit_embeds()

    assert "missing Apple debug fixture for registry key: app:demo:unknown" in errors
    assert warnings == [
        "structural registry coverage: 1 web previews, 1 web fullscreens; visual/functional parity is not established",
        "visual/style contract checks are agent-reviewed for embeds until specific surfaces are promoted",
    ]


def test_embed_audit_fails_when_web_preview_or_fullscreen_surface_is_missing(tmp_path, monkeypatch) -> None:
    """Every product embed key must expose both web surfaces before Apple parity can pass."""

    _write_repo_fixture(
        tmp_path,
        ["app:demo:unknown"],
        fullscreen_keys=[],
        content_cases=["demoUnknown"],
    )
    monkeypatch.setattr(apple_ui_contracts, "REPO_ROOT", tmp_path)

    errors, _ = apple_ui_contracts.audit_embeds()

    assert "web embed registry keys missing fullscreen components: app:demo:unknown" in errors


def test_embed_audit_fails_when_known_type_uses_generic_native_renderer(tmp_path, monkeypatch) -> None:
    """Generic native rendering cannot satisfy a known product embed contract."""

    _write_repo_fixture(
        tmp_path,
        ["app:demo:unknown"],
        content_cases=[],
        generic_cases=["demoUnknown"],
    )
    monkeypatch.setattr(apple_ui_contracts, "REPO_ROOT", tmp_path)

    errors, _ = apple_ui_contracts.audit_embeds()

    assert "known Apple embed types use GenericEmbedRenderer: app:demo:unknown" in errors


def _write_registry_fixture(tmp_path: Path, monkeypatch) -> None:
    """The generated registry is gitignored; contract validation reads a fixture copy."""

    registry_path = tmp_path / "frontend/packages/ui/src/data/embedRegistry.generated.ts"
    registry_path.parent.mkdir(parents=True)
    registry_path.write_text(
        "export const EMBED_PREVIEW_COMPONENTS: Record<string, string> = {\n"
        '  "tasks-task": "Demo.svelte",\n'
        "};\n"
        "export const EMBED_FULLSCREEN_COMPONENTS: Record<string, string> = {};\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(apple_ui_contracts, "REPO_ROOT", tmp_path)


def test_embeds_contract_validation_accepts_rendered_manifest_shape(tmp_path, monkeypatch) -> None:
    """Generated embed contracts use app/surface manifests rather than generic state arrays."""

    contract = {
        "schemaVersion": 1,
        "surface": "embeds",
        "dimension": {"id": "iphone-light-ltr", "width": 390, "height": 844},
        "apps": [
            {"appId": app_id, "sectionCount": 1, "screenshotPath": f"{app_id}/page.png", "sections": []}
            for app_id in sorted(apple_ui_contracts.REQUIRED_EMBED_SHOWCASE_APPS)
        ],
        "surfaces": [
            {
                "key": "tasks:create:1",
                "appId": "tasks",
                "skillLabel": "Create tasks",
                "sources": {"inline": True, "quote": True, "groupSmall": True, "groupLarge": True, "preview": True, "fullscreen": True},
                "previews": [{"capture": {"testId": "embed-preview"}, "screenshotPath": "tasks/preview.png"}],
                "fullscreen": {"testId": "fs-clip"},
                "artifacts": {"section": "tasks/section.png", "fullscreen": "tasks/fullscreen.png"},
            }
        ],
        "registrySurfaces": [
            {
                "registryKey": "tasks-task",
                "surface": "preview",
                "exists": True,
                "capture": {"testId": "embed-preview"},
                "screenshotPath": "registry/tasks-task-preview.png",
            }
        ],
    }
    _write_registry_fixture(tmp_path, monkeypatch)
    path = tmp_path / "embeds.generated.json"
    path.write_text(json.dumps(contract), encoding="utf-8")

    assert apple_ui_contracts.validate_contract(path, surface="embeds") == []


def test_embeds_contract_validation_rejects_missing_required_apps(tmp_path, monkeypatch) -> None:
    """A promoted embed contract must cover the full web showcase app set."""

    contract = {
        "schemaVersion": 1,
        "surface": "embeds",
        "dimension": {"id": "iphone-light-ltr"},
        "apps": [],
        "surfaces": [],
        "registrySurfaces": [],
        "generatedAt": datetime.now(UTC).isoformat(),
    }
    _write_registry_fixture(tmp_path, monkeypatch)
    path = tmp_path / "embeds.generated.json"
    path.write_text(json.dumps(contract), encoding="utf-8")

    errors = apple_ui_contracts.validate_contract(path, surface="embeds")

    assert "embeds contract requires a non-empty apps array" in errors
    assert any(error.startswith("embeds contract missing apps:") for error in errors)
