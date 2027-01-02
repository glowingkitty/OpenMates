// frontend/packages/ui/src/types/chat.ts
// Defines the core data structures for chat, messages, and related entities.

import type { EmbedKeyEntry } from "../services/embedStore";

// Alias for Tiptap JSON content
export type TiptapJSON = Record<string, unknown> | null;

// Represents the state of a message on the client, aligned with chat_sync_architecture.md
export type MessageStatus =
  | "sending"
  | "queued" // Server accepted this user turn behind an active AI task
  | "synced"
  | "delivered" // Server received the message via phased sync; awaiting full sync confirmation
  | "failed"
  | "waiting_for_internet"
  | "streaming"
  | "processing"
  | "waiting_for_user" // Chat is paused waiting for user action (e.g., insufficient credits, app settings permission)
  | "waiting_for_upload"; // Message is queued, waiting for one or more file uploads/transcriptions to finish before sending

export type MessageRole = "user" | "assistant" | "system"; // Added system for potential future use

/**
 * A single completed preprocessing step result received from the backend.
 * Steps with skipped=true are NOT rendered — they are silently omitted.
 * Only non-skipped steps accumulate into the completed steps overlay cards.
 *
 * step: "title_generated" | "mate_selected" | "model_selected"
 *
 * data for title_generated: { title: string }
 * data for mate_selected:   { mate_id, mate_name, mate_description, mate_category }
 * data for model_selected:  { model_name, model_id, provider_name, provider_icon, server_region }
 */
export interface PreprocessorStepResult {
  step: "title_generated" | "mate_selected" | "model_selected";
  skipped: boolean;
  skip_reason?: string | null;
  data?: Record<string, string | null | undefined>;
  chat_id?: string | null; // Chat ID for refreshing the active chat metadata on step arrival
}

/**
 * Processing phase for the centered AI status indicator in ChatHistory.
 * Tracks the current stage of the message processing pipeline to show
 * progressive status updates to the user.
 *
 * Lifecycle: sending → processing (with accumulated step cards) → typing → null (streaming started)
 *
 * - sending: Message being sent to server. No AI icon, only status text.
 * - processing: Backend is preprocessing. AI icon + spinner + current step text.
 *   `completedSteps` accumulates non-skipped step result cards above the spinner.
 *   `currentStep` is the i18n key for the step currently being processed.
 * - typing: Backend preprocessing done, AI is about to stream.
 *   `statusLines` contains mate name + powered-by info as separate lines.
 * - null: Streaming started or no active processing.
 */
export type ProcessingPhase =
  | { phase: "sending"; statusLines: string[] }
  | { phase: "compressing"; statusLines: string[] }
  | {
      phase: "processing";
      statusLines: string[];
      showIcon: boolean;
      completedSteps: PreprocessorStepResult[];
    }
  | {
      phase: "typing";
      statusLines: string[];
      showIcon: boolean;
      completedSteps: PreprocessorStepResult[];
    }
  | null;

/** Ephemeral playback observation; canonical assistant content stays complete. */
export interface VoiceHeardBoundary {
  assistant_message_id: string;
  completed_sequences: number[];
  active_sequence: number | null;
  active_offset_ms: number;
}

export interface Message {
  /** Transient call delivery context; never a persisted account/chat preference. */
  voice_call_id?: string;
  voice_turn_id?: string;
  voice_heard_boundary?: VoiceHeardBoundary;
  voice_mode?: boolean;
  auto_speak?: boolean;
  /** Separate submission, such as a wiki question, that retains the encrypted composer draft. */
  preserve_draft?: boolean;
  /** The person edited the chat's first message: nothing comes before this one, on purpose. Kept for a retry. */
  starts_chat_over?: boolean;
  /** Transient: marks a message sent by another chat (orchestration); sent on chat_message_added only. */
  orchestration_job_id?: string;
  message_id: string; // Unique message identifier (Format: {last_10_chars_of_chat_id}-{uuid_v4})
  chat_id: string; // Identifier of the chat this message belongs to
  hashed_user_id?: string; // Server-assigned author hash in authorized chat envelopes
  role: MessageRole; // 'user' for user messages, 'assistant' for AI/mate messages
  created_at: number; // Creation Unix timestamp of the message
  status: MessageStatus; // Status of the message sending process
  queue_revision?: number; // Server CAS revision while this user turn is queued
  queue_mode?: "follow_up" | "steer"; // Wait for completion or steer at the next safe point
  queue_dispatch_status?: "queued" | "processing" | "paused" | null; // Server receipt or local paused handoff
  queue_dispatch_mode?: "follow_up" | "steer" | null;
  queue_dispatch_task_id?: string | null;
  user_message_id?: string; // Optional: ID of the user message that this AI message is a response to
  current_chat_title?: string; // Optional: Current title of the chat when this message is sent (for AI context)
  client_message_id?: string; // Optional: Client-generated ID, used to match with server's message_id upon confirmation

  // Encrypted fields for zero-knowledge architecture (stored in IndexedDB for regular chats)
  // ARCHITECTURE: These fields are ONLY used for regular (encrypted) chats
  // Demo chats use cleartext fields (content, category) instead
  encrypted_content?: string; // Encrypted markdown content, encrypted using chat-specific key (optional for demo chats)
  encrypted_sender_name?: string; // Encrypted sender name, encrypted using chat-specific key
  encrypted_category?: string; // Encrypted category, encrypted using chat-specific key
  encrypted_model_name?: string; // Encrypted model name, encrypted using chat-specific key
  key_version?: number | null; // Which key_version of the chat key encrypted this message. Enables diagnosis of "wrong key version" decryption failures.

  // Cleartext/Decrypted fields
  // For regular chats: computed on-demand from encrypted_* fields, never stored
  // For demo chats: stored directly as cleartext (already decrypted server-side)
  content?: string; // Cleartext markdown content
  category?: string; // Cleartext category
  sender_name?: string; // Cleartext sender name (not used for demo chats)
  model_name?: string; // Cleartext model name

  // Truncation fields for performance optimization (only for user messages)
  is_truncated?: boolean; // Flag indicating if content is truncated for display
  truncated_content?: string; // Truncated markdown content for display
  full_content_length?: number; // Length of full content for reference

  // Thinking/Reasoning fields for thinking models (Gemini, Anthropic Claude, etc.)
  // Encrypted fields for zero-knowledge architecture (stored in IndexedDB)
  encrypted_thinking_content?: string; // Encrypted thinking markdown content
  encrypted_thinking_signature?: string; // Encrypted provider signature for verification

  // Decrypted fields (computed on-demand, never stored)
  thinking_content?: string; // Decrypted thinking markdown (computed from encrypted_thinking_content)
  thinking_signature?: string; // Decrypted signature (computed from encrypted_thinking_signature)

  // Metadata (not encrypted - for UI rendering and cost tracking)
  has_thinking?: boolean; // Quick check if message has thinking content
  thinking_token_count?: number; // Token count for thinking (for cost tracking)
  example_response_credits?: number; // Static public example-chat response cost, including AI ask and app skills

  // PII (Personally Identifiable Information) anonymization fields
  // Used to store placeholder-to-original-value mappings for client-side restoration
  // Server only sees placeholders (e.g., [EMAIL_1_com]), client restores originals for display
  encrypted_pii_mappings?: string; // Encrypted JSON of PII mappings: { "[EMAIL_1_com]": { original: "user@example.com", type: "EMAIL" }, ... }
  pii_mappings?: PIIMapping[]; // Decrypted PII mappings (computed on-demand, never stored)

