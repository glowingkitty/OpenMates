//! Explicit in-VM speech recognition for a selected recording.
use super::ops::OpOutcome;
use super::tree::ProjectTree;
use super::video_edit::MediaExecutor;
use super::*;
use std::time::Duration;
use zeroize::Zeroizing;

const MAX_SOURCE_BYTES: u64 = 100 * 1024 * 1024;
const MAX_WAV_BYTES: usize = 6 * 1024 * 1024;
const MAX_TEXT_BYTES: usize = 128 * 1024;
const MAX_SECONDS: f64 = 180.0;

pub(super) struct TranscriptionPlan {
    path: String,
    revision: Value,
    embed_id: Value,
    operation_id: String,
    process: MediaExecutor,
}

impl TranscriptionPlan {
    pub(super) fn stage(tree: &mut ProjectTree, args: &Value) -> HostedResult<Self> {
        let path = normalize_path(&args["path"])?;
        let source = tree.media_plan(&json!({"path": path}))?;
        if source["revision"] != args["revision"] || source["embed_id"] != args["embed_id"] {
            return refused("media_head_changed");
        }
        let operation_id = args["operation_id"]
            .as_str()
            .ok_or(Error::Protocol)?
            .to_owned();
        let file = tree
            .media
            .get(&path)
            .ok_or(Error::Protocol)?
            .open_recording(&tree.root, &path)?;
        let process = MediaExecutor::new()?;
        process.stage_source("source", file, MAX_SOURCE_BYTES)?;
        Ok(Self {
            path,
            revision: source["revision"].clone(),
            embed_id: source["embed_id"].clone(),
            operation_id,
            process,
        })
    }

    pub(super) fn extract(&self) -> HostedResult<Zeroizing<String>> {
        let probe = [
            "/usr/bin/ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            "source",
        ]
        .map(str::to_owned);
        let probe = self
            .process
            .media_command(&probe, Duration::from_secs(8), 1024)
            .map_err(|_| HostedFileError::Refused("recording_probe_failed"))?;
        let seconds = std::str::from_utf8(&probe)
            .ok()
            .and_then(|output| output.trim().parse::<f64>().ok())
            .filter(|seconds| *seconds > 0.0 && *seconds <= MAX_SECONDS);
        if seconds.is_none() {
            return refused("transcription_duration_limit");
        }
        let decode = [
            "/usr/bin/ffmpeg",
            "-nostdin",
            "-v",
            "error",
            "-i",
            "source",
            "-map",
            "0:a:0",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
            "-f",
            "wav",
            "pipe:1",
        ]
        .map(str::to_owned);
        let wav = Zeroizing::new(
            self.process
                .media_command(&decode, Duration::from_secs(20), MAX_WAV_BYTES)
                .map_err(|_| HostedFileError::Refused("transcription_audio_decode_failed"))?,
        );
        self.process
            .stage_source("audio.wav", wav.as_slice(), MAX_WAV_BYTES as u64)?;
        let transcribe = [
            "/usr/local/bin/om-project-whisper",
            "-m",
            "/usr/local/share/om-project-whisper.bin",
            "-f",
            "audio.wav",
            "-np",
            "-ng",
            "-t",
            "2",
            "-l",
            "auto",
        ]
        .map(str::to_owned);
        let output = self
            .process
            .media_command(&transcribe, Duration::from_secs(90), MAX_TEXT_BYTES)
            .map_err(|_| HostedFileError::Refused("transcription_failed"))?;
        let text = Zeroizing::new(String::from_utf8(output).map_err(|_| Error::Protocol)?);
        if text.trim().is_empty() {
            return refused("transcription_no_speech");
        }
        Ok(text)
    }

    pub(super) fn save(self, tree: &mut ProjectTree, content: &str) -> HostedResult<OpOutcome> {
        let source = tree.media_plan(&json!({"path": self.path}))?;
        if source["revision"] != self.revision || source["embed_id"] != self.embed_id {
            return refused("media_head_changed");
        }
        tree.run_op(
            "create_file",
            &json!({
                "path": format!("{}.transcript.txt", self.path),
                "content": content,
                "operation_id": self.operation_id,
            }),
        )
    }
}
