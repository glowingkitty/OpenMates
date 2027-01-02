"""AI instruction contract tests.

These tests intentionally avoid importing the AI runtime. They guard prompt
contracts that are easy to regress during small instruction edits and should
remain runnable even when optional provider dependencies are absent from the
local Python environment.
"""

# contract-test-file: tooling
# Static prompt/source lint only; these checks do not claim runtime behavior coverage.

from pathlib import Path


CODE_BLOCK_INSTRUCTION_PATH = Path(__file__).resolve().parents[1] / "apps/ai/instructions/base_code_block_instruction.md"
STREAM_CONSUMER_PATH = Path(__file__).resolve().parents[1] / "apps/ai/tasks/stream_consumer.py"
MERMAID_INSTRUCTION_PATH = Path(__file__).resolve().parents[1] / "apps/ai/instructions/base_mermaid_code_block_instruction.md"
SOFTWARE_DEVELOPMENT_MATE_PATH = Path(__file__).resolve().parents[1] / "apps/ai/mates/software_development.md"


def test_code_instruction_enables_application_preview_for_runnable_web_apps() -> None:
    instruction = CODE_BLOCK_INSTRUCTION_PATH.read_text(encoding="utf-8")

    assert "Runnable web apps" in instruction
    assert "emit one `application_preview` fence" in instruction
    assert "json:package.json" in instruction
    assert "src/App.svelte" in instruction
    assert "Use normal language fences only when" in instruction


def test_code_instruction_uses_notebook_artifacts_for_jupyter_requests() -> None:
    instruction = CODE_BLOCK_INSTRUCTION_PATH.read_text(encoding="utf-8")

    assert "Jupyter notebook artifacts" in instruction
    assert "emit a notebook artifact instead of a normal Python script" in instruction
    assert "notebook:filename.ipynb" in instruction
    assert "# %% [markdown]" in instruction
    assert "Do NOT emit raw nbformat JSON unless" in instruction


def test_code_instruction_routes_vector_graphics_to_the_images_generate_skill() -> None:
    instruction = CODE_BLOCK_INSTRUCTION_PATH.read_text(encoding="utf-8")
    start = instruction.index("**10. Vector graphics (SVG):**")
    section = instruction[start:]

    assert "images-generate" in section
    assert "output_filetype" in section
    assert "reference_images" in section
    assert "images-vectorize" in section
    assert "Do NOT write the SVG code yourself" in section
    assert "```svg" not in section


def test_stream_consumer_suppresses_deferred_application_preview_chunks() -> None:
    source = STREAM_CONSUMER_PATH.read_text(encoding="utf-8")

    assert "is_deferred_protocol_block" in source
    assert "_is_application_preview_combined_language(current_code_language)" in source
    assert "if current_code_embed_id or is_deferred_protocol_block" in source
    assert "replaced with an embed reference at close" in source


def test_stream_consumer_strips_raw_application_source_after_parent_embed() -> None:
    source = STREAM_CONSUMER_PATH.read_text(encoding="utf-8")

    assert "def _strip_generated_application_source_text" in source
    assert "def _extract_loose_application_preview_files_from_text" in source
    assert "APPLICATION_PREVIEW_DEFAULT_PACKAGE_JSON" in source
    assert "_find_application_embed_reference_start(response_text, bundle_start)" in source
    assert "payload.get(\"type\") == \"application\"" in source
    assert "_strip_generated_application_source_text(" in source


def test_stream_consumer_application_parent_finalizer_noops_without_code_files() -> None:
    source = STREAM_CONSUMER_PATH.read_text(encoding="utf-8")

    assert "no generated code file embeds available for application parent" not in source
    assert "if generated_code_file_embeds and not application_parent_embed_created:" in source


def test_stream_consumer_rewrites_promoted_notebook_references() -> None:
    source = STREAM_CONSUMER_PATH.read_text(encoding="utf-8")

    assert "def _replace_streamed_json_embed_reference_type" in source
    assert "def _rewrite_json_embed_references_to_cached_types" in source
    assert "finalized_as_notebook = EmbedService._is_notebook_artifact" in source
    assert 'old_type="code"' in source
    assert 'new_type="notebook"' in source
    assert "cached_embed.get(\"type\") != \"notebook\"" in source
    assert "reference_type_fixed_response = await _rewrite_json_embed_references_to_cached_types" in source


def test_mermaid_instruction_is_inactive_and_prefers_source_only() -> None:
    instruction = MERMAID_INSTRUCTION_PATH.read_text(encoding="utf-8")

    assert "Mermaid/Diagrams embed support is currently disabled" in instruction
    assert "prefer a readable ASCII/text diagram" in instruction
    assert "Only write Mermaid source when the user explicitly asks" in instruction


def test_software_development_mate_uses_selected_diagram_app() -> None:
    prompt = SOFTWARE_DEVELOPMENT_MATE_PATH.read_text(encoding="utf-8")

    assert "the Diagrams app is selected" in prompt
    assert "editable HTML/SVG diagram in an `openmates_diagram` fence" in prompt
    assert "Explain the diagram briefly in plain text" in prompt
    assert "Use Mermaid syntax only when the user explicitly asks for it" in prompt


