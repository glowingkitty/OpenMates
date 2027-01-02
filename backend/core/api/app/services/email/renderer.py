import os
import logging
import re
from datetime import date, datetime
from typing import Dict, Any
from babel.core import Locale
from babel.dates import format_skeleton
from babel.numbers import format_currency, format_decimal, get_currency_precision
from mjml import mjml2html
from jinja2 import Environment
from premailer import transform

from backend.core.api.app.services.email.mjml_processor import process_includes, embed_images
from backend.core.api.app.services.email.html_processor import (
    process_brand_name, process_design_links, process_mark_tags, process_link_tags,
)
from backend.shared.python_utils.frontend_url import get_frontend_base_url

logger = logging.getLogger(__name__)

# Class on the outer table of emails built from components/blocks.mjml.
DESIGN_MARKER = "om-mail"


def _locale(lang: str) -> Locale:
    """English emails write dates as "24 December"."""
    return Locale.parse("en_GB" if lang == "en" else lang)


def mail_date(value: Any, lang: str = "en", short: bool = False) -> str:
    """Day and month in the person's language, e.g. "24 December" or "24 Dec"."""
    day = value if isinstance(value, (date, datetime)) else date.fromisoformat(str(value)[:10])
    return format_skeleton("MMMd" if short else "MMMMd", day, locale=_locale(lang))


def mail_number(value: Any, lang: str = "en") -> str:
    """Grouped number, or an empty string when the caller has none."""
    return "" if value is None or value == "" else format_decimal(value, locale=_locale(lang))


def mail_money(minor_units: Any, currency: str | None, lang: str = "en") -> str:
    """Amount given in the smallest unit, or an empty string when the caller has none."""
    if minor_units is None or minor_units == "" or not currency:
        return ""
    code = currency.upper()
    value = float(minor_units) / 10 ** get_currency_precision(code)
    pattern = "#,##0.00\u00a0¤" if lang == "en" and code == "EUR" else None
    return format_currency(value, code, format=pattern, locale=_locale(lang))


def spaced_code(code: Any) -> str:
    """Show six digits in two groups; copying the code still gives six digits."""
    text = str(code)
    if not re.fullmatch(r"\d{6}", text):
        return text
    return f'{text[:3]}<span style="margin-left:5px;padding-left:.32em">{text[3:]}</span>'


JINJA = Environment()
JINJA.filters.update(
    mail_date=mail_date, mail_number=mail_number, mail_money=mail_money, spaced_code=spaced_code,
)


def with_asset_urls(context: Dict[Any, Any]) -> Dict[Any, Any]:
    """Pictures and the font come from the web app, like the reminder picture."""
    base = get_frontend_base_url()
    return {"email_assets_url": f"{base}/images/email", "email_fonts_url": f"{base}/fonts", "app_url": base, "lang": "en", **context}

def with_document_language(html: str, lang: str) -> str:
    """Restore the doctype premailer drops, and name language and reading direction."""
    direction = "rtl" if lang in ("ar", "he") else "ltr"
    return "<!DOCTYPE html>\n" + re.sub(r"<html\b", f'<html lang="{lang}" dir="{direction}"', html, count=1)


def render_mjml_template(
    templates_dir: str,
    template_name: str,
    context: Dict[Any, Any]
) -> str:
    """
    Renders an MJML template to HTML
    
    Args:
        templates_dir: Directory containing templates
        template_name: Name of the template file (without extension)
        context: Dictionary of context variables
        
    Returns:
        Rendered HTML content
    """
    try:
        # Load template file
        template_path = f"{template_name}.mjml"
        with open(os.path.join(templates_dir, template_path), 'r') as f:
            mjml_template = f.read()
        
        # Process includes (CSS and MJML components)
        processed_mjml = process_includes(templates_dir, mjml_template)
        
        # Render with Jinja to handle template variables
        context = with_asset_urls(context)
        jinja_template = JINJA.from_string(processed_mjml)
        rendered_mjml = jinja_template.render(**context)
        
        # Get dark mode setting from context
        dark_mode = context.get('darkmode', False)

        # Rendered templates can contain explicitly opted-in private previews.
        logger.debug("Rendered email template before image embedding")

        # Embed images as base64
        rendered_mjml = embed_images(templates_dir, rendered_mjml)

        # Convert to HTML with fallback handling
        html_output = convert_mjml_to_html(rendered_mjml, processed_mjml, context, dark_mode)

        # Brand-name and mark-tag processing runs on final HTML, not on MJML
        # source — injecting <a>/<mark> into MJML breaks the parser.
        if DESIGN_MARKER in html_output:
            html_output = process_design_links(html_output, dark_mode)
        else:
            html_output = process_brand_name(html_output, dark_mode)
            html_output = process_mark_tags(html_output)
            html_output = process_link_tags(html_output)

        # Convert CSS classes to inline styles for email compatibility
        # All template styles are bundled. Optional font stylesheets must not
        # make email dispatch depend on an external HTTP service.
        inlined_html = transform(html_output, allow_network=False)
        if DESIGN_MARKER in inlined_html:
            inlined_html = with_document_language(inlined_html, context["lang"])

        # Optional base-URL rewrite (used by send_newsletter.py --test-to so
        # test emails link to app.dev.openmates.org instead of prod). The
        # key is intentionally underscored so production templates can't
        # pick it up accidentally — only the newsletter dispatcher sets it.
        override = context.get("_base_url_override")
        if override and override != "https://openmates.org":
            inlined_html = inlined_html.replace("https://openmates.org", override)

        return inlined_html
        
    except FileNotFoundError as e:
        logger.error(f"Template file not found: {str(e)}")
        raise
    except Exception as e:
        logger.error("Error rendering email template (%s)", type(e).__name__)
        raise RuntimeError("Email template rendering failed") from None

def convert_mjml_to_html(
    mjml_content: str,
    original_mjml: str,
    context: Dict[Any, Any],
    dark_mode: bool
) -> str:
    """
    Convert MJML content to HTML with error handling and fallback
    
    Args:
        mjml_content: Processed MJML content with image embedding
        original_mjml: Original MJML content without image embedding (fallback)
        context: Template context variables
        dark_mode: Whether dark mode is enabled
        
    Returns:
        HTML output
    """
    try:
        # Try to convert with embedded images first
        logger.debug("Attempting to process MJML to HTML")
        html_output = mjml2html(mjml_content)
        logger.debug("Successfully processed MJML to HTML")
        return html_output
        
    except ValueError as e:
        error_msg = str(e)
        logger.error("MJML parsing error (%s)", type(e).__name__)
        
        # Extract position information from error message if available
        if "position" in error_msg:
            pos_match = re.search(r'position (\d+)\.\.(\d+)', error_msg)
            if pos_match:
                start_pos = int(pos_match.group(1))
                end_pos = int(pos_match.group(2))
                
                logger.error("Problematic MJML position %s-%s", start_pos, end_pos)
        
        # Fallback: Try using original image links instead
        logger.info("Falling back to original image links...")
        try:
            # Use a different approach - instead of embedding, use HTTP URLs
            jinja_template = JINJA.from_string(original_mjml)
            original_rendered = jinja_template.render(**context)
            html_output = mjml2html(original_rendered)
            logger.info("Fallback to original image links successful!")
            return html_output
        except Exception as e2:
            logger.error("All email conversion fallback attempts failed (%s)", type(e2).__name__)
            raise ValueError("Email template conversion failed") from None
