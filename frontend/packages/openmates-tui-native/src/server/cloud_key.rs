//! `openmates server ai key openmates` and `openmates server ai status`.
//!
//! Native port of the npm CLI helpers in `frontend/packages/openmates-cli/src/serverCloudKey.ts`
//! and the `serverAiKeyOpenMates` / `serverAiStatus` functions of `server.ts`.
//! Contract: specification `architecture.self-host-cloud-key`
//! (`specifications/architecture/self-host-cloud-key/`). The key is written only to the
//! install's `.env` (mode 0600), is held in zeroizing buffers and never appears in
//! output, errors or `Debug`.
use super::*;
use std::time::{Duration, Instant};

/// Environment variable that holds the OpenMates cloud API key in the install `.env`.
pub(super) const KEY_ENV: &str = "SECRET__OPENMATES_CLOUD__API_KEY";
/// Required prefix of an OpenMates API key.
pub(super) const KEY_PREFIX: &str = "sk-api-";
/// Text printed after the key was saved (identical to the npm CLI).
pub(super) const SAVED_TEXT: &str = "Saved your OpenMates API key. AI requests, decisions and app skills without their own provider key now go to the OpenMates cloud and are charged to the key owner's credits. Chats, files, memories, accounts and keys stay on this server; each request is processed by OpenMates and not stored.";
/// Text printed before waiting for the device approval (identical to the npm CLI).
pub(super) const APPROVE_TEXT: &str =
    "Approve this server in openmates.org > Settings > Developers > Devices.";
const POLL_INTERVAL: Duration = Duration::from_secs(5);
const POLL_LIMIT: Duration = Duration::from_secs(10 * 60);
const STATES: [&str; 8] = [
    "ok",
    "device_not_approved",
    "invalid_key",
    "missing_scope",
    "insufficient_credits",
    "rate_limited",
    "unavailable",
    "not_configured",
];
/// Provider key variables that take precedence over the cloud key when set.
const LOCAL_PROVIDER_KEYS: [&str; 8] = [
    "SECRET__MISTRAL_AI__API_KEY",
    "SECRET__CEREBRAS__API_KEY",
    "SECRET__OPENAI__API_KEY",
    "SECRET__ANTHROPIC__API_KEY",
    "SECRET__GOOGLE_AI_STUDIO__API_KEY",
    "SECRET__OPENROUTER__API_KEY",
    "SECRET__TOGETHER__API_KEY",
    "SECRET__HETZNER__API_KEY",
];

/// Typed failures of the cloud key commands; messages never contain the key.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum CloudKeyError {
    /// Neither `--key` nor the environment variable was given and no terminal is attached.
    KeyRequired,
    /// The value does not start with `sk-api-` or contains whitespace.
    NotAnApiKey,
    /// The status helper printed no JSON line.
    NoStatus,
    /// `server ai status` needs the running api container.
    NotRunning,
}

impl CloudKeyError {
    fn message(self) -> &'static str {
        match self {
            Self::KeyRequired => {
                "Pass --key <key> or set OPENMATES_CLOUD_API_KEY when running non-interactively."
            }
            Self::NotAnApiKey => {
                "That is not an OpenMates API key. Keys start with 'sk-api-'; create one in openmates.org > Settings > Developers > API keys."
            }
            Self::NoStatus => "The server returned no OpenMates cloud key status.",
            Self::NotRunning => {
                "Could not read the status: the api container is not running. Start it with 'openmates server start'."
            }
        }
    }
}

impl From<CloudKeyError> for Error {
    fn from(error: CloudKeyError) -> Self {
        Error::Invalid(error.message())
    }
}

/// Parsed output of `backend.shared.providers.openmates_cloud.status`.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(super) struct CloudKeyStatus {
    /// Whether a key is configured on the server.
    pub configured: bool,
    /// One of the contract states, `unavailable` for unknown values.
    pub state: String,
    /// Human message from the helper.
    pub message: String,
    /// Account credit balance, when known.
    pub credits: Option<serde_json::Number>,
    /// Key budget object (`credit_limit`, `spent_credits`, `remaining_credits`).
    pub key: Option<Value>,
}

/// True when the value looks like an OpenMates API key (`sk-api-` plus a body, optionally `.<suffix>`).
pub(super) fn is_api_key(value: &str) -> bool {
    let v = value.trim();
    v.len() > KEY_PREFIX.len() && v.starts_with(KEY_PREFIX) && !v.chars().any(char::is_whitespace)
}

