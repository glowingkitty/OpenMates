//! Local `@file` attachments of one turn (npm `fileEmbed.ts` + the upload step
//! of `cli.ts sendMessageStreaming`).
//!
//! The shell reads the file; this module owns the rules (size limit, blocked
//! credential files, supported types), the metadata removal, the encrypted
//! upload and the embed the turn then carries. File bytes and upload keys are
//! never logged: the embed content is zeroized on drop.
//!
//! Supported here: images and PDFs. Code/text, audio, tables and Office files
//! are refused with a clear message until the core ports their embed builders.
use super::profile_upload::prepare_local_upload;
use super::upload::{UploadError, UploadFileResponse};
use super::{Client, SendEmbed};
use crate::account::ideabucket_audio::create_embed_ref;
use crate::upload_privacy::{js_extname, upload_mime_type};
use serde_json::{Value, json};
use zeroize::Zeroizing;

/// npm `MAX_PER_FILE_SIZE` (100 MB).
pub const MAX_ATTACHMENT_BYTES: u64 = 100 * 1024 * 1024;

const BLOCKED_EXTENSIONS: &[&str] = &[
    "pem",
    "key",
    "p12",
    "pfx",
    "keystore",
    "kdbx",
    "credentials",
];
const BLOCKED_NAMES: &[&str] = &[
    "id_rsa",
    "id_ed25519",
    "id_dsa",
    "id_ecdsa",
    "authorized_keys",
    "known_hosts",
    ".git-credentials",
    ".netrc",
    ".pgpass",
    ".my.cnf",
];
const IMAGE_EXTENSIONS: &[&str] = &[
    "jpg", "jpeg", "png", "webp", "gif", "heic", "heif", "bmp", "tiff", "tif", "svg",
];

/// What kind of embed a local file becomes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AttachmentKind {
    Image,
    Pdf,
}

/// Why a local file cannot be attached (the user-facing text is `Display`).
#[derive(Debug)]
pub enum AttachError {
    /// Sensitive file, npm "Blocked:" wording.
    Blocked(String),
    /// Size or type refusal.
    Rejected(String),
    /// Metadata removal or upload failed.
    Upload(UploadError),
}

impl std::fmt::Display for AttachError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Blocked(text) | Self::Rejected(text) => f.write_str(text),
            Self::Upload(error) => error.fmt(f),
        }
    }
}

impl From<UploadError> for AttachError {
    fn from(error: UploadError) -> Self {
        Self::Upload(error)
    }
}

fn extension(filename: &str) -> String {
    js_extname(filename)
        .trim_start_matches('.')
        .to_ascii_lowercase()
}

/// npm `processFiles` size/blocked/type checks for one file.
pub fn classify_attachment(filename: &str, size: u64) -> Result<AttachmentKind, AttachError> {
    let ext = extension(filename);
    if size > MAX_ATTACHMENT_BYTES {
        return Err(AttachError::Rejected(format!(
            "File too large ({}MB > 100MB limit)",
            (size as f64 / 1024.0 / 1024.0).round() as u64
        )));
    }
    if BLOCKED_EXTENSIONS.contains(&ext.as_str()) {
        return Err(AttachError::Blocked(format!(
            "Blocked: .{ext} files may contain private keys. Use --allow-sensitive to override."
        )));
    }
    if BLOCKED_NAMES.contains(&filename) {
        return Err(AttachError::Blocked(format!(
            "Blocked: '{filename}' typically contains credentials. Use --allow-sensitive to override."
        )));
    }
    if IMAGE_EXTENSIONS.contains(&ext.as_str()) {
        Ok(AttachmentKind::Image)
    } else if ext == "pdf" {
        Ok(AttachmentKind::Pdf)
    } else {
        Err(AttachError::Rejected(format!(
            "Unsupported file type: .{ext}. The native CLI attaches images and PDFs; code/text, audio, table and Office files are not supported yet."
        )))
    }
}

/// The embed a finished upload becomes (npm `uploadedContent`).
pub fn upload_embed(
    kind: AttachmentKind,
    display_name: &str,
    upload: &UploadFileResponse,
) -> SendEmbed {
    let (kind_name, status) = match kind {
        AttachmentKind::Image => ("image", "finished"),
        AttachmentKind::Pdf => ("pdf", "processing"),
    };
    let embed_ref = create_embed_ref(kind_name, &format!("{display_name}:{}", upload.embed_id));
    let mut content = json!({
        "type": kind_name,
        "status": status,
        "filename": display_name,
        "embed_ref": embed_ref,
        "content_hash": upload.content_hash,
        "s3_base_url": upload.s3_base_url,
        "files": Value::Object(upload.files.clone()),
        "aes_key": upload.aes_key.as_str(),
        "aes_nonce": upload.aes_nonce.as_str(),
        "vault_wrapped_aes_key": upload.vault_wrapped_aes_key.as_str(),
    });
    match kind {
        AttachmentKind::Image => {
            content["app_id"] = "images".into();
            content["skill_id"] = "upload".into();
            content["ai_detection"] = upload.ai_detection.clone();
        }
        AttachmentKind::Pdf => {
            content["page_count"] = upload.page_count.clone();
        }
    }
    SendEmbed {
        embed_id: upload.embed_id.clone(),
        kind: kind_name.into(),
        reference_type: None,
        status: status.into(),
        content: Some(Zeroizing::new(content.to_string())),
        text_preview: Some(Zeroizing::new(display_name.to_owned())),
        embed_ids: None,
    }
}

impl Client {
    /// Upload a user-chosen local file (metadata removed natively; types that
    /// need a non-native sanitizer are refused, never uploaded raw) and return
    /// the embed to attach to the turn.
    pub async fn attach_local_file(
        &mut self,
        filename: &str,
        bytes: Vec<u8>,
    ) -> Result<SendEmbed, AttachError> {
        let kind = classify_attachment(filename, bytes.len() as u64)?;
        let prepared = prepare_local_upload(bytes, filename, upload_mime_type(filename))?;
        let upload = self
            .upload_file_bytes(filename, &prepared.bytes, &prepared.mime_type)
            .await?;
        Ok(upload_embed(kind, filename, &upload))
    }

    /// Upload a file the CLI generated itself (no user metadata to remove),
    /// bytes unchanged.
    pub async fn attach_generated_file(
        &mut self,
        filename: &str,
        bytes: &[u8],
    ) -> Result<SendEmbed, AttachError> {
        let kind = classify_attachment(filename, bytes.len() as u64)?;
        let upload = self
            .upload_file_bytes(filename, bytes, upload_mime_type(filename))
            .await?;
        Ok(upload_embed(kind, filename, &upload))
    }
}

#[cfg(test)]
#[path = "file_attachment_tests.rs"]
mod tests;
