"""The footer sentence keeps the brand name readable on the blue footer."""

from backend.core.api.app.services.email.html_processor import process_brand_name


# contract-test: direct surface=cli assertions=newsletter.campaign.accessible-event-layout
def test_footer_sentence_brand_is_white():
    html = '<span class="footer-brand-line">This email was sent by OpenMates.</span><p>OpenMates body</p>'
    out = process_brand_name(html)
    footer, body = out.split("</span><p>", 1)[0], out.split("</span><p>", 1)[1]
    assert "#4867CD" not in footer
    assert "#000000" not in footer
    assert footer.count("#FFFFFF;\">Open</span>") == 1
    assert footer.count("#FFFFFF;\">Mates</span>") == 1
    assert "#4867CD" in body or "<mark>Open</mark>" in body
