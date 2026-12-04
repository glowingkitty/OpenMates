//! Send-privacy prewarm decisions for the shared Rust core Worker.
//!
//! spec: specifications/features/chats#chats.message.identity-idempotent
//!
//! The page requests the one-use privacy receipt and runs the local enhanced PII
//! scan while the user types. At Send it asks this module whether the prepared
//! results may be used. Nothing here weakens a check: a receipt is reused only
//! when it is young enough and every invalidation fact (connection, mutation
//! epoch, auth epoch, scope, pending privacy mutations) is unchanged; a scan is
//! reused only when the exact text and the exact privacy policy match. Anything
//! else makes the page do the same work at click as before.
use super::protocol;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

/// A prewarmed receipt older than this is refreshed before Send reaches it.
pub const REFRESH_AFTER_MS: u64 = 20_000;
/// Hard validity window of a receipt (same cap as before the prewarm existed).
pub const VALIDITY_MS: u64 = 25_000;

/// Facts the page reads about one prepared receipt at Send time.
pub struct ReceiptFacts {
    pub age_ms: u64,
    pub has_receipt_id: bool,
    pub already_consumed: bool,
    pub auth_current: bool,
    pub scope_current: bool,
    pub mutation_current: bool,
    pub no_pending_mutations: bool,
    pub connection_current: bool,
}

/// `"reuse"`: use the receipt now. `"refresh"`: still valid but about to expire;
/// request a new one. `"miss"`: unusable; request a new one as before.
pub fn receipt_decision(facts: &ReceiptFacts) -> &'static str {
    let intact = facts.has_receipt_id
        && !facts.already_consumed
        && facts.auth_current
        && facts.scope_current
        && facts.mutation_current
        && facts.no_pending_mutations
        && facts.connection_current;
    if !intact || facts.age_ms >= VALIDITY_MS {
        "miss"
    } else if facts.age_ms >= REFRESH_AFTER_MS {
        "refresh"
    } else {
        "reuse"
    }
}

/// Hex SHA-256 of the exact text; the key a prewarmed scan is stored under.
pub fn text_hash(text: &str) -> String {
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// A prewarmed scan is reusable only for the identical text under the identical policy.
pub fn scan_reusable(
    prewarmed_text: &str,
    final_text: &str,
    prewarmed_policy: &str,
    final_policy: &str,
) -> bool {
    text_hash(prewarmed_text) == text_hash(final_text) && prewarmed_policy == final_policy
}

fn flag(value: &Value, key: &str) -> Result<bool, String> {
    value
        .get(key)
        .and_then(Value::as_bool)
        .ok_or_else(|| protocol(()))
}
fn text<'a>(value: &'a Value, key: &str) -> Result<&'a str, String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| protocol(()))
}

/// `{op:"receipt", ...facts}` -> `{decision}`; `{op:"scanKey", text}` -> `{hash}`;
/// `{op:"scan", prewarmedText, finalText, prewarmedPolicy, finalPolicy}` -> `{reuse}`.
///
/// # Errors
/// `protocol` for malformed JSON, an unknown op or a missing field.
pub fn send_privacy_prewarm_json(input: &str) -> Result<String, String> {
    let value: Value = serde_json::from_str(input).map_err(protocol)?;
    match text(&value, "op")? {
        "receipt" => {
            let facts = ReceiptFacts {
                age_ms: value
                    .get("ageMs")
                    .and_then(Value::as_u64)
                    .unwrap_or(u64::MAX),
                has_receipt_id: flag(&value, "hasReceiptId")?,
                already_consumed: flag(&value, "alreadyConsumed")?,
                auth_current: flag(&value, "authCurrent")?,
                scope_current: flag(&value, "scopeCurrent")?,
                mutation_current: flag(&value, "mutationCurrent")?,
                no_pending_mutations: flag(&value, "noPendingMutations")?,
                connection_current: flag(&value, "connectionCurrent")?,
            };
            Ok(json!({"decision": receipt_decision(&facts)}).to_string())
        }
        "scanKey" => Ok(json!({"hash": text_hash(text(&value, "text")?)}).to_string()),
        "scan" => Ok(json!({"reuse": scan_reusable(
            text(&value, "prewarmedText")?, text(&value, "finalText")?,
            text(&value, "prewarmedPolicy")?, text(&value, "finalPolicy")?)})
        .to_string()),
        _ => Err(protocol(())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn facts(age_ms: u64) -> ReceiptFacts {
        ReceiptFacts {
            age_ms,
            has_receipt_id: true,
            already_consumed: false,
            auth_current: true,
            scope_current: true,
            mutation_current: true,
            no_pending_mutations: true,
            connection_current: true,
        }
    }

    #[test]
    fn young_intact_receipt_is_reused() {
        assert_eq!(receipt_decision(&facts(0)), "reuse");
        assert_eq!(receipt_decision(&facts(19_999)), "reuse");
    }

    #[test]
    fn ageing_receipt_is_refreshed_then_expires() {
        assert_eq!(receipt_decision(&facts(20_000)), "refresh");
        assert_eq!(receipt_decision(&facts(24_999)), "refresh");
        assert_eq!(receipt_decision(&facts(25_000)), "miss");
    }

    #[test]
    fn every_invalidation_fact_discards_the_receipt() {
        let breakers: [fn(&mut ReceiptFacts); 6] = [
            |f| f.has_receipt_id = false,
            |f| f.already_consumed = true,
            |f| f.auth_current = false,
            |f| f.scope_current = false,
            |f| f.mutation_current = false,
            |f| f.connection_current = false,
        ];
        for broke in breakers {
            let mut f = facts(0);
            broke(&mut f);
            assert_eq!(receipt_decision(&f), "miss");
        }
        let mut f = facts(0);
        f.no_pending_mutations = false;
        assert_eq!(receipt_decision(&f), "miss");
    }

    #[test]
    fn scan_is_reused_only_for_identical_text_and_policy() {
        assert!(scan_reusable("hello a@b.c", "hello a@b.c", "p1", "p1"));
        assert!(!scan_reusable("hello a@b.c", "hello a@b.cd", "p1", "p1"));
        assert!(!scan_reusable("hello", "hello", "p1", "p2"));
        assert_ne!(text_hash("a"), text_hash("b"));
    }

    #[test]
    fn json_surface_rejects_malformed_input() {
        assert!(send_privacy_prewarm_json("{").is_err());
        assert!(send_privacy_prewarm_json(r#"{"op":"nope"}"#).is_err());
        assert!(send_privacy_prewarm_json(r#"{"op":"receipt","ageMs":1}"#).is_err());
        let out = send_privacy_prewarm_json(r#"{"op":"scanKey","text":"a"}"#).expect("ok");
        assert!(out.contains("ca978112"));
    }
}
