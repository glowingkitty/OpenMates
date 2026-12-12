"""Round satin corners that are too sharp for a seamless satin column (shapely).

Assertion design-embroidery.prepare.satin-corners. A satin stitch runs straight
across its column. At a corner whose outer edge is sharper than the column is
wide, the inner edge of the column ends in a spike far inside the corner, so the
stitches at the tip get very long, loose and easy to snag. Every satin shape the
skill creates is therefore checked in code, corner by corner, before it is sewn,
with no judgement involved:

- a satin ring (the satin edge of a sew-on border or of an appliqué) rounds every
  corner of the area it runs along (``round_area``) so its outer edge has at least
  ``TIP_RADIUS_FACTOR`` times the column width as radius; the column's inner edge
  then has no spike and no stitch is longer than the column is wide;
- a satin column along a centre line (a drawn line or a band given as an outline)
  rounds every corner of its centre line (``round_line``) to half a width less,
  so its outer edge gets the same radius.

``round_area`` is a morphological opening (shrink, then grow back with round
joins) for corners that point outward and a closing (grow, then shrink back) for
corners that point inward. Both keep everything that is already round enough;
only the caps they cut off or fill in at sharp corners are applied, and only
caps that reach no deeper than ``MAX_CAP_DEPTH_RATIO`` times the length of the
rounded edge they leave, and inside which the old outline really turns: a
deeper piece is a narrow arm or slit of the design, not a corner, and is kept
(its own end is rounded with a smaller radius instead, as far as it is wide). A cap that would split or join
parts, or fill a hole, is kept too. Fill and running stitches never pass through
this module and keep their sharp corners. All values are millimetres at the sewn
size; the constants are meant to be tuned after a test stitch.
"""

from __future__ import annotations

import math

from shapely.geometry import LineString, Point, Polygon
from shapely.geometry.base import BaseGeometry
from shapely.ops import linemerge, unary_union

# Radius of a satin column's outer edge at any corner, in column widths (1.0: a 3 mm edge gets 3 mm).
TIP_RADIUS_FACTOR = 1.0
# Smallest radius tried where a part is too narrow for the full radius.
MIN_TIP_RADIUS_MM = 0.3
# A cut-off or filled-in piece reaching deeper than this many times the length of the rounded edge it
# leaves is a narrow arm or slit of the design, not a corner (corners from about 11 degrees still count).
MAX_CAP_DEPTH_RATIO = 3.0
# Pieces smaller than this are rounding noise of the outline, not a corner.
MIN_CAP_MM2 = 0.05
# The old outline must turn at least this much inside a piece for it to be a corner (not a straight edge).
MIN_CORNER_TURN_DEG = 30.0
# How far a cut or filled piece overlaps the shape, so the seam leaves no crack.
SEAM_MM = 0.001
# Arc resolution: points per quarter circle.
QUAD_SEGMENTS = 16
# Centre lines are simplified this much before their corners are found.
LINE_TOLERANCE_MM = 0.02
# A line corner that turns at least this much counts as rounded in the report.
COUNT_TURN_DEG = 20.0


def edge_radius(width: float) -> float:
    """Radius the outer edge of a ``width`` wide satin column gets at a corner."""
    return TIP_RADIUS_FACTOR * width


def centre_radius(width: float) -> float:
    """Radius the centre line of a ``width`` wide column gets, so its outer edge gets ``edge_radius``."""
    return max(0.0, edge_radius(width) - width / 2)


def _polygons(geometry: BaseGeometry) -> list[Polygon]:
    return [part for part in getattr(geometry, "geoms", [geometry]) if isinstance(part, Polygon) and not part.is_empty]


def _shape(geometry: BaseGeometry) -> tuple[int, int]:
    parts = _polygons(geometry)
    return len(parts), sum(len(part.interiors) for part in parts)


