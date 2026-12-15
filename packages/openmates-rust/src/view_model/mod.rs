//! Typed view-model boundary of the shared client core: plain owned records,
//! commands and events that a shell (terminal UI, Apple through UniFFI, web)
//! exchanges with the core instead of `serde_json::Value`, the chat list
//! order, and (native) the actor that serves the commands.
//!
//! This is the shared-core side of the "View model" section in
//! `docs/plans/apple-client-core-migration/a2-design.md` (lanes L6a records
//! and events, L6b actor, L7 chat window). Conversions are fallible; the
//! actor serves `Start`, the boot sync, `RefreshChats`, `SwitchTeam`,
//! `Logout`, `OpenChat`, `LoadOlder`, `CloseChat`, `MarkRead` and live window
//! updates, and bridges `Send` and `Cancel` to its shell host
//! (`ViewHost::bridge`).
//!
//! Records contain only `String`, integers, `bool`, `Vec`, `Option` and enums so
//! they can be exported through UniFFI without redesign.
//!
//! Temporary strangler seam (removed when A5/A6 move the remaining features
//! into the core): socket frames the core does not own pass through to the
//! shell (`socket_frames.rs`, `socket_passthrough.rs`, `unowned_flows.rs`),
//! and a shell drafts sync asks the core for server draft versions
//! (`draft_versions.rs`).
#[cfg(not(target_arch = "wasm32"))]
mod actor;
#[cfg(not(target_arch = "wasm32"))]
mod actor_flows;
#[cfg(not(target_arch = "wasm32"))]
mod actor_host;
mod arrange;
#[cfg(not(target_arch = "wasm32"))]
mod chat_actions;
#[cfg(not(target_arch = "wasm32"))]
mod consent_answer;
mod convert;
#[cfg(not(target_arch = "wasm32"))]
mod draft_flows;
#[cfg(not(target_arch = "wasm32"))]
mod draft_versions;
mod draft_view;
#[cfg(not(target_arch = "wasm32"))]
mod project_documents;
#[cfg(not(target_arch = "wasm32"))]
mod project_checks;
#[cfg(not(target_arch = "wasm32"))]
mod stored_memory_request;
#[cfg(not(target_arch = "wasm32"))]
mod project_specifications;
#[cfg(not(target_arch = "wasm32"))]
mod project_timeline;
#[cfg(not(target_arch = "wasm32"))]
mod project_ops;
#[cfg(not(target_arch = "wasm32"))]
mod queued_revision;
#[cfg(not(target_arch = "wasm32"))]
mod edit_request;
#[cfg(not(target_arch = "wasm32"))]
mod enrich;
mod error;
mod events;
#[cfg(not(target_arch = "wasm32"))]
mod first_page;
#[cfg(not(target_arch = "wasm32"))]
mod live_turns;
mod metadata;
mod records;
#[cfg(not(target_arch = "wasm32"))]
mod send_flows;
#[cfg(not(target_arch = "wasm32"))]
mod send_relay;
#[cfg(not(target_arch = "wasm32"))]
mod send_request;
#[cfg(not(target_arch = "wasm32"))]
mod send_stream;
#[cfg(not(target_arch = "wasm32"))]
mod send_turn;
mod socket_frames;
mod socket_passthrough;
#[cfg(not(target_arch = "wasm32"))]
mod unowned_flows;
#[cfg(not(target_arch = "wasm32"))]
mod window;
#[cfg(not(target_arch = "wasm32"))]
mod window_flows;
#[cfg(not(target_arch = "wasm32"))]
mod startup_opened;
#[cfg(not(target_arch = "wasm32"))]
mod modified_chat_page;

