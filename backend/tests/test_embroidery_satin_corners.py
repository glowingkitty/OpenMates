"""Corners too sharp for a seamless satin are rounded on every satin shape, in code.

Needs shapely and svgelements like ``test_embroidery_geometry.py`` (pinned in
backend/requirements-dev.txt; they run in the isolated CI pytest job). The
"stitch length" measured here is the distance between the paired rail points
Ink/Stitch sews across, which is what gets long and loose at a sharp tip.
"""

from __future__ import annotations

import math

import pytest
from shapely.geometry import LineString, Polygon, box

from backend.apps.design.embroidery_sandbox import satin_corners
from backend.apps.design.embroidery_sandbox.applique import TACK_DOWN_INDEX, apply_applique
from backend.apps.design.embroidery_sandbox.border import apply_border
from backend.apps.design.embroidery_sandbox.geometry import BORDER_INDEX, prepare
from backend.apps.design.embroidery_sandbox.satin_corners import (
    TIP_RADIUS_FACTOR,
    centre_radius,
    edge_radius,
    round_area,
    round_line,
)
from backend.apps.design.embroidery_sandbox.svg_source import scan_source

# A flame-like body with one sharp tip (about 40 degrees) pointing right.
FLAME_SVG = (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60" width="100" height="60">'
    '<path d="M0 10H40L95 30L40 50H0Z" fill="#c8841e"/></svg>'
)
SQUARE_SVG = (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 70 70" width="70" height="70">'
    '<rect x="10" y="10" width="50" height="50" fill="#c8841e"/></svg>'
)
# A patch with V notches about 4 and 6 mm wide at the sewn size (80 mm), like the gaps between flame tips.
NOTCHED_SVG = (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 110 70" width="110" height="70">'
    '<path d="M5 5H35L40 30L45 5H65L68.5 25L72 5H105V65H5Z" fill="#c8841e"/></svg>'
)
# A drawn line 2 mm wide with one sharp V bend, and a thin line that stays a running stitch.
LINES_SVG = (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60" width="100" height="60">'
    '<path d="M5 50L50 5L95 50" fill="none" stroke="#222222" stroke-width="2"/>'
    '<path d="M5 58L50 30L95 58" fill="none" stroke="#2e6bd6" stroke-width="0.4"/></svg>'
)


def _prepared(svg: str, width_mm: float = 80.0):
    return prepare(svg, scan_source(svg), width_mm)


def _longest_stitch(shapes) -> float:
    return max(math.dist(a, b) for shape in shapes if shape.rails
               for a, b in zip(shape.rails[0].coords, shape.rails[1].coords))


def _edge(result):
    return [shape for shape in result.shapes if shape.index == BORDER_INDEX and shape.kind == "satin"]


# contract-test: supporting surface=rest_api assertions=design-embroidery.prepare.satin-corners
def test_the_radius_is_a_tunable_constant_of_about_the_satin_width() -> None:
    assert TIP_RADIUS_FACTOR == pytest.approx(1.0)
    assert 1.5 <= edge_radius(3.0) <= 3.0
    # The centre line of a column gets half a width less, so its outer edge gets edge_radius.
    assert centre_radius(3.0) == pytest.approx(edge_radius(3.0) - 1.5)


# contract-test: supporting surface=rest_api assertions=design-embroidery.prepare.satin-corners
def test_a_sharp_tip_is_rounded_and_the_rest_of_the_outline_stays_as_it_is() -> None:
    tip = box(0, -20, 30, 20).union(Polygon([(30, -5.3), (60, 0), (30, 5.3)]))  # a 20 degree tip
    rounded, corners = round_area(tip, 3.0)
    assert corners >= 1
    # A 3 mm radius in a 20 degree tip moves the point back by r / sin(10 deg) - r.
    assert rounded.bounds[2] == pytest.approx(60 - (3 / math.sin(math.radians(10)) - 3), abs=0.3)
    # The long straight sides away from the corners did not move.
    assert rounded.boundary.distance(LineString([(0, -10), (0, 10)])) < 1e-6
    assert rounded.boundary.distance(LineString([(10, 20), (20, 20)])) < 1e-6


# contract-test: supporting surface=rest_api assertions=design-embroidery.prepare.satin-corners
def test_a_square_gets_slightly_rounded_corners_and_inward_notches_are_rounded_too() -> None:
    square = box(0, 0, 30, 30)
    rounded, corners = round_area(square, 3.0)
    assert corners == 4
    assert square.area - rounded.area == pytest.approx(4 * 9 * (1 - math.pi / 4), abs=0.2)
    notch = box(0, 0, 40, 20).difference(Polygon([(15, 20), (20, 8), (25, 20)]))
    filled, _ = round_area(notch, 3.0)
    assert filled.area > notch.area + 0.5 - (4 * 9 * (1 - math.pi / 4))
    assert filled.contains(Polygon([(19.8, 8.4), (20.2, 8.4), (20, 8.9)]))


