//! Human-readable output of `server install` and `server start` (non `--json`).
//! CLI adapter rendering of the existing JSON results; mirrors the "Server
//! started." and next-steps text of npm `serverStart`/`serverInstall`.
use serde_json::Value;

const MAKE_ADMIN: &str = "openmates server make-admin your@email.com";

/// Human text for `install`, `start` and a finished `update`, or `None` for other actions.
pub(super) fn human(action: &str, value: &Value) -> Option<String> {
    match action {
        "start" => Some(start_text()),
        "install" => install_text(value),
        "update" if value["status"] == "success" => Some(update_text(value)),
        _ => None,
    }
}

fn update_text(value: &Value) -> String {
    let mut text = format!(
        "\nOpenMates is updated and running.\nVersion: {}",
        value["targetImageTag"]
            .as_str()
            .unwrap_or("source checkout")
    );
    if value["completionEmailDelivery"]["status"] == "not_set_up" {
        text.push_str("\nNo e-mail was sent, because this server has no e-mail settings.");
    }
    text
}

fn start_text() -> String {
    [
        "",
        "Server started.",
        "API:     http://localhost:8000",
        "Web app: http://localhost:5173",
    ]
    .join("\n")
}

fn install_text(value: &Value) -> Option<String> {
    let path = value["path"].as_str()?;
    let mode = value["mode"].as_str().unwrap_or("image");
    let app = value["appUrl"].as_str().unwrap_or("http://localhost:5173");
    if value["started"] == true {
        return Some(running_text(value, app));
    }
    let tag = value["imageTag"]
        .as_str()
        .map(|tag| format!(", tag {tag}"))
        .unwrap_or_default();
    let mut lines = vec![
        format!("\nOpenMates installed at {path} (not started)"),
        format!("Mode: {mode}{tag}"),
    ];
    if mode == "image" && value["imagesPulled"] == false {
        lines.push("Images are not downloaded yet: run 'openmates server images pull' (or 'openmates server images import <file>').".to_owned());
    }
    lines.extend([
        "\nNext steps:".to_owned(),
        "  1. Run: openmates server check   (shows your sign-up invite code)".to_owned(),
        "  2. Run: openmates server start".to_owned(),
        format!("  3. Open {app}"),
        format!("  4. After signup, make yourself admin: {MAKE_ADMIN}"),
    ]);
    Some(lines.join("\n"))
}

/// The end of a complete install: address, invite code and the admin command.
fn running_text(value: &Value, app: &str) -> String {
    let mut lines = vec![
        "\nOpenMates is running.\n".to_owned(),
        format!("  Open:         {app}"),
    ];
    if let Some(code) = value["inviteCode"].as_str() {
        lines.push(format!("  Invite code:  {code}   (needed to sign up)"));
    }
    lines.push(format!(
        "  After signup, make yourself admin:\n    {MAKE_ADMIN}"
    ));
    if value["aiProviderConfigured"] == false {
        lines.push(format!(
            "\nIt cannot answer yet: no AI provider is set. Add one with:\n    {}",
            super::provider_key::ADD_LATER
        ));
    }
    lines.push("\nLater: openmates server stop | start | update | backup".to_owned());
    lines.join("\n")
}