def _lines(geometry: BaseGeometry) -> list[LineString]:
    merged = linemerge(geometry) if not isinstance(geometry, LineString) else geometry
    return [part for part in getattr(merged, "geoms", [merged]) if isinstance(part, LineString) and len(part.coords) > 1]


def _turning(line: LineString) -> float:
    """Total change of direction along ``line``, in degrees."""
    coords = list(line.coords)
    total = 0.0
    for a, b, c in zip(coords, coords[1:], coords[2:]):
        u, v = _unit(a, b), _unit(b, c)
        if u is not None and v is not None:
            total += math.degrees(_turn(u, v))
    return total


def _is_cap(piece: Polygon, rounded: BaseGeometry) -> bool:
    """A corner cap: the old outline turns inside it, and it is short compared with where it joins the rounded edge."""
    if piece.area <= MIN_CAP_MM2:
        return False
    near_edge = rounded.boundary.buffer(0.01)
    joint = piece.exterior.intersection(near_edge)
    old = piece.exterior.difference(near_edge)
    if joint.length <= 0 or max((_turning(line) for line in _lines(old)), default=0.0) < MIN_CORNER_TURN_DEG:
        return False
    depth = max(joint.distance(Point(coord)) for coord in piece.exterior.coords)
    return depth <= MAX_CAP_DEPTH_RATIO * joint.length


def _opened(area: BaseGeometry, radius: float) -> BaseGeometry:
    return area.buffer(-radius, quad_segs=QUAD_SEGMENTS, join_style="round").buffer(
        radius, quad_segs=QUAD_SEGMENTS, join_style="round")


def _closed(area: BaseGeometry, radius: float) -> BaseGeometry:
    return area.buffer(radius, quad_segs=QUAD_SEGMENTS, join_style="round").buffer(
        -radius, quad_segs=QUAD_SEGMENTS, join_style="round")


def _apply(area: BaseGeometry, pieces: list[Polygon], cut: bool) -> tuple[BaseGeometry, int]:
    """Cut off (or fill in) each cap that keeps the parts and holes of ``area`` as they are."""
    applied = 0
    for piece in pieces:
        # The piece overlaps by a micrometre, so no hairline crack stays where it met the shape.
        overlap = piece.buffer(SEAM_MM, join_style="mitre")
        changed = area.difference(overlap) if cut else area.union(overlap)
        if _shape(changed) == _shape(area):
            area = changed
            applied += 1
    return area, applied


def round_area(area: BaseGeometry, radius: float) -> tuple[BaseGeometry, int]:
    """``area`` with every corner sharper than ``radius`` rounded, and how many corners changed."""
    if area.is_empty or radius < MIN_TIP_RADIUS_MM:
        return area, 0
    result = area
    corners = 0
    current = radius
    while current >= MIN_TIP_RADIUS_MM:
        opened = _opened(result, current)
        cuts = [piece for piece in _polygons(result.difference(opened)) if _is_cap(piece, opened)]
        result, applied = _apply(result, cuts, cut=True)
        corners += applied
        closed = _closed(result, current)
        fills = [piece for piece in _polygons(closed.difference(result)) if _is_cap(piece, closed)]
        result, applied = _apply(result, fills, cut=False)
        corners += applied
        current /= 2
    return (unary_union(_polygons(result)) if corners else area), corners


def _unit(a: tuple[float, float], b: tuple[float, float]) -> tuple[float, float] | None:
    length = math.dist(a, b)
    return None if length < 1e-9 else ((b[0] - a[0]) / length, (b[1] - a[1]) / length)


def _turn(u: tuple[float, float], v: tuple[float, float]) -> float:
    return abs(math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]))


