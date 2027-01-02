#!/usr/bin/env python3
"""
Send an OpenMates newsletter issue to confirmed subscribers.

The authoring workspace (openmates-marketing/) lives on the admin's dev
machine. Before sending, the admin runs ``publish_newsletter.py``, which
captures every file the dispatcher needs into the OpenMates repo:

    backend/newsletters/issues/<slug>.yml
        Email-level metadata: subject/subtitle/cta_text per language,
        category, body i18n key, video info, and ``sent_at`` (this script
        writes it after a successful broadcast to block double-sends).

    frontend/packages/ui/src/i18n/sources/demo_chats/<kind>_<slug>.yml
        Translation keys incl. the markdown body for the chat + email.

    backend/newsletters/asset-map.json and website static/newsletter-assets/
        Reviewed compressed public images. Generate with
        scripts/publish_newsletter_assets.py --manifest <campaign.yml> and
        deploy the website and bundled backend index before sending.

This script therefore only ever reads committed repo state — prod doesn't
need access to openmates-marketing/.

Three-step workflow on dev (mandatory order):

    1. --dry-run [--render-to <path>]
       Render a preview; no email sent.

    2. --test-to <email>   (default test address: testing@openmates.org)
       One email via Brevo to a single address (no subscriber list,
       no sent_at write).

       Domain selection for links inside the email:
         --test-to  → links point to app.dev.openmates.org (dev webapp)
         --send     → links point to openmates.org (prod webapp)
       Override with --base-url if you need prod links in a test send
       (e.g. --base-url https://openmates.org).

    3. --send --admin-email <email>
       Sends preview emails (EN + DE) to the admin, waits for the admin to
       type "received and checked", then broadcasts to all eligible subscribers.

       Before sending to each subscriber, reserves a row in the unified
       ``email_deliveries`` Directus collection. If a row already exists for
       this newsletter/subscriber pair, the subscriber is skipped — so the
       script is safe to re-run or resume after a failure.

       Broadcasts to every confirmed subscriber whose
       ``categories[<this issue's category>]`` is true. Prompts for a typed
       ``SEND`` confirmation, refuses piped stdin, and writes ``sent_at`` to
       the manifest so the next accidental re-run aborts.

       --resume  Skip the admin preview and "received and checked" prompt when
                 resuming a partially completed broadcast. Already-sent
                 subscribers are skipped via Directus delivery records.

       --simulate  Dry-run the full broadcast loop (Directus checks, status
                   bar, summary) without actually sending any emails. Use this
                   to verify the progress bar and delivery-check logic.

Usage:
    docker exec -it api python /app/backend/scripts/send_newsletter.py \\
        --slug <slug> --dry-run --render-to /tmp/preview.html --lang en

    docker exec -it api python /app/backend/scripts/send_newsletter.py \\
        --slug <slug> --test-to testing@openmates.org --lang en

    # Test send with prod links (to verify final URLs before broadcast):
    docker exec -it api python /app/backend/scripts/send_newsletter.py \\
        --slug <slug> --test-to admin@openmates.org --lang en \\
        --base-url https://openmates.org

    # Normal broadcast:
    docker exec -it api python /app/backend/scripts/send_newsletter.py \\
        --slug <slug> --send --admin-email admin@openmates.org

    # Simulate broadcast (no emails sent, exercises status bar):
    docker exec -it api python /app/backend/scripts/send_newsletter.py \\
        --slug <slug> --send --admin-email admin@openmates.org --simulate

    # Resume after connection failure:
    docker exec -it api python /app/backend/scripts/send_newsletter.py \\
        --slug <slug> --send --admin-email admin@openmates.org --resume

    # OpenMates Events admin preview only (EN + DE to one admin, no subscriber fetch):
    docker exec api python /app/backend/scripts/send_newsletter.py \\
        --events-preview --admin-email admin@openmates.org

    # OpenMates Events broadcast simulation (fetches eligible subscribers, no sends):
    docker exec api python /app/backend/scripts/send_newsletter.py \\
        --events-preview --send --admin-email admin@openmates.org --simulate

Directus prerequisite:
    The ``email_deliveries`` collection must exist. It is defined in
    backend/core/directus/schemas/email_deliveries.yml and is required for
    production broadcasts. Without it, --send fails closed.
"""

from __future__ import annotations

import argparse
import asyncio
import html
import json
import logging
import os
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import TYPE_CHECKING, Any, Dict, List, Optional, Set
from zoneinfo import ZoneInfo

import yaml

if TYPE_CHECKING:
    from backend.core.api.app.services.directus.directus import DirectusService
    from backend.core.api.app.services.email_template import EmailTemplateService

SCRIPT_REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_REPO_ROOT = Path(os.getenv("OPENMATES_REPO_ROOT", "/app"))
if not DEFAULT_REPO_ROOT.exists():
    DEFAULT_REPO_ROOT = SCRIPT_REPO_ROOT
sys.path.insert(0, str(DEFAULT_REPO_ROOT))

from backend.core.api.app.utils.log_filters import SensitiveDataFilter  # noqa: E402
from backend.core.api.app.utils.newsletter_utils import (  # noqa: E402
    check_ignored_email,
    is_subscriber_allowed_for_category,
)
from backend.shared.python_utils.events_newsletter_generator import (  # noqa: E402
    build_events_email_html,
    build_events_preview_manifest,
)
from backend.shared.python_utils.openmates_event_registry import load_openmates_events  # noqa: E402
from backend.shared.python_utils.newsletter_assets import newsletter_image_url  # noqa: E402
from backend.shared.python_utils.newsletter_designs import (  # noqa: E402
    NEWSLETTER_DESIGNS,
    design_context,
    manifest_design,
    sections_to_markdown,
)
from backend.shared.python_utils.repo_file_ownership import hand_back_on_exit  # noqa: E402 - imported after the sys.path setup above
from backend.shared.python_utils.frontend_url import get_frontend_base_url  # noqa: E402 - imported after the sys.path setup above
from backend.shared.python_utils.live_email_policy import require_live_email  # noqa: E402

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s - %(name)s - %(levelname)s - %(message)s",
)
logger = logging.getLogger(__name__)
logger.addFilter(SensitiveDataFilter())

REPO_ROOT = DEFAULT_REPO_ROOT
ISSUES_DIR = REPO_ROOT / "backend" / "newsletters" / "issues"
I18N_DIR = REPO_ROOT / "frontend" / "packages" / "ui" / "src" / "i18n" / "sources" / "demo_chats"
AUDIT_LOG_DIR = Path("/app/logs/newsletters")
SEND_DELAY_SECONDS = 0.5
CONFIRM_TOKEN = "SEND"
SUPPORTED_LANGS = ("en", "de")

# Hash parameter that triggers auto-play of the chat's header video in
# fullscreen (see ActiveChat.svelte hash routing → chatVideoFullscreenStore).
AUTOPLAY_VIDEO_PARAM = "autoplay-video"

# Source references are resolved through the bundled public asset index. Images
# are compressed and published by scripts/publish_newsletter_assets.py.
INTRO_THUMBNAIL_PATH_TEMPLATE = (
    "frontend/apps/web_app/static/newsletter-assets/intro-thumbnail-{lang}.jpg"
)
EVENTS_CAMPAIGN_TYPE = "openmates_events"
EVENTS_TIMEZONE = ZoneInfo("Europe/Berlin")


