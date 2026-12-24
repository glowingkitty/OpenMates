"""Newsletter design contract tests.

A sectioned issue renders through the one ``newsletter`` template in three
designs. Every design keeps all content as real HTML text with working links,
stays below the email clipping budget, and has a plain-text part that carries
the link URLs. Design and subject overrides are limited to previews.
"""

from __future__ import annotations

import asyncio
from pathlib import Path

import pytest
from lxml import html as lxml_html

from backend.core.api.app.services.email_template import EmailTemplateService, html_to_plain_text
from backend.scripts import send_newsletter
from backend.shared.python_utils.newsletter_assets import NEWSLETTER_HTML_MAX_BYTES
from backend.shared.python_utils.newsletter_designs import (
    NEWSLETTER_DESIGNS,
    design_context,
    sections_to_markdown,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
BASE_URL = "https://app.dev.openmates.org"
SLUG = "apple-beta-and-40c3"
HUB_URL = "https://events.ccc.de/congress/2026/hub/event/openmates-meetup-privacy-first-ai-teammates-for-co/"


def _render(design: str, lang: str = "en") -> str:
    manifest = send_newsletter.load_manifest(SLUG)
    body = send_newsletter.load_body_text(manifest, lang)
    context = send_newsletter.build_context(
        manifest, lang, body, BASE_URL, None, False, True, design=design,
    )
    return EmailTemplateService(object()).render_template("newsletter", context, lang)


# contract-test: direct surface=cli assertions=newsletter.campaign.design-previews
@pytest.mark.parametrize("design", NEWSLETTER_DESIGNS)
@pytest.mark.parametrize("lang", ["en", "de"])
def test_every_design_keeps_content_links_and_size(design: str, lang: str) -> None:
    rendered = _render(design, lang)
    doc = lxml_html.fromstring(rendered)
    text = doc.text_content()

    assert len(rendered.encode("utf-8")) < NEWSLETTER_HTML_MAX_BYTES
    assert "40C3" in text
    assert "18:45" in text
    assert "TestFlight" in text
    hrefs = {a.get("href") for a in doc.iter("a")}
    assert HUB_URL in hrefs
    assert any(h and h.startswith("https://testflight.apple.com/join/") for h in hrefs)
    assert f"{BASE_URL}/#settings/newsletter" in hrefs
    # Every image the template embeds has alt text.
    # Content pictures are described; small decorations are explicitly silent.
    images = list(doc.iter("img"))
    assert images and all(img.get("alt") is not None for img in images)
    assert all(img.get("alt") for img in images if "/images/email/" not in (img.get("src") or ""))


# contract-test: direct surface=cli assertions=newsletter.campaign.design-previews
def test_gradient_designs_keep_brand_readable_and_offer_dark_mode() -> None:
    for design in ("gradient", "mates"):
        rendered = _render(design)
        assert 'content="light dark"' in rendered
        # Section text keeps its own colour instead of the blue/black brand marks.
        # Outlook fallback: every gradient cell also has a solid colour.
        assert "linear-gradient(135deg" in rendered and 'bgcolor="#4867cd"' in rendered
    mates = _render("mates")
    # The dark-mode block survives CSS inlining with its !important intact,
    # so it can override the inlined light colours.
    assert "prefers-color-scheme:dark" in mates.replace(" ", "")
    assert 'content="light dark"' in _render("classic")


# contract-test: direct surface=cli assertions=newsletter.campaign.design-previews
def test_plain_text_part_lists_link_urls_and_rows() -> None:
    plain = html_to_plain_text(_render("gradient"))

    assert "Try the early beta (https://testflight.apple.com/join/" in plain
    assert f"See the meetup on the 40C3 hub ({HUB_URL})" in plain
    assert "When Tuesday, 29 December, 18:45 to 19:45" in plain
    # The brand name is a link on every mention; its URL is not repeated.
    assert "OpenMates (https://openmates.org)" not in plain


# contract-test: direct surface=cli assertions=newsletter.campaign.design-previews
def test_classic_body_is_built_from_the_same_sections() -> None:
    manifest = send_newsletter.load_manifest(SLUG)
    body = sections_to_markdown(manifest, "en")

    assert body is not None
    assert body.count("[cta]") == 1
    assert f"({HUB_URL})" in body
    assert "## Come to our meetup at 40C3" in body
    with pytest.raises(ValueError):
        design_context(manifest, "en", "neon", REPO_ROOT)
    with pytest.raises(ValueError):
        design_context({**manifest, "sections": []}, "en", "mates", REPO_ROOT)


# contract-test: direct surface=cli assertions=newsletter.campaign.design-previews
def test_design_and_subject_overrides_are_refused_for_subscriber_delivery() -> None:
    sent = asyncio.run(
        send_newsletter.send_one(
            directus=None,
            email_template_service=None,
            manifest=send_newsletter.load_manifest(SLUG),
            subscriber_id="subscriber-1",
            recipient_email="reader@example.org",
            recipient_lang="en",
            darkmode=False,
            base_url=BASE_URL,
            unsubscribe_url=None,
            unsubscribe_token="token",
            design="mates",
            subject_prefix="[Draft C]",
        )
    )
    assert sent is False

    args = send_newsletter.build_parser().parse_args(
        ["--slug", SLUG, "--send", "--admin-email", "admin@example.org", "--design", "gradient"]
    )
    # Refused before any service, subscriber list or provider is touched.
    assert asyncio.run(send_newsletter.run(args)) == 2
