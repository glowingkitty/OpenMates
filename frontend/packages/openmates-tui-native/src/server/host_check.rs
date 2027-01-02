//! Checks memory, disk and ports before `openmates server install` downloads
//! gigabytes or starts containers. Too little for OpenMates to work at all is
//! an error; less than recommended is a warning. Values follow the measured
//! Lite footprint in `docs/self-hosting/setup.md`.
//! Implements `server-management.installation.one-command-running`.
use super::*;
use std::net::{Ipv4Addr, TcpListener};
use std::time::Duration;

const GB: u64 = 1_000_000_000;
const MIN_MEMORY: u64 = 3_500_000_000;
/// Machines sold as 8 GB report about 7.7 GB or a little less.
const GOOD_MEMORY: u64 = 7_300_000_000;
const MIN_DISK: u64 = 15 * GB;
const GOOD_DISK: u64 = 30 * GB;
/// Enough to continue once every image is already on disk.
const MIN_DISK_DOWNLOADED: u64 = 3 * GB;
/// Host ports that the packaged Compose file publishes.
const PORTS: [(u16, &str); 3] = [(5173, "web app"), (8000, "API"), (8001, "admin service")];

/// What is known about the machine; `None` when it cannot be measured.
#[derive(Clone, Copy, Debug, Default)]
pub(super) struct Host {
    /// Total memory available to Docker in bytes.
    pub memory: Option<u64>,
    /// Free disk space where Docker stores images, in bytes.
    pub disk: Option<u64>,
    /// All images are already downloaded.
    pub downloaded: bool,
}

/// Warnings to show, or the reason why the install cannot work here.
pub(super) fn assess(host: Host) -> std::result::Result<Vec<String>, &'static str> {
    let gb = |bytes: u64| bytes as f64 / GB as f64;
    let mut warnings = Vec::new();
    if let Some(memory) = host.memory {
        if memory < MIN_MEMORY {
            return Err(
                "Not enough memory: OpenMates needs at least 4 GB, 8 GB recommended. With Docker Desktop, raise the memory limit in its settings.",
            );
        }
        if memory < GOOD_MEMORY {
            warnings.push(format!(
                "Docker has {:.1} GB of memory. OpenMates runs best with 8 GB or more.{}",
                gb(memory),
                if cfg!(target_os = "macos") {
                    " Raise it in Docker Desktop under Settings > Resources, then run this command again."
                } else {
                    ""
                }
            ));
        }
    }
    if let Some(disk) = host.disk {
        let needed = if host.downloaded {
            MIN_DISK_DOWNLOADED
        } else {
            MIN_DISK
        };
        if disk < needed {
            return Err(
                "Not enough free disk space: OpenMates needs at least 15 GB for the first install, 30 GB recommended. Free some space and run the same command again.",
            );
        }
        if !host.downloaded && disk < GOOD_DISK {
            warnings.push(format!(
                "{:.0} GB of disk space is free. That is enough to start; 30 GB is recommended.",
                gb(disk)
            ));
        }
    }
    Ok(warnings)
}

/// First published port that another program already uses.
pub(super) fn busy_port(free: impl Fn(u16) -> bool) -> Option<(u16, &'static str)> {
    PORTS.into_iter().find(|(port, _)| !free(*port))
}

fn docker_info(format: &str) -> Option<String> {
    let args = ["info", "--format", format].map(str::to_owned);
    let out = run_timeout(
        "docker",
        &args,
        Path::new("/"),
        None,
        Duration::from_secs(15),
    )
    .ok()?;
    Some(std::str::from_utf8(&out).ok()?.trim().to_owned()).filter(|value| !value.is_empty())
}

fn free_disk(path: &Path) -> Option<u64> {
    // Docker keeps images in its own folder on Linux; on macOS that path is
    // inside a virtual machine and the install folder's disk is what counts.
    let docker = cfg!(target_os = "linux")
        .then(|| docker_info("{{.DockerRootDir}}"))
        .flatten()
        .and_then(|root| fs2::available_space(root).ok());
    docker.or_else(|| {
        path.ancestors()
            .find(|folder| folder.is_dir())
            .and_then(|folder| fs2::available_space(folder).ok())
    })
}

/// Check this computer; `resumed` is the installation being continued.
///
/// # Errors
/// [`Error::Invalid`] naming the one thing to fix before trying again.
pub(super) fn check(path: &Path, resumed: Option<&Configuration>) -> Result<()> {
    let running = match resumed {
        Some(c) => startup::rows(c)?
            .iter()
            .any(|row| row["State"] == "running"),
        None => false,
    };
    let downloaded = match resumed {
        Some(c) => images::all_present_for(c, &services(c, &Flags::new())?),
        None => false,
    };
    let warnings = assess(Host {
        memory: docker_info("{{.MemTotal}}").and_then(|value| value.parse().ok()),
        disk: free_disk(path),
        downloaded,
    })
    .map_err(Error::Invalid)?;
    for warning in warnings {
        eprintln!("  Note: {warning}");
    }
    // Both addresses: macOS lets the wildcard share a port that a program holds
    // on the loopback address only.
    let free = |port| {
        [Ipv4Addr::LOCALHOST, Ipv4Addr::UNSPECIFIED]
            .iter()
            .all(|address| TcpListener::bind((*address, port)).is_ok())
    };
    if !running && let Some((port, name)) = busy_port(free) {
        eprintln!("  Port {port} (OpenMates {name}) is already used by another program.");
        return Err(Error::Invalid(
            "A port that OpenMates needs is in use. Stop the other program and run the same command again.",
        ));
    }
    eprintln!("  Docker, memory, disk space and ports are fine.");
    Ok(())
}
