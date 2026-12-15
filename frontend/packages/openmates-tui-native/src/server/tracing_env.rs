//! Keeps `OTEL_TRACING_ENABLED` in the install's `.env` in step with whether the
//! services `server start` runs include the OpenObserve trace collector
//! (`cli.server.install`). Minimal and Lite installs start no collector, and the
//! backend's default `true` would then log an export error every few seconds.
//! The npm CLI does not write this setting yet.
use super::*;

const KEY: &str = "OTEL_TRACING_ENABLED";

/// Whether the started services include the trace collector.
pub(super) fn collector_runs(services: &[String]) -> bool {
    services.iter().any(|service| service == "openobserve")
}

/// Write `OTEL_TRACING_ENABLED` for the installation's default services.
///
/// # Errors
/// Propagates a failure to resolve the service list or to rewrite `.env`;
/// `server start` resolves the same list, so it would fail there as well.
pub(super) fn sync(c: &Configuration) -> Result<()> {
    let enabled = collector_runs(&services(c, &Flags::new())?);
    let mut content = env(&c.install_path)?;
    env_set(&mut content, KEY, if enabled { "true" } else { "false" });
    fs::write(&c.install_path.join(".env"), content.as_bytes(), 0o600)
}

#[cfg(test)]
#[path = "tracing_env_tests.rs"]
mod tests;
