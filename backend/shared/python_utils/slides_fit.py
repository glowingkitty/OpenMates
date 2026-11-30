"""Make every positioned slide text fit its box instead of being cut off.

The web renderer clips each element to its box, and the assistant writes boxes
before it can measure text. After a deck is normalised, each text element with
x, y, w and h is measured the way the renderer lays it out (line height 1.25,
list indent 1.2 em, one line per list item). Text that does not fit is fixed in
this order: grow the box into free space below it, shrink the type down to a
readable floor, and for lists move the remaining items onto a continuation
slide. The result is normalised again, so normalising it once more is a no-op.

Measurement uses cairo with the server's fonts, which are as wide as or wider
than the browser's Arial, so the result errs towards a little spare room.
"""

from __future__ import annotations

import html
import re
from dataclasses import dataclass, field

from backend.shared.python_utils.slides_markup import NormalisedDeck, normalise_slides_markup

LINE_HEIGHT = 1.25
LIST_INDENT_EM = 1.2
DEFAULT_SIZE = 40
MIN_SIZE = 24  # 2.2 % of a 1080 high slide, the smallest size still readable in a room
MIN_SHARE = 0.7  # never shrink below 70 % of the size the author chose
LIGHT_SHARE = 0.85  # lists shrink only this far before they are split
BOTTOM_MARGIN = 48
MAX_SPLITS_PER_SLIDE = 3
CANVAS_HEIGHTS = {"16:9": 1080, "16:10": 1200, "4:3": 1440}
_SANS = {"arial", "helvetica", "system-ui", "sans-serif", "verdana", "trebuchet ms"}
_SERIF = {"georgia", "times new roman", "serif"}
_MONO = {"courier new", "monospace"}

_ATTR_RE = re.compile(r'([a-z][a-z0-9-]*)="([^"]*)"')
_TEXT_RE = re.compile(r"^(?P<indent>\s*)<text (?P<attrs>[^>]*)>(?P<content>.*)</text>\s*$")
_THEME_RE = re.compile(r"^\s*<theme (?P<attrs>[^>]*)/>\s*$")
_DECK_RE = re.compile(r"^\s*<deck (?P<attrs>[^>]*)>\s*$")
_SLIDE_START_RE = re.compile(r"^\s*<slide (?P<attrs>[^>]*)>\s*$")
_BOX_RE = re.compile(r'^(?P<indent>\s*)<(?P<tag>[a-z]+) (?P<attrs>[^>]*?)/?>')
_LIST_RE = re.compile(r"^(?P<open><(?P<tag>ul|ol)>)(?P<items>(?:<li>.*?</li>)+)</(?P=tag)>$")
_ITEM_RE = re.compile(r"<li>(.*?)</li>")


@dataclass
class FitReport:
    """What the fit pass changed, for logs and the assistant's follow-up."""

    grown: list[str] = field(default_factory=list)
    enlarged: list[str] = field(default_factory=list)
    shrunk: list[str] = field(default_factory=list)
    split: list[str] = field(default_factory=list)
    still_overflowing: list[str] = field(default_factory=list)

    @property
    def changed(self) -> bool:
        return bool(self.grown or self.enlarged or self.shrunk or self.split)


def _attrs(source: str) -> dict[str, str]:
    return dict(_ATTR_RE.findall(source))


def _font_face(name: str) -> str:
    lowered = name.lower()
    if lowered in _SERIF:
        return "Georgia"
    if lowered in _MONO:
        return "monospace"
    return "Arial"


def _paragraphs(content: str) -> list[tuple[str, bool]]:
    """Plain paragraphs of an element's inline content; True marks list items (indented)."""
    content = re.sub(r"<br\s*/?>", "\n", content)
    parts: list[tuple[str, bool]] = []
    for chunk in re.split(r"(<[uo]l>.*?</[uo]l>)", content):
        if not chunk:
            continue
        if chunk.startswith(("<ul>", "<ol>")):
            parts.extend((_plain(item), True) for item in _ITEM_RE.findall(chunk))
        else:
            parts.extend((line, False) for line in _plain(chunk).split("\n"))
    return parts or [("", False)]


def _plain(fragment: str) -> str:
    return html.unescape(re.sub(r"<[^>]+>", "", fragment))