#[cfg(not(target_arch = "wasm32"))]
pub use actor::{RevocationHandle, ViewCore};
#[cfg(not(target_arch = "wasm32"))]
pub use actor_flows::{boot_sync, handle, logout, refresh_chats, start, switch_team};
#[cfg(not(target_arch = "wasm32"))]
pub use actor_host::{ListRecovery, ViewHost, ViewSink};
pub use arrange::{
    SAVED_ITEM_ID_PREFIX, arrange_chat_list, arrange_chat_list_at, place_home_entries,
};
/// Chat and message actions: delete, edit, retry, fork, drafts, stop reply.
#[cfg(not(target_arch = "wasm32"))]
pub use chat_actions::{
    clear_draft, delete_chat, delete_message, edit_message, fork_chat, retry_turn, save_draft,
    stop_reply,
};
/// Create a new empty document, sheet, slide deck or code file in a Project.
#[cfg(not(target_arch = "wasm32"))]
pub use project_documents::create_project_document;
/// Project timeline page and whole-commit restore.
#[cfg(not(target_arch = "wasm32"))]
pub use project_timeline::{project_timeline, restore_project_commit};
/// Project Checks: list, show, start a run, confirm a human source.
#[cfg(not(target_arch = "wasm32"))]
pub use project_checks::{
    project_check_confirm_human, project_check_show, project_check_start_run, project_checks_list,
};
/// Project Specifications: list, open with revisions, approve one revision.
#[cfg(not(target_arch = "wasm32"))]
pub use project_specifications::{
    project_specification_approve, project_specification_open, project_specifications_list,
};
/// Undo an assistant-created Project; run or inspect a Project source.
#[cfg(not(target_arch = "wasm32"))]
pub use project_ops::{
    RemoteRefusal, git_commit, git_land, git_status, run_remote_command, undo_created_project,
};
/// Revise or steer a queued follow-up of a running reply.
#[cfg(not(target_arch = "wasm32"))]
pub use queued_revision::revise_queued_message;
/// Answer a consent request a running turn showed.
#[cfg(not(target_arch = "wasm32"))]
pub use consent_answer::ConsentAnswerer;
/// Find and answer a stored, unanswered memory request after its turn ended.
#[cfg(not(target_arch = "wasm32"))]
pub use stored_memory_request::{
    StoredMemoryAnswer, StoredMemoryRequestView, answer_stored_memory_request,
    pending_memory_request,
};
pub use convert::{
    chat_list_row_from_item, chat_window_from_cached, chat_window_from_chat, embed_ref_from_item,
    message_record_from_message, stream_event_from_update,
};
/// Read a chat's saved draft for its composer.
#[cfg(not(target_arch = "wasm32"))]
pub use draft_flows::draft;
#[cfg(not(target_arch = "wasm32"))]
pub use draft_versions::{DraftVersionQuery, ServerDraftVersion, draft_versions};
/// A decrypted composer draft (`draft`, `ViewEvent::DraftChanged`).
pub use draft_view::DraftView;
/// Edit a user message with per-turn options (embeds, PII, Project); the
/// reply streams beside the actor like `begin_send_with`.
#[cfg(not(target_arch = "wasm32"))]
pub use edit_request::begin_edit_with;
pub use error::{ViewErrorKind, ViewModelError};
pub use events::{AccessDenial, RequestId, SessionEvent, SyncPhase, ViewCommand, ViewEvent};
pub use metadata::{ChatRowMetadata, MessageMetadata, PiiMapping};
pub use records::{
    ChatListRow, ChatRowStatus, ChatWindowRecord, ChatWindowSource, EmbedRef, ListCompleteness,
    MessageRecord, MessageRole, MessageStatus, PiiRestoration, SendState, StreamEvent,
};
#[cfg(not(target_arch = "wasm32"))]
pub use send_flows::{SendCancelHandle, cancel_send, send};
/// A send with per-turn options (privacy, incognito, slug, reserved ids) and
/// its delivery receipt.
#[cfg(not(target_arch = "wasm32"))]
pub use send_request::{SendReceipt, SendTurnOptions, send_with};
/// A send whose reply streams beside the actor (admission on the actor, the
/// stream on the shell's task through a `ViewLease`).
#[cfg(not(target_arch = "wasm32"))]
pub use send_stream::{LeasedCore, TurnOwner, TurnStream, ViewLease, begin_send, begin_send_with};
pub use socket_frames::{
    CORE_AND_SHELL_EVENT_TYPES, CORE_EVENT_TYPES, SocketEventOwner, classify_socket_event,
    forwards_to_shell, shell_may_send,
};
pub use socket_passthrough::{
    INBOUND_BYTE_LIMIT, INBOUND_FRAME_LIMIT, OUTBOUND_QUEUE_LIMIT, OUTBOUND_SETTLE_TIMEOUT,
    UnownedFrameError, UnownedSocketItem,
};
pub(crate) use socket_passthrough::{OutboundFrame, SocketPassthrough};
#[cfg(not(target_arch = "wasm32"))]
pub use unowned_flows::UnownedFrameSender;
#[cfg(not(target_arch = "wasm32"))]
pub use window_flows::{close_chat, load_older, mark_read, open_chat, refresh_open_chat};
#[cfg(not(target_arch = "wasm32"))]
pub use modified_chat_page::load_more_chat_metadata;
#[cfg(not(target_arch = "wasm32"))]
pub use startup_opened::{hydrate_startup_chats, paint_startup_chat, refresh_startup_cohort, resume_startup_chat, switch_team_for_startup};

#[cfg(all(test, unix))]
mod actor_tests;
#[cfg(test)]
mod arrange_tests;
#[cfg(all(test, unix))]
mod chat_actions_tests;
#[cfg(all(test, unix))]
mod consent_answer_tests;
#[cfg(test)]
mod convert_tests;
#[cfg(all(test, unix))]
mod draft_flows_tests;
#[cfg(all(test, unix))]
mod draft_versions_tests;
#[cfg(all(test, unix))]
mod edit_request_tests;
#[cfg(test)]
mod events_tests;
#[cfg(all(test, unix))]
mod send_request_tests;
#[cfg(all(test, unix))]
mod send_stream_tests;
#[cfg(all(test, unix))]
mod send_tests;
#[cfg(test)]
mod socket_frames_tests;
#[cfg(all(test, unix))]
mod unowned_tests;
#[cfg(all(test, unix))]
mod window_tests;
