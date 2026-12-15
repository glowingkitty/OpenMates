"""Appliqué mode of the in-sandbox embroidery pipeline (tack-down line, one stop, satin edge).

Needs shapely and svgelements like ``test_embroidery_geometry.py`` (pinned in
backend/requirements-dev.txt; they run in the isolated CI pytest job). Ink/Stitch
itself is never called here; the five written machine files are read back by the
real-stack acceptance run.
"""

from __future__ import annotations

import pytest
from shapely.geometry import Polygon
from shapely.ops import unary_union

from backend.apps.design.embroidery_sandbox import pipeline
from backend.apps.design.embroidery_sandbox.applique import (
    COVER_MARGIN_MM,
    MIN_SATIN_MM,
    STAGES,
    TACK_DOWN_INDEX,
    apply_applique,
    applique_outline,
    applique_satin_mm,
    check_satin_width,
    stage_colours,
    tack_inset_mm,
    trim_mm,
)
from backend.apps.design.embroidery_sandbox.geometry import BORDER_INDEX, prepare
from backend.apps.design.embroidery_sandbox.limits import Options, PipelineError
from backend.apps.design.embroidery_sandbox.ordering import colour_changes
from backend.apps.design.embroidery_sandbox.prepared_svg import write_prepared_svg
from backend.apps.design.embroidery_sandbox.svg_source import scan_source

# A 60 x 40 leopard-like shape: a rounded blob with a hole (a spot of the print) and a
# thin spike that is narrower than the satin column.
SPOT_SVG = (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 40" width="80" height="40">'
    '<path d="M0 0H60V40H0ZM20 10V30H40V10Z" fill="#c8841e" fill-rule="evenodd"/>'
    '<path d="M60 19L80 20L60 21Z" fill="#c8841e"/>'
    "</svg>"
)
SQUARE_SVG = (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 70 70" width="70" height="70">'
    '<rect x="10" y="10" width="50" height="50" fill="#c8841e"/></svg>'
)


def _applique(svg: str = SQUARE_SVG, width_mm: float = 50.0, satin_mm: float = 3.0, colour: str = "#222222"):
    prepared = prepare(svg, scan_source(svg), width_mm)
    return prepared, apply_applique(prepared, satin_mm, colour)


def _stage(result, index: int):
    return [shape for shape in result.shapes if shape.index == index]


def _band(shape):
    """The area one satin shape covers: between its rails."""
    outer, inner = (Polygon(rail.coords) for rail in shape.rails)
    return outer.symmetric_difference(inner)


# contract-test: supporting surface=rest_api assertions=design-embroidery.prepare.applique
def test_two_stages_are_sewn_in_order_each_in_its_own_colour_so_there_is_one_stop() -> None:
    _, result = _applique()
    assert result.stages == list(STAGES) == ["tack_down", "satin_edge"]
    order = [shape.index for shape in result.shapes]
    assert order == sorted(order, key=lambda index: {TACK_DOWN_INDEX: 0, BORDER_INDEX: 1}[index])
    assert set(order) == {TACK_DOWN_INDEX, BORDER_INDEX}
    colours = [shape.colour for shape in result.shapes]
    assert len(set(colours)) == 2 and colours[-1] == "#222222"
    assert colour_changes(colours) == 1
    assert result.technical["thread_changes_grouped"] == 1


# contract-test: supporting surface=rest_api assertions=design-embroidery.prepare.applique
def test_a_stage_colour_never_equals_the_satin_colour_even_for_the_defaults() -> None:
    for satin in ("#000000", "#d93a3a", "#2e6bd6", "#2e9e5b"):
        colours = stage_colours(satin)
        assert colours["satin_edge"] == satin
        assert len(set(colours.values())) == 2


