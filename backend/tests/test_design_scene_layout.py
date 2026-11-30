"""Deterministic print checks and QR codes for authored Design scenes."""

from backend.apps.design.scene import DesignScene, PathLayer, ShapeLayer
from backend.apps.design.scene_layout import insert_qr_codes, page_issues, paper_name, scene_issues


def _text(layer_id: str, x: float, y: float, size: float = 24, color: str = "#111111", width: float = 500) -> dict:
    return {"kind": "text", "id": layer_id, "name": layer_id, "x": x, "y": y, "width": width, "height": size * 1.5,
            "rotation": 0, "text": "Bring a laptop", "font": "Sans", "fontSize": size, "weight": 400, "color": color}


def _a4(*layers: dict) -> DesignScene:
    return DesignScene.model_validate({"schemaVersion": 1, "title": "Workshop flyer", "pages": [{
        "id": "front", "name": "Front", "width": 794, "height": 1123, "background": "#ffffff", "layers": list(layers),
    }]})


# contract-test: supporting surface=gui.web assertions=design-editor.assistant.print
def test_clean_a4_layout_has_no_print_issues():
    scene = _a4(_text("headline", 57, 80, 64), _text("facts", 57, 400))
    assert paper_name(scene.pages[0]) == "A4"
    assert scene_issues(scene) == []


# contract-test: supporting surface=gui.web assertions=design-editor.assistant.print
def test_margin_size_overlap_cover_and_contrast_are_reported():
    band = {"kind": "shape", "id": "band", "name": "Band", "x": 0, "y": 600, "width": 794, "height": 200,
            "rotation": 0, "shape": "rectangle", "color": "#eeeeee"}
    scene = _a4(
        _text("edge", 4, 80),
        _text("tiny", 57, 200, size=9),
        _text("first", 57, 300), _text("second", 80, 305),
        _text("covered", 57, 640),
        band,
        _text("pale", 57, 900, color="#dddddd"),
    )
    issues = "\n".join(page_issues(scene.pages[0]))
    assert "front/edge: text is within" in issues
    assert "front/tiny: fontSize 9 is too small" in issues
    assert "front/first and second: text overlaps" in issues
    assert "front/covered: layer band is drawn on top" in issues
    assert "front/pale: text contrast" in issues


# contract-test: supporting surface=gui.web assertions=design-editor.assistant.print
def test_fine_print_and_text_stuck_at_the_top_of_a_tall_box_are_reported():
    row = {**_text("row", 57, 300), "height": 120}  # one line of 24 units in a 120 unit row
    issues = "\n".join(page_issues(_a4(_text("fine", 57, 200, size=12), row).pages[0]))
    # 12 units is 9 pt: fine print on a flyer, not body text.
    assert "front/fine: fontSize 12 is too small" in issues
    assert "front/row: box is 120 units high but its text needs only" in issues


# contract-test: supporting surface=gui.web assertions=design-editor.assistant.qr
def test_qr_placeholder_becomes_vector_modules_for_the_exact_target():
    placeholder = {"kind": "shape", "id": "qr-1", "name": "QR", "x": 600, "y": 900, "width": 140, "height": 140,
                   "rotation": 0, "shape": "rectangle", "color": "#cccccc"}
    scene, issues = insert_qr_codes(_a4(_text("headline", 57, 80, 64), placeholder), ("https://example.org/workshop",))
    assert issues == []
    layers = scene.pages[0].layers
    square = next(layer for layer in layers if layer.id == "qr-1")
    modules = [layer for layer in layers if layer.id.startswith("qr-1-m")]
    assert isinstance(square, ShapeLayer) and square.color == "#ffffff"
    assert modules and all(isinstance(layer, PathLayer) and layer.color == "#000000" for layer in modules)
    assert modules[0].view_width == modules[0].view_height >= 21 + 8
    again, _ = insert_qr_codes(scene, ("https://example.org/workshop",))
    assert len([layer for layer in again.pages[0].layers if layer.id.startswith("qr-1-m")]) == len(modules)


# contract-test: supporting surface=gui.web assertions=design-editor.assistant.qr
def test_missing_or_too_small_qr_placeholder_is_reported():
    _, missing = insert_qr_codes(_a4(_text("headline", 57, 80, 64)), ("https://example.org",))
    assert missing == ["Add a square shape layer with id qr-1 where the QR code for https://example.org goes."]
    small = {"kind": "shape", "id": "qr-1", "name": "QR", "x": 600, "y": 900, "width": 40, "height": 40,
             "rotation": 0, "shape": "rectangle", "color": "#cccccc"}
    _, issues = insert_qr_codes(_a4(small), ("https://example.org",))
    assert issues and "make it at least 94 square" in issues[0]


# contract-test: supporting surface=gui.web assertions=design-editor.assistant.print
def test_author_skill_declares_every_provider_of_its_model_chain():
    """A capped or failing lead provider must not hide the skill while its fallbacks are healthy."""
    from pathlib import Path

    import yaml

    from backend.apps.images.vector_author import VECTOR_AUTHOR_MODELS

    app = yaml.safe_load((Path(__file__).resolve().parents[1] / "apps" / "design" / "app.yml").read_text())
    author = next(skill for skill in app["skills"] if skill["id"] == "author")
    declared = {name.lower() for name in author["providers"]}
    assert {model.split("/")[0] for model in VECTOR_AUTHOR_MODELS} <= declared
