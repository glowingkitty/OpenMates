//! Metadata for linked media whose bytes have not entered the Project workspace.
use super::{HostedHead, Value, json};
use crate::crypto::media::{MediaEncryption, decrypt_media};
use crate::error::Error;
use crate::work::projects::{HostedResult, hosted_base::refused};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use rustix::fs::{AtFlags, Mode, OFlags, mkdirat, open, openat, unlinkat};
use rustix::io::Errno;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::{Read, Seek, SeekFrom, Write};
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};
use zeroize::Zeroizing;

const MAX_ENCRYPTED_MEDIA_BYTES: usize = 100 * 1024 * 1024 + 32;
const WORKSPACE_DIR_FLAGS: OFlags = OFlags::RDONLY
    .union(OFlags::DIRECTORY)
    .union(OFlags::NOFOLLOW)
    .union(OFlags::CLOEXEC);

struct MediaCipher {
    key: Zeroizing<String>,
    nonce: Option<String>,
    layout: Option<String>,
}

pub(super) struct MediaPlaceholder {
    pub(super) embed_id: String,
    pub(super) item_id: Option<String>,
    pub(super) metadata: Value,
    pub(super) revision: u64,
    media_type: String,
    mime: String,
    size: Option<u64>,
    duration: Option<f64>,
    cipher: Option<MediaCipher>,
    pub(super) loaded: bool,
    pub(super) search_pages: Vec<String>,
    text_status: Option<&'static str>,
    body_digest: Option<[u8; 32]>,
}

/// Already-authorized media carried inside the encrypted working-state bundle.
#[derive(Serialize, Deserialize)]
pub(super) struct SavedMedia {
    embed_id: String,
    item_id: Option<String>,
    metadata: Value,
    revision: u64,
    media_type: String,
    mime: String,
    size: Option<u64>,
    duration: Option<f64>,
    key: Option<String>,
    nonce: Option<String>,
    layout: Option<String>,
    body: Option<String>,
    search_pages: Vec<String>,
    text_status: Option<String>,
}