def _require_preview_recipient(recipient: str) -> None:
    """Explicit newsletter previews require exact live-delivery approval."""
    if os.getenv("OPENMATES_CI_MAIL_CAPTURE") != "1":
        require_live_email(recipient, email_type="newsletter", test_traffic=True)


# ── Status bar ──────────────────────────────────────────────────────────────

class StatusBar:
    """In-place terminal progress bar for the broadcast loop.

    Writes a single line to stdout using ``\\r`` so it overwrites itself on
    each update. All INFO-level log output is suppressed on the root logger
    while the bar is active so vault/service chatter doesn't break the line.
    Call ``finish()`` to emit a final newline and restore log levels.
    """

    def __init__(self, total: int, simulate: bool = False) -> None:
        self.total = total
        self.simulate = simulate
        self.sent = 0
        self.failed = 0
        self.skipped = 0
        self._start = time.monotonic()
        self._root_logger = logging.getLogger()
        self._saved_level = self._root_logger.level
        self._root_logger.setLevel(logging.WARNING)

    def update(self, sent: int, failed: int, skipped: int) -> None:
        self.sent = sent
        self.failed = failed
        self.skipped = skipped
        self._render()

    def _eta(self, done: int) -> str:
        if done == 0:
            return "?"
        elapsed = time.monotonic() - self._start
        remaining = (elapsed / done) * (self.total - done)
        if remaining < 60:
            return f"{int(remaining)}s"
        return f"{int(remaining // 60)}m {int(remaining % 60)}s"

    def _render(self) -> None:
        done = self.sent + self.failed + self.skipped
        pct = int(done / self.total * 100) if self.total else 0
        bar_width = 24
        filled = int(bar_width * done / self.total) if self.total else 0
        bar = "█" * filled + "░" * (bar_width - filled)
        w = len(str(self.total))
        sim = "  [SIMULATE]" if self.simulate else ""
        line = (
            f"\r  {bar} {pct:3d}%  {done:{w}}/{self.total}"
            f"  sent:{self.sent}  failed:{self.failed}"
            f"  skipped:{self.skipped}  eta:{self._eta(done)}{sim}   "
        )
        sys.stdout.write(line)
        sys.stdout.flush()

    def finish(self) -> None:
        sys.stdout.write("\n")
        sys.stdout.flush()
        self._root_logger.setLevel(self._saved_level)


# ── Helpers ──────────────────────────────────────────────────────────────────

def _mask_email(email: str) -> str:
    if not email or "@" not in email:
        return "***"
    local, _, domain = email.partition("@")
    visible = local[:2] if len(local) >= 2 else local
    return f"{visible}***@{domain}"


def load_manifest(slug: str) -> Dict[str, Any]:
    path = ISSUES_DIR / f"{slug}.yml"
    if not path.exists():
        raise FileNotFoundError(
            f"Newsletter manifest not found: {path}. Run publish_newsletter.py first."
        )
    manifest = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    if not isinstance(manifest, dict):
        raise ValueError(f"Invalid manifest (not a mapping): {path}")

    required = ("slug", "kind", "category", "chat_id", "subject", "body_i18n_key")
    for field in required:
        if field not in manifest:
            raise ValueError(f"Manifest {path.name} missing required field: {field}")
    if manifest["kind"] not in ("announcements", "tips"):
        raise ValueError(f"Manifest kind must be announcements|tips (got {manifest['kind']!r})")
    return manifest


def load_body_text(manifest: Dict[str, Any], lang: str) -> Optional[str]:
    """Read the raw markdown body for the given language from the i18n YAML.

    We parse the committed YAML file directly (rather than going through
    TranslationService) because the script only needs two languages and a
    raw-string pass; no variable interpolation, no fallback-to-EN logic.
    """
    inline_body = manifest.get("body_markdown")
    if isinstance(inline_body, dict):
        value = inline_body.get(lang)
        if isinstance(value, str) and value.strip():
            return value

    # Structured issues: the classic design reads the same sections as one body.
    sectioned_body = sections_to_markdown(manifest, lang)
    if sectioned_body:
        return sectioned_body

    # body_i18n_key = "demo_chats.<kind>_<snake_slug>.message"
    body_key = manifest.get("body_i18n_key")
    if not isinstance(body_key, str):
        return None
    m = re.match(r"^demo_chats\.([a-z0-9_]+)\.message$", body_key)
    if not m:
        raise ValueError(f"Unexpected body_i18n_key format: {body_key}")
    snake_name = m.group(1)
    yml_path = I18N_DIR / f"{snake_name}.yml"
    if not yml_path.exists():
        raise FileNotFoundError(
            f"Demo chat i18n source not found: {yml_path}. Did publish_newsletter.py run?"
        )
    parsed = yaml.safe_load(yml_path.read_text(encoding="utf-8")) or {}
    email_body = parsed.get("email_body") or parsed.get("message") or {}
    if not isinstance(email_body, dict):
        return None
    value = email_body.get(lang)
    if value and value.strip():
        return value
    return None


def load_broadcast_manifest(args: argparse.Namespace) -> Dict[str, Any]:
    """Load either a published issue manifest or the registry-backed events campaign."""

    if args.events_preview:
        if args.slug:
            raise ValueError("--slug cannot be combined with --events-preview")
        run_at = _parse_events_run_at(args.run_at)
        manifest = build_events_preview_manifest(load_openmates_events(), run_at)
        payload_hash = (manifest.get("metadata") or {}).get("payload_hash")
        logger.info(
            "Loaded events newsletter campaign: %s payload_hash=%s",
            manifest["slug"],
            payload_hash,
        )
        return manifest

    if not args.slug:
        raise ValueError("--slug is required (matches backend/newsletters/issues/<slug>.yml).")
    manifest = load_manifest(args.slug)
    logger.info(f"Loaded manifest: {manifest['slug']} ({manifest['kind']}/{manifest['category']})")
    return manifest


def _video_link_for_manifest(manifest: Dict[str, Any], base_url: str) -> str:
    """Return the URL the video thumbnail should link to.

    Deep-links to the announcement/tip chat with ``&autoplay-video`` so the
    fullscreen video opens automatically on page load. Falls back to the
    newsletter landing page when no chat_id is set.
    """
    chat_id = manifest.get("chat_id")
    if chat_id:
        return f"{base_url.rstrip('/')}/#chat-id={chat_id}&{AUTOPLAY_VIDEO_PARAM}"
    return build_landing_url(manifest, base_url)


def _intro_thumbnail_url(lang: str, base_url: str) -> str:
    lang_upper = (lang or "en").upper()
    if lang_upper not in ("EN", "DE"):
        lang_upper = "EN"
    return newsletter_image_url(
        INTRO_THUMBNAIL_PATH_TEMPLATE.format(lang=lang_upper), base_url, repo_root=REPO_ROOT,
    )


def _local_header_icon_url(icon: Dict[str, Any], base_url: str) -> Optional[str]:
    source = str(icon.get("path") or "").strip()
    return newsletter_image_url(source, base_url, repo_root=REPO_ROOT) if source else None


def _is_events_campaign(manifest: Dict[str, Any]) -> bool:
    return (manifest.get("metadata") or {}).get("campaign_type") == EVENTS_CAMPAIGN_TYPE


