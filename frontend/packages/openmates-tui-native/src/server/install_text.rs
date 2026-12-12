//! Human-readable text for `openmates server install` and `start` (native CLI
//! adapter, `cli.server.install`): next steps, URLs and the image-pull hint.
//! Human-readable output of `server install` and `server start` (non `--json`).
//! CLI adapter rendering of the existing JSON results; mirrors the "Server
//! started." and next-steps text of npm `serverStart`/`serverInstall`.
use serde_json::Value;

/// Human text for `install` and `start`, or `None` for other actions.
pub(super) fn human(action: &str, value: &Value) -> Option<String> {
    match action {
        "start" => Some(start_text()),
        "install" => install_text(value),
        _ => None,
    }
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
    let tag = value["imageTag"]
        .as_str()
        .map(|tag| format!(", tag {tag}"))
        .unwrap_or_default();
    let app = value["appUrl"].as_str().unwrap_or("http://localhost:5173");
    let mut lines = vec![
        format!("\nOpenMates installed at {path}"),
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
        "  4. After signup, make yourself admin: openmates server make-admin your@email.com"
            .to_owned(),
    ]);
    Some(lines.join("\n"))
}
