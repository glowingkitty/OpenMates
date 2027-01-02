//! The one operator switch that picks the server's data backend: Directus
//! (default, unchanged behaviour) or the Rust data layer. Read from the install
//! `.env` as `OPENMATES_DATA_BACKEND`; only the exact value `rust` selects Rust.
//! In Rust mode the `cms`/`cms-setup` services are replaced by `data-layer` and
//! the `schema` one-shot (`openmates-schema migrate`). Plan:
//! docs/plans/directus-removal-release/plan.yml.
use super::*;

/// Name of the switch in the install `.env`.
pub(super) const SWITCH: &str = "OPENMATES_DATA_BACKEND";
/// Value that selects the Rust data layer; anything else (or unset) keeps Directus.
pub(super) const RUST: &str = "rust";
/// Value written after a rolled-back cutover, so later starts stay on Directus.
pub(super) const DIRECTUS: &str = "directus";

/// True only for the exact value `rust`. Unset or anything else means Directus:
/// a server update never moves data backends unless the operator asked for it.
pub(super) fn is_rust(value: Option<&str>) -> bool {
    value == Some(RUST)
}

/// The switch as set in this core install's `.env`; other roles and installs
/// without an `.env` yet (first setup) are Directus.
///
/// # Errors
/// An unreadable or non-UTF-8 `.env`.
pub(super) fn rust_mode(c: &Configuration) -> Result<bool> {
    if c.server_role != "core" || !c.install_path.join(".env").try_exists()? {
        return Ok(false);
    }
    Ok(is_rust(env_get(&env(&c.install_path)?, SWITCH)))
}

/// Set the switch in `.env` text (used to fall back to Directus after a rollback).
pub(super) fn set(text: &mut String, value: &str) {
    env_set(text, SWITCH, value);
}

/// The one-shot setup service that must complete before consumers start.
pub(super) fn setup_service(rust: bool) -> &'static str {
    if rust { "schema" } else { "cms-setup" }
}

/// Image name (without registry and tag) of the setup service.
pub(super) fn setup_image(rust: bool) -> &'static str {
    if rust { "openmates-data-layer" } else { "openmates-cms-setup" }
}

/// Swap Directus services for their Rust counterparts in a service list,
/// keeping order and dropping duplicates. Directus mode returns it unchanged.
pub(super) fn map_services(rust: bool, services: Vec<String>) -> Vec<String> {
    if !rust {
        return services;
    }
    let mut out: Vec<String> = Vec::with_capacity(services.len());
    for s in services {
        let mapped = match s.as_str() {
            "cms" => "data-layer".to_owned(),
            "cms-setup" => "schema".to_owned(),
            _ => s,
        };
        if !out.contains(&mapped) {
            out.push(mapped);
        }
    }
    out
}
