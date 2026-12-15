# backend/apps/ai/skills/ask_skill.py
# Defines the AskSkill for the AI App, which handles user queries.

import asyncio
import logging
from typing import List, Dict, Any, Optional, Union, Literal
from fastapi import HTTPException
from backend.core.api.app.services.chat_recovery_service import ChatRecoveryProtocolError
from fastapi.responses import StreamingResponse
from pydantic import AliasChoices, BaseModel, Field, PrivateAttr, field_validator, field_serializer
import time
import uuid
import hashlib
from celery import Celery # For sending tasks

from backend.apps.base_skill import BaseSkill # Adjusted import path
from backend.core.api.app.schemas.chat import AIHistoryMessage # Import the message model
from backend.shared.python_utils.chat_failure_notifications import EXPECTED_REJECTIONS, notify_chat_failure
from backend.shared.python_utils.voice_playback_boundary import VoiceHeardBoundary
from backend.shared.python_utils.memory_loader import MemoryCatalogEntry, parse_memory_catalog

logger = logging.getLogger(__name__)

# The AI worker request is bounded at 1,800 seconds. Allow a short delivery
# grace period before declaring a missing terminal Redis frame.
OPENAI_STREAM_COMPLETION_TIMEOUT_SECONDS = 1830.0

# The Celery producer instance (self.celery_producer) is now expected to be passed
# by BaseApp during skill instantiation and stored in BaseSkill.
# No need to define a module-level producer here.

# --- Configuration Models for AskSkill (from backend.core.api.app.yml) ---
class SkillDefaultLLMsConfig(BaseModel):
    preprocessing_model: str
    decision_model: Optional[str] = None
    prompt_injection_decision_model: Optional[str] = None
    chat_import_sanitization_model: Optional[str] = None
    # Note: preprocessing_fallbacks are now resolved automatically from provider config (e.g., mistral.yml)
    # No need to configure them in app.yml anymore - they're derived from the servers list in provider YAML files
    main_processing_simple: str
    main_processing_simple_name: Optional[str] = None # Added
    main_processing_complex: str
    main_processing_complex_name: Optional[str] = None # Added

class SkillPreprocessingThresholdsConfig(BaseModel):
    harmful_content_score: int
    misuse_risk_score: int

class CreditRoutingConfig(BaseModel):
    """Automatic model roles and customer price policy for provider credits."""

    customer_price: Literal["normal_default", "actual_model"] = "normal_default"
    models: Dict[str, Dict[str, str]]


class AskSkillDefaultConfig(BaseModel):
    """Pydantic model for ask skill's specific default configurations from backend.core.api.app.yml."""
    # Model Selection Configuration
    # When false, uses hardcoded models from default_llms below.
    # When true, uses intelligent auto-selection based on leaderboard rankings.
    enable_auto_model_selection: bool = False
    default_llms: Optional[SkillDefaultLLMsConfig] = None
    credit_routing: Optional[CreditRoutingConfig] = None
    preprocessing_thresholds: Optional[SkillPreprocessingThresholdsConfig] = None
    # Per-purpose decision model order; parsed and validated by backend/shared/providers/typesafe/routing.py.
    decision_routing: Optional[Dict[str, Any]] = None
    # Always-include skills configuration - these skills are ALWAYS available to the main LLM
    # regardless of preprocessing preselection. This ensures critical skills like web-search
    # are available even if the preprocessing LLM fails to preselect them for follow-up queries.
    # Format: List of skill identifiers like ["web-search", "web-read"]
    always_include_skills: Optional[List[str]] = None


