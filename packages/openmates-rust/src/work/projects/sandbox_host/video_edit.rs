//! Render explicitly supplied Project clips inside an isolated media view.
use super::{HostedResult, refused};
use crate::crypto::media::encrypt_media_v2;
use crate::error::Error;
use crate::source_host::{
    command_process::run_bounded,
    command_sandbox::{
        ConfinementPlan, GitAccess, Sandbox, SandboxTier, SystemPath, detect, linux_system_paths,
    },
    commands::launch_command,
};
use std::io::{self, Read};
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::time::Duration;
use zeroize::Zeroizing;

const MAX_CLIPS: usize = 6;
const MAX_INPUT_BYTES: u64 = 128 * 1024 * 1024;
const MAX_OUTPUT_BYTES: usize = 24 * 1024 * 1024;
const MAX_TOTAL_SECONDS: f64 = 180.0;

pub(super) struct Clip {
    pub(super) content: std::fs::File,
    pub(super) start_seconds: f64,
    pub(super) end_seconds: Option<f64>,
}

pub(super) struct RenderedVideo {
    pub(super) ciphertext: Vec<u8>,
    pub(super) key: crate::crypto::Key,
    pub(super) size: usize,
    pub(super) duration_seconds: f64,
}

struct Workspace(PathBuf);

impl Workspace {
    fn new() -> HostedResult<Self> {
        let path = std::env::temp_dir()
            .canonicalize()
            .map_err(|_| Error::Protocol)?
            .join(format!("openmates-video-edit-{}", uuid::Uuid::new_v4()));
        std::fs::DirBuilder::new()
            .mode(0o700)
            .create(&path)
            .map_err(|_| Error::Protocol)?;
        Ok(Self(path))
    }
}

impl Drop for Workspace {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub(super) struct MediaExecutor {
    workspace: Workspace,
    sandbox: Sandbox,
    plan: ConfinementPlan,
}

impl MediaExecutor {
    pub(super) fn new() -> HostedResult<Self> {
        let workspace = Workspace::new()?;
        let sandbox =
            detect().map_err(|_| super::HostedFileError::Refused("confinement_unavailable"))?;
        if !matches!(
            sandbox.tier,
            SandboxTier::Bubblewrap | SandboxTier::BubblewrapAppArmor
        ) {
            return refused("confinement_unavailable");
        }
        let mut system: Vec<_> = linux_system_paths()
            .into_iter()
            .filter(|entry| entry.path != Path::new("/etc"))
            .collect();
        // Debian's codec libraries link through its package alternatives.
        // Mount just that directory so the media process needs no other /etc files.
        let alternatives = PathBuf::from("/etc/alternatives");
        if alternatives.is_dir() {
            system.push(SystemPath {
                path: alternatives,
                link: None,
            });
        }
        let plan = ConfinementPlan {
            root: workspace.0.clone(),
            cwd: workspace.0.clone(),
            root_read_only: true,
            git: GitAccess::default(),
            keep: Default::default(),
            masked: Vec::new(),
            system,
            scratch: PathBuf::new(),
        };
        Ok(Self {
            workspace,
            sandbox,
            plan,
        })
    }

    pub(super) fn media_command(
        &self,
        arguments: &[String],
        duration: Duration,
        cap: usize,
    ) -> HostedResult<Vec<u8>> {
        // FFmpeg maps large codec/filter libraries even when its resident use
        // is small. The VM bounds physical RAM separately.
        let mut argv: Vec<String> = ["/usr/bin/prlimit", "--as=2147483648", "--nofile=64", "--"]
            .into_iter()
            .map(str::to_owned)
            .collect();
        argv.extend(arguments.iter().cloned());
        let command = launch_command(&self.sandbox, &self.plan, &argv)
            .map_err(|_| super::HostedFileError::Refused("confinement_unavailable"))?;
        let result = run_bounded(command, duration, cap).map_err(|_| Error::Protocol)?;
        if result.timed_out {
            return refused("video_edit_timed_out");
        }
        if result.stdout.truncated() {
            return refused("video_result_too_large");
        }
        if result.exit_code != Some(0) {
            return refused("video_processing_failed");
        }
        Ok(result.stdout.bytes)
    }

    pub(super) fn stage_source(
        &self,
        name: &str,
        mut source: impl Read,
        max_bytes: u64,
    ) -> HostedResult<()> {
        let mut file =
            std::fs::File::create_new(self.workspace.0.join(name)).map_err(|_| Error::Protocol)?;
        let copied = io::copy(&mut source.by_ref().take(max_bytes + 1), &mut file)
            .map_err(|_| Error::Protocol)?;
        if copied > max_bytes {
            return refused("media_inputs_too_large");
        }
        Ok(())
    }

    fn stage_clip(
        &self,
        index: usize,
        clip: Clip,
        remaining: u64,
    ) -> HostedResult<(String, f64, bool)> {
        let name = format!("source-{index}");
        let mut file =
            std::fs::File::create_new(self.workspace.0.join(&name)).map_err(|_| Error::Protocol)?;
        let copied = io::copy(&mut clip.content.take(remaining + 1), &mut file)
            .map_err(|_| Error::Protocol)?;
        if copied > remaining {
            return refused("video_inputs_too_large");
        }
        drop(file);
        let (duration, has_video, has_audio) = self.probe(&name)?;
        let end = clip.end_seconds.unwrap_or(duration);
        if !has_video
            || !clip.start_seconds.is_finite()
            || !end.is_finite()
            || clip.start_seconds < 0.0
            || clip.start_seconds >= end
            || end > duration + 0.000_1
        {
            return refused("invalid_video_range");
        }
        Ok((name, end - clip.start_seconds, has_audio))
    }

