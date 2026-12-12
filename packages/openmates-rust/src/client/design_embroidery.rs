//! Shared rules of the CLI embroidery conversion (`apps design embroidery`;
//! mirrors npm `designEmbroidery.ts`, spec `cli.design.embroidery-command`).
//! design.embroidery is a chat-only skill: the shell uploads the SVG into a
//! temporary chat, sends the prompt built here, polls the chat's
//! `embroidery_design` embeds, then saves their files and deletes the chat.
//! This module owns the setting limits, the exact prompt, the result
//! classification and the summary, so every shell behaves identically.
use serde_json::{Map, Value, json};

/// Hoop sizes the server accepts (backend/apps/design/embroidery/request.py).
pub const EMBROIDERY_HOOPS: [&str; 5] = ["100x100", "130x180", "160x260", "200x300", "none"];
/// Fabric kinds the server accepts.
pub const EMBROIDERY_FABRICS: [&str; 3] = ["light", "normal", "stretchy"];
/// Embed type of a conversion result.
pub const EMBROIDERY_RESULT_TYPE: &str = "embroidery_design";
/// Default wait for a conversion, in seconds (npm: 15 minutes).
pub const DEFAULT_TIMEOUT_SECS: u64 = 15 * 60;
/// Poll interval while a result is processing, in seconds.
pub const POLL_INTERVAL_SECS: u64 = 5;
/// How long to look for a result embed after a turn that did not start one.
pub const MISSING_RESULT_GRACE_SECS: u64 = 60;

const WIDTH_MM: (f64, f64) = (20.0, 400.0);
const BORDER_MM: (f64, f64) = (1.0, 8.0);
const MIN_APPLIQUE_SATIN_MM: f64 = 2.0;
const MIN_TIMEOUT_SECS: f64 = 30.0;

/// Raw command-line values before validation (shell-parsed strings).
#[derive(Debug, Default, Clone)]
pub struct EmbroideryArgs {
    /// `--width`/`--width-mm`.
    pub width: Option<String>,
    /// `--hoop`.
    pub hoop: Option<String>,
    /// `--fabric`.
    pub fabric: Option<String>,
    /// `--border-mm`/`--border`.
    pub border_mm: Option<String>,
    /// `--border-colour`/`--border-color`.
    pub border_colour: Option<String>,
    /// `--fit-hoop`.
    pub fit_hoop: bool,
    /// `--applique`.
    pub applique: bool,
    /// `--timeout` in seconds.
    pub timeout: Option<String>,
}

/// Validated conversion settings.
#[derive(Debug, Clone, PartialEq)]
pub struct EmbroiderySettings {
    /// Design width in millimetres (100 when `fit_hoop` replaces it).
    pub width_mm: f64,
    /// One of [`EMBROIDERY_HOOPS`].
    pub hoop: String,
    /// One of [`EMBROIDERY_FABRICS`].
    pub fabric: String,
    /// Sew-on border (or appliqué satin) width.
    pub border_mm: Option<f64>,
    /// Border thread colour, `#rrggbb`.
    pub border_colour: Option<String>,
    /// Scale the design to the hoop instead of `width_mm`.
    pub fit_hoop: bool,
    /// Tack-down plus satin edge with one stop.
    pub applique: bool,
    /// Wait limit in seconds.
    pub timeout_secs: u64,
}

fn mm(raw: &str, flag: &str, (min, max): (f64, f64)) -> Result<f64, String> {
    raw.trim()
        .parse::<f64>()
        .ok()
        .filter(|v| v.is_finite() && *v >= min && *v <= max)
        .ok_or_else(|| {
            format!(
                "{flag} must be a number of millimetres between {} and {}.",
                fmt_num(min),
                fmt_num(max)
            )
        })
}

/// npm prints numbers without a trailing `.0`.
fn fmt_num(value: f64) -> String {
    if value.fract() == 0.0 && value.abs() < 1e15 {
        format!("{}", value as i64)
    } else {
        format!("{value}")
    }
}

fn hex_colour(value: &str) -> bool {
    value.len() == 7 && value.starts_with('#') && value[1..].chars().all(|c| c.is_ascii_hexdigit())
}

/// Validate settings before anything is uploaded or charged.
///
/// # Errors
/// The npm error text for the first invalid value.
pub fn parse_settings(args: &EmbroideryArgs) -> Result<EmbroiderySettings, String> {
    let text = |v: &Option<String>| {
        v.as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_owned)
    };
    let width = text(&args.width);
    if width.is_none() && !args.fit_hoop {
        return Err("Missing --width <mm> (or --fit-hoop with --hoop).".into());
    }
    let width_mm = match width {
        Some(raw) => mm(&raw, "--width", WIDTH_MM)?,
        None => 100.0,
    };
    let hoop = text(&args.hoop).unwrap_or_else(|| "none".into());
    if !EMBROIDERY_HOOPS.contains(&hoop.as_str()) {
        return Err(format!(
            "--hoop must be one of: {}.",
            EMBROIDERY_HOOPS.join(", ")
        ));
    }
    if args.fit_hoop && hoop == "none" {
        return Err("--fit-hoop needs --hoop <size>.".into());
    }
    let fabric = text(&args.fabric).unwrap_or_else(|| "normal".into());
    if !EMBROIDERY_FABRICS.contains(&fabric.as_str()) {
        return Err(format!(
            "--fabric must be one of: {}.",
            EMBROIDERY_FABRICS.join(", ")
        ));
    }
    let border_mm = text(&args.border_mm)
        .map(|raw| mm(&raw, "--border-mm", BORDER_MM))
        .transpose()?;
    let border_colour = text(&args.border_colour);
    if border_colour.as_deref().is_some_and(|c| !hex_colour(c)) {
        return Err("--border-colour must be a hex colour like #000000.".into());
    }
    if border_colour.is_some() && border_mm.is_none() && !args.applique {
        return Err("--border-colour needs --border-mm.".into());
    }
    if args.applique && border_mm.is_some_and(|b| b < MIN_APPLIQUE_SATIN_MM) {
        return Err(format!(
            "--applique needs --border-mm of at least {}.",
            fmt_num(MIN_APPLIQUE_SATIN_MM)
        ));
    }
    let timeout = match text(&args.timeout) {
        Some(raw) => raw
            .parse::<f64>()
            .ok()
            .filter(|v| v.is_finite() && *v >= MIN_TIMEOUT_SECS)
            .ok_or_else(|| "--timeout must be at least 30 seconds.".to_owned())?,
        None => DEFAULT_TIMEOUT_SECS as f64,
    };
    Ok(EmbroiderySettings {
        width_mm,
        hoop,
        fabric,
        border_mm,
        border_colour,
        fit_hoop: args.fit_hoop,
        applique: args.applique,
        timeout_secs: timeout.ceil() as u64,
    })
}