  // Highlights — transient field populated from the separate `message_highlights`
  // IndexedDB store. NEVER serialised onto the message row itself; highlights live
  // in their own per-row E2EE collection to avoid concurrent-edit races in shared
  // chats. See MessageHighlight above.
  highlights?: MessageHighlight[];
}

export interface ChatUsageEntry {
  id: string;
  type?: string | null;
  source?: string | null;
  app_id?: string | null;
  skill_id?: string | null;
  model_used?: string | null;
  credits?: number | null;
  input_tokens?: number | null;
  output_tokens?: number | null;
  llm_usage_breakdown?: LlmUsageBreakdown | null;
  user_input_tokens?: number | null;
  system_prompt_tokens?: number | null;
  credits_system_prompt?: number | null;
  credits_history?: number | null;
  credits_response?: number | null;
  server_provider?: string | null;
  server_region?: string | null;
  chat_id?: string | null;
  message_id?: string | null;
  created_at: number | string;
  updated_at?: number | string | null;
  tool_inference_iterations?: number | null;
  code_run_filenames?: string[] | null;
  code_run_duration_seconds?: number | null;
}

/** Charged LLM receipt values are snapshots. Never recompute them from today's catalog. */
export interface LlmUsageBreakdown {
  schema_version: 1;
  input_tokens: number;
  uncached_input_tokens: number;
  cache_read_input_tokens: number | null;
  cache_creation_input_tokens: number | null;
  output_tokens: number;
  usage_source: string;
  entries: LlmUsageBreakdownEntry[];
  raw_credits: string;
  rounding_adjustment: string;
  credits_charged: number;
  settlement_state?: 'pending' | 'settled';
  requested_credits?: number;
}

export interface LlmUsageBreakdownEntry {
  model_id: string;
  /** A separately billed automatic long-chat summary; absent on ordinary replies. */
  purpose?: 'summary' | null;
  inference_host: string | null;
  pricing_version: string;
  context_band?: 'standard' | 'over_100k' | 'over_272k' | null;
  write_billing?: 'included_in_input' | 'separate';
  billing_mode?: 'cache_aware' | 'ordinary_input' | null;
  billed_input_tokens?: number | null;
  input_tokens: number;
  uncached_input_tokens: number;
  cache_read_input_tokens: number | null;
  cache_creation_input_tokens: number | null;
  cache_creation_5m_input_tokens: number | null;
  cache_creation_1h_input_tokens: number | null;
  output_tokens: number;
  rates: Record<'input' | 'cache_read' | 'cache_write' | 'cache_write_1h' | 'output', string | null>;
  category_credits: Record<'input' | 'cache_read' | 'cache_write' | 'cache_write_1h' | 'output', string>;
  raw_credits: string;
}

export interface ChatCompressionCheckpoint {
  id: string;
  chat_id: string;
  encrypted_summary?: string;
  summary?: string;
  compressed_up_to_timestamp: number;
  compressed_up_to_message_id?: string;
  covered_message_ids?: string[] | null;
  compressed_message_count: number;
  summary_token_estimate?: number;
  key_version?: number | null;
  created_at: number;
  updated_at?: number;
}

/**
 * A single message annotation — yellow highlight on a text range or a whole embed,
 * optionally carrying a comment. Stored as its own row in the `message_highlights`
 * Directus collection (E2EE: the payload — offsets/embed_id/comment — is encrypted
 * client-side with the chat key; the server only sees routing + auth metadata).
 *
 * Per-row storage (vs. one blob on the message) is what makes concurrent edits in
 * shared chats safe: each user INSERTs a distinct uuid-keyed row; no client ever
 * decrypts-then-re-encrypts a shared list.
 *
 * Anchoring:
 *   - kind='text'  → character offsets on the decrypted raw markdown source of the
 *     message. Stable across re-render because embeds live in the source as short
 *     `[embed:xyz]` tokens.
 *   - kind='embed' → references the embed by id; renders as a yellow ring on the
 *     preview card.
 */
/**
 * Text-quote anchor for a text highlight — the W3C Web Annotation pattern,
 * same as Hypothesis.is / Readwise / Kindle Web. Robust against DOM offset
 * drift caused by re-renders, responsive reflow, and streaming content:
 * instead of "characters 47..63 in the rendered text", we store "the string
 * 'lazy dog' that sits between context 'the ' and ' near'". At render time
 * we find that text in the current DOM. Same approach every serious
 * annotation system uses, precisely because offsets are fragile.
 */
export interface HighlightAnchor {
  /** The selected passage verbatim. Trimmed of leading/trailing whitespace. */
  exact: string;
  /** Up to ~20 chars immediately before `exact` in the rendered text. Used
   *  to disambiguate when `exact` appears more than once in the message. */
  prefix: string;
  /** Up to ~20 chars immediately after `exact` in the rendered text. */
  suffix: string;
}

export type MessageHighlight =
  | {
      id: string; // uuid, generated client-side
      kind: "text";
      chat_id: string;
      message_id: string;
      /** Text-quote anchor — primary source of truth for render-time lookup. */
      anchor: HighlightAnchor;
      /** Offsets into the rendered text of the message at create time. Kept
       *  only as an in-memory hint to speed up the first render — NEVER the
       *  persistence source of truth. May be stale after reflow/streaming;
       *  the overlay always falls back to text-anchor search. */
      start?: number;
      end?: number;
      author_user_id: string;
      author_display_name?: string; // denormalised for offline render
      comment?: string; // ≤500 chars, trimmed; undefined = no comment
      created_at: number;
      updated_at?: number;
      key_version?: number | null;
    }
  | {
      id: string;
      kind: "embed";
      chat_id: string;
      message_id: string;
      embed_id: string;
      author_user_id: string;
      author_display_name?: string;
      comment?: string;
      created_at: number;
      updated_at?: number;
      key_version?: number | null;
    };

/**
 * The encrypted-payload shape that lives inside `encrypted_payload` for one
 * highlight row. Only the semantic fields — everything the server must not see.
 *
 * Mirrors MessageHighlight but is a flat DTO (no kind-level field splits)
 * so it stays stable across type refactors. `anchor` is the primary
 * persistence format for text highlights.
 */
export interface MessageHighlightPayload {
  kind: "text" | "embed";
  // text kind
  anchor?: HighlightAnchor;
  // embed kind
  embed_id?: string;
  // annotation
  comment?: string;
  author_display_name?: string;
  created_at: number;
  updated_at?: number;
}

export interface CodeRunOutput {
  id: string;
  chat_id: string;
  embed_id: string;
  author_user_id?: string;
  output: string;
  status?: string;
  files?: string[];
  events?: Array<{ kind: string; text: string; timestamp: number }>;
  artifacts?: CodeRunArtifact[];
  skipped_artifacts?: CodeRunSkippedArtifact[];
  saved_at: number;
  created_at: number;
  updated_at?: number;
  key_version?: number | null;
}

export interface CodeRunArtifactVersion {
  path: string;
  normalized_path: string;
  mime_type?: string;
  kind?: string;
  size_bytes?: number;
  status?: string;
  asset_id?: string;
  variant?: string;
  download_url?: string;
  download_expires_at?: number;
  captured_at?: number;
  native_render_payload?: CodeRunNativeRenderPayload;
}

export interface CodeRunNativeRenderPayload {
  app_id: string;
  frontend_type: string;
  content: Record<string, unknown>;
}

