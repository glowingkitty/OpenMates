---
status: active
last_verified: 2026-12-18
key_files:
- frontend/packages/ui/src/components/enter_message/services/piiDetectionService.ts
- frontend/packages/ui/src/components/enter_message/MessageInput.svelte
- frontend/packages/ui/src/components/enter_message/PIIWarningBanner.svelte
- frontend/packages/ui/src/components/enter_message/handlers/sendHandlers.ts
- frontend/packages/ui/src/components/ChatHistory.svelte
- frontend/packages/ui/src/services/db/chatKeyManagement.ts
- frontend/packages/ui/src/types/chat.ts
- backend/core/directus/schemas/messages.yml
claims:
- id: arch-privacy-pii-protection-behavior
  type: unit
  claim: PII Anonymization is grounded in current source-of-truth files that parse or resolve successfully.
  source:
  - frontend/packages/ui/src/components/enter_message/services/piiDetectionService.ts
  - frontend/packages/ui/src/components/enter_message/MessageInput.svelte
  - frontend/packages/ui/src/components/enter_message/PIIWarningBanner.svelte
  - frontend/packages/ui/src/components/enter_message/handlers/sendHandlers.ts
  - frontend/packages/ui/src/components/ChatHistory.svelte
  test:
    file: scripts/tests/test_architecture_behavioral_claims.py
    command: python3 -m pytest scripts/tests/test_architecture_behavioral_claims.py
    assertion: arch-privacy-pii-protection-behavior
  verified: '2026-06-11'
- id: arch-privacy-pii-protection-source-1
  type: static
  file: scripts/tests/test_architecture_static_claims.py
  assertion: arch-privacy-pii-protection-source-1
  anchors:
  - type: file_exists
    path: backend/core/directus/schemas/messages.yml
- id: arch-privacy-pii-protection-source-2
  type: static
  file: scripts/tests/test_architecture_static_claims.py
  assertion: arch-privacy-pii-protection-source-2
  anchors:
  - type: file_exists
    path: frontend/packages/ui/src/components/ChatHistory.svelte
- id: arch-privacy-pii-protection-source-3
  type: static
  file: scripts/tests/test_architecture_static_claims.py
  assertion: arch-privacy-pii-protection-source-3
  anchors:
  - type: file_exists
    path: frontend/packages/ui/src/components/enter_message/MessageInput.svelte
---

# PII Anonymization

> Client-side detection and replacement of personally identifiable information before messages reach the server, with encrypted mappings for client-side restoration.

## Project file operations

The browser and CLI share `ProjectFilePrivacy` at the file-job boundary. Read and
search text, filenames and approval proposals are redacted on the authorized
client before reaching the model or server-side injection checker. Local file
browsing still opens the original owner-authorized content.

Writes restore only mappings from that chat and Project before calculating the
approval commitment and applying the exact patch. Real-file base hashes remain
unchanged. Numeric detection excludes UUIDs, hashes and existing tokens; multiline
reads retain CR/LF boundaries so patch line numbers stay meaningful.

Mappings persist locally as chat-key ciphertext, not as a server-readable secret
registry. Reloading that client restores them. Another device must re-read files
to obtain its own mappings. Missing/ambiguous tokens fail closed; literal tokens
inside existing source are shielded and survive one-pass restoration. Logout
clears the caches. Offline model detection is deferred to TASK-5996 (16 October).

## Why This Exists

Users may inadvertently paste API keys, email addresses, or credit card numbers into chat messages. The server and LLM providers should never see these values. All detection and replacement happens client-side; the server only receives encrypted placeholders and encrypted mappings it cannot read.

## How It Works

```mermaid
graph LR
    A["User types<br/>message"] -->|300ms debounce| B["PII Detection<br/>Service<br/>regex scan"]
    B --> C["TipTap decorations<br/>highlight PII"]
    B --> D["Warning banner<br/>1 email, 1 API key"]
    C --> E{User sends?}
    E -->|Yes| F["Final scan +<br/>create mappings"]
    F --> G["Replace PII with<br/>placeholders<br/>[EMAIL_com]"]
    G --> H["Encrypt message +<br/>pii_mappings with<br/>chat key"]
    H --> I["Server receives<br/>only placeholders"]

    J["Assistant responds<br/>using [EMAIL_com]"] --> K["Restore original<br/>value client-side"]
    K --> L["Render with<br/>color-coded highlight"]
```

