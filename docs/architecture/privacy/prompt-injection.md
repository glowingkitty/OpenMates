---
status: active
last_verified: 2026-07-19
key_files:
- backend/core/api/app/utils/text_sanitization.py
- backend/apps/ai/processing/content_sanitization.py
- backend/shared/python_utils/app_skill_output_safety.py
- backend/apps/ai/processing/preprocessor.py
- backend/apps/ai/processing/skill_executor.py
- backend/core/api/app/routes/apps_api.py
- backend/core/api/app/services/workflow_app_skill_adapter.py
- backend/apps/ai/tasks/stream_consumer.py
- backend/apps/ai/prompt_injection_detection.yml
- backend/shared/python_utils/url_normalizer.py
- backend/shared/python_utils/safety_decisions.py
- backend/preview/app/services/content_sanitization.py
- backend/preview/app/services/text_sanitization.py
- backend/apps/ai/app.yml
- backend/preview/app/config.py
claims:
- id: arch-privacy-prompt-injection-behavior
  type: unit
  claim: Prompt Injection Protection is grounded in current source-of-truth files that parse or resolve successfully.
  source:
  - backend/core/api/app/utils/text_sanitization.py
  - backend/apps/ai/processing/content_sanitization.py
  - backend/apps/ai/processing/preprocessor.py
  - backend/apps/ai/tasks/stream_consumer.py
  - backend/apps/ai/prompt_injection_detection.yml
  test:
    file: scripts/tests/test_architecture_behavioral_claims.py
    command: python3 -m pytest scripts/tests/test_architecture_behavioral_claims.py
    assertion: arch-privacy-prompt-injection-behavior
  verified: '2026-06-11'
- id: arch-privacy-prompt-injection-source-1
  type: static
  file: scripts/tests/test_architecture_static_claims.py
  assertion: arch-privacy-prompt-injection-source-1
  anchors:
  - type: file_exists
    path: backend/apps/ai/app.yml
- id: arch-privacy-prompt-injection-source-2
  type: static
  file: scripts/tests/test_architecture_static_claims.py
  assertion: arch-privacy-prompt-injection-source-2
  anchors:
  - type: file_exists
    path: backend/apps/ai/processing/content_sanitization.py
- id: arch-privacy-prompt-injection-source-3
  type: static
  file: scripts/tests/test_architecture_static_claims.py
  assertion: arch-privacy-prompt-injection-source-3
  anchors:
  - type: file_exists
    path: backend/apps/ai/processing/preprocessor.py
- id: arch-privacy-app-skill-output-safety
  type: unit
  claim: App-skill outputs use central ASCII-smuggling removal and default-on semantic scanning for external-data skills.
  source:
  - backend/shared/python_utils/app_skill_output_safety.py
  - backend/core/api/app/routes/apps_api.py
  - backend/apps/ai/processing/skill_executor.py
  - backend/core/api/app/services/workflow_app_skill_adapter.py
  test:
    file: scripts/audit_app_skill_output_safety.py
    command: python3 scripts/audit_app_skill_output_safety.py
    assertion: app-skill-output-safety
  verified: '2026-07-19'
---

# Prompt Injection Protection

> Defense-in-depth against prompt injection attacks using character-level ASCII smuggling protection and LLM-based semantic detection across all entry points.

## Why This Exists

External content processed by app skills (websites, emails, code, PDFs, video transcripts) may contain malicious instructions targeting the LLM. Attack vectors include direct instructions in text, hidden Unicode characters (ASCII smuggling), metadata injection via Open Graph tags, and obfuscated instructions in code comments.

## How It Works

### Layer 0: ASCII Smuggling Protection (Character-Level)

[`text_sanitization.py`](../../backend/core/api/app/utils/text_sanitization.py) strips invisible Unicode characters that encode hidden instructions:

| Category | Unicode Range | Danger |
|----------|---------------|--------|
| Unicode Tags | U+E0000-U+E007F | Critical -- encodes hidden ASCII text |
| Variant Selectors | U+FE00-U+FE0F, U+E0100-U+E01EF | High -- hidden data encoding |
| Zero-Width Characters | U+200B, U+200C, U+200D, U+2060, U+FEFF | High -- binary data patterns |
| BiDi Controls | U+200E-U+200F, U+202A-U+202E, U+2066-U+2069 | Medium -- text reordering |
| ASCII Control | 0x00-0x1F, 0x7F (except tab/newline/return) | Low |

**Entry points protected:**

1. WebSocket handler -- all user messages from web app
2. REST API endpoints -- all programmatic requests
3. AI preprocessor -- final safety check before LLM
4. App-skill output dispatch surfaces -- REST/CLI/SDK, assistant tool execution, and Workflow app-skill nodes

**Process:** Detect and decode hidden ASCII content (logged as security alert), remove all invisible characters, normalize Unicode to NFC form.

### Layer 1: Typed prompt-injection decisions

After ASCII cleanup, Jev screens the selected text as untrusted data. A confident safe batch passes unchanged. Flagged batches use typed decisions over server-selected source fragments, with stable IDs and adjacent text to catch instructions across boundaries. The application maps approved redactions to exact source offsets and applies the fixed warning.

The primary model is `typesafe/jev-1.14`. When it is unavailable or supplies an unusable verdict, the scanner can try `typesafe/jev-1.13`. Individual entry points retain their existing handling of incomplete scans and outages.

### App-Skill Output Dispatch Boundary

[`app_skill_output_safety.py`](../../backend/shared/python_utils/app_skill_output_safety.py) is the central protection layer for app-skill outputs across assistant, Workflow, REST API, CLI, npm SDK, and pip SDK calls.

**Mandatory behavior:**