export interface CodeRunArtifact extends CodeRunArtifactVersion {
  versions?: CodeRunArtifactVersion[];
}

export interface CodeRunSkippedArtifact {
  path: string;
  reason: string;
}

export interface CodeRunOutputPayload {
  output: string;
  status?: string;
  files?: string[];
  events?: Array<{ kind: string; text: string; timestamp: number }>;
  artifacts?: CodeRunArtifact[];
  skipped_artifacts?: CodeRunSkippedArtifact[];
  saved_at: number;
  created_at: number;
  updated_at?: number;
}

export interface UpsertCodeRunOutputPayload {
  chat_id: string;
  embed_id: string;
  id?: string;
  key_version?: number | null;
  encrypted_payload: string;
  inference_payload?: CodeRunOutputPayload;
  created_at: number;
  updated_at: number;
}

export interface RequestCodeRunOutputPayload {
  chat_id: string;
  embed_id: string;
}

export interface CodeRunOutputSyncedPayload {
  chat_id: string;
  embed_id: string;
  id: string;
  author_user_id: string;
  key_version?: number | null;
  encrypted_payload: string;
  created_at: number;
  updated_at: number;
}

export interface NotebookCellRunOutput {
  cell_index: number;
  execution_count?: number | null;
  outputs: unknown[];
}

export interface NotebookRunOutput {
  id: string;
  chat_id: string;
  notebook_embed_id: string;
  author_user_id?: string;
  source_version?: string | null;
  status?: string;
  selected_cell_indices?: number[];
  cell_outputs: NotebookCellRunOutput[];
  error?: string;
  saved_at: number;
  created_at: number;
  updated_at?: number;
  key_version?: number | null;
}

export interface NotebookRunOutputPayload {
  source_version?: string | null;
  status?: string;
  selected_cell_indices?: number[];
  cell_outputs: NotebookCellRunOutput[];
  error?: string;
  saved_at: number;
  created_at: number;
  updated_at?: number;
}

export interface UpsertNotebookRunOutputPayload {
  chat_id: string;
  notebook_embed_id: string;
  id?: string;
  source_version?: string | null;
  key_version?: number | null;
  encrypted_payload: string;
  created_at: number;
  updated_at: number;
}

export interface RequestNotebookRunOutputPayload {
  chat_id: string;
  notebook_embed_id: string;
}

export interface NotebookRunOutputSyncedPayload {
  chat_id: string;
  notebook_embed_id: string;
  id: string;
  author_user_id: string;
  source_version?: string | null;
  key_version?: number | null;
  encrypted_payload: string;
  created_at: number;
  updated_at: number;
}

/**
 * A single PII mapping entry for restoration
 */
export interface PIIMapping {
  /** The placeholder text (e.g., "[EMAIL_1_com]") */
  placeholder: string;
  /** The original PII value (e.g., "user@example.com") */
  original: string;
  /** The type of PII for styling purposes */
  type: string;
}

// Represents the state of a full chat on the client, aligned with chat_sync_architecture.md
export interface Chat {
  chat_id: string; // Unique identifier for the chat
  user_id?: string; // Optional: User identifier associated with the chat on the client side (owner/creator)
  team_id?: string | null; // Local context marker; null/undefined means Personal
  chat_visibility?: 'team' | 'direct' | null;
  participant_user_hashes?: string[] | null; // Exact two-person scope for direct Team chats
  team_chat_pending_commit?: boolean; // Client-only fence until first Team message ACK or authoritative sync
  team_draft_pending_sync?: "update" | "delete"; // Client-only private draft intent awaiting first Team chat commit
  title?: string; // Plaintext title (ONLY for demo chats - not encrypted)
  encrypted_title: string | null; // Encrypted title (ONLY used for storage/transmission, NEVER for display)

  encrypted_draft_md?: string | null; // User's encrypted draft content (markdown) for this chat
  encrypted_draft_preview?: string | null; // User's encrypted draft preview (truncated text for chat list display)
  draft_v?: number; // Version of the user's draft for this chat
  cleared_draft_v?: number; // Local-only fence preventing stale sync snapshots from restoring a cleared draft
  ideabucket?: boolean | null; // Sparse marker for IdeaBucket-origin drafts/chats.
  ideabucket_processing_window_id?: string | null; // Non-private IdeaBucket bucket/window id for UI provenance.
  ideabucket_triggered_at?: number | null; // Unix timestamp when IdeaBucket sent this chat, if already processed.

  messages_v: number; // Client's current version for messages for this chat
  message_window_has_more_before?: boolean; // Latest sync loaded a bounded window; older ciphertext remains available by cursor.
  message_window_start_cursor?: { created_at: number; message_id: string } | null;
  embed_window_has_more_before?: boolean; // Earlier encrypted embeds can be requested by cursor.
  embed_window_start_cursor?: { created_at: number; id: string } | null;
  title_v: number; // Client's current version for title for this chat
  metadata_v?: number; // Server-authoritative version for encrypted title + summary; legacy chats fall back to title_v

  last_edited_overall_timestamp: number; // Unix timestamp of the most recent message sent to this chat (for sorting). Only messages update this timestamp, not drafts.
  unread_count: number; // Number of unread messages in this chat for the current user

  // Scroll position tracking
  last_visible_message_id?: string | null; // Message ID of the last message visible in viewport

  created_at: number; // Unix timestamp of chat record creation (local or initial sync)
  updated_at: number; // Unix timestamp of last local update to the chat record

  // Processing state flag for new chats
  processing_metadata?: boolean; // DEPRECATED: Kept for backwards compatibility. Use waiting_for_metadata instead.
  waiting_for_metadata?: boolean; // True when waiting for metadata (title, icon, category) from server after sending first message. Chat should still be visible in sidebar.

  // New encrypted fields for zero-knowledge architecture from message processing
  encrypted_chat_summary?: string | null; // Encrypted chat summary (max 20 words) generated during post-processing
  encrypted_share_cta_text?: string | null; // Encrypted short call-to-open line for shared chat previews and OG images
  encrypted_chat_tags?: string | null; // Encrypted array of max 10 tags for categorizing the chat
  encrypted_follow_up_request_suggestions?: string | null; // Encrypted array of 6 follow-up request suggestions
  encrypted_suggested_followup_message?: string | null; // Encrypted, turn-identified composer ghost suggestion
  encrypted_top_recommended_apps_for_chat?: string | null; // Encrypted array of up to 5 recommended app IDs for this chat, generated during post-processing
  encrypted_recommendations?: string | null; // Chat-key encrypted ChatRecommendationsState JSON (types/recommendations.ts)
  encrypted_chat_key?: string | null; // Chat-specific encryption key, encrypted with user's master key for device sync
  anonymous_encrypted_chat_key?: string | null; // Local-only anonymous wrapper for pre-signup chat keys
  candidate_encrypted_keys?: string[] | null; // Fallback encrypted_chat_key blobs rejected by injectKey (multi-tab race survivors). Tried in order when primary decryption fails.
  key_version?: number | null; // Monotonic version counter — incremented on key rotation. Used to match messages to the key that encrypted them.
  key_fingerprint?: string | null; // FNV-1a fingerprint of the raw chat key (not cryptographic). Stored server-side for decryption failure diagnosis.
  encrypted_icon?: string | null; // Encrypted icon name from Lucide library, generated during pre-processing
  encrypted_category?: string | null; // Encrypted category name, generated during pre-processing
  encrypted_shared_short_url?: string | null; // Encrypted full /s/<token>#<shortKey> URL for reopening owner share UI
  encrypted_focus_phase_state?: string | null; // Encrypted current phase runs and history receipts
  encrypted_active_focus_id?: string | null; // Encrypted active focus mode ID (e.g., "jobs-career_insights"), set when a focus mode is activated for this chat
  encrypted_auto_speak_response?: string | null; // Encrypted chat-scoped assistant-response speech preference

