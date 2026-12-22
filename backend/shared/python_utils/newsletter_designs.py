"""Structured newsletter sections and the selectable email designs.

An issue manifest may describe its content as ``sections`` instead of one
Markdown body. The same sections then feed every design:

- ``classic``: the existing newsletter look. The sections become one Markdown
  body (``sections_to_markdown``) rendered by the standard newsletter path.
- ``gradient`` and ``mates``: richer layouts in ``newsletter.mjml`` that read
  ``newsletter_sections`` from the context (``design_context``).

The design only changes the layout inside the ``newsletter`` template, so the
sender identity, unsubscribe headers, size guard and recipient policy stay the
same for every design.
"""

from __future__ import annotations

import html
import re
from pathlib import Path
from typing import Any, Dict, List, Optional

import yaml

NEWSLETTER_DESIGNS = ("classic", "gradient", "mates")
DEFAULT_DESIGN = "classic"

GRADIENTS_PATH = Path("frontend/packages/ui/src/tokens/sources/gradients.yml")
_BRAND_RE = re.compile(r"OpenMates")


def manifest_design(manifest: Dict[str, Any]) -> str:
    """Design stored in the manifest; unknown values are refused."""
    design = manifest.get("design") or DEFAULT_DESIGN
    if design not in NEWSLETTER_DESIGNS:
        raise ValueError(f"Unknown newsletter design: {design}")
    return design


def _text(value: Any, lang: str) -> str:
    if isinstance(value, dict):
        picked = value.get(lang) or value.get("en") or ""
        return str(picked)
    return "" if value is None else str(value)


def load_gradients(repo_root: Path) -> Dict[str, Dict[str, str]]:
    """App gradients from the design tokens, with ``*_ref`` primary colours resolved."""
    path = repo_root / GRADIENTS_PATH
    data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    primary = data.get("primary") or {}
    refs = {
        "color-primary-start": primary.get("start"),
        "color-primary-end": primary.get("end"),
    }
    resolved: Dict[str, Dict[str, str]] = {}
    for name, spec in (data.get("apps") or {}).items():
        start = spec.get("start") or refs.get(spec.get("start_ref", ""))
        end = spec.get("end") or refs.get(spec.get("end_ref", ""))
        if start and end:
            resolved[str(name)] = {"start": start, "end": end}
    resolved["primary"] = {"start": primary["start"], "end": primary["end"]}
    return resolved


def _gradient(gradients: Dict[str, Dict[str, str]], name: Optional[str]) -> Dict[str, str]:
    key = name or "primary"
    if key not in gradients:
        raise ValueError(f"Unknown app gradient in newsletter manifest: {key}")
    colors = gradients[key]
    return {
        "start": colors["start"],
        "end": colors["end"],
        "css": f"linear-gradient(135deg,{colors['start']} 9.04%,{colors['end']} 90.06%)",
    }


def _brand_html(fragment: str) -> str:
    """Pre-mark the brand name so the renderer's blue/black recolouring skips it.

    The shared brand processor only rewrites the literal word in text nodes. On
    gradient and dark surfaces its colours are unreadable, so these designs
    keep the surrounding text colour and only make the name bold.
    """
    return _BRAND_RE.sub('<b style="color:inherit;">Open</b><b style="color:inherit;">Mates</b>', fragment)


def _markdown_html(markdown: str, link_color: str) -> str:
    from markdown_it import MarkdownIt

    md = MarkdownIt("commonmark", {"html": False, "linkify": True, "breaks": False})
    rendered = md.render(markdown or "").strip()
    rendered = rendered.replace(
        "<a href=",
        f'<a style="color:{link_color};text-decoration:underline;font-weight:bold;" href=',
    )
    rendered = rendered.replace("<p>", '<p style="margin:0 0 12px 0;">')
    rendered = rendered.replace("<ul>", '<ul style="margin:0 0 12px 0;padding-left:20px;">')
    rendered = rendered.replace("<li>", '<li style="margin:0 0 6px 0;">')
    return _brand_html(rendered)


def _plain(value: str) -> str:
    return _brand_html(html.escape(value))