def _local_header_image_url(manifest: Dict[str, Any], lang: str, base_url: str, path_key: str = "path") -> Optional[str]:
    assets = manifest.get("campaign_assets") or {}
    header_assets = assets.get("header") if isinstance(assets, dict) else None
    if not isinstance(header_assets, dict):
        return None
    header = header_assets.get(lang) or header_assets.get("en")
    if not isinstance(header, dict):
        return None
    source = str(header.get(path_key) or "").strip()
    return newsletter_image_url(source, base_url, repo_root=REPO_ROOT) if source else None


def _local_header_image_alt(manifest: Dict[str, Any], lang: str) -> str:
    assets = manifest.get("campaign_assets") or {}
    header_assets = assets.get("header") if isinstance(assets, dict) else None
    if isinstance(header_assets, dict):
        header = header_assets.get(lang) or header_assets.get("en")
        if isinstance(header, dict) and str(header.get("alt") or "").strip():
            return str(header["alt"])
    return "OpenMates events newsletter header"


def _markdown_renderer():
    try:
        from markdown_it import MarkdownIt
    except ImportError as exc:  # pragma: no cover
        raise RuntimeError(
            "markdown-it-py is required to render standard newsletter Markdown. "
            "Rebuild the api image; it is listed in requirements.txt."
        ) from exc
    return MarkdownIt("commonmark", {"html": False, "linkify": True, "breaks": False})


def render_body_html(
    body_md: str,
    video_url: str,
    thumbnail_src: Optional[str],
    hero_src: Optional[str],
    hero_link_url: Optional[str],
    cta_url: Optional[str],
    cta_text: Optional[str],
    meta: Dict[str, Any],
    video_alt_text: str,
    hero_alt_text: str,
) -> str:
    """Render the markdown body and swap ``[video]`` for a clickable thumbnail.

    If the manifest has no video config (or the thumbnail failed to load),
    any ``[video]`` marker is dropped. If the body doesn't contain
    ``[video]``, the thumbnail is prepended so recipients still see the hero.
    """
    md = _markdown_renderer()
    body_html = md.render(body_md)

    video = meta.get("video") or {}
    body_html = _inject_hero_image_html(body_html, hero_src, hero_link_url, hero_alt_text)
    body_html = _inject_cta_html(body_html, cta_url, cta_text)

    if not video or not thumbnail_src:
        return re.sub(r"<p>\s*\[video\]\s*</p>", "", body_html)

    safe_href = html.escape(video_url, quote=True)
    safe_alt = html.escape(video_alt_text, quote=True)
    # Hosted thumbnails keep message HTML below email-client clipping limits.
    thumbnail_html = (
        f'<p><a class="pic" href="{safe_href}" style="display:inline-block;text-decoration:none;">'
        f'<img src="{html.escape(thumbnail_src, quote=True)}" alt="{safe_alt}" width="900" '
        f'style="max-width:100%;height:auto;display:block;border:0;" /></a></p>'
    )

    # ``[video]`` on its own line becomes ``<p>[video]</p>`` after markdown-it;
    # swap that in place so the thumbnail sits where the author put it.
    placeholder_re = re.compile(r"<p>\s*\[video\]\s*</p>")
    if placeholder_re.search(body_html):
        return placeholder_re.sub(thumbnail_html, body_html, count=1)
    return thumbnail_html + "\n" + body_html


def _inject_hero_image_html(
    body_html: str,
    hero_src: Optional[str],
    hero_link_url: Optional[str],
    alt_text: str,
) -> str:
    placeholder_re = re.compile(r"<p>\s*\[image\]\s*</p>")
    if not hero_src:
        return placeholder_re.sub("", body_html)

    safe_alt = html.escape(alt_text, quote=True)
    image_html = (
        f'<img src="{html.escape(hero_src, quote=True)}" alt="{safe_alt}" width="400" '
        f'style="max-width:100%;height:auto;display:block;border:0;border-radius:16px;" />'
    )
    if hero_link_url:
        safe_href = html.escape(hero_link_url, quote=True)
        image_html = f'<a class="pic" href="{safe_href}" style="display:inline-block;text-decoration:none;">{image_html}</a>'
    image_html = f'<p style="text-align:center;">{image_html}</p>'

    if placeholder_re.search(body_html):
        return placeholder_re.sub(image_html, body_html, count=1)
    return image_html + "\n" + body_html


def _inject_cta_html(
    body_html: str,
    cta_url: Optional[str],
    cta_text: Optional[str],
) -> str:
    placeholder_re = re.compile(r"<p>\s*\[cta\]\s*</p>")
    if not cta_url or not cta_text:
        return placeholder_re.sub("", body_html)

    safe_href = html.escape(cta_url, quote=True)
    safe_text = html.escape(cta_text)
    button_html = (
        '<p style="text-align:center;margin:22px 0 24px 0;">'
        f'<a class="btn" href="{safe_href}" '
        'style="background-color:#d2490c;border-radius:27px;color:#ffffff;'
        'display:inline-block;font-size:17px;font-weight:600;line-height:24px;'
        'padding:15px 28px 15px 24px;text-decoration:none;">'
        f'<img src="{get_frontend_base_url()}/images/email/b_look.png" width="22" height="22" alt="" '
        'style="display:inline-block;width:22px;height:22px;vertical-align:-5px;border:0;margin-right:10px;" />'
        f'{safe_text}</a></p>'
    )

    if placeholder_re.search(body_html):
        return placeholder_re.sub(button_html, body_html, count=1)
    return body_html


DEV_WEBAPP_BASE = "https://app.dev.openmates.org"
PROD_WEBAPP_BASE = "https://openmates.org"


def resolve_base_url(override: Optional[str] = None, for_test_send: bool = False) -> str:
    """Return the webapp origin that should appear in the rendered email.

    Precedence:
      1. ``override`` (explicit ``--base-url`` passed by the admin).
      2. ``for_test_send`` → the dev webapp (``app.dev.openmates.org``) so
         test emails always link to an environment that's safe to point at
         without leaking unreleased changes onto prod URLs.
      3. The deployed prod webapp (``openmates.org``) — used for broadcasts.
    """
    if override:
        base = override
    elif for_test_send:
        base = DEV_WEBAPP_BASE
    else:
        base = PROD_WEBAPP_BASE
    if not base.startswith("http"):
        base = f"https://{base}"
    return base.rstrip("/")


def build_landing_url(manifest: Dict[str, Any], base_url: str) -> str:
    """https://openmates.org/announcements/<slug> or .../tips/<slug>."""
    return f"{base_url.rstrip('/')}/{manifest['kind']}/{manifest['slug']}"


async def fetch_subscribers(directus: DirectusService) -> List[Dict[str, Any]]:
    """Fetch all confirmed newsletter subscribers.

    The ``confirmed_at`` filter is defence in depth even though only
    double-opt-in rows enter this collection. ``limit=-1`` disables the
    default Directus pagination so large lists don't silently truncate.
    """
    url = f"{directus.base_url}/items/newsletter_subscribers"
    params = {
        "fields": (
            "id,encrypted_email_address,hashed_email,language,darkmode,"
            "unsubscribe_token,confirmed_at,subscribed_at,user_registration_status,"
            "categories"
        ),
        "filter[confirmed_at][_nnull]": "true",
        "sort": "subscribed_at",
        "limit": "-1",
    }
    resp = await directus._make_api_request("GET", url, params=params)
    if resp.status_code != 200:
        raise RuntimeError(
            f"Failed to fetch subscribers: {resp.status_code} {resp.text[:500]}"
        )
    return resp.json().get("data", [])