  // Cleartext fields for demo chats (already decrypted server-side, never encrypted client-side)
  // ARCHITECTURE: Demo chats use these cleartext fields instead of encrypted_* versions
  chat_summary?: string | null; // Cleartext summary for demo chats
  follow_up_request_suggestions?: string | null; // Cleartext JSON array of follow-up suggestions for demo chats
  icon?: string | null; // Cleartext icon name for demo chats
  category?: string | null; // Cleartext category for demo chats
  demo_chat_category?: string | null; // Target audience: "for_everyone" or "for_developers" (set by admin during approval)
  active_focus_id?: string | null; // Cleartext active focus mode for public demo/example chats only
  public_speech?: Record<string, Array<{
    segment_id: string;
    sequence: number;
    public_url: string;
    sha256: string;
    duration_seconds: number;
    waveform?: number[];
  }>>; // Reviewed immutable public S3 fixtures for example assistant messages only

  // Local UI metadata derived from image-search embeds. Stored only in IndexedDB so
  // resume/recent chat cards can render decorative thumbnails without re-parsing messages.
  resume_card_image_bubbles?: ResumeCardImageBubble[] | null;

  // Sharing fields
  is_shared?: boolean; // Whether this chat has been shared (share link generated). Set on client when share link is created, then synced to server.
  is_private?: boolean; // Whether this chat is private (not shared). Defaults to false (shareable) to enable offline sharing.
  share_pii?: boolean; // Whether public shared-chat responses may include encrypted PII mappings. Defaults to false.
  share_highlights?: boolean; // Whether public shared-chat responses may include encrypted highlight/comment rows. Defaults to true.
  is_shared_by_others?: boolean; // Whether this chat was shared with the current user by someone else (user doesn't own this chat). Used for UI grouping.
  shared_message_window_has_more_before?: boolean; // Shared-chat import loaded a bounded window and can fetch older pages from the public share endpoint.
  shared_message_window_next_before_timestamp?: number | null; // Cursor for the next older shared-chat message window.
  shared_message_window_next_before_message_id?: string | null; // Message-id tie breaker for older shared-chat windows with duplicate timestamps.
  shared_auxiliary_windows?: Partial<Record<"message_highlights" | "code_run_outputs" | "notebook_run_outputs", {
    has_more_before: boolean;
    start_cursor: { timestamp: number; id: string } | null;
    oversized_id: string | null;
  }>>; // Explicit public-share ciphertext continuation; loaded only on request.

  // Incognito mode field
  is_incognito?: boolean; // True if this chat was created in incognito mode (not synced, not stored in Directus, cleared on tab close)
  is_anonymous?: boolean; // True for logged-out anonymous free-usage chats stored only in this browser session

  // Demo duplication tracking
  source_demo_id?: string | null; // ID of the source demo chat if this chat was created by duplicating a demo

  // Pin functionality
  pinned?: boolean; // Whether this chat is pinned. Pinned chats appear at the top of the chat list and are prioritized in sync.

  // Hidden chat fields (UI only, not persisted in this format)
  is_hidden?: boolean; // True if this chat is hidden (unlocked with password)
  is_hidden_candidate?: boolean; // True if this chat is a candidate for being hidden (decryption failed)

  // Temporary messages field for sync/storage processing
  messages?: Message[];

  // Optional group key for manual UI grouping (e.g., 'intro', 'examples', 'legal')
  group_key?: string;

  // Metadata-only chats (positions 101–1000) — synced without messages for search coverage.
  // Messages load on-demand when the user opens the chat. Search matches against
  // title, summary, and tags only (no message content search until opened).
  is_metadata_only?: boolean;

  // Sub-chat fields
  parent_id?: string | null; // ID of the parent chat
  /** Chat that spawned this chat (chat orchestration); server-synced. */
  creator_chat_id?: string | null;
  is_sub_chat?: boolean; // True if this is a sub-chat
  sub_chat_settings?: { wait_for_completion: boolean; report_trigger: "each" | "all" } | null; // Settings for sub-chat orchestration
  budget_limit?: number | null; // Optional credit budget limit for this sub-chat subtree
  budget_spent?: number; // Accumulated credits consumed across the sub-chat tree
}

export interface ResumeCardImageBubble {
  imageUrl: string;
  title?: string;
}

export interface ChatComponentVersions {
  messages_v: number;
  title_v: number;
  metadata_v?: number;
  draft_v?: number;
}

// Interface for decrypted chat data (computed on-demand, never stored)
export interface DecryptedChatData {
  icon?: string; // Decrypted icon name
  category?: string; // Decrypted category name
}

// Separate interface for new_chat_request_suggestions
// According to message_processing.md, new_chat_request_suggestions should be stored separately
// (50 most recent suggestions stored in IndexedDB under separate key, not per chat)
export interface NewChatSuggestion {
  id: string; // Unique suggestion ID
  encrypted_suggestion: string; // Encrypted suggestion text (encrypted with master key)
  chat_id: string; // Associated chat ID for deletion when chat is deleted
  created_at: number; // Unix timestamp
  is_hidden?: boolean; // Whether this suggestion should be hidden (when associated chat is hidden)
}

export interface ChatListItem {
  chat_id: string;
  title: string | null;
  unread_count: number;
  last_edited_overall_timestamp: number;
}

export interface OfflineChange {
  change_id: string;
  // Positive safe integer assigned atomically when this row enters the queue.
  // Older queued rows may not have an insertion order.
  queue_order?: number;
  queue_token?: string;
  chat_id: string;
  team_id?: string | null;
  type: "title" | "draft" | "delete_draft";
  value: string | TiptapJSON | null;
  encrypted_draft_preview?: string | null;
  version_before_edit: number;
}

// --- Client to Server Payloads ---
export interface InitialSyncRequestPayload {
  // REQUIRED: Explicit list of chat IDs client has (sorted)
  chat_ids: string[];
  // REQUIRED: Number of chats client has (for validation)
  chat_count: number;
  // REQUIRED: Version information for each chat
  chat_versions: Record<string, ChatComponentVersions>;
  // Optional: Last sync timestamp for incremental updates
  last_sync_timestamp?: number;
  // Optional: Pending messages that need confirmation
  pending_message_ids?: Record<string, string[]>;
  // Optional: Chat ID to prioritize for immediate viewing
  immediate_view_chat_id?: string;
}

export interface UpdateTitlePayload {
  chat_id: string;
  encrypted_title: string;
}

export interface UpdateDraftPayload {
  chat_id: string;
  team_id?: string;
  encrypted_draft_md: string | null;
  encrypted_draft_preview?: string | null;
  draft_v?: number;
}

export interface SyncOfflineChangesPayload {
  changes: OfflineChange[];
  batch_id?: string;
}

export interface RequestChatContentBatchPayload {
  chat_ids: string[];
}

export interface DeleteChatPayload {
  chatId: string;
}

export interface DeleteMessagePayload {
  chatId: string;
  messageId: string;
  embedIdsToDelete?: string[]; // Embed IDs the client determined should be deleted (not shared with other chats)
}

export interface DeleteDraftPayload {
  chatId: string;
  team_id?: string;
}