def _meeting(p, b, c, d, reach: float) -> tuple[float, float] | None:
    """Where the line p->b, carried on past b, meets the line d->c carried back before c (within ``reach``)."""
    u, v = _unit(p, b), _unit(c, d)
    if u is None or v is None:
        return None
    cross = u[0] * v[1] - u[1] * v[0]
    if abs(cross) < 1e-9:
        return None
    wx, wy = c[0] - b[0], c[1] - b[1]
    along_u = (wx * v[1] - wy * v[0]) / cross
    along_v = (wx * u[1] - wy * u[0]) / cross
    if along_u < 0 or along_v < 0 or along_u > reach:
        return None
    return (b[0] + u[0] * along_u, b[1] + u[1] * along_u)


def _arc(b, u, v, radius: float, alpha: float) -> list[tuple[float, float]]:
    """Points of the arc of ``radius`` tangent to the incoming direction ``u`` and outgoing ``v`` at corner ``b``."""
    tangent = radius * math.tan(alpha / 2)
    start = (b[0] - u[0] * tangent, b[1] - u[1] * tangent)
    side = 1.0 if u[0] * v[1] - u[1] * v[0] > 0 else -1.0
    centre = (start[0] - u[1] * radius * side, start[1] + u[0] * radius * side)
    first = math.atan2(start[1] - centre[1], start[0] - centre[0])
    count = max(2, math.ceil(alpha / (math.pi / 2 / QUAD_SEGMENTS)))
    return [(centre[0] + radius * math.cos(first + side * alpha * k / count),
             centre[1] + radius * math.sin(first + side * alpha * k / count)) for k in range(count + 1)]


def _fillet(points: list[tuple[float, float]], radius: float) -> tuple[list[tuple[float, float]], int]:
    """Every inner vertex replaced by an arc of ``radius``; a turn spread over close vertices is one corner."""
    points = list(points)
    out = [points[0]]
    corners = 0
    k = 1
    while k < len(points) - 1:
        p, b, c = out[-1], points[k], points[k + 1]
        u, v = _unit(p, b), _unit(b, c)
        if u is None or v is None:
            points.pop(k)
            continue
        alpha = _turn(u, v)
        if alpha < 1e-4:
            out.append(b)
            k += 1
            continue
        last = k + 1 == len(points) - 1
        room = min(math.dist(p, b), math.dist(b, c) if last else math.dist(b, c) / 2)
        tangent = radius * math.tan(alpha / 2) if alpha < math.pi - 1e-6 else math.inf
        if tangent > room and not last:
            meeting = _meeting(p, b, c, points[k + 2], 4 * radius + math.dist(b, c))
            if meeting is not None:
                points[k:k + 2] = [meeting]
                continue
        used = radius if tangent <= room else (room / math.tan(alpha / 2) if alpha < math.pi - 1e-6 else 0.0)
        if used <= 1e-6:
            out.append(b)
        else:
            out.extend(_arc(b, u, v, used, alpha))
        corners += 1 if math.degrees(alpha) >= COUNT_TURN_DEG else 0
        k += 1
    out.append(points[-1])
    return out, corners


def round_line(line: LineString, radius: float) -> tuple[LineString, int]:
    """A satin centre line with every corner rounded to ``radius``, and how many sharp corners changed."""
    if radius < MIN_TIP_RADIUS_MM or line.is_empty or len(line.coords) < 3:
        return line, 0
    if line.is_ring:
        polygon = Polygon(line.coords)
        if polygon.is_valid and polygon.area > 0:
            rounded, corners = round_area(polygon, radius)
            parts = _polygons(rounded)
            if corners and len(parts) == 1:
                # Same direction and start as the drawn line, so the sewing order stays as it was.
                coords = list(parts[0].exterior.coords)[:-1]
                if parts[0].exterior.is_ccw != polygon.exterior.is_ccw:
                    coords.reverse()
                first = min(range(len(coords)), key=lambda index: math.dist(coords[index], line.coords[0]))
                ordered = coords[first:] + coords[:first]
                return LineString([*ordered, ordered[0]]), corners
            return line, 0
    simple = line.simplify(LINE_TOLERANCE_MM)
    points, corners = _fillet(list(simple.coords), radius)
    if not corners:
        return line, 0
    return LineString(points), corners