impl MediaPlaceholder {
    pub(super) fn from_head(
        head: &HostedHead,
        embed_id: &str,
        item_id: Option<String>,
        metadata: Value,
    ) -> Option<Self> {
        let mime = head.field("file_type")?.as_str()?;
        let (media_type, subtype) = mime.split_once('/')?;
        if !(matches!(media_type, "image" | "audio" | "video") || mime == "application/pdf")
            || subtype.is_empty()
            || mime.len() > 96
            || !subtype.bytes().all(|byte| {
                byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'+' | b'_')
            })
        {
            return None;
        }
        let size = head.field("file_size").and_then(Value::as_u64);
        let duration = head
            .field("duration_seconds")
            .or_else(|| metadata.get("duration_seconds"))
            .and_then(Value::as_f64)
            .filter(|seconds| seconds.is_finite() && *seconds >= 0.0);
        let value = |field| head.field(field).and_then(Value::as_str).map(str::to_owned);
        let cipher = value("aes_key").map(|key| MediaCipher {
            key: Zeroizing::new(key),
            nonce: value("aes_nonce"),
            layout: value("encryption"),
        });
        Some(Self {
            embed_id: embed_id.to_owned(),
            item_id,
            metadata,
            revision: head.revision,
            media_type: if mime == "application/pdf" {
                "pdf"
            } else {
                media_type
            }
            .to_owned(),
            mime: mime.to_owned(),
            size,
            duration,
            cipher,
            loaded: false,
            search_pages: Vec::new(),
            text_status: None,
            body_digest: None,
        })
    }

    pub(super) fn projection(&self) -> Value {
        let mut projection = json!({
            "type": self.media_type, "mime_type": self.mime,
            "size_bytes": self.size, "duration_seconds": self.duration,
            "state": if self.loaded { "loaded" } else { "not_loaded" },
        });
        if let Some(status) = self.text_status {
            projection["text_status"] = json!(status);
        }
        projection
    }

    pub(super) fn should_load_eagerly(&self) -> bool {
        !self.loaded
            && (self.media_type == "pdf" && self.text_status.is_none()
                || self.media_type == "image" && self.size.is_some_and(|size| size < 1_000_000))
    }

    pub(super) fn open_video(&self, root: &Path, path: &str) -> HostedResult<std::fs::File> {
        if self.media_type != "video" {
            return refused("video_required");
        }
        if !self.loaded {
            return refused("media_not_loaded");
        }
        open_workspace_file(root, path)
    }

    pub(super) fn open_image_or_pdf(
        &self,
        root: &Path,
        path: &str,
    ) -> HostedResult<(std::fs::File, bool)> {
        if !matches!(self.media_type.as_str(), "image" | "pdf") {
            return refused("ocr_source_required");
        }
        if !self.loaded {
            return refused("media_not_loaded");
        }
        Ok((open_workspace_file(root, path)?, self.media_type == "pdf"))
    }

    pub(super) fn open_recording(&self, root: &Path, path: &str) -> HostedResult<std::fs::File> {
        if !matches!(self.media_type.as_str(), "audio" | "video") {
            return refused("recording_required");
        }
        if !self.loaded {
            return refused("media_not_loaded");
        }
        open_workspace_file(root, path)
    }

    pub(super) fn checkpoint_state(&self, root: &Path, path: &str, budget: usize) -> SavedMedia {
        let body = self.body_digest.and_then(|expected| {
            let file = open_workspace_file(root, path).ok()?;
            if file.metadata().ok()?.len() > budget as u64 {
                return None;
            }
            let mut bytes = Zeroizing::new(Vec::new());
            file.take(budget as u64 + 1).read_to_end(&mut bytes).ok()?;
            let current: [u8; 32] = Sha256::digest(&*bytes).into();
            (bytes.len() <= budget && current == expected).then(|| STANDARD.encode(&*bytes))
        });
        SavedMedia {
            embed_id: self.embed_id.clone(),
            item_id: self.item_id.clone(),
            metadata: self.metadata.clone(),
            revision: self.revision,
            media_type: self.media_type.clone(),
            mime: self.mime.clone(),
            size: self.size,
            duration: self.duration,
            key: self.cipher.as_ref().map(|cipher| cipher.key.to_string()),
            nonce: self.cipher.as_ref().and_then(|cipher| cipher.nonce.clone()),
            layout: self
                .cipher
                .as_ref()
                .and_then(|cipher| cipher.layout.clone()),
            body,
            search_pages: self.search_pages.clone(),
            text_status: self.text_status.map(str::to_owned),
        }
    }

    pub(super) fn restore_state(saved: SavedMedia, root: &Path, path: &str) -> HostedResult<Self> {
        let body_digest = if let Some(encoded) = saved.body {
            let bytes = Zeroizing::new(STANDARD.decode(encoded).map_err(|_| Error::Protocol)?);
            write_new_file(root, path, &bytes)?;
            Some(Sha256::digest(&*bytes).into())
        } else {
            None
        };
        Ok(Self {
            embed_id: saved.embed_id,
            item_id: saved.item_id,
            metadata: saved.metadata,
            revision: saved.revision,
            media_type: saved.media_type,
            mime: saved.mime,
            size: saved.size,
            duration: saved.duration,
            cipher: saved.key.map(|key| MediaCipher {
                key: Zeroizing::new(key),
                nonce: saved.nonce,
                layout: saved.layout,
            }),
            loaded: body_digest.is_some(),
            search_pages: saved.search_pages,
            text_status: match saved.text_status.as_deref() {
                Some("ready") => Some("ready"),
                Some("no_text_layer") => Some("no_text_layer"),
                Some("unavailable") => Some("unavailable"),
                _ => None,
            },
            body_digest,
        })
    }

    pub(super) fn materialize(
        &mut self,
        root: &Path,
        path: &str,
        encrypted_url: &str,
    ) -> HostedResult<()> {
        if self.loaded {
            return Ok(());
        }
        let encrypted = download(encrypted_url)?;
        self.materialize_ciphertext(root, path, &encrypted)
    }

    pub(super) fn discard(&mut self, root: &Path, path: &str) -> HostedResult<()> {
        if self.loaded {
            unlink_workspace_file(root, path)?;
        }
        self.loaded = false;
        self.search_pages.clear();
        self.text_status = None;
        self.body_digest = None;
        Ok(())
    }

    pub(super) fn materialize_ciphertext(
        &mut self,
        root: &Path,
        path: &str,
        encrypted: &[u8],
    ) -> HostedResult<()> {
        let Some(cipher) = &self.cipher else {
            return refused("media_key_unavailable");
        };
        let plaintext = decrypt_media(
            encrypted,
            &cipher.key,
            &MediaEncryption {
                encryption: cipher.layout.as_deref(),
                aes_nonce: cipher.nonce.as_deref(),
                legacy_nonce: cipher.nonce.as_deref(),
            },
        )
        .map_err(|_| Error::Crypto)?;
        let file = write_new_file(root, path, &plaintext)?;
        self.body_digest = Some(Sha256::digest(&plaintext).into());
        if self.media_type == "pdf" {
            match pdf_text_pages(file) {
                Ok(pages) => {
                    self.text_status = Some(if pages.iter().any(|page| !page.trim().is_empty()) {
                        "ready"
                    } else {
                        "no_text_layer"
                    });
                    self.search_pages = pages;
                }
                Err(_) => self.text_status = Some("unavailable"),
            }
        }
        self.loaded = true;
        Ok(())
    }
}

