//! Offline images and the readiness check: `server images pull|export|import`,
//! the image download after `server install` (skipped by `--no-pull`), the
//! "all images present" test that lets `server start` skip pulls, and
//! `server check`. Mirrors npm `serverImages`, `serverCheck`, `renderReadyCheck`
//! and `parseComposeImages` in `openmates-cli/src/server.ts`/`serverPrepare.ts`;
//! archives are plain `docker save` tars, so npm and native exports interoperate.
use super::*;
use std::time::Duration;

const OPENROUTER_KEY_ENV: &str = "SECRET__OPENROUTER__API_KEY";
const DEFAULT_ARCHIVE: &str = "openmates-images.tar";
#[cfg(not(test))]
const PULL_WAITS: [Duration; 5] = [
    Duration::from_secs(5),
    Duration::from_secs(15),
    Duration::from_secs(30),
    Duration::from_secs(60),
    Duration::from_secs(120),
];
/// Unit tests cover the retry loop with explicit zero waits.
#[cfg(test)]
const PULL_WAITS: [Duration; 0] = [];
const TRANSFER_TIMEOUT: Duration = Duration::from_secs(6 * 60 * 60);

/// Parse `docker compose config --images` output into a sorted unique list.
pub(super) fn parse_compose_images(output: &str) -> Vec<String> {
    let mut images: Vec<String> = output
        .lines()
        .map(str::trim)
        .filter(|line| {
            !line.is_empty() && !line.starts_with('#') && !line.contains(char::is_whitespace)
        })
        .map(str::to_owned)
        .collect();
    images.sort();
    images.dedup();
    images
}

/// Services whose images are pulled or exported: the ones `server start` runs
/// for this role and profile (or `--services`/`--exclude`). Deliberately not the
/// whole Compose project like npm: a minimal workshop install would otherwise
/// download the monitoring stack it never starts.
fn requested_services(c: &Configuration, flags: &Flags) -> Result<Vec<String>> {
    services(c, flags)
}

/// Images the installation needs, from `docker compose config --images`.
fn list(c: &Configuration, flags: &Flags) -> Result<Vec<String>> {
    let mut args = vec!["config".to_owned(), "--images".to_owned()];
    args.extend(requested_services(c, flags)?);
    let out = docker(c, args)?;
    Ok(parse_compose_images(
        std::str::from_utf8(&out).map_err(|_| Error::Protocol)?,
    ))
}

fn present(c: &Configuration, image: &str) -> bool {
    run(
        "docker",
        &["image".into(), "inspect".into(), image.into()],
        &c.install_path,
        None,
    )
    .is_ok()
}

/// True when every image of `services` is already on disk, so no pull is needed.
/// Image tags are pinned per release, which makes local images current and lets
/// a start after `images import` work offline. Any failure means "not present".
pub(super) fn all_present_with(
    c: &Configuration,
    services: &[String],
    runner: &mut dyn FnMut(&[String]) -> Result<Vec<u8>>,
) -> bool {
    let mut args = compose(c);
    args.extend(["config".into(), "--images".into()]);
    args.extend(services.iter().cloned());
    let Ok(listed) = runner(&args) else {
        return false;
    };
    let images = parse_compose_images(&String::from_utf8_lossy(&listed));
    !images.is_empty()
        && images
            .iter()
            .all(|image| runner(&["image".into(), "inspect".into(), image.clone()]).is_ok())
}

/// Production wrapper for [`all_present_with`] used by `server start`.
/// Test builds report "not present" so the existing fake command scripts of the
/// start sequence keep their pull step; the logic itself is covered directly.
pub(super) fn all_present_for(c: &Configuration, services: &[String]) -> bool {
    #[cfg(test)]
    {
        let _ = (c, services);
        false
    }
    #[cfg(not(test))]
    {
        all_present_with(c, services, &mut |args| {
            run("docker", args, &c.install_path, None).map(|out| out.to_vec())
        })
    }
}

/// Run a Docker command with its progress and its errors visible on the
/// terminal. Everything goes to stderr, so `--json` output stays parseable.
fn stream(c: &Configuration, args: Vec<String>) -> Result<()> {
    operation::check()?;
    #[cfg(test)]
    if let Some(result) = super::fake::run("docker", &args, &c.install_path, None) {
        return result.map(|_| ());
    }
    operation::visible("docker", &args, &c.install_path, TRANSFER_TIMEOUT)
}

/// An image OpenMates publishes itself. Its tag can move (`dev`), so a copy on
/// disk may be old; every other image is pinned to a version.
fn is_openmates_image(image: &str) -> bool {
    image
        .rsplit('/')
        .next()
        .is_some_and(|name| name.starts_with("openmates-"))
}

