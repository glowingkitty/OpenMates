//! Encrypted embed file downloads (`chats files --download`, `chats download`).
//! Shared core: lists the stored files of a decrypted embed, fetches the
//! ciphertext through the short-lived `/v1/embeds/presigned-url` capability and
//! decrypts it locally with `crypto::media` (same layouts as the web client's
//! `decryptMediaPayload`). Mirrors npm `embedFileDownload.ts`; spec assertion
//! `cli.chat-files.download` in `specifications/surfaces/cli/specification.yml`.
use super::*;
use crate::crypto::media::{MediaEncryption, decrypt_media};
use std::time::Duration;
use zeroize::Zeroizing;

/// Variant order for single-output embeds (uploads, generated images).
const PRIMARY_VARIANTS: [&str; 3] = ["original", "master", "full"];
/// Whole-file fetch timeout, as in npm (`DOWNLOAD_TIMEOUT_MS`).
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(300);
/// Ciphertext size bound; generated machine files and uploads stay far below.
const MAX_ENCRYPTED_BYTES: usize = 512 * 1024 * 1024;

/// One stored file of a decrypted embed. The per-embed AES key is carried so
/// the download needs no second embed read; it is zeroized on drop and never
/// printed (the manual `Debug` redacts it).
#[derive(Clone)]
pub struct EmbedFileEntry {
    /// Embed that owns the file.
    pub embed_id: String,
    /// Variant name in the embed's `files` map (`dst`, `original`, ...).
    pub variant: String,
    /// Object key in the private chatfiles bucket.
    pub s3_key: String,
    /// Safe plain file name (no directories or reserved characters).
    pub filename: String,
    /// Declared format, e.g. `dst` or `png`.
    pub format: Option<String>,
    /// Declared MIME type.
    pub mime_type: Option<String>,
    /// Declared plaintext size.
    pub size_bytes: Option<u64>,
    encryption: Option<String>,
    aes_nonce: Option<String>,
    legacy_nonce: Option<String>,
    aes_key: Zeroizing<String>,
}

impl std::fmt::Debug for EmbedFileEntry {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("EmbedFileEntry")
            .field("embed_id", &self.embed_id)
            .field("variant", &self.variant)
            .field("filename", &self.filename)
            .finish_non_exhaustive()
    }
}

/// A downloaded, decrypted file and the name it should be saved under.
pub struct DownloadedEmbedFile {
    /// File name corrected to the real content type when the stored name lies.
    pub filename: String,
    /// Plaintext bytes, zeroized on drop.
    pub bytes: Zeroizing<Vec<u8>>,
}

fn text(value: Option<&Value>) -> Option<String> {
    value
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_owned)
}

fn extension(name: &str) -> Option<&str> {
    let base = name.rsplit('/').next().unwrap_or(name);
    match base.rfind('.') {
        Some(0) | None => None,
        Some(index) => Some(&base[index + 1..]),
    }
}

fn stem(name: &str) -> &str {
    match extension(name) {
        Some(ext) => &name[..name.len() - ext.len() - 1],
        None => name,
    }
}

/// Keep a plain file name: no directories, control or reserved characters,
/// no leading dots, at most 120 characters (npm `safeFilename`).
pub fn safe_filename(name: &str, fallback: &str) -> String {
    let normalized = name.replace('\\', "/");
    let base = normalized.rsplit('/').next().unwrap_or("");
    let cleaned: String = base
        .chars()
        .filter(|c| (*c as u32) >= 0x20 && !"<>:\"|?*".contains(*c))
        .collect();
    let cleaned: String = cleaned
        .trim_start_matches('.')
        .trim()
        .chars()
        .take(120)
        .collect();
    if cleaned.is_empty() {
        fallback.to_owned()
    } else {
        cleaned
    }
}