fn open_workspace_file(root: &Path, path: &str) -> HostedResult<std::fs::File> {
    let (parent, name) = workspace_parent(root, path, false).map_err(|_| Error::Protocol)?;
    let descriptor = openat(
        parent,
        name.as_str(),
        OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::NONBLOCK,
        Mode::empty(),
    )
    .map_err(|_| Error::Protocol)?;
    let file = std::fs::File::from(descriptor);
    if !file.metadata().map_err(|_| Error::Protocol)?.is_file() {
        return refused("invalid_media_file");
    }
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::media::{MEDIA_ENCRYPTION_V2, encrypt_media_v2};
    use base64::{Engine as _, engine::general_purpose::STANDARD};

    #[test]
    fn decrypts_only_the_requested_ciphertext_and_does_not_follow_links() {
        let key = [7u8; 32];
        let head = HostedHead {
            embed_key: Zeroizing::new(key),
            content: vec![
                ("file_type".to_owned(), json!("video/mp4")),
                ("aes_key".to_owned(), json!(STANDARD.encode(key))),
                ("encryption".to_owned(), json!(MEDIA_ENCRYPTION_V2)),
            ],
            revision: 1,
            has_initial_history: true,
        };
        let mut media = MediaPlaceholder::from_head(&head, "clip-1", None, json!({})).unwrap();
        let other = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(other.path(), project.path().join("escape")).unwrap();
        let encrypted = encrypt_media_v2(b"fixture video bytes", &key).unwrap();
        assert!(
            media
                .materialize_ciphertext(project.path(), "escape/clip.mp4", &encrypted)
                .is_err()
        );
        assert!(!other.path().join("clip.mp4").exists());
        assert!(
            media
                .materialize_ciphertext(project.path(), "clips/clip.mp4", b"untrusted bytes")
                .is_err()
        );
        assert!(!project.path().join("clips/clip.mp4").exists());
        media
            .materialize_ciphertext(project.path(), "clips/clip.mp4", &encrypted)
            .unwrap();
        assert_eq!(
            std::fs::read(project.path().join("clips/clip.mp4")).unwrap(),
            b"fixture video bytes"
        );
        assert_eq!(media.projection()["state"], "loaded");
        media.discard(project.path(), "clips/clip.mp4").unwrap();
        assert!(!project.path().join("clips/clip.mp4").exists());
        assert_eq!(media.projection()["state"], "not_loaded");
    }
}