export interface SendChatMessagePayload {
  chat_id: string;
  message: Message;
  encrypted_chat_key?: string | null; // Encrypted chat key for server storage (device sync)
}

// Request cache status payload - no fields needed, just the type
export type RequestCacheStatusPayload = Record<string, never>;

export interface SetActiveChatPayload {
  chat_id: string | null;
  team_id?: string;
}

export interface CancelAITaskPayload {
  task_id: string;
  chat_id?: string; // Optional: When provided, allows server to clear active task marker immediately
}

export interface StoreEmbedPayload {
  embed_id: string;
  app_id?: string; // Public catalog projection for saved-embed discovery
  skill_id?: string;
  chat_id?: string; // Transient authorization context; stripped by the server
  team_id?: string | null; // Transient Team context; stripped by the server
  encrypted_type: string; // CLIENT-ENCRYPTED type (server cannot decrypt)
  encrypted_content: string; // CLIENT-ENCRYPTED TOON string (server cannot decrypt)
  encrypted_text_preview?: string; // CLIENT-ENCRYPTED text preview (server cannot decrypt)
  status: string; // "finished" | "error"
  hashed_chat_id: string; // SHA256 hash of chat_id (privacy protection)
  hashed_message_id: string; // SHA256 hash of message_id (privacy protection)
  hashed_task_id?: string; // Optional, SHA256 hash of task_id
  hashed_user_id: string; // SHA256 hash of user_id
  encryption_key_embed?: string; // DEPRECATED: Embed keys are now stored in embed_keys collection via store_embed_keys event
  embed_ids?: string[]; // For composite embeds
  parent_embed_id?: string;
  version_number?: number;
  encrypted_diff?: string; // CLIENT-ENCRYPTED diff for versioned embeds
  file_path?: string;
  content_hash?: string;
  text_length_chars?: number; // Character count for text-based embeds (LLM compression decision)
  is_private?: boolean;
  is_shared?: boolean;
  shared_with_users?: string[];
  created_at: number; // Unix timestamp in SECONDS (snake_case for Directus)
  updated_at: number; // Unix timestamp in SECONDS (snake_case for Directus)
}
// --- End Client to Server Payloads ---

// --- AI Task and Stream related event payloads (Server to Client) ---
export interface AITaskInitiatedPayload {
  independent_reply?: boolean;
  chat_id: string;
  user_message_id: string;
  ai_task_id: string;
  status: "processing_started";
}

export interface AIMessageUpdatePayload {
  independent_reply?: boolean;
  type: "ai_message_chunk";
  task_id: string;
  chat_id: string;
  message_id: string;
  user_message_id: string;
  created_at?: number;
  full_content_so_far: string;
  sequence: number;
  is_final_chunk: boolean;
  awaiting_async_skill_continuation?: boolean;
  model_name?: string | null;
  interrupted_by_soft_limit?: boolean;
  interrupted_by_revocation?: boolean;
  rejection_reason?: string | null; // e.g., "insufficient_credits" - indicates this is a system error, not an AI response
  recovery_job_id?: string | null;
  recovery_protocol_version?: number | null;
  recovery_turn_id?: string | null;
  suggested_followup_message?: string | null;
}

export interface AITypingStartedPayload {
  chat_id: string;
  message_id: string;
  user_message_id: string;
  category: string;
  model_name?: string | null; // Added to include the name of the AI model
  provider_name?: string | null; // Added to include the name of the AI provider
  server_region?: string | null; // Server region for UI display (e.g., "EU", "US", "APAC")
  title?: string | null; // Added to include the chat title
  icon_names?: string[]; // Added to include the icon names from AI preprocessing
  encrypted_chat_key?: string; // Server-provided canonical chat key wrapper for secondary devices
  // DUAL-PHASE: task_id for tracking
  task_id?: string;
  // CRITICAL: When true, this is a continuation task after app settings/memories confirmation
  // The user message was already persisted before the pause, so skip re-persistence to avoid duplicates
  is_continuation?: boolean;
}

export interface AIMessageReadyPayload {
  chat_id: string;
  message_id: string;
  user_message_id: string;
}

export interface AITaskCancelRequestedPayload {
  task_id: string;
  status: "revocation_sent" | "already_completed" | "not_found" | "error";
  message?: string;
}

export interface AIBackgroundResponseCompletedPayload {
  independent_reply?: boolean;
  chat_id: string;
  message_id: string; // AI's message ID
  user_message_id: string;
  created_at?: number;
  task_id: string;
  full_content: string;
  awaiting_async_skill_continuation?: boolean;
  model_name?: string | null;
  category?: string | null; // Mate category for proper display (icon, color)
  interrupted_by_soft_limit?: boolean;
  interrupted_by_revocation?: boolean;
  rejection_reason?: string | null; // e.g., "insufficient_credits" - indicates this is a system error, not an AI response
  recovery_job_id?: string | null;
  recovery_protocol_version?: number | null;
  recovery_turn_id?: string | null;
}

// --- Thinking/Reasoning Payloads (Server to Client) ---
// For thinking models like Google Gemini, Anthropic Claude, etc.
export interface AIThinkingChunkPayload {
  type: "thinking_chunk";
  task_id: string;
  chat_id: string;
  user_id_uuid: string;
  user_id_hash: string;
  message_id: string; // Same as task_id
  content: string; // The thinking chunk content
}

export interface AIThinkingCompletePayload {
  type: "thinking_complete";
  task_id: string;
  chat_id: string;
  user_id_uuid: string;
  user_id_hash: string;
  message_id: string; // Same as task_id
  signature?: string | null; // Provider signature for verification (Anthropic/Gemini)
  total_tokens?: number | null; // Token count for cost tracking
}
// --- End Thinking/Reasoning Payloads ---

export interface EmbedUpdatePayload {
  type: string; // "embed_update"
  event_for_client: string; // "embed_update"
  embed_id: string; // Embed ID that was updated
  chat_id: string; // Chat ID where embed belongs
  message_id: string; // Message ID that references the embed
  user_id_uuid: string;
  user_id_hash: string;
  status: string; // "finished" or "error"
  child_embed_ids?: string[]; // Child embed IDs (for composite embeds)
}

export interface SendEmbedDataPayload {
  type: string; // "send_embed_data"
  event_for_client: string; // "send_embed_data"
  payload: {
    embed_id: string;
    type: string; // PLAINTEXT embed type (client will encrypt before storage)
    content: string; // PLAINTEXT TOON-encoded string (client will encrypt before storage)
    status: string; // "processing" | "finished" | "error" | "cancelled" — see embedStateMachine.ts
    chat_id: string; // PLAINTEXT chat_id (client will hash before sending to server)
    message_id: string; // PLAINTEXT message_id (client will hash before sending to server)
    user_id: string;
    is_private?: boolean; // Whether embed is private (not shared)
    is_shared?: boolean; // Whether embed has been shared (share link generated)
    createdAt: number; // Unix timestamp
    updatedAt: number; // Unix timestamp
    text_preview?: string; // PLAINTEXT text preview (client will encrypt)
    task_id?: string; // PLAINTEXT task ID (client will hash)
    embed_ids?: string[]; // For composite embeds (app_skill_use)
    parent_embed_id?: string; // For versioned embeds
    version_number?: number; // For versioned embeds
    file_path?: string; // For code/file embeds
    content_hash?: string; // SHA256 hash for deduplication
    text_length_chars?: number; // Character count for text-based embeds (LLM compression decision)
    encryption_mode?: string; // "client" | "vault" — controls how embed is encrypted/stored
    vault_key_id?: string; // Key ID for server-managed (Vault) encryption
    // Routing metadata — included by server for child embeds so frontend doesn't
    // need to decode TOON to determine which renderer to use.
    app_id?: string; // Parent app ID (e.g. "images")
    skill_id?: string; // Child type as skill_id (e.g. "image_result") — NOT the parent's skill
    owner_pii_mappings?: PIIMapping[]; // Owner-only sidecar mappings; stored as encrypted embed_pii:{embed_id}, never synced in embed content
    version_history_rows?: Array<{
      embed_id: string;
      version_number: number;
      snapshot?: string;
      patch?: string;
      created_at?: number;
    }>;
  };
}