/// Fetch one by one what is still missing, plus the OpenMates images. A copy of
/// a third-party image that is already on disk is good enough here: Docker Hub
/// refusing to confirm it again must not stop an install, start or update.
fn pull_missing(c: &Configuration, services: &[String]) -> Result<()> {
    let mut args = vec!["config".to_owned(), "--images".to_owned()];
    args.extend(services.iter().cloned());
    let listed = docker(c, args)?;
    let images = parse_compose_images(std::str::from_utf8(&listed).map_err(|_| Error::Protocol)?);
    if images.is_empty() {
        return Err(Error::Protocol);
    }
    let mut result = Ok(());
    for image in images {
        if !is_openmates_image(&image) && present(c, &image) {
            continue;
        }
        // Go on after a refusal, so one pass brings as much as possible.
        match stream(c, vec!["pull".into(), image]) {
            Err(Error::Cancelled) => return Err(Error::Cancelled),
            Err(error) => result = Err(error),
            Ok(()) => {}
        }
    }
    result
}

/// Pull, waiting and trying again after a failure. Registries answer "too many
/// requests" to busy shared networks and one refused image stops the whole
/// Compose pull; every retry keeps the layers that already arrived.
///
/// # Errors
/// `Cancelled` when the user stopped it, otherwise the last failure.
pub(super) fn pull_with_retries(
    c: &Configuration,
    services: &[String],
    waits: &[Duration],
) -> Result<()> {
    let mut args = compose(c);
    args.push("pull".into());
    args.extend(services.iter().cloned());
    let mut result = stream(c, args);
    for wait in waits {
        match result {
            Ok(()) => return Ok(()),
            Err(Error::Cancelled) => return Err(Error::Cancelled),
            Err(_) => {}
        }
        eprintln!(
            "\nThe download was interrupted. Trying again in {} seconds; finished parts are kept.",
            wait.as_secs()
        );
        let until = std::time::Instant::now() + *wait;
        while std::time::Instant::now() < until {
            operation::check()?;
            std::thread::sleep(Duration::from_millis(250));
        }
        result = pull_missing(c, services);
    }
    result
}

/// The download step of `server start` and `server update`.
///
/// # Errors
/// A readable message naming what to do next; `Cancelled` stays `Cancelled`.
pub(super) fn pull_services(c: &Configuration, services: &[String]) -> Result<()> {
    pull_with_retries(c, services, &PULL_WAITS).map_err(|error| match error {
        Error::Cancelled => Error::Cancelled,
        _ => Error::Invalid(
            "The download did not finish; the reason is shown above. Run the same command again to continue. Finished parts are kept.",
        ),
    })
}

/// Build a source installation with the build output visible, so a failure
/// shows its reason.
pub(super) fn build_services(c: &Configuration, services: &[String]) -> Result<()> {
    let mut args = compose(c);
    args.push("build".into());
    args.extend(services.iter().cloned());
    stream(c, args)
}

/// Download the images after install. Failures are reported and resumable, not fatal.
/// Returns whether the images were downloaded.
pub(super) fn pull_after_install(c: &Configuration, flags: &Flags) -> bool {
    if c.install_mode != "image" {
        return false;
    }
    eprintln!("\nDownloading OpenMates (several GB, this takes a while) ...");
    let pulled = requested_services(c, flags)
        .and_then(|services| pull_with_retries(c, &services, &PULL_WAITS));
    if pulled.is_err() {
        eprintln!(
            "\nImage download did not finish (network or disk problem). Already downloaded layers are kept."
        );
        eprintln!("Run 'openmates server images pull' to resume.");
        return false;
    }
    eprintln!("Images downloaded.");
    true
}

/// `server images pull`.
pub(super) fn pull(c: &Configuration, flags: &Flags) -> Result<Value> {
    if c.install_mode != "image" {
        eprintln!("Source install: images are built on 'openmates server start', nothing to pull.");
        return Ok(json!({"command":"images pull","status":"success","pulled":false}));
    }
    if !pull_after_install(c, flags) {
        return Err(Error::Invalid(
            "Image download did not finish; rerun 'openmates server images pull' to resume.",
        ));
    }
    Ok(json!({"command":"images pull","status":"success","pulled":true}))
}

/// `server images export [--output <file>]`: one `docker save` tar of every image.
pub(super) fn export(c: &Configuration, flags: &Flags) -> Result<Value> {
    let output = normalized_path(text(flags, "output").unwrap_or(DEFAULT_ARCHIVE))?;
    let images = list(c, flags)?;
    if images.is_empty() || images.iter().any(|image| !present(c, image)) {
        return Err(Error::Invalid(
            "Some images are not downloaded yet. Run 'openmates server images pull' first.",
        ));
    }
    eprintln!(
        "Exporting {} images to {} (this takes a while) ...",
        images.len(),
        output.display()
    );
    let mut args = vec![
        "save".to_owned(),
        "-o".into(),
        output.to_string_lossy().into_owned(),
    ];
    args.extend(images.iter().cloned());
    stream(c, args)?;
    let bytes = std::fs::metadata(&output).map(|m| m.len()).unwrap_or(0);
    Ok(
        json!({"command":"images export","status":"success","path":output,"images":images.len(),"sizeBytes":bytes}),
    )
}

