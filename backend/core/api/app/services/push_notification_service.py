# backend/core/api/app/services/push_notification_service.py
"""
Push Notification Service — VAPID Web Push and Apple APNs delivery.

Architecture:
- VAPID keys are generated once at startup and persisted to Vault at
  kv/data/providers/vapid (public_key + private_key fields).
- The public key is exposed to the frontend via GET /v1/push/vapid-public-key
  so the browser can create a PushSubscription tied to this server.
- When a push is needed, pywebpush sends a Web Push Protocol request directly
  to the browser vendor's push service (FCM for Chrome, Mozilla Push for Firefox, etc.).
- No third-party push provider is used — pure VAPID server-to-browser protocol.

See docs/architecture/notifications.md for the full notification flow.
"""

import json
import logging
import re
import os
import time
import base64
from typing import Callable, Optional

from backend.core.api.app.services.push_subscription_targets import apns_uses_sandbox, push_delivery_targets

logger = logging.getLogger(__name__)

# Vault path where VAPID keys are stored
VAPID_VAULT_PATH = "kv/data/providers/vapid"

# VAPID contact email — identifies this server to push services.
# Use the VAPID_CONTACT env var (set in docker-compose); fall back to placeholder.
VAPID_CONTACT_EMAIL = os.getenv("VAPID_CONTACT_EMAIL", "admin@openmates.org")

APNS_CHAT_CATEGORY = "OPENMATES_CHAT_MESSAGE"
APNS_TIMEOUT_SECONDS = 10.0
APNS_CHAT_MESSAGE_TITLE = "OpenMates"
APNS_CHAT_MESSAGE_BODY = "New message received"
APNS_ENCRYPTION_VERSION = "x25519-aesgcm-v1"
APNS_ENCRYPTION_INFO = b"openmates-apns-notification-v1"
# Hybrid X-Wing preview sealing (plan post-quantum-hybrid D8): used only for a
# device that registered `notification_pq_public_key`, so a device that cannot
# open it never receives it. The classical key stays registered for reply
# binding and as the fallback when the hybrid key is absent or invalid.
APNS_PQ_ENCRYPTION_VERSION = "xwing-aesgcm-v2"
APNS_PQ_ENCRYPTION_INFO = b"openmates-apns-notification-v2"


APNS_MAX_PAYLOAD_BYTES = 4096
WEB_PUSH_EXCERPT_CHARS = 600


def valid_notification_pq_public_key(value: object) -> bool:
    """True for an unpadded base64url X-Wing public key (1216 bytes)."""
    from backend.shared.python_utils import xwing

    if not isinstance(value, str) or not value or "=" in value:
        return False
    try:
        return len(_decode_base64url(value)) == xwing.PUBLIC_KEY_LEN and _encode_base64url(_decode_base64url(value)) == value
    except (ValueError, TypeError):
        return False


def seal_notification_pq(plaintext: bytes, public_key_b64: str) -> dict:
    """Seal an APNs preview to a device X-Wing key (version xwing-aesgcm-v2).

    AES-256-GCM key = HKDF-SHA256(X-Wing secret, info "openmates-apns-notification-v2");
    the X-Wing secret already binds the ciphertext and the recipient key. Stays
    secret while either X25519 or ML-KEM-768 holds.
    """
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF

    from backend.shared.python_utils import xwing

    shared_secret, ct = xwing.encapsulate(_decode_base64url(public_key_b64))
    key = HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=APNS_PQ_ENCRYPTION_INFO).derive(shared_secret)
    nonce = os.urandom(12)
    return {
        "version": APNS_PQ_ENCRYPTION_VERSION,
        "ct": _encode_base64url(ct),
        "nonce": _encode_base64url(nonce),
        "ciphertext": _encode_base64url(AESGCM(key).encrypt(nonce, plaintext, None)),
    }