export interface StoreEmbedDiffPayload {
  embed_id: string;
  version_number: number;
  encrypted_snapshot?: string | null;
  encrypted_patch?: string | null;
  hashed_user_id: string;
  created_at: number;
}
// --- End AI Task and Stream related event payloads ---

// --- Chat Update Payloads (Server to Client) ---
export interface ChatTitleUpdatedPayload {
  event: string;
  chat_id: string;
  data: { encrypted_title: string };
  versions: { title_v: number; metadata_v?: number };
}

export interface ChatDraftUpdatedPayload {
  event: string;
  chat_id: string;
  team_id?: string | null;
  data: {
    encrypted_draft_md: string | null;
    encrypted_draft_preview?: string | null;
    ideabucket?: boolean;
    ideabucket_processing_window_id?: string | null;
  };
  versions: { draft_v: number };
  last_edited_overall_timestamp: number;
}

export interface ChatMessageReceivedPayload {
  event: string;
  chat_id: string;
  message: Message;
  versions: { messages_v: number };
  last_edited_overall_timestamp: number;
}

export interface ChatMessageConfirmedPayload {
  chat_id: string;
  message_id: string;
  temp_id?: string;
  new_messages_v: number;
  new_last_edited_overall_timestamp: number;
}

export interface TeamChatMessageCreatedPayload {
  team_id: string;
  chat_id: string;
  chat_visibility?: 'team' | 'direct';
  participant_user_hashes?: string[];
  message_id: string;
  role: MessageRole;
  hashed_user_id: string;
  encrypted_content: string;
  /** Sender's placeholder mappings, chat-key ciphertext (absent from older senders). */
  encrypted_pii_mappings?: string | null;
  encrypted_sender_name?: string;
  created_at?: number;
  encrypted_chat_key?: string;
}

export interface TeamAIProcessingPayload {
  team_id: string;
  chat_id: string;
  message_id: string;
  ai_task_id: string;
  status: string;
}

export interface TeamAIResponseCompletedPayload {
  team_id: string;
  chat_id: string;
  message_id: string;
  role: MessageRole;
  encrypted_content: string;
  encrypted_sender_name?: string;
  encrypted_category?: string;
  encrypted_model_name?: string;
  encrypted_thinking_content?: string;
  encrypted_thinking_signature?: string;
  has_thinking?: boolean;
  thinking_token_count?: number;
  created_at?: number;
  status?: MessageStatus;
  user_message_id?: string;
}

export interface ChatDeletedPayload {
  chat_id: string;
  tombstone: boolean;
  /** Server-owned authority; generic delete_chat requests cannot supply this. */
  empty_call_cleanup?: {
    cleanup_attempt_id: string;
    call_id: string | null;
    expected_messages_v: number;
    lifecycle_message_ids: string[];
  };
}

export interface MessageDeletedPayload {
  chat_id: string;
  message_id: string;
  embed_ids_to_delete?: string[]; // Embed IDs to delete from IndexedDB on other devices (broadcast from server)
}

// --- Message Highlights Payloads (per-row E2EE, chat-wide visibility in shared chats) ---

/**
 * Client → server: add a new highlight row. Server INSERTs into message_highlights
 * and broadcasts `MessageHighlightAddedPayload` to every connected client with access
 * to this chat.
 */
export interface AddMessageHighlightPayload {
  chat_id: string;
  message_id: string;
  id: string; // client-generated uuid
  author_user_id: string;
  key_version?: number | null;
  encrypted_payload: string; // E2EE JSON of MessageHighlightPayload
  created_at: number;
}

/**
 * Client → server: update a highlight (typically its comment). Server enforces
 * author_user_id == sender_user_id before UPDATE.
 */
export interface UpdateMessageHighlightPayload {
  chat_id: string;
  message_id: string;
  id: string;
  encrypted_payload: string;
  updated_at: number;
}

/**
 * Client → server: delete a highlight. Author-only. Server DELETEs the row and
 * broadcasts removal.
 */
export interface RemoveMessageHighlightPayload {
  chat_id: string;
  message_id: string;
  id: string;
}

/** Server → client broadcast of an added highlight. */
export interface MessageHighlightAddedPayload {
  chat_id: string;
  message_id: string;
  id: string;
  author_user_id: string;
  key_version?: number | null;
  encrypted_payload: string;
  created_at: number;
}

/** Server → client broadcast of an updated highlight. */
export interface MessageHighlightUpdatedPayload {
  chat_id: string;
  message_id: string;
  id: string;
  encrypted_payload: string;
  updated_at: number;
}

/** Server → client broadcast of a removed highlight. */
export interface MessageHighlightRemovedPayload {
  chat_id: string;
  message_id: string;
  id: string;
}
// --- End Chat Update Payloads ---

// --- Core Sync Payloads (Server to Client) ---
export interface InitialSyncResponsePayload {
  chat_ids_to_delete: string[];
  chats_to_add_or_update: Array<{
    chat_id: string;
    versions: ChatComponentVersions;
    last_edited_overall_timestamp: number;
    type: "new_chat" | "updated_chat";
    created_at: number;
    updated_at: number;
    encrypted_title?: string;
    encrypted_chat_summary?: string | null;
    encrypted_suggested_followup_message?: string | null;
    encrypted_draft_md?: string | null;
    encrypted_draft_preview?: string | null;
    encrypted_chat_key?: string | null; // Encrypted chat-specific key for decryption
    encrypted_icon?: string | null; // Encrypted icon name from Lucide library
    encrypted_category?: string | null; // Encrypted category name
    encrypted_recommendations?: string | null; // Chat-key encrypted ChatRecommendationsState JSON
    encrypted_auto_speak_response?: string | null;
    encrypted_focus_phase_state?: string | null;
    encrypted_shared_short_url?: string | null;
    unread_count?: number;
    messages?: Message[];
    is_shared?: boolean; // Whether this chat has been shared (share link generated)
    is_private?: boolean; // Whether this chat is private (not shared)
    share_pii?: boolean;
    share_highlights?: boolean;
    ideabucket?: boolean | null;
    ideabucket_processing_window_id?: string | null;
    ideabucket_triggered_at?: number | null;
    user_id?: string; // Owner/creator of the chat
  }>;
  server_chat_order: string[];
  server_timestamp: number;
}

/**
 * Embed data received from sync (client-encrypted format from Directus)
 */