async def fetch_delivered_subscriber_ids(slug: str, directus: DirectusService) -> Set[str]:
    """Return subscriber IDs with existing protected delivery records for this slug."""
    from backend.core.api.app.services.email_delivery_guard import fetch_existing_recipient_ids

    return await fetch_existing_recipient_ids(
        directus,
        email_type="newsletter",
        campaign_key=slug,
        statuses=("processing", "sent", "archived"),
    )


async def record_delivery(
    slug: str,
    subscriber_id: str,
    status: str,
    lang: str,
    directus: DirectusService,
) -> None:
    """Deprecated compatibility shim; delivery writes happen in send_email_once."""
    logger.debug("Delivery already tracked by email_deliveries: %s %s %s %s", slug, subscriber_id, status, lang)


def build_unsubscribe_url(token: Optional[str], base_url: str) -> Optional[str]:
    if not token:
        return None
    return f"{base_url}/#settings/newsletter/unsubscribe/{token}"


def prompt_confirmation(
    eligible_count: int,
    manifest: Dict[str, Any],
    simulate: bool = False,
    non_interactive_approved: bool = False,
) -> Optional[bool]:
    if simulate:
        print(f"\n[SIMULATE] Auto-confirming broadcast to {eligible_count} subscribers.")
        return True
    if non_interactive_approved:
        logger.warning(
            "Newsletter broadcast auto-confirmed by approved admin campaign workflow: slug=%s eligible=%s",
            manifest.get("slug"),
            eligible_count,
        )
        return True
    if not sys.stdin.isatty():
        logger.error(
            "Refusing to broadcast: stdin is not a TTY. "
            "Use `docker exec -it api python ...` so the prompt is interactive; "
            "piped/automated input is not allowed."
        )
        return False
    print("\n" + "=" * 72)
    print(f"About to broadcast newsletter to {eligible_count} subscribers.")
    print(f"Category: {manifest['category']}  Kind: {manifest['kind']}  Slug: {manifest['slug']}")
    print("This will send REAL emails via Brevo and cannot be undone.")
    print("=" * 72)
    answer = input(f'Type "{CONFIRM_TOKEN}" in uppercase to proceed (anything else cancels): ').strip()
    return answer == CONFIRM_TOKEN


def open_audit_log(slug: str) -> Path:
    AUDIT_LOG_DIR.mkdir(parents=True, exist_ok=True)
    ts = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    return AUDIT_LOG_DIR / f"{slug}-{ts}.jsonl"


def append_audit(path: Path, record: Dict[str, Any]) -> None:
    with path.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(record, default=str) + "\n")


def write_sent_at(slug: str, sent_at: str) -> None:
    """Persist the broadcast timestamp so a second run requires --resend-confirm."""
    path = ISSUES_DIR / f"{slug}.yml"
    manifest = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    manifest["sent_at"] = sent_at
    path.write_text(yaml.safe_dump(manifest, sort_keys=False, allow_unicode=True), encoding="utf-8")


async def check_landing_page_live(landing_url: str) -> bool:
    """HEAD the landing URL to confirm the page is deployed before we broadcast.

    Prevents the "forgot to deploy / PR not merged" footgun — recipients
    would otherwise click the email thumbnail and hit a 404 on prod.
    """
    import aiohttp

    timeout = aiohttp.ClientTimeout(total=10)
    try:
        async with aiohttp.ClientSession(
            timeout=timeout,
            max_line_size=32768,
            max_field_size=32768,
        ) as session:
            async with session.head(landing_url, allow_redirects=True) as resp:
                return resp.status == 200
    except Exception as exc:  # noqa: BLE001
        logger.warning(f"Landing-page check failed for {landing_url}: {exc}")
        return False


def build_context(
    manifest: Dict[str, Any],
    lang: str,
    body_md: str,
    base_url: str,
    unsubscribe_url: Optional[str],
    darkmode: bool,
    is_registered: bool = False,
    unsubscribe_token: Optional[str] = None,
    design: Optional[str] = None,
) -> Dict[str, Any]:
    """Assemble the Jinja2 context for the newsletter.mjml template.

    ``design`` overrides the manifest's layout for previews and test sends.
    """
    from backend.core.api.app.utils.newsletter_unsubscribe import build_newsletter_one_click_url

    one_click_url = build_newsletter_one_click_url(unsubscribe_token) if unsubscribe_token else None
    # Events campaigns keep the existing newsletter MJML, sender, footer,
    # unsubscribe, plain-text, and Brevo path, but render the YAML registry as
    # event cards instead of Markdown issue copy.
    if _is_events_campaign(manifest):
        selected_events = manifest.get("_events")
        if not isinstance(selected_events, list) or not selected_events:
            raise ValueError("Events newsletter manifest is missing selected events")
        manage_settings_url = f"{base_url}/#settings/newsletter" if is_registered else None
        return {
            "newsletter_content": build_events_email_html(selected_events, lang, base_url=base_url, repo_root=REPO_ROOT),
            "newsletter_title": (manifest.get("title") or {}).get(lang) or (manifest.get("title") or {}).get("en"),
            "newsletter_subtitle": None,
            "newsletter_header_image_src": _local_header_image_url(manifest, lang, base_url),
            "newsletter_header_mobile_image_src": _local_header_image_url(manifest, lang, base_url, "mobile_path"),
            "newsletter_header_image_alt": _local_header_image_alt(manifest, lang),
            "newsletter_header_image_width": "600px",
            "newsletter_header_mobile_image_width": "390px",
            "newsletter_header_image_padding": "0 0 30px 0",
            "newsletter_content_padding": "0 24px 20px 24px",
            "cta_url": None,
            "cta_text": None,
            "show_social_media": False,
            "is_events_newsletter": True,
            "hide_email_brand_header": True,
            "manage_settings_url": manage_settings_url,
            "unsubscribe_url": unsubscribe_url if not is_registered else None,
            "unsubscribe_one_click_url": one_click_url,
            "_email_audience": "user",
            "darkmode": darkmode,
            "_base_url_override": base_url,
        }

    video = manifest.get("video") or {}
    video_url = _video_link_for_manifest(manifest, base_url)
    thumb_uri = _intro_thumbnail_url(lang, base_url) if video.get("intro_fullscreen") else None
    hero = manifest.get("hero_image") or {}
    header_icon = manifest.get("header_icon") or {}
    hero_source = hero.get("path") or hero.get("url")
    hero_src = newsletter_image_url(hero_source, base_url, repo_root=REPO_ROOT) if hero_source else None
    header_image_src = _local_header_image_url(manifest, lang, base_url)
    header_mobile_image_src = _local_header_image_url(manifest, lang, base_url, "mobile_path")
    hero_link_url = hero.get("link_url") or manifest.get("cta_url")
    subtitle = (manifest.get("subtitle") or {}).get(lang)
    # Alt text cannot contain the brand name — the MJML brand-name processor
    # rewrites "OpenMates" into nested HTML which mangles any attribute value.
    video_alt_text = "Watch the update video"
    hero_alt_text = hero.get("alt") or "Newsletter image"
    body_html = render_body_html(
        body_md,
        video_url,
        thumb_uri,
        hero_src,
        hero_link_url,
        manifest.get("cta_url"),
        (manifest.get("cta_text") or {}).get(lang),
        manifest,
        video_alt_text,
        hero_alt_text,
    )
    cta_text = (manifest.get("cta_text") or {}).get(lang)
    cta_in_body = bool(re.search(r"^\s*\[cta\]\s*$", body_md, flags=re.MULTILINE))
    # Registered users get a link to manage newsletter category toggles;
    # non-registered subscribers get a simple unsubscribe link.
    manage_settings_url = f"{base_url}/#settings/newsletter" if is_registered else None
    # CTA URL and shared-URL/footer links are hardcoded as prod URLs across
    # the template stack (manifest.cta_url, config_loader's imprint/privacy/
    # terms, brand-name processor). The renderer does a final string replace
    # of ``https://openmates.org`` → base_url when this key is set, so the
    # dev/prod split is honored without patching every call site.
    selected_design = design or manifest_design(manifest)
    return {
        **design_context(manifest, lang, selected_design, REPO_ROOT),
        "newsletter_content": body_html,
        "newsletter_title": (manifest.get("title") or {}).get(lang) or (manifest.get("title") or {}).get("en") or (manifest.get("subject") or {}).get(lang) or (manifest.get("subject") or {}).get("en"),
        "newsletter_subtitle": subtitle,
        "newsletter_header_icon_src": _local_header_icon_url(header_icon, base_url),
        "newsletter_header_icon_alt": header_icon.get("alt") or "Newsletter icon",
        "newsletter_header_image_src": header_image_src,
        "newsletter_header_mobile_image_src": header_mobile_image_src,
        "newsletter_header_image_alt": _local_header_image_alt(manifest, lang),
        "newsletter_header_image_width": "600px",
        "newsletter_header_mobile_image_width": "390px",
        "newsletter_header_image_padding": "0",
        "newsletter_content_padding": "0 25px 20px 25px" if header_image_src else None,
        "hide_email_brand_header": bool(header_image_src),
        "cta_url": None if cta_in_body else manifest.get("cta_url"),
        "cta_text": None if cta_in_body else cta_text,
        "show_social_media": False,
        "manage_settings_url": manage_settings_url,
        "unsubscribe_url": unsubscribe_url if not is_registered else None,
        "unsubscribe_one_click_url": one_click_url,
        "_email_audience": "user",
        "darkmode": darkmode,
        "_base_url_override": base_url,
    }