# contract-test: supporting surface=rest_api assertions=design-embroidery.prepare.satin-corners
def test_thin_arms_and_slits_of_the_design_are_not_cut_off_or_closed() -> None:
    arm = box(0, 0, 30, 30).union(box(30, 14.5, 50, 15.5))
    rounded, _ = round_area(arm, 3.0)
    assert rounded.covers(box(30, 14.6, 49, 15.4))
    slit = box(0, 0, 40, 20).difference(box(19.5, 5, 20.5, 20))
    rounded, _ = round_area(slit, 3.0)
    assert not rounded.intersects(box(19.6, 8, 20.4, 19))


# contract-test: supporting surface=rest_api assertions=design-embroidery.prepare.satin-corners
def test_appliqué_satin_edge_has_no_long_stitch_at_a_sharp_tip(monkeypatch: pytest.MonkeyPatch) -> None:
    result = apply_applique(_prepared(FLAME_SVG), 3.0, "#222222")
    assert result.technical["applique_corners_rounded"] >= 1
    assert _longest_stitch(_edge(result)) <= 3.0 * 1.15
    # With the rounding switched off by the constant the same tip sews much longer stitches.
    monkeypatch.setattr(satin_corners, "TIP_RADIUS_FACTOR", 0.0)
    unrounded = apply_applique(_prepared(FLAME_SVG), 3.0, "#222222")
    assert _longest_stitch(_edge(unrounded)) > 3.0 * 1.6


# contract-test: supporting surface=rest_api assertions=design-embroidery.prepare.satin-corners
@pytest.mark.parametrize("svg", [FLAME_SVG, NOTCHED_SVG], ids=["sharp-tip", "narrow-notches"])
def test_appliqué_tack_down_follows_the_rounded_outline_and_stays_under_the_edge(svg: str) -> None:
    # The edge's outline is rounded once; rounding it again after growing it would close
    # the notches the tack-down follows and leave that line outside the satin edge.
    result = apply_applique(_prepared(svg), 3.0, "#222222")
    covered = None
    for shape in _edge(result):
        outer, inner = (Polygon(rail.coords) for rail in shape.rails)
        band = outer.symmetric_difference(inner)
        covered = band if covered is None else covered.union(band)
    for shape in result.shapes:
        if shape.index == TACK_DOWN_INDEX:
            assert covered.buffer(0.05).contains(shape.geom)


# contract-test: supporting surface=rest_api assertions=design-embroidery.prepare.satin-corners
def test_sew_on_border_satin_is_rounded_and_the_fill_keeps_its_sharp_corners() -> None:
    prepared = _prepared(SQUARE_SVG)
    fill = next(shape for shape in prepared.shapes if shape.kind == "fill")
    result = apply_border(_prepared(SQUARE_SVG), 3.0, "#222222")
    width = 3.0 + 0.45
    assert _longest_stitch(_edge(result)) <= width * 1.1
    design = next(shape for shape in result.shapes if shape.kind == "fill" and shape.index != BORDER_INDEX)
    # The design's square fill is sewn with its four sharp corners.
    assert len(design.geom.exterior.coords) == len(fill.geom.exterior.coords) == 5


# contract-test: supporting surface=rest_api assertions=design-embroidery.prepare.satin-corners
def test_a_drawn_satin_line_bend_is_rounded_but_a_running_line_keeps_its_corner() -> None:
    prepared = _prepared(LINES_SVG, 90.0)
    satin = [shape for shape in prepared.shapes if shape.kind == "satin"]
    running = [shape for shape in prepared.shapes if shape.kind == "running"]
    assert satin and running
    assert prepared.technical["satin_line_corners_rounded"] >= 1
    apex = min((point for shape in satin for point in shape.geom.coords), key=lambda point: point[1])
    sharp_apex = min((point for shape in running for point in shape.geom.coords), key=lambda point: point[1])
    # The satin line's apex is an arc: several points near the top, none at the sharp corner.
    near_top = [point for shape in satin for point in shape.geom.coords if point[1] < apex[1] + 0.5]
    assert len(near_top) >= 3
    # The running line keeps its single sharp apex vertex.
    assert sum(1 for shape in running for point in shape.geom.coords if point[1] < sharp_apex[1] + 0.5) == 1


# contract-test: supporting surface=rest_api assertions=design-embroidery.prepare.satin-corners
def test_round_line_keeps_the_ends_and_a_closed_line_stays_closed() -> None:
    line = LineString([(0, 0), (20, 0), (0, 6)])
    rounded, corners = round_line(line, 1.5)
    assert corners == 1
    assert rounded.coords[0] == (0.0, 0.0) and rounded.coords[-1] == (0.0, 6.0)
    ring = LineString([(0, 0), (30, 0), (15, 40), (0, 0)])
    closed, corners = round_line(ring, 1.5)
    assert corners == 3 and closed.is_ring
