"""Appliqué: tack-down and satin edge of ready-made fabric, in one file (shapely).

Assertion design-embroidery.prepare.applique. The fabric is already printed, so
only the outline of the design is sewn and nothing inside it. The user lays the
fabric by hand on the stabiliser before sewing. Two stages are sewn in one file,
so they share one origin and stay aligned after re-hooping; every stage is its
own colour entry, which every format stores as a stop of the single-needle machine:

1. tack-down: one running-stitch line just inside the outline, fixing the fabric.
   Stop: the user takes the hoop off, trims the fabric close outside the
   tack-down (at most ``trim_mm``), and puts the hoop back.
2. satin edge: one dense satin column centred on the outline (half on the fabric,
   half on the stabiliser) that covers the tack-down and the cut edge, sewn like
   the edge of a patch (``satin_rings``: stitches square to the edge, underlay,
   pull compensation), ending with a trim.

Corners of the outline too sharp for the satin edge are rounded first
(``satin_corners``); the tack-down and the edge both follow the rounded outline.

All values are millimetres at the sewn size. Practice for the numbers: a satin
edge is 2-4 mm wide (3 mm usual), the tack-down lies inside the satin so it is
covered, and the fabric is cut about 1 mm outside the tack-down, so the cut edge
stays inside the outer half of the column.
"""

from __future__ import annotations

from dataclasses import replace

from shapely import affinity
from shapely.geometry import LineString, Polygon
from shapely.geometry.base import BaseGeometry

from .border import border_outline, design_silhouette
from .geometry import BORDER_INDEX, MARGIN_MM, Prepared, Shape2D, finish_order
from .limits import PipelineError
from .satin_corners import centre_radius, round_area
from .satin_ring import satin_rings

STAGES = ("tack_down", "satin_edge")
# Shape index of the tack-down line (it belongs to no source element).
TACK_DOWN_INDEX = BORDER_INDEX - 1
# A satin edge narrower than this cannot hold the tack-down and a cut edge inside it.
MIN_SATIN_MM = 2.0
DEFAULT_SATIN_MM = 3.0
# The tack-down lies this far inside the outline, so it is under the satin column.
TACK_INSET_MM = 0.5
# The satin column must reach at least this far past the tack-down and the cut edge.
COVER_MARGIN_MM = 0.5
# The fabric is trimmed at most this far outside the tack-down (standard: about 1 mm).
TRIM_MAX_MM = 1.0
# The tack-down is one plain running line (below 0.6 mm the preset sews no bean stitch).
TACK_DOWN_WIDTH_MM = 0.3
# Stage colours (a stop is a colour change, so the two stages never share one). The
# satin edge uses the requested colour; the tack-down avoids it.
# Notes about how the design itself would be sewn: nothing inside the outline is sewn here.
DESIGN_STITCH_NOTES = ("lines_running", "gradient_flattened")
STAGE_COLOUR_CHOICES = ("#d93a3a", "#2e6bd6", "#2e9e5b")


def applique_satin_mm(border_mm: float | None) -> float:
    """Satin edge width: the requested one, 3 mm without a request."""
    return DEFAULT_SATIN_MM if border_mm is None else border_mm


def check_satin_width(satin_mm: float) -> None:
    """The edge must be wide enough to cover the tack-down and the cut edge."""
    if satin_mm < MIN_SATIN_MM:
        raise PipelineError("sandbox_failed", f"An appliqué satin edge needs at least {MIN_SATIN_MM:g} mm; "
                                              f"{satin_mm:g} mm was asked for.")


def tack_inset_mm(satin_mm: float) -> float:
    """How far inside the outline the tack-down runs: under the column, with a margin to its inner edge."""
    return min(TACK_INSET_MM, max(0.0, satin_mm / 2 - COVER_MARGIN_MM))


def trim_mm(satin_mm: float) -> float:
    """How far outside the tack-down the fabric may be cut and still lie under the column."""
    return round(min(TRIM_MAX_MM, satin_mm / 2 + tack_inset_mm(satin_mm) - COVER_MARGIN_MM), 1)


def stage_colours(satin_colour: str) -> dict[str, str]:
    """A colour per stage; the tack-down differs from the satin colour."""
    free = [colour for colour in STAGE_COLOUR_CHOICES if colour != satin_colour]
    return {"tack_down": free[0], "satin_edge": satin_colour}


def applique_outline(prepared: Prepared) -> BaseGeometry:
    """The silhouette of everything the design would sew, with slits narrower than MIN_OPENING_MM closed."""
    return border_outline(design_silhouette(prepared.shapes), 0.0)


def rounded_applique_outline(outline: BaseGeometry, satin_mm: float) -> tuple[BaseGeometry, int]:
    """The outline with corners too sharp for the satin edge rounded, and how many corners changed.

    The satin edge is centred on the outline, so rounding the outline by half a
    width less than ``edge_radius`` gives the edge's outer side that radius. The
    tack-down follows the same rounded outline, so it stays under the satin edge
    and the fabric is cut along the shape the edge covers.
    """
    return round_area(outline, centre_radius(satin_mm))


