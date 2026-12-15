//! Chat selector resolution shared by every shell. Accepts what the npm CLI
//! accepts wherever a command takes a chat id: a full UUID, `last` /
//! `__last__`, a unique-looking id prefix (typically the 8-char short id), a
//! chat slug, an exact title and a partial title (all case-insensitive).
//!
//! The resolver is pure over a bounded chat metadata window
//! ([`ChatCandidate`]); the caller fetches that window only when
//! [`ChatSelector::parse`] returns a non-full selector, so a full UUID costs
//! no extra request. Matching order and first-match behaviour mirror npm
//! `resolveFullChatId` / `resolveCachedChatForQuery`: full id, id prefix,
//! slug, exact title, title contains. An ambiguous prefix or title picks the
//! first chat in list order, exactly like npm; it never errors.
use crate::crypto::normalize_object_slug;
use crate::model::Item;
use serde_json::Value;

/// A parsed selector. `Full` is already canonical and needs no list fetch.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ChatSelector {
    /// Canonical lowercase hyphenated chat UUID.
    Full(String),
    /// `last` or `__last__`: the first chat of the ordered list.
    Last,
    /// Id prefix, slug or title text (trimmed, non-empty).
    Query(String),
}

/// Why a selector did not resolve. Messages keep the npm wording.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ChatSelectorError {
    /// The selector was empty or blank.
    Empty,
    /// `last` was requested but the chat window is empty.
    NoChats,
    /// No chat in the window matched; carries the selector as typed.
    NotFound(String),
}

impl ChatSelectorError {
    /// Stable contract code (`chat_not_found` matches npm's contract error).
    pub fn code(&self) -> &'static str {
        match self {
            Self::Empty => "invalid_input",
            Self::NoChats | Self::NotFound(_) => "chat_not_found",
        }
    }
    /// User-facing text, as printed by the npm CLI.
    pub fn message(&self) -> String {
        match self {
            Self::Empty => "Supply a chat id, short id, slug, title or 'last'.".into(),
            Self::NoChats => "No chats found. Run 'openmates chats list' to sync.".into(),
            Self::NotFound(query) => format!("Chat '{query}' not found."),
        }
    }
}

/// Decrypted metadata of one chat, in list order.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ChatCandidate {
    pub id: String,
    pub slug: Option<String>,
    pub title: Option<String>,
}

impl ChatCandidate {
    /// Candidate from a chat inventory [`Item`]: the exact decrypted
    /// `chat_list_title` (never a draft/locked display fallback) and the
    /// `slug` metadata field when the inventory carries one.
    pub fn from_item(item: &Item) -> Self {
        let text = |key: &str| {
            item.fields
                .get(key)
                .and_then(Value::as_str)
                .filter(|v| !v.is_empty())
                .map(str::to_owned)
        };
        Self {
            id: item.id.clone(),
            slug: text("slug"),
            title: text("chat_list_title"),
        }
    }
}

impl ChatSelector {
    /// Classify `raw`. Blank input is [`ChatSelectorError::Empty`].
    pub fn parse(raw: &str) -> Result<Self, ChatSelectorError> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err(ChatSelectorError::Empty);
        }
        if let Ok(id) = uuid::Uuid::parse_str(trimmed) {
            if id.hyphenated().to_string() == trimmed.to_ascii_lowercase() {
                return Ok(Self::Full(id.hyphenated().to_string()));
            }
        }
        if trimmed.eq_ignore_ascii_case("last") || trimmed == "__last__" {
            return Ok(Self::Last);
        }
        Ok(Self::Query(trimmed.to_owned()))
    }

    /// True when resolution needs the chat metadata window.
    pub fn needs_list(&self) -> bool {
        !matches!(self, Self::Full(_))
    }

    /// Resolve against `chats` (list order, most recent first). A `Full`
    /// selector returns its id without consulting `chats`.
    pub fn resolve(&self, chats: &[ChatCandidate]) -> Result<String, ChatSelectorError> {
        match self {
            Self::Full(id) => Ok(id.clone()),
            Self::Last => chats
                .first()
                .map(|chat| chat.id.clone())
                .ok_or(ChatSelectorError::NoChats),
            Self::Query(query) => resolve_query(query, chats)
                .ok_or_else(|| ChatSelectorError::NotFound(query.clone())),
        }
    }
}

fn resolve_query(query: &str, chats: &[ChatCandidate]) -> Option<String> {
    let lower = query.to_lowercase();
    let first = |keep: &dyn Fn(&ChatCandidate) -> bool| {
        chats
            .iter()
            .find(|chat| keep(chat))
            .map(|chat| chat.id.clone())
    };
    let wanted_slug = normalize_object_slug(query)
        .ok()
        .filter(|slug| !slug.is_empty());
    first(&|chat| chat.id.to_lowercase().starts_with(&lower))
        .or_else(|| {
            let wanted = wanted_slug.as_deref()?;
            first(&|chat| {
                chat.slug
                    .as_deref()
                    .and_then(|slug| normalize_object_slug(slug).ok())
                    .is_some_and(|slug| slug == wanted)
            })
        })
        .or_else(|| {
            first(&|chat| {
                chat.title
                    .as_deref()
                    .is_some_and(|t| t.to_lowercase() == lower)
            })
        })
        .or_else(|| {
            first(&|chat| {
                chat.title
                    .as_deref()
                    .is_some_and(|t| t.to_lowercase().contains(&lower))
            })
        })
}

#[cfg(test)]
#[path = "chat_selector_tests.rs"]
mod tests;