/// `server images import <file>`: `docker load`, then the readiness check.
pub(super) fn import(c: &Configuration, flags: &Flags, args: &[String]) -> Result<Value> {
    let file = args.first().ok_or(Error::Invalid(
        "Usage: openmates server images import <file>",
    ))?;
    let path = normalized_path(file)?;
    if !path.is_file() {
        return Err(Error::Invalid("Image archive not found."));
    }
    eprintln!("Loading images from {} ...", path.display());
    stream(
        c,
        vec![
            "load".into(),
            "-i".into(),
            path.to_string_lossy().into_owned(),
        ],
    )?;
    let mut value = check(c, flags)?;
    value["command"] = json!("images import");
    // The load itself succeeded; readiness is informational, as in npm.
    value["status"] = json!("success");
    value["archive"] = json!(path);
    Ok(value)
}

/// Inputs of the readiness report.
pub(super) struct ReadyInput {
    /// `docker version` succeeded.
    pub docker_running: bool,
    /// Images on disk and images required; `None` when not applicable.
    pub images: Option<(usize, usize)>,
    /// An OpenRouter key is saved in `.env`.
    pub openrouter_key_set: bool,
    /// First-signup invite code, when present.
    pub invite_code: Option<String>,
}

/// Render the installation readiness report exactly like npm `renderReadyCheck`.
pub(super) fn render_ready_check(input: &ReadyInput) -> (bool, Vec<String>) {
    let images_ok = input.images.is_none_or(|(have, need)| have == need);
    let mark = |ok: bool| if ok { "✓" } else { "✗" };
    let mut lines = vec!["Installation check:".to_owned()];
    lines.push(format!(
        "  {} Docker {}",
        mark(input.docker_running),
        if input.docker_running {
            "running"
        } else {
            "not running (start Docker Desktop or the daemon)"
        }
    ));
    if let Some((have, need)) = input.images {
        lines.push(format!(
            "  {} Images present: {have}/{need}{}",
            mark(images_ok),
            if images_ok {
                ""
            } else {
                " (run: openmates server images pull)"
            }
        ));
    }
    lines.push(if input.openrouter_key_set {
        "  ✓ OpenRouter key saved".to_owned()
    } else {
        "  - OpenRouter key skipped (add later: openmates server ai key openrouter)".to_owned()
    });
    if let Some(code) = &input.invite_code {
        lines.push(format!("  ✓ Invite code: {code}"));
    }
    let ready = input.docker_running && images_ok;
    lines.push(String::new());
    lines.push(
        if ready {
            "Installation complete. Start OpenMates with: openmates server start"
        } else {
            "Not ready yet: fix the ✗ items above, then run: openmates server check"
        }
        .to_owned(),
    );
    (ready, lines)
}

/// `server check`: readiness of Docker, images, the OpenRouter key and the invite code.
/// A not-ready result reports `status: failed` so the process exits non-zero.
pub(super) fn check(c: &Configuration, flags: &Flags) -> Result<Value> {
    let docker_running = run("docker", &["version".into()], &c.install_path, None).is_ok();
    let mut images = None;
    if docker_running && c.install_mode == "image" {
        match list(c, flags) {
            Ok(required) => {
                let have = required.iter().filter(|image| present(c, image)).count();
                images = Some((have, required.len()));
            }
            Err(_) => eprintln!("Could not list the required images."),
        }
    }
    let content = env(&c.install_path).ok();
    let key = |name: &str| {
        content
            .as_deref()
            .and_then(|env| env_get(env, name))
            .map(str::to_owned)
    };
    let (ready, lines) = render_ready_check(&ReadyInput {
        docker_running,
        images,
        openrouter_key_set: key(OPENROUTER_KEY_ENV).is_some(),
        invite_code: key("SELF_HOST_FIRST_INVITE_CODE"),
    });
    Ok(
        json!({"command":"check","status":if ready {"success"} else {"failed"},"ready":ready,"lines":lines}),
    )
}

/// Human text for the image and check commands, matching npm output.
pub(super) fn human(action: &str, value: &Value) -> Option<String> {
    match action {
        "check" | "images import" => {
            let lines = value["lines"].as_array()?;
            let text = lines.iter().filter_map(Value::as_str).collect::<Vec<_>>();
            Some(format!("\n{}", text.join("\n")))
        }
        "images export" => {
            let gb = value["sizeBytes"].as_u64()? as f64 / 1024f64.powi(3);
            Some(format!(
                "Exported {} images to {} ({gb:.1} GB).\nOn the target machine run: openmates server images import <file>",
                value["images"].as_u64()?,
                value["path"].as_str()?
            ))
        }
        "images pull" => Some("Images are ready.".to_owned()),
        _ => None,
    }
}