/// Downloadable files of one decrypted embed. Embeds whose variants name their
/// own files (embroidery: dst, pes, exp, ...) yield every variant; single-output
/// embeds (uploads with original/full/preview renditions) yield only the best
/// original rendition, so a chat download does not duplicate thumbnails.
pub fn list_embed_files(
    embed_id: &str,
    content: &Value,
    text_preview: Option<&str>,
) -> Vec<EmbedFileEntry> {
    let Some(aes_key) = text(content.get("aes_key")) else {
        return vec![];
    };
    let Some(files) = content.get("files").and_then(Value::as_object) else {
        return vec![];
    };
    let variants: Vec<(&String, &serde_json::Map<String, Value>)> = files
        .iter()
        .filter_map(|(name, value)| value.as_object().map(|v| (name, v)))
        .filter(|(_, v)| text(v.get("s3_key")).is_some())
        .collect();
    if variants.is_empty() {
        return vec![];
    }
    let short: String = embed_id.chars().take(8).collect();
    let base_name = text(content.get("filename"))
        .or_else(|| text(content.get("title")))
        .or_else(|| {
            text_preview
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .map(str::to_owned)
        })
        .unwrap_or_else(|| short.clone());
    let legacy_nonce = content
        .get("aes_nonce")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let entry = |variant: &str, value: &serde_json::Map<String, Value>, default: String| {
        let format = text(value.get("format"));
        let fallback = match (&format, extension(&default)) {
            (Some(format), None) => format!("{default}.{format}"),
            _ => default,
        };
        let named = text(value.get("filename")).unwrap_or(fallback);
        EmbedFileEntry {
            embed_id: embed_id.to_owned(),
            variant: variant.to_owned(),
            s3_key: text(value.get("s3_key")).unwrap_or_default(),
            filename: safe_filename(&named, &format!("{short}-{variant}")),
            format,
            mime_type: text(value.get("mime_type")),
            size_bytes: value.get("size_bytes").and_then(Value::as_u64),
            encryption: text(value.get("encryption")),
            aes_nonce: text(value.get("aes_nonce")),
            legacy_nonce: legacy_nonce.clone(),
            aes_key: Zeroizing::new(aes_key.clone()),
        }
    };
    if variants
        .iter()
        .any(|(_, v)| text(v.get("filename")).is_some())
    {
        return variants
            .iter()
            .map(|(name, v)| entry(name, v, format!("{}-{name}", stem(&base_name))))
            .collect();
    }
    let primary = PRIMARY_VARIANTS
        .iter()
        .find_map(|wanted| variants.iter().find(|(name, _)| name.as_str() == *wanted))
        .or_else(|| {
            variants
                .iter()
                .max_by_key(|(_, v)| v.get("size_bytes").and_then(Value::as_u64).unwrap_or(0))
        })
        .expect("variants is non-empty, checked above");
    vec![entry(primary.0, primary.1, base_name)]
}

/// Extension of the decrypted bytes for common raster/document formats.
pub fn sniff_extension(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) {
        return Some("png");
    }
    if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return Some("jpg");
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("webp");
    }
    if bytes.starts_with(b"%PDF-") {
        return Some("pdf");
    }
    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(64)])
        .trim_start()
        .to_lowercase();
    if head.starts_with("<svg")
        || (head.starts_with("<?xml")
            && String::from_utf8_lossy(&bytes[..bytes.len().min(4096)]).contains("<svg"))
    {
        return Some("svg");
    }
    None
}

/// Give single-rendition files the extension of their real bytes (an SVG
/// upload can be stored as WebP); machine-file names are never changed.
pub fn filename_for_bytes(filename: &str, bytes: &[u8]) -> String {
    let Some(sniffed) = sniff_extension(bytes) else {
        return filename.to_owned();
    };
    let current = extension(filename)
        .map(str::to_lowercase)
        .unwrap_or_default();
    if current == sniffed || (current == "jpeg" && sniffed == "jpg") {
        return filename.to_owned();
    }
    if !current.is_empty()
        && !["png", "jpg", "jpeg", "webp", "pdf", "svg"].contains(&current.as_str())
    {
        return filename.to_owned();
    }
    let base = if current.is_empty() {
        filename
    } else {
        stem(filename)
    };
    format!("{base}.{sniffed}")
}