async def send_one(
    directus: DirectusService,
    email_template_service: EmailTemplateService,
    manifest: Dict[str, Any],
    subscriber_id: str,
    recipient_email: str,
    recipient_lang: str,
    darkmode: bool,
    base_url: str,
    unsubscribe_url: Optional[str],
    is_registered: bool = False,
    stage: Optional[str] = None,
    unsubscribe_token: Optional[str] = None,
    design: Optional[str] = None,
    subject_prefix: Optional[str] = None,
) -> bool:
    from backend.core.api.app.services.email_delivery_guard import send_email_once

    is_preview = subscriber_id.startswith(("test:", "preview:", "events-preview:"))
    if is_preview:
        try:
            _require_preview_recipient(recipient_email)
        except ValueError as exc:
            logger.error("%s", exc)
            return False
    lang = recipient_lang if recipient_lang in SUPPORTED_LANGS else "en"
    body_md = load_body_text(manifest, lang) or load_body_text(manifest, "en")
    if body_md is None:
        logger.error("No body text found for en — cannot send.")
        return False
    subject = (manifest.get("subject") or {}).get(lang) or (manifest.get("subject") or {}).get("en")
    if (design or subject_prefix) and not is_preview:
        logger.error("Design and subject overrides are for previews only; set design in the manifest")
        return False
    if subject_prefix:
        subject = f"{subject_prefix} {subject}"
    if not is_preview and not unsubscribe_token:
        logger.error("Newsletter recipient has no persistent unsubscribe token; delivery blocked")
        return False
    try:
        context = build_context(
            manifest, lang, body_md, base_url, unsubscribe_url, darkmode,
            is_registered, unsubscribe_token, design=design,
        )
        context["_email_audience"] = "test" if is_preview else "user"
    except ValueError:
        logger.error("Newsletter recipient context is invalid; delivery blocked")
        return False
    sent, status = await send_email_once(
        directus=directus,
        email_template_service=email_template_service,
        email_type="newsletter",
        campaign_key=manifest["slug"],
        recipient_kind="newsletter_subscriber",
        recipient_id=subscriber_id,
        template="newsletter",
        recipient_email=recipient_email,
        context=context,
        subject=subject,
        lang=lang,
        stage=stage,
        attachments=None,
    )
    if status == "already_reserved":
        logger.info("Newsletter %s already reserved for subscriber %s", manifest["slug"], subscriber_id)
        return None
    return sent


def _print_summary(
    slug: str,
    stats: Dict[str, int],
    lang_breakdown: Dict[str, int],
    failed_ids: List[str],
    simulate: bool,
    audit_path: Path,
) -> None:
    """Print and persist the post-broadcast summary."""
    sim_note = "  [SIMULATE — no emails were actually sent]\n" if simulate else ""
    lines = [
        "",
        "=" * 60,
        f"  Newsletter: {slug}",
        f"  Finished:   {datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')}",
        sim_note.rstrip() or "",
        "-" * 60,
        f"  Sent:                    {stats['sent']}",
        f"  Failed:                  {stats['failed']}",
        f"  Skipped (already sent):  {stats['skipped_already_sent']}",
        f"  Skipped (opted out):     {stats['skipped_category_off']}",
        f"  Skipped (ignored):       {stats['skipped_ignored']}",
        f"  Skipped (decrypt error): {stats['skipped_decrypt_failed']}",
        "-" * 60,
        "  Language breakdown:",
    ]
    for lang_code, count in sorted(lang_breakdown.items(), key=lambda kv: -kv[1]):
        lines.append(f"    {lang_code}: {count}")
    if failed_ids:
        lines += ["-" * 60, "  Failed subscriber IDs (check audit log for details):"]
        for fid in failed_ids:
            lines.append(f"    {fid}")
    lines += ["-" * 60, f"  Audit log: {audit_path}", "=" * 60, ""]

    output = "\n".join(lines)
    print(output)

    summary_path = AUDIT_LOG_DIR / f"{slug}-summary.txt"
    summary_path.write_text(output, encoding="utf-8")
    print(f"  Summary written to: {summary_path}\n")