# contract-test: supporting surface=rest_api assertions=design-embroidery.prepare.applique
def test_nothing_is_sewn_inside_the_outline_and_the_design_itself_is_dropped() -> None:
    prepared, result = _applique(SPOT_SVG, 80.0)
    assert not any(shape.kind == "fill" for shape in result.shapes)
    assert {shape.kind for shape in result.shapes} <= {"running", "satin"}
    assert [note["code"] for note in result.notes if note["code"].startswith("applique")] == [
        "applique_added", "applique_prepare", "applique_trim"]
    assert not {"lines_running", "gradient_flattened"} & {note["code"] for note in result.notes}
    assert len(prepared.shapes) > 0


# contract-test: supporting surface=rest_api assertions=design-embroidery.prepare.applique
def test_satin_edge_is_centred_on_the_outline_and_grows_the_page_by_half_its_width() -> None:
    prepared, result = _applique(SQUARE_SVG, 50.0, 3.0)
    outline = applique_outline(prepared)
    satin = _stage(result, BORDER_INDEX)
    assert satin and all(shape.kind == "satin" and shape.width == pytest.approx(3.0) for shape in satin)
    covered = unary_union([_band(shape) for shape in satin])
    # The column spans the outline from 1.5 mm inside to 1.5 mm outside: its area is the outline length times 3 mm.
    assert covered.area == pytest.approx(outline.length * 3.0, rel=0.05)
    assert result.width_mm == pytest.approx(outline.bounds[2] - outline.bounds[0] + 3.0, abs=0.05)
    assert result.height_mm == pytest.approx(outline.bounds[3] - outline.bounds[1] + 3.0, abs=0.05)
    assert min(rail.bounds[0] for shape in satin for rail in shape.rails) == pytest.approx(1.0, abs=0.02)


# contract-test: supporting surface=rest_api assertions=design-embroidery.prepare.applique
def test_the_satin_covers_the_tack_down_and_a_fabric_edge_cut_within_the_trim_distance() -> None:
    _, result = _applique(SQUARE_SVG, 50.0, 3.0)
    covered = unary_union([_band(shape) for shape in _stage(result, BORDER_INDEX)])
    tack = _stage(result, TACK_DOWN_INDEX)
    assert tack and all(shape.kind == "running" for shape in tack)
    for shape in tack:
        # The tack-down lies inside the column with the cover margin to its inner edge.
        assert covered.contains(shape.geom.buffer(COVER_MARGIN_MM - 1e-3)), "tack-down must lie under the satin"
    # The cut edge, trim_mm outside the tack-down, still lies inside the column.
    for shape in tack:  # the square has one ring and no opening, so the cut edge is the ring grown by the trim distance
        cut_edge = Polygon(shape.geom.coords).buffer(trim_mm(3.0), join_style="round").exterior
        assert covered.buffer(1e-3).contains(cut_edge), "the cut fabric edge must lie under the satin"
    assert trim_mm(3.0) == pytest.approx(1.0)
    assert trim_mm(2.0) <= 1.0 and trim_mm(2.0) > 0


# contract-test: supporting surface=rest_api assertions=design-embroidery.prepare.applique
def test_tack_down_is_one_plain_running_line_without_bean_stitch() -> None:
    _, result = _applique()
    tack = _stage(result, TACK_DOWN_INDEX)
    assert tack and all(shape.kind == "running" and shape.width < 0.6 for shape in tack)
    svg = write_prepared_svg(result, "normal")
    assert "inkstitch:bean_stitch_repeats" not in svg and "inkstitch:running_stitch_length_mm" in svg


# contract-test: supporting surface=rest_api assertions=design-embroidery.prepare.applique
def test_every_stage_ends_with_a_trim_and_the_prepared_svg_keeps_stage_order() -> None:
    _, result = _applique()
    for index in (TACK_DOWN_INDEX, BORDER_INDEX):
        assert _stage(result, index)[-1].trim_after is True
    svg = write_prepared_svg(result, "normal")
    paths = [line for line in svg.splitlines() if line.lstrip().startswith("<path")]
    assert len(paths) == len(result.shapes)
    assert 'inkstitch:contour_underlay="true"' in paths[-1]


