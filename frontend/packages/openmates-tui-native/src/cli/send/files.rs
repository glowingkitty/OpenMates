//! `@<path>` file attachments of `chats new` / `chats send` (npm `cli.ts`
//! file-mention flow). The shell only resolves and reads the local file; the
//! core (`Client::attach_local_file`) applies the limits, removes metadata and
//! uploads encrypted. File contents are never printed.
use super::super::{CliError, terminal_text};
use crate::client::Client;
use crate::client::file_attachment::{AttachError, classify_attachment};
use crate::client::{SendEmbed, SendOptions, SendOutcome};
use crate::error::Error;
use crate::model::StreamUpdate;
use std::path::PathBuf;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

/// npm `resolvePath`: `~/` is the home directory, everything else is relative
/// to the working directory.
fn resolve_path(raw: &str) -> PathBuf {
    match (raw.strip_prefix("~/"), std::env::var_os("HOME")) {
        (Some(rest), Some(home)) => PathBuf::from(home).join(rest),
        _ => PathBuf::from(raw),
    }
}

/// npm: every `@path` token is removed from the sent text, then it is trimmed.
pub(super) fn strip_file_mentions(text: &str, paths: &[String]) -> String {
    let mut result = text.to_owned();
    for path in paths {
        result = result.replace(&format!("@{path}"), "");
    }
    result.trim().to_owned()
}

/// A file that passed every check and is ready to upload.
struct Checked {
    filename: String,
    bytes: Vec<u8>,
}

/// One refused file: `(blocked, message)` as npm lists them.
type Refusal = (bool, String);

fn check(raw: &str) -> Result<Checked, Refusal> {
    let path = resolve_path(raw);
    let refuse = |message: String| -> Refusal { (false, message) };
    if !path.exists() {
        return Err(refuse("File not found".into()));
    }
    let metadata = std::fs::metadata(&path)
        .map_err(|error| refuse(format!("Cannot read: {}", read_reason(&error))))?;
    if metadata.is_dir() {
        return Err(refuse("Is a directory, not a file".into()));
    }
    let filename = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    classify_attachment(&filename, metadata.len())
        .map_err(|error| (matches!(error, AttachError::Blocked(_)), error.to_string()))?;
    let bytes = std::fs::read(&path)
        .map_err(|error| refuse(format!("Cannot read: {}", read_reason(&error))))?;
    Ok(Checked { filename, bytes })
}

fn read_reason(error: &std::io::Error) -> &'static str {
    match error.kind() {
        std::io::ErrorKind::PermissionDenied => "permission denied",
        _ => "read error",
    }
}

/// Validate every mentioned file, then upload them and add the embeds to
/// `options`. Returns the message text with the `@path` tokens removed.
/// Nothing is uploaded or sent when any file is refused.
pub(super) async fn attach(
    client: &mut Client,
    paths: &[String],
    text: &str,
    options: &mut SendOptions,
) -> Result<String, CliError> {
    if paths.is_empty() {
        return Ok(text.to_owned());
    }
    if client.session().is_none() {
        return Err(CliError::Contract {
            code: "signup_required",
            message: "File uploads require signup. Your message text can be kept as a draft, but files must be attached after creating an account.".into(),
        });
    }
    let mut checked = Vec::new();
    let mut lines = Vec::new();
    for raw in paths {
        match check(raw) {
            Ok(file) => checked.push(file),
            Err((blocked, message)) => lines.push(format!(
                "{}: @{} — {}",
                if blocked { "Blocked" } else { "Error" },
                terminal_text(raw),
                terminal_text(&message)
            )),
        }
    }
    if !lines.is_empty() {
        return Err(CliError::Contract {
            code: "file_attachment_failed",
            message: lines.join("\n"),
        });
    }
    let mut embeds: Vec<SendEmbed> = Vec::new();
    for file in checked {
        let name = file.filename.clone();
        match client.attach_local_file(&file.filename, file.bytes).await {
            Ok(embed) => embeds.push(embed),
            Err(AttachError::Upload(crate::client::upload::UploadError::Client(
                Error::Cancelled,
            ))) => return Err(CliError::Client(Error::Cancelled)),
            Err(error) => {
                return Err(CliError::Contract {
                    code: "file_upload_failed",
                    message: format!(
                        "Upload failed: {} — {}",
                        terminal_text(&name),
                        terminal_text(&error.to_string())
                    ),
                });
            }
        }
    }
    options.embeds.extend(embeds);
    Ok(strip_file_mentions(text, paths))
}

/// Send one turn with local files mentioned as `@<path>` in `text` (the call
/// `apps design embroidery` makes). Returns the outcome with the chat id and
/// final status; stream updates are drained and dropped.
pub(crate) async fn send_with_files(
    client: &mut Client,
    chat_id: Option<&str>,
    text: &str,
    file_paths: &[String],
    mut options: SendOptions,
    cancel: CancellationToken,
) -> Result<SendOutcome, CliError> {
    let text = attach(client, file_paths, text, &mut options).await?;
    let (tx, mut updates) = mpsc::channel::<StreamUpdate>(64);
    let send = client.send(chat_id, &text, options, tx, cancel);
    tokio::pin!(send);
    let mut open = true;
    loop {
        tokio::select! {
            result = &mut send => return result.map_err(CliError::Client),
            update = updates.recv(), if open => { open = update.is_some(); }
        }
    }
}

#[cfg(test)]
#[path = "files_tests.rs"]
mod tests;