# --- Pydantic models for the /skill/ask endpoint (request/response) ---
class AskSkillRequest(BaseModel):
    @field_validator("message_history", mode="before")
    @classmethod
    def _admit_content_free_context_receipts(cls, value):
        from backend.shared.python_utils.agent_context_history import project_agent_context_history
        return project_agent_context_history(value) if isinstance(value, list) else value

    @field_serializer("message_history")
    def _serialize_content_free_context_receipts(self, value):
        from backend.shared.python_utils.agent_context_history import project_agent_context_history
        from backend.shared.python_utils.recent_work_summary_client import PRIVATE_ASYNC_TOOL_RESULT_PLACEHOLDER
        projected = project_agent_context_history(value)
        for marker in getattr(self, "_private_async_tool_history", []):
            index = marker.get("index")
            if (isinstance(index, int) and not isinstance(index, bool)
                    and 0 <= index < len(projected)
                    and getattr(projected[index], "sender_name", None) == "async_tool_result"):
                projected[index] = projected[index].model_copy(
                    update={"content": PRIVATE_ASYNC_TOOL_RESULT_PLACEHOLDER},
                )
        return projected

    @field_serializer("active_project_focus")
    def _serialize_project_focus_identity(self, value):
        """Queue only routing identity; workers reload the live Focus instruction."""
        if not isinstance(value, dict):
            return None
        allowed = (
            "project_id", "project_id_hash", "focus_id", "focus_id_hash",
            "team_id", "team_id_hash", "instruction_revision", "activation_id",
            "specialist_focus_id",
        )
        result = {key: value[key] for key in allowed
                  if isinstance(value.get(key), str) and len(value[key]) <= 256}
        if isinstance(value.get("activated_at"), int) and not isinstance(value["activated_at"], bool):
            result["activated_at"] = value["activated_at"]
        return result or None

    chat_id: str = Field(..., description="The ID of the chat session.")
    message_id: str = Field(..., description="The ID of the user's most recent message in the history.") # Clarified
    user_id: str = Field(..., description="Actual ID of the user.")
    user_id_hash: str = Field(..., description="Hashed ID of the user.")
    message_history: List[AIHistoryMessage] = Field(..., description="The complete history of messages in the chat, ordered chronologically. Each message is an AIHistoryMessage model. The last message is the current one.") # Emphasized completeness and order, and specified model type
    current_user_content: Optional[str] = Field(default=None, description="Plaintext content of the current user turn for stream-time intent checks.")
    queue_mode: Literal["follow_up", "steer"] = Field(default="follow_up", description="Disposition when this message waits behind an active AI task.")
    queue_revision: int = Field(default=1, ge=1, description="Optimistic revision of a queued user message.")
    active_input_parallel_source: Optional[str] = Field(default=None, max_length=64, repr=False,
        description="Server-bound foreground source for an independent read-only reply.")
    active_input_parallel_source_message: Optional[str] = Field(default=None, max_length=255, repr=False)
    active_input_steer_task_id: Optional[str] = Field(default=None, max_length=64)
    active_input_steer_batch_id: Optional[str] = Field(default=None, max_length=96)
    active_input_reply: Optional[str] = Field(default=None, max_length=512, repr=False,
        description="Server-authored read-only status or clarification for active chat work.")
    chat_has_title: bool = Field(default=False, description="Whether the chat already has a title. Used to determine if metadata (title, category, icon) should be generated.")
    current_chat_title: Optional[str] = Field(default=None, description="The current decrypted chat title (if available). Used by post-processing to decide if the title needs updating when the conversation drifts.")
    current_chat_summary: Optional[str] = Field(default=None, max_length=4000, description="The current decrypted, client-authorized chat summary used only to bound preprocessing context.")
    current_chat_summary_v: Optional[int] = Field(default=None, description="Client metadata version covering current_chat_summary.")
    current_chat_title_v: Optional[int] = Field(default=None, description="Client title version when the AI turn started. Used to reject stale generated title updates.")
    current_chat_metadata_v: Optional[int] = Field(default=None, description="Client metadata version when the AI turn started. Used for post-processing metadata race checks.")
    auto_speak_response: bool = Field(default=False, description="Decrypted chat preference fixed for this assistant turn; never persisted by the AI pipeline.")
    voice_mode: bool = Field(default=False, description="Server-validated call delivery for this ordinary chat turn; does not override model routing.")
    voice_call_id: Optional[str] = Field(default=None, max_length=64)
    # Set by the worker from the authenticated call registration.
    _voice_state_cues: bool = PrivateAttr(default=False)
    _verified_live_voice_dispatch: bool = PrivateAttr(default=False)
    _project_warm_attach: Any = PrivateAttr(default=None)
    _project_warm_read: Any = PrivateAttr(default=None)
    _project_warm_read_check: Any = PrivateAttr(default=None)
    # The read of this user's Tasks attached to the chat, started when the worker claims the turn.
    _early_task_context: Any = PrivateAttr(default=None)
    _project_warm_update_attach: Any = PrivateAttr(default=None)
    # A warm Project session's early model call, used only on identical inputs.
    _warm_speculation: Any = PrivateAttr(default=None)
    voice_turn_id: Optional[str] = Field(default=None, max_length=64)
    voice_heard_boundary: Optional[VoiceHeardBoundary] = None
    assistant_speech_lazy_dispatch: bool = Field(default=False, description="The owner client can request registered speech chapters as playback advances.")
    assistant_response_source_revision: int = Field(default=1, ge=1, description="Stable client-assigned revision for this assistant response source.")
    live_mock_mode: Optional[str] = Field(default=None, exclude=True, description="Server-validated live-mock mode for this task only.")
    live_mock_group: Optional[str] = Field(default=None, exclude=True, description="Server-validated live-mock group for this task only.")
    is_incognito: bool = Field(default=False, description="Whether this is an incognito chat. Incognito chats skip post-processing and use 'incognito' as chat_id for billing.")
    is_external: bool = Field(default=False, description="Whether this is an external API request. External requests skip cache warming, vault lookup, and storage.")
    mate_id: Optional[str] = Field(default=None, description="The ID of the Mate to use. If None, AI will select.")
    active_focus_id: Optional[str] = Field(default=None, description="The ID of the currently active focus, if any.")
    focus_phase_state: Optional[Dict[str, Any]] = Field(default=None, description="Client-decrypted phase state; transient inference context only.")
    wellbeing_scores: Optional[Any] = Field(default=None, exclude=True, repr=False, description="Client-decrypted wellbeing history; transient, validated by processing/wellbeing_support.py, never stored or logged.")
    current_project: Optional[Dict[str, Any]] = Field(default=None, description="Server-derived current Project routing metadata for this chat.")
    project_focus_candidates: List[Dict[str, Any]] = Field(default_factory=list, max_length=40, description="Client-decrypted Project names for routing only; server ownership checks precede selection. No file contents or instructions.")
    project_routing_focus_id: Optional[str] = Field(default=None, description="Server-only Project identity retained across the selected catalog handoff; not an access grant.")
    design_source: Optional[Dict[str, Any]] = Field(default=None, repr=False, exclude=True, description="Explicit client-selected Design snapshot, used only by the Design author.")
    accepted_plan_context: Optional[Dict[str, Any]] = Field(default=None, repr=False, exclude=True, description="Bounded client-decrypted accepted existing Plan snapshot; fresh server approval/version/linkage required.")
    custom_rule_documents: List[Dict[str, Any]] = Field(validation_alias=AliasChoices("custom_memory_documents", "custom_rule_documents"), default_factory=list, exclude=True, repr=False, max_length=24, description="Transient client-decrypted Project Memory Markdown (legacy Rule alias accepted); fresh first-party and Project authority required before selection.")
    memory_catalog: List[MemoryCatalogEntry] = Field(default_factory=list, exclude=True, repr=False, max_length=24, description="Metadata-only (title, when-to-use, load mode) private Memory catalog built by the client after removing Mention only and out-of-window Memories; bodies never travel with a chat request; the server requests a selected body through the app-settings-memories flow.")
    @field_validator("memory_catalog", mode="after")
    @classmethod
    def _unique_memory_catalog(cls, value: List[MemoryCatalogEntry]) -> List[MemoryCatalogEntry]:
        return list(parse_memory_catalog(value))

    project_focus_catalog: List[Dict[str, Any]] = Field(default_factory=list, exclude=True, repr=False, max_length=20, description="Private Project Focus metadata only; full definitions are loaded separately after selection.")
    project_focus_documents: List[Dict[str, Any]] = Field(default_factory=list, exclude=True, repr=False, max_length=8, description="Selected client-decrypted Project Focus documents with fresh item revisions; never Project consent.")
    project_context_documents: List[Dict[str, Any]] = Field(default_factory=list, exclude=True, repr=False, max_length=20, description="Transient authorized Project Specification, fact and folder context; data never grants access.")
    related_task_candidates: List[Dict[str, Any]] = Field(default_factory=list, exclude=True, repr=False, max_length=60, description="Client-decrypted Task summaries; server ownership, lifecycle and freshness remain authoritative.")
    admission_context: Optional[Dict[str, Any]] = Field(default=None, repr=False, description="Server-only request admission scope; client payloads cannot grant authority.")
    client_context_pending: bool = Field(default=False, description="Admitted two-phase client context is pending.")
    client_context_request_id: Optional[str] = Field(default=None, max_length=36)
    client_context_binding_ref: Optional[str] = Field(default=None, repr=False, description="Server-only owner/device/Team/turn binding.")
    client_context_turn_id: Optional[str] = Field(default=None, description="Server-only admitted turn identity for encrypted context phases, independent of recovery output.")
    agentic_context_ref: Optional[str] = Field(default=None, repr=False, description="Opaque API-memory private context reference; never client authority.")
    agentic_context_turn_id: Optional[str] = Field(default=None, description="Server-only original user turn binding of the opaque handoff.")
    agentic_context_request_id: Optional[str] = Field(default=None, description="Content-free binding for the memory handoff.")
    project_access_declined: bool = Field(default=False, description="Internal continuation guard: do not request Project access again after this turn's declined consent.")
    project_file_reference_preview: Optional[Dict[str, Any]] = Field(default=None, repr=False, description="Internal accepted file completion, projected onto reference-only fields; never file contents or access authority.")
    project_code_fences: bool = Field(default=False, repr=False, description="Internal: this Project chat writes its files as reply code fences.")
    project_fence_source_id: Optional[str] = Field(default=None, repr=False, description="Internal authorized machine destination for the reply's Project fences.")
    project_fence_written: bool = Field(default=False, repr=False, description="Internal: the reply has at least one confirmed Project file write.")
    project_fence_pending: Optional[Dict[str, str]] = Field(default=None, repr=False, description="Internal: paths waiting on an authorized machine operation.")
    project_fence_bases: Optional[Dict[str, str]] = Field(default=None, repr=False, description="Internal Project path -> expected_base of the authorized read a streamed diff fence of that path was written against.")
    project_fence_files: Optional[Dict[str, str]] = Field(default=None, repr=False, description="Internal Project path -> chat code embed id that shows that Project file in this reply (files written as code fences this turn).")
    project_app_folders: Optional[List[str]] = Field(default=None, repr=False, description="Internal Project folders whose production build passed in the Project sandbox this turn (one application card each).")
    active_project_focus: Optional[Dict[str, Any]] = Field(default=None, description="Server-authoritative transient Project focus, including its full instruction.")
    user_preferences: Optional[Dict[str, Any]] = Field(default_factory=dict, description="User-specific preferences.")
    learning_mode: Optional[Dict[str, Any]] = Field(default=None, description="Effective account-wide Learning Mode context resolved by the backend.")
    app_settings_memories_metadata: Optional[List[str]] = Field(default=None, description="List of available app settings/memories keys from client in 'app_id-item_type' format (e.g., ['code-preferred_technologies', 'travel-trips']). Client is source of truth since only client can decrypt.")
    connected_account_directory: Optional[List[Dict[str, Any]]] = Field(default=None, description="Redacted connected-account directory from the client. Must not include provider tokens or plaintext account identity.")
    connected_account_token_refs: Optional[List[Dict[str, Any]]] = Field(default=None, description="Short-lived turn-token refs created by the client token broker before send. Opaque refs only; no refresh tokens.")
    connected_account_permission_state: Optional[Dict[str, Any]] = Field(default=None, description="Permission continuation state for connected-account approvals.")
    mentioned_settings_memories_cleartext: Optional[Dict[str, Any]] = Field(default=None, description="Cleartext for @memory/@memory-entry mentions (key: app_id:item_key, value: list of entry contents). Backend uses this and does not request those categories again.")
    benchmark_metadata: Optional[Dict[str, Any]] = Field(default=None, description="Sanitized CLI benchmark metadata for usage source tagging.")
    client_capabilities: Optional[List[str]] = Field(default_factory=list, description="Server-derived client capabilities available for this request.")
    team_id: Optional[str] = Field(default=None, description="Team context for team-scoped AI requests. When set, billing and prechecks use team credits.")
    team_id_hash: Optional[str] = Field(default=None, description="Hashed team id for privacy-preserving usage attribution.")
    team_workspace_type: Optional[str] = Field(default="chat", description="Team workspace type used for team usage attribution.")
    team_object_id_hash: Optional[str] = Field(default=None, description="Hashed team object id for usage attribution.")
    recovery_task_id: Optional[str] = Field(default=None, description="Stable epoch-1 task ID reserved by durable chat preflight.")
    volatile_dispatch_task_id: Optional[str] = Field(default=None, description="Stable in-memory first-turn task ID reserved before incognito dispatch.")
    recovery_inference_task_id: Optional[str] = Field(default=None, description="Durable inference identity for a dispatched child or an internal continuation.")
    legacy_cutover_task_id: Optional[str] = Field(default=None, description="Stable epoch-0 task ID owning one durable cutover admission.")
    root_user_message_id: Optional[str] = Field(default=None, description="Server-carried root user message for child legacy admission.")
    root_legacy_cutover_task_id: Optional[str] = Field(default=None, description="Root epoch-0 admission inherited by a prepared child; never the child Celery ID.")
    recovery_preflight_id: Optional[str] = Field(default=None, description="Durable epoch-1 preflight identity.")
    recovery_turn_id: Optional[str] = Field(default=None, description="Stable user-turn identity for sealed recovery.")
    recovery_public_key: Optional[str] = Field(default=None, description="Raw X25519 recovery public key encoded as unpadded base64url.")
    chat_key_version: Optional[int] = Field(default=None, description="Immutable cryptographic chat-key version.")
    is_app_settings_memories_continuation: bool = Field(default=False, description="True if this task is a continuation after app settings/memories confirmation/rejection. Prevents infinite loops by skipping pending context storage if data is still missing.")
    is_connected_account_permission_continuation: bool = Field(default=False, description="True if this task is a continuation after connected-account permission confirmation/rejection.")
    is_e2b_upload_consent_continuation: bool = Field(default=False, description="True if this connected-account-style continuation resumes after an E2B upload consent answer, not a connected-account answer.")
    is_focus_mode_continuation: bool = Field(default=False, description="True if this task is a continuation after focus mode auto-confirm or rejection. The user message was already persisted before the deferred activation pause.")
    is_async_skill_continuation: bool = Field(default=False, description="True when a client-executed async skill result is re-entering inference.")
    original_user_message_id: Optional[str] = Field(default=None, description="Original user turn that created the async skill job.")
    async_skill_task_id: Optional[str] = Field(default=None, description="Stable async operation or execution id completed by this continuation.")
    completed_command_embed_ids: List[str] = Field(default_factory=list, description="Terminal code embeds of completed cloud commands; the continuation reply always shows them (code-run.cloud.commands).")
    completed_result_embed_ids: List[str] = Field(default_factory=list, description="Result embeds (such as test results) created by the completed async skill; the continuation reply always shows them.")
    created_project_card_reference: Optional[str] = Field(default=None, max_length=2048, description="Server-created \"Created project\" activation card of this turn; every later continuation that rewrites the reply leads with it again.")
    same_turn_batch_id: Optional[str] = Field(default=None, description="Opaque internal completion barrier identity; checked against the original turn before resume.")
    same_turn_slots: List[Dict[str, Any]] = Field(default_factory=list, description="Ordered opaque terminal job references for the internal same-turn resume.")
    same_turn_checkpoint: Optional[Dict[str, Any]] = Field(default=None, exclude=True, repr=False, description="API-memory-only provider-loop checkpoint; never written to a queue or durable cache.")
    preprocessing_resume_ref: Optional[str] = Field(default=None, max_length=128, description="Opaque server-created routing snapshot reference for an internal continuation; never itself grants authority.")
    awaiting_async_skill_continuation: bool = Field(default=False, description="True when this response dispatched a client job and must not seal the interim assistant output as terminal recovery.")
    turn_written_entries: List[Dict[str, Any]] = Field(default_factory=list, exclude=True, repr=False, description="Process-memory only: memories/workflows written by this turn ({kind, target_id, title}) so post-processing does not recommend them again; never serialized.")
    is_sub_chat_continuation: bool = Field(default=False, description="True if this task is a continuation after waited sub-chats completed. The user message was already persisted before the sub-chat pause.")
    recovery_consumed_child_ids: List[str] = Field(default_factory=list, description="Internal child identities whose sealed synthesis inputs are carried by this continuation.")
    is_anonymous: bool = Field(default=False, description="True for official-cloud anonymous free usage. Skips user-vault lookup and user-balance charging.")
    anonymous_reservation_id: Optional[str] = Field(default=None, description="Anonymous budget reservation ID for server-side reconciliation.")
    anonymous_current_chat_title: Optional[str] = Field(default=None, max_length=200)
    anonymous_current_chat_summary: Optional[str] = Field(default=None, max_length=4000)
    anonymous_system_language: Optional[str] = Field(default=None, max_length=8)
    continuation_message_id: Optional[str] = Field(default=None, description="When set, the continuation task reuses this as the AI message_id instead of generating a new one from the Celery task_id. This ensures the continuation response is appended to the same message bubble as the focus mode embed.")
    api_key_hash: Optional[str] = Field(default=None, alias="_api_key_hash", description="SHA-256 hash of the API key for usage tracking.")
    device_hash: Optional[str] = Field(default=None, alias="_device_hash", description="SHA-256 hash of the device for usage tracking.")
    api_key_name: Optional[str] = Field(default=None, alias="_api_key_name", description="Encrypted name of the API key.")
    # Maps embed_ref (human-readable filename used by the LLM, e.g. "my_photo.jpg") to embed_id UUID.
    # Built during message history resolution in the WebSocket handler. Forwarded to the AI worker
    # so skills like images-view can resolve a file_path argument back to the actual embed UUID
    # for Redis cache lookup — keeping UUIDs invisible to the LLM entirely.
    embed_file_path_index: Optional[Dict[str, str]] = Field(default=None, description="Maps embed_ref filename → embed_id UUID for server-side skill resolution.")
    historical_artifact_context: Optional[str] = Field(default=None, description="Bounded just-in-time context for explicitly requested historical artifacts. Never persisted in the artifact ledger.")
    has_image_upload_embed: bool = Field(default=False, description="True when the current turn includes an uploaded image embed.")
    
    # Sub-chat orchestration fields
    parent_id: Optional[str] = Field(default=None, description="The ID of the parent chat.")
    creator_chat_id: Optional[str] = Field(default=None, description="Chat that started this main chat (chat orchestration), set only from the verified server-side link.")
    is_sub_chat: bool = Field(default=False, description="Whether this is a sub-chat.")
    orchestration_id: Optional[str] = Field(default=None, description="Server-issued durable identity for the complete sub-chat tree.")
    root_chat_id: Optional[str] = Field(default=None, description="Immutable root chat identity for orchestration and usage attribution.")
    root_turn_id: Optional[str] = Field(default=None, description="Immutable root turn identity for this orchestration tree.")
    sub_chat_depth: int = Field(default=0, ge=0, le=2, description="Server-issued root/child/grandchild depth.")
    orchestration_dispatch_token: Optional[str] = Field(default=None, description="One-time server dispatch authorization for a prepared child.")
    orchestration_descendant_limit: int = Field(default=3, ge=1, le=20, description="Approved cumulative descendant ceiling for the root tree.")
    orchestration_credit_limit: int = Field(default=2000, ge=1, description="Approved credit ceiling for the root tree.")
    orchestration_approved: bool = Field(default=False, description="Whether expanded root limits received explicit user approval.")
    budget_limit: Optional[int] = Field(default=None, description="Optional credit limit for this sub-chat subtree.")
    budget_spent: int = Field(default=0, description="Cumulative credit spent under this sub-chat subtree.")
    user_task_id: Optional[str] = Field(default=None, description="Product task ID when this ask is executing a user task.")
    
    # Allow populating by name even with aliases
    model_config = {"populate_by_name": True}

    def resolved_recovery_inference_task_id(self) -> Optional[str]:
        """Return the durable inference identity for initial or internal continuation tasks."""
        if self.recovery_task_id:
            return self.recovery_task_id
        if ((self.is_sub_chat and self.recovery_preflight_id)
                or self.is_sub_chat_continuation or self.is_focus_mode_continuation
                or self.is_async_skill_continuation
                or self.is_app_settings_memories_continuation):
            return self.recovery_inference_task_id
        return None