export interface SyncEmbed {
  embed_id: string;
  encrypted_content: string; // Client-encrypted TOON content
  encrypted_type?: string; // Client-encrypted embed type
  embed_type?: string; // Alternative field name for type
  status?: string;
  hashed_chat_id?: string;
  hashed_message_id?: string;
  hashed_user_id?: string;
  // Additional optional properties for full embed sync support
  embed_ids?: string[]; // For composite embeds (app_skill_use)
  parent_embed_id?: string; // For versioned embeds
  root_embed_id?: string; // Indexed graph root; a different ID means this row is linked, not a root
  version_number?: number; // For versioned embeds
  encrypted_diff?: string; // CLIENT-ENCRYPTED diff for versioned embeds
  file_path?: string; // For code/file embeds
  content_hash?: string;
  text_length_chars?: number; // Character count for text-based embeds
  is_private?: boolean;
  is_shared?: boolean;
  createdAt?: number; // Alternative field name for created_at
  created_at?: number; // Server-provided timestamp
  updatedAt?: number; // Alternative field name for updated_at
  updated_at?: number; // Server-provided timestamp
}

export interface SyncCodeRunOutput {
  chat_id: string;
  embed_id: string;
  id: string;
  author_user_id: string;
  key_version?: number | null;
  encrypted_payload: string;
  created_at: number;
  updated_at: number;
}

export interface SyncNotebookRunOutput {
  chat_id: string;
  notebook_embed_id: string;
  id: string;
  author_user_id: string;
  source_version?: string | null;
  key_version?: number | null;
  encrypted_payload: string;
  created_at: number;
  updated_at: number;
}

export interface Phase1LastChatPayload {
  team_id?: string | null;
  context_epoch?: number;
  chat_id: string;
  chat_details: Partial<Chat>; // Partial Chat object from server (may not have all fields)
  messages: Message[] | null; // null in new architecture (messages arrive in Phase 1b)
  server_message_count?: number | null; // Server's message count for validation
  recent_chat_metadata?: Array<Partial<Chat> & { id: string }>; // Metadata for 10 most recent chats
  embeds?: SyncEmbed[]; // Legacy — now sent in Phase 1b
  embed_keys?: EmbedKeyEntry[]; // Legacy — now sent in Phase 1b
  new_chat_suggestions?: NewChatSuggestion[];
  daily_inspirations?: Array<Record<string, unknown>>;
  phase: "phase1";
  already_synced?: boolean;
}

/**
 * Phase 1b — Messages + embeds for Phase 1a chats (separate WS message).
 * Sent after Phase 1a so "continue where you left off" renders without waiting.
 */
export interface Phase1bChatContentPayload {
  team_id?: string | null;
  context_epoch?: number;
  chats: Array<{
    chat_id: string;
    messages: (Message | string)[] | null;
    compression_checkpoints?: ChatCompressionCheckpoint[];
    server_message_count: number;
    message_window?: { has_more_before: boolean; start_cursor?: { created_at: number; message_id: string } | null; oversized_message?: boolean; oversized_message_cursor?: { created_at: number; message_id: string } | null } | null;
  }>;
  embeds?: SyncEmbed[];
  embed_windows_by_chat_id?: Record<string, { has_more_before: boolean; start_cursor?: { created_at: number; id: string } | null; oversized_embed_id?: string | null; oversized_embed_cursor?: { created_at: number; id: string } | null }>;
  embed_keys?: EmbedKeyEntry[];
  embed_key_windows_by_chat_id?: Record<string, { embed_ids: string[]; has_more_after: boolean; end_cursor?: string | null; oversized_key_id?: string | null }>;
  chat_key_wrapper_windows_by_chat_id?: Record<string, { has_more_before: boolean; start_cursor?: string | null; oversized_wrapper_id?: string | null }>;
  code_run_outputs?: SyncCodeRunOutput[];
  code_run_output_windows_by_chat_id?: Record<string, { has_more_before: boolean; start_cursor?: { updated_at: number; id: string } | null; oversized_output?: { id: string; updated_at: number; embed_id?: string | null } | null }>;
  notebook_run_outputs?: SyncNotebookRunOutput[];
  notebook_run_output_windows_by_chat_id?: Record<string, { has_more_before: boolean; start_cursor?: { updated_at: number; id: string } | null; oversized_output?: { id: string; updated_at: number; embed_id?: string | null } | null }>;
}

/**
 * Background message + embed sync — chunked batch (Phase 3).
 * Each batch has messages + embeds for up to 10 chats, sent as separate WS messages.
 * Embeds + embed_keys are included so they're available offline in IndexedDB.
 */
export interface BackgroundMessageSyncPayload {
  team_id?: string | null;
  context_epoch?: number;
  chats: Array<{
    chat_id: string;
    messages: (Message | string)[];
    compression_checkpoints?: ChatCompressionCheckpoint[];
    server_message_count: number;
    messages_v: number;
    message_window?: { has_more_before: boolean; start_cursor?: { created_at: number; message_id: string } | null; oversized_message?: boolean; oversized_message_cursor?: { created_at: number; message_id: string } | null } | null;
  }>;
  batch_number: number;
  is_last_batch: boolean;
  /** Embeds for this batch's chats — stored in IndexedDB for offline access */
  embeds?: SyncEmbed[];
  embed_windows_by_chat_id?: Record<string, { has_more_before: boolean; start_cursor?: { created_at: number; id: string } | null; oversized_embed_id?: string | null; oversized_embed_cursor?: { created_at: number; id: string } | null }>;
  /** Embed encryption keys for this batch's chats */
  embed_keys?: EmbedKeyEntry[];
  embed_key_windows_by_chat_id?: Record<string, { embed_ids: string[]; has_more_after: boolean; end_cursor?: string | null; oversized_key_id?: string | null }>;
  chat_key_wrapper_windows_by_chat_id?: Record<string, { has_more_before: boolean; start_cursor?: string | null; oversized_wrapper_id?: string | null }>;
  /** Encrypted Code Run terminal-output sidecars for this batch's code embeds */
  code_run_outputs?: SyncCodeRunOutput[];
  code_run_output_windows_by_chat_id?: Record<string, { has_more_before: boolean; start_cursor?: { updated_at: number; id: string } | null; oversized_output?: { id: string; updated_at: number; embed_id?: string | null } | null }>;
  /** Encrypted notebook cell-output sidecars for this batch's notebook embeds */
  notebook_run_outputs?: SyncNotebookRunOutput[];
  notebook_run_output_windows_by_chat_id?: Record<string, { has_more_before: boolean; start_cursor?: { updated_at: number; id: string } | null; oversized_output?: { id: string; updated_at: number; embed_id?: string | null } | null }>;
}

export interface CachePrimedPayload {
  status: "full_sync_ready";
}

export interface CacheStatusResponsePayload {
  is_primed: boolean;
  chat_count: number; // Number of chats available in cache (REQUIRED - no silent failures!)
  timestamp: number; // Unix timestamp of the response (REQUIRED - no silent failures!)
}

// Define the structure of messages as they come from the server in the batch
// This is used for device sync - server only sends encrypted content (zero-knowledge architecture)
export interface ServerBatchMessageFormat {
  message_id: string; // Server's primary key for the message
  chat_id: string;
  role: MessageRole;
  created_at: number; // Server's creation timestamp
  client_message_id?: string; // The ID the client might have sent for this message
  user_message_id?: string; // If it's an AI response, the ID of the user message it's responding to
  queue_revision?: number;
  queue_dispatch_status?: "queued" | "processing" | "paused" | null;
  queue_dispatch_mode?: "follow_up" | "steer" | null;
  queue_dispatch_task_id?: string | null;