def _needed(content: str, width: float, size: float, face: str, bold: bool) -> tuple[float, float]:
    """Height the wrapped text needs and its widest word, in canvas units."""
    import cairocffi as cairo

    context = cairo.Context(cairo.ImageSurface(cairo.FORMAT_A8, 1, 1))
    context.select_font_face(face, cairo.FONT_SLANT_NORMAL,
                             cairo.FONT_WEIGHT_BOLD if bold else cairo.FONT_WEIGHT_NORMAL)
    context.set_font_size(size)
    lines = 0
    widest_word = 0.0
    for text, indented in _paragraphs(content):
        available = width - (LIST_INDENT_EM * size if indented else 0)
        line = ""
        count = 1
        for word in text.split():
            widest_word = max(widest_word, context.text_extents(word)[4] - available)
            candidate = f"{line} {word}" if line else word
            if line and context.text_extents(candidate)[4] > available:
                count += 1
                line = word
            else:
                line = candidate
        lines += count
    return lines * size * LINE_HEIGHT, widest_word


@dataclass
class _Text:
    index: int
    indent: str
    attrs: dict[str, str]
    content: str

    def box(self) -> tuple[int, int, int, int] | None:
        return _box_of(self.attrs)


def _box_of(attrs: dict[str, str]) -> tuple[int, int, int, int] | None:
    try:
        x, y, w, h = (int(float(attrs[key])) for key in ("x", "y", "w", "h"))
    except (KeyError, ValueError):
        return None
    return x, y, w, h


def _serialise(text: _Text) -> str:
    attrs = " ".join(f'{key}="{value}"' for key, value in text.attrs.items())
    return f"{text.indent}<text {attrs}>{text.content}</text>"


def _boxes(lines: list[str]) -> list[tuple[int, tuple[int, int, int, int]]]:
    result = []
    for index, line in enumerate(lines):
        match = _BOX_RE.match(line)
        if not match or match["tag"] in ("slide", "notes", "theme", "deck", "item"):
            continue
        box = _box_of(_attrs(match["attrs"]))
        if box is not None:
            result.append((index, box))
    return result


def _room_below(lines: list[str], text: _Text, box: tuple[int, int, int, int], canvas_height: int) -> int:
    """Lowest bottom edge the box may grow to without reaching another element below it."""
    x, y, w, h = box
    limit = canvas_height - BOTTOM_MARGIN
    for index, (ox, oy, ow, oh) in _boxes(lines):
        if index == text.index or oy < y + h:
            continue
        if ox < x + w and x < ox + ow and not _is_backdrop(lines[index], (x, y, w, h), (ox, oy, ow, oh)):
            limit = min(limit, oy - 16)
    return max(limit, y + h)


def _is_backdrop(line: str, box: tuple[int, int, int, int], other: tuple[int, int, int, int]) -> bool:
    """A shape that already contains the text box is a backdrop, not a neighbour."""
    x, y, w, h = box
    ox, oy, ow, oh = other
    return line.lstrip().startswith("<shape") and ox <= x and oy <= y and ox + ow >= x + w


def _fits(text: _Text, size: float, height: float, face: str, bold: bool) -> bool:
    needed, word_overflow = _needed(text.content, float(text.attrs["w"]), size, face, bold)
    return needed <= height and word_overflow <= 0


def _shrunk(text: _Text, size: float, floor: float, height: float, face: str, bold: bool) -> float | None:
    """Largest size from size down to floor (steps of 2) at which the text fits, or None."""
    smaller = size
    while smaller - 2 >= floor and not _fits(text, smaller, height, face, bold):
        smaller -= 2
    return smaller if _fits(text, smaller, height, face, bold) else None