async def run(args: argparse.Namespace) -> int:
    # Previews may try another layout or mark the subject; a broadcast sends
    # exactly what the manifest says, so the admin previews match it.
    if (args.design or args.subject_prefix) and (args.send or not (args.dry_run or args.render_to or args.test_to)):
        logger.error(
            "--design and --subject-prefix are for --dry-run, --render-to and --test-to only. "
            "Set design in the issue manifest before a broadcast."
        )
        return 2
    if args.events_preview and not (args.send or args.test_to):
        return await run_events_preview(args)

    if args.test_to and not (args.dry_run or args.render_to):
        try:
            _require_preview_recipient(args.test_to)
        except ValueError as exc:
            logger.error("%s", exc)
            return 2

    from backend.core.api.app.services.cache import CacheService
    from backend.core.api.app.services.directus.directus import DirectusService
    from backend.core.api.app.services.email_template import EmailTemplateService
    from backend.core.api.app.utils.encryption import EncryptionService
    from backend.core.api.app.utils.secrets_manager import SecretsManager

    # ── Load manifest ────────────────────────────────────────────────────
    try:
        manifest = load_broadcast_manifest(args)
    except (FileNotFoundError, ValueError) as exc:
        logger.error(str(exc))
        return 2

    # ── Services ─────────────────────────────────────────────────────────
    secrets_manager = SecretsManager()
    await secrets_manager.initialize()
    directus = DirectusService()
    cache = CacheService()
    encryption = EncryptionService(cache_service=cache)
    await encryption.initialize()
    email_template_service = EmailTemplateService(secrets_manager=secrets_manager)

    base_url = resolve_base_url(
        override=args.base_url,
        for_test_send=bool(args.test_to) and not args.send,
    )
    logger.info(
        f"Base URL: {base_url}  "
        f"({'dev' if base_url == DEV_WEBAPP_BASE else 'prod'} webapp — "
        f"use --base-url to override)"
    )
    landing_url = build_landing_url(manifest, base_url)
    if manifest.get("chat_id"):
        logger.info(f"Landing URL: {landing_url}")
    else:
        logger.info("No newsletter landing page configured for this issue (chat_id is empty).")

    # Hosted thumbnails preserve the recipient's localized intro frame.

    # ── Dry-run / render-only ────────────────────────────────────────────
    if args.dry_run or args.render_to:
        lang = args.lang or "en"
        body_md = load_body_text(manifest, lang) or load_body_text(manifest, "en")
        if body_md is None:
            logger.error("No body text found — publish_newsletter.py must populate the i18n YAML.")
            return 2
        fake_unsub = f"{base_url}/#settings/newsletter/unsubscribe/DRY-RUN-TOKEN"
        context = build_context(
            manifest, lang, body_md, base_url, fake_unsub, darkmode=False, is_registered=True,
            design=args.design,
        )
        subject = (manifest.get("subject") or {}).get(lang) or (manifest.get("subject") or {}).get("en")
        if args.subject_prefix:
            subject = f"{args.subject_prefix} {subject}"
        html_out = email_template_service.render_template("newsletter", {**context, "_subject": subject}, lang)
        if args.render_to:
            out = Path(args.render_to).expanduser().resolve()
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(html_out, encoding="utf-8")
            logger.info(f"Wrote preview HTML ({len(html_out)} chars) to {out}")
        if args.dry_run:
            logger.info("[DRY RUN] No emails sent. Re-run with --test-to <email> to test-send.")
        return 0

    # ── Test-to-self ─────────────────────────────────────────────────────
    if args.test_to:
        logger.info(f"Test-send to {_mask_email(args.test_to)} (no subscriber list access)")
        audit_path = open_audit_log(manifest["slug"])
        append_audit(
            audit_path,
            {
                "ts": datetime.now(timezone.utc).isoformat(),
                "mode": "test",
                "slug": manifest["slug"],
                "recipient": args.test_to,  # audit log only, container-local
            },
        )
        lang = args.lang or "en"
        success = await send_one(
            directus=directus,
            email_template_service=email_template_service,
            manifest=manifest,
            subscriber_id=f"test:{args.test_to}",
            recipient_email=args.test_to,
            recipient_lang=lang,
            darkmode=False,
            base_url=base_url,
            unsubscribe_url=f"{base_url}/#settings/newsletter/unsubscribe/TEST-TOKEN",
            is_registered=True,
            stage=f"test-{lang}-{args.design or 'manifest'}-{int(time.time())}",
            design=args.design,
            subject_prefix=args.subject_prefix,
        )
        logger.info("Test send: %s", "OK" if success else "FAILED")
        return 0 if success else 1

    # ── Real broadcast ───────────────────────────────────────────────────
    if not args.send:
        logger.error(
            "Refusing to broadcast without --send. "
            "Run with --dry-run, --test-to <email>, or --send."
        )
        return 2

    if not args.admin_email:
        logger.error(
            "--admin-email is required with --send. "
            "The script sends you preview emails (EN + DE) before broadcasting "
            "so you can verify they look correct. "
            "Example: --admin-email you@openmates.org"
        )
        return 2

    # Double-send guard: if the manifest already has sent_at, demand an explicit override
    # (unless --resume, which implies the send was partial and we're continuing).
    if manifest.get("sent_at") and not args.resend_confirm and not args.resume:
        logger.error(
            f"Issue {manifest['slug']} was already sent at {manifest['sent_at']}. "
            "Pass --resume to continue a partial send, or --resend-confirm to re-broadcast."
        )
        return 2

    non_interactive_approved = bool(getattr(args, "non_interactive_approved", False))
    if not args.simulate and not non_interactive_approved and not sys.stdin.isatty():
        logger.error(
            "Refusing to broadcast: stdin is not a TTY. "
            "Use `docker exec -it api python ...` so the prompt is interactive."
        )
        return 2

    # ── Admin preview emails (skipped on --resume and --simulate) ────────
    if not args.resume and not args.simulate:
        try:
            _require_preview_recipient(args.admin_email)
        except ValueError as exc:
            logger.error("%s", exc)
            return 2
        logger.info(
            f"Sending preview emails (EN + DE) to {_mask_email(args.admin_email)} "
            f"with links pointing to {base_url} ..."
        )
        for preview_lang in SUPPORTED_LANGS:
            ok = await send_one(
                directus=directus,
                email_template_service=email_template_service,
                manifest=manifest,
                subscriber_id=f"preview:{args.admin_email}",
                recipient_email=args.admin_email,
                recipient_lang=preview_lang,
                darkmode=False,
                base_url=base_url,
                unsubscribe_url=f"{base_url}/#settings/newsletter/unsubscribe/PREVIEW-TOKEN",
                is_registered=True,
                stage=f"preview-{preview_lang}-{int(time.time())}",
            )
            if not ok:
                logger.error(f"Failed to send {preview_lang.upper()} preview email — aborting.")
                return 1
            logger.info(f"Preview {preview_lang.upper()} sent.")

        print("\n" + "=" * 72)
        print(f"Preview emails (EN + DE) sent to {_mask_email(args.admin_email)}.")
        print("Open them, check all links, formatting, and subject lines.")
        print("=" * 72)
        answer = input('Type "received and checked" to continue (anything else cancels): ').strip()
        if answer != "received and checked":
            logger.info("Broadcast cancelled — admin did not confirm preview receipt.")
            return 0
        logger.info("Admin confirmed preview receipt. Proceeding to broadcast.")
    else:
        logger.info("--resume: skipping admin preview and confirmation prompt.")

    # Landing-page live check (skippable only in dev, where the page may
    # not be deployed yet but the admin is iterating).
    env = os.getenv("SERVER_ENVIRONMENT", os.getenv("ENVIRONMENT", "production")).lower()
    is_dev = env in ("development", "dev", "test") or "localhost" in base_url
    if not is_dev and manifest.get("chat_id"):
        logger.info(f"Checking landing page liveness: {landing_url}")
        if not await check_landing_page_live(landing_url):
            logger.error(
                f"Landing page {landing_url} did not return 200. "
                "Deploy the page to prod before broadcasting — recipients will 404."
            )
            return 2
    elif not manifest.get("chat_id"):
        logger.info("Skipping landing page liveness check because this issue is email-only.")

    subscribers = await fetch_subscribers(directus)
    if args.limit:
        subscribers = subscribers[: args.limit]
    if not subscribers:
        logger.warning("No subscribers found; nothing to send.")
        return 0

    # Pre-filter so the confirmation prompt shows the real eligible count.
    eligible = [
        s for s in subscribers
        if is_subscriber_allowed_for_category(s.get("categories"), manifest["category"])
    ]
    opted_out = len(subscribers) - len(eligible)

    # Fetch Directus delivery records — always checked, not just on --resume.
    delivered_ids = await fetch_delivered_subscriber_ids(manifest["slug"], directus)
    already_sent_count = sum(1 for s in eligible if s.get("id") in delivered_ids)

    lang_breakdown: Dict[str, int] = {}
    registered_count = 0
    non_registered_count = 0
    for sub in eligible:
        lang_breakdown[sub.get("language", "en")] = lang_breakdown.get(sub.get("language", "en"), 0) + 1
        if sub.get("user_registration_status") == "signup_complete":
            registered_count += 1
        else:
            non_registered_count += 1

    sim_label = "  [SIMULATE — no emails will be sent]\n" if args.simulate else ""
    print(f"\n{'=' * 52}")
    print(f"  Newsletter: {manifest['slug']}")
    print(f"  Category:   {manifest['category']}")
    print(f"  Total eligible: {len(eligible)}")
    if already_sent_count:
        print(f"  Already sent (will skip): {already_sent_count}")
    print(f"  To send now: {len(eligible) - already_sent_count}")
    print(f"{'=' * 52}")
    print(f"\n  Registered users (manage settings link): {registered_count}")
    print(f"  Non-registered subscribers (unsubscribe link): {non_registered_count}")
    print("\n  Language breakdown:")
    for lang_code, count in sorted(lang_breakdown.items(), key=lambda kv: -kv[1]):
        print(f"    {lang_code}: {count}")
    if opted_out:
        print(f"\n  Skipping {opted_out} who opted out of '{manifest['category']}'")
    if sim_label:
        print(f"\n{sim_label}", end="")
    print()

    if not prompt_confirmation(
        len(eligible) - already_sent_count,
        manifest,
        simulate=args.simulate,
        non_interactive_approved=non_interactive_approved,
    ):
        logger.info("Broadcast cancelled by user.")
        return 0

    audit_path = open_audit_log(manifest["slug"])
    logger.info(f"Audit log: {audit_path}")

    stats: Dict[str, int] = {
        "sent": 0,
        "failed": 0,
        "skipped_already_sent": already_sent_count,
        "skipped_ignored": 0,
        "skipped_decrypt_failed": 0,
        "skipped_category_off": opted_out,
    }
    total = len(eligible)
    failed_ids: List[str] = []

    status_bar = StatusBar(total=total, simulate=args.simulate)
    # Seed the bar with already-skipped count so it starts at the right position.
    status_bar.update(0, 0, already_sent_count)

    for sub in eligible:
        sub_id = sub.get("id", "unknown")
        hashed_email = sub.get("hashed_email", "")
        encrypted_email = sub.get("encrypted_email_address", "")

        # Skip already-delivered (checked on every run, not just --resume).
        if sub_id in delivered_ids:
            append_audit(
                audit_path,
                {"ts": datetime.now(timezone.utc).isoformat(), "subscriber_id": sub_id, "status": "skipped_already_sent"},
            )
            # already counted in stats["skipped_already_sent"] above
            status_bar.update(stats["sent"], stats["failed"], stats["skipped_already_sent"] + stats["skipped_ignored"] + stats["skipped_decrypt_failed"])
            continue

        if hashed_email and await check_ignored_email(hashed_email, directus):
            stats["skipped_ignored"] += 1
            append_audit(
                audit_path,
                {"ts": datetime.now(timezone.utc).isoformat(), "subscriber_id": sub_id, "status": "skipped_ignored"},
            )
            status_bar.update(stats["sent"], stats["failed"], stats["skipped_already_sent"] + stats["skipped_ignored"] + stats["skipped_decrypt_failed"])
            continue

        try:
            email = await encryption.decrypt_newsletter_email(encrypted_email)
        except Exception as exc:  # noqa: BLE001
            logger.warning(f"decrypt failed for subscriber {sub_id}: {exc}")
            stats["skipped_decrypt_failed"] += 1
            append_audit(
                audit_path,
                {"ts": datetime.now(timezone.utc).isoformat(), "subscriber_id": sub_id, "status": "skipped_decrypt_failed"},
            )
            status_bar.update(stats["sent"], stats["failed"], stats["skipped_already_sent"] + stats["skipped_ignored"] + stats["skipped_decrypt_failed"])
            continue

        lang = sub.get("language", "en")
        unsub = build_unsubscribe_url(sub.get("unsubscribe_token"), base_url)
        darkmode = bool(sub.get("darkmode", False))
        is_registered = sub.get("user_registration_status") == "signup_complete"

        if args.simulate:
            await asyncio.sleep(0.05)
            success = True
        else:
            success = await send_one(
                directus=directus,
                email_template_service=email_template_service,
                manifest=manifest,
                subscriber_id=sub_id,
                recipient_email=email,
                recipient_lang=lang,
                darkmode=darkmode,
                base_url=base_url,
                unsubscribe_url=unsub,
                is_registered=is_registered,
                unsubscribe_token=sub.get("unsubscribe_token"),
            )

        status = "sent" if success else "skipped_already_sent" if success is None else "failed"
        append_audit(
            audit_path,
            {"ts": datetime.now(timezone.utc).isoformat(), "subscriber_id": sub_id, "lang": lang, "status": status},
        )

        if success:
            stats["sent"] += 1
        elif success is None:
            stats["skipped_already_sent"] += 1
        else:
            stats["failed"] += 1
            failed_ids.append(sub_id)

        status_bar.update(stats["sent"], stats["failed"], stats["skipped_already_sent"] + stats["skipped_ignored"] + stats["skipped_decrypt_failed"])

        if not args.simulate:
            await asyncio.sleep(SEND_DELAY_SECONDS)

    status_bar.finish()

    # Persist sent_at so a future accidental broadcast aborts.
    if stats["sent"] > 0 and not args.simulate and not _is_events_campaign(manifest):
        sent_at_iso = datetime.now(timezone.utc).isoformat()
        write_sent_at(manifest["slug"], sent_at_iso)
    elif stats["sent"] > 0 and not args.simulate:
        logger.info(
            "Skipping sent_at file write for registry-backed events campaign; "
            "email_deliveries still prevents duplicate sends for %s.",
            manifest["slug"],
        )

    _print_summary(manifest["slug"], stats, lang_breakdown, failed_ids, args.simulate, audit_path)

    try:
        await directus.close()
        await cache.close()
        await encryption.close()
    except Exception as exc:  # noqa: BLE001
        logger.warning(f"Cleanup error: {exc}")

    return 0 if stats["failed"] == 0 else 1


