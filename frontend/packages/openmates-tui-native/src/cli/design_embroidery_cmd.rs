//! `openmates apps design embroidery` (npm `handleDesignEmbroidery`, spec
//! `cli.design.embroidery-command`). design.embroidery is chat-only, so this
//! adapter runs it like the web app: one turn in a temporary chat with the SVG
//! attached (`send_with_files`), poll the chat's `embroidery_design` result
//! embeds, save their decrypted machine files, then delete the chat unless
//! `--keep-chat`. Settings, prompt and result rules live in the shared core
//! (`openmates_sdk::client::design_embroidery`); this module only does files,
//! waiting, progress and output.
use super::super::chat_file_save::save_embed_files;
use super::super::{CliError, CliOutput, Invocation, handlers, terminal_text};
use crate::client::Client;
use crate::model::{Mutation, Workspace};
use openmates_sdk::client::chat_file_download::list_embed_files;
use openmates_sdk::client::design_embroidery::{
    EMBROIDERY_RESULT_TYPE, EmbroideryArgs, MISSING_RESULT_GRACE_SECS, POLL_INTERVAL_SECS,
    embroidery_prompt, embroidery_results, embroidery_summary, parse_settings,
};
use openmates_sdk::client::{SendOptions, SendStatus};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tokio_util::sync::CancellationToken;

const COMMAND: &str = "apps design embroidery";
const FLAGS: &[&str] = &[
    "file",
    "width",
    "width-mm",
    "hoop",
    "fabric",
    "border-mm",
    "border",
    "border-colour",
    "border-color",
    "fit-hoop",
    "applique",
    "output",
    "timeout",
    "keep-chat",
];

/// npm `printDesignEmbroideryHelp`, verbatim.
pub(super) const HELP: &str = "Design embroidery command:
  openmates apps design embroidery --file <graphic.svg> --width <mm> [options]

Turns a local SVG into embroidery machine files (DST, PES, EXP, JEF, VP3) plus a
stitch preview and the prepared SVG, saved decrypted to --output. The graphic is
uploaded encrypted into a temporary chat that runs design.embroidery (charged like
the same request in a chat) and the chat is deleted afterwards.

Options:
  --file <path>          Local .svg graphic (required; vectorize photos first).
  --width <mm>           Design width in millimetres, 20-400 (required unless --fit-hoop).
  --hoop <size>          100x100, 130x180, 160x260, 200x300 or none. Default: none.
  --fit-hoop             Size the design to fill --hoop instead of --width.
  --fabric <kind>        normal, light or stretchy. Default: normal.
  --border-mm <mm>       Add a sew-on border, 1-8 mm (with --applique: the satin edge, 2-8 mm, default 3).
  --applique             Appliqué: tack-down and satin edge in one file, one stop (trim the fabric there).
  --border-colour <hex>  Border thread colour. Default: #000000.
  --output <dir>         Folder for the files. Default: ./<file name>-embroidery
  --timeout <seconds>    Wait limit for the conversion. Default: 900.
  --keep-chat            Keep the temporary chat instead of deleting it.
  --json                 Print the result summary and saved paths as JSON.

Examples:
  openmates apps design embroidery --file ./graphic.svg --width 90 --hoop 100x100
  openmates apps design embroidery --file ./logo.svg --width 70 --fabric stretchy --border-mm 2 --output ./logo-files --json";

/// Only `apps design embroidery` is handled here.
pub(super) fn supported(invocation: &Invocation) -> bool {
    invocation.command_path() == COMMAND
}

/// npm refuses API-key and signed-out use before anything is read.
pub(super) fn needs_session() -> CliError {
    CliError::Invalid(
        "design embroidery needs a logged-in CLI session (it uploads the graphic into a temporary encrypted chat).\nRun: openmates login".into(),
    )
}

fn text_flag(invocation: &Invocation, names: &[&str]) -> Option<String> {
    names
        .iter()
        .find_map(|name| invocation.text(name))
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_owned)
}

struct Request {
    file: PathBuf,
    output_dir: PathBuf,
    keep_chat: bool,
    settings: openmates_sdk::client::design_embroidery::EmbroiderySettings,
}

/// npm `parseEmbroideryOptions`: local checks, then the shared setting rules.
fn parse(invocation: &Invocation) -> Result<Request, String> {
    let cwd =
        std::env::current_dir().map_err(|e| format!("Cannot read the current folder: {e}"))?;
    let raw = text_flag(invocation, &["file"])
        .or_else(|| invocation.positionals.first().cloned())
        .ok_or("Missing --file <graphic.svg>.")?;
    let file = cwd.join(&raw);
    if !file.is_file() {
        return Err(format!("File not found: {raw}"));
    }
    if !file
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("svg"))
    {
        return Err("design embroidery needs a vector graphic (.svg). Vectorize a photo first, e.g. in a chat with images.vectorize.".into());
    }
    let settings = parse_settings(&EmbroideryArgs {
        width: text_flag(invocation, &["width", "width-mm"]),
        hoop: text_flag(invocation, &["hoop"]),
        fabric: text_flag(invocation, &["fabric"]),
        border_mm: text_flag(invocation, &["border-mm", "border"]),
        border_colour: text_flag(invocation, &["border-colour", "border-color"]),
        fit_hoop: invocation.boolean("fit-hoop"),
        applique: invocation.boolean("applique"),
        timeout: text_flag(invocation, &["timeout"]),
    })?;
    let stem = file
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let output_dir = cwd
        .join(text_flag(invocation, &["output"]).unwrap_or_else(|| format!("{stem}-embroidery")));
    Ok(Request {
        file,
        output_dir,
        keep_chat: invocation.boolean("keep-chat"),
        settings,
    })
}

