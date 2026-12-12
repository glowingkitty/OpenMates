//! Pure detection of a stored, unanswered memory request in a chat history.
//! The backend keeps an `app_settings_memories_request` system message and
//! holds the turn for seven days; a client that missed the live answer (app
//! restart, logout, timeout) finds the request here and answers it later
//! through `Client::answer_stored_memory_request`. Mirrors the web handler in
//! `chatSyncServiceHandlersAppSettings.ts`. Spec `features.app-memories`.
use serde_json::Value;
use std::collections::BTreeSet;

/// How long the backend keeps an unanswered request (seconds, 7 days).
pub const STORED_MEMORY_REQUEST_TTL_SECS: i64 = 7 * 24 * 60 * 60;
const MAX_KEYS: usize = 64;
const MAX_KEY_LEN: usize = 256;
const MAX_ID_LEN: usize = 128;
const RESPONSE_ID_MARKER: &str = "-memory-response-";

/// One decrypted history row as the detection reads it.
#[derive(Clone, Copy, Debug)]
pub struct HistoryRow<'a> {
    /// Message id (`<user>-memory-response-<request>` for live responses).
    pub id: &'a str,
    /// Decrypted system-message JSON.
    pub content: &'a str,
    /// Creation time, seconds or milliseconds since the epoch.
    pub created_at: i64,
}

/// A request found in history that no later response answers.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StoredMemoryRequest {
    /// Server request id.
    pub request_id: String,
    /// User message the request belongs to.
    pub user_message_id: String,
    /// Keys the dialog asked about (categories and `memory-<id>` keys).
    pub requested_keys: Vec<String>,
    /// Auto include Memory ids the requesting device answered without asking.
    pub auto_memory_ids: Vec<String>,
    /// Creation time in seconds.
    pub created_at: i64,
}

fn seconds(value: i64) -> i64 {
    // Rows carry seconds; a value past year 5138 in seconds is milliseconds.
    if value > 100_000_000_000 {
        value / 1000
    } else {
        value
    }
}

fn parse_request(row: &HistoryRow<'_>) -> Option<StoredMemoryRequest> {
    let value: Value = serde_json::from_str(row.content).ok()?;
    if value["type"] != "app_settings_memories_request" {
        return None;
    }
    let id = |field: &str, max: usize| {
        value[field]
            .as_str()
            .filter(|v| !v.is_empty() && v.len() <= max)
            .map(str::to_owned)
    };
    let strings = |field: &str, limit: usize| -> Option<Vec<String>> {
        let Some(items) = value.get(field) else {
            return Some(vec![]);
        };
        let items = items.as_array()?;
        if items.len() > limit {
            return None;
        }
        let mut seen = BTreeSet::new();
        let mut out = vec![];
        for item in items {
            let item = item
                .as_str()
                .filter(|v| !v.is_empty() && v.len() <= MAX_KEY_LEN)?;
            if seen.insert(item) {
                out.push(item.to_owned());
            }
        }
        Some(out)
    };
    let requested_keys = strings("requested_keys", MAX_KEYS)?;
    if value.get("requested_keys").is_none() {
        return None;
    }
    Some(StoredMemoryRequest {
        request_id: id("request_id", MAX_ID_LEN)?,
        user_message_id: id("user_message_id", MAX_KEY_LEN)?,
        requested_keys,
        auto_memory_ids: strings("auto_memory_ids", MAX_KEYS)?,
        created_at: seconds(row.created_at),
    })
}

/// Whether `row` answers `request`: a response of the same user message that
/// is not addressed to another request (by content id, or by the live id
/// `<user>-memory-response-<request>`).
fn answers(row: &HistoryRow<'_>, request: &StoredMemoryRequest) -> bool {
    let Ok(value) = serde_json::from_str::<Value>(row.content) else {
        return false;
    };
    if value["type"] != "app_settings_memories_response"
        || value["user_message_id"] != request.user_message_id.as_str()
    {
        return false;
    }
    if let Some(other) = value["request_id"].as_str()
        && other != request.request_id
    {
        return false;
    }
    match row.id.rsplit_once(RESPONSE_ID_MARKER) {
        Some((_, id)) => id == request.request_id,
        None => true,
    }
}

/// The latest request of `rows` (chronological order) without a later response
/// and not older than seven days at `now_secs`. Malformed rows are ignored;
/// nothing is inferred from them.
pub fn pending_memory_request(
    rows: &[HistoryRow<'_>],
    now_secs: i64,
) -> Option<StoredMemoryRequest> {
    let mut latest: Option<StoredMemoryRequest> = None;
    for (index, row) in rows.iter().enumerate() {
        let Some(request) = parse_request(row) else {
            continue;
        };
        if now_secs.saturating_sub(request.created_at) > STORED_MEMORY_REQUEST_TTL_SECS {
            continue;
        }
        if rows[index + 1..]
            .iter()
            .any(|later| answers(later, &request))
        {
            continue;
        }
        latest = Some(request);
    }
    latest
}

#[cfg(test)]
#[path = "stored_memory_request_tests.rs"]
mod tests;