/// The one instruction sent with the uploaded graphic (npm
/// `buildEmbroideryPrompt`, byte-identical); `file_token` is the `@` mention.
pub fn embroidery_prompt(settings: &EmbroiderySettings, file_token: &str) -> String {
    let mut parts = vec![if settings.fit_hoop {
        "fit_hoop=true".to_owned()
    } else {
        format!("width_mm={}", fmt_num(settings.width_mm))
    }];
    parts.push(format!("hoop={}", settings.hoop));
    parts.push(format!("fabric={}", settings.fabric));
    if let Some(border) = settings.border_mm {
        parts.push(format!("border_mm={}", fmt_num(border)));
    }
    if let Some(colour) = &settings.border_colour {
        parts.push(format!("border_colour={colour}"));
    }
    if settings.applique {
        parts.push("applique=true".into());
    }
    format!(
        "Convert the attached SVG graphic into embroidery machine files with design.embroidery. \
         Use the attached graphic unchanged as the source and exactly these settings: {}. \
         Do not create, redraw or vectorize another graphic, and do not ask follow-up questions.\n\n@{file_token}",
        parts.join(", ")
    )
}

/// Result embeds of one conversation split by status.
#[derive(Debug, Default)]
pub struct EmbroideryResults<'a> {
    /// `status == finished`.
    pub finished: Vec<&'a Value>,
    /// `error`, `failed` or `cancelled`.
    pub failed: Vec<&'a Value>,
    /// Anything else (processing).
    pub pending: Vec<&'a Value>,
}

impl EmbroideryResults<'_> {
    /// All results are final (none pending) and at least one exists.
    pub fn settled(&self) -> bool {
        self.pending.is_empty() && !(self.finished.is_empty() && self.failed.is_empty())
    }
    /// Any result exists, in any state.
    pub fn seen(&self) -> bool {
        !(self.finished.is_empty() && self.failed.is_empty() && self.pending.is_empty())
    }
    /// The pending stages joined for progress output (`""` when none).
    pub fn stage(&self) -> String {
        self.pending
            .iter()
            .map(|c| {
                c["stage"]
                    .as_str()
                    .or_else(|| c["status"].as_str())
                    .unwrap_or("processing")
                    .to_owned()
            })
            .collect::<Vec<_>>()
            .join(", ")
    }
    /// The joined failure reasons (npm text).
    pub fn failure_reason(&self) -> String {
        self.failed
            .iter()
            .map(|c| {
                c["error"]
                    .as_str()
                    .unwrap_or("conversion failed")
                    .to_owned()
            })
            .collect::<Vec<_>>()
            .join("; ")
    }
}

/// Classify decrypted embed contents `(type, content)` of a chat.
pub fn embroidery_results<'a>(
    embeds: impl IntoIterator<Item = (&'a str, &'a Value)>,
) -> EmbroideryResults<'a> {
    let mut results = EmbroideryResults::default();
    for (kind, content) in embeds {
        if kind != EMBROIDERY_RESULT_TYPE {
            continue;
        }
        match content["status"].as_str().unwrap_or("processing") {
            "finished" => results.finished.push(content),
            "error" | "failed" | "cancelled" => results.failed.push(content),
            _ => results.pending.push(content),
        }
    }
    results
}

/// Plain summary of a finished result for text and JSON output (npm
/// `embroiderySummary`; key set and null defaults match).
pub fn embroidery_summary(content: &Value) -> Value {
    let mut out = Map::new();
    for key in [
        "title",
        "width_mm",
        "height_mm",
        "stitch_count",
        "thread_changes",
        "estimated_minutes",
        "thread_length_m",
        "hoop",
        "fits_hoop",
        "fabric",
        "border_mm",
    ] {
        out.insert(key.into(), content.get(key).cloned().unwrap_or(Value::Null));
    }
    out.insert("applique".into(), json!(content["applique"] == json!(true)));
    for key in ["threads", "notes"] {
        let list = content
            .get(key)
            .filter(|v| v.is_array())
            .cloned()
            .unwrap_or_else(|| json!([]));
        out.insert(key.into(), list);
    }
    Value::Object(out)
}

#[cfg(test)]
#[path = "design_embroidery_tests.rs"]
mod tests;