/// Parse the last JSON object line printed by the backend status helper.
pub(super) fn parse_status(output: &str) -> std::result::Result<CloudKeyStatus, CloudKeyError> {
    for line in output
        .lines()
        .rev()
        .map(str::trim)
        .filter(|l| !l.is_empty())
    {
        if !line.starts_with('{') {
            continue;
        }
        let Ok(raw) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let state = raw["state"]
            .as_str()
            .filter(|s| STATES.contains(s))
            .unwrap_or("unavailable");
        return Ok(CloudKeyStatus {
            configured: raw["configured"] == Value::Bool(true),
            state: state.to_owned(),
            message: raw["message"].as_str().unwrap_or_default().to_owned(),
            credits: raw["credits"].as_number().cloned(),
            key: raw["key"].is_object().then(|| raw["key"].clone()),
        });
    }
    Err(CloudKeyError::NoStatus)
}

/// Render a JSON number the way JavaScript prints it (`1200`, not `1200.0`).
fn number(n: &serde_json::Number) -> String {
    match n.as_f64() {
        Some(f) if f.fract() == 0.0 && f.abs() < 1e15 => format!("{}", f as i64),
        Some(f) => f.to_string(),
        None => n.to_string(),
    }
}

fn key_budget_line(key: Option<&Value>) -> Option<String> {
    let key = key?;
    let budget = key["credit_limit"]["credits"].as_number().map(number);
    let remaining = key["remaining_credits"].as_number().map(number);
    match (budget, remaining) {
        (Some(b), Some(r)) => Some(format!("Key budget: {r} of {b} credits remaining")),
        (None, Some(r)) => Some(format!("Key budget: {r} credits remaining")),
        (Some(b), None) => Some(format!("Key budget: {b} credits")),
        (None, None) => None,
    }
}

/// Human output lines for `server ai status`.
pub(super) fn format_status(status: &CloudKeyStatus, local_keys: &[String]) -> Vec<String> {
    let mut lines = vec![format!("OpenMates cloud key: {}", status.state)];
    if let Some(credits) = &status.credits {
        lines.push(format!("Balance: {} credits", number(credits)));
    }
    lines.extend(key_budget_line(status.key.as_ref()));
    if !status.message.is_empty() {
        lines.push(status.message.clone());
    }
    lines.push(if local_keys.is_empty() {
        "Local provider keys: none".to_owned()
    } else {
        format!(
            "Local provider keys (take precedence over the cloud key): {}",
            local_keys.join(", ")
        )
    });
    lines
}

/// Names of provider key variables in `.env` content that hold a real value.
pub(super) fn local_provider_keys(env_content: &str) -> Vec<String> {
    env_content
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .filter_map(|l| l.split_once('='))
        .filter(|(name, value)| {
            let value = value.trim();
            LOCAL_PROVIDER_KEYS.contains(name) && !value.is_empty() && value != "IMPORTED_TO_VAULT"
        })
        .map(|(name, _)| name.to_owned())
        .collect()
}

/// Write the key into `<install>/.env` with mode 0600; returns the `.env` path.
pub(super) fn save_key(install_path: &Path, key: &str) -> Result<PathBuf> {
    let mut content = env(install_path)?;
    env_set(&mut content, KEY_ENV, key);
    let path = install_path.join(".env");
    fs::write(&path, content.as_bytes(), 0o600)?;
    Ok(path)
}

fn api_key(flags: &Flags) -> Result<Zeroizing<String>> {
    use std::io::IsTerminal;
    let provided = match text(flags, "key") {
        Some(key) => Zeroizing::new(key.to_owned()),
        None => Zeroizing::new(std::env::var("OPENMATES_CLOUD_API_KEY").unwrap_or_default()),
    };
    let key = if provided.trim().is_empty() {
        if !std::io::stdin().is_terminal() || boolean(flags, "json") {
            return Err(CloudKeyError::KeyRequired.into());
        }
        configuration::prompt()?
    } else {
        provided
    };
    let key = Zeroizing::new(key.trim().to_owned());
    if !is_api_key(&key) {
        return Err(CloudKeyError::NotAnApiKey.into());
    }
    Ok(bearer_part(&key))
}

/// The part of `sk-api-<bearer>[.<decryption secret>]` that authenticates requests.
///
/// The suffix after the dot unwraps the key owner's account key; a self-hosted
/// server never needs it, so it is dropped before the key is written to `.env`
/// and is never sent to the cloud (same split as the SDK's `ApiKey::new`).
pub(super) fn bearer_part(key: &str) -> Zeroizing<String> {
    let bearer = key.split_once('.').map_or(key, |(bearer, _)| bearer);
    Zeroizing::new(bearer.to_owned())
}