class AskSkillResponse(BaseModel):
    task_id: str = Field(..., description="The ID of the Celery task processing the request.")
    status: str = Field(default="processing", description="The initial status of the request.")
    message: str = Field(default="Request received and is being processed.", description="A message to the user.")


# --- OpenAI-compatible Pydantic models for ChatGPT-like API ---
class OpenAIMessage(BaseModel):
    role: str = Field(..., description="The role of the message author (user, assistant, or system).")
    content: str = Field(..., description="The content of the message.")
    name: Optional[str] = Field(default=None, description="The name of the author of this message.")
    embeds: Optional[List[Dict[str, Any]]] = Field(default=None, description="Embedded content resolved for API users.")
    
    # Exclude null fields from JSON output for better standard compliance
    model_config = {"extra": "allow", "populate_by_name": True, "from_attributes": True}

class OpenAICompletionRequest(BaseModel):
    messages: List[OpenAIMessage] = Field(..., description="A list of messages comprising the conversation so far.")
    model: Optional[str] = Field(default=None, description="ID of the model to use. If None, AI will select based on complexity.")
    stream: Optional[bool] = Field(default=False, description="Whether to stream back partial progress.")
    temperature: Optional[float] = Field(default=None, description="Sampling temperature between 0 and 2.")
    max_tokens: Optional[int] = Field(default=None, description="Maximum number of tokens to generate.")
    top_p: Optional[float] = Field(default=None, description="Nucleus sampling parameter.")
    frequency_penalty: Optional[float] = Field(default=None, description="Frequency penalty parameter.")
    presence_penalty: Optional[float] = Field(default=None, description="Presence penalty parameter.")
    stop: Optional[List[str]] = Field(default=None, description="Up to 4 sequences where the API will stop generating.")

    # OpenMates-specific extensions
    apps_enabled: Optional[bool] = Field(default=True, description="Whether to enable app skills (tools).")
    allowed_apps: Optional[List[str]] = Field(default=None, description="List of app IDs to allow. If None, all apps are allowed.")
    workflow_ai: bool = Field(default=False, description="Isolated Workflow Ask AI request without app tools or AI routing.")
    workflow_budget: Optional[Dict[str, Any]] = Field(default=None, description="Signed internal Workflow credit allowance.")
    workflow_presentation_sources: List[str] = Field(default_factory=list, description="Known upstream skill IDs for presentation only.")
    mate_id: Optional[str] = Field(default=None, description="ID of the Mate to use. If None, AI will select.")
    provider: Optional[str] = Field(default=None, description="Preferred provider (e.g., 'openai', 'cerebras', 'anthropic').")
    focus_mode: Optional[str] = Field(default=None, description="Focus mode ID to use.")
    is_incognito: Optional[bool] = Field(default=False, description="Whether this is an incognito request (no storage/billing).")
    learning_mode: Optional[Dict[str, Any]] = Field(default=None, description="Effective account-wide Learning Mode context for API requests.")
    is_anonymous: Optional[bool] = Field(default=False, description="Whether this is an anonymous free-usage request billed against the shared anonymous budget.")
    anonymous_reservation_id: Optional[str] = Field(default=None, description="Anonymous budget reservation ID for server-side reconciliation.")
    
    # Context metadata fields injected by the external API handler from API key authentication
    # These allow the skill to use the real authenticated user for proper cache lookups and billing
    # Using aliases to accept underscore-prefixed field names from the API while storing without underscores
    ctx_user_id: Optional[str] = Field(default=None, alias="_user_id", description="Real user ID from API key authentication (injected by API)")
    ctx_api_key_name: Optional[str] = Field(default=None, alias="_api_key_name", description="Encrypted API key name (injected by API)")
    ctx_external_request: Optional[bool] = Field(default=False, alias="_external_request", description="Flag indicating this is an external API request (injected by API)")
    ctx_api_key_hash: Optional[str] = Field(default=None, alias="_api_key_hash", description="SHA-256 hash of API key (injected by API)")
    ctx_device_hash: Optional[str] = Field(default=None, alias="_device_hash", description="SHA-256 hash of device (injected by API)")
    ctx_api_key_encrypted_name: Optional[str] = Field(default=None, alias="_api_key_name", description="Encrypted name of API key (injected by API)")
    ctx_chat_id: Optional[str] = Field(default=None, alias="_chat_id", description="Server-supplied chat identity for internal request correlation.")
    ctx_message_id: Optional[str] = Field(default=None, alias="_message_id", description="Server-supplied message identity for internal request correlation.")
    
    # Allow extra fields to be passed through (for future context metadata) and populate by field name
    model_config = {"extra": "allow", "populate_by_name": True}

class OpenAIChoice(BaseModel):
    index: int = Field(..., description="The index of the choice.")
    message: OpenAIMessage = Field(..., description="The message generated by the model.")
    finish_reason: Optional[str] = Field(default=None, description="The reason the model stopped generating tokens.")
    
    # Exclude null fields from JSON output
    model_config = {"from_attributes": True}

class OpenAIUsage(BaseModel):
    prompt_tokens: int = Field(..., description="Number of tokens in the prompt.")
    completion_tokens: int = Field(..., description="Number of tokens in the completion.")
    total_tokens: int = Field(..., description="Total number of tokens used.")
    user_input_tokens: int = Field(default=0, description="Number of tokens from user messages (OpenMates extension).")
    system_prompt_tokens: int = Field(default=0, description="Number of tokens from system prompts (OpenMates extension).")
    total_credits: Optional[int] = Field(default=None, description="Total credits charged for the request (OpenMates extension).")
    
    # Exclude null fields from JSON output
    model_config = {"from_attributes": True}

class OpenAICompletionResponse(BaseModel):
    id: str = Field(..., description="A unique identifier for the completion.")
    object: str = Field(default="chat.completion", description="The object type.")
    created: int = Field(..., description="The Unix timestamp when the completion was created.")
    model: str = Field(..., description="The model used for completion.")
    category: Optional[str] = Field(default=None, description="The category of the request (OpenMates extension).")
    choices: List[OpenAIChoice] = Field(..., description="A list of completion choices.")
    usage: Optional[OpenAIUsage] = Field(default=None, description="Usage statistics for the completion request.")
    
    # Exclude null fields from JSON output
    model_config = {"from_attributes": True}