def design_sections(
    manifest: Dict[str, Any],
    lang: str,
    repo_root: Path,
    link_color: str = "#ffffff",
) -> List[Dict[str, Any]]:
    """Sections with escaped text, rendered Markdown and resolved gradients."""
    gradients = load_gradients(repo_root)
    sections: List[Dict[str, Any]] = []
    for raw in manifest.get("sections") or []:
        items = []
        for item in raw.get("items") or []:
            items.append(
                {
                    "icon": html.escape(_text(item.get("icon"), lang)),
                    "title": _plain(_text(item.get("title"), lang)),
                    "html": _markdown_html(_text(item.get("text_markdown"), lang), link_color),
                    "gradient": _gradient(gradients, item.get("gradient")),
                }
            )
        details = [
            {
                "label": _plain(_text(detail.get("label"), lang)),
                "value": _plain(_text(detail.get("value"), lang)),
            }
            for detail in raw.get("details") or []
        ]
        sections.append(
            {
                "id": str(raw.get("id") or ""),
                "eyebrow": _plain(_text(raw.get("eyebrow"), lang)),
                "title": _plain(_text(raw.get("title"), lang)),
                "html": _markdown_html(_text(raw.get("body_markdown"), lang), link_color),
                "note_html": _markdown_html(_text(raw.get("note_markdown"), lang), link_color),
                "cta_text": html.escape(_text(raw.get("cta_text"), lang)),
                "cta_url": html.escape(str(raw.get("cta_url") or ""), quote=True),
                "gradient": _gradient(gradients, raw.get("gradient")),
                "features": items,
                "details": details,
            }
        )
    return sections


def sections_to_markdown(manifest: Dict[str, Any], lang: str) -> Optional[str]:
    """One Markdown body for the classic design, built from the same sections.

    The first section's call to action uses the classic ``[cta]`` button (the
    manifest's ``cta_url``/``cta_text``); later ones become bold links.
    """
    sections = manifest.get("sections") or []
    if not sections:
        return None
    parts: List[str] = []
    intro = _text(manifest.get("intro_markdown"), lang).strip()
    if intro:
        parts.append(intro)
    for index, section in enumerate(sections):
        parts.append(f"## {_text(section.get('title'), lang)}")
        body = _text(section.get("body_markdown"), lang).strip()
        if body:
            parts.append(body)
        for item in section.get("items") or []:
            icon = _text(item.get("icon"), lang)
            title = _text(item.get("title"), lang)
            text = _text(item.get("text_markdown"), lang).strip()
            parts.append(f"- {icon} **{title}** {text}".replace("  ", " "))
        details = section.get("details") or []
        if details:
            parts.append(
                "\n".join(
                    f"- **{_text(d.get('label'), lang)}:** {_text(d.get('value'), lang)}" for d in details
                )
            )
        cta_text = _text(section.get("cta_text"), lang)
        cta_url = section.get("cta_url")
        if cta_text and cta_url:
            parts.append("[cta]" if index == 0 else f"**[{cta_text} →]({cta_url})**")
        note = _text(section.get("note_markdown"), lang).strip()
        if note:
            parts.append(f"*{note}*")
    outro = _text(manifest.get("outro_markdown"), lang).strip()
    if outro:
        parts.append(outro)
    return "\n\n".join(parts) + "\n"


def design_context(
    manifest: Dict[str, Any],
    lang: str,
    design: str,
    repo_root: Path,
) -> Dict[str, Any]:
    """Extra template context for the selected design."""
    if design not in NEWSLETTER_DESIGNS:
        raise ValueError(f"Unknown newsletter design: {design}")
    context: Dict[str, Any] = {
        "newsletter_design": design,
        "newsletter_preheader": html.escape(_text(manifest.get("preheader"), lang)),
    }
    if design == "classic":
        return context
    if not manifest.get("sections"):
        raise ValueError(f"The {design} newsletter design needs manifest sections")
    # Section cards are dark (gradient) or saturated (mates): white links.
    # The page text around them is dark navy (gradient) or light (mates).
    page_link = "#9fb4ff" if design == "gradient" else "#4867cd"
    context.update(
        {
            "newsletter_sections": design_sections(manifest, lang, repo_root, "#ffffff"),
            "newsletter_intro_html": _markdown_html(_text(manifest.get("intro_markdown"), lang), page_link),
            "newsletter_outro_html": _markdown_html(_text(manifest.get("outro_markdown"), lang), page_link),
            "newsletter_title_html": _plain(
                _text(manifest.get("title"), lang) or _text(manifest.get("subject"), lang)
            ),
            "newsletter_subtitle_html": _plain(_text(manifest.get("subtitle"), lang)),
            "newsletter_palette": [
                _gradient(load_gradients(repo_root), name)
                for name in ("ai", "code", "events", "secrets", "audio", "travel", "health", "finance")
            ],
        }
    )
    return context