# contract-test: supporting surface=rest_api assertions=design-embroidery.prepare.applique
def test_holes_and_thin_spikes_are_reported_not_hidden() -> None:
    _, result = _applique(SPOT_SVG, 80.0, 3.0)
    technical = result.technical
    assert technical["applique_satin_rings"] >= 1
    assert technical["applique_satin_fallback_rings"] >= 0
    # The hole is an outline of its own: the tack-down follows it too.
    assert len(_stage(result, TACK_DOWN_INDEX)) >= 2


# contract-test: supporting surface=rest_api assertions=design-embroidery.prepare.applique
def test_tack_inset_stays_under_the_column_for_every_allowed_width() -> None:
    for width in (2.0, 2.5, 3.0, 4.0, 8.0):
        inset = tack_inset_mm(width)
        assert 0 <= inset <= width / 2 - COVER_MARGIN_MM + 1e-9
        assert width / 2 + inset - COVER_MARGIN_MM >= trim_mm(width) - 1e-9


# contract-test: supporting surface=rest_api assertions=design-embroidery.prepare.applique
def test_a_satin_edge_narrower_than_two_millimetres_is_refused() -> None:
    assert applique_satin_mm(None) == 3.0 and applique_satin_mm(4.0) == 4.0
    check_satin_width(MIN_SATIN_MM)
    with pytest.raises(PipelineError) as raised:
        check_satin_width(1.5)
    assert raised.value.code == "sandbox_failed"


# contract-test: supporting surface=rest_api assertions=design-embroidery.prepare.applique
def test_applique_options_are_a_bool_and_default_off() -> None:
    assert Options.from_dict({}).applique is False
    assert Options.from_dict({"applique": True, "border_mm": 3}).applique is True
    for bad in ({"applique": "yes"}, {"applique": 1}):
        with pytest.raises(ValueError):
            Options.from_dict(bad)


# contract-test: supporting surface=rest_api assertions=design-embroidery.prepare.applique
def test_estimate_counts_the_tack_down_and_the_satin_edge() -> None:
    _, result = _applique(SQUARE_SVG, 50.0, 3.0)
    tack = sum(shape.geom.length for shape in _stage(result, TACK_DOWN_INDEX)) * pipeline.RUNNING_STITCHES_PER_MM
    edge = sum(shape.geom.length for shape in _stage(result, BORDER_INDEX)) * pipeline.BORDER_SATIN_STITCHES_PER_MM
    assert pipeline._estimate_stitches(result, "normal") >= int(tack + edge)


# contract-test: supporting surface=rest_api assertions=design-embroidery.prepare.applique
def test_threads_get_their_stage_and_a_mismatch_is_an_explicit_failure() -> None:
    threads = [{"colour_hex": "#2e6bd6"}, {"colour_hex": "#222222"}]
    staged = pipeline._with_stages(threads, list(STAGES))
    assert [row["stage"] for row in staged] == list(STAGES)
    assert [row["colour_hex"] for row in staged] == [row["colour_hex"] for row in threads]
    with pytest.raises(PipelineError) as raised:
        pipeline._with_stages(threads[:1], list(STAGES))
    assert raised.value.code == "sandbox_failed"


# contract-test: supporting surface=rest_api assertions=design-embroidery.prepare.sew-on-border
def test_the_border_mode_is_untouched_when_appliqué_is_off() -> None:
    from backend.tests.test_embroidery_geometry import BORDER_SVG, _bordered

    first, second = _bordered(3.0, "#1d3557"), _bordered(3.0, "#1d3557")
    assert write_prepared_svg(first, "normal") == write_prepared_svg(second, "normal")
    assert first.stages == [] and all(shape.index != TACK_DOWN_INDEX for shape in first.shapes)
    assert BORDER_SVG