/// `@file` mentions end at whitespace (npm): a path with spaces is copied to a
/// private temporary folder under a safe name. The folder is removed on drop.
struct MentionFile {
    path: String,
    temp_dir: Option<PathBuf>,
}

impl MentionFile {
    fn new(file: &Path) -> Result<Self, CliError> {
        let path = file.display().to_string();
        if !path.chars().any(char::is_whitespace) {
            return Ok(Self {
                path,
                temp_dir: None,
            });
        }
        let dir = std::env::temp_dir().join(format!(
            "openmates-embroidery-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_nanos())
        ));
        let io = |e: std::io::Error| CliError::Invalid(format!("Cannot prepare the graphic: {e}"));
        std::fs::create_dir(&dir).map_err(io)?;
        let name: String = file
            .file_name()
            .map(|n| {
                n.to_string_lossy()
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join("-")
            })
            .unwrap_or_else(|| "graphic.svg".into());
        let target = dir.join(name);
        let copied = std::fs::copy(file, &target);
        let mention = Self {
            path: target.display().to_string(),
            temp_dir: Some(dir),
        };
        copied.map_err(io)?;
        Ok(mention)
    }
}

impl Drop for MentionFile {
    fn drop(&mut self) {
        if let Some(dir) = &self.temp_dir {
            // Best effort: a leftover private temp copy is not worth failing the run.
            let _ = std::fs::remove_dir_all(dir);
        }
    }
}

fn progress(json: bool, line: &str) {
    if !json {
        eprintln!("\x1b[2m{line}\x1b[0m");
    }
}

async fn sleep_or_cancel(cancel: &CancellationToken, secs: u64) -> Result<(), CliError> {
    tokio::select! {
        () = cancel.cancelled() => Err(CliError::Client(crate::error::Error::Cancelled)),
        () = tokio::time::sleep(Duration::from_secs(secs)) => Ok(()),
    }
}

/// npm `waitForResults`: poll until every result is final, failing when no
/// result appears within the grace period or the run exceeds the timeout.
async fn wait_for_results(
    client: &mut Client,
    chat_id: &str,
    timeout_secs: u64,
    json: bool,
    cancel: &CancellationToken,
) -> Result<Vec<(String, Value)>, CliError> {
    let started = Instant::now();
    let mut last_stage = String::new();
    loop {
        let embeds = client
            .chat_embeds_of_type(chat_id, EMBROIDERY_RESULT_TYPE)
            .await?;
        let state = embroidery_results(embeds.iter().map(|(_, c)| (EMBROIDERY_RESULT_TYPE, c)));
        if state.settled() {
            return Ok(embeds);
        }
        let stage = state.stage();
        if !stage.is_empty() && stage != last_stage {
            progress(json, &format!("Converting: {}", terminal_text(&stage)));
            last_stage = stage;
        }
        let elapsed = started.elapsed().as_secs();
        if !state.seen() && elapsed > MISSING_RESULT_GRACE_SECS {
            return Err(CliError::Invalid("The assistant did not start design.embroidery for this graphic. No machine files were made.".into()));
        }
        if elapsed > timeout_secs {
            return Err(CliError::Invalid(format!(
                "The conversion did not finish within {timeout_secs} s."
            )));
        }
        sleep_or_cancel(cancel, POLL_INTERVAL_SECS).await?;
    }
}

struct Outcome {
    chat_id: Option<String>,
    chat_deleted: bool,
    summaries: Vec<Value>,
    saved: Vec<PathBuf>,
    errors: Vec<(String, String)>,
}

