//! Terminal input and output for direct, local media transcription.
use super::{CliError, CliOutput, Invocation, handlers};
use crate::client::Client;
use openmates_sdk::client::upload::UploadError;
use serde_json::json;
use std::io::Write;
use std::path::{Path, PathBuf};
use tokio_util::sync::CancellationToken;

const RATE: u32 = 3;
const USAGE: &str = "openmates apps audio transcribe --file <path> [--output <path>] [--json]";
const MEDIA: &str = "Local audio or video file, including M4A, MOV and MP4. FFmpeg uploads only the extracted audio.";

pub(super) fn is_skill_info(invocation: &Invocation) -> bool {
    invocation.positionals.as_slice() == ["audio", "transcribe"]
}

pub(super) async fn skill_info(
    invocation: &Invocation,
    client: &mut Client,
) -> Result<CliOutput, CliError> {
    handlers::flags(invocation, &[])?;
    let mut metadata = client
        .app_skill_metadata_json("audio", "transcribe")
        .await?;
    metadata["cli_usage"] = json!(USAGE);
    metadata["credits_per_started_minute"] = json!(RATE);
    metadata["cli_parameters"] = json!([
        {"name": "--file", "required": true, "description": MEDIA},
        {"name": "--output", "required": false, "description": "Write plain transcript text to a new file."},
        {"name": "--json", "required": false, "description": "Return transcript and metadata as JSON."}
    ]);
    if invocation.boolean("json") {
        return CliOutput::json(&metadata);
    }
    Ok(CliOutput::text(format!(
        "Audio transcribe\n\n{USAGE}\n\n  --file    {MEDIA}\n  --output  Write plain transcript text to a new file.\n  --json    Return transcript and metadata as JSON.\n\n{RATE} credits per started minute."
    )))
}

fn path(raw: &str) -> Result<PathBuf, CliError> {
    let expanded = match raw.strip_prefix("~/") {
        Some(rest) => PathBuf::from(
            std::env::var_os("HOME").ok_or_else(|| CliError::Invalid("HOME is unset.".into()))?,
        )
        .join(rest),
        None => PathBuf::from(raw),
    };
    std::path::absolute(expanded).map_err(|_| CliError::Client(crate::error::Error::Io))
}

pub(super) async fn execute(
    invocation: &Invocation,
    client: &mut Client,
    cancel: CancellationToken,
) -> Result<CliOutput, CliError> {
    handlers::flags(invocation, &["file", "output"])?;
    if invocation.has("api-key") {
        return Err(CliError::Invalid(
            "Transcription needs a signed-in CLI session for encrypted upload.".into(),
        ));
    }
    let input = path(
        invocation
            .text("file")
            .ok_or_else(|| CliError::Invalid(format!("Missing --file. Usage: {USAGE}")))?,
    )?;
    let output_path = invocation.text("output").map(path).transpose()?;
    if let Some(output) = &output_path {
        if output.symlink_metadata().is_ok() || !output.parent().is_some_and(Path::is_dir) {
            return Err(CliError::Invalid(
                "--output must name a new file in an existing folder.".into(),
            ));
        }
    }

    client.set_operation_cancel(cancel.clone());
    let result = tokio::select! {
        () = cancel.cancelled() => return Err(crate::error::Error::Cancelled.into()),
        result = client.transcribe_local_media(&input) => result.map_err(|error| match error {
            UploadError::Client(error) => CliError::Client(error),
            UploadError::Rejected(message) => CliError::Contract {code: "audio_transcription_failed", message},
        })?,
    };
    if let Some(output) = &output_path {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(output)
            .map_err(|_| CliError::Client(crate::error::Error::Io))?;
        if file.write_all(result.transcript.as_bytes()).is_err() {
            drop(file);
            let _ = std::fs::remove_file(output);
            return Err(CliError::Client(crate::error::Error::Io));
        }
    }
    if invocation.boolean("json") {
        return CliOutput::json(&json!({
            "transcript": result.transcript,
            "model": result.model,
            "duration_seconds": result.duration_seconds,
            "credits_per_started_minute": result.credits_per_started_minute,
            "output": output_path,
        }));
    }
    let mut output = if output_path.is_some() {
        CliOutput::text("")
    } else {
        CliOutput::text(result.transcript)
    };
    if output_path.is_some() {
        output.stdout.clear();
    }
    output.stderr = format!(
        "{} credits per started minute.\n",
        result.credits_per_started_minute
    );
    Ok(output)
}
