//! `openmates server install`: from nothing to a running server in one command.
//!
//! CLI adapter that joins the existing steps (files and secrets, AI provider,
//! image download, start) and adds the parts a first-time user needs: a host
//! check up front, a resumable second run and a wait until the server answers.
//! Implements `server-management.installation.one-command-running` and
//! `server-management.installation.resumable`.
use super::*;
use std::time::{Duration, Instant};

/// How long a second run waits for the step an interrupted one is finishing.
/// The database setup is the longest step on a slow computer.
const INTERRUPTED_STEP: Duration = Duration::from_secs(20 * 60);

/// Marks an install folder whose first setup was interrupted before
/// `server.json` was saved. Only such a folder may be filled a second time.
const UNFINISHED: &str = ".openmates-install-unfinished";
const READY_LIMIT: Duration = Duration::from_secs(10 * 60);
const READY_PAUSE: Duration = Duration::from_secs(3);
const API_HEALTH: &str = "http://127.0.0.1:8000/health";
const WEB_APP: &str = "http://127.0.0.1:5173/";
const NOT_RUNNING: &str = "OpenMates is installed but not running yet. Your settings, keys and data are kept. Fix the problem above, then run the same command again (or 'openmates server start') to continue. Details: openmates server logs";
const NOT_DOWNLOADED: &str = "OpenMates is not fully downloaded yet. Finished parts are kept. Run the same command again to continue.";
const OTHER_VERSION: &str = "This folder already contains an OpenMates server with a different version. Update it with 'openmates server update', or install into another folder with --path.";

/// Create the marker for an install that has not saved its configuration yet.
pub(super) fn begin(path: &Path) -> Result<()> {
    fs::write(&path.join(UNFINISHED), b"", 0o600)
}

/// Remove the marker after `server.json` was saved.
pub(super) fn finish_setup(path: &Path) -> Result<()> {
    std::fs::remove_file(path.join(UNFINISHED))?;
    Ok(())
}

/// True when an earlier install stopped before its configuration was saved.
/// Its `.env` is reused, so generated secrets never change on a second run.
pub(super) fn unfinished(path: &Path) -> bool {
    path.join(UNFINISHED).is_file()
}

/// Whether this install also starts the server.
///
/// Source checkouts (contributors build and configure first), the separate
/// upload/preview roles and the official-cloud overlay need manual steps
/// before their first start and keep the install-only behaviour. `--no-pull`
/// prepares a machine for `images import`, so there is nothing to start yet.
pub(super) fn starts(flags: &Flags, skip_pull_env: bool) -> bool {
    !boolean(flags, "no-start")
        && !boolean(flags, "no-pull")
        && !skip_pull_env
        && !boolean(flags, "from-source")
        && text(flags, "source-path").is_none()
        && matches!(text(flags, "role"), None | Some("core"))
        && !boolean(flags, "official-cloud")
        && text(flags, "deployment-mode") != Some("official_cloud")
}

fn target(flags: &Flags) -> Result<PathBuf> {
    match text(flags, "path") {
        Some(path) => normalized_path(path),
        None => Ok(directories::BaseDirs::new()
            .ok_or(Error::Io)?
            .home_dir()
            .join("openmates")),
    }
}

/// The saved image-mode core installation at `path`, when a second
/// `server install` should continue it instead of refusing the folder.
///
/// # Errors
/// [`Error::Invalid`] when an explicitly requested version differs from the
/// installed one: continuing must never change versions without the backup and
/// checks of `server update`.
pub(super) fn resumable(flags: &Flags, state: &Path, path: &Path) -> Result<Option<Configuration>> {
    if !starts(flags, false) || text(flags, "env-path").is_some() {
        return Ok(None);
    }
    let Some(saved) = config(state)? else {
        return Ok(None);
    };
    if saved.install_path != path
        || saved.install_mode != "image"
        || saved.server_role != "core"
        || saved.deployment_mode == "official_cloud"
        || !path.join(".env").is_file()
    {
        return Ok(None);
    }
    let requested = text(flags, "image-tag").or_else(|| text(flags, "channel"));
    if let Some(requested) = requested
        && release_tag::resolve(requested)? != saved.image_tag.as_deref().unwrap_or_default()
    {
        return Err(Error::Invalid(OTHER_VERSION));
    }
    installation(flags, state).map(Some)
}

