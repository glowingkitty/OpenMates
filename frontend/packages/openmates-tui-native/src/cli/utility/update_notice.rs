//! Out-of-date warning for the native CLI (spec `cli.update.outdated-warning`;
//! mirrors npm `cliOutdatedNotice.ts`). The native CLI is versioned and
//! distributed separately from npm (crates.io crate `openmates`), so the latest
//! version comes from crates.io, never from npm dist-tags. Cached 24 hours in
//! `~/.openmates/native-cli-update-check.json`; a refresh never waits longer
//! than 2.5 s. Opt out with `OPENMATES_NO_UPDATE_CHECK=1`; skipped under CI
//! unless `OPENMATES_CLI_LATEST_VERSION` pins the latest version.
use super::self_update::{Channel, REGISTRY, compare_versions, saved_channel, update_dir};
use serde_json::{Value, json};
use std::time::Duration;

const CACHE_FILE: &str = "native-cli-update-check.json";
const CACHE_TTL_MS: u64 = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT: Duration = Duration::from_millis(2500);
const CURRENT: &str = env!("CARGO_PKG_VERSION");

fn release_of(version: &str) -> Option<(u64, u64)> {
    let mut parts = version.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    parts.next()?;
    Some((major, minor))
}

/// Pure decision (npm `outdatedNoticeText`): warn only when `latest` is a
/// different, newer release (major.minor) than `current`.
pub fn notice_text(current: &str, latest: Option<&str>) -> Option<String> {
    let latest = latest?;
    let (now, newest) = (release_of(current)?, release_of(latest)?);
    if now == newest || compare_versions(latest, current).ok()? != std::cmp::Ordering::Greater {
        return None;
    }
    Some(format!(
        "OpenMates CLI {current} is outdated (latest {latest}). Older CLIs can fail against the current server; run: openmates upgrade"
    ))
}

/// Commands that run without the notice, as in npm (help, version, update,
/// login, server).
pub fn applies_to(command_path: &str) -> bool {
    let first = command_path.split(' ').next().unwrap_or("");
    ![
        "", "help", "version", "update", "upgrade", "login", "server", "tui",
    ]
    .contains(&first)
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

fn field(channel: Channel) -> &'static str {
    match channel {
        Channel::Dev => "max_version",
        Channel::Stable => "max_stable_version",
    }
}

fn read_cache() -> Option<Value> {
    let raw = std::fs::read_to_string(update_dir().ok()?.join(CACHE_FILE)).ok()?;
    serde_json::from_str::<Value>(&raw)
        .ok()
        .filter(|v| v["checked_at"].is_u64())
}

fn write_cache(versions: &Value) {
    let Ok(dir) = update_dir() else { return };
    // Best effort like npm: a read-only or full home folder only loses the cache.
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    let temporary = dir.join(format!("{CACHE_FILE}.{}.tmp", std::process::id()));
    let body = format!(
        "{}\n",
        json!({"checked_at": now_ms(), "versions": versions})
    );
    if std::fs::write(&temporary, body).is_ok() {
        let _ = std::fs::rename(&temporary, dir.join(CACHE_FILE));
    }
}

/// The notice when the cache is fresh (no network), `Err(())` when a refresh
/// is needed. Separate so the caller can print before the command when cached.
pub fn cached_notice() -> Result<Option<String>, ()> {
    if disabled() {
        return Ok(None);
    }
    if let Some(forced) = forced_latest() {
        return Ok(notice_text(CURRENT, Some(&forced)));
    }
    let channel = saved_channel(CURRENT).map_err(|_| ())?;
    match read_cache() {
        Some(cache)
            if now_ms().saturating_sub(cache["checked_at"].as_u64().unwrap_or(0))
                < CACHE_TTL_MS =>
        {
            Ok(notice_text(
                CURRENT,
                cache["versions"][field(channel)].as_str(),
            ))
        }
        _ => Err(()),
    }
}

/// Refresh the crates.io versions (bounded by 2.5 s) and return the notice.
/// Network failures and an unpublished crate (HTTP 404) yield no notice.
pub async fn refreshed_notice() -> Option<String> {
    let channel = saved_channel(CURRENT).ok()?;
    let client = openmates_sdk::tls::client_builder()
        .user_agent(concat!("openmates-cli/", env!("CARGO_PKG_VERSION")))
        .timeout(FETCH_TIMEOUT)
        .build()
        .ok()?;
    let response = client.get(REGISTRY).send().await.ok()?;
    let versions = if response.status() == reqwest::StatusCode::NOT_FOUND {
        json!({})
    } else if response.status().is_success() {
        let body: Value = response.json().await.ok()?;
        json!({
            "max_version": body["crate"]["max_version"],
            "max_stable_version": body["crate"]["max_stable_version"],
        })
    } else {
        return None;
    };
    write_cache(&versions);
    notice_text(CURRENT, versions[field(channel)].as_str())
}

fn disabled() -> bool {
    std::env::var("OPENMATES_NO_UPDATE_CHECK").is_ok_and(|v| v == "1")
        || (forced_latest().is_none()
            && (std::env::var_os("CI").is_some() || std::env::var_os("VITEST").is_some()))
}

fn forced_latest() -> Option<String> {
    std::env::var("OPENMATES_CLI_LATEST_VERSION")
        .ok()
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty())
}

#[cfg(test)]
#[path = "update_notice_tests.rs"]
mod tests;
