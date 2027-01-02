//! Tells a refused sensitive action from an ended session.
//!
//! The server answers API-key changes with 401 "Recent verification required"
//! when the session is valid but its last strong sign-in is over five minutes
//! old (`auth.sensitive-actions.recent-verification`). Only that closed answer,
//! which the server gives after it accepted the session, keeps the credentials;
//! every other 401 still ends the session.
const DETAIL: &str = "Recent verification required";
const MAX_BODY: usize = 4096;

/// Whether `path` is an API-key route, the only ones this module covers.
pub(super) fn covers(path: &str) -> bool {
    path == "/v1/settings/api-keys" || path.starts_with("/v1/settings/api-keys/")
}

/// Reads the refusal's body; unreadable, oversized or different means "no".
pub(super) async fn requested(response: &mut crate::platform::http::Response) -> bool {
    #[derive(serde::Deserialize)]
    struct Refusal {
        detail: String,
    }
    let mut bytes = Vec::new();
    while let Ok(Some(chunk)) = response.chunk().await {
        if bytes.len() + chunk.len() > MAX_BODY {
            return false;
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice::<Refusal>(&bytes).is_ok_and(|refusal| refusal.detail == DETAIL)
}
