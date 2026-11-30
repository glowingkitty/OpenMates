"""Deterministic print and layout checks for authored Design scenes, plus scannable QR codes.

The visual reviewer sees a small raster, so it misses defects a printer would not:
text boxes that collide, text hidden under a later layer, copy in the trim margin,
type too small to read, low contrast and QR codes. These checks run on the typed
scene before the visual review and return short repair notes for the author.

Units: one scene unit is one CSS pixel at 96 per inch, the scale the PDF export
uses (0.75 pt per unit), so an A4 page is 794 x 1123 units.
"""

from __future__ import annotations

from dataclasses import dataclass
from itertools import groupby

from backend.apps.design.scene import DesignPage, DesignScene, ImageLayer, ShapeLayer, TextLayer
from backend.apps.design.scene_review import text_block

UNITS_PER_MM = 96 / 25.4
PAPER_MM = {
    "A6": (105, 148), "A5": (148, 210), "A4": (210, 297), "A3": (297, 420),
    "A2": (420, 594), "A1": (594, 841), "Letter": (215.9, 279.4),
}
PRINT_MARGIN_MM = 5
PRINT_MIN_FONT = 14  # 10.5 pt: the design rules' smallest print size; 9 pt read as fine print on a flyer
SCREEN_MIN_FONT_SHARE = 0.022  # of the short side: 24 units on a 1080 high slide
QR_MIN_MM = 25
QR_SCREEN_MIN_SHARE = 0.15
QR_QUIET_MODULES = 4
QR_RECTS_PER_LAYER = 90  # 5 commands per rectangle stays below the 512 command path limit
MAX_QR_CODES = 2


@dataclass(frozen=True)
class Box:
    x: float
    y: float
    width: float
    height: float

    @property
    def right(self) -> float:
        return self.x + self.width

    @property
    def bottom(self) -> float:
        return self.y + self.height

    def overlap(self, other: Box) -> float:
        width = min(self.right, other.right) - max(self.x, other.x)
        height = min(self.bottom, other.bottom) - max(self.y, other.y)
        return width * height if width > 0 and height > 0 else 0.0

    def contains(self, x: float, y: float) -> bool:
        return self.x <= x <= self.right and self.y <= y <= self.bottom


def paper_name(page: DesignPage) -> str | None:
    """Name of the ISO or Letter sheet the artboard matches in either orientation."""
    for name, (width, height) in PAPER_MM.items():
        size = sorted((width * UNITS_PER_MM, height * UNITS_PER_MM))
        if all(abs(a - b) <= 4 for a, b in zip(sorted((page.width, page.height)), size)):
            return name
    return None


def _box(layer) -> Box:
    return Box(layer.x, layer.y, layer.width, layer.height)


def _ink_box(layer: TextLayer) -> Box:
    """The area the wrapped text really covers, not the whole text box."""
    _, used_width, used_height, _ = text_block(layer)
    return Box(layer.x, layer.y, min(layer.width, used_width), min(layer.height, used_height))


def _luminance(color: str) -> float:
    def channel(value: int) -> float:
        c = value / 255
        return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4
    red, green, blue = (int(color[i:i + 2], 16) for i in (1, 3, 5))
    return 0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue)


def contrast(first: str, second: str) -> float:
    light, dark = sorted((_luminance(first), _luminance(second)), reverse=True)
    return (light + 0.05) / (dark + 0.05)


def _colours_below(page: DesignPage, index: int, x: float, y: float) -> list[str]:
    """Paint under a point, topmost first. A path may or may not cover the point, so both count."""
    colours: list[str] = []
    for layer in reversed(page.layers[:index]):
        if layer.hidden or isinstance(layer, TextLayer) or layer.rotation or not _box(layer).contains(x, y):
            continue
        if isinstance(layer, ImageLayer):
            return colours
        if isinstance(layer, ShapeLayer) and layer.shape == "ellipse":
            dx = (x - layer.x - layer.width / 2) / (layer.width / 2)
            dy = (y - layer.y - layer.height / 2) / (layer.height / 2)
            if dx * dx + dy * dy > 1:
                continue
        colours.append(layer.color)
        if isinstance(layer, ShapeLayer):
            return colours
    colours.append(page.background)
    return colours


def _is_qr(layer) -> bool:
    return layer.id == "qr" or layer.id.startswith("qr-")