fn download(value: &str) -> HostedResult<Vec<u8>> {
    let url = reqwest::Url::parse(value).map_err(|_| Error::Protocol)?;
    if url.scheme() != "https"
        || !url
            .host_str()
            .is_some_and(|host| host.ends_with(".your-objectstorage.com"))
        || url.port_or_known_default() != Some(443)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || !url.query_pairs().any(|(name, _)| name == "X-Amz-Signature")
        || url.as_str().contains(['"', '\\', '\n', '\r'])
    {
        return refused("media_url_invalid");
    }
    let mut child = Command::new("/usr/bin/curl")
        .env_clear()
        .args([
            "--disable",
            "--silent",
            "--fail",
            "--proto",
            "=https",
            "--max-time",
            "45",
            "--max-filesize",
            &MAX_ENCRYPTED_MEDIA_BYTES.to_string(),
            "--config",
            "-",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| Error::Protocol)?;
    // Hide the short-lived capability from the command line.
    let input = child
        .stdin
        .take()
        .ok_or(Error::Protocol)?
        .write_all(format!("url = \"{}\"\n", url.as_str()).as_bytes());
    let mut encrypted = Vec::new();
    let read = child
        .stdout
        .take()
        .ok_or(Error::Protocol)?
        .take(MAX_ENCRYPTED_MEDIA_BYTES as u64 + 1)
        .read_to_end(&mut encrypted);
    if input.is_err() || read.is_err() || encrypted.len() > MAX_ENCRYPTED_MEDIA_BYTES {
        let _ = child.kill();
        let _ = child.wait();
        return refused("media_fetch_failed");
    }
    if !child.wait().map_err(|_| Error::Protocol)?.success() {
        return refused("media_fetch_failed");
    }
    Ok(encrypted)
}

fn workspace_parent(
    root: &Path,
    path: &str,
    create: bool,
) -> rustix::io::Result<(rustix::fd::OwnedFd, String)> {
    let mut parent = open(root, WORKSPACE_DIR_FLAGS, Mode::empty())?;
    let mut names = path.split('/').peekable();
    while let Some(name) = names.next() {
        if matches!(name, "" | "." | "..") {
            return Err(Errno::INVAL);
        }
        if names.peek().is_none() {
            return Ok((parent, name.to_owned()));
        }
        if create {
            let permissions = Mode::RWXU | Mode::RGRP | Mode::XGRP | Mode::ROTH | Mode::XOTH;
            match mkdirat(&parent, name, permissions) {
                Ok(()) | Err(Errno::EXIST) => {}
                Err(error) => return Err(error),
            }
        }
        parent = openat(&parent, name, WORKSPACE_DIR_FLAGS, Mode::empty())?;
    }
    Err(Errno::INVAL)
}

fn write_new_file(root: &Path, path: &str, bytes: &[u8]) -> HostedResult<std::fs::File> {
    let (parent, name) = workspace_parent(root, path, true).map_err(|_| Error::Protocol)?;
    let file = openat(
        &parent,
        name.as_str(),
        OFlags::RDWR | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC,
        Mode::RUSR | Mode::WUSR | Mode::RGRP | Mode::ROTH,
    )
    .map_err(|_| Error::Protocol)?;
    let mut file = std::fs::File::from(file);
    if file.write_all(bytes).is_err() {
        let _ = unlinkat(&parent, name.as_str(), AtFlags::empty());
        return refused("media_write_failed");
    }
    Ok(file)
}

fn unlink_workspace_file(root: &Path, path: &str) -> HostedResult<()> {
    let result = workspace_parent(root, path, false)
        .and_then(|(parent, name)| unlinkat(parent, name.as_str(), AtFlags::empty()));
    match result {
        Ok(()) | Err(Errno::NOENT) => Ok(()),
        Err(_) => refused("media_cleanup_failed"),
    }
}

fn pdf_text_pages(mut file: std::fs::File) -> HostedResult<Vec<String>> {
    const MAX_TEXT_BYTES: u64 = 8 * 1024 * 1024;
    file.seek(SeekFrom::Start(0)).map_err(|_| Error::Protocol)?;
    let mut command = Command::new("/usr/bin/timeout");
    command
        .env_clear()
        .args([
            "15s",
            "/usr/bin/pdftotext",
            "-layout",
            "-enc",
            "UTF-8",
            "-",
            "-",
        ])
        .stdin(Stdio::from(file))
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    if rustix::process::geteuid().is_root() {
        command.uid(65534).gid(65534);
    }
    let mut child = command.spawn().map_err(|_| Error::Protocol)?;
    let mut output = String::new();
    let read = child
        .stdout
        .take()
        .ok_or(Error::Protocol)?
        .take(MAX_TEXT_BYTES + 1)
        .read_to_string(&mut output);
    if read.is_err() || output.len() as u64 > MAX_TEXT_BYTES {
        let _ = child.kill();
        let _ = child.wait();
        return refused("pdf_text_limit");
    }
    if !child.wait().map_err(|_| Error::Protocol)?.success() {
        return refused("pdf_text_unavailable");
    }
    Ok(output.split_terminator('\x0c').map(str::to_owned).collect())
}