/// Run the complete install.
///
/// # Errors
/// Any step that fails. With an automatic start, a failed download or start is
/// an error too, so the command never exits successfully without a running
/// server; generated secrets and data stay in place for the next run.
pub(super) fn run(flags: &Flags, state: &Path) -> Result<Value> {
    let skip_pull = std::env::var("OPENMATES_SKIP_IMAGE_PULL").as_deref() == Ok("1");
    let start = starts(flags, skip_pull);
    let path = target(flags)?;
    let resumed = resumable(flags, state, &path)?;
    if start {
        eprintln!("\nStep 1 of 4: checking this computer");
        host_check::check(&path, resumed.as_ref())?;
    }
    let (c, mut output) = match resumed {
        Some(c) => {
            eprintln!(
                "Continuing the installation in {}. Settings, keys and data are kept.",
                path.display()
            );
            let output = json!({"command":"install","status":"success","path":c.install_path,"role":c.server_role,"mode":c.install_mode,"imageTag":c.image_tag,"apiUrl":c.api_url,"appUrl":c.app_url,"resumed":true});
            (c, output)
        }
        None => {
            let output = install(flags, state)?;
            (installation(flags, state)?, output)
        }
    };
    if !start {
        set_up_monitoring(&c);
        output["imagesPulled"] = json!(
            !boolean(flags, "no-pull") && !skip_pull && images::pull_after_install(&c, flags)
        );
        output["started"] = json!(false);
        return Ok(output);
    }
    let _lock = fs::Lock::acquire_to_continue(&c.install_path, INTERRUPTED_STEP)?;
    // The worker mode decides which services run and so which images are
    // needed. Settle it now: otherwise the download includes services that a
    // machine of this size never starts.
    if let Some(layout) = worker_layout::resolve(&c, flags, true)? {
        layout.record_start(&c)?;
    }
    tracing_env::sync(&c)?;
    eprintln!("\nStep 2 of 4: choosing the AI provider");
    let has_provider = provider_key::choose_during_install(&c, flags)?;
    eprintln!("\nStep 3 of 4: downloading OpenMates");
    // Already complete when a finished download is continued; asking the registry
    // again could fail for no reason.
    if images::all_present_for(&c, &services(&c, flags)?) {
        eprintln!("  Already downloaded.");
    } else if !images::pull_after_install(&c, flags) {
        return Err(Error::Invalid(NOT_DOWNLOADED));
    }
    output["imagesPulled"] = json!(true);
    eprintln!("\nStep 4 of 4: starting OpenMates (the first time takes a few minutes)");
    if let Err(error) = lifecycle("start", &c, flags).and_then(|_| wait_until_ready(&c)) {
        if matches!(error, Error::Cancelled) {
            return Err(error);
        }
        eprintln!("\nProblem: {error}");
        return Err(Error::Invalid(NOT_RUNNING));
    }
    // Last, because its timers observe a server that is expected to run.
    set_up_monitoring(&c);
    output["started"] = json!(true);
    output["aiProviderConfigured"] = json!(has_provider);
    // The code admits the first account; machine output often ends up in logs.
    if !boolean(flags, "json") {
        output["inviteCode"] = json!(env_get(
            &env(&c.install_path)?,
            "SELF_HOST_FIRST_INVITE_CODE"
        ));
    }
    Ok(output)
}

/// Optional host monitoring: reported, never a reason to fail the install.
fn set_up_monitoring(c: &Configuration) {
    if std::env::var("OPENMATES_SKIP_RUNTIME_MONITORING").as_deref() == Ok("1")
        || c.deployment_mode == "official_cloud"
    {
        return;
    }
    match monitoring_host::skip_reason() {
        Some(reason) => eprintln!("{reason}"),
        None => {
            if let Err(error) = monitoring::execute("monitoring install-service", c, &Flags::new())
            {
                eprintln!("{}", monitoring_host::failed_text(&error));
            }
        }
    }
}

/// Services that keep the server from being ready, from `docker compose ps`.
/// Finished one-shot setup containers (exit code 0) are fine.
pub(super) fn not_ready(rows: &[Value]) -> Vec<String> {
    rows.iter()
        .filter(|row| {
            let state = row["State"].as_str().unwrap_or_default();
            let health = row["Health"].as_str().unwrap_or_default();
            match state {
                "running" => matches!(health, "starting" | "unhealthy"),
                "exited" => row["ExitCode"] != 0,
                _ => true,
            }
        })
        .filter_map(|row| row["Service"].as_str().map(str::to_owned))
        .collect()
}

fn answers(url: &str) -> bool {
    tokio::runtime::Handle::current().block_on(async {
        let Ok(client) = openmates_sdk::tls::client_builder()
            .timeout(Duration::from_secs(5))
            .build()
        else {
            return false;
        };
        client
            .get(url)
            .send()
            .await
            .is_ok_and(|response| response.status().is_success())
    })
}

/// Wait until the API and the web app answer and no container is failing.
fn wait_until_ready(c: &Configuration) -> Result<()> {
    let _step = progress::Step::begin("Waiting until OpenMates answers");
    let deadline = Instant::now() + READY_LIMIT;
    loop {
        operation::check()?;
        let rows = startup::rows(c)?;
        let waiting = not_ready(&rows);
        if waiting.is_empty() && answers(API_HEALTH) && answers(WEB_APP) {
            return Ok(());
        }
        if Instant::now() >= deadline {
            if !waiting.is_empty() {
                eprintln!("Not ready: {}", waiting.join(", "));
            }
            return Err(Error::Invalid(
                "The server was started but does not answer yet.",
            ));
        }
        std::thread::sleep(READY_PAUSE);
    }
}
