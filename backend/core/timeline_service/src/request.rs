//! What a device may ask, and what the API adds to it.

use serde::{Deserialize, Serialize};

const MAX_MESSAGES: usize = 12;
const MAX_CHARACTERS: usize = 24_000;

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    User,
    Assistant,
}

/// One message; the device has already replaced private details in `content`.
#[derive(Deserialize, Serialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Message {
    pub role: Role,
    pub content: String,
}

/// The text of one older chat, or of one new answer in it.
#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct CardRequest {
    pub request_id: String,
    pub chat_id: String,
    /// Set for a new answer: its id. Without it the request is about the older chat itself.
    #[serde(default)]
    pub answer_id: Option<String>,
    /// The finished result of this chat never reached the device.
    pub retry: bool,
    /// The language of the chat, such as "de"; it decides how numbers and dates are read.
    pub language: String,
    pub messages: Vec<Message>,
    /// These belong to the receipt of the privacy check. The API has already used it up and says in
    /// [`Question::privacy_checked`] whether it was valid.
    #[serde(default)]
    pub turn_id: Option<String>,
    #[serde(default)]
    pub privacy_receipt_id: Option<String>,
    #[serde(default)]
    pub privacy_generation: Option<String>,
}

/// The chat as the database knows it; the API reads it fresh for every question.
#[derive(Deserialize, Clone)]
pub struct Chat {
    /// The person's own chat, neither of a Team nor with other people.
    pub personal: bool,
    /// Only an exact `false` means that no link exists.
    pub is_shared: Option<bool>,
    #[serde(default)]
    pub shared_public: Option<bool>,
    #[serde(default)]
    pub shared_with: usize,
    /// How many of the person's own chats are newer. `None`: unknown, or older than the API looked.
    #[serde(default)]
    pub newer: Option<usize>,
}

/// Only this many of the newest chats of an account may get a picture as an older chat.
const NEWEST_CHATS: usize = 20;

impl Chat {
    /// Nobody but the person can read it.
    #[must_use]
    pub fn private(&self) -> bool {
        self.personal
            && self.is_shared == Some(false)
            && self.shared_public != Some(true)
            && self.shared_with == 0
    }

    /// One of the newest chats of the person; an unknown place is none.
    #[must_use]
    pub fn among_the_newest(&self) -> bool {
        self.newer.is_some_and(|newer| newer < NEWEST_CHATS)
    }
}

/// One question of a device, passed on by the API over the person's signed-in connection.
#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Question {
    /// The signed-in account of the connection, never a claim of the device.
    pub account_id: String,
    /// The receipt of the privacy check was valid for this request and this session.
    pub privacy_checked: bool,
    /// `None`: there is no such chat.
    pub chat: Option<Chat>,
    /// As the device sent it; [`CardRequest`] when it is in order.
    pub request: serde_json::Value,
}

impl CardRequest {
    /// Too much text is refused, not cut: the device chooses what matters. No message at all is the
    /// question whether this account may ask, see `Cards::begin`.
    #[must_use]
    pub fn valid(&self) -> bool {
        let characters: usize = self
            .messages
            .iter()
            .map(|message| message.content.chars().count())
            .sum();
        is_uuid(&self.request_id)
            && is_uuid(&self.chat_id)
            && self.answer_id.as_deref().is_none_or(is_uuid)
            && (2..=10).contains(&self.language.len())
            && self
                .language
                .bytes()
                .all(|b| b.is_ascii_alphabetic() || b == b'-')
            && self.messages.len() <= MAX_MESSAGES
            && self.messages.iter().all(|m| !m.content.trim().is_empty())
            && characters <= MAX_CHARACTERS
    }
}

/// The lowercase form with hyphens, so an id can stand in an address unchanged.
#[must_use]
pub fn is_uuid(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => matches!(byte, b'0'..=b'9' | b'a'..=b'f'),
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn request(content: &str, count: usize) -> CardRequest {
        serde_json::from_value(json!({
            "request_id": "0b9c3c1e-8f1c-4c3e-9a55-2f0f5f0c7a11",
            "chat_id": "7a1d3c1e-8f1c-4c3e-9a55-2f0f5f0c7a12",
            "retry": false, "language": "en",
            "messages": vec![json!({"role": "user", "content": content}); count],
        }))
        .expect("a request")
    }

    // contract-test: direct surface=rest_api assertions=timeline-older-chats.answer.ready
    #[test]
    fn only_sane_requests_pass() {
        assert!(request("ä", 12).valid());
        assert!(request("a", 0).valid() && !request("a", 13).valid() && !request("  ", 1).valid());
        assert!(request(&"ä".repeat(24_000), 1).valid());
        assert!(!request(&"a".repeat(24_001), 1).valid());
        let mut wrong = request("a", 1);
        wrong.chat_id = "../../v1/auth/logout/aaaaaaaaaaaaaaaa".into();
        assert!(!wrong.valid());
    }
}