Owning contract: [`specifications/features/pii-protection/specification.yml`](../../specifications/features/pii-protection/specification.yml) (v6). In the UI this is called **Privacy protection**; visible text never says "PII", "regex" or "enhanced".

### One detector, two layers

- **Pattern check** (always on with Privacy protection): emails, phone numbers, card and bank numbers, API keys, tokens, private keys and other secrets. Runs in the Rust client core (`packages/openmates-rust/src/web_composer/pii_detect.rs`).
- **On-device model** (on by default, no user toggle): Redact (Desert Ant Labs) in a sandboxed web worker ([`webPIIDetector.worker.js`](../../frontend/packages/ui/src/components/enter_message/services/webPIIDetector.worker.js)); Apple uses its own on-device model. The model is always asked for its full tuned label set ([`webPIIModelLabels.ts`](../../frontend/packages/ui/src/components/enter_message/services/webPIIModelLabels.ts)), plus the organisation label only while organisations are on: a narrower list measurably lost every name in a long mail, because the labels compete. Categories the user switched off are dropped after the scan by the shared merge, so a lone city is still never flagged while cities are off. On a device that is too slow or cannot run it, only the pattern check runs and Privacy settings say so.
- **Merge** (`web_pii.rs` `merge_matches_json`, TypeScript twin `webPIIMatches.ts`): pattern results reserve their spans first, model spans never overlap or double-flag them, and these post-filters apply:
  - an address counts only as a street with a house number (`STREET_NAME` next to `BUILDING_NUMBER`); postal code, unit and city next to that pair belong to the address;
  - a lone city, state or landmark becomes kind `CITY` and follows the City names category (off by default);
  - `ORG` becomes `ORGANISATION` and follows Companies and organisations (off by default);
  - words on the active never-flag list are dropped, except mandatory secrets (API keys, private keys, JWTs, generic secrets).
  - only when the caller sets `knownPeopleStayVisible` (the timeline interface): names of well-known people stay readable (`known_people.rs`, twin `knownPeople.ts`). The list `known_people.txt` is compiled into the core (origin, licence and selection: `known_people.md`), so nothing leaves the device. Any pointer to a private person in the message keeps every name marked, and so does any doubt. The TypeScript twin has no list at run time and then marks every name.

### What counts as personal

Categories live in the encrypted `pii_detection_settings` app-settings item (see [`personalDataStore.ts`](../../frontend/packages/ui/src/stores/personalDataStore.ts)). On by default: names, email addresses, phone numbers, street addresses, credit cards, IBAN / bank accounts, tax IDs, passport and ID numbers, IP addresses. Secrets (API keys, private keys, tokens, other secrets) have no switch: they are always hidden, a stored `false` for them is ignored by detection, and they are still hidden when Privacy protection is off (only secrets then). The CLI option `--no-pii-detection` and the SDK option `piiDetection: false` mean the same for one message and its files. Off by default: city names, companies and organisations (also for settings saved before these keys existed). The same item holds the never-flag list `neverFlag: [{word, enabled}]`; it is encrypted client-side with the master key, so the server cannot read it.

### Detection Flow

1. **While typing**: the pattern check runs immediately and the on-device model on a debounce; TipTap decorations highlight everything found and [`PIIWarningBanner.svelte`](../../frontend/packages/ui/src/components/enter_message/PIIWarningBanner.svelte) shows "N× personal data found".
2. **On send** ([`sendHandlers.ts`](../../frontend/packages/ui/src/components/enter_message/handlers/sendHandlers.ts)): the send waits for a running scan, then runs the send-time check. **Nothing is replaced unseen**: if it finds a value that was not highlighted when the user pressed send, the send stops, the value is highlighted as new and the banner says "Not sent yet: N more item(s) found". The next send press replaces all highlighted values with placeholders. A sent message is never swapped afterwards. The comparison uses the highlights visible at the click; text typed while the check ran keeps the draft unsent. A privacy choice still being saved ("Keep this", "Never flag this word", a category) is awaited before the send takes its privacy snapshot, because its save reloads the settings; a failed save keeps the draft and shows an error. Signed out, Privacy protection off is remembered in this browser's local storage; other signed-out choices last for the visit.
3. **Storage**: both the replaced content and the `pii_mappings` array are encrypted with the chat key before storage.

