//! One-shot native media adapter for the npm CLI. The caller supplies its
//! explicit session and the shared Rust client owns all media and network work.
use napi_derive::napi;
use openmates_sdk::client::{Client, upload::UploadError};
use openmates_sdk::session::Session;
use std::path::Path;
use zeroize::Zeroizing;

#[napi(js_name = "cliTranscribeLocalMedia")]
pub async fn cli_transcribe_local_media(
    path: String,
    session_json: String,
) -> napi::Result<String> {
    let encoded = Zeroizing::new(session_json);
    let session: Session = serde_json::from_str(&encoded)
        .map_err(|_| napi::Error::from_reason("A signed-in CLI session is required."))?;
    let api_url = session.api_url.clone();
    let mut client = Client::new(&api_url, Some(session))
        .map_err(|error| napi::Error::from_reason(error.to_string()))?;
    let result = client
        .transcribe_local_media(Path::new(&path))
        .await
        .map_err(|error| match error {
            UploadError::Client(error) => napi::Error::from_reason(error.to_string()),
            UploadError::Rejected(message) => napi::Error::from_reason(message),
        })?;
    serde_json::to_string(&result)
        .map_err(|_| napi::Error::from_reason("The transcription result could not be encoded."))
}