def _fit_slide(lines: list[str], fonts: dict[str, str], canvas_height: int, slide_id: str,
               report: FitReport) -> list[list[str]]:
    """Fix the text of one slide; returns the slide plus any continuation slides (as line lists)."""
    extra: list[list[str]] = []
    for index, line in enumerate(lines):
        match = _TEXT_RE.match(line)
        if not match:
            continue
        text = _Text(index, match["indent"], _attrs(match["attrs"]), match["content"])
        box = text.box()
        if box is None:
            continue
        label = f"{slide_id}/{text.attrs.get('id', '?')}"
        role = text.attrs.get("role", "body")
        font = text.attrs.get("font", "heading" if role == "title" else "body")
        face = _font_face(fonts.get(font, font))
        weight = text.attrs.get("weight", "normal")
        bold = weight == "bold" or (weight.isdigit() and int(weight) >= 600) or "<b>" in text.content
        size = float(text.attrs.get("size", DEFAULT_SIZE))
        if size < MIN_SIZE:
            # Text below the room-readable size is raised to it; the steps below then grow,
            # split or (down to this floor) shrink it like any other text.
            size = MIN_SIZE
            text.attrs["size"] = str(MIN_SIZE)
            lines[index] = _serialise(text)
            report.enlarged.append(label)
        if _fits(text, size, box[3], face, bold):
            continue
        bottom = _room_below(lines, text, box, canvas_height)
        tallest = bottom - box[1]
        needed, _ = _needed(text.content, box[2], size, face, bold)
        if _fits(text, size, tallest, face, bold):
            text.attrs["h"] = str(int(needed + 0.5 * size) if needed + 0.5 * size <= tallest else tallest)
            report.grown.append(label)
            lines[index] = _serialise(text)
            continue
        floor = min(size, max(MIN_SIZE, round(size * MIN_SHARE)))
        listing = _LIST_RE.match(text.content)
        items = _ITEM_RE.findall(text.content) if listing else []
        can_split = len(items) >= 2 and len(extra) < MAX_SPLITS_PER_SLIDE
        light = min(size, max(MIN_SIZE, round(size * LIGHT_SHARE)))
        smaller = _shrunk(text, size, light if can_split else floor, tallest, face, bold)
        if smaller is not None:
            text.attrs["size"] = str(int(smaller))
            needed, _ = _needed(text.content, box[2], smaller, face, bold)
            text.attrs["h"] = str(max(box[3], min(tallest, int(needed + 0.5 * smaller))))
            report.shrunk.append(label)
            lines[index] = _serialise(text)
            continue
        if can_split and listing is not None:
            keep = len(items) - 1
            while keep > 1:
                text.content = f"{listing['open']}{''.join(f'<li>{i}</li>' for i in items[:keep])}</{listing['tag']}>"
                if _fits(text, size, tallest, face, bold):
                    break
                keep -= 1
            text.content = f"{listing['open']}{''.join(f'<li>{i}</li>' for i in items[:keep])}</{listing['tag']}>"
            text.attrs["h"] = str(tallest)
            lines[index] = _serialise(text)
            rest = _Text(index, text.indent, dict(text.attrs),
                         f"{listing['open']}{''.join(f'<li>{i}</li>' for i in items[keep:])}</{listing['tag']}>")
            continuation = list(lines)
            continuation[index] = _serialise(rest)
            report.split.append(label)
            more = _fit_slide(continuation, fonts, canvas_height, slide_id, report)
            extra.extend(more)
            continue
        text.attrs["size"] = str(int(floor))
        text.attrs["h"] = str(tallest)
        lines[index] = _serialise(text)
        report.shrunk.append(label)
        if not _fits(text, floor, tallest, face, bold):
            report.still_overflowing.append(label)
    return [lines, *extra]


def _continuation(lines: list[str], slide_id: str, number: int, used_ids: set[str]) -> list[str]:
    """A continuation slide: new slide id, element ids suffixed, notes say it continues."""
    new_id = f"{slide_id[:28]}-c{number}"
    while new_id in used_ids:
        number += 1
        new_id = f"{slide_id[:28]}-c{number}"
    used_ids.add(new_id)
    result = []
    for line in lines:
        if _SLIDE_START_RE.match(line):
            line = re.sub(r'id="[^"]*"', f'id="{new_id}"', line, count=1)
        elif re.search(r'<[a-z]+ id="', line) and not line.lstrip().startswith("<slide"):
            line = re.sub(r'id="([^"]*)"', lambda m: f'id="{m[1][:26]}-c{number}"', line, count=1)
        elif line.strip().startswith("<notes>"):
            line = re.sub(r"<notes>.*</notes>", "<notes>Continued from the previous slide.</notes>", line)
        result.append(line)
    return result


def fit_deck_text(deck: NormalisedDeck) -> tuple[NormalisedDeck, FitReport]:
    """Return the deck with every positioned text fitting its box, and what was changed."""
    report = FitReport()
    if deck.kind != "deck":
        return deck, report
    source = deck.markup.split("\n")
    fonts = {"heading": "Arial", "body": "Arial"}
    canvas_height = CANVAS_HEIGHTS.get(deck.aspect, 1080)
    out: list[str] = []
    slide: list[str] | None = None
    slide_id = ""
    used_ids = {m for m in re.findall(r'<slide id="([^"]*)"', deck.markup)}
    for line in source:
        theme = _THEME_RE.match(line)
        if theme:
            fonts.update({key: value for key, value in _attrs(theme["attrs"]).items() if key in ("heading", "body")})
        start = _SLIDE_START_RE.match(line)
        if start:
            slide = [line]
            slide_id = _attrs(start["attrs"]).get("id", "s")
            continue
        if slide is not None:
            slide.append(line)
            if line.strip() == "</slide>":
                fitted = _fit_slide(slide, fonts, canvas_height, slide_id, report)
                out.extend(fitted[0])
                for number, extra in enumerate(fitted[1:], start=1):
                    out.extend(_continuation(extra, slide_id, number, used_ids))
                slide = None
            continue
        out.append(line)
    if not report.changed:
        return deck, report
    return normalise_slides_markup("\n".join(out)), report
