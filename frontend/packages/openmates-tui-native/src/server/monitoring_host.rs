//! Whether `server install` can set up runtime monitoring on this host.
//! The monitoring timers are systemd units in /etc/systemd/system, so they need
//! Linux with a running systemd and root. Workshop laptops (macOS), containers
//! and non-root installs skip them with one line instead of failing the install
//! (`cli.server.install`). `server monitoring install-service` still fails loudly.

use std::path::Path;

/// Why the automatic monitoring setup is skipped on this host, or `None` when
/// it can run.
pub(super) fn skip_reason() -> Option<&'static str> {
    skip_reason_for(
        cfg!(target_os = "linux"),
        Path::new("/run/systemd/system").is_dir(),
        rustix::process::geteuid().is_root(),
    )
}

/// Pure decision behind [`skip_reason`], split out for tests.
pub(super) fn skip_reason_for(linux: bool, systemd: bool, root: bool) -> Option<&'static str> {
    if !linux {
        Some("Runtime monitoring was not set up: it needs Linux with systemd.")
    } else if !systemd {
        Some("Runtime monitoring was not set up: systemd is not running on this machine.")
    } else if !root {
        Some(
            "Runtime monitoring was not set up: rerun 'sudo openmates server monitoring install-service' to add it.",
        )
    } else {
        None
    }
}

/// One line for a monitoring setup that failed during `server install`; the
/// install itself stays successful and the user can retry the explicit command.
pub(super) fn failed_text(error: &crate::error::Error) -> String {
    format!(
        "Runtime monitoring was not set up ({error}); retry later with 'sudo openmates server monitoring install-service'."
    )
}

#[cfg(test)]
#[path = "monitoring_host_tests.rs"]
mod tests;