class OpenAIDelta(BaseModel):
    role: Optional[str] = Field(default=None, description="The role of the author of this message.")
    content: Optional[str] = Field(default=None, description="The contents of the chunk message.")
    embeds: Optional[List[Dict[str, Any]]] = Field(default=None, description="Embedded content resolved for streaming API users.")
    
    # Exclude null fields from JSON output
    model_config = {"extra": "allow", "populate_by_name": True}

class OpenAIStreamChoice(BaseModel):
    index: int = Field(..., description="The index of the choice.")
    delta: OpenAIDelta = Field(..., description="A chat completion delta generated by streamed model responses.")
    finish_reason: Optional[str] = Field(default=None, description="The reason the model stopped generating tokens.")
    
    # Exclude null fields from JSON output
    model_config = {"from_attributes": True}

class OpenAIStreamResponse(BaseModel):
    id: str = Field(..., description="A unique identifier for the completion.")
    object: str = Field(default="chat.completion.chunk", description="The object type.")
    created: int = Field(..., description="The Unix timestamp when the completion was created.")
    model: str = Field(..., description="The model used for completion.")
    choices: List[OpenAIStreamChoice] = Field(..., description="A list of completion choices.")
    usage: Optional[OpenAIUsage] = Field(default=None, description="Usage statistics for the completion request (only in final chunk).")
    # OpenMates extension: the final frame carries the authoritative cumulative
    # snapshot. Standard OpenAI clients can ignore this top-level field while
    # internal adapters use it to apply stream-time prefix rewrites safely.
    full_content: Optional[str] = Field(default=None, description="Authoritative final response snapshot (OpenMates extension).")
    failure_reason: Optional[str] = Field(default=None, description="Safe anonymous failure code (OpenMates extension).")
    anonymous_metadata: Optional[Dict[str, Any]] = Field(default=None, description="Transient anonymous chat metadata (OpenMates extension).")
    
    # Exclude null fields from JSON output
    model_config = {"from_attributes": True}


# --- OpenAI-compatible error response model ---
# OpenAI returns errors as HTTP 4xx/5xx with a JSON body containing an "error" object
# This follows the OpenAI API error format specification:
# https://platform.openai.com/docs/guides/error-codes
class OpenAIErrorDetail(BaseModel):
    """The detail object within an OpenAI error response."""
    message: str = Field(..., description="A human-readable description of what went wrong.")
    type: str = Field(..., description="The high-level classification of error (e.g., 'invalid_request_error', 'authentication_error', 'server_error').")
    param: Optional[str] = Field(default=None, description="The parameter (request field) that triggered the error, if applicable.")
    code: Optional[str] = Field(default=None, description="Optional specific error code for finer detail.")

class OpenAIErrorResponse(BaseModel):
    """OpenAI-compatible error response structure."""
    error: OpenAIErrorDetail = Field(..., description="The error details.")


# --- Union request type for supporting both formats ---
UnifiedAskRequest = Union[AskSkillRequest, OpenAICompletionRequest]