### Supported PII Types

| Type | Example | Placeholder |
|------|---------|-------------|
| EMAIL | user@example.com | `[EMAIL_com]` |
| PHONE | +1-555-123-4567 | `[PHONE_567]` |
| AWS_ACCESS_KEY | AKIAIOSFODNN7EXAMPLE | `[AWS_KEY_PLE]` |
| AWS_SECRET_KEY | (40-char with context) | `[AWS_SECRET_f9d]` |
| OPENAI_KEY | sk-proj-abc123... | `[OPENAI_KEY_f9d]` |
| ANTHROPIC_KEY | sk-ant-api03-... | `[ANTHROPIC_KEY_xyz]` |
| GITHUB_PAT | ghp_abc123... | `[GITHUB_TOKEN_123]` |
| STRIPE_KEY | sk_live_abc... | `[STRIPE_KEY_abc]` |
| GOOGLE_API_KEY | AIzaSyB... | `[GOOGLE_KEY_yB_]` |
| SLACK_TOKEN | xoxb-123... | `[SLACK_TOKEN_23_]` |
| CREDIT_CARD | 4111-1111-1111-1111 | `[CARD_111]` |
| SSN | 123-45-6789 | `[SSN_789]` |
| IPV4 | 203.0.113.50 | `[IP_.50]` |
| IPV6 | 2001:0db8:... | `[IPV6_b8:]` |
| PRIVATE_KEY | -----BEGIN PRIVATE KEY----- | `[PRIVATE_KEY_---]` |
| JWT | eyJhbG... | `[JWT_TOKEN_hbG]` |

### Restoration During Rendering

[`ChatHistory.svelte`](../../frontend/packages/ui/src/components/ChatHistory.svelte) calls `buildCumulativePIIMappings()` to aggregate all PII mappings from user messages. Both user and assistant messages are processed -- when the AI responds using a placeholder like `[EMAIL_com]`, it is restored to the original value with color-coded highlighting.

### Visual Highlighting Categories

| Category | Color | PII Types |
|----------|-------|-----------|
| Communication | Blue | EMAIL |
| Identity | Green | PHONE |
| Secrets | Red | API keys, tokens, private keys |
| Financial | Purple | CREDIT_CARD, SSN |
| Network | Gray | IPV4, IPV6 |

### Data Model

Messages include `encrypted_pii_mappings` (encrypted JSON in IndexedDB/Directus) and `pii_mappings` (decrypted on-demand, never persisted in plaintext). Each mapping contains `placeholder`, `original`, and `type`.

### Highlight choices

Tapping a highlight opens a small menu:

- **Keep this**: the value is sent unchanged in this message only (current-send exclusion, not persisted).
- **Never flag this word**: the exact text is added to the encrypted never-flag list and kept in this message. The list is visible and editable in Settings → Privacy → Never flagged.

"Keep all" in the banner keeps every highlighted value for the current message. A value first found by the send-time check is highlighted with the detector's own match id, so keeping it excludes exactly what the send would replace, and kept values count as seen at the next send check: the next press sends them as typed instead of holding them again.

## Edge Cases

- **No guarantee of complete anonymization**: the model can miss values; users see every highlight before sending and can add more protection through configured personal entries.
- **Apple parity**: Apple implements the same categories, never-flag list, highlight menu and not-sent-yet check in Swift (`apple/OpenMates/Sources/Features/Chat/Views/PIIDetectionView.swift`) and reads the same encrypted settings item.
- **Client-side only**: Requires JavaScript; no server-side fallback
- **Cumulative mappings**: Assistant messages use mappings aggregated from all prior user messages in the conversation, ensuring consistent restoration across follow-ups

## Related Docs

- [Sensitive Data Redaction](./sensitive-data-redaction.md) -- full redaction architecture (client-side PII + server-side content sanitization)
- [Email Privacy](./email-privacy.md) -- email encryption architecture
