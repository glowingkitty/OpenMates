import os
import logging
import re
from typing import Dict, Any, Optional, Tuple, Union, Awaitable, Callable
import cssutils  # Add this import to configure cssutils logger
import sys
from html.parser import HTMLParser

from backend.core.api.app.services.translations import TranslationService
from backend.core.api.app.services.email.config_loader import load_shared_urls, add_shared_urls_to_context
from backend.core.api.app.services.email.variable_processor import process_template_variables
from backend.core.api.app.services.email.renderer import render_mjml_template
from backend.core.api.app.services.email.mjml_processor import image_cache
from backend.core.api.app.services.email.brevo_provider import BrevoProvider
from backend.core.api.app.services.email.ci_mail_provider import CiMailProvider
from backend.core.api.app.services.email_sender_profiles import sender_profile_for_template
from backend.core.api.app.utils.newsletter_unsubscribe import newsletter_one_click_headers
from backend.core.api.app.utils.issue_report_text import short_issue_subject_title
from backend.shared.python_utils.live_email_policy import email_type_for_template
from backend.shared.python_utils.newsletter_assets import validate_newsletter_html_size
from backend.core.api.app.utils.log_filters import SensitiveDataFilter  # Import the filter
from backend.core.api.app.utils.secrets_manager import SecretsManager # Import SecretsManager

# Configure cssutils logger to suppress email-specific CSS property warnings
cssutils.log.setLevel(logging.ERROR)  # Only show ERROR level messages from cssutils

# Configure our logger with direct output to ensure visibility
logger = logging.getLogger(__name__)

# Make sure this module's logger passes all messages through

# Apply sensitive data filter to this logger
logger.addFilter(SensitiveDataFilter())


class EmailSendDeferred(Exception):
    """An authoritative eligibility read failed before any provider call."""


class EmailSendIneligible(Exception):
    """The recipient became ineligible before crossing the transport boundary."""

# Force this module's logger to have a direct console handler to ensure output
if not logger.handlers:
    handler = logging.StreamHandler(sys.stdout)
    formatter = logging.Formatter('%(asctime)s [%(levelname)s] %(name)s: %(message)s')
    handler.setFormatter(formatter)
    logger.addHandler(handler)
    logger.propagate = False  # Don't pass to root logger to avoid duplicates


class HTMLToTextParser(HTMLParser):
    """
    HTML parser that extracts plain text content from HTML.
    Used to generate plain text versions of emails for better deliverability.
    """
    def __init__(self):
        super().__init__()
        self.text_parts = []
        self.current_text = []
        self.skip_tags = {'script', 'style', 'head', 'meta', 'link'}
        self.in_skip_tag = False
        # Open link: its href and the index where its text starts. Plain-text
        # readers need the URL after the link text (e.g. "Join the beta").
        self.link_href: str | None = None
        self.link_text_start = 0
        
    def handle_starttag(self, tag, attrs):
        """Handle opening HTML tags."""
        if tag.lower() in self.skip_tags:
            self.in_skip_tag = True
        elif tag.lower() == 'br':
            self.current_text.append('\n')
        elif tag.lower() == 'p':
            if self.current_text and not self.current_text[-1].endswith('\n'):
                self.current_text.append('\n')
        elif tag.lower() == 'div':
            if self.current_text and not self.current_text[-1].endswith('\n'):
                self.current_text.append('\n')
        elif tag.lower() == 'a':
            href = dict(attrs).get('href') or ''
            self.link_href = href if href.startswith(('http://', 'https://')) else None
            self.link_text_start = len(self.current_text)
                
    def handle_endtag(self, tag):
        """Handle closing HTML tags."""
        if tag.lower() in self.skip_tags:
            self.in_skip_tag = False
        elif tag.lower() in ('p', 'div', 'section', 'tr', 'h1', 'h2', 'h3', 'li'):
            if self.current_text and not self.current_text[-1].endswith('\n'):
                self.current_text.append('\n')
        elif tag.lower() == 'td':
            if self.current_text and not self.current_text[-1].endswith((' ', '\n')):
                self.current_text.append(' ')
        elif tag.lower() == 'a' and self.link_href:
            link_text = ''.join(self.current_text[self.link_text_start:]).strip()
            # The brand name is a link on every mention; repeating its URL is noise.
            if link_text and link_text != 'OpenMates' and link_text != self.link_href:
                self.current_text.append(f' ({self.link_href})')
            self.link_href = None
                
    def handle_data(self, data):
        """Handle text content."""
        if not self.in_skip_tag:
            # Collapse HTML whitespace without discarding spaces around inline
            # tags. Brand markup deliberately joins "Open" and "Mates", while
            # the surrounding words retain the author's spaces.
            cleaned = re.sub(r'\s+', ' ', data)
            at_line_start = not self.current_text or self.current_text[-1].endswith('\n')
            if at_line_start:
                cleaned = cleaned.lstrip()
            if cleaned:
                self.current_text.append(cleaned)
                
    def get_text(self) -> str:
        """Get the extracted plain text."""
        text = ''.join(self.current_text)
        # Clean up excessive whitespace and line breaks
        text = re.sub(r'\n\s*\n\s*\n+', '\n\n', text)  # Max 2 consecutive newlines
        text = re.sub(r'[ \t]+', ' ', text)  # Normalize spaces
        text = re.sub(r' +\n', '\n', text)  # Remove block-ending indentation
        return text.strip()


