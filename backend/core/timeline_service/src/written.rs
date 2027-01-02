//! Pictures that the model of a spoken answer wrote itself, until the device asks for them.
//!
//! They wait in memory only and are never logged. Nothing here decides whether a picture is good:
//! [`crate::cards::Cards::begin`] checks the data against the text that the device sends.

use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};

use serde::Deserialize;
use serde_json::Value;

/// A device asks within seconds; another device of the person may follow.
const KEPT: Duration = Duration::from_secs(10 * 60);
const MAX_KEPT: usize = 2_000;

/// What the API says about an account's answer. Without a picture it only asks whether one is wanted.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Written {
    pub account_id: String,
    #[serde(default)]
    pub answer_id: Option<String>,
    #[serde(default)]
    pub picture: Option<Value>,
}

/// The pictures that wait, by account and answer.
#[derive(Default)]
pub struct WrittenPictures(Mutex<HashMap<(String, String), (Instant, Value)>>);

impl WrittenPictures {
    pub(crate) fn keep(&self, account: String, answer: String, picture: Value) {
        let Ok(mut pictures) = self.0.lock() else {
            return;
        };
        pictures.retain(|_, (since, _)| since.elapsed() < KEPT);
        if pictures.len() < MAX_KEPT {
            pictures.insert((account, answer), (Instant::now(), picture));
        }
    }

    /// It stays for the person's other devices.
    pub(crate) fn of(&self, account: &str, answer: &str) -> Option<Value> {
        let pictures = self.0.lock().ok()?;
        let (since, picture) = pictures.get(&(account.to_owned(), answer.to_owned()))?;
        (since.elapsed() < KEPT).then(|| picture.clone())
    }
}