class AskSkill(BaseSkill):
    """
    The core skill for the AI App that processes user messages and queries.
    It initiates a Celery task for asynchronous processing.
    """

    # The skill_id, name, description etc. will be loaded from backend.core.api.app.yml by BaseApp.
    # The skill-specific 'default_config' from backend.core.api.app.yml will be passed to the constructor.
    
    def __init__(self,
                 app,  # BaseApp instance - required by BaseSkill
                 app_id: str,
                 skill_id: str,
                 skill_name: str,  # Changed from 'name' to match BaseSkill
                 skill_description: str,  # Changed from 'description' to match BaseSkill
                 full_model_reference: Optional[str] = None, # From skill's app.yml definition
                 pricing_config: Optional[Dict[str, Any]] = None,    # From skill's app.yml definition
                 celery_producer: Optional[Celery] = None,  # Added to match BaseSkill
                 # This is for AskSkill's specific operational defaults from its 'default_config' block in app.yml
                 skill_operational_defaults: Optional[Dict[str, Any]] = None
                 ):
        # Call BaseSkill constructor with all required parameters
        super().__init__(
            app=app,
            app_id=app_id,
            skill_id=skill_id,
            skill_name=skill_name,
            skill_description=skill_description,
            full_model_reference=full_model_reference,
            pricing_config=pricing_config,
            celery_producer=celery_producer
        )
        
        self.parsed_default_config: Optional[AskSkillDefaultConfig] = None
        if skill_operational_defaults:
            try:
                self.parsed_default_config = AskSkillDefaultConfig(**skill_operational_defaults)
                logger.info(f"AskSkill '{self.skill_name}' loaded with operational_defaults successfully.")
                logger.debug(f"AskSkill '{self.skill_name}' operational_defaults: {self.parsed_default_config.model_dump_json(indent=2)}")
            except Exception as e:
                logger.error(f"Error parsing skill_operational_defaults for AskSkill '{self.skill_name}': {e}. Config was: {skill_operational_defaults}", exc_info=True)
                # Decide if this should be a fatal error for the skill
        
        # Example of accessing parsed config:
        # if self.parsed_default_config and self.parsed_default_config.default_llms:
        #     logger.debug(f"AskSkill preprocessing model: {self.parsed_default_config.default_llms.preprocessing_model}")


    async def execute(self, request: UnifiedAskRequest) -> Union[AskSkillResponse, StreamingResponse, OpenAICompletionResponse]:
        """
        Handles a user's request to the AI, initiating asynchronous processing.
        This method supports both internal format (AskSkillRequest) and OpenAI format (OpenAICompletionRequest).
        """
        # Detect request format and handle accordingly
        if isinstance(request, OpenAICompletionRequest):
            logger.info(f"AskSkill executed with OpenAI format: {len(request.messages)} messages, stream={request.stream}")
            return await self._handle_openai_request(request)
        elif isinstance(request, AskSkillRequest):
            logger.info(f"AskSkill executed with internal format for chat_id: {request.chat_id}, message_id: {request.message_id}")
            return await self._handle_internal_request(request)
        else:
            logger.error(f"AskSkill received unknown request type: {type(request)}")
            raise HTTPException(status_code=400, detail="Invalid request format. Expected AskSkillRequest or OpenAICompletionRequest.")

    async def _handle_internal_request(self, request: AskSkillRequest) -> AskSkillResponse:
        """
        Handle requests in the original internal format (from WebSocket/web app).
        """
        from backend.shared.python_utils.active_input_authority import remove_untrusted_active_input

        request = remove_untrusted_active_input(request)
        # Prepare task arguments matching the expected signature:
        # process_ai_skill_ask_task(self, request_data_dict: dict, skill_config_dict: dict)
        request_data_dict = request.model_dump(exclude_none=True)
        # `memory_catalog` is excluded from dumps (it never reaches logs or caches),
        # but the task needs it to select personal Memories. Forward the body-free
        # metadata snapshot, as the app-settings-memories continuation already does;
        # without it a first-turn request silently loses every personal Memory.
        if request.memory_catalog:
            from backend.apps.ai.processing.rule_context import memory_catalog_snapshot
            request_data_dict["memory_catalog"] = memory_catalog_snapshot(request.memory_catalog)
        skill_config_dict = self.parsed_default_config.model_dump() if self.parsed_default_config else {}

        if not self.celery_producer:
            logger.error(f"Celery producer not available in AskSkill '{self.skill_name}'. Cannot dispatch task.")
            await notify_chat_failure(
                f"{request.chat_id}:{request.message_id}",
                stage="dispatch",
                category="unexpected_error",
            )
            raise HTTPException(status_code=500, detail="AI processing service (Celery producer) is not configured correctly.")

        task_id = None
        try:
            # Use the shared Celery app from celery_config and import the task directly
            # This ensures we use the registered task object, which is more reliable than send_task
            from backend.apps.ai.tasks.ask_skill_task import process_ai_skill_ask_task

            # Use apply_async on the registered task object instead of send_task
            # This is the recommended approach per Celery docs when you have access to the task object
            # It ensures proper routing and task registration
            # Explicitly set exchange and routing_key to match the queue declaration in celery_config.py
            # This ensures the task is routed to the correct queue and consumed by app-ai-worker, not app-web-worker
            from backend.shared.python_utils.volatile_embed_authority import (
                MAIN_HEADER, active_authenticated_volatile_ai, make_main_header,
            )
            dispatch_task_id = (request.recovery_task_id or request.legacy_cutover_task_id
                                or request.volatile_dispatch_task_id or str(uuid.uuid4()))
            from backend.shared.python_utils.recent_work_summary_cache import PRIVATE_CONTEXT_FIELDS
            from backend.shared.python_utils.recent_work_summary_client import seal_private_context_payload
            request_data_dict.update({key: getattr(request, key) for key in PRIVATE_CONTEXT_FIELDS
                                      if getattr(request, key, None)})
            try:
                request_data_dict = await seal_private_context_payload(request_data_dict, request_id=dispatch_task_id)
            except RuntimeError:
                logger.warning("Transient private context unavailable; continuing without optional references.")
                request_data_dict = {key: value for key, value in request_data_dict.items() if key not in PRIVATE_CONTEXT_FIELDS}
            request.agentic_context_ref = request_data_dict.get("agentic_context_ref")
            request.agentic_context_request_id = request_data_dict.get("agentic_context_request_id")
            request.agentic_context_turn_id = request_data_dict.get("agentic_context_turn_id")

            if (request.legacy_cutover_task_id and not request.is_sub_chat
                    and not any((
                        request.is_sub_chat_continuation,
                        request.is_focus_mode_continuation,
                        request.is_app_settings_memories_continuation,
                        request.is_connected_account_permission_continuation,
                        request.is_async_skill_continuation,
                    ))):
                from backend.shared.python_utils.embed_producer_dispatch import bind_task_invocation
                from backend.core.api.app.services.chat_recovery_service import ChatRecoveryService
                from backend.core.api.app.services.directus import DirectusService
                ordinary_binding = bind_task_invocation(
                    task_name="apps.ai.tasks.skill_ask",
                    task_uuid=dispatch_task_id,
                    args=[],
                    kwargs={
                        "request_data_dict": request_data_dict,
                        "skill_config_dict": skill_config_dict,
                    },
                )
                ordinary_directus = DirectusService()
                try:
                    ordinary_bound = await ChatRecoveryService(ordinary_directus).execute(
                        "bind_ordinary_legacy_dispatch", {
                            "protocol_version": 1,
                            "task_identity": request.legacy_cutover_task_id,
                            "actor_user_id": request.user_id,
                            "hashed_user_id": request.user_id_hash,
                            "chat_id": request.chat_id,
                            "first_message_id": request.message_id,
                            "hashed_team_id": request.team_id_hash,
                            "broker_task_id": dispatch_task_id,
                            "dispatch_binding": ordinary_binding,
                        },
                    )
                finally:
                    await ordinary_directus.close()
                disposition = ordinary_bound.get("status")
                if (ordinary_bound.get("idempotent") is True
                        and ordinary_bound.get("enqueue_allowed") is False
                        and ordinary_bound.get("task_identity") == request.legacy_cutover_task_id
                        and ((ordinary_bound.get("bound") is True
                              and disposition in {"CLAIMED", "COMPLETED"})
                             or (ordinary_bound.get("bound") is False
                                 and disposition == "CANONICAL_PRESENT"))):
                    # Authority and the immutable broker binding were checked
                    # before recognizing this exact retry. Do not enqueue again.
                    return AskSkillResponse(
                        task_id=dispatch_task_id, status="already_dispatched",
                        message="Existing request acknowledged.",
                    )
                if (ordinary_bound.get("bound") is not True
                        or ordinary_bound.get("enqueue_allowed") is not True):
                    raise HTTPException(
                        status_code=409,
                        detail="Legacy turn is already claimed or its broker binding changed",
                    )
            principal = active_authenticated_volatile_ai.get()
            headers = {}
            if request.is_incognito or (request.is_external and not request.recovery_task_id):
                if request.is_anonymous:
                    # Anonymous policy has no detached artifact skills.
                    if principal is not None:
                        raise ValueError("Anonymous AI cannot borrow volatile authority")
                else:
                    if principal is None:
                        raise ValueError("Authenticated volatile AI authority is missing")
                    expected_mode = "external" if request.is_external else "incognito"
                    if principal.mode != expected_mode:
                        raise ValueError("Volatile AI request mode mismatch")
                    headers[MAIN_HEADER] = make_main_header(
                        principal, owner_id=request.user_id,
                        owner_hash=request.user_id_hash, chat_id=request.chat_id,
                        message_id=request.message_id, main_task_id=dispatch_task_id,
                        hashed_team_id=request.team_id_hash,
                    )
            from backend.apps.ai.tasks.stage_one_task import (
                eligible_for_routing_lane, process_ai_stage_one_task,
            )
            use_routing_lane = eligible_for_routing_lane(request_data_dict)
            if request.voice_mode:
                from redis.exceptions import RedisError
                from backend.core.api.app.services.cache import CacheService
                from backend.shared.python_utils.fast_voice_settings import fast_voice_model
                from backend.shared.python_utils.voice_call_admission import require_active_voice_dispatch

                if fast_voice_model():
                    try:
                        binding = await require_active_voice_dispatch(CacheService(), request)
                    except (ValueError, RuntimeError, RedisError) as error:
                        logger.info("Using ordinary routing for a voice turn: %s", type(error).__name__)
                    else:
                        # The main worker still runs the complete preprocessor.
                        # A second broker hop would put routing in front of the opener.
                        if binding and binding.spoken:
                            use_routing_lane = False
            dispatch = process_ai_stage_one_task if use_routing_lane else process_ai_skill_ask_task
            from backend.shared.python_utils import turn_timeline

            timeline_turn = {"turn_id": turn_timeline.request_turn_id(request), "user_id": request.user_id}
            turn_timeline.mark("api_dispatch_start", **timeline_turn)
            dispatch_kwargs = {"request_data_dict": request_data_dict,
                               "skill_config_dict": skill_config_dict}
            queue = "app_ai_routing" if use_routing_lane else "app_ai"
            if use_routing_lane:
                dispatch_kwargs["inference_task_id"] = dispatch_task_id
            else:
                from backend.apps.ai.tasks.warm_project_turn import (
                    WARM_PROJECT_BROKER_FALLBACK_HEADER, try_warm_project_dispatch,
                )

                direct = await try_warm_project_dispatch(request, dispatch_task_id, dispatch_kwargs, timeline_turn)
                turn_timeline.mark({True: "api_warm_claimed", False: "api_warm_declined"}.get(direct, "api_warm_ineligible"),
                                   **timeline_turn)
                if direct is True:
                    logger.info("[project_warm_session] direct durable claim task=%s", dispatch_task_id)
                    return AskSkillResponse(task_id=dispatch_task_id)
                if direct is False:
                    headers[WARM_PROJECT_BROKER_FALLBACK_HEADER] = True
            dispatch.apply_async(
                kwargs=dispatch_kwargs, queue=queue, exchange=queue, routing_key=queue,
                task_id=f"{dispatch_task_id}:routing" if use_routing_lane else dispatch_task_id,
                headers=headers,
            )
            turn_timeline.mark("api_queued_routing" if use_routing_lane else "api_queued_main", **timeline_turn)
            # All client, cancellation, billing and durable identities remain main's ID.
            task_id = dispatch_task_id
            logger.info(f"Celery task 'apps.ai.tasks.skill_ask' dispatched by AskSkill with ID: {task_id} for message_id: {request.message_id} to queue 'app_ai'.")
        except (HTTPException, ChatRecoveryProtocolError):
            raise
        except Exception as e:
            logger.error(f"AskSkill failed to dispatch Celery task 'apps.ai.tasks.skill_ask': {e}", exc_info=True)
            await notify_chat_failure(
                f"{request.chat_id}:{request.message_id}",
                stage="dispatch",
                category="unexpected_error",
            )
            # It's important to ensure the broker is reachable from the app-ai container.
            # Check CELERY_BROKER_URL env var in app-ai's docker-compose service definition.
            raise HTTPException(status_code=500, detail="Failed to initiate AI processing via AskSkill. Ensure Celery broker is reachable.")

        return AskSkillResponse(task_id=task_id)

    async def _handle_openai_request(self, request: OpenAICompletionRequest) -> Union[StreamingResponse, OpenAICompletionResponse]:
        """
        Handle requests in OpenAI format (from REST API/CLI).
        Transform to internal format and process, then return OpenAI-compatible response.
        """
        # Log the incoming request context fields for debugging
        logger.info(f"[HANDLE_OPENAI] ctx_user_id={request.ctx_user_id}, ctx_external_request={request.ctx_external_request}")
        if hasattr(request, 'model_extra') and request.model_extra:
            logger.info(f"[HANDLE_OPENAI] model_extra keys: {list(request.model_extra.keys())}")
        
        # Transform OpenAI request to internal AskSkillRequest format
        internal_request = await self._transform_openai_to_internal(request)

        if request.stream:
            from backend.shared.python_utils.volatile_embed_authority import (
                active_authenticated_volatile_ai,
            )
            principal = active_authenticated_volatile_ai.get()
            # Handle streaming response
            return StreamingResponse(
                self._stream_openai_response_with_authority(
                    internal_request, request, principal,
                ),
                media_type="text/plain",
                headers={"Cache-Control": "no-cache", "Connection": "keep-alive"}
            )
        else:
            # Handle non-streaming response
            return await self._handle_openai_sync_response(internal_request, request)

    async def _stream_openai_response_with_authority(
        self, internal_request: AskSkillRequest, request: OpenAICompletionRequest,
        principal: Any,
    ):
        """Retain the authenticated REST principal until lazy streaming dispatch."""
        from backend.shared.python_utils.volatile_embed_authority import (
            active_authenticated_volatile_ai,
        )
        stream = self._stream_openai_response(internal_request, request)
        try:
            while True:
                # Never retain a ContextVar token across yield: an interrupted
                # SSE iterator can be closed by a different asyncio context.
                token = active_authenticated_volatile_ai.set(principal)
                try:
                    chunk = await anext(stream)
                except StopAsyncIteration:
                    return
                finally:
                    active_authenticated_volatile_ai.reset(token)
                yield chunk
        finally:
            token = active_authenticated_volatile_ai.set(principal)
            try:
                await stream.aclose()
            finally:
                active_authenticated_volatile_ai.reset(token)

    async def _transform_openai_to_internal(self, openai_request: OpenAICompletionRequest) -> AskSkillRequest:
        """
        Transform OpenAI-compatible request to internal AskSkillRequest format.
        Generates required IDs and converts message format.
        
        If _user_id is provided (from API key authentication), uses the real user ID
        for proper cache lookups and billing. Otherwise falls back to synthetic user.
        """
        # Generate required IDs for stateless operation
        chat_id = (
            openai_request.ctx_chat_id
            if openai_request.is_anonymous and openai_request.ctx_chat_id
            else (f"openai-{uuid.uuid4()}" if not openai_request.is_incognito else "incognito")
        )
        message_id = (
            openai_request.ctx_message_id
            if openai_request.is_anonymous and openai_request.ctx_message_id
            else f"msg-{uuid.uuid4()}"
        )
        
        # Use real user ID from API authentication if available, otherwise use synthetic user
        # The _user_id is injected by the external API handler from the API key's authenticated user
        # We check multiple ways to access it: via the aliased field and via model_extra
        api_user_id = openai_request.ctx_user_id
        
        # Also check model_extra in case the alias didn't work (Pydantic v2 behavior can vary)
        if not api_user_id and hasattr(openai_request, 'model_extra') and openai_request.model_extra:
            api_user_id = openai_request.model_extra.get('_user_id')
            logger.info(f"[TRANSFORM] Retrieved _user_id from model_extra: {api_user_id}")
        
        # Log what we found for debugging
        extra_keys = list(openai_request.model_extra.keys()) if hasattr(openai_request, 'model_extra') and openai_request.model_extra else []
        logger.info(f"[TRANSFORM] ctx_user_id={openai_request.ctx_user_id}, model_extra keys={extra_keys}")
        
        if api_user_id:
            user_id = api_user_id
            logger.info(f"[TRANSFORM] Using authenticated user_id from API key: {user_id[:8]}...")
        else:
            user_id = "openai-api-user"  # Fallback for internal calls without API key context
            logger.info("[TRANSFORM] Using synthetic user_id (no API authentication context)")
        user_id_hash = hashlib.sha256(user_id.encode()).hexdigest()
        workflow_credit_allowance = None
        if openai_request.workflow_budget is not None:
            from backend.core.api.app.services.workflow_app_skill_adapter import verify_workflow_ai_budget
            workflow_credit_allowance = verify_workflow_ai_budget(user_id, openai_request.workflow_budget)
            if not openai_request.workflow_ai or workflow_credit_allowance is None:
                raise ValueError("Invalid internal Workflow credit allowance")

        # Extract API key and device hashes if available
        api_key_hash = openai_request.ctx_api_key_hash
        device_hash = openai_request.ctx_device_hash
        api_key_name = openai_request.ctx_api_key_encrypted_name
        
        if not api_key_hash and hasattr(openai_request, 'model_extra') and openai_request.model_extra:
            api_key_hash = openai_request.model_extra.get('_api_key_hash')
        if not device_hash and hasattr(openai_request, 'model_extra') and openai_request.model_extra:
            device_hash = openai_request.model_extra.get('_device_hash')
        if not api_key_name and hasattr(openai_request, 'model_extra') and openai_request.model_extra:
            api_key_name = openai_request.model_extra.get('_api_key_name')

        # Convert OpenAI messages to internal message history format
        message_history = []
        current_time = int(time.time())

        for msg in openai_request.messages:
            ai_message = AIHistoryMessage(
                role=msg.role,
                content=msg.content,
                created_at=current_time,
                sender_name=msg.name or msg.role,
                category=None
            )
            message_history.append(ai_message)

        # Build internal request
        internal_request = AskSkillRequest(
            chat_id=chat_id,
            message_id=message_id,
            user_id=user_id,
            user_id_hash=user_id_hash,
            message_history=message_history,
            chat_has_title=bool(openai_request.anonymous_current_chat_title) if openai_request.is_anonymous else False,
            current_chat_title=openai_request.anonymous_current_chat_title if openai_request.is_anonymous else None,
            current_chat_summary=openai_request.anonymous_current_chat_summary if openai_request.is_anonymous else None,
            current_chat_summary_v=1 if openai_request.is_anonymous and openai_request.anonymous_current_chat_summary else None,
            current_chat_metadata_v=1 if openai_request.is_anonymous and openai_request.anonymous_current_chat_summary else None,
            is_incognito=openai_request.is_incognito or False,
            is_anonymous=openai_request.is_anonymous or False,
            anonymous_reservation_id=openai_request.anonymous_reservation_id,
            is_external=True,  # This is an external OpenAI-compatible request
            mate_id=openai_request.mate_id,
            active_focus_id=openai_request.focus_mode,
            api_key_hash=api_key_hash,
            device_hash=device_hash,
            api_key_name=api_key_name,
            user_preferences={
                "default_ai_model_simple": openai_request.model,
                "default_ai_model_complex": openai_request.model,
                "provider": openai_request.provider,
                "temperature": openai_request.temperature,
                "max_tokens": openai_request.max_tokens,
                "top_p": openai_request.top_p,
                "frequency_penalty": openai_request.frequency_penalty,
                "presence_penalty": openai_request.presence_penalty,
                "stop": openai_request.stop,
                "apps_enabled": openai_request.apps_enabled,
                "language": openai_request.anonymous_system_language or "en" if openai_request.is_anonymous else "en",
                "allowed_apps": openai_request.allowed_apps,
                "workflow_ai": openai_request.workflow_ai,
                "workflow_credit_allowance": workflow_credit_allowance,
                "workflow_budget": openai_request.workflow_budget if workflow_credit_allowance is not None else None,
                "workflow_presentation_sources": openai_request.workflow_presentation_sources,
            }
        )

        return internal_request

    async def _stream_openai_response(self, internal_request: AskSkillRequest, openai_request: OpenAICompletionRequest):
        """
        Generator function for streaming OpenAI-compatible responses.
        Uses the existing Redis streaming infrastructure to provide real streaming.
        """
        completion_id = f"chatcmpl-{uuid.uuid4()}"
        created_timestamp = int(time.time())
        model_name = openai_request.model or "openmates-ai"
        task_id = None

        try:
            # Execute the internal request (this dispatches to Celery)
            internal_response = await self._handle_internal_request(internal_request)
            task_id = internal_response.task_id

            # Send initial streaming response
            initial_chunk = OpenAIStreamResponse(
                id=completion_id,
                created=created_timestamp,
                model=model_name,
                choices=[
                    OpenAIStreamChoice(
                        index=0,
                        delta=OpenAIDelta(role="assistant", content=""),
                        finish_reason=None
                    )
                ]
            )

            yield f"data: {initial_chunk.model_dump_json(exclude_none=True)}\n\n"

            # Subscribe to Redis stream for real-time updates
            redis_channel = f"chat_stream::{internal_request.chat_id}"

            # Import cache service
            from backend.core.api.app.services.cache import CacheService
            cache_service = CacheService()

            # Pre-fetch user_vault_key_id for embed resolution later
            user_vault_key_id = await cache_service.get_user_vault_key_id(internal_request.user_id)
            if not user_vault_key_id:
                logger.warning(f"Could not fetch vault_key_id for user {internal_request.user_id} during stream. Embeds will be unresolved.")

            # Collect all content to extract embeds at the end
            full_response_content = ""

            # Listen to Redis stream
            async for chunk_info in self._listen_to_redis_stream(cache_service, redis_channel, task_id):
                if chunk_info["type"] == "content":
                    chunk_data = chunk_info["content"]
                    # Track full content for embed extraction
                    full_response_content += chunk_data

                    # Text content chunk
                    content_chunk = OpenAIStreamResponse(
                        id=completion_id,
                        created=created_timestamp,
                        model=chunk_info.get("model_name") or model_name,
                        choices=[
                            OpenAIStreamChoice(
                                index=0,
                                delta=OpenAIDelta(content=chunk_data),
                                finish_reason=None
                            )
                        ]
                    )
                    yield f"data: {content_chunk.model_dump_json(exclude_none=True)}\n\n"
                
                elif chunk_info["type"] in ["final", "error"]:
                    # Final chunk or error marker
                    is_error = chunk_info["type"] == "error"
                    actual_model_name = chunk_info.get("model_name") or model_name
                    final_full_content = chunk_info.get("full_content")
                    if isinstance(final_full_content, str):
                        full_response_content = final_full_content

                    # Extract embeds after streaming is complete
                    embeds_content = chunk_info.get("anonymous_embeds") or await self._extract_and_resolve_embeds(
                        full_response_content,
                        internal_request.chat_id,
                        user_vault_key_id,
                        **({"user_id_hash": internal_request.user_id_hash} if user_vault_key_id else {}),
                    )

                    # Send embeds as additional data if found
                    if embeds_content:
                        embed_chunk = OpenAIStreamResponse(
                            id=completion_id,
                            created=created_timestamp,
                            model=actual_model_name,
                            choices=[
                                OpenAIStreamChoice(
                                    index=0,
                                    delta=OpenAIDelta(embeds=embeds_content),
                                    finish_reason=None
                                )
                            ]
                        )
                        yield f"data: {embed_chunk.model_dump_json(exclude_none=True)}\n\n"

                    if is_error and chunk_info.get("failure_reason") not in EXPECTED_REJECTIONS:
                        await notify_chat_failure(
                            f"{internal_request.chat_id}:{internal_request.message_id}",
                            stage="inference",
                            category="processing_error",
                        )

                    # Send final chunk with stop reason and usage
                    prompt_tokens = chunk_info.get("prompt_tokens")
                    completion_tokens = chunk_info.get("completion_tokens")
                    user_input_tokens = chunk_info.get("user_input_tokens") or 0
                    system_prompt_tokens = chunk_info.get("system_prompt_tokens") or 0
                    total_credits = chunk_info.get("total_credits")
                    
                    usage_data = None
                    if prompt_tokens is not None and completion_tokens is not None:
                        # CRITICAL: Ensure consistency between prompt_tokens and breakdown
                        # We adjust system_prompt_tokens (not user_input_tokens) to absorb overhead
                        # because users can see their input but not the system prompt, so keeping
                        # user_input_tokens close to what they typed is more intuitive.
                        if prompt_tokens > 0:
                            calculated_sum = user_input_tokens + system_prompt_tokens
                            if calculated_sum != prompt_tokens:
                                old_system_prompt = system_prompt_tokens
                                system_prompt_tokens = max(0, prompt_tokens - user_input_tokens)
                                logger.info(f"OPENAI_STREAM: Adjusted system_prompt_tokens from {old_system_prompt} to {system_prompt_tokens} to match prompt_tokens {prompt_tokens} (user_input={user_input_tokens})")

                        usage_data = OpenAIUsage(
                            prompt_tokens=prompt_tokens,
                            completion_tokens=completion_tokens,
                            total_tokens=prompt_tokens + completion_tokens,
                            user_input_tokens=user_input_tokens,
                            system_prompt_tokens=system_prompt_tokens,
                            total_credits=total_credits
                        )

                    final_chunk = OpenAIStreamResponse(
                        id=completion_id,
                        created=created_timestamp,
                        model=actual_model_name,
                        choices=[
                            OpenAIStreamChoice(
                                index=0,
                                delta=OpenAIDelta(),
                                finish_reason="error" if is_error else "stop"
                            )
                        ],
                        usage=usage_data,
                        full_content=full_response_content,
                        failure_reason=chunk_info.get("failure_reason") if is_error else None,
                        anonymous_metadata=chunk_info.get("anonymous_metadata") if internal_request.is_anonymous else None,
                    )
                    yield f"data: {final_chunk.model_dump_json(exclude_none=True)}\n\n"
                    yield "data: [DONE]\n\n"
                    break

        except Exception as e:
            logger.error(f"Error in OpenAI streaming response: {e}", exc_info=True)
            await notify_chat_failure(
                f"{internal_request.chat_id}:{internal_request.message_id}",
                stage="streaming",
                category="delivery_error",
            )
            error_chunk = OpenAIStreamResponse(
                id=completion_id,
                created=created_timestamp,
                model=model_name,
                choices=[
                    OpenAIStreamChoice(
                        index=0,
                        delta=OpenAIDelta(content=f"Error: {str(e)}"),
                        finish_reason="error"
                    )
                ]
            )
            yield f"data: {error_chunk.model_dump_json(exclude_none=True)}\n\n"
            yield "data: [DONE]\n\n"

    async def _listen_to_redis_stream(self, cache_service, redis_channel: str, task_id: str):
        """
        Listen to Redis stream for real-time updates from the Celery task.
        Uses the same infrastructure as WebSocket streaming.
        Yields chunk dictionaries as they arrive and monitors task completion.
        """
        import json

        logger.info(f"DEBUG_STREAM: Listening to Redis stream: {redis_channel} for task: {task_id}")

        # Track task completion and content
        task_completed = False
        full_content = ""

        try:
            # cache_base reconnects indefinitely, so bound the total wait to the
            # worker hard limit plus the terminal-frame delivery grace period.
            subscription = cache_service.subscribe_to_channel(redis_channel).__aiter__()
            loop = asyncio.get_running_loop()
            deadline = loop.time() + OPENAI_STREAM_COMPLETION_TIMEOUT_SECONDS
            while True:
                try:
                    message = await asyncio.wait_for(
                        anext(subscription),
                        timeout=max(0.001, deadline - loop.time()),
                    )
                except StopAsyncIteration:
                    break
                except TimeoutError as exc:
                    raise RuntimeError(
                        "AI stream timed out before receiving a terminal frame"
                    ) from exc
                if message is None:
                    continue

                try:
                    # Parse the Redis message
                    data = message.get("data", {})
                    if not isinstance(data, dict):
                        try:
                            data = json.loads(data) if isinstance(data, str) else data
                        except Exception:
                            pass

                    if isinstance(data, dict):
                        # Use standardized keys from stream_consumer.py
                        message_task_id = data.get("task_id", "")
                        
                        # Only process messages for our specific task
                        if message_task_id == task_id:
                            # Extract full content so far (standardized key in stream_consumer.py)
                            snapshot = data.get("full_content_so_far")
                            current_full_content = snapshot if isinstance(snapshot, str) else full_content
                            # Use standardized final marker key from stream_consumer.py
                            is_final = data.get("is_final_chunk", False)
                            is_error = data.get("error", False)
                            
                            logger.info(f"DEBUG_STREAM: Received chunk for task {task_id}. Length: {len(current_full_content)}, Final: {is_final}, Error: {is_error}")
                            
                            # Preserve standard OpenAI delta semantics only when
                            # the cumulative snapshot is a strict append. Prefix
                            # rewrites cannot be represented as a delta, so retain
                            # the new snapshot for the authoritative final frame.
                            if current_full_content != full_content:
                                if current_full_content.startswith(full_content):
                                    new_chunk = current_full_content[len(full_content):]
                                    if new_chunk:
                                        yield {"type": "content", "content": new_chunk}
                                full_content = current_full_content

                            if is_final or is_error:
                                logger.info(f"DEBUG_STREAM: Received {'error' if is_error else 'final'} marker for task: {task_id}. Total length: {len(full_content)}")
                                yield {
                                    "type": "error" if is_error else "final",
                                    "full_content": full_content,
                                    "model_name": data.get("model_name"),
                                    "prompt_tokens": data.get("prompt_tokens"),
                                    "completion_tokens": data.get("completion_tokens"),
                                    "user_input_tokens": data.get("user_input_tokens"),
                                    "system_prompt_tokens": data.get("system_prompt_tokens"),
                                    "total_credits": data.get("total_credits"),
                                    "category": data.get("category"),
                                    "anonymous_embeds": data.get("anonymous_embeds"),
                                    "anonymous_metadata": data.get("anonymous_metadata"),
                                    "failure_reason": data.get("failure_reason") if is_error else None,
                                }
                                task_completed = True
                                break

                except Exception as parse_e:
                    logger.debug(f"Redis message parse error: {parse_e}")
                    continue

                if task_completed:
                    break

            if not task_completed:
                raise RuntimeError("AI stream ended without a terminal frame")

        except Exception as e:
            logger.error(f"Error in Redis stream listener: {e}", exc_info=True)
            raise

        logger.info(f"DEBUG_STREAM: Finished listening to Redis stream for task: {task_id}, received {len(full_content)} characters")

    async def _handle_openai_sync_response(self, internal_request: AskSkillRequest, openai_request: OpenAICompletionRequest) -> OpenAICompletionResponse:
        """
        Handle non-streaming OpenAI-compatible response.
        Waits for the Celery task to complete the main response via Redis stream.
        
        For errors, raises HTTPException with OpenAI-compatible error format:
        {
            "error": {
                "message": "Error description",
                "type": "error_type",
                "param": null,
                "code": "error_code"
            }
        }
        """
        logger.info(f"OPENAI_SYNC: Starting sync response for chat {internal_request.chat_id}")
        completion_id = f"chatcmpl-{uuid.uuid4()}"
        created_timestamp = int(time.time())
        model_name = openai_request.model or "openmates-ai"
        task_id = None

        try:
            # Execute the internal request (this dispatches to Celery)
            internal_response = await self._handle_internal_request(internal_request)
            task_id = internal_response.task_id
            logger.info(f"OPENAI_SYNC: Task dispatched with ID {task_id}")

            # Collect all content by listening to the Redis stream
            redis_channel = f"chat_stream::{internal_request.chat_id}"

            # Import cache service
            from backend.core.api.app.services.cache import CacheService
            cache_service = CacheService()

            # Collect the full response content and usage metadata
            response_content = ""
            final_metadata = {}
            
            # Listen to Redis stream and return as soon as main processing is done
            logger.info(f"OPENAI_SYNC: Starting to listen to Redis channel {redis_channel}")
            async for chunk_info in self._listen_to_redis_stream(cache_service, redis_channel, task_id):
                if chunk_info["type"] == "content":
                    chunk_data = chunk_info["content"]
                    logger.info(f"OPENAI_SYNC: Received chunk data (len: {len(chunk_data)})")
                    response_content += chunk_data
                elif chunk_info["type"] in ["final", "error"]:
                    final_metadata = chunk_info
                    final_full_content = chunk_info.get("full_content")
                    if isinstance(final_full_content, str):
                        response_content = final_full_content

            logger.info(f"OPENAI_SYNC: Finished listening. Total content length: {len(response_content)}")

            # Pre-fetch user_vault_key_id for embed resolution
            user_vault_key_id = await cache_service.get_user_vault_key_id(internal_request.user_id)
            if not user_vault_key_id:
                logger.warning(f"OPENAI_SYNC: Could not fetch vault_key_id for user {internal_request.user_id}. Embeds will be unresolved.")

            # Use actual model name from worker if available
            actual_model_name = final_metadata.get("model_name") or model_name

            # Detect and handle errors in the response content
            # Error messages from the task are prefixed with "Error:" and are sent via Redis stream
            # These should be returned as proper OpenAI error responses, not as assistant messages
            if getattr(internal_request, "is_anonymous", False) and final_metadata.get("failure_reason") == "anonymous_usage_limit":
                raise HTTPException(status_code=429, detail={
                    "code": "anonymous_usage_limit", "signup_required": True,
                    "message": "The free allowance is unavailable or cannot cover this request. Create an account to keep using OpenMates.",
                })
            error_content = response_content.strip()
            if error_content.startswith("Error:"):
                # Extract the error message (remove "Error: " prefix)
                error_message = error_content[6:].strip() if len(error_content) > 6 else "An unexpected error occurred"
                logger.warning(f"OPENAI_SYNC: Detected error in response content: {error_message}")
                
                # Determine error type and code based on the error message
                # Map common error patterns to OpenAI error types
                error_type = "server_error"
                error_code = "internal_error"
                status_code = 500
                
                if "credit" in error_message.lower() or "balance" in error_message.lower():
                    error_type = "insufficient_quota"
                    error_code = "insufficient_credits"
                    status_code = 402  # Payment Required
                elif "user" in error_message.lower() and ("not found" in error_message.lower() or "identification" in error_message.lower()):
                    error_type = "authentication_error"
                    error_code = "user_not_found"
                    status_code = 401  # Unauthorized
                elif "rate limit" in error_message.lower():
                    error_type = "rate_limit_error"
                    error_code = "rate_limit_exceeded"
                    status_code = 429  # Too Many Requests
                elif "invalid" in error_message.lower():
                    error_type = "invalid_request_error"
                    error_code = "invalid_request"
                    status_code = 400  # Bad Request
                
                # Raise HTTPException with OpenAI-compatible error detail format
                # FastAPI will serialize this as JSON automatically
                raise HTTPException(
                    status_code=status_code,
                    detail={
                        "error": {
                            "message": error_message,
                            "type": error_type,
                            "param": None,
                            "code": error_code
                        }
                    }
                )

            # If no content was collected, provide a fallback message
            if not response_content.strip():
                logger.warning("OPENAI_SYNC: No content collected from stream!")
                response_content = "I'm processing your request. Please try again or check the task status if this persists."

            # Extract and resolve embed content for CLI/API users
            embeds_content = await self._extract_and_resolve_embeds(
                response_content, internal_request.chat_id, user_vault_key_id,
                **({"user_id_hash": internal_request.user_id_hash} if user_vault_key_id else {}),
            )

            # Create the assistant message
            assistant_message = OpenAIMessage(
                role="assistant",
                content=response_content
            )

            # Add embeds if any (OpenMates extension)
            if embeds_content:
                assistant_message.embeds = embeds_content

            # Calculate token counts - use actual counts from worker if available,
            # otherwise fallback to split-based estimation
            prompt_tokens = final_metadata.get("prompt_tokens")
            if prompt_tokens is None:
                prompt_tokens = sum(len(msg.content.split()) for msg in openai_request.messages)
            
            completion_tokens = final_metadata.get("completion_tokens")
            if completion_tokens is None:
                completion_tokens = len(response_content.split())
            
            total_credits = final_metadata.get("total_credits")
            user_input_tokens = final_metadata.get("user_input_tokens") or 0
            system_prompt_tokens = final_metadata.get("system_prompt_tokens") or 0
            category = final_metadata.get("category")

            # CRITICAL: Ensure that prompt_tokens matches user_input_tokens + system_prompt_tokens
            # Since prompt_tokens from the LLM provider is the absolute source of truth for total input,
            # and system_prompt_tokens/user_input_tokens are estimates, we adjust system_prompt_tokens
            # to absorb any difference (like tool definitions or formatting overhead).
            # We keep user_input_tokens close to the actual user input because users can see what
            # they typed but cannot see the system prompt, making this more intuitive.
            if prompt_tokens is not None and prompt_tokens > 0:
                calculated_sum = user_input_tokens + system_prompt_tokens
                if calculated_sum != prompt_tokens:
                    # Adjust system_prompt_tokens to absorb overhead (provider formatting, tool schemas, etc.)
                    # This keeps user_input_tokens close to what the user actually typed
                    old_system_prompt = system_prompt_tokens
                    system_prompt_tokens = max(0, prompt_tokens - user_input_tokens)
                    logger.info(f"OPENAI_SYNC: Adjusted system_prompt_tokens from {old_system_prompt} to {system_prompt_tokens} to match prompt_tokens {prompt_tokens} (user_input={user_input_tokens})")

            return OpenAICompletionResponse(
                id=completion_id,
                created=created_timestamp,
                model=actual_model_name,
                choices=[
                    OpenAIChoice(
                        index=0,
                        message=assistant_message,
                        finish_reason="stop"
                    )
                ],
                usage=OpenAIUsage(
                    prompt_tokens=prompt_tokens,
                    completion_tokens=completion_tokens,
                    total_tokens=prompt_tokens + completion_tokens,
                    user_input_tokens=user_input_tokens,
                    system_prompt_tokens=system_prompt_tokens,
                    total_credits=total_credits
                ),
                category=category
            )

        except HTTPException:
            # Re-raise HTTPExceptions as-is (including our OpenAI error format exceptions)
            raise
        except Exception as e:
            logger.error(f"OPENAI_SYNC: Error in OpenAI sync response: {e}", exc_info=True)
            await notify_chat_failure(
                f"{internal_request.chat_id}:{internal_request.message_id}",
                stage="streaming",
                category="delivery_error",
            )
            # Return proper OpenAI error format for unexpected exceptions
            raise HTTPException(
                status_code=500,
                detail={
                    "error": {
                        "message": f"Error processing request: {str(e)}",
                        "type": "server_error",
                        "param": None,
                        "code": "internal_error"
                    }
                }
            )

    async def _extract_and_resolve_embeds(
        self, response_content: str, chat_id: str, user_vault_key_id: Optional[str] = None,
        *, user_id_hash: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        """
        Extract and resolve embed content from response text.
        For API users, we need to provide the actual embed content, not just JSON references.
        """
        import re
        import json

        embeds_list = []

        try:
            # Pattern to match JSON code blocks with embed references
            # Matches ```json\n{ ... "embed_id": "..." ... }\n```
            # This version is more flexible to handle extra fields like app_id, skill_id, query, etc.
            json_block_pattern = r'```json\s*\n\s*(.*?)\s*\n\s*```'
            json_matches = re.findall(json_block_pattern, response_content, re.MULTILINE | re.DOTALL)

            if not json_matches:
                return embeds_list

            embed_ids = []
            for json_str in json_matches:
                try:
                    data = json.loads(json_str)
                    if isinstance(data, dict):
                        embed_id = data.get("embed_id")
                        if embed_id:
                            embed_ids.append(embed_id)
                    elif isinstance(data, list):
                        for item in data:
                            if isinstance(item, dict):
                                embed_id = item.get("embed_id")
                                if embed_id:
                                    embed_ids.append(embed_id)
                except json.JSONDecodeError:
                    continue

            if not embed_ids:
                return embeds_list

            # Server hydration is limited to this authenticated owner's chat.
            # EmbedService supplies cache -> database fallback and only decrypts
            # its supported Vault content; client-only ciphertext stays opaque.
            if not user_vault_key_id or not user_id_hash:
                return embeds_list
            from backend.core.api.app.services.cache import CacheService
            from backend.core.api.app.services.directus import DirectusService
            from backend.core.api.app.services.embed_service import EmbedService
            from backend.core.api.app.services.authored_result_service import authored_children_for_context
            from backend.core.api.app.utils.encryption import EncryptionService
            from toon_format import decode

            def format_embed(
                embed_id: str, embed_data: Dict[str, Any], embed_content: Dict[str, Any],
            ) -> Dict[str, Any]:
                """Keep existing API content conventions for each concrete type."""
                # Format embed for API response
                # Use structure from EmbedService and handle different types
                embed_type = embed_data.get("type") or embed_content.get("type", "unknown")

                resolved_embed = {
                    "id": embed_id,
                    "type": embed_type,
                    "content": "",
                    "metadata": {},
                    "title": embed_content.get("title") or embed_data.get("title", "Embedded Content")
                }

                # Handle different embed types to populate content and metadata
                if embed_type == "code":
                    # For code embeds, the actual code is in the "code" field
                    code_content = embed_content.get("code", "")
                    language = embed_content.get("language")
                    filename = embed_content.get("filename")

                    # Handle cases where language and filename are stuck in the code content
                    # Format: "language:filename\nCODE" or "language\nCODE" or "filename\nCODE"
                    if code_content and "\n" in code_content and (not language or not filename):
                        first_line, rest = code_content.split("\n", 1)
                        if ":" in first_line:
                            parsed_lang, parsed_filename = first_line.split(":", 1)
                            # Simple validation: language shouldn't have spaces and should be reasonably short
                            if parsed_lang and " " not in parsed_lang and len(parsed_lang) < 20:
                                language = parsed_lang.strip()
                                filename = parsed_filename.strip()
                                code_content = rest
                        elif not language and "." in first_line and " " not in first_line:
                            # Might be just a filename
                            filename = first_line.strip()
                            code_content = rest

                    resolved_embed["content"] = code_content
                    resolved_embed["metadata"] = {
                        "language": language or "",
                        "filename": filename or "",
                        "line_count": embed_content.get("line_count") or (len(code_content.splitlines()) if code_content else 0),
                        "status": embed_content.get("status") or embed_data.get("status")
                    }
                elif embed_type == "app_skill_use":
                    # For skill results, we might have multiple results
                    # If there's a single clear text-like result, use it as content
                    # Otherwise put everything into metadata
                    results = embed_content.get("results", [])
                    if results and isinstance(results, list) and len(results) == 1:
                        result = results[0]
                        # Try to find a sensible content field in the result
                        resolved_embed["content"] = result.get("content") or result.get("text") or ""

                    # Put all skill-related data into metadata
                    resolved_embed["metadata"] = {
                        "app_id": embed_content.get("app_id"),
                        "skill_id": embed_content.get("skill_id"),
                        "status": embed_content.get("status") or embed_data.get("status"),
                        "result_count": embed_content.get("result_count"),
                        "query": embed_content.get("query"),
                        "provider": embed_content.get("provider"),
                        "url": embed_content.get("url")
                    }
                    # Include the actual results in metadata if not too large
                    if results:
                        resolved_embed["metadata"]["results"] = results
                else:
                    # Fallback for other types
                    resolved_embed["content"] = embed_content.get("content", "")
                    resolved_embed["metadata"] = {k: v for k, v in embed_content.items() if k not in ["content", "type", "title"]}
                    if not resolved_embed["metadata"]:
                        resolved_embed["metadata"] = embed_content.get("metadata", {})

                # Add common fields if present
                if "url" in embed_content or "url" in embed_data:
                    resolved_embed["url"] = embed_content.get("url") or embed_data.get("url")
                if "thumbnail" in embed_content or "thumbnail" in embed_data:
                    resolved_embed["thumbnail"] = embed_content.get("thumbnail") or embed_data.get("thumbnail")
                return resolved_embed

            service = EmbedService(CacheService(), DirectusService(), EncryptionService())
            chat_hash = hashlib.sha256(chat_id.encode()).hexdigest()
            seen = set()
            for embed_id in dict.fromkeys(value for value in embed_ids if isinstance(value, str) and value):
                if embed_id in seen:
                    continue
                try:
                    embed_data = await service._get_embed_record(embed_id, "API_EMBED")
                    if not isinstance(embed_data, dict):
                        embeds_list.append({
                            "id": embed_id, "type": "placeholder", "content": "Embed content is unavailable.",
                            "metadata": {}, "error": "Content not found",
                        })
                        seen.add(embed_id)
                        continue
                    # Identity comes from the outer stored record, never the
                    # model-authored content. EmbedService preserves those fields.
                    if embed_data.get("hashed_user_id") != user_id_hash:
                        continue
                    if (embed_data.get("chat_id") not in (None, chat_id)
                            or embed_data.get("hashed_chat_id") not in (None, chat_hash)
                            or not (embed_data.get("chat_id") == chat_id
                                    or embed_data.get("hashed_chat_id") == chat_hash)):
                        continue
                    toon = await service._get_cached_embed_toon(embed_id, user_vault_key_id, "API_EMBED")
                    embed_content = decode(toon) if toon else None
                    if not isinstance(embed_content, dict):
                        continue
                    if embed_data.get("type") != "authored_results":
                        embeds_list.append(format_embed(embed_id, embed_data, embed_content))
                        seen.add(embed_id)
                        continue

                    # Expand one validated level only. The helper enforces the
                    # parent, owner, chat, status and admitted child-kind identity.
                    children = await authored_children_for_context(
                        service, embed_id, user_vault_key_id=user_vault_key_id, log_prefix="API_EMBED",
                    )
                    accepted = {child_id for child_id, _ in children}
                    carrier = {key: value for key, value in embed_content.items() if key not in {
                        "source_json", "bindings", "local_bindings", "local_ids", "local_id_map",
                    }}
                    carrier["embed_ids"] = [child_id for child_id in carrier.get("embed_ids", [])
                                            if child_id in accepted]
                    if isinstance(carrier.get("member_ids"), list):
                        carrier["member_ids"] = [m for m in carrier["member_ids"] if m in accepted]
                    carrier["items"] = [item for item in carrier.get("items", [])
                                        if isinstance(item, dict) and item.get("embed_id") in accepted]
                    if isinstance(carrier.get("view"), dict):
                        carrier["view"] = {**carrier["view"], "embeds": [
                            child_id for child_id in carrier["view"].get("embeds", []) if child_id in accepted
                        ]}
                    embeds_list.append(format_embed(embed_id, embed_data, carrier))
                    seen.add(embed_id)
                    for child_id, child_toon in children:
                        if child_id in seen:
                            continue
                        child_content = decode(child_toon)
                        if not isinstance(child_content, dict):
                            continue
                        embeds_list.append(format_embed(child_id, child_content, child_content))
                        seen.add(child_id)
                except Exception:
                    logger.error("Error resolving API embed %s", embed_id, exc_info=True)

        except Exception as e:
            logger.error(f"Error in _extract_and_resolve_embeds: {e}", exc_info=True)

        return embeds_list

    # Override get_metadata if you need to customize what BaseSkill provides,
    # or to add skill-specific metadata not covered by app.yml fields.
    # For now, the default BaseSkill.get_metadata() should be sufficient if app.yml is well-defined.
