//! AI provider setup: `openmates server ai key openrouter` and the provider
//! question of `openmates server install`.
//!
//! Native port of `acquireOpenRouterKey` / `serverAiKey` in
//! `frontend/packages/openmates-cli/src/server.ts` and `serverPrepare.ts`. The
//! key is written only to the install's `.env` (mode 0600), sent only to
//! OpenRouter for validation, held in zeroizing buffers and never printed.
use super::*;
use std::io::IsTerminal;
use std::time::Duration;

const KEY_ENV: &str = "SECRET__OPENROUTER__API_KEY";
const KEY_URL: &str = "https://openrouter.ai/api/v1/key";
const PROVIDED_ENV: &str = "OPENMATES_OPENROUTER_API_KEY";
/// Command shown wherever a server has no provider yet.
pub(super) const ADD_LATER: &str = "openmates server ai key openrouter";

/// Result of asking OpenRouter about a key.
#[derive(Clone, Debug, PartialEq)]
pub(super) enum KeyCheck {
    /// Accepted; remaining credit limit in USD when the key has one.
    Valid(Option<f64>),
    /// Rejected as invalid or revoked.
    Invalid,
    /// OpenRouter could not be asked; the key is saved unchecked.
    Unreachable,
}

/// Classify the HTTP answer of `GET /api/v1/key`.
pub(super) fn classify(status: u16, body: &Value) -> KeyCheck {
    match status {
        401 | 403 => KeyCheck::Invalid,
        200..=299 => KeyCheck::Valid(body["data"]["limit_remaining"].as_f64()),
        _ => KeyCheck::Unreachable,
    }
}

/// One line about the check; never contains the key.
pub(super) fn describe(check: &KeyCheck) -> String {
    match check {
        KeyCheck::Valid(Some(credit)) => format!("Key valid. Remaining credit: ${credit:.2}."),
        KeyCheck::Valid(None) => "Key valid.".to_owned(),
        KeyCheck::Invalid => "OpenRouter rejected this key (invalid or revoked).".to_owned(),
        KeyCheck::Unreachable => {
            "Could not reach OpenRouter to check the key. Saving it anyway.".to_owned()
        }
    }
}

/// A key is one printable word; anything else could break the `.env` line.
pub(super) fn well_formed(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 512
        && key.bytes().all(|b| b.is_ascii_graphic())
        && !key.contains(['"', '\'', '$', '`', '\\', '#'])
}

fn validate(key: &str) -> KeyCheck {
    if !well_formed(key) {
        return KeyCheck::Invalid;
    }
    let answer = tokio::runtime::Handle::current().block_on(async {
        let response = openmates_sdk::tls::client_builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(10))
            .build()
            .ok()?
            .get(KEY_URL)
            .bearer_auth(key)
            .send()
            .await
            .ok()?;
        let status = response.status().as_u16();
        // A missing or odd body only loses the credit line, not the verdict.
        let body = response.json::<Value>().await.unwrap_or(Value::Null);
        Some(classify(status, &body))
    });
    answer.unwrap_or(KeyCheck::Unreachable)
}

/// Whether questions may be asked: a real terminal, no `--yes` and no `--json`.
fn interactive(flags: &Flags) -> bool {
    std::io::stdin().is_terminal()
        && std::io::stderr().is_terminal()
        && !boolean(flags, "yes")
        && !boolean(flags, "json")
}

fn provided(flags: &Flags, flag: &str) -> Option<Zeroizing<String>> {
    let value = Zeroizing::new(match text(flags, flag) {
        Some(value) => value.trim().to_owned(),
        None => std::env::var(PROVIDED_ENV)
            .unwrap_or_default()
            .trim()
            .to_owned(),
    });
    (!value.is_empty()).then_some(value)
}

/// Get a usable key: the provided one, or up to three tries on a terminal.
fn acquire(
    mut candidate: Option<Zeroizing<String>>,
    ask: bool,
) -> Result<Option<Zeroizing<String>>> {
    for _ in 0..if ask { 3 } else { 1 } {
        let key = match candidate.take() {
            Some(key) => key,
            None if ask => {
                let typed = configuration::prompt_with(
                    "Paste your OpenRouter key (hidden, empty to skip): ",
                )?;
                let typed = Zeroizing::new(typed.trim().to_owned());
                if typed.is_empty() {
                    return Ok(None);
                }
                typed
            }
            None => return Ok(None),
        };
        let check = validate(&key);
        eprintln!("  {}", describe(&check));
        if check != KeyCheck::Invalid {
            return Ok(Some(key));
        }
    }
    Ok(None)
}