def html_to_plain_text(html_content: str) -> str:
    """
    Convert HTML content to plain text for email deliverability.
    
    This is critical for spam prevention - emails without plain text versions
    are much more likely to be flagged as spam.
    
    Args:
        html_content: HTML content to convert
        
    Returns:
        Plain text version of the content
    """
    try:
        parser = HTMLToTextParser()
        parser.feed(html_content)
        return parser.get_text()
    except Exception as e:
        logger.warning(f"Error converting HTML to plain text: {str(e)}, using fallback")
        # Fallback: simple regex-based extraction
        # Remove script and style tags
        text = re.sub(r'<script[^>]*>.*?</script>', '', html_content, flags=re.DOTALL | re.IGNORECASE)
        text = re.sub(r'<style[^>]*>.*?</style>', '', text, flags=re.DOTALL | re.IGNORECASE)
        # Remove all HTML tags
        text = re.sub(r'<[^>]+>', '', text)
        # Decode HTML entities (basic ones)
        text = text.replace('&nbsp;', ' ')
        text = text.replace('&amp;', '&')
        text = text.replace('&lt;', '<')
        text = text.replace('&gt;', '>')
        text = text.replace('&quot;', '"')
        # Clean up whitespace
        text = re.sub(r'\s+', ' ', text)
        text = re.sub(r'\n\s*\n\s*\n+', '\n\n', text)
        return text.strip()

