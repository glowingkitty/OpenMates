//! Voice engine of one call: prepares, checks and hands over spoken answers.
//!
//! The API starts one engine process per call and talks to it over standard
//! input and output. The engine decides the order of everything that happens
//! before a word may be heard. Rules that exist in the API (credit, permission,
//! safety, encryption, playback) are asked for by name and never copied here.
//! Implements `feature.video-call`.

mod call;
mod clauses;
mod decision;
mod history;
mod host;
mod marker;
mod picture;
mod prompt;
mod protocol;
mod provider;
mod routes;
mod session;
mod speech;
mod suggestion;
mod turn;
mod wire;
mod words;

pub use call::run;