/// Decrypt one chatfiles object. Missing marker and nonce means the nonce is
/// prefixed to the ciphertext, as npm and the web client read old objects.
///
/// # Errors
/// `Error::Crypto` for a bad key, unknown layout or failed authentication.
pub fn decrypt_embed_file_bytes(
    encrypted: &[u8],
    entry: &EmbedFileEntry,
) -> Result<Zeroizing<Vec<u8>>> {
    let external = entry.aes_nonce.as_deref().or(entry.legacy_nonce.as_deref());
    // npm treats an absent or empty external nonce as "prefixed"; crypto::media
    // spells that case as an empty legacy nonce.
    let legacy = match external {
        Some(value) if !value.is_empty() => Some(value),
        _ => Some(""),
    };
    let meta = MediaEncryption {
        encryption: entry.encryption.as_deref(),
        aes_nonce: entry.aes_nonce.as_deref().filter(|v| !v.is_empty()),
        legacy_nonce: legacy,
    };
    decrypt_media(encrypted, entry.aes_key.as_str(), &meta).map_err(|_| Error::Crypto)
}

impl Client {
    /// Fetch and decrypt one embed file: ask the API for a short-lived
    /// presigned URL (authenticated), GET the ciphertext without credentials,
    /// decrypt locally. Nothing is written or cached here.
    ///
    /// # Errors
    /// `Error::Invalid` when the API gives no URL or the object cannot be
    /// fetched, `Error::Crypto` when decryption fails, `Error::Cancelled` on cancel.
    pub async fn download_embed_file(
        &mut self,
        entry: &EmbedFileEntry,
    ) -> Result<DownloadedEmbedFile> {
        let mut query = url::form_urlencoded::Serializer::new(String::new());
        query.append_pair("s3_key", &entry.s3_key);
        let path = format!("/v1/embeds/presigned-url?{}", query.finish());
        let response = self.request(Method::GET, &path, None).await?;
        let url = response["url"]
            .as_str()
            .filter(|v| v.starts_with("https://") || v.starts_with("http://"))
            .ok_or(Error::Invalid(
                "The server returned no download URL for this file.",
            ))?
            .to_owned();
        let cancel = self.operation_cancel.clone();
        let parsed = url::Url::parse(&url).map_err(|_| Error::Protocol)?;
        let fetch = async {
            let mut response = crate::platform::http::client()?
                .get(parsed)
                .timeout(DOWNLOAD_TIMEOUT)
                .send()
                .await
                .map_err(|_| Error::Invalid("Downloading the encrypted file failed."))?;
            if !response.status().is_success() {
                return Err(Error::Invalid("Downloading the encrypted file failed."));
            }
            let mut bytes = Vec::new();
            // Chunked read works on native and in the browser binding alike and
            // stops at the size bound instead of buffering an oversized body.
            while let Some(chunk) = response
                .chunk()
                .await
                .map_err(|_| Error::Invalid("Downloading the encrypted file failed."))?
            {
                bytes.extend_from_slice(&chunk);
                if bytes.len() > MAX_ENCRYPTED_BYTES {
                    return Err(Error::Invalid(
                        "The encrypted file is too large to download.",
                    ));
                }
            }
            Ok(bytes)
        };
        let encrypted = tokio::select! {
            biased;
            () = cancel.cancelled() => return Err(Error::Cancelled),
            result = fetch => result?,
        };
        let bytes = decrypt_embed_file_bytes(&encrypted, entry)?;
        Ok(DownloadedEmbedFile {
            filename: filename_for_bytes(&entry.filename, &bytes),
            bytes,
        })
    }
}

#[cfg(test)]
#[path = "chat_file_download_tests.rs"]
mod tests;