def page_issues(page: DesignPage) -> list[str]:
    """Short, actionable repair notes for one page; an empty list means print ready."""
    issues: list[str] = []
    paper = paper_name(page)
    short = min(page.width, page.height)
    margin = PRINT_MARGIN_MM * UNITS_PER_MM if paper else short * 0.03
    min_font = PRINT_MIN_FONT if paper else round(short * SCREEN_MIN_FONT_SHARE)
    texts = [(i, layer) for i, layer in enumerate(page.layers) if isinstance(layer, TextLayer) and not layer.hidden]
    inks = {layer.id: _ink_box(layer) for _, layer in texts}
    for position, (index, layer) in enumerate(texts):
        ink = inks[layer.id]
        if layer.font_size < min_font:
            issues.append(f"{page.id}/{layer.id}: fontSize {layer.font_size:g} is too small to read; use at least {min_font}.")
        if not layer.rotation and (ink.x < margin or ink.y < margin or ink.right > page.width - margin
                                   or ink.bottom > page.height - margin):
            issues.append(f"{page.id}/{layer.id}: text is within {margin:.0f} units of the page edge; move it inside the margin.")
        for _, other in texts[position + 1:]:
            if not layer.rotation and not other.rotation and ink.overlap(inks[other.id]) > 4:
                issues.append(f"{page.id}/{layer.id} and {other.id}: text overlaps; give each its own space.")
        for above in page.layers[index + 1:]:
            if not above.hidden and not isinstance(above, TextLayer) and ink.overlap(_box(above)) > 4:
                issues.append(f"{page.id}/{layer.id}: layer {above.id} is drawn on top of this text; move it or reorder.")
                break
        if layer.rotation:
            continue
        if layer.height > max(2 * ink.height, ink.height + 3 * layer.font_size):
            issues.append(f"{page.id}/{layer.id}: box is {layer.height:.0f} units high but its text needs only "
                          f"{ink.height:.0f}; set the box to the text height and place it where it belongs, "
                          "for example centred in its row.")
        needed = 3.0 if layer.font_size >= 24 or (layer.font_size >= 18.66 and layer.weight >= 700) else 4.5
        samples = [(ink.x + ink.width * fx, ink.y + ink.height * fy) for fx in (0.05, 0.5, 0.95) for fy in (0.2, 0.8)]
        worst = min(contrast(layer.color, colour) for x, y in samples for colour in _colours_below(page, index, x, y))
        if worst < needed:
            issues.append(f"{page.id}/{layer.id}: text contrast {worst:.1f}:1 against what is behind it; needs {needed:g}:1.")
    for layer in page.layers:
        if layer.hidden or not _is_qr(layer) or not isinstance(layer, ShapeLayer):
            continue
        box = _box(layer)
        if box.x < margin or box.y < margin or box.right > page.width - margin or box.bottom > page.height - margin:
            issues.append(f"{page.id}/{layer.id}: QR code is within the page margin; move it inside.")
        for _, text in texts:
            if box.overlap(inks[text.id]) > 4:
                issues.append(f"{page.id}/{layer.id}: QR code overlaps text {text.id}.")
    return issues


def scene_issues(scene: DesignScene) -> list[str]:
    return [issue for page in scene.pages for issue in page_issues(page)]


def _qr_matrix(value: str) -> list[list[bool]]:
    from reportlab.graphics.barcode.qr import QrCodeWidget

    code = QrCodeWidget(value, barLevel="M").qr
    code.make()
    return [[bool(cell) for cell in row] for row in code.modules]


def _qr_layers(placeholder: ShapeLayer, value: str) -> list[dict]:
    """A white quiet-zone square and dark module paths in the placeholder's square."""
    matrix = _qr_matrix(value)
    size = len(matrix) + 2 * QR_QUIET_MODULES
    rectangles = []
    for row, cells in enumerate(matrix):
        column = 0
        for dark, run in groupby(cells):
            count = len(list(run))
            if dark:
                x, y = column + QR_QUIET_MODULES, row + QR_QUIET_MODULES
                rectangles.append(f"M {x} {y} H {x + count} V {y + 1} H {x} Z")
            column += count
    side = min(placeholder.width, placeholder.height)
    common = {"x": placeholder.x, "y": placeholder.y, "width": side, "height": side, "rotation": 0}
    layers = [{**common, "kind": "shape", "id": placeholder.id, "name": placeholder.name,
               "shape": "rectangle", "color": "#ffffff"}]
    for part in range(0, len(rectangles), QR_RECTS_PER_LAYER):
        layers.append({**common, "kind": "path", "id": f"{placeholder.id}-m{part // QR_RECTS_PER_LAYER}",
                       "name": f"{placeholder.name} modules", "path": " ".join(rectangles[part:part + QR_RECTS_PER_LAYER]),
                       "viewWidth": size, "viewHeight": size, "color": "#000000"})
    return layers


def insert_qr_codes(scene: DesignScene, targets: tuple[str, ...]) -> tuple[DesignScene, list[str]]:
    """Replace placeholder squares qr-1, qr-2 ... with real QR codes for the given targets.

    The author model only reserves the space; the code itself is generated here, so it
    always encodes the exact address and stays scannable.
    """
    if not targets:
        return scene, []
    document = scene.model_dump(by_alias=True, exclude_none=True)
    issues: list[str] = []
    for number, target in enumerate(targets[:MAX_QR_CODES], start=1):
        placeholder_id = f"qr-{number}"
        found = False
        for page_value, page in zip(document["pages"], scene.pages):
            layers = page_value["layers"]
            index = next((i for i, layer in enumerate(layers) if layer["id"] == placeholder_id), None)
            if index is None:
                continue
            found = True
            layer = page.layers[index]
            if not isinstance(layer, ShapeLayer):
                issues.append(f"{page.id}/{placeholder_id}: the QR placeholder must be a shape layer.")
                break
            side = min(layer.width, layer.height)
            minimum = QR_MIN_MM * UNITS_PER_MM if paper_name(page) else min(page.width, page.height) * QR_SCREEN_MIN_SHARE
            if side < minimum:
                issues.append(f"{page.id}/{placeholder_id}: QR code is {side:.0f} units; make it at least {minimum:.0f} square.")
            stale = {f"{placeholder_id}-m{part}" for part in range(64)}
            kept = [entry for entry in layers if entry["id"] not in stale]
            index = next(i for i, entry in enumerate(kept) if entry["id"] == placeholder_id)
            page_value["layers"] = kept[:index] + _qr_layers(layer, target) + kept[index + 1:]
            break
        if not found:
            issues.append(f"Add a square shape layer with id {placeholder_id} where the QR code for {target} goes.")
    return DesignScene.model_validate(document), issues