- ASCII-smuggling removal always runs on app-skill outputs and cannot be disabled on any surface.
- External-data app skills, including web search and web read, clean invisible Unicode before dividing selected text into bounded batches. Jev screens each batch. A confidence score at or below 0.20 passes the batch. Flagged batches are reviewed by source fragment for redaction.
- The scanner distinguishes assistant-directed instructions from human-facing documentation, narration and quoted demonstrations. Exact, uniquely located evidence is required for injection decisions; only verified spans are replaced. Uncertain text is preserved.
- The shared default returns ASCII-cleaned content when a complete scan cannot be obtained and logs `status=unscanned`. Units are at most 4,000 characters and carry up to 256 characters of neighboring context.
- Google connected Gmail and Calendar skill results require screening of every returned string, including short fields. Timeouts, malformed or incomplete results, size limits, uncertain verdicts and a Jev warning contradicted by an all-safe fragment review withhold the result. The Gmail reader MIME-decodes body text and supplies attachment names only. Readable Base64 passages in free-text fields are decoded before classification. Provider identifiers are kept opaque. An HTML comment is discarded during text extraction. Inline-styled text that survives extraction passes through the scanners. Saved results are screened again when a chat expands them from embeds, including results saved before complete screening was introduced.
- Skill-local helpers defer semantic work only inside an active server-owned dispatch scope. Background helpers without that scope still scan before persistence. Request authorization, tool permissions and explicit REST/CLI opt-out eligibility are unchanged.
- Binary/media fields, encrypted blobs, hashes, keys, and base64 payloads are excluded from semantic scanning by the existing external-result sanitizer rules.

**Opt-out contract:**

Direct REST/CLI/SDK calls that use the default policy can opt out of semantic scanning using this request-body metadata. Google connected Gmail and Calendar require screening on these surfaces too.

```json
{
  "security": {
    "prompt_injection_protection": "disabled"
  }
}
```

The CLI maps `--disable-prompt-injection-protection` to this field. The npm SDK maps `{ promptInjectionProtection: false }`; the pip SDK maps `prompt_injection_protection=False`.

Assistant-triggered app-skill calls and Workflow app-skill nodes cannot disable semantic scanning. Their dispatch adapters strip or ignore `security.prompt_injection_protection` before skill validation and never treat it as an authorized programmatic opt-out.

### Preview Server Sanitization

The preview server ([`backend/preview/`](../../backend/preview/)) applies both layers to metadata fetched from external websites and YouTube videos.

| Source | Fields Sanitized |
|--------|-----------------|
| Website | title, description, site_name |
| YouTube Video | title, description, channel_name |
| YouTube Channel | title, description |

Preview metadata text is sanitized before the LLM sees it. Raw URLs, thumbnails, and favicons are not rewritten by the preview server; assistant-visible links are handled by the response URL safety layer below.

**Graceful degradation**: If both decision models are unavailable, the preview returns ASCII-cleaned metadata and logs the scanner failure.

### Layer 2: Assistant URL Source and Safety Checks

Assistant responses can turn prompt-injected source text into malicious links, for example by encoding chat secrets in a URL path or query string. OpenMates therefore treats assistant-visible URLs as generated content that must be proven safe before the final response is persisted or streamed as the corrected final text.

[`url_normalizer.py`](../../backend/shared/python_utils/url_normalizer.py) and [`stream_consumer.py`](../../backend/apps/ai/tasks/stream_consumer.py) enforce two gates:

1. **Exact source allowlist** -- every URL in the assistant response must already exist byte-for-byte in trusted source material available before generation.
2. **Batched safety classification.** Jev returns one typed decision for each exact source URL. The second decision model handles unavailability or an invalid answer.

**Source material for the allowlist:**

- User-typed message content and relevant chat history
- Tool results and app skill outputs passed back to main processing
- Embed preview/result payloads such as web pages, web search results, code results, documents, emails, and transcripts

**Removal rules:**

- If an assistant URL is not present exactly in the source allowlist, remove it immediately without an LLM call.
- Remove any source-backed URL when the typed verdict blocks it.
- If neither decision model returns a complete, usable verdict, remove every URL in the affected batch.

**Why this is not URL parameter stripping:** parameters, fragments, and paths are preserved when they are legitimate source URLs. The safety question is whether the exact URL came from source content and whether the full URL contains secrets, personal data, encoded payloads, prompt-injection instructions, phishing/malware indicators, or credential-exfiltration patterns.

### Additional Defenses

- **Manual confirmation for sensitive skills**: Certain app skills require user confirmation before execution.
- **Assistant URL source allowlist**: Generated responses may only keep URLs that came from user/tool/embed source content exactly, then pass batched safeguard classification.
- **CLI terminal command blocking**: The CLI prevents LLM from executing arbitrary shell commands, providing safe file-reading instead.

### Programmatic API Override

For direct REST API, npm package, pip package, and CLI app-skill access, users can optionally disable semantic prompt-injection scanning at their own risk through `security.prompt_injection_protection: disabled`. Scanning is ON by default. The web interface, assistant tool calls, and Workflows always enforce protection. ASCII-smuggling removal is never disabled.

## Edge Cases

- **Jev outage**: The second typed decision model handles unavailable primary decisions. If both semantic providers fail, the existing entry-point-specific fail-open/fail-closed behavior remains unchanged; downstream authorization must never depend on a successful semantic verdict.
- **False positives**: The case-specific review distinguishes ordinary documentation and quoted examples from instructions targeting the consuming assistant.
- **Cached preview metadata**: Sanitization happens at fetch time. Cached metadata is already sanitized.

## Related Docs

- [Hallucination Mitigation](../ai/hallucination-mitigation.md) -- related but distinct defense layer
- [PII Protection](./pii-protection.md) -- client-side PII detection
