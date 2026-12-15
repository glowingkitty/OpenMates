//! CLI adapter that writes decrypted chat embed files to disk
//! (`chats files --download`, `chats download`). The shared core lists, fetches
//! and decrypts (`openmates_sdk::client::chat_file_download`); this module only
//! picks unique names, writes private files (0600, never overwriting) and builds
//! the in-process ZIP. Mirrors npm `saveChatEmbedFiles` / `createUniqueNamer`.
use super::{CliError, CliOutput, Invocation};
use crate::client::Client;
use openmates_sdk::client::{chat_file_download::EmbedFileEntry, chat_files::ChatFiles};
use serde_json::{Value, json};
use std::collections::HashSet;
use std::io::Write;
use std::path::{Path, PathBuf};

/// Hands out unique names within one folder: `a.png`, `a-2.png`, ...
/// Comparison is case-insensitive, as on case-insensitive file systems.
pub(super) struct UniqueNamer(HashSet<String>);

impl UniqueNamer {
    /// Start with names already present (an existing output folder).
    pub(super) fn new(taken: impl IntoIterator<Item = String>) -> Self {
        Self(taken.into_iter().map(|n| n.to_lowercase()).collect())
    }

    /// Reserve and return the first free variant of `name`.
    pub(super) fn take(&mut self, name: &str) -> String {
        let (stem, ext) = match name.rfind('.') {
            Some(i) if i > 0 => (&name[..i], &name[i..]),
            _ => (name, ""),
        };
        let mut candidate = name.to_owned();
        let mut n = 2;
        while self.0.contains(&candidate.to_lowercase()) {
            candidate = format!("{stem}-{n}{ext}");
            n += 1;
        }
        self.0.insert(candidate.to_lowercase());
        candidate
    }
}

/// One file that could not be fetched, decrypted or written.
pub(super) struct SaveError {
    pub embed_id: String,
    pub message: String,
}

/// Write `bytes` to a new private file; never replaces an existing one.
pub(super) fn write_private_new(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

/// Download, decrypt and save every entry into `dir` (created when missing).
/// One failed file does not stop the others; failures are returned.
///
/// # Errors
/// Only when the folder cannot be created or read; per-file failures are listed.
pub(super) async fn save_embed_files(
    client: &mut Client,
    entries: &[EmbedFileEntry],
    dir: &Path,
) -> Result<(Vec<PathBuf>, Vec<SaveError>), CliError> {
    std::fs::create_dir_all(dir)
        .map_err(|e| CliError::Invalid(format!("Cannot create {}: {e}", dir.display())))?;
    let existing = std::fs::read_dir(dir)
        .map_err(|e| CliError::Invalid(format!("Cannot read {}: {e}", dir.display())))?
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.file_name().to_string_lossy().into_owned());
    let mut namer = UniqueNamer::new(existing);
    let mut saved = vec![];
    let mut errors = vec![];
    for entry in entries {
        let outcome = match client.download_embed_file(entry).await {
            Ok(file) => {
                let target = dir.join(namer.take(&file.filename));
                write_private_new(&target, &file.bytes)
                    .map(|()| target)
                    .map_err(|e| e.to_string())
            }
            Err(openmates_sdk::error::Error::Cancelled) => {
                return Err(CliError::Client(openmates_sdk::error::Error::Cancelled));
            }
            Err(error) => Err(error.to_string()),
        };
        match outcome {
            Ok(path) => saved.push(path),
            Err(message) => errors.push(SaveError {
                embed_id: entry.embed_id.clone(),
                message: format!("{}: {message}", entry.filename),
            }),
        }
    }
    Ok((saved, errors))
}

/// `--output <dir>` relative to the working folder, else the working folder.
pub(super) fn output_dir(invocation: &Invocation) -> Result<PathBuf, CliError> {
    let cwd = std::env::current_dir()
        .map_err(|e| CliError::Invalid(format!("Cannot read the current folder: {e}")))?;
    Ok(
        match invocation
            .text("output")
            .map(str::trim)
            .filter(|v| !v.is_empty())
        {
            Some(path) => cwd.join(path),
            None => cwd,
        },
    )
}

/// `chats files <chat> --download [--output <dir>]` (npm parity): saves every
/// listed file, JSON `{chat_id, title, output_dir, saved, errors}`, text lists
/// saved paths and warns per failure on stderr. Exit 1 when a file failed.
///
/// # Errors
/// When the folder cannot be created or the operation is cancelled.
pub(super) async fn download_files(
    invocation: &Invocation,
    client: &mut Client,
    files: &ChatFiles,
) -> Result<CliOutput, CliError> {
    let dir = output_dir(invocation)?;
    let (saved, save_errors) = save_embed_files(client, &files.downloads, &dir).await?;
    let errors: Vec<Value> = files
        .errors
        .iter()
        .map(|e| json!({"embed_id": e.embed_id, "message": e.message}))
        .chain(
            save_errors
                .iter()
                .map(|e| json!({"embed_id": e.embed_id, "message": e.message})),
        )
        .collect();
    let exit_code = u8::from(!save_errors.is_empty());
    let mut output = if invocation.boolean("json") {
        CliOutput::json(&json!({
            "chat_id": files.chat_id,
            "title": (!files.title.is_empty()).then_some(&files.title),
            "output_dir": dir.display().to_string(),
            "saved": saved.iter().map(|p| p.display().to_string()).collect::<Vec<_>>(),
            "errors": errors,
        }))?
    } else {
        let title = if files.title.is_empty() {
            &files.chat_id
        } else {
            &files.title
        };
        let mut text = format!("Downloaded files for {title}\n");
        if saved.is_empty() {
            text.push_str("No downloadable files found for this chat.\n");
        }
        for path in &saved {
            text.push_str(&format!("  \u{2713} {}\n", path.display()));
        }
        let mut output = CliOutput::text(text);
        for error in &errors {
            output.stderr.push_str(&format!(
                "Warning: could not download from embed {}: {}\n",
                error["embed_id"].as_str().unwrap_or(""),
                error["message"].as_str().unwrap_or("")
            ));
        }
        output
    };
    output.exit_code = exit_code;
    Ok(output)
}

/// Build a deflate ZIP of `(path inside archive, bytes)` entries in memory and
/// publish it atomically at `target` (private partial file, then rename).
///
/// # Errors
/// When the archive cannot be built or written.
pub(super) fn write_zip(target: &Path, entries: &[(String, Vec<u8>)]) -> Result<(), CliError> {
    let io =
        |e: std::io::Error| CliError::Invalid(format!("Cannot write {}: {e}", target.display()));
    let zip_error = |e: zip::result::ZipError| CliError::Invalid(format!("Cannot build ZIP: {e}"));
    let mut buffer = std::io::Cursor::new(Vec::new());
    {
        let mut zip = zip::ZipWriter::new(&mut buffer);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated)
            .compression_level(Some(6))
            .unix_permissions(0o600);
        for (path, bytes) in entries {
            zip.start_file(path.as_str(), options).map_err(zip_error)?;
            zip.write_all(bytes).map_err(io)?;
        }
        zip.finish().map_err(zip_error)?;
    }
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(io)?;
    }
    let partial = target.with_extension(format!("zip.{}.partial", std::process::id()));
    write_private_new(&partial, buffer.get_ref()).map_err(io)?;
    std::fs::rename(&partial, target).map_err(|e| {
        let _ = std::fs::remove_file(&partial);
        io(e)
    })
}

#[cfg(test)]
#[path = "chat_file_save_tests.rs"]
mod tests;