def _polygons(geometry: BaseGeometry) -> list[Polygon]:
    return [part for part in getattr(geometry, "geoms", [geometry]) if isinstance(part, Polygon) and not part.is_empty]


def _rings(geometry: BaseGeometry) -> list[LineString]:
    """Every closed outline ring (outer edge and openings) as a line."""
    return [LineString(ring.coords) for part in _polygons(geometry) for ring in (part.exterior, *part.interiors)]


def tack_rings(outline: BaseGeometry, inset: float) -> tuple[list[LineString], int]:
    """Rings of the outline moved ``inset`` inward, and how many parts were too narrow and keep the outline itself."""
    rings: list[LineString] = []
    kept = 0
    for part in _polygons(outline):
        inner = _polygons(part.buffer(-inset, join_style="round")) if inset > 0 else [part]
        if not inner:
            rings.extend(_rings(part))
            kept += 1
            continue
        rings.extend(ring for polygon in inner for ring in _rings(polygon))
    return rings, kept


def edge_shapes(outline: BaseGeometry, satin_mm: float, colour: str) -> tuple[list[Shape2D], int]:
    """The satin edge centred on the outline, and how many rings fall back to a plain satin line.

    ``satin_rings`` lays its column inside the ring it gets (outside a hole), so
    it is given the outline grown by half the width: the column then spans the
    outline from half a width inside to half a width outside.
    """
    grown = outline.buffer(satin_mm / 2, join_style="round")
    rings = satin_rings(grown, satin_mm)
    satin = [Shape2D(BORDER_INDEX, colour, "satin", ring.centre, width=satin_mm, rails=ring.rails) for ring in rings]
    wanted = len(_rings(grown))
    if len(rings) == wanted:
        return satin, 0
    covered = [ring.band for ring in rings]
    fallback = [Shape2D(BORDER_INDEX, colour, "satin", line, width=satin_mm, linecap="round")
                for line in _rings(outline)
                if not any(band.contains(line.interpolate(0.5, normalized=True)) for band in covered)]
    return [*satin, *fallback], len(fallback)


def _translated(shape: Shape2D, dx: float, dy: float) -> Shape2D:
    rails = None if shape.rails is None else tuple(affinity.translate(rail, dx, dy) for rail in shape.rails)
    return replace(shape, geom=affinity.translate(shape.geom, dx, dy), rails=rails)


def applique_notes(satin_mm: float) -> list[dict[str, str | float]]:
    """Plain-language notes; ``mm`` is the number the translations insert."""
    return [
        {"code": "applique_added", "mm": satin_mm,
         "text": f"Appliqué: a tack-down line, a stop, then a {satin_mm:g} mm satin edge. "
                 "Nothing is sewn inside the outline"},
        {"code": "applique_prepare",
         "text": "Before sewing, lay the fabric flat over the whole outline on the stabilizer and hold it in place "
                 "with tape or temporary spray adhesive"},
        {"code": "applique_trim", "mm": trim_mm(satin_mm),
         "text": f"At the stop take the hoop off, trim the fabric within {trim_mm(satin_mm):g} mm "
                 "outside the tack-down and put the hoop back"},
    ]


def apply_applique(prepared: Prepared, satin_mm: float, colour: str) -> Prepared:
    """Replace the design by its appliqué stages, moved to the margin on a page grown by half the edge."""
    check_satin_width(satin_mm)
    outline = applique_outline(prepared)
    if outline.is_empty:
        raise PipelineError("sandbox_failed", "The appliqué outline could not be built for this design.")
    outline, corners = rounded_applique_outline(outline, satin_mm)
    colours = stage_colours(colour)
    inset = tack_inset_mm(satin_mm)
    tack, tack_kept = tack_rings(outline, inset)
    edge, edge_fallback = edge_shapes(outline, satin_mm, colours["satin_edge"])
    tacking = [Shape2D(TACK_DOWN_INDEX, colours["tack_down"], "running", ring, width=TACK_DOWN_WIDTH_MM)
               for ring in tack]
    x0, y0, x1, y1 = outline.buffer(satin_mm / 2, join_style="round").bounds
    dx, dy = MARGIN_MM - x0, MARGIN_MM - y0
    groups = [[_translated(shape, dx, dy) for shape in group] for group in (tacking, edge)]
    shapes = [shape for group in groups for shape in group]
    finish_order(shapes)
    # Every stage ends with a trim, so no thread is carried over to the next stage.
    for group in groups:
        group[-1].trim_after = True
    technical = {**prepared.technical, "applique_tack_inset_tenths": int(round(inset * 10)),
                 "applique_tack_parts_kept_on_outline": tack_kept, "applique_satin_rings": len(edge),
                 "applique_satin_fallback_rings": edge_fallback,
                 "applique_corners_rounded": corners, "thread_changes_grouped": len(STAGES) - 1}
    return replace(prepared, shapes=shapes, width_mm=x1 - x0, height_mm=y1 - y0,
                   notes=[*(note for note in prepared.notes if note["code"] not in DESIGN_STITCH_NOTES),
                          *applique_notes(satin_mm)], technical=technical, stages=list(STAGES))