def _parse_events_run_at(value: Optional[str]) -> datetime:
    if not value:
        return datetime.now(EVENTS_TIMEZONE)
    parsed = datetime.fromisoformat(value)
    if parsed.tzinfo is None:
        raise ValueError("--run-at must include a timezone offset, e.g. 2026-08-20T12:00:00+02:00")
    return parsed.astimezone(EVENTS_TIMEZONE)


def _render_output_path(render_to: str, lang: str, multiple_langs: bool) -> Path:
    path = Path(render_to).expanduser().resolve()
    if not multiple_langs:
        return path
    suffix = path.suffix or ".html"
    return path.with_name(f"{path.stem}-{lang}{suffix}")


async def run_events_preview(args: argparse.Namespace) -> int:
    """Send or render EN/DE admin previews for the registry-backed events campaign only."""

    forbidden_flags = []
    if args.send:
        forbidden_flags.append("--send")
    if args.test_to:
        forbidden_flags.append("--test-to")
    if args.resume:
        forbidden_flags.append("--resume")
    if args.simulate:
        forbidden_flags.append("--simulate")
    if forbidden_flags:
        logger.error("--events-preview refuses broadcast/test flags: %s", ", ".join(forbidden_flags))
        return 2
    if not args.admin_email and not (args.dry_run or args.render_to):
        logger.error("--admin-email is required for --events-preview unless --dry-run/--render-to is used.")
        return 2

    run_at = _parse_events_run_at(args.run_at)
    manifest = build_events_preview_manifest(load_openmates_events(), run_at)
    base_url = resolve_base_url(override=args.base_url, for_test_send=True)
    logger.info(
        "Loaded events preview campaign: %s payload_hash=%s base_url=%s",
        manifest["slug"],
        (manifest.get("metadata") or {}).get("payload_hash"),
        base_url,
    )

    if args.dry_run and not args.render_to and not args.admin_email:
        logger.info(
            "[EVENTS PREVIEW DRY RUN] Selected %s events. No template render or email send requested.",
            len(manifest.get("_events") or []),
        )
        return 0

    from backend.core.api.app.services.email_template import EmailTemplateService
    from backend.core.api.app.utils.secrets_manager import SecretsManager

    secrets_manager = SecretsManager()
    await secrets_manager.initialize()
    email_template_service = EmailTemplateService(secrets_manager=secrets_manager)

    render_langs = [args.lang] if args.lang else list(SUPPORTED_LANGS)
    if args.dry_run or args.render_to:
        for lang in render_langs:
            context = build_context(
                manifest,
                lang,
                load_body_text(manifest, lang) or "",
                base_url,
                f"{base_url}/#settings/newsletter/unsubscribe/DRY-RUN-TOKEN",
                darkmode=False,
                is_registered=True,
            )
            subject = (manifest.get("subject") or {}).get(lang) or (manifest.get("subject") or {}).get("en")
            html_out = email_template_service.render_template("newsletter", {**context, "_subject": subject}, lang)
            if args.render_to:
                out = _render_output_path(args.render_to, lang, multiple_langs=len(render_langs) > 1)
                out.parent.mkdir(parents=True, exist_ok=True)
                out.write_text(html_out, encoding="utf-8")
                logger.info("Wrote events preview HTML (%s, %s chars) to %s", lang, len(html_out), out)
        if not args.admin_email:
            logger.info("[EVENTS PREVIEW DRY RUN] No emails sent.")
            return 0

    from backend.core.api.app.services.directus.directus import DirectusService

    directus = DirectusService()
    try:
        _require_preview_recipient(args.admin_email)
    except ValueError as exc:
        logger.error("%s", exc)
        return 2
    logger.info("Sending events preview emails (EN + DE) to %s only.", _mask_email(args.admin_email or ""))
    for lang in SUPPORTED_LANGS:
        ok = await send_one(
            directus=directus,
            email_template_service=email_template_service,
            manifest=manifest,
            subscriber_id=f"events-preview:{args.admin_email}",
            recipient_email=args.admin_email,
            recipient_lang=lang,
            darkmode=False,
            base_url=base_url,
            unsubscribe_url=f"{base_url}/#settings/newsletter/unsubscribe/PREVIEW-TOKEN",
            is_registered=True,
            stage=f"events-preview-{lang}-{int(time.time())}",
        )
        if not ok:
            logger.error("Failed to send %s events preview email.", lang.upper())
            return 1
        logger.info("Events preview %s sent.", lang.upper())

    logger.info("Events previews sent. No subscribers were fetched and no broadcast was attempted.")
    return 0