    fn probe(&self, name: &str) -> HostedResult<(f64, bool, bool)> {
        let mut probe: Vec<String> = [
            "/usr/bin/ffprobe",
            "-hide_banner",
            "-v",
            "error",
            "-protocol_whitelist",
            "file",
            "-format_whitelist",
            "mov,matroska,webm",
            "-show_entries",
            "format=duration:stream=codec_type",
            "-of",
            "json",
        ]
        .into_iter()
        .map(str::to_owned)
        .collect();
        probe.push(name.to_owned());
        let response = self.media_command(&probe, Duration::from_secs(8), 8192)?;
        let metadata: serde_json::Value =
            serde_json::from_slice(&response).map_err(|_| Error::Protocol)?;
        let stream = |kind: &str| {
            metadata["streams"].as_array().is_some_and(|streams| {
                streams
                    .iter()
                    .any(|stream| stream["codec_type"].as_str() == Some(kind))
            })
        };
        let Some(duration) = metadata["format"]["duration"]
            .as_str()
            .and_then(|value| value.parse::<f64>().ok())
        else {
            return refused("video_duration_unavailable");
        };
        if !duration.is_finite() || duration <= 0.0 {
            return refused("video_duration_unavailable");
        }
        Ok((duration, stream("video"), stream("audio")))
    }

    fn staged_bytes(&self, name: &str) -> HostedResult<u64> {
        Ok(std::fs::metadata(self.workspace.0.join(name))
            .map_err(|_| Error::Protocol)?
            .len())
    }
}

pub(super) fn join(clips: Vec<Clip>) -> HostedResult<RenderedVideo> {
    if !(2..=MAX_CLIPS).contains(&clips.len()) {
        return refused("invalid_video_clip_count");
    }
    let executor = MediaExecutor::new()?;
    let count = clips.len();
    let mut remaining = MAX_INPUT_BYTES;
    let mut seconds = 0.0;
    let mut arguments: Vec<String> = [
        "/usr/bin/ffmpeg",
        "-hide_banner",
        "-v",
        "error",
        "-nostdin",
        "-filter_complex_threads",
        "1",
    ]
    .into_iter()
    .map(str::to_owned)
    .collect();
    let mut filters = String::new();
    let mut streams = String::new();
    for (index, clip) in clips.into_iter().enumerate() {
        let start = clip.start_seconds;
        let (name, length, has_audio) = executor.stage_clip(index, clip, remaining)?;
        remaining -= executor.staged_bytes(&name)?;
        seconds += length;
        if seconds > MAX_TOTAL_SECONDS {
            return refused("video_result_too_long");
        }
        arguments.extend([
            "-protocol_whitelist".into(),
            "file".into(),
            "-format_whitelist".into(),
            "mov,matroska,webm".into(),
            "-ss".into(),
            start.to_string(),
            "-t".into(),
            length.to_string(),
            "-threads".into(),
            "2".into(),
            "-i".into(),
            name,
        ]);
        filters.push_str(&format!(
            "[{index}:v:0]scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p,setpts=PTS-STARTPTS[v{index}];"
        ));
        let sound = if has_audio {
            format!("[{index}:a:0]aresample=48000,aformat=channel_layouts=stereo,apad")
        } else {
            "anullsrc=r=48000:cl=stereo".to_owned()
        };
        filters.push_str(&format!(
            "{sound},atrim=duration={length},asetpts=PTS-STARTPTS[a{index}];"
        ));
        streams.push_str(&format!("[v{index}][a{index}]"));
    }
    filters.push_str(&format!("{streams}concat=n={count}:v=1:a=1[outv][outa]"));
    arguments.extend(["-filter_complex".to_owned(), filters]);
    arguments.extend(
        [
            "-map",
            "[outv]",
            "-map",
            "[outa]",
            "-c:v",
            "libx264",
            "-threads",
            "2",
            "-preset",
            "veryfast",
            "-crf",
            "23",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-movflags",
            "+frag_keyframe+empty_moov+default_base_moof",
            "-f",
            "mp4",
            "pipe:1",
        ]
        .into_iter()
        .map(str::to_owned),
    );
    let bytes = Zeroizing::new(executor.media_command(
        &arguments,
        Duration::from_secs(180),
        MAX_OUTPUT_BYTES,
    )?);
    std::fs::write(
        executor.workspace.0.join("result.mp4"),
        bytes.as_ref() as &[u8],
    )
    .map_err(|_| Error::Protocol)?;
    let (duration_seconds, has_video, _) = executor.probe("result.mp4")?;
    if !has_video {
        return refused("video_processing_failed");
    }
    let key = crate::crypto::random_key();
    let ciphertext = encrypt_media_v2(&bytes, &key)?;
    Ok(RenderedVideo {
        ciphertext,
        key,
        size: bytes.len(),
        duration_seconds,
    })
}
