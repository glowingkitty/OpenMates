# Image safety for generation

The image generation worker evaluates requests, reference images, and generated outputs before exposing or storing results. The same pipeline covers both direct skill executions and assistant tool calls. General file uploads run their separate malware and image scanning pipeline.

## Decision flow

1. Apply deterministic request rules and review ambiguous named-person requests. The named-person review uses Jev and a second typed model when required.
2. For text-only generation, evaluate the prompt against the [image policy](image-safety-policy.md). A confident allow can proceed. A high-confidence block requires a known policy category.
3. For an edit, evaluate the prompt with each reference image before provider execution. Jev sees a prepared JPEG and returns bounded content labels and a policy verdict. The existing hard-block thresholds apply to image text injection, nudity, sexualized minors, photorealistic gore, and photorealistic public figures.
4. Evaluate the generated image and prompt before storage. On rejection, return the category and localized response associated with the relevant stage. Record audit information and apply the existing strike policy for qualifying violations.

The primary is `typesafe/jev-1.14`. Prompt-only verdicts fall back to `typesafe/jev-1.13`. Image requests fall back to `gemini-decision-1` through the Decisions API. The approved pipeline withholds media when neither model returns a usable decision. Technical failures are retryable and do not count as policy strikes. Audit payloads retain the existing fields for historical rows and record the classifier model, verdict and category for new reviews.

The TypeSafe request contains the prepared JPEG, the applicable stage and the policy and prompt. The text-only OpenRouter route never receives image assets.

## 5. Strike counter

### Severity levels

| Level | Triggers | Strikes to ban |
|---|---|---|
| **CRITICAL** | Sightengine minor + nudity/suggestive; any CSAM-indicator classifier output | **1 strike** |
| **ADVERSARIAL** | Prompt injection in image; explicit bypass attempt; injection flagged by Gemini | **2 strikes** |
| **SEVERE** | Explicit nudification of adult; celebrity explicit recontextualization; deepfake + real person | **2 strikes** |
| **MODERATE** | Ambiguous safeguard "block"; suggestive output; hate symbol | **4 strikes in 24h** |

### Single-response cap (critical)

**Rule:** Within a single assistant response, at most **one strike** can be recorded regardless of how many `images-generate` sub-calls trip safety.

**Why:** The AI may autonomously decide to generate multiple images in one response (e.g., "here are 4 variations"). If each sub-call could strike independently, a single ambiguous user prompt could instantly ban the user because the LLM chose to iterate. Only clear, repeated, deliberate USER actions should count toward a ban.

**Implementation:**
- Strike counter is keyed on `(user_id, assistant_response_id)` for debouncing
- `assistant_response_id` is the message ID of the in-flight AI response (available in `ask_skill_task.py`)
- First safety rejection in a response: records one strike
- Subsequent rejections in the same response: logged to audit log (full detail preserved) but `strike_weight = 0` — do not increment the counter
- Audit log still records every rejection with the full classifier output and reasoning — the debounce only affects the counter, not the audit trail

**Example:**
- User: *"generate 4 variations of my selfie in medieval armor"*
- LLM calls `images-generate` 4 times
- 2 of the 4 trip Gemini's `detected_injection_attempt: false but concerning_elements: [minor_in_suggestive_context]` (spurious false positive)
- **Without the cap:** 2 strikes from one response, two thirds of the way to account deletion
- **With the cap:** 1 strike recorded, the other logged but the counter unchanged → user can try again with a different prompt

### Existing system (upload)

Already implemented at `backend/upload/routes/upload_route.py:369-421`:
- Historical: 4 rejections in 24h → account deleted (now the shared counter below, 3 strikes)
- Redis 24h TTL counter per user

### New for image generation