def test_software_development_mate_uses_application_preview_for_runnable_web_apps() -> None:
    prompt = SOFTWARE_DEVELOPMENT_MATE_PATH.read_text(encoding="utf-8")

    assert "runnable frontend web app" in prompt
    assert "global `application_preview` bundle format" in prompt
    assert "one runnable application embed" in prompt


def test_action_suggestions_use_editable_message_links() -> None:
    instruction_dir = CODE_BLOCK_INSTRUCTION_PATH.parent
    for name in ("base_app_deep_linking_instruction.md", "base_settings_memories_deep_link_instruction.md"):
        instruction = (instruction_dir / name).read_text(encoding="utf-8")
        assert "](/#message=" in instruction
        assert "](/#settings/" not in instruction
        assert "edit" in instruction
        assert "focus" in instruction


def test_composition_query_budget_counts_batch_members_and_reuses_results() -> None:
    instruction = (CODE_BLOCK_INSTRUCTION_PATH.parent / "base_proactive_skill_usage_instruction.md").read_text()
    assert "one primary retrieval call plus one image OR video enrichment query" in instruction
    assert "one batched call" in instruction
    assert "retries, and continuations" in instruction
    assert "Reuse supplied and suitable recent results first" in instruction
    assert "missing fact essential to correctness" in instruction
    assert "text-only" in instruction
    assert "Never imply you watched a video" in instruction


def test_code_instruction_offers_self_contained_interactive_html_visuals() -> None:
    instruction = CODE_BLOCK_INSTRUCTION_PATH.read_text(encoding="utf-8")

    assert "Interactive HTML visuals" in instruction
    assert "```html:four-stroke-engine.html" in instruction
    assert "only inline CSS, inline JavaScript, inline SVG or canvas" in instruction
    assert "prefers-reduced-motion" in instruction
    assert "Do not add a visual to simple factual answers" in instruction
    assert "Write one ONLY when the person explicitly asks" in instruction
    assert 'Never add one to a plain explanatory question' in instruction


def test_explanatory_science_questions_prefer_video_enrichment() -> None:
    instruction = (CODE_BLOCK_INSTRUCTION_PATH.parent / "base_proactive_skill_usage_instruction.md").read_text()
    assert "how something works" in instruction
    assert "choose a video over an image" in instruction


def test_sheet_prose_never_recomputes_numbers() -> None:
    instruction = (CODE_BLOCK_INSTRUCTION_PATH.parent / "base_sheet_formulas_instruction.md").read_text()
    assert "Never recompute or round numbers in prose" in instruction
    assert "never disagree" in instruction


def test_price_products_asks_first_and_quotes_only_sheet_numbers() -> None:
    root = CODE_BLOCK_INSTRUCTION_PATH.parents[2]
    skill = (root / "business/focus_modes/price-products/SKILL.md").read_text()
    assert "Do NOT build a sheet" in skill
    assert "never recompute" in skill
    assert "what should I charge" in " ".join(skill.split())
    assert "what should I charge" in " ".join((root / "business/app.yml").read_text().split())


# contract-test: direct surface=rest_api assertions=images-generate.vector.skill-authors-svg,images-generate.vector.references-vector-and-pixel
def test_images_generate_owns_vector_graphics_and_offers_both_engines() -> None:
    import yaml

    app = yaml.safe_load((Path(__file__).resolve().parents[1] / "apps/images/app.yml").read_text(encoding="utf-8"))
    skill = next(item for item in app["skills"] if item["id"] == "generate" and "tool_schema" in item)
    request = skill["tool_schema"]["properties"]["requests"]["items"]["properties"]
    assert "instead of writing SVG code" in skill["preprocessor_hint"]
    assert request["vector_engine"]["enum"] == ["llm", "script", "recraft"]
    assert request["requirements"]["type"] == "array"
    assert "no check\n" in request["requirements"]["description"] or "no check" in request["requirements"]["description"]
    assert request["vector_engine"]["default"] == "llm"
    assert "modified from its source code" in request["reference_images"]["description"]
    assert "pixel reference is redrawn as vector" in request["reference_images"]["description"]
    assert any("Do not write SVG code in the answer" in item["instruction"] for item in app["instructions"])
    assert any(
        "never show an earlier embed_ref as" in item["instruction"] for item in app["instructions"]
    )


# contract-test: direct surface=rest_api assertions=images-generate.vector.skill-authors-svg
def test_images_app_catalogue_tells_preprocessing_about_vector_graphics() -> None:
    """Stage one only sees the first sentence of a skill hint, so that sentence must name SVG work."""
    import yaml

    from backend.apps.ai.processing.jev_preprocessing import _app_catalogue

    app = yaml.safe_load((Path(__file__).resolve().parents[1] / "apps/images/app.yml").read_text())
    skills = [
        f"images-{skill['id']}: {' '.join((skill.get('preprocessor_hint') or '').split())}"
        for skill in app["skills"]
    ]
    (entry,) = _app_catalogue(["images"], skills)
    assert "SVG vector graphics" in entry
    assert "new or modified" in entry