fn running(c: &Configuration) -> bool {
    let mut args = compose(c);
    args.extend(["ps".into(), "-q".into()]);
    run_timeout(
        "docker",
        &args,
        &c.install_path,
        None,
        Duration::from_secs(30),
    )
    .is_ok_and(|out| !out.iter().all(u8::is_ascii_whitespace))
}

/// Run the backend status helper in the api container; `None` when it cannot run.
fn read_status(c: &Configuration) -> Result<Option<CloudKeyStatus>> {
    let mut args = compose(c);
    args.extend(
        [
            "exec",
            "-T",
            "api",
            "python",
            "-m",
            "backend.shared.providers.openmates_cloud.status",
        ]
        .map(str::to_owned),
    );
    let Ok(out) = run_timeout(
        "docker",
        &args,
        &c.install_path,
        None,
        Duration::from_secs(60),
    ) else {
        return Ok(None);
    };
    let output = String::from_utf8_lossy(&out);
    Ok(Some(parse_status(&output)?))
}

fn status_value(status: Option<&CloudKeyStatus>) -> Value {
    status.map_or(Value::Null, |s| json!(s))
}

fn save(c: &Configuration, flags: &Flags) -> Result<Value> {
    let key = api_key(flags)?;
    let path = save_key(&c.install_path, &key)?;
    let as_json = boolean(flags, "json");
    let is_running = running(c);
    let mut lines = Vec::new();
    if !as_json {
        lines.push(SAVED_TEXT.to_owned());
        eprintln!("Saved to {} (permissions 600).", path.display());
    }
    let mut status = None;
    if is_running {
        status = read_status(c)?;
        if !as_json && status.as_ref().is_none_or(|s| s.state == "not_configured") {
            lines.push("Server is running: apply the key with 'openmates server start' (restart keeps the old settings), then run 'openmates server ai status'.".to_owned());
        }
    } else if !as_json {
        lines.push("Key saved. It is used at the next 'openmates server start'.".to_owned());
    }
    if let Some(mut current) = status.clone().filter(|s| s.state != "not_configured")
        && !boolean(flags, "no-wait")
        && !as_json
    {
        println!("{APPROVE_TEXT}");
        let deadline = Instant::now() + POLL_LIMIT;
        while current.state == "device_not_approved" && Instant::now() < deadline {
            std::thread::sleep(POLL_INTERVAL);
            operation::check()?;
            match read_status(c)? {
                Some(next) => current = next,
                None => break,
            }
        }
        if current.state == "ok" {
            let credits = current.credits.as_ref().map_or("0".to_owned(), number);
            lines.push(format!("Approved. Balance: {credits} credits."));
        } else {
            let mut shown = format_status(&current, &[]);
            shown.pop();
            lines.extend(shown);
        }
        status = Some(current);
    }
    let mut out = json!({
        "command": "server ai key openmates", "status": "success",
        "restartRequired": is_running, "cloud": status_value(status.as_ref()),
    });
    if !as_json {
        out["lines"] = json!(lines);
    }
    Ok(out)
}

fn status(c: &Configuration, flags: &Flags) -> Result<Value> {
    let status = read_status(c)?.ok_or(CloudKeyError::NotRunning)?;
    let local = local_provider_keys(&env(&c.install_path)?);
    let mut out = json!({
        "command": "server ai status", "status": "success", "cloud": status,
        "localProviderKeys": local,
    });
    if !boolean(flags, "json") {
        out["lines"] = json!(format_status(&status, &local));
    }
    Ok(out)
}

/// Dispatch `ai key openmates` and `ai status`.
pub(super) fn execute(action: &str, c: &Configuration, flags: &Flags) -> Result<Value> {
    match action {
        "ai key openmates" => save(c, flags),
        "ai status" => status(c, flags),
        _ => Err(Error::Invalid(
            "This server subcommand has not been ported to the native CLI.",
        )),
    }
}

/// Human text for the AI key and status commands: the collected `lines`, one per output line.
pub(super) fn human(action: &str, value: &Value) -> Option<String> {
    if !matches!(
        action,
        "ai key openmates" | "ai key openrouter" | "ai status"
    ) {
        return None;
    }
    let lines: Vec<&str> = value["lines"]
        .as_array()?
        .iter()
        .filter_map(Value::as_str)
        .collect();
    Some(lines.join("\n"))
}

#[cfg(test)]
#[path = "cloud_key_tests.rs"]
mod tests;
