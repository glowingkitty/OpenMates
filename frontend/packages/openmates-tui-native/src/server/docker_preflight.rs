//! Docker preflight run before `server install` and `server start`.
//! CLI adapter policy for the 40C3 self-hosting flow: detect a missing or
//! stopped Docker, offer the official installer on Linux, open or start Docker
//! Desktop/OrbStack on macOS and never run Docker through sudo silently.
//! Command execution is injectable through [`Host`] so every branch is tested
//! without Docker. Mirrors the npm `requireDocker` check, with extra recovery.
use super::operation;
use crate::error::Error;
use std::process::{Command, Stdio};
use std::time::Duration;

const DESKTOP_URL: &str = "https://www.docker.com/products/docker-desktop/";
const ORBSTACK_URL: &str = "https://orbstack.dev";
const INSTALL_SCRIPT: &str = "curl -fsSL https://get.docker.com | sudo sh";
/// 3 s between polls, 30 minutes in total, before the wait gives up.
const MAX_POLLS: u32 = 600;

/// Operating system family relevant to Docker recovery.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum Os {
    /// Linux hosts: Docker's convenience script and the docker group.
    Linux,
    /// macOS hosts: Docker Desktop or OrbStack.
    MacOs,
    /// Anything else: only a diagnostic is possible.
    Other,
}

/// Result of one injected command.
#[derive(Clone, PartialEq, Eq, Debug)]
pub(super) enum Exec {
    /// The program is not on PATH.
    Missing,
    /// The program ran and failed; carries its stderr for classification.
    Failed(String),
    /// The program exited successfully.
    Ok,
}

/// Why the preflight stopped. Each variant maps to one user-facing sentence.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum PreflightError {
    /// No TTY and no `--yes`: nothing may be installed or opened.
    NonInteractive,
    /// The user answered no to the install offer.
    Declined,
    /// The install script or group change failed.
    InstallFailed,
    /// Docker is present but the current login cannot reach the socket yet.
    NeedsRelogin,
    /// Linux daemon present but stopped.
    DaemonStopped,
    /// `docker compose version` failed.
    ComposeMissing,
    /// Neither Linux nor macOS.
    Unsupported,
    /// The macOS wait for Docker ran out.
    WaitTimedOut,
    /// Ctrl+C while waiting.
    Cancelled,
}

impl PreflightError {
    /// One-sentence message naming the fix, without any stack trace.
    pub(super) fn message(self) -> &'static str {
        match self {
            Self::NonInteractive => {
                "Docker is not ready and this is not an interactive terminal: install and start Docker first, or rerun with --yes to let the CLI set it up."
            }
            Self::Declined => {
                "Docker is required: install it (https://docs.docker.com/get-docker/) and rerun the same command."
            }
            Self::InstallFailed => {
                "Installing Docker did not finish: follow https://docs.docker.com/engine/install/ and rerun the same command."
            }
            Self::NeedsRelogin => {
                "Docker is installed, but this user cannot reach it yet: log out and in again (or run `newgrp docker`), then rerun the same command."
            }
            Self::DaemonStopped => {
                "Docker is installed but not running: start it with `sudo systemctl start docker` and rerun the same command."
            }
            Self::ComposeMissing => {
                "Docker Compose v2 is missing: install the docker-compose-plugin package and rerun the same command."
            }
            Self::Unsupported => {
                "Docker is not available: install it from https://docs.docker.com/get-docker/ and rerun the same command."
            }
            Self::WaitTimedOut => {
                "Docker did not start in time: start Docker Desktop or OrbStack and rerun the same command."
            }
            Self::Cancelled => "Cancelled while waiting for Docker.",
        }
    }
}

impl From<PreflightError> for Error {
    fn from(value: PreflightError) -> Self {
        if value == PreflightError::Cancelled {
            Error::Cancelled
        } else {
            Error::Invalid(value.message())
        }
    }
}

