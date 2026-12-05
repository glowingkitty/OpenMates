//! `chats download <chat> [--output <dir>] [--zip] [--json]` (npm parity,
//! spec `cli.chat-files.download`). Shared Rust builds the export
//! (`Client::chat_export`) and fetches/decrypts each file; this adapter only
//! names `files/` entries, writes the folder or the in-process ZIP and renders
//! the npm text/JSON output. A failed file download exits 1, others still save.
use super::super::chat_file_save::{UniqueNamer, write_zip};
use super::super::{CliError, CliOutput, Invocation, handlers};
use crate::client::Client;
use serde_json::json;
use std::path::Path;
use tokio_util::sync::CancellationToken;

/// Only `chats download` is handled here.
pub(super) fn supported(invocation: &Invocation) -> bool {
    invocation.command_path() == "chats download"
}

fn create_dir(path: &Path) -> Result<(), CliError> {
    std::fs::create_dir_all(path)
        .map_err(|e| CliError::Invalid(format!("Cannot create {}: {e}", path.display())))
}

/// Folder mode never replaces a file that already exists (npm overwrote;
/// Rust refuses, like `chats files --download`, so earlier exports survive).
fn write_folder(root: &Path, entries: &[(String, Vec<u8>)]) -> Result<(), CliError> {
    for (path, bytes) in entries {
        let full = root.join(path);
        if let Some(parent) = full.parent() {
            create_dir(parent)?;
        }
        super::super::chat_file_save::write_private_new(&full, bytes)
            .map_err(|e| CliError::Invalid(format!("Cannot write {}: {e}", full.display())))?;
    }
    Ok(())
}

pub(super) async fn execute(
    invocation: &Invocation,
    client: &mut Client,
    cancel: CancellationToken,
) -> Result<CliOutput, CliError> {
    handlers::flags(invocation, &["output", "zip"])?;
    let id = invocation
        .positionals
        .first()
        .ok_or_else(|| CliError::Invalid("Missing chat ID.".into()))?;
    client.set_operation_cancel(cancel.clone());
    let export = tokio::select! {
        biased;
        () = cancel.cancelled() => return Err(CliError::Client(crate::error::Error::Cancelled)),
        result = client.chat_export(id) => result?,
    };
    let mut stderr = String::new();
    for error in &export.errors {
        stderr.push_str(&format!(
            "Could not export embed {}: {}\n",
            error.embed_id, error.message
        ));
    }
    let mut entries: Vec<(String, Vec<u8>)> = export
        .entries
        .iter()
        .map(|e| (e.path.clone(), e.content.clone().into_bytes()))
        .collect();
    let mut namer = UniqueNamer::new(Vec::new());
    let mut file_errors = 0;
    for entry in &export.files {
        match client.download_embed_file(entry).await {
            Ok(file) => entries.push((
                format!("files/{}", namer.take(&file.filename)),
                file.bytes.to_vec(),
            )),
            Err(crate::error::Error::Cancelled) => {
                return Err(CliError::Client(crate::error::Error::Cancelled));
            }
            Err(error) => {
                file_errors += 1;
                stderr.push_str(&format!(
                    "Could not download {} from embed {}: {error}\n",
                    entry.filename, entry.embed_id
                ));
            }
        }
    }
    let output_dir = super::super::chat_file_save::output_dir(invocation)?;
    let zip = invocation.boolean("zip");
    let target = if zip {
        output_dir.join(format!("{}.zip", export.filename_base))
    } else {
        output_dir.join(&export.filename_base)
    };
    if zip {
        if target.exists() {
            return Err(CliError::Invalid(format!(
                "{} already exists.",
                target.display()
            )));
        }
        write_zip(&target, &entries)?;
    } else {
        write_folder(&target, &entries)?;
    }
    let exit_code = u8::from(file_errors > 0);
    let paths: Vec<&str> = entries.iter().map(|(p, _)| p.as_str()).collect();
    let mut output = if invocation.boolean("json") {
        CliOutput::json(&json!({
            "chat_id": export.chat_id,
            "title": export.title,
            "output_dir": target.display().to_string(),
            "files": paths,
            "code_embeds": export.code_embeds,
            "transcript_embeds": export.transcript_embeds,
            "calendar_embeds": 0,
            "embed_files": paths.iter().filter(|p| p.starts_with("files/")).count(),
        }))?
    } else if zip {
        CliOutput::text(format!(
            "\u{2713} {} ({} file(s))",
            target.display(),
            entries.len()
        ))
    } else {
        let label = export
            .title
            .as_deref()
            .map_or_else(|| export.chat_id.clone(), |t| format!("\"{t}\""));
        let mut text = format!("Downloaded chat {label} \u{2192} {}\n\n", target.display());
        for path in &paths {
            text.push_str(&format!("  \u{2713} {path}\n"));
        }
        text.push_str(&format!("\n{} file(s) written.", entries.len()));
        CliOutput::text(text)
    };
    output.stderr = stderr;
    output.exit_code = exit_code;
    Ok(output)
}