async fn run(
    client: &mut Client,
    request: &Request,
    json: bool,
    cancel: &CancellationToken,
    outcome: &mut Outcome,
) -> Result<(), CliError> {
    let mention = MentionFile::new(&request.file)?;
    let name = request
        .file
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    progress(
        json,
        &format!(
            "Uploading {} and starting the conversion…",
            terminal_text(&name)
        ),
    );
    let prompt = embroidery_prompt(&request.settings, &mention.path);
    let turn = super::super::send::send_with_files(
        client,
        None,
        &prompt,
        std::slice::from_ref(&mention.path),
        SendOptions::default(),
        cancel.clone(),
    )
    .await?;
    outcome.chat_id = Some(turn.chat_id.clone());
    if matches!(turn.status, SendStatus::WaitingForUser) {
        return Err(CliError::Invalid("The assistant asked a question instead of converting the graphic. No machine files were made.".into()));
    }
    let embeds = wait_for_results(
        client,
        &turn.chat_id,
        request.settings.timeout_secs,
        json,
        cancel,
    )
    .await?;
    let state = embroidery_results(embeds.iter().map(|(_, c)| (EMBROIDERY_RESULT_TYPE, c)));
    if state.finished.is_empty() {
        return Err(CliError::Invalid(format!(
            "Embroidery conversion failed: {}",
            state.failure_reason()
        )));
    }
    progress(json, "Downloading and decrypting the machine files…");
    let finished: Vec<&(String, Value)> = embeds
        .iter()
        .filter(|(_, c)| c["status"].as_str() == Some("finished"))
        .collect();
    let entries: Vec<_> = finished
        .iter()
        .flat_map(|(id, content)| list_embed_files(id, content, None))
        .collect();
    let (saved, errors) = save_embed_files(client, &entries, &request.output_dir).await?;
    outcome.summaries = finished
        .iter()
        .map(|(_, c)| embroidery_summary(c))
        .collect();
    outcome.saved = saved;
    outcome.errors = errors
        .into_iter()
        .map(|e| (e.embed_id, e.message))
        .collect();
    Ok(())
}

fn render(json: bool, request: &Request, outcome: &Outcome) -> Result<CliOutput, CliError> {
    let saved: Vec<String> = outcome
        .saved
        .iter()
        .map(|p| p.display().to_string())
        .collect();
    let mut output = if json {
        CliOutput::json(&json!({
            "status": if outcome.errors.is_empty() { "completed" } else { "partial" },
            "output_dir": request.output_dir.display().to_string(),
            "files": saved,
            "results": outcome.summaries,
            "errors": outcome.errors.iter().map(|(id, m)| json!({"embed_id": id, "message": m})).collect::<Vec<_>>(),
            "temporary_chat_deleted": outcome.chat_deleted,
        }))?
    } else {
        let mut text = String::new();
        let show = |v: &Value, fallback: &str| match v {
            Value::Null => fallback.to_owned(),
            Value::String(s) => terminal_text(s),
            other => other.to_string(),
        };
        for summary in &outcome.summaries {
            text.push_str(&format!(
                "Embroidery › {}\n",
                show(&summary["title"], "design")
            ));
            let size = if summary["width_mm"].is_null() {
                "unknown size".to_owned()
            } else {
                format!(
                    "{} x {} mm",
                    show(&summary["width_mm"], "?"),
                    show(&summary["height_mm"], "?")
                )
            };
            text.push_str(&format!(
                "  {size} · {} stitches · {} thread changes · ~{} min\n",
                show(&summary["stitch_count"], "?"),
                show(&summary["thread_changes"], "0"),
                show(&summary["estimated_minutes"], "?")
            ));
            if !summary["hoop"].is_null() {
                text.push_str(&format!(
                    "  Hoop {}: {}\n",
                    show(&summary["hoop"], ""),
                    show(&summary["fits_hoop"], "?")
                ));
            }
            for note in summary["notes"].as_array().into_iter().flatten() {
                text.push_str(&format!("  · {}\n", show(note, "")));
            }
        }
        for path in &saved {
            text.push_str(&format!("Saved {path}\n"));
        }
        if !outcome.chat_deleted {
            text.push_str(&format!(
                "Temporary chat kept: {}\n",
                outcome.chat_id.as_deref().unwrap_or("")
            ));
        }
        CliOutput::text(text)
    };
    for (id, message) in &outcome.errors {
        output.stderr.push_str(&format!(
            "Could not save {id}: {}\n",
            terminal_text(message)
        ));
    }
    output.exit_code = u8::from(!outcome.errors.is_empty());
    Ok(output)
}

/// Run one conversion end to end. The temporary chat is deleted afterwards
/// (also after a failure or timeout) unless `--keep-chat`.
///
/// # Errors
/// Invalid options (npm message plus help), upload/send failures, a question
/// instead of a conversion, a failed conversion, timeout or cancellation.
pub(super) async fn execute(
    invocation: &Invocation,
    client: &mut Client,
    cancel: CancellationToken,
) -> Result<CliOutput, CliError> {
    if invocation.boolean("help") {
        return Ok(CliOutput::text(format!("{HELP}\n")));
    }
    handlers::flags(invocation, FLAGS)?;
    let request =
        parse(invocation).map_err(|message| CliError::Invalid(format!("{message}\n\n{HELP}")))?;
    let json = invocation.boolean("json");
    client.set_operation_cancel(cancel.clone());
    let mut outcome = Outcome {
        chat_id: None,
        chat_deleted: false,
        summaries: vec![],
        saved: vec![],
        errors: vec![],
    };
    let result = run(client, &request, json, &cancel, &mut outcome).await;
    if let (Some(chat_id), false) = (outcome.chat_id.clone(), request.keep_chat) {
        // Deleted on every path (npm `finally`); a failed delete is reported
        // after the run's own error, never hidden.
        client
            .mutate(Mutation::Delete {
                workspace: Workspace::Chats,
                id: chat_id,
            })
            .await?;
        outcome.chat_deleted = true;
    }
    result?;
    render(json, &request, &outcome)
}

#[cfg(test)]
#[path = "design_embroidery_cmd_tests.rs"]
mod tests;
