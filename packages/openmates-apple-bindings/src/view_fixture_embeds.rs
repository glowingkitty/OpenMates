//! Embed rows of the UI-test chat seed: each embed is sealed with its own
//! random key, stored in the core's cache shape (`embeds` rows keyed by embed
//! id plus `embed_keys` wrappers) and referenced from its message by the
//! fenced `json` embed reference real histories carry. Even-indexed embeds
//! get a master-key wrapper and odd-indexed ones a chat-key wrapper, so both
//! key paths of `Client::embed_key` are exercised.
use crate::CoreError;
use crate::view_fixture::sealed;
use openmates_sdk::crypto::{Key, encrypt_bytes, random_key};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};

/// Most embeds of one seeded chat.
pub(crate) const MAX_EMBEDS: usize = 5_000;
/// Longest serialized embed content.
const MAX_CONTENT: usize = 65_536;
/// Chat-level embed keys.
pub(crate) const EMBED_KEYS: &[&str] = &[
    "id",
    "type",
    "content",
    "message_index",
    "status",
    "text_preview",
    "parent_embed_id",
];

/// Lowercase hex SHA-256 of `value`, the hash the cache rows use for ids
/// (the core's own helper, so the seed and the cache hash ids alike).
pub(crate) fn sha256_hex(value: &str) -> String {
    openmates_sdk::local_cache::sha256_hex(value.as_bytes())
}

fn invalid(message: &str) -> CoreError {
    CoreError::Invalid {
        message: message.to_owned(),
    }
}

fn is_uuid(id: &str) -> bool {
    id.len() == 36
        && id.char_indices().all(|(at, c)| {
            if matches!(at, 8 | 13 | 18 | 23) {
                c == '-'
            } else {
                c.is_ascii_hexdigit() && !c.is_ascii_uppercase()
            }
        })
}

/// Embed rows, key wrappers and per-message reference blocks of one chat.
#[derive(Default)]
pub(crate) struct ChatEmbeds {
    /// `embeds` snapshot rows by embed id.
    pub rows: Map<String, Value>,
    /// `embed_keys` snapshot wrappers.
    pub wrappers: Vec<Value>,
    /// Reference fences to append to the message at the index.
    pub refs: BTreeMap<usize, Vec<String>>,
}