def notification_preview_text(content: str, lang: str = "en") -> str:
    """Project response protocol to human text; only allowlisted fields survive.

    This projection is intentionally not character bounded. APNs dispatch bounds
    the complete encrypted wire payload, including UTF-8 and base64 overhead.
    """
    from backend.core.api.app.services.translations import TranslationService

    translations = TranslationService()
    skills = []
    seen = set()

    def label(key: str, fallback: str) -> str:
        value = translations.get_nested_translation(key, lang=lang)
        return value if value != key else fallback

    def human(value) -> str:
        if not isinstance(value, str):
            return ""
        # Do not allow nested protocol, markup or internal IDs as display fields.
        if re.search(r"[{}<>]|embed:|embed_id|app_skill_use|[0-9a-f]{8}-[0-9a-f-]{27,}", value, re.I):
            return ""
        return re.sub(r"\s+", " ", value).strip()

    def project(data) -> str:
        if not isinstance(data, dict):
            return ""
        kind = data.get("type")
        if not isinstance(kind, str):
            return ""
        if kind == "app_skill_use":
            app, skill = data.get("app_id"), data.get("skill_id")
            if not isinstance(app, str) or not isinstance(skill, str):
                return ""
            if not re.fullmatch(r"[a-z][a-z0-9_-]*", app) or not re.fullmatch(r"[a-z][a-z0-9_-]*", skill):
                return ""
            identity = data.get("embed_id")
            if not isinstance(identity, str):
                identity = (app, skill, human(data.get("query")))
            if identity not in seen:
                seen.add(identity)
                app_label = label(f"apps.{app}", "App")
                skill_label = label(f"app_skills.{app}.{skill}", "Action")
                details = human(data.get("query")) or human(data.get("location"))
                skills.append(f"{app_label} | {skill_label}" + (f": '{details}'" if details else ""))
            return ""
        markers = {"image": "Image", "image_result": "Image", "video": "Video", "audio": "Audio",
                   "document": "Document", "pdf": "Document", "table": "Table", "code": "Code",
                   "mermaid": "Diagram", "mindmap": "Mind map", "math_plot": "Plot"}
        return f"[{markers.get(kind, 'Attachment')}]" if kind else ""

    def fence(match) -> str:
        block = match.group(0)
        # Unfinished fences and non-protocol code never become preview text.
        if not block.endswith(("```", "~~~")):
            return " "
        body = re.sub(r"^(?:```|~~~)[^\n]*\n", "", block)[:-3].strip()
        try:
            return project(json.loads(body))
        except (ValueError, TypeError):
            return " "

    text = re.sub(r"(?s)```.*?(?:```|$)|~~~.*?(?:~~~|$)", fence, content or "")
    # References may also be embedded as unfenced JSON. Decode complete
    # objects, including nested metadata, rather than leaking their tail fields.
    decoder = json.JSONDecoder()
    cursor = 0
    pieces = []
    while True:
        start = text.find('{', cursor)
        if start < 0:
            pieces.append(text[cursor:])
            break
        pieces.append(text[cursor:start])
        try:
            value, end = decoder.raw_decode(text[start:])
            pieces.append(project(value))
            cursor = start + end
        except ValueError:
            if re.match(r'\{\s*"', text[start:]):
                end = text.find('\n', start)
                cursor = len(text) if end < 0 else end
            else:
                pieces.append('{')
                cursor = start + 1
    text = ''.join(pieces)
    def inline(match):
        display = human(match.group(1))
        counted = re.fullmatch(r"(\d+)\s+(Images?|Videos?|Documents?|Files?|Attachments?|Results?)", display, re.I)
        return f"[{display}]" if counted else "[Attachment]"
    text = re.sub(r"!?\[([^\]]*)\]\(embed:[^)]+\)", inline, text)
    text = re.sub(r"!\[[^\]]*\]\([^)]+\)", "[Image]", text)
    text = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text)
    text = re.sub(r"\[embed:[^\]]+\]|embed:[^\s)]+", "[Attachment]", text)
    # Markdown tables and rules: drop separator rows, keep cell text.
    text = re.sub(r"(?m)^(?=[^\n]*\|)(?=[^\n]*-)[ \t:|-]+$", "", text)
    text = re.sub(r"(?m)^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$", "", text)
    text = re.sub(r"(?m)^[ \t]*\|(.*?)\|?[ \t]*$", lambda m: " · ".join(
        cell.strip() for cell in m.group(1).split("|") if cell.strip()) + ".", text)
    text = re.sub(r"(?m)^\s{0,3}(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)", "", text)
    text = re.sub(r"(\*\*|__)(.+?)\1", r"\2", text)
    text = re.sub(r"(?<!\w)(\*|_)(.+?)\1(?!\w)", r"\2", text)
    text = re.sub(r"`([^`]+)`", r"\1", text)
    text = re.sub(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", "", text, flags=re.I)
    def image_group(match):
        count = match.group(0).count("[Image]")
        return f"[{count} Images]" if count > 1 else "[Image]"
    text = re.sub(r"\[Image\](?:\s*\[Image\])+", image_group, text)
    # Keep the answer's own lines so the notification shows its first lines;
    # blank lines and spacing inside a line collapse.
    lines = (re.sub(r"[^\S\n]+", " ", line).strip() for line in text.split("\n"))
    prose = "\n".join(line for line in lines if line)
    # The answer text is what a notification is for; the app skill summary is
    # only shown when the answer has no readable prose at all.
    if prose or not skills:
        return prose
    prefix = skills[0]
    if len(skills) > 1:
        prefix += f" & {len(skills) - 1} other app skill" + ("s" if len(skills) > 2 else "")
    return prefix


def generic_chat_body(language: Optional[str]) -> str:
    """Localized "New message received" for the public alert and empty excerpts."""
    from backend.core.api.app.services.translations import TranslationService

    key = "notifications.chat_message.new_message_received"
    value = TranslationService().get_nested_translation(key, lang=language or "en")
    return value if isinstance(value, str) and value and value != key else APNS_CHAT_MESSAGE_BODY


def chat_notification_body(excerpt: str, context_line: Optional[str], language: Optional[str]) -> str:
    """Excerpt first, the chat title line last; generic text when there is no excerpt."""
    return "\n".join(part for part in ((excerpt or generic_chat_body(language)), context_line) if part)


def apns_topic_for_platform(platform: str) -> str:
    """Select the APNs topic on the server; client topic hints are never trusted."""
    if platform == "watchos":
        return "org.openmates.app.watch"
    if platform not in {"apns", "ios", "macos"}:
        raise ValueError("Unsupported native push platform")
    topic = os.getenv("APNS_BUNDLE_ID", "org.openmates.app")
    if topic != "org.openmates.app":
        raise ValueError("Unsupported APNs application topic")
    return topic


class PushNotificationService:
    """
    Manages VAPID key lifecycle and dispatches Web Push notifications.

    Lifecycle:
      1. On API startup call initialize(secrets_manager) to load or generate VAPID keys.
      2. Use get_vapid_public_key() to serve the public key to the frontend.
      3. Use send_push_notification() to send a push to a stored subscription JSON.
    """

    def __init__(self) -> None:
        self._vapid_private_key: Optional[str] = None
        self._vapid_public_key: Optional[str] = None
        self._initialized: bool = False

    # ------------------------------------------------------------------
    # Startup initialisation
    # ------------------------------------------------------------------

    async def initialize(self, secrets_manager) -> None:
        """
        Load VAPID keys from Vault, or generate new ones if absent.
        Must be called once at API startup before handling requests.
        """
        if self._initialized:
            return

        try:
            secret = await secrets_manager.get_secrets_from_path(VAPID_VAULT_PATH)
            if secret and secret.get("public_key") and secret.get("private_key"):
                self._vapid_public_key = secret["public_key"]
                self._vapid_private_key = secret["private_key"]
                logger.info("[PushNotificationService] Loaded VAPID keys from Vault")
            else:
                logger.info("[PushNotificationService] No VAPID keys in Vault — generating new pair")
                await self._generate_and_store_keys(secrets_manager)
        except Exception as e:
            logger.error(
                f"[PushNotificationService] Failed to load/generate VAPID keys: {e}",
                exc_info=True,
            )
            # Non-fatal: push notifications will simply be skipped until the next restart
            return

        self._initialized = True

    async def _generate_and_store_keys(self, secrets_manager) -> None:
        """Generate a fresh VAPID EC key pair and persist to Vault."""
        try:
            import base64
            from py_vapid import Vapid  # type: ignore[import]
            from cryptography.hazmat.primitives.serialization import (
                Encoding, PublicFormat,
            )

            vapid = Vapid()
            vapid.generate_keys()

            # pywebpush >=2.0 removed the convenience urlsafe_base64 properties.
            # Extract the raw EC public key as uncompressed point, and private
            # key as raw 32-byte scalar, then URL-safe base64-encode them.
            pub_bytes = vapid.public_key.public_bytes(
                Encoding.X962, PublicFormat.UncompressedPoint
            )
            public_key_b64 = base64.urlsafe_b64encode(pub_bytes).decode().rstrip("=")

            priv_raw = vapid.private_key.private_numbers().private_value.to_bytes(32, "big")
            private_key_b64 = base64.urlsafe_b64encode(priv_raw).decode().rstrip("=")

            await secrets_manager.store_secrets_at_path(
                VAPID_VAULT_PATH,
                {"public_key": public_key_b64, "private_key": private_key_b64},
            )

            self._vapid_public_key = public_key_b64
            self._vapid_private_key = private_key_b64
            logger.info("[PushNotificationService] Generated and stored new VAPID key pair")
        except Exception as e:
            logger.error(
                f"[PushNotificationService] VAPID key generation failed: {e}",
                exc_info=True,
            )
            raise

    # ------------------------------------------------------------------
    # Public API
    # ------------------------------------------------------------------

    def get_vapid_public_key(self) -> Optional[str]:
        """Return the VAPID public key (URL-safe base64) for the frontend."""
        return self._vapid_public_key

    def is_ready(self) -> bool:
        """True if VAPID keys are loaded and push can be sent."""
        return self._initialized and bool(self._vapid_private_key) and bool(self._vapid_public_key)

    def is_apns_ready(self) -> bool:
        """APNs delivery uses process credentials and does not require VAPID."""
        key_path = os.getenv("APNS_PRIVATE_KEY_PATH")
        return bool(
            os.getenv("APNS_TEAM_ID")
            and os.getenv("APNS_KEY_ID")
            and (os.getenv("APNS_PRIVATE_KEY") or (key_path and os.path.isfile(key_path)))
        )

    def send_push_notification(
        self,
        subscription_json: str,
        title: str,
        body: str,
        url: Optional[str] = None,
        tag: Optional[str] = None,
        chat_id: Optional[str] = None,
        category: str = APNS_CHAT_CATEGORY,
        icon: str = "/icons/icon-192x192.png",
        badge: str = "/icons/badge-72x72.png",
        on_expired_web_target: Optional[Callable[[], None]] = None,
        workflow_routing: Optional[dict] = None,
        encrypted_title: Optional[str] = None,
        encrypted_context: Optional[str] = None,
        on_apns_result: Optional[Callable[[str], None]] = None,
        recipient_account_id: Optional[str] = None,
        message_id: Optional[str] = None,
        workspace: Optional[dict] = None,
        language: Optional[str] = None,
    ) -> bool:
        """
        Send a Web Push notification to a stored subscription.

        This is a *synchronous* method — call it from a Celery task.

        Args:
            subscription_json: JSON string of the browser PushSubscription object
                               (endpoint, keys.p256dh, keys.auth).
            title: Notification title shown to the user.
            body: Notification body text.
            url: URL to open when the notification is clicked (defaults to '/').
            tag: Deduplication tag — if sent again with same tag, replaces the previous.
            icon: URL of the notification icon.
            badge: URL of the monochrome badge icon (Android).

        Returns:
            True if the push was accepted by the push service, False otherwise.
        """
        try:
            subscription_info = json.loads(subscription_json)
        except (json.JSONDecodeError, TypeError) as e:
            logger.error(f"[PushNotificationService] Invalid subscription JSON: {e}")
            return False

        subscription_type = subscription_info.get("type")
        if subscription_type == "multi":
            return self._send_multi_target_notification(
                subscription_info=subscription_info,
                title=title,
                body=body,
                url=url,
                tag=tag,
                chat_id=chat_id,
                category=category,
                icon=icon,
                badge=badge,
                on_expired_web_target=on_expired_web_target,
                workflow_routing=workflow_routing,
                encrypted_title=encrypted_title,
                encrypted_context=encrypted_context,
                on_apns_result=on_apns_result,
                recipient_account_id=recipient_account_id,
                message_id=message_id,
                workspace=workspace,
                language=language,
            )
        if subscription_type == "apns":
            return self._send_apns_notification(
                subscription_info=subscription_info,
                title=title,
                body=body,
                chat_id=chat_id,
                category=category,
                tag=tag,
                workflow_routing=workflow_routing,
                encrypted_title=encrypted_title,
                encrypted_context=encrypted_context,
                on_apns_result=on_apns_result,
                recipient_account_id=recipient_account_id,
                message_id=message_id,
                workspace=workspace,
                language=language,
            )

        if not self.is_ready():
            logger.error("[PushNotificationService] Cannot send Web Push — VAPID keys not initialized")
            return False

        web_subscription_info = dict(subscription_info)
        web_subscription_info.pop("type", None)

        if category == APNS_CHAT_CATEGORY:
            from backend.core.api.app.services.push_notification_content import truncate_at_word

            # Browser push is end-to-end encrypted to the browser (RFC 8291);
            # same layout as Apple: chat title as title, answer excerpt as body.
            body = chat_notification_body(truncate_at_word(body, WEB_PUSH_EXCERPT_CHARS), encrypted_context, language)
        payload = json.dumps(
            {
                "title": title,
                "body": body,
                "icon": icon,
                "badge": badge,
                "tag": tag or "openmates-notification",
                "url": url or "/",
                "chat_id": chat_id,
                "category": category,
            }
        )

        try:
            from pywebpush import webpush  # type: ignore[import]

            webpush(
                subscription_info=web_subscription_info,
                data=payload,
                vapid_private_key=self._vapid_private_key,
                vapid_claims={
                    "sub": f"mailto:{VAPID_CONTACT_EMAIL}",
                },
            )
            logger.info("[PushNotificationService] Web Push accepted")
            return True

        except Exception as exc:  # WebPushException and others
            # 410 Gone means the subscription is expired/unregistered
            status_code = getattr(getattr(exc, "response", None), "status_code", None)
            if status_code == 410:
                if on_expired_web_target is not None:
                    on_expired_web_target()
                logger.info("[PushNotificationService] Web Push subscription expired (410)")
            else:
                logger.error(
                    "[PushNotificationService] Web Push delivery failed "
                    "(status=%s, exception=%s)",
                    status_code,
                    type(exc).__name__,
                )
            return False

    def _send_multi_target_notification(
        self,
        subscription_info: dict,
        title: str,
        body: str,
        url: Optional[str],
        tag: Optional[str],
        chat_id: Optional[str],
        category: str,
        icon: str,
        badge: str,
        on_expired_web_target: Optional[Callable[[], None]],
        workflow_routing: Optional[dict] = None,
        encrypted_title: Optional[str] = None,
        encrypted_context: Optional[str] = None,
        on_apns_result: Optional[Callable[[str], None]] = None,
        recipient_account_id: Optional[str] = None,
        message_id: Optional[str] = None,
        workspace: Optional[dict] = None,
        language: Optional[str] = None,
    ) -> bool:
        """Fan out one notification to all stored browser/APNs targets."""
        targets = subscription_info.get("targets")
        if not isinstance(targets, list):
            logger.error("[PushNotificationService] Multi-target subscription missing targets")
            return False

        any_success = False
        for target in push_delivery_targets(targets):
            try:
                target_success = self.send_push_notification(
                    subscription_json=json.dumps(target),
                    title=title,
                    body=body,
                    url=url,
                    tag=tag,
                    chat_id=chat_id,
                    category=category,
                    icon=icon,
                    badge=badge,
                    on_expired_web_target=on_expired_web_target,
                    workflow_routing=workflow_routing,
                    encrypted_title=encrypted_title,
                    encrypted_context=encrypted_context,
                    on_apns_result=on_apns_result,
                    recipient_account_id=recipient_account_id,
                    message_id=message_id,
                    workspace=workspace,
                    language=language,
                )
                any_success = any_success or target_success
            except Exception as exc:
                logger.error("[PushNotificationService] Multi-target dispatch failed: %s", exc, exc_info=True)
        return any_success

    def _send_apns_notification(
        self,
        subscription_info: dict,
        title: str,
        body: str,
        chat_id: Optional[str],
        category: str,
        tag: Optional[str],
        workflow_routing: Optional[dict] = None,
        encrypted_title: Optional[str] = None,
        encrypted_context: Optional[str] = None,
        on_apns_result: Optional[Callable[[str], None]] = None,
        recipient_account_id: Optional[str] = None,
        message_id: Optional[str] = None,
        workspace: Optional[dict] = None,
        language: Optional[str] = None,
    ) -> bool:
        """
        Send an APNs alert notification to a native Apple device token.

        Required environment:
        - APNS_TEAM_ID
        - APNS_KEY_ID
        - APNS_PRIVATE_KEY or APNS_PRIVATE_KEY_PATH
        - APNS_BUNDLE_ID (defaults to org.openmates.app)
        - APNS_USE_SANDBOX=true as a fallback for legacy registrations without
          a stored per-device environment
        """
        token = (subscription_info.get("token") or "").strip()
        if not token:
            logger.error("[PushNotificationService] APNs subscription missing token")
            if on_apns_result:
                on_apns_result("permanent_reject")
            return False

        team_id = os.getenv("APNS_TEAM_ID")
        key_id = os.getenv("APNS_KEY_ID")
        platform = str(subscription_info.get("platform") or "apns").strip().lower()
        try:
            bundle_id = apns_topic_for_platform(platform)
        except ValueError:
            logger.error("[PushNotificationService] Unsupported APNs target topic")
            if on_apns_result:
                on_apns_result("permanent_reject")
            return False
        private_key = os.getenv("APNS_PRIVATE_KEY")
        private_key_path = os.getenv("APNS_PRIVATE_KEY_PATH")

        if not private_key and private_key_path:
            try:
                with open(private_key_path, "r", encoding="utf-8") as key_file:
                    private_key = key_file.read()
            except OSError as exc:
                logger.error(f"[PushNotificationService] Could not read APNs key file: {exc}")
                return False

        if not team_id or not key_id or not private_key:
            logger.error("[PushNotificationService] APNs credentials are not configured")
            if on_apns_result:
                on_apns_result("retryable_reject")
            return False
        private_key = private_key.replace("\\n", "\n")

        use_sandbox = apns_uses_sandbox(subscription_info)
        host = "api.sandbox.push.apple.com" if use_sandbox else "api.push.apple.com"
        alert_title = APNS_CHAT_MESSAGE_TITLE if category == APNS_CHAT_CATEGORY else title
        alert_body = generic_chat_body(language) if category == APNS_CHAT_CATEGORY else body
        payload = {
            "aps": {
                "alert": {"title": alert_title, "body": alert_body},
                "sound": "default",
                "category": category,
                "thread-id": chat_id or tag or "openmates-chat",
            },
            "chat_id": chat_id,
            "category": category,
        }
        if workflow_routing:
            payload.update({key: value for key, value in workflow_routing.items()
                            if key in {"workflow_id", "run_id", "notification_id", "chat_id", "message_id", "delivery_id"}
                            and isinstance(value, str) and value})
            payload["type"] = "chat.assistant_message_received" if category == APNS_CHAT_CATEGORY else "workflow.run_completed"
        from backend.core.api.app.services.push_reply_context import build_reply_context

        reply_context = None
        if category == APNS_CHAT_CATEGORY and platform != "watchos":
            reply_context = build_reply_context(subscription_info, recipient_account_id, chat_id, message_id, workspace)
        # Watch has no notification service extension; always retain generic text.
        preview_category = category in {APNS_CHAT_CATEGORY, "OPENMATES_WORKFLOW_COMPLETED"}
        fallback_reasons = []
        encrypted_payload = None
        if platform == "watchos":
            fallback_reasons.append("watch_no_extension")
        elif not preview_category:
            fallback_reasons.append("category_has_no_preview")
        else:
            encrypted_payload = self._build_encrypted_apns_payload(
                subscription_info, body, title=encrypted_title, context_line=encrypted_context,
                reply_context=reply_context, language=language, on_fallback=fallback_reasons.append,
            )
        if encrypted_payload:
            payload["aps"]["mutable-content"] = 1
            payload["encrypted_notification"] = encrypted_payload
            # Apple caps the entire UTF-8 JSON payload at 4096 bytes. Ciphertext
            # grows by the AES-GCM tag and base64; measure the real wire format.
            if len(json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")) > APNS_MAX_PAYLOAD_BYTES:
                from backend.core.api.app.services.push_notification_content import truncate_at_word

                clean = notification_preview_text(body)
                low, high = 0, len(clean)
                best = None
                while low <= high:
                    middle = (low + high) // 2
                    candidate = self._build_encrypted_apns_payload(
                        subscription_info, truncate_at_word(clean, middle),
                        title=encrypted_title if category in {"OPENMATES_WORKFLOW_COMPLETED", APNS_CHAT_CATEGORY} else None,
                        context_line=encrypted_context, reply_context=reply_context, language=language,
                    )
                    payload["encrypted_notification"] = candidate
                    size = len(json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
                    if candidate and size <= APNS_MAX_PAYLOAD_BYTES:
                        best = candidate
                        low = middle + 1
                    else:
                        high = middle - 1
                if best is None:
                    payload.pop("encrypted_notification", None)
                    payload["aps"].pop("mutable-content", None)
                    fallback_reasons.append("payload_too_large")
                else:
                    payload["encrypted_notification"] = best
        if len(json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")) > APNS_MAX_PAYLOAD_BYTES:
            logger.error("[PushNotificationService] APNs routing payload exceeds byte limit")
            if on_apns_result:
                on_apns_result("permanent_reject")
            return False

        try:
            import httpx

            jwt_token = self._build_apns_jwt(team_id=team_id, key_id=key_id, private_key_pem=private_key)
            headers = {
                "authorization": f"bearer {jwt_token}",
                "apns-topic": bundle_id,
                "apns-push-type": "alert",
                "apns-priority": "10",
            }
            if tag:
                headers["apns-collapse-id"] = tag[:64]

            with httpx.Client(http2=True, timeout=APNS_TIMEOUT_SECONDS) as client:
                response = client.post(
                    f"https://{host}/3/device/{token}",
                    json=payload,
                    headers=headers,
                )
            if 200 <= response.status_code < 300:
                envelope = payload.get("encrypted_notification")
                logger.info(
                    "[PushNotificationService] APNs notification accepted platform=%s sandbox=%s "
                    "category=%s route=%s alert_is_generic_chat=%s mutable_content=%s envelope_version=%s "
                    "title_requested=%s answer_requested=%s reply_context=%s fallback_reason=%s",
                    platform, use_sandbox, category,
                    "workflow" if workflow_routing else "standard",
                    category == APNS_CHAT_CATEGORY, payload["aps"].get("mutable-content", 0),
                    envelope["version"] if envelope else "none", bool(encrypted_title), bool(body),
                    bool(reply_context), fallback_reasons[-1] if fallback_reasons else "none",
                )
                if on_apns_result:
                    on_apns_result("accepted")
                return True

            logger.error(
                "[PushNotificationService] APNs delivery failed "
                f"status={response.status_code} body={response.text[:500]}"
            )
            if on_apns_result:
                on_apns_result("retryable_reject" if response.status_code == 429 or response.status_code >= 500 else "permanent_reject")
            return False
        except Exception as exc:
            logger.error("[PushNotificationService] APNs delivery failed error_type=%s", type(exc).__name__)
            if on_apns_result:
                on_apns_result("uncertain")
            return False

    def _build_encrypted_apns_payload(
        self, subscription_info: dict, preview_text: str, *,
        title: str | None = None, context_line: str | None = None, reply_context: dict | None = None,
        language: str | None = None, on_fallback: Callable[[str], None] | None = None,
    ) -> Optional[dict]:
        """Encrypt optional Apple notification content to the device public key.

        `context_line` is the already-composed chat title line: it is sealed
        verbatim as the last body line, never run through the answer-text projection.
        """
        preview_enabled = subscription_info.get("preview_enabled") is not False
        preview_text = notification_preview_text(preview_text) if preview_enabled else ""
        if title:
            # The extension needs a body: excerpt (or generic text), chat line last.
            preview_text = chat_notification_body(preview_text, context_line, language)
        public_key_b64 = (subscription_info.get("notification_public_key") or "").strip()
        encryption_version = (subscription_info.get("encryption_version") or APNS_ENCRYPTION_VERSION).strip()
        reason = None
        if not public_key_b64:
            reason = "preview_key_missing"
        elif encryption_version != APNS_ENCRYPTION_VERSION:
            reason = "preview_version_unsupported"
        elif not preview_text and reply_context is None:
            reason = "no_display_content" if preview_enabled else "device_preview_disabled"
        if reason:
            if on_fallback:
                on_fallback(reason)
            return None

        try:
            from cryptography.hazmat.primitives import hashes, serialization
            from cryptography.hazmat.primitives.asymmetric import x25519
            from cryptography.hazmat.primitives.ciphers.aead import AESGCM
            from cryptography.hazmat.primitives.kdf.hkdf import HKDF

            device_public_key = x25519.X25519PublicKey.from_public_bytes(
                _decode_base64url(public_key_b64)
            )
            ephemeral_private_key = x25519.X25519PrivateKey.generate()
            shared_secret = ephemeral_private_key.exchange(device_public_key)
            key = HKDF(
                algorithm=hashes.SHA256(),
                length=32,
                salt=None,
                info=APNS_ENCRYPTION_INFO,
            ).derive(shared_secret)
            nonce = os.urandom(12)
            # The context stays byte-for-byte identical when preview is truncated.
            # Consent off still allows an encrypted route-only envelope.
            content = ({"title": title[:200], "body": preview_text} if title else {"preview": preview_text}) if preview_text else {}
            if reply_context is not None:
                content["reply_context"] = reply_context
            if not preview_text and on_fallback:
                on_fallback("reply_context_only")
            plaintext = json.dumps(
                content,
                separators=(",", ":"), ensure_ascii=False,
            ).encode("utf-8")
            pq_public_key = subscription_info.get("notification_pq_public_key")
            if valid_notification_pq_public_key(pq_public_key):
                return seal_notification_pq(plaintext, pq_public_key)
            ciphertext = AESGCM(key).encrypt(nonce, plaintext, None)
            ephemeral_public_key = ephemeral_private_key.public_key().public_bytes(
                encoding=serialization.Encoding.Raw,
                format=serialization.PublicFormat.Raw,
            )
            return {
                "version": APNS_ENCRYPTION_VERSION,
                "ephemeral_public_key": _encode_base64url(ephemeral_public_key),
                "nonce": _encode_base64url(nonce),
                "ciphertext": _encode_base64url(ciphertext),
            }
        except Exception as exc:
            logger.warning("[PushNotificationService] APNs preview encryption failed error_type=%s", type(exc).__name__)
            if on_fallback:
                on_fallback("encryption_failed")
            return None

    def _build_apns_jwt(self, team_id: str, key_id: str, private_key_pem: str) -> str:
        """Build the ES256 provider token APNs expects without adding a PyJWT dependency."""
        from cryptography.hazmat.primitives import hashes, serialization
        from cryptography.hazmat.primitives.asymmetric import ec
        from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature

        def b64url(data: bytes) -> str:
            return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")

        header = {"alg": "ES256", "kid": key_id}
        claims = {"iss": team_id, "iat": int(time.time())}
        signing_input = (
            f"{b64url(json.dumps(header, separators=(',', ':')).encode())}."
            f"{b64url(json.dumps(claims, separators=(',', ':')).encode())}"
        ).encode("ascii")

        private_key = serialization.load_pem_private_key(private_key_pem.encode(), password=None)
        if not isinstance(private_key, ec.EllipticCurvePrivateKey):
            raise ValueError("APNs private key must be an EC private key")
        der_signature = private_key.sign(signing_input, ec.ECDSA(hashes.SHA256()))
        r, s = decode_dss_signature(der_signature)
        raw_signature = r.to_bytes(32, "big") + s.to_bytes(32, "big")
        return f"{signing_input.decode('ascii')}.{b64url(raw_signature)}"


# Singleton — imported by routes and tasks
push_notification_service = PushNotificationService()


def _encode_base64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def _decode_base64url(value: str) -> bytes:
    padding = "=" * ((4 - len(value) % 4) % 4)
    return base64.urlsafe_b64decode((value + padding).encode("ascii"))
