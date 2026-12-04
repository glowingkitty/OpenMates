//! `apps list|info|skill-info --json`: print the backend metadata responses unchanged,
//! exactly like the npm CLI (`printJson(await client.listApps())` and friends). Human
//! `skill-info` uses the typed `Item` view plus the chat-only fallback and the
//! "Run from the CLI" hint (spec `cli.apps.skill-info-chat-only`).
use super::{CliError, CliOutput, Invocation};
use crate::client::Client;

/// Skills whose CLI entry point is a dedicated typed command (npm `TYPED_SKILL_COMMANDS`).
const TYPED_SKILL_COMMANDS: &[(&str, &str)] = &[
    (
        "design/embroidery",
        "openmates apps design embroidery --file <graphic.svg> --width <mm> [--hoop 100x100] [--output <dir>]  (details: --help)",
    ),
    (
        "design/search_icons",
        "openmates apps design export-icon <prefix:name> --output <path>  (search icons in a chat first)",
    ),
];

/// True for the metadata reads whose JSON output is the raw backend response,
/// and for human `apps skill-info` (which needs the chat-only fallback).
pub(super) fn handles(invocation: &Invocation) -> bool {
    let path = invocation.command_path();
    path == "apps skill-info"
        || (invocation.boolean("json") && matches!(path.as_str(), "apps list" | "apps info"))
}

/// "Run from the CLI" hint for `apps skill-info` text output (npm parity):
/// the typed command, or the chat route for skills without a REST route.
pub(super) fn run_hint(app: &str, skill: &str, metadata: &serde_json::Value) -> Option<String> {
    let key = format!("{app}/{skill}");
    if let Some((_, command)) = TYPED_SKILL_COMMANDS.iter().find(|(k, _)| *k == key) {
        return Some(format!("Run from the CLI\n  {command}"));
    }
    (metadata["rest_api"] == false).then(|| {
        let name = metadata["name"].as_str().unwrap_or(skill);
        format!("Run from the CLI\n  This skill runs inside chats: openmates chats new \"<request that needs {name}>\"")
    })
}

async fn skill_info_text(
    invocation: &Invocation,
    client: &mut Client,
) -> Result<CliOutput, CliError> {
    super::handlers::flags(invocation, &[])?;
    let app = positional(invocation, 0, "app ID")?;
    let skill = positional(invocation, 1, "skill ID")?;
    let metadata = client.app_skill_metadata_json(app, skill).await?;
    let mut text = match client.app_detail(&format!("skill:{app}/{skill}")).await {
        Ok(item) => super::handlers::item_text(&item),
        // Chat-only skills may lack the typed details view; their public
        // metadata entry still names the skill.
        Err(crate::error::Error::Invalid(_)) if metadata["rest_api"] == false => format!(
            "{}\nID: skill:{app}/{skill}\n{}",
            metadata["name"].as_str().unwrap_or(skill),
            metadata["description"].as_str().unwrap_or("")
        ),
        Err(error) => return Err(error.into()),
    };
    if let Some(hint) = run_hint(app, skill, &metadata) {
        text.push_str(&format!("\n\n{hint}"));
    }
    Ok(CliOutput::text(text))
}

pub(super) async fn execute(
    invocation: &Invocation,
    client: &mut Client,
) -> Result<CliOutput, CliError> {
    if invocation.command_path() == "apps skill-info" && !invocation.boolean("json") {
        return skill_info_text(invocation, client).await;
    }
    let value = match invocation.command_path().as_str() {
        "apps list" => {
            super::handlers::flags(invocation, &[])?;
            client.apps_metadata_json().await?
        }
        "apps info" => {
            super::handlers::flags(invocation, &[])?;
            client
                .app_metadata_json(positional(invocation, 0, "app ID")?)
                .await?
        }
        _ => {
            super::handlers::flags(invocation, &[])?;
            client
                .app_skill_metadata_json(
                    positional(invocation, 0, "app ID")?,
                    positional(invocation, 1, "skill ID")?,
                )
                .await?
        }
    };
    CliOutput::json(&value)
}

fn positional<'a>(
    invocation: &'a Invocation,
    index: usize,
    label: &str,
) -> Result<&'a str, CliError> {
    invocation
        .positionals
        .get(index)
        .map(String::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| CliError::Invalid(format!("Missing {label}.")))
}

#[cfg(test)]
#[path = "apps_metadata_tests.rs"]
mod tests;
