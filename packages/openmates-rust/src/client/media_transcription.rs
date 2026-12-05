//! Local media preparation and authenticated verbatim batch transcription.
use super::Client;
use super::upload::UploadError;
use crate::Error;
use serde::Serialize;
use serde_json::Value;
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use zeroize::Zeroizing;

const MAX_UPLOAD_BYTES: usize = 100 * 1024 * 1024;
const EXTRACTION_TIMEOUT: Duration = Duration::from_secs(5 * 60);

/// Presentation fields for a direct transcription. Upload credentials and
/// storage references stay within the client.
#[derive(Serialize)]
pub struct VerbatimTranscription {
    pub transcript: String,
    pub duration_seconds: Value,
    pub model: Value,
    pub credits_per_started_minute: u64,
}

impl Client {
    /// Extract only the first audio track, upload it, and return Voxtral's
    /// original transcript without routing a chat or cleanup request.
    pub async fn transcribe_local_media(
        &mut self,
        path: &Path,
    ) -> Result<VerbatimTranscription, UploadError> {
        if self.session().is_none() {
            return Err(Error::Authentication.into());
        }
        let audio = extract_audio(path).await?;
        let metadata = self.app_skill_metadata_json("audio", "transcribe").await?;
        let credits_per_started_minute = metadata["credits_per_started_minute"]
            .as_u64()
            .ok_or_else(|| {
                UploadError::Rejected(
                    "This OpenMates server has not enabled direct audio transcription yet.".into(),
                )
            })?;
        let filename = "recording.mp3";
        let upload = self
            .upload_file_bytes(filename, &audio, "audio/mpeg")
            .await?;
        let request_id = uuid::Uuid::new_v4().to_string();
        let result = self
            .transcribe_uploaded_audio_with_mode(&upload, filename, None, &request_id, true)
            .await?;
        let transcript = result.transcript_original.as_str().ok_or_else(|| {
            UploadError::Rejected("The server did not return an original transcript.".into())
        })?;
        Ok(VerbatimTranscription {
            transcript: transcript.to_owned(),
            duration_seconds: result.duration_seconds,
            model: result.model,
            credits_per_started_minute,
        })
    }
}

/// Decode to one bounded, audio-only MP3. The video, tags, subtitles, and
/// additional streams never enter the upload body, even in an M4A container.
async fn extract_audio(path: &Path) -> Result<Zeroizing<Vec<u8>>, UploadError> {
    let path = std::fs::canonicalize(path)
        .map_err(|_| UploadError::Rejected("Local media file could not be opened.".into()))?;
    if !path.is_file() {
        return Err(UploadError::Rejected(
            "The media input must be a regular file.".into(),
        ));
    }
    let mut child = Command::new("ffmpeg")
        .args([
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-protocol_whitelist",
            "file,pipe",
            "-format_whitelist",
            "mov,mp3,wav,aac,ogg,matroska,webm,flac",
            "-i",
        ])
        .arg(&path)
        .args([
            "-map",
            "0:a:0",
            "-vn",
            "-sn",
            "-dn",
            "-map_metadata",
            "-1",
            "-map_chapters",
            "-1",
            "-c:a",
            "libmp3lame",
            "-b:a",
            "64k",
            "-ac",
            "1",
            "-f",
            "mp3",
            "pipe:1",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|error| {
            if error.kind() == std::io::ErrorKind::NotFound {
                UploadError::Rejected(
                    "FFmpeg is required. Install ffmpeg and add it to PATH.".into(),
                )
            } else {
                Error::Io.into()
            }
        })?;
    let stdout = child.stdout.take().ok_or(Error::Io)?;
    let mut audio = Zeroizing::new(Vec::new());
    tokio::time::timeout(EXTRACTION_TIMEOUT, async {
        stdout
            .take(MAX_UPLOAD_BYTES as u64 + 1)
            .read_to_end(&mut audio)
            .await
            .map_err(|_| Error::Io)?;
        if audio.len() > MAX_UPLOAD_BYTES {
            return Err(UploadError::Rejected(
                "Extracted audio exceeds the 100 MiB upload limit.".into(),
            ));
        }
        if !child.wait().await.map_err(|_| Error::Io)?.success() || audio.len() < 128 {
            return Err(UploadError::Rejected(
                "No usable audio track could be extracted.".into(),
            ));
        }
        Ok(())
    })
    .await
    .map_err(|_| UploadError::Rejected("Local audio extraction timed out.".into()))??;
    Ok(audio)
}
