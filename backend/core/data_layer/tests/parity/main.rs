//! Parity tests: each area sends the same requests to the pinned Directus extension and
//! to the Rust data layer on one full-schema database and compares responses and rows.
//!
//! The tests need the live stack the `rust-data-layer-parity` workflow starts, so every
//! test is `#[ignore]`; the workflow runs them with `--include-ignored --test-threads=1`.
//! Each area lives in its own module and uses only synthetic data.

mod support;

mod chat_recovery_status;
mod sub_chat_orchestration;
mod chat_metadata_recovery;
mod chat_queue_revision;
mod embed_version;
mod storage_billing;