  // Only encrypted fields for device sync (zero-knowledge architecture)
  encrypted_content: string; // Encrypted markdown content, encrypted using chat-specific key
  encrypted_sender_name?: string; // Encrypted sender name, encrypted using chat-specific key
  encrypted_category?: string; // Encrypted category, encrypted using chat-specific key
  encrypted_model_name?: string; // Encrypted model name, encrypted using chat-specific key
  // Encrypted thinking metadata for thinking models
  encrypted_thinking_content?: string; // Encrypted thinking markdown content
  encrypted_thinking_signature?: string; // Encrypted provider signature for verification
  // Non-encrypted metadata for UI/cost tracking
  has_thinking?: boolean;
  thinking_token_count?: number;
  // Add any other fields that might come from the server message in the batch
}

export interface ChatContentBatchResponsePayload {
  apps_legacy_embeds_only?: boolean;
  request_id?: string;
  chat_id?: string;
  team_id?: string | null;
  context_epoch?: number;
  embed_offset?: number;
  next_embed_offset?: number | null;
  error?: string;
  messages_by_chat_id: Record<string, (ServerBatchMessageFormat | string)[]>; // Messages may be JSON strings (from sync cache) or objects
  message_windows_by_chat_id?: Record<string, { has_more_before: boolean; start_cursor?: { created_at: number; message_id: string } | null; oversized_message?: boolean; oversized_message_cursor?: { created_at: number; message_id: string } | null }>;
  embed_windows_by_chat_id?: Record<string, { has_more_before: boolean; start_cursor?: { created_at: number; id: string } | null; oversized_embed_id?: string | null; oversized_embed_cursor?: { created_at: number; id: string } | null }>;
  versions_by_chat_id?: Record<
    string,
    { messages_v: number; server_message_count: number }
  >; // Per-chat version info for updating local tracking
  compression_checkpoints_by_chat_id?: Record<
    string,
    ChatCompressionCheckpoint[]
  >;
  embeds?: SyncEmbed[]; // On-demand embeds for requested chats
  embed_keys?: EmbedKeyEntry[]; // Embed keys for decryption
  embed_key_windows_by_chat_id?: Record<string, { embed_ids: string[]; has_more_after: boolean; end_cursor?: string | null; oversized_key_id?: string | null }>;
  chat_key_wrapper_windows_by_chat_id?: Record<string, { has_more_before: boolean; start_cursor?: string | null; oversized_wrapper_id?: string | null }>;
  code_run_outputs?: SyncCodeRunOutput[];
  code_run_output_windows_by_chat_id?: Record<string, { has_more_before: boolean; start_cursor?: { updated_at: number; id: string } | null; oversized_output?: { id: string; updated_at: number; embed_id?: string | null } | null }>;
  notebook_run_outputs?: SyncNotebookRunOutput[];
  notebook_run_output_windows_by_chat_id?: Record<string, { has_more_before: boolean; start_cursor?: { updated_at: number; id: string } | null; oversized_output?: { id: string; updated_at: number; embed_id?: string | null } | null }>;
}

export interface OfflineSyncCompletePayload {
  processed: number;
  conflicts: number;
  errors: number;
  batch_id?: string;
  successful_change_ids?: string[];
}

// --- New Phased Sync Payloads ---
export interface PhasedSyncRequestPayload {
  phase: "phase1" | "phase2" | "phase3" | "all";
  team_id?: string;
  context_epoch: number;
  // Version-aware delta sync: client sends current state to avoid receiving duplicates
  client_chat_versions?: Record<
    string,
    { messages_v: number; title_v: number; draft_v: number }
  >;
  client_chat_ids?: string[];
  client_suggestions_count?: number;
  // Embed IDs already stored in IndexedDB on this device.
  // The server uses this to skip re-sending embeds the client already has,
  // preventing the "703 embeds on every reconnect" problem for active users.
  client_embed_ids?: string[];
  /** Idle local Personal drafts the server should confirm (Rust core builds only; max 200). */
  stale_draft_probe?: Array<{ chat_id: string; draft_v: number }>;
}

export interface PhasedSyncCompletePayload {
  phase: string;
  timestamp: number;
  team_id?: string | null;
  context_epoch?: number;
}

export interface SyncStatusResponsePayload {
  is_primed: boolean; // Backend sends 'is_primed' (matches CacheStatusResponsePayload)
  chat_count: number;
  timestamp: number;
}

/**
 * Phase 2 payload - Recent chats ready
 *
 * NOTE: Two different formats are sent by the backend:
 * 1. Cache warming notification: {chat_count: N} - Just metadata from background task
 * 2. Direct sync response: {chats: [...], chat_count: N, phase: 'phase2'} - Full data from WebSocket handler
 */
export interface Phase2RecentChatsPayload {
  team_id?: string | null;
  context_epoch?: number;
  chats?: Array<{
    chat_details: Partial<Chat> & { id: string };
    messages?: Message[]; // Legacy — Phase 2 is now metadata-only
    server_message_count?: number;
  }>;
  chat_count: number;
  total_chat_count?: number; // Total chats on server (moved from Phase 3)
  phase?: "phase2";
  authoritative?: boolean;
  authoritative_chat_ids?: string[];
  deleted_chat_ids?: string[];
  /** Tombstones with explicit deletion authority, distinct from inferred absence. */
  explicit_deleted_chat_ids?: string[];
  /** Answer to `stale_draft_probe`: ids whose draft deletion the server recorded at or above the probed
   * version (`absent_chat_ids`: no chat row; `draft_absent_chat_ids`: own chat row). Omitted when none
   * was sent or a server read failed. */
  stale_draft_probe_result?: { absent_chat_ids: string[]; draft_absent_chat_ids: string[] };
}

/**
 * Phase 3 payload - Full sync ready
 *
 * NOTE: Two different formats are sent by the backend:
 * 1. Cache warming notification: {chat_count: N} - Just metadata from background task
 * 2. Direct sync response: {chats: [...], chat_count: N, phase: 'phase3'} - Full data from WebSocket handler
 */
export interface Phase3FullSyncPayload {
  team_id?: string | null;
  context_epoch?: number;
  chats?: Array<{
    chat_details: Partial<Chat> & { id: string };
    messages?: Message[];
    server_message_count?: number;
  }>;
  chat_count: number;
  total_chat_count?: number; // Total chats on server (for "Show more" button beyond initial 100)
  new_chat_suggestions?: NewChatSuggestion[];
  phase?: "phase3";
}

/**
 * Load more chats response payload — returned when user requests older chats
 * beyond the initial 100 synced in Phase 3. These chats are metadata-only
 * (no messages) and stored in memory only (not IndexedDB).
 */
export interface LoadMoreChatsResponsePayload {
  request_id?: string;
  team_id?: string | null;
  context_epoch?: number;
  chats: Array<{
    chat_details: Partial<Chat> & { id: string };
    messages?: null;
    server_message_count?: null;
  }>;
  has_more: boolean;
  total_count: number;
  offset: number;
  error?: string;
}

/**
 * Metadata-only chats response payload — returned after Phase 3 for chats 101–1000.
 * Contains metadata (title, summary, tags, icon, category, chat key) but no messages.
 * Stored in IndexedDB for offline search by title, summary, and tags.
 */
export interface MetadataChatsResponsePayload {
  team_id?: string | null;
  context_epoch?: number;
  chats: Array<{
    chat_details: Partial<Chat> & { id: string };
    messages?: null;
    server_message_count?: null;
  }>;
  total_count: number;
  error?: string;
}

// Scroll position and read status payloads
export interface ScrollPositionUpdatePayload {
  chat_id: string;
  message_id: string;
}

export interface ChatReadStatusUpdatePayload {
  chat_id: string;
  unread_count: number;
}

// --- End Core Sync Payloads ---
