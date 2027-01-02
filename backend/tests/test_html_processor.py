"""Email HTML post-processing tests.

These tests pin behavior for the shared newsletter HTML processor used by
templated email sends. They focus on preserving plain-text head metadata while
still applying OpenMates brand styling to visible body copy.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from lxml import html as lxml_html

from backend.core.api.app.routes import email as email_routes
from backend.core.api.app.services.email.html_processor import process_brand_name
from backend.core.api.app.services.email.renderer import render_mjml_template
from backend.core.api.app.services.email_template import EmailTemplateService
from backend.core.api.app.services.translations import TranslationService


# contract-test: direct surface=cli assertions=newsletter.campaign.accessible-event-layout
def test_brand_name_processor_leaves_html_title_plain() -> None:
    html = '<html><head><title>Upcoming OpenMates events</title></head><body><p>OpenMates</p></body></html>'

    processed = process_brand_name(html)

    assert "<title>Upcoming OpenMates events</title>" in processed
    assert '<body><p><a href="https://openmates.org"' in processed


# contract-test: direct surface=cli assertions=newsletter.campaign.accessible-event-layout
def test_brand_name_processor_leaves_mjml_title_plain() -> None:
    mjml = '<mjml><mj-head><mj-title>Upcoming OpenMates events</mj-title></mj-head><mj-body><mj-text>OpenMates</mj-text></mj-body></mjml>'

    processed = process_brand_name(mjml)

    assert "<mj-title>Upcoming OpenMates events</mj-title>" in processed
    assert '<mj-text><a href="https://openmates.org"' in processed

TEMPLATES = Path(__file__).parents[1] / "core/api/templates/email"
SAMPLES = json.loads((Path(__file__).parent / "fixtures/email/samples.json").read_text())
EVERY_EMAIL = [*SAMPLES["designs"], *SAMPLES["others"]]
LEGAL = {
    "imprint_url": "https://openmates.org/legal/imprint",
    "privacy_url": "https://openmates.org/legal/privacy",
    "terms_url": "https://openmates.org/legal/terms",
    "contact_email": "contact@openmates.org",
    "support_email": "support@openmates.org",
    "support_mailto": "mailto:support@openmates.org",
    "block_list_url": "https://app.openmates.org/block-email#email=preview%40example.com",
    "server_domain": "openmates.org",
    "greeting": "",
    "darkmode": False,
}


# contract-test: supporting surface=rest_api assertions=notifications.content.privacy-boundary
def test_samples_cover_every_email_template() -> None:
    assert {path.stem for path in TEMPLATES.glob("*.mjml")} == {sample["template"] for sample in EVERY_EMAIL}


# Every supported language: a text missing in one of them stops the whole email there.
# contract-test: supporting surface=rest_api assertions=notifications.content.privacy-boundary
@pytest.mark.parametrize("lang", ["en", "de", "zh", "es", "fr", "pt", "ru", "ja", "ko", "it", "tr", "vi", "id", "pl", "nl", "ar", "hi", "th", "cs", "sv", "he"])
@pytest.mark.parametrize("sample", EVERY_EMAIL, ids=lambda sample: sample["name"])
def test_every_email_renders_complete_and_readable_without_pictures(sample: dict, lang: str) -> None:
    context = {**LEGAL, **sample["context"], "lang": lang}
    context["t"] = TranslationService().get_translations(lang, variables=context)
    rendered = render_mjml_template(str(TEMPLATES), sample["template"], context)
    document = lxml_html.fromstring(rendered)
    visible = " ".join(node for node in document.xpath("//body//text()[not(ancestor::style)]"))

    assert not re.findall(r"\{[a-zA-Z_]+\}|\bUndefined\b|(?:^|\s)None(?:\s|$)", visible)
    assert all(link.get("href") for link in document.iter("a"))
    # With pictures blocked nothing may be missing: decorations are silent and
    # every button still says what it does.
    assert all(image.get("alt") is not None for image in document.iter("img"))
    for button in document.xpath('//a[contains(concat(" ", @class, " "), " btn ")]'):
        assert button.text_content().strip()
        assert all(image.get("alt") == "" for image in button.iter("img"))


# contract-test: supporting surface=rest_api assertions=notifications.content.privacy-boundary
@pytest.mark.parametrize("path", [route.path for route in email_routes.router.routes])
def test_every_email_preview_page_opens(path: str) -> None:
    app = FastAPI()
    app.include_router(email_routes.router)
    app.state.email_template_service = EmailTemplateService(None)
    response = TestClient(app).get(path, params={"lang": "de"})
    assert response.status_code == 200, response.text
    assert "<html" in response.text