class EmailTemplateService:
    """
    Service for rendering and sending email templates via Brevo
    (EU-based, GDPR-compliant transactional email provider).
    """

    def __init__(self, secrets_manager: SecretsManager):
        """Initialize the email template service with template directory and SecretsManager."""
        self.secrets_manager = secrets_manager
        # Path to email templates directory
        self.templates_dir = os.path.join(
            os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
            "templates", "email"
        )

        # Create templates directory if it doesn't exist
        os.makedirs(self.templates_dir, exist_ok=True)

        # Initialize translation service
        self.translation_service = TranslationService()

        # Load shared URL configuration
        self.shared_urls = load_shared_urls()

        # Brevo provider instance is created lazily in send_email()
        self._brevo_provider = None
        self._ci_mail_provider = None

        # Default sender info
        self.default_sender_name = os.getenv("EMAIL_SENDER_NAME", "OpenMates")
        self.default_sender_email = os.getenv("EMAIL_SENDER_EMAIL", "noreply@openmates.org")

        logger.info(f"Email template service initialized with templates directory: {self.templates_dir}")
    
    def render_template(
        self, 
        template_name: str,
        context: Dict[str, Any] = None,
        lang: str = "en",
        return_context: bool = False,
    ) -> Union[str, Tuple[str, Dict[str, Any]]]:
        """
        Render an email template with the given context.
        
        Args:
            template_name: Name of the template to render
            context: Dictionary of variables to pass to the template
            lang: Language code for translations
            
        Returns:
            Rendered HTML content, optionally with the processed context used for rendering.
        """
        if context is None:
            context = {}
            
        # Add language to context
        context["lang"] = lang
        
        try:
            # Create a working copy of the context
            working_context = context.copy()
            
            # Add shared URLs to context
            working_context = add_shared_urls_to_context(working_context, self.shared_urls)
            
            # Process and set default values for variables
            working_context = process_template_variables(working_context)
            
            # Load translations and pass context variables to allow variable replacement
            logger.debug(f"Loading translations for language: {lang}")
            working_context['t'] = self.translation_service.get_translations(lang, variables=working_context)
            
            # Render the template using the modular renderer
            html_content = render_mjml_template(
                templates_dir=self.templates_dir,
                template_name=template_name,
                context=working_context
            )

            if template_name in ("newsletter", "newsletter_milestone"):
                validate_newsletter_html_size(html_content)

            if return_context:
                return html_content, working_context
            return html_content
            
        except Exception as e:
            logger.error(f"Error rendering email template '{template_name}': {str(e)}", exc_info=True)
            raise
    
    def selected_delivery_transport(self) -> str:
        """Keep retry capability tied to the transport used by send_email."""
        return "ci_smtp" if os.getenv("OPENMATES_CI_MAIL_CAPTURE") == "1" else "brevo"

    def supports_delivery_idempotency(self) -> bool:
        """True only when the selected provider enforces our stable key."""
        return self.selected_delivery_transport() == "brevo"

    async def get_delivery_events_for_message(self, message_id: str) -> dict[str, Any]:
        """Fetch at most 100 events for one Brevo message; ambiguity fails closed."""
        if self.selected_delivery_transport() != "brevo" or not message_id:
            return {"events": [], "error": "delivery_receipt_unavailable"}
        api_key = await self.secrets_manager.get_secret(
            secret_path="kv/data/providers/brevo", secret_key="api_key",
        )
        if not api_key:
            return {"events": [], "error": "delivery_receipt_unavailable"}
        provider = BrevoProvider(api_key=api_key)
        return await provider.get_email_events(message_id=message_id, days=90, limit=101)

    async def send_email(
        self,
        template: str,
        recipient_email: str,
        recipient_name: str = "",
        context: Dict[str, Any] = None,
        subject: str = None,
        sender_name: str = None,
        sender_email: str = None,
        lang: str = "en",
        attachments: Optional[list] = None, # Add attachments parameter
        delivery_idempotency_key: str | None = None,
        accepted_message_id: Callable[[str], Awaitable[None]] | None = None,
        late_before_send: Callable[[], Awaitable[bool]] | None = None,
        subject_options: dict[str, Any] | None = None,
    ) -> bool:
        """
        Send an email via Brevo with a rendered template.

        Args:
            template: Template name to use
            recipient_email: Email address of the recipient
            recipient_name: Name of the recipient (optional)
            context: Dictionary of variables for the template
            subject: Custom subject line (uses template default if None)
            sender_name: Name of sender (uses default if None)
            sender_email: Email of sender (uses default if None)
            lang: Language code for translations
            attachments: Optional list of attachments (dicts with 'filename', 'content' base64 encoded)

        Returns:
            True if email was sent successfully, False otherwise
        """
        ci_mail_capture = self.selected_delivery_transport() == "ci_smtp"
        brevo_api_key = None
        if not ci_mail_capture:
            brevo_api_key = await self.secrets_manager.get_secret(
                secret_path="kv/data/providers/brevo",
                secret_key="api_key"
            )
            if not brevo_api_key:
                logger.error("Cannot send email: Brevo API key not found in Vault")
                return False
        try:
            # Credential lookup may yield while consent, presence, or preview
            # permission changes. Recheck after that await and before rendering.
            if late_before_send is not None and not await late_before_send():
                raise EmailSendIneligible()
            if subject_options is not None:
                subject = subject_options.get("subject", subject)

            if not ci_mail_capture:
                from backend.core.api.app.services.email_delivery_feedback import email_recipient_allowed
                if not await email_recipient_allowed(recipient_email, secrets_manager=self.secrets_manager):
                    raise EmailSendIneligible("Recipient is suppressed for email delivery")

            # Initialize default context if needed
            if context is None:
                context = {}

            # Ensure recipient email is available to the template variable processor (e.g., block_list_url deep link).
            # SensitiveDataFilter will redact this if it ever appears in logs.
            context.setdefault("recipient_email", recipient_email)
                
            # Explicit caller overrides remain authoritative (for example,
            # invoice senders loaded from Vault). Otherwise select a stable
            # identity by email purpose so marketing reputation cannot blur
            # account-security and user-notification traffic.
            if sender_name is not None or sender_email is not None:
                sender_name = sender_name or self.default_sender_name
                sender_email = sender_email or self.default_sender_email
            else:
                sender_name, sender_email = sender_profile_for_template(template)
            
            # Get translations for the current language
            translations = self.translation_service.get_translations(lang, variables=context)
            
            # Get the subject from translations if not provided
            if not subject:
                if template == "confirm-email":
                    subject_key = "email.this_is_your_email_code"
                    # Include the code directly in the subject so users can copy it without opening the email.
                    # The translation value contains "{code}" which we format with the actual code.
                    if "code" in context:
                        subject_template = self.translation_service.get_nested_translation(subject_key, lang, {})
                        subject = subject_template.format(code=context["code"])
                    else:
                        subject = self.translation_service.get_nested_translation(subject_key, lang, context)
                elif template == "existing-account":
                    subject_key = "email.existing_account.subject"
                    subject = self.translation_service.get_nested_translation(subject_key, lang, context)
                elif template == "purchase-confirmation":
                    # Managed Payments (non-EU Stripe Checkout) send a "Confirmation" email,
                    # not an "Invoice" — use the managed subject key for that document type.
                    is_payment_confirmation = context.get("document_type") == "payment_confirmation"
                    subject_key = "email.purchase_confirmation_managed" if is_payment_confirmation else "email.purchase_confirmation"
                    if "invoice_id" in context:
                        # Get the translation template
                        subject_template = self.translation_service.get_nested_translation(subject_key, lang, {})
                        # Manually format the invoice_id into the subject
                        subject = subject_template.format(invoice_id=context["invoice_id"])
                    else:
                        subject = self.translation_service.get_nested_translation(subject_key, lang, context)
                elif template == "support-contribution-confirmation":
                    subject_key = "email.support_contribution_confirmation"
                    if "receipt_id" in context:
                        subject_template = self.translation_service.get_nested_translation(subject_key, lang, {})
                        subject = subject_template.format(receipt_id=context["receipt_id"])
                    else:
                        subject = self.translation_service.get_nested_translation(subject_key, lang, context)
                elif template == "refund-confirmation":
                    subject_key = "email.refund_confirmation"
                    if "credit_note_id" in context:
                        # Get the translation template
                        subject_template = self.translation_service.get_nested_translation(subject_key, lang, {})
                        # Manually format the credit_note_id into the subject
                        subject = subject_template.format(credit_note_id=context["credit_note_id"])
                    else:
                        subject = self.translation_service.get_nested_translation(subject_key, lang, context)
                elif template == "new-device-login":
                    subject_key = "email.security_alert_login_from_new_device"
                    subject = self.translation_service.get_nested_translation(subject_key, lang, context)
                elif template == "backup-code-was-used":
                    subject_key = "email.security_alert_backup_code_was_used"
                    subject = self.translation_service.get_nested_translation(subject_key, lang, context)
                elif template == "recovery-key-was-used":
                    subject_key = "email.security_alert_recovery_key_was_used"
                    subject = self.translation_service.get_nested_translation(subject_key, lang, context)
                elif template == "signup_milestone":
                    subject_key = "email.signup_milestone"
                    subject = self.translation_service.get_nested_translation(subject_key, lang, context)
                elif template == "newsletter-confirmation-request":
                    subject_key = "email.newsletter_confirmation_request.subject"
                    subject = self.translation_service.get_nested_translation(subject_key, lang, context)
                elif template == "newsletter-confirmed":
                    subject_key = "email.newsletter_confirmed.subject"
                    subject = self.translation_service.get_nested_translation(subject_key, lang, context)
                elif template == "newsletter":
                    subject_key = "email.newsletter.subject"
                    subject = self.translation_service.get_nested_translation(subject_key, lang, context)
                elif template == "issue_report":
                    subject_key = "email.issue_report.title"
                    # The translation contains {issue_title} which needs to be replaced
                    if "issue_title" in context:
                        subject_template = self.translation_service.get_nested_translation(subject_key, lang, {})
                        subject = subject_template.format(
                            issue_title=short_issue_subject_title(context["issue_title"])
                        )
                    else:
                        subject = self.translation_service.get_nested_translation(subject_key, lang, context)
                elif template == "issue_report_confirmation":
                    subject_key = "email.issue_report_confirmation.subject"
                    subject = self.translation_service.get_nested_translation(subject_key, lang, context)
                elif template == "community_share_notification":
                    subject_key = "email.community_share_notification.subject"
                    # The translation contains {chat_title} which needs to be replaced
                    if "chat_title" in context:
                        subject_template = self.translation_service.get_nested_translation(subject_key, lang, {})
                        subject = subject_template.format(chat_title=context["chat_title"])
                    else:
                        subject = self.translation_service.get_nested_translation(subject_key, lang, context)
                elif template == "account-recovery":
                    subject_key = "email.account_recovery_title"
                    subject = self.translation_service.get_nested_translation(subject_key, lang, context)
                elif template == "account-created":
                    subject_key = "email.account_created"
                    subject = self.translation_service.get_nested_translation(subject_key, lang, context)
                elif template == "storage-billing-failed-1":
                    subject_key = "email.storage_billing_notice_1.subject"
                    subject = self.translation_service.get_nested_translation(subject_key, lang, context)
                elif template == "storage-billing-failed-2":
                    subject_key = "email.storage_billing_notice_2.subject"
                    subject = self.translation_service.get_nested_translation(subject_key, lang, context)
                elif template == "storage-billing-failed-3":
                    subject_key = "email.storage_billing_notice_3.subject"
                    subject = self.translation_service.get_nested_translation(subject_key, lang, context)
                elif template == "storage-billing-failed-4":
                    subject_key = "email.storage_billing_notice_4.subject"
                    subject = self.translation_service.get_nested_translation(subject_key, lang, context)
                elif template == "team-storage-billing-failed":
                    subject_key = "email.team_storage_billing_notice.subject"
                    subject = self.translation_service.get_nested_translation(subject_key, lang, context)
                elif template == "storage-files-deleted":
                    subject_key = "email.storage_files_deleted.subject"
                    subject = self.translation_service.get_nested_translation(subject_key, lang, context)
                elif template == "reminder-notification":
                    subject_key = "email.reminder_notification.subject"
                    if "reminder_excerpt" in context:
                        subject_template = self.translation_service.get_nested_translation(subject_key, lang, {})
                        subject = subject_template.format(reminder_excerpt=context["reminder_excerpt"])
                    else:
                        subject = self.translation_service.get_nested_translation(subject_key, lang, context)
                elif template == "ai-response-notification":
                    # Key uses underscores in YAML but template name uses hyphens — explicit branch avoids
                    # the generic fallback constructing "email.ai-response-notification.subject" (hyphenated)
                    # which would never match the YAML key "email.ai_response_notification.subject".
                    subject_key = "email.ai_response_notification.subject"
                    subject = self.translation_service.get_nested_translation(subject_key, lang, context)
                elif template == "password-security-reminder":
                    subject_key = "email.password_security_reminder.subject"
                    subject = self.translation_service.get_nested_translation(subject_key, lang, context)
                elif template == "post-purchase-security-setup":
                    subject_key = "email.post_purchase_security_setup.subject"
                    subject = self.translation_service.get_nested_translation(subject_key, lang, context)
                elif template == "backup-reminder":
                    # Key uses underscores in YAML but template name uses hyphens.
                    subject_key = "email.backup_reminder.subject"
                    subject = self.translation_service.get_nested_translation(subject_key, lang, context)
                elif template == "referral-reward":
                    # Key uses underscores in YAML but template name uses hyphens.
                    subject_key = "email.referral_reward.subject"
                    subject = self.translation_service.get_nested_translation(subject_key, lang, context)
                else:
                    subject_key = f"email.{template}.subject"
                    subject = self.translation_service.get_nested_translation(subject_key, lang, context)
                
                # If key not found, use default
                if subject == subject_key:
                    subject = f"Message from {self.default_sender_name}"
                
            # Add translations to context
            if 't' not in context:
                context['t'] = translations
                
            # Render the HTML template and capture the processed context used for rendering
            html_content, render_context = self.render_template(template, context, lang, return_context=True)
            
            # Generate plain text version for better deliverability
            # This is critical for spam prevention - emails without plain text are often flagged
            plain_text_content = html_to_plain_text(html_content)
            
            # Determine if this is a transactional email (no unsubscribe needed)
            # Transactional emails: confirm-email, new-device-login, backup-code-was-used, etc.
            # These are essential account-related emails that users can't unsubscribe from
            transactional_templates = {
                'confirm-email', 'new-device-login', 'backup-code-was-used',
                'existing-account',
                'account-recovery-pending',
                'recovery-key-was-used', 'purchase-confirmation', 'refund-confirmation',
                'signup_milestone', 'issue_report', 'issue_report_confirmation',
                'community_share_notification',
                'password-security-reminder',
                'post-purchase-security-setup',
                'bank-transfer-amount-notice',
                'bank-transfer-duplicate-reference',
                'inactive-account-deletion-reminder', 'inactive-account-deleted',
                'account-deletion-warning-correction',
                'safety-account-restored', 'safety-account-suspended', 'safety-more-information',
                'storage-billing-failed-1', 'storage-billing-failed-2',
                'storage-billing-failed-3', 'storage-billing-failed-4',
                'team-storage-billing-failed',
                'storage-files-deleted',
                'openrouter_model_watch', 'free-testing-budget-exhausted',
                'billing-processing-error', 'health-status-alert',
            }
            is_transactional = template in transactional_templates

            newsletter_templates = ("newsletter", "newsletter-confirmed", "newsletter_milestone")
            one_click_headers = (
                newsletter_one_click_headers(render_context.get("unsubscribe_one_click_url"))
                if template in newsletter_templates else {}
            )
            # A test preview has no subscription to remove. Advertising the
            # generic block-email action would opt out of unrelated mail and
            # give the preview a different contract from subscriber delivery.
            preview_without_subscription = (
                template in newsletter_templates
                and render_context.get("_email_audience") == "test"
                and not one_click_headers
            )
            
            # For transactional emails, use mailto: support link instead of unsubscribe
            # This satisfies providers that prefer List-Unsubscribe while being appropriate for transactional emails
            # For non-transactional emails (if any), prefer a proper unsubscribe URL provided by the caller.
            support_email = render_context.get('contact_email', self.default_sender_email)

            list_unsubscribe_urls: list[str] = []
            if is_transactional:
                # Transactional emails: include a mailto: method for user support.
                list_unsubscribe_urls.append(f"mailto:{support_email}?subject=Email%20Preferences")
            elif not preview_without_subscription:
                # Marketing/newsletter emails: prefer actual unsubscribe/block URLs (no mailto fallbacks).
                # Use the same context used for rendering, so header links match the email body.
                unsubscribe_url = render_context.get("unsubscribe_url")
                if unsubscribe_url:
                    list_unsubscribe_urls.append(unsubscribe_url)

                block_list_url = render_context.get("block_list_url")
                if block_list_url:
                    list_unsubscribe_urls.append(block_list_url)

                if not list_unsubscribe_urls:
                    logger.warning(
                        "No unsubscribe_url or block_list_url available for non-transactional email; "
                        "omitting List-Unsubscribe headers."
                    )
            
            # Prepare email headers - only include List-Unsubscribe if we have a valid URL
            email_headers = {
                # Precedence header indicates transactional email
                "Precedence": "bulk",
                # Auto-Submitted header indicates automated email
                "Auto-Submitted": "auto-generated",
                "X-OpenMates-Email-Type": email_type_for_template(template)
            }
            if delivery_idempotency_key:
                # Brevo deduplicates this UUID across uncertain transport retries.
                email_headers["idempotencyKey"] = delivery_idempotency_key
            if render_context.get("_email_audience") == "test":
                email_headers["X-OpenMates-Email-Audience"] = "test"
            
            # Add List-Unsubscribe header(s).
            # RFC 2369 allows multiple URLs separated by commas; RFC 8058 one-click applies to HTTP(S).
            if list_unsubscribe_urls:
                unique_urls: list[str] = []
                for url in list_unsubscribe_urls:
                    if url and url not in unique_urls:
                        unique_urls.append(url)
                email_headers["List-Unsubscribe"] = ", ".join(f"<{url}>" for url in unique_urls)

            # Only newsletter recipient-token POST routes support RFC 8058.
            # Keep body management/block links separate; one-click advertises
            # exactly one HTTPS endpoint and never blocks transactional mail.
            email_headers.update(one_click_headers)

            # Return the original log message - filter will redact the email
            log_message = f"Sending email to {recipient_email} using template {template} in language {lang}"
            if attachments:
                log_message += f" with {len(attachments)} attachment(s)"
            logger.info(log_message)
            
            # Log the exact time we're attempting to send (to diagnose 1AM issue)
            from datetime import datetime, timezone
            send_attempt_time = datetime.now(timezone.utc)
            logger.info(f"[EMAIL_SEND_TIMING] Attempting to send email at {send_attempt_time.isoformat()} UTC")
            
            # Only the isolated CI stack can select its local SMTP inbox.
            # All deployed runtimes continue to use the Vault-backed Brevo key.
            if ci_mail_capture:
                if self._ci_mail_provider is None:
                    self._ci_mail_provider = CiMailProvider()
                provider = self._ci_mail_provider
            else:
                if not self._brevo_provider or self._brevo_provider.api_key != brevo_api_key:
                    self._brevo_provider = BrevoProvider(api_key=brevo_api_key)
                provider = self._brevo_provider

            return await provider.send_email(
                sender_name=sender_name,
                sender_email=sender_email,
                recipient_email=recipient_email,
                recipient_name=recipient_name,
                subject=subject,
                html_content=html_content,
                plain_text_content=plain_text_content,
                email_headers=email_headers,
                attachments=attachments,
                **({"accepted_message_id": accepted_message_id}
                   if accepted_message_id is not None and not ci_mail_capture else {}),
            )
                        
        except (EmailSendIneligible, EmailSendDeferred):
            raise
        except Exception as e:
            logger.error(f"Error sending email: {str(e)}", exc_info=True)
            return False
    
    def clear_cache(self) -> None:
        """Clear the image cache"""
        image_cache.clear()
