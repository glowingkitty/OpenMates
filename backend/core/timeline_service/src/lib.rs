//! Decides about pictures and short titles for the timeline: who may ask, what a model is asked,
//! what it may cost and whether its answer is good enough.
//!
//! The service lives inside the server. Only the API asks it, with the API's own token. It has no
//! public address, no provider key and no database access, and it stores nothing: the API sends
//! what this service hands out with its existing model call and brings the result back.
//! Specification: `feature.timeline-older-chats`.

pub mod cards;
pub mod model;
pub mod money;
pub mod pace;
pub mod request;
pub mod written;
