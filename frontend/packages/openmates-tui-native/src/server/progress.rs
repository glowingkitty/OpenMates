//! Plain-language progress on stderr for long server operations.
//!
//! The first start sets up a database and takes several minutes, mostly in
//! silent Docker commands. [`Step`] names the current work and repeats the
//! elapsed time, so waiting never looks like a hang (CLI adapter,
//! `server-management.installation.one-command-running`).
use std::sync::mpsc;
use std::time::{Duration, Instant};

const REPEAT: Duration = Duration::from_secs(60);

/// Words for an internal start phase, or `None` for instant bookkeeping.
pub(super) fn phase_text(phase: &str) -> Option<&'static str> {
    Some(match phase {
        "pull" => "Downloading missing parts",
        "build" => "Building the server from source",
        "bootstrap_dependencies" => "Starting the database",
        "vault_setup" => "Preparing the encrypted key store",
        "vault_full_health" => "Checking the encrypted key store",
        "cms_setup" => "Setting up the database (the longest step, a few minutes the first time)",
        "cms_full_health" => "Waiting for the database service",
        "start_selected_services" => "Starting OpenMates",
        _ => return None,
    })
}

/// Words for a step of `server update`, or `None` for instant bookkeeping.
pub(super) fn update_text(step: &str) -> Option<&'static str> {
    Some(match step {
        "backup" => "Backing up the database",
        "pull" => "Downloading the new version",
        "build" => "Building the new version from source",
        "cms-setup" => "Updating the database structure (a few minutes)",
        "up" => "Starting the new version",
        "health-check" => "Waiting until OpenMates answers",
        "runtime-verification" => "Checking the updated server",
        _ => return None,
    })
}

/// A visible unit of work; repeats its elapsed time until it is dropped.
pub(super) struct Step {
    stop: Option<mpsc::Sender<()>>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl Step {
    /// Print `text` and keep reporting elapsed minutes in the background.
    pub(super) fn begin(text: &'static str) -> Self {
        eprintln!("  {text} ...");
        let (stop, stopped) = mpsc::channel::<()>();
        let started = Instant::now();
        let thread = std::thread::spawn(move || {
            while matches!(
                stopped.recv_timeout(REPEAT),
                Err(mpsc::RecvTimeoutError::Timeout)
            ) {
                eprintln!(
                    "    still working ({} min)",
                    started.elapsed().as_secs() / 60
                );
            }
        });
        Self {
            stop: Some(stop),
            thread: Some(thread),
        }
    }
}

impl Drop for Step {
    fn drop(&mut self) {
        // Closing the channel ends the reporter immediately.
        drop(self.stop.take());
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}
