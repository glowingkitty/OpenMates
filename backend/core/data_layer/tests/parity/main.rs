//! Parity tests: each area sends the same requests to the pinned Directus extension and
//! to the Rust data layer on one full-schema database and compares responses and rows.
//!
//! The tests need the live stack the `rust-data-layer-parity` workflow starts, so every
//! test is `#[ignore]`; the workflow runs them with `--include-ignored --test-threads=1`.
//! Each area lives in its own module and uses only synthetic data.

mod support;

mod account_billing;
mod account_credentials;
mod account_deletion;
mod account_fixture;
mod account_mixed_writes;
mod account_safety;
mod account_unknown_fields;
mod billing_reconcile;
mod chat_inference_lifecycle;
mod chat_metadata_recovery;
mod chat_queue_revision;
mod chat_recovery_jobs;
mod chat_recovery_legacy;
mod chat_recovery_output_embed_ack;
mod chat_recovery_output_reads;
mod chat_recovery_outputs;
mod chat_recovery_outputs_success;
mod chat_recovery_producers;
mod chat_recovery_status;
mod chat_turn_admission;
mod chat_turn_admission_admit;
mod chat_turn_admission_jobs;
mod embed_revisions;
mod embed_version;
mod orchestrator_questions;
mod project_chat_links;
mod storage_billing;
mod storage_billing_flows;
mod storage_billing_team;
mod storage_warning_expiry;
mod sub_chat_orchestration;
mod sub_chat_orchestration_flows;