fn save(c: &Configuration, key: &str) -> Result<()> {
    let mut content = env(&c.install_path)?;
    env_set(&mut content, KEY_ENV, key);
    fs::write(&c.install_path.join(".env"), content.as_bytes(), 0o600)?;
    eprintln!("  Key saved on this computer only.");
    Ok(())
}

/// True when any provider key, OpenMates API key or local model is set up.
pub(super) fn configured(c: &Configuration) -> Result<bool> {
    let content = env(&c.install_path)?;
    Ok(!cloud_key::local_provider_keys(&content).is_empty()
        || env_get(&content, cloud_key::KEY_ENV).is_some()
        || local_models::configured(c)?)
}

fn line(question: &str) -> Result<String> {
    eprint!("{question}");
    std::io::stderr().flush()?;
    let mut answer = String::new();
    std::io::stdin().read_line(&mut answer)?;
    Ok(answer.trim().to_lowercase())
}

/// The provider step of the install; returns whether answers will work.
/// Never blocks without a terminal and never fails the install when skipped.
pub(super) fn choose_during_install(c: &Configuration, flags: &Flags) -> Result<bool> {
    if configured(c)? {
        eprintln!("  An AI provider is already set up.");
        return Ok(true);
    }
    if boolean(flags, "skip-openrouter") {
        eprintln!("  Skipped. OpenMates cannot answer until you add one: {ADD_LATER}");
        return Ok(false);
    }
    let ask = interactive(flags);
    let mut candidate = provided(flags, "openrouter-key");
    if candidate.is_none() && ask {
        eprintln!("  OpenMates needs an AI provider to answer:");
        eprintln!("    1  OpenRouter key (recommended, one key is enough)");
        eprintln!("       Get one at https://openrouter.ai/keys; it needs a few euros of credit.");
        eprintln!("    2  A model running on this computer (Ollama, LM Studio, ...)");
        eprintln!("    3  Skip for now");
        match line("  Your choice [1]: ")?.as_str() {
            "2" => {
                match local_models::execute("ai models add", c, &[], &Flags::new()) {
                    Ok(_) => return Ok(true),
                    Err(Error::Cancelled) => return Err(Error::Cancelled),
                    Err(error) => eprintln!("  The local model was not added: {error}"),
                }
                eprintln!("  Add it later with: openmates server ai models add");
                return Ok(false);
            }
            "3" => {
                eprintln!("  Skipped. Add one later with: {ADD_LATER}");
                return Ok(false);
            }
            _ => {}
        }
    }
    if let Some(key) = acquire(candidate.take(), ask)? {
        save(c, &key)?;
        return Ok(true);
    }
    eprintln!("  No AI provider set. OpenMates cannot answer until you add one: {ADD_LATER}");
    Ok(false)
}

/// `server ai key openrouter`: validate, save and apply the key.
///
/// # Errors
/// [`Error::Invalid`] when no key is given without a terminal, or when
/// OpenRouter rejects it. A running server is updated right away unless
/// `--no-restart` is given.
pub(super) fn execute(c: &Configuration, flags: &Flags) -> Result<Value> {
    if c.server_role != "core" {
        return Err(Error::Invalid(
            "AI provider keys require a core installation.",
        ));
    }
    let ask = interactive(flags);
    let candidate = provided(flags, "key");
    if candidate.is_none() && !ask {
        return Err(Error::Invalid(
            "Pass --key <key> or set OPENMATES_OPENROUTER_API_KEY when running non-interactively.",
        ));
    }
    let key = acquire(candidate, ask)?.ok_or(Error::Invalid(
        "No valid OpenRouter key saved. Create one at https://openrouter.ai/keys",
    ))?;
    save(c, &key)?;
    let running = startup::rows(c)?
        .iter()
        .any(|row| row["State"] == "running");
    let apply = running && !boolean(flags, "no-restart");
    if apply {
        lifecycle("start", c, &Flags::new())?;
    }
    let text = if apply {
        "The running server now uses the key."
    } else if running {
        "Apply the key with: openmates server start"
    } else {
        "The key is used at the next 'openmates server start'."
    };
    Ok(
        json!({"command":"server ai key openrouter","status":"success","restartRequired":running && !apply,"lines":[text]}),
    )
}