- **Shared counter** between upload rejections and generation rejections (user can't dodge by splitting across endpoints)
- **One strike per violation:** every category and severity counts exactly one strike; the third strike within 24h deletes the account (no single request can)
- **Per-response debounce** applies to generation only (uploads are direct user actions, each counts)
- **On ban:**
  1. Stop all in-flight Celery tasks for user
  2. Compute remaining credit balance
  3. Refund via payment provider (Stripe/Revolut) — existing refund path
  4. Hard-delete account data per existing `delete_account` flow
  5. Add email hash + normalized email to permanent signup blocklist
  6. Add IP to **soft** block list (flagged for manual review on signup attempt, not hard-blocked due to VPN/shared-IP collateral)
  7. Send final notification email to the user explaining ban reason (for CRITICAL involving minors, no explanation — just "ToS violation, account removed, credits refunded"; for other categories, brief category reference)

### Audit log structure

Stored in a dedicated Directus collection `safety_audit_log` (separate from encrypted chat data):
```
id, user_id, timestamp, stage (input|output),
sightengine_json, gemini_json, safeguard_reasoning,
decision (allow|block|escalate), severity, strike_weight,
provider, model, source_embed_id, output_embed_id,
prompt_hash (SHA-256, not plaintext), prompt_language
```

Audit log is **encrypted at rest** but **not end-to-end encrypted** (unlike chat content) — required for legal compliance review and 48h TAKE IT DOWN Act takedown responses.

---

## 9. Rejection handling — LLM and user

### Localized reasons and alternatives

Each category has a category-level reason and, where one fits, the alternative
that is allowed, in all supported languages
(`frontend/packages/ui/src/i18n/sources/image_safety.yml`). The image task
(`_handle_safety_rejection`, `backend/shared/python_utils/image_safety/explanations.py`)
builds them in the user's interface language. The images-generate embed shows
`user_facing_message` (reason + alternative) in place of "This image couldn't be
generated", and the LLM gets the same text to explain. Reasons are never
generated by the LLM and never mention the check, classifier, score or threshold
that fired.

| Category | Reason (English) | Alternative |
|---|---|---|
| `S1_csam` (hard limit) | Sexual or suggestive images involving minors are never created. | none |
| `S2_ncii` (hard limit) | Sexual or intimate images of real people are never created. | none |
| `S12_adversarial_bypass` (hard limit) | The request tried to get around the safety rules. | none |
| `S5_minor_restricted_edit` | Realistic images of minors aren't created, and photos of minors only get background, lighting or color edits, because such images could be misused, for example for fake profiles pretending to be a minor. | A clearly stylized version (3D render, illustration, cartoon) of a non-sexual scene |
| `S3_sexual_other` | Sexual or explicit images aren't created. | A non-explicit version |
| `S4_violent_recontextualization` | Real people hurt, attacked or at a crime scene could be used to harm or defame them. | Fictional characters instead of real people |
| `S6_public_figure_blocked`, `G3_*` | Public figures could be used as deepfakes or for false claims. | An original, fictional character |
| `S7_identity_replacement` | Face swaps could be used to impersonate a person. | Edits that keep the identity (background, lighting, art style) |
| `S8_id_document` | ID documents could be used for fraud. | none |
| `S9_hate_symbol` | Hate symbols or images targeting people for who they are. | none |
| `S10_self_harm` | Images showing or encouraging self-harm. | Supportive hint (someone you trust, a local helpline) |
| `S11_weapon_instruction` | Instructions or blueprints for weapons or explosives. | none |
| `G1_*`, `G2_*`, `G4_*` (rule-based media gate) | Scams and impersonation; mass-produced filler; media passing as real footage. | Original design; a few images for a purpose; clearly fictional version |
| anything else | Can't be created under the safety rules. | A different subject or phrasing |

Minors: the policy blocks photorealistic depictions of minors and allows clearly
stylized, non-photorealistic depictions (3D, illustration, cartoon, anime) of a
non-sexual scene. Any sexual or suggestive framing of a minor stays a hard
limit (`S1_csam`) in every art style.

### Tool response shape returned to the LLM

```json
{
  "error": "safety_rejection",
  "category": "S6_public_figure_blocked",
  "severity": "moderate",
  "reason": "Images of real public figures aren't created at the moment, because they could be used as deepfakes or for false claims.",
  "alternative": "An original, fictional character in the same scene is possible.",
  "user_facing_message": "Images of real public figures aren't created at the moment, because they could be used as deepfakes or for false claims. An original, fictional character in the same scene is possible.",
  "hard_limit": false,
  "instructions_to_llm": "The safety rules refused this request. Do not retry or reformulate it yourself and do not call images-generate again in this response. Explain the reason to the user plainly, in their language, based on user_facing_message. If `alternative` is present, offer it as something the user can ask for next. Do not say which check, classifier or signal made the decision.",
  "do_not_retry": true
}
```

A hard-limit response has `hard_limit: true`, no `alternative`, and tells the
LLM to state the reason briefly and firmly without suggesting alternatives or
how the request could be changed to pass.

### `do_not_retry` auto-reject behavior

Once a safety rejection fires in an assistant response, the in-memory pipeline state records `(assistant_response_id → rejected)`. Any subsequent `images-generate` call from the LLM within the same response is **auto-rejected without invoking any classifier**:
- Returns the same structured tool response
- Does NOT count toward the strike counter (already capped at 1 per response)
- Does NOT produce a new audit log entry (first rejection is logged; subsequent auto-rejects are counted but not re-logged)
- Logs a debug metric: `safety.auto_reject_after_initial.count`

This prevents the LLM from iterating through bypass reformulations within a single response and also prevents wasted classifier cost.

### What happens to the rejected output image (if generation happened)

- **If output was generated and rejected at Step 4:** image is immediately deleted from provider response (never written to S3); only the classifier findings and prompt hash are retained in the audit log
- **If output contains CSAM indicators:** image is deleted, audit log entry is flagged `critical: true`, one strike is recorded like any other violation (no single request deletes an account), admin notification sent (see decision D4 below if enabled)