/// Side-effect seam for the preflight; tests supply a scripted implementation.
pub(super) trait Host {
    /// Host operating system.
    fn os(&self) -> Os;
    /// Run a command with captured output.
    fn exec(&mut self, program: &str, args: &[&str]) -> Exec;
    /// Run a command attached to the terminal (sudo prompts, installers).
    fn exec_inherit(&mut self, program: &str, args: &[&str]) -> bool;
    /// True when stdin and stderr are terminals.
    fn is_tty(&self) -> bool;
    /// Ask a y/N question; true only for an explicit yes.
    fn confirm(&mut self, question: &str) -> bool;
    /// Print one progress line on stderr.
    fn say(&mut self, message: &str);
    /// True when `/Applications/<name>.app` exists.
    fn app_installed(&self, name: &str) -> bool;
    /// Pause between polls; fails with `Cancelled` on Ctrl+C.
    fn wait(&mut self) -> Result<(), PreflightError>;
    /// Login name for the docker group change.
    fn user(&self) -> Option<String>;
}

enum Probe {
    Ready,
    Missing,
    Stopped { permission: bool },
}

fn probe(host: &mut dyn Host) -> Probe {
    match host.exec("docker", &["info"]) {
        Exec::Ok => Probe::Ready,
        Exec::Missing => Probe::Missing,
        Exec::Failed(stderr) => Probe::Stopped {
            permission: stderr.to_lowercase().contains("permission denied"),
        },
    }
}

/// Make sure Docker, its daemon and Compose v2 are usable, recovering when allowed.
///
/// # Errors
/// Returns a [`PreflightError`] naming the single fix when Docker cannot be used.
pub(super) fn ensure(host: &mut dyn Host, assume_yes: bool) -> Result<(), PreflightError> {
    match probe(host) {
        Probe::Ready => {}
        Probe::Missing => recover_missing(host, assume_yes)?,
        Probe::Stopped { permission } => recover_stopped(host, assume_yes, permission)?,
    }
    match host.exec("docker", &["compose", "version"]) {
        Exec::Ok => Ok(()),
        _ => Err(PreflightError::ComposeMissing),
    }
}

fn permit(host: &mut dyn Host, assume_yes: bool, question: &str) -> Result<(), PreflightError> {
    if assume_yes {
        return Ok(());
    }
    if !host.is_tty() {
        return Err(PreflightError::NonInteractive);
    }
    if host.confirm(question) {
        Ok(())
    } else {
        Err(PreflightError::Declined)
    }
}

fn recover_missing(host: &mut dyn Host, assume_yes: bool) -> Result<(), PreflightError> {
    match host.os() {
        Os::Linux => {
            host.say("Docker is not installed on this machine.");
            permit(
                host,
                assume_yes,
                "Install Docker now with Docker's official script (asks for your sudo password once)? [y/N] ",
            )?;
            // One sh process keeps it to a single sudo prompt for the whole script.
            if !host.exec_inherit("sh", &["-c", INSTALL_SCRIPT]) {
                return Err(PreflightError::InstallFailed);
            }
            let user = host.user().ok_or(PreflightError::InstallFailed)?;
            if !host.exec_inherit("sudo", &["usermod", "-aG", "docker", &user]) {
                return Err(PreflightError::InstallFailed);
            }
            // Root or an already refreshed login can use Docker right away.
            if matches!(probe(host), Probe::Ready) {
                return Ok(());
            }
            Err(PreflightError::NeedsRelogin)
        }
        Os::MacOs => {
            host.say("Docker is not installed on this machine.");
            mac_start_or_install(host, assume_yes)
        }
        Os::Other => Err(PreflightError::Unsupported),
    }
}

fn recover_stopped(
    host: &mut dyn Host,
    assume_yes: bool,
    permission: bool,
) -> Result<(), PreflightError> {
    match host.os() {
        Os::Linux if permission => Err(PreflightError::NeedsRelogin),
        Os::Linux => Err(PreflightError::DaemonStopped),
        Os::MacOs => {
            host.say("Docker is installed but not running.");
            mac_start_or_install(host, assume_yes)
        }
        Os::Other => Err(PreflightError::Unsupported),
    }
}