def build_parser() -> argparse.ArgumentParser:
    """Command-line parser; also the single source of defaults for in-process callers."""
    parser = argparse.ArgumentParser(
        description="Send an OpenMates newsletter issue",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__,
    )
    parser.add_argument(
        "--slug",
        type=str,
        default=None,
        help="Issue slug — must match backend/newsletters/issues/<slug>.yml",
    )
    parser.add_argument(
        "--events-preview",
        action="store_true",
        help="Render or send EN+DE admin previews for the registry-backed OpenMates events campaign only.",
    )
    parser.add_argument(
        "--run-at",
        type=str,
        default=None,
        help="Timezone-aware ISO timestamp for events-preview selection. Defaults to now in Europe/Berlin.",
    )
    parser.add_argument("--lang", type=str, default=None, choices=list(SUPPORTED_LANGS))
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--render-to", type=str, default=None)
    parser.add_argument("--test-to", type=str, default=None)
    parser.add_argument("--send", action="store_true")
    parser.add_argument(
        "--admin-email",
        type=str,
        default=None,
        help=(
            "Admin email to receive preview emails (EN + DE) before broadcast. "
            "Required with --send."
        ),
    )
    parser.add_argument(
        "--resume",
        action="store_true",
        help=(
            "Resume a partially completed broadcast. Skips the admin preview emails "
            "and 'received and checked' prompt. Already-sent subscribers are always "
            "skipped via Directus delivery records regardless of this flag."
        ),
    )
    parser.add_argument(
        "--simulate",
        action="store_true",
        help=(
            "Simulate the full broadcast loop without sending any emails. "
            "Exercises Directus delivery checks, status bar, and summary output. "
            "Delivery records are NOT written during simulation."
        ),
    )
    parser.add_argument(
        "--design",
        type=str,
        default=None,
        choices=list(NEWSLETTER_DESIGNS),
        help="Preview/test only: render with this layout instead of the manifest's design.",
    )
    parser.add_argument(
        "--subject-prefix",
        type=str,
        default=None,
        help='Preview/test only: prefix the subject, e.g. "[Draft A]".',
    )
    parser.add_argument("--resend-confirm", action="store_true", help="Override the sent_at double-send guard.")
    parser.add_argument("--limit", type=int, default=None)
    parser.add_argument(
        "--base-url",
        type=str,
        default=None,
        help=(
            "Override the webapp origin that appears in the email. "
            "Default: app.dev.openmates.org for --test-to, openmates.org for --send."
        ),
    )
    return parser


def programmatic_args(**overrides: Any) -> argparse.Namespace:
    """Arguments for in-process callers such as the admin campaign API.

    Starts from the parser defaults so every option run() reads exists. A
    hand-built Namespace missed --events-preview/--run-at and crashed admin
    previews and broadcasts with AttributeError (TASK-427).
    """
    args = build_parser().parse_args([])
    # Set only by in-process callers that already hold an admin approval.
    args.non_interactive_approved = False
    unknown = sorted(set(overrides) - set(vars(args)))
    if unknown:
        raise ValueError(f"Unknown send_newsletter arguments: {', '.join(unknown)}")
    for name, value in overrides.items():
        setattr(args, name, value)
    # Back-compat placeholder for legacy --issue-dir callers.
    args.issue_dir = None
    return args


def main() -> int:
    args = build_parser().parse_args()
    # Run as root in the api container, files written here would stay root-owned
    # on the host checkout and block every dev deploy (see repo_file_ownership).
    hand_back_on_exit([ISSUES_DIR, I18N_DIR])

    # Back-compat placeholder for legacy --issue-dir callers.
    args.issue_dir = None

    try:
        return asyncio.run(run(args))
    except KeyboardInterrupt:
        logger.info("Interrupted by user")
        return 130
    except Exception as exc:  # noqa: BLE001
        logger.error(f"Fatal: {exc}", exc_info=True)
        return 1


if __name__ == "__main__":
    sys.exit(main())