/// Seals the chat's `embeds` array (`id` lowercase UUID, `type`, `content`
/// object or string, `message_index`, optional `status` default `finished`,
/// `text_preview`, `parent_embed_id` of another embed of this chat). Embeds
/// with a parent are children and get no reference in a message body.
pub(crate) fn seal_embeds(
    chat: &str,
    value: Option<&Value>,
    message_times: &[i64],
    chat_key: Option<&Key>,
    master: &Key,
    seen: &mut BTreeSet<String>,
) -> Result<ChatEmbeds, CoreError> {
    let list = match value {
        None | Some(Value::Null) => return Ok(ChatEmbeds::default()),
        Some(Value::Array(list)) if list.len() <= MAX_EMBEDS => list,
        Some(_) => return Err(invalid("`embeds` is an array of at most 5000 embeds.")),
    };
    let chat_key = chat_key.ok_or_else(|| invalid("`embeds` need a chat with messages."))?;
    let mut out = ChatEmbeds::default();
    let ids: BTreeSet<&str> = list.iter().filter_map(|e| e["id"].as_str()).collect();
    for (position, embed) in list.iter().enumerate() {
        let map = embed
            .as_object()
            .filter(|map| map.keys().all(|key| EMBED_KEYS.contains(&key.as_str())))
            .ok_or_else(|| invalid("An embed is an object with only known fields."))?;
        let text = |name: &str| map.get(name).and_then(Value::as_str);
        let id = text("id").filter(|id| is_uuid(id));
        let id = id.ok_or_else(|| invalid("An embed `id` is a lowercase UUID."))?;
        let kind = text("type").filter(|kind| !kind.is_empty());
        let kind = kind.ok_or_else(|| invalid("An embed needs a `type`."))?;
        if !seen.insert(id.to_owned()) {
            return Err(invalid("Embed ids must be unique."));
        }
        let content = match map.get("content") {
            Some(Value::String(text)) => text.clone(),
            Some(value @ Value::Object(_)) => value.to_string(),
            _ => return Err(invalid("An embed `content` is an object or a string.")),
        };
        if content.len() > MAX_CONTENT {
            return Err(invalid("An embed `content` has at most 65536 bytes."));
        }
        let index = map
            .get("message_index")
            .and_then(Value::as_u64)
            .map(|index| index as usize)
            .filter(|index| *index < message_times.len())
            .ok_or_else(|| invalid("`message_index` must address a message of the chat."))?;
        let parent = text("parent_embed_id");
        if parent.is_some_and(|parent| parent == id || !ids.contains(parent)) {
            return Err(invalid(
                "`parent_embed_id` must name another embed of the chat.",
            ));
        }
        let key = random_key();
        let mut row = json!({
            "embed_id": id, "encrypted_type": sealed(kind, &key)?,
            "encrypted_content": sealed(&content, &key)?,
            "hashed_chat_id": sha256_hex(chat), "parent_embed_id": parent,
            "status": text("status").unwrap_or("finished"), "version_number": 1,
            "updated_at": message_times[index],
        });
        if let Some(preview) = text("text_preview") {
            row["encrypted_text_preview"] = json!(sealed(preview, &key)?);
        }
        out.rows.insert(id.to_owned(), row);
        let mut wrapper = json!({"hashed_embed_id": sha256_hex(id)});
        if position % 2 == 0 {
            wrapper["key_type"] = json!("master");
            wrapper["encrypted_embed_key"] = json!(encrypt_bytes(key.as_slice(), master)?);
        } else {
            wrapper["key_type"] = json!("chat");
            wrapper["hashed_chat_id"] = json!(sha256_hex(chat));
            wrapper["encrypted_embed_key"] = json!(encrypt_bytes(key.as_slice(), chat_key)?);
        }
        out.wrappers.push(wrapper);
        if parent.is_none() {
            let reference = json!({"type": kind, "embed_id": id});
            out.refs
                .entry(index)
                .or_default()
                .push(format!("```json\n{reference}\n```"));
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use openmates_sdk::crypto::{decrypt_bytes, decrypt_combined};

    const CHAT: &str = "11111111-1111-4111-8111-111111111111";
    const A: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const B: &str = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

    /// The core's key lookup (`Client::embed_key`): wrapper by hashed id, master
    /// or owning-chat key, then the combined cipher of type and content.
    #[test]
    fn rows_decrypt_through_master_and_chat_wrappers_like_the_core_reads_them() {
        let (master, chat_key) = (random_key(), random_key());
        let list = json!([
            {"id": A, "type": "web_search", "message_index": 0, "content": {"query": "rust"}},
            {"id": B, "type": "image", "message_index": 0, "content": "url: https://example.org/i.jpg", "parent_embed_id": A},
        ]);
        let sealed = seal_embeds(
            CHAT,
            Some(&list),
            &[5],
            Some(&chat_key),
            &master,
            &mut BTreeSet::new(),
        )
        .unwrap();
        assert_eq!(sealed.refs[&0].len(), 1);
        assert!(sealed.refs[&0][0].contains(A));
        for (id, kind, plain) in [
            (A, "web_search", "{\"query\":\"rust\"}"),
            (B, "image", "url: https://example.org/i.jpg"),
        ] {
            let wrapper = sealed
                .wrappers
                .iter()
                .find(|w| w["hashed_embed_id"] == sha256_hex(id))
                .unwrap();
            let wrapping = if wrapper["key_type"] == "master" {
                &master
            } else {
                &chat_key
            };
            let bytes =
                decrypt_bytes(wrapper["encrypted_embed_key"].as_str().unwrap(), wrapping).unwrap();
            let key: [u8; 32] = bytes.as_slice().try_into().unwrap();
            let row = &sealed.rows[id];
            assert_eq!(
                decrypt_combined(row["encrypted_type"].as_str().unwrap(), &key).unwrap(),
                kind
            );
            assert_eq!(
                decrypt_combined(row["encrypted_content"].as_str().unwrap(), &key).unwrap(),
                plain
            );
            assert_eq!(row["hashed_chat_id"], sha256_hex(CHAT));
        }
    }
}