fn mac_start_or_install(host: &mut dyn Host, assume_yes: bool) -> Result<(), PreflightError> {
    if let Some(app) = ["Docker", "OrbStack"]
        .into_iter()
        .find(|app| host.app_installed(app))
    {
        host.say(&format!("Starting {app} ..."));
        if !host.exec_inherit("open", &["-a", app]) {
            return Err(PreflightError::InstallFailed);
        }
    } else {
        permit(
            host,
            assume_yes,
            "Open the Docker Desktop download page now? [y/N] ",
        )?;
        host.say(&format!(
            "Install Docker Desktop from {DESKTOP_URL} (OrbStack, {ORBSTACK_URL}, works too); the install continues once Docker is running."
        ));
        if !host.exec_inherit("open", &[DESKTOP_URL]) {
            return Err(PreflightError::InstallFailed);
        }
    }
    host.say("Waiting for Docker to start (Ctrl+C to abort) ...");
    for _ in 0..MAX_POLLS {
        host.wait()?;
        if matches!(probe(host), Probe::Ready) {
            host.say("Docker is running.");
            return Ok(());
        }
    }
    Err(PreflightError::WaitTimedOut)
}

/// Production [`Host`] backed by real processes and the terminal.
pub(super) struct SystemHost;

impl Host for SystemHost {
    fn os(&self) -> Os {
        if cfg!(target_os = "linux") {
            Os::Linux
        } else if cfg!(target_os = "macos") {
            Os::MacOs
        } else {
            Os::Other
        }
    }
    fn exec(&mut self, program: &str, args: &[&str]) -> Exec {
        match Command::new(program)
            .args(args)
            .stdin(Stdio::null())
            .output()
        {
            Ok(out) if out.status.success() => Exec::Ok,
            Ok(out) => Exec::Failed(String::from_utf8_lossy(&out.stderr).into_owned()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Exec::Missing,
            Err(error) => Exec::Failed(error.to_string()),
        }
    }
    fn exec_inherit(&mut self, program: &str, args: &[&str]) -> bool {
        Command::new(program)
            .args(args)
            .status()
            .is_ok_and(|status| status.success())
    }
    fn is_tty(&self) -> bool {
        use std::io::IsTerminal;
        std::io::stdin().is_terminal() && std::io::stderr().is_terminal()
    }
    fn confirm(&mut self, question: &str) -> bool {
        use std::io::{BufRead, Write};
        eprint!("{question}");
        let _ = std::io::stderr().flush();
        let mut answer = String::new();
        std::io::stdin().lock().read_line(&mut answer).is_ok()
            && matches!(answer.trim().to_lowercase().as_str(), "y" | "yes")
    }
    fn say(&mut self, message: &str) {
        eprintln!("{message}");
    }
    fn app_installed(&self, name: &str) -> bool {
        std::path::Path::new(&format!("/Applications/{name}.app")).exists()
    }
    fn wait(&mut self) -> Result<(), PreflightError> {
        // Sleep in short slices so Ctrl+C is honoured within a tenth of a second.
        for _ in 0..30 {
            operation::check().map_err(|_| PreflightError::Cancelled)?;
            std::thread::sleep(Duration::from_millis(100));
        }
        operation::check().map_err(|_| PreflightError::Cancelled)
    }
    fn user(&self) -> Option<String> {
        std::env::var("USER").ok().filter(|user| !user.is_empty())
    }
}

/// Run the preflight against the real machine.
///
/// # Errors
/// Maps every [`PreflightError`] to a user-facing error without a stack trace.
pub(super) fn ensure_docker(assume_yes: bool) -> crate::error::Result<()> {
    ensure(&mut SystemHost, assume_yes).map_err(Error::from)
}
