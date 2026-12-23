//! Pure planning for `openmates server data-layer`: the embedded area catalog,
//! which routing settings an area switch changes, list-key merging and the
//! refusal cases. No I/O here; `data_layer.rs` runs the plan. Mirrors the
//! switch logic of `scripts/data_layer_dev.py` (dev host); the catalog is
//! `config/data-layer-areas.json`, generated from that script's `AREAS`.
use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet};

/// Area catalog embedded at build time (copy of `config/data-layer-areas.json`).
pub(super) const CATALOG_JSON: &str = include_str!("../../assets/data-layer-areas.json");

/// One Postgres login plus the service token the API uses for a workload.
#[derive(Deserialize, Clone, Debug)]
pub(super) struct Workload {
    pub login: String,
    #[serde(rename = "access_group")]
    pub group: String,
    #[serde(rename = "database_url_env")]
    pub url_env: String,
    pub token_env: Option<String>,
}

/// The routing settings of an area for each backend.
#[derive(Deserialize, Clone, Debug, Default)]
pub(super) struct Routing {
    pub rust: BTreeMap<String, String>,
    pub directus: BTreeMap<String, String>,
}

/// A base area that must already be on `target`.
#[derive(Deserialize, Clone, Debug)]
pub(super) struct Requires {
    pub area: String,
    pub target: String,
}

/// Which running services are recreated after a switch.
#[derive(Deserialize, Clone, Debug, Default)]
pub(super) struct Recreate {
    /// Services built from these images (api and every Celery worker) are recreated.
    pub image_names: Vec<String>,
    /// Services that must be among them, else the switch is refused.
    pub required_services: Vec<String>,
    /// Extra services restarted with them (the data layer itself).
    pub also_restart: Vec<String>,
}

/// One switchable data-layer area (keyed by name in the catalog file).
#[derive(Deserialize, Clone, Debug)]
pub(super) struct Area {
    #[serde(skip)]
    pub name: String,
    #[serde(default)]
    pub requires: Option<Requires>,
    pub workloads: Vec<Workload>,
    pub routing: Routing,
    #[serde(default)]
    pub migration_through: Option<String>,
}

impl Area {
    /// True for areas switched by a database flag instead of routing settings.
    pub fn is_database_flag(&self) -> bool {
        self.routing.rust.is_empty() && self.routing.directus.is_empty()
    }
}

/// The whole catalog: ordered migration names and the areas.
#[derive(Deserialize, Debug)]
pub(super) struct Catalog {
    #[serde(rename = "migrations_dir_in_image")]
    pub migrations_path: String,
    pub migrations: Vec<String>,
    pub recreate_services: Recreate,
    #[serde(deserialize_with = "named_areas")]
    pub areas: Vec<Area>,
}

fn named_areas<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<Area>, D::Error> {
    let map = BTreeMap::<String, Area>::deserialize(d)?;
    Ok(map
        .into_iter()
        .map(|(name, mut area)| {
            area.name = name;
            area
        })
        .collect())
}

/// Why a plan was refused; the text is shown to the operator.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum PlanError {
    UnknownArea(String),
    NotProvisioned(String),
    PendingMigrations(String, Vec<String>),
    RequiresBase(String, String),
    HasActiveDependents(String, Vec<String>),
    WildcardList(String),
}

impl std::fmt::Display for PlanError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::UnknownArea(a) => write!(f, "Unknown data-layer area '{a}'."),
            Self::NotProvisioned(a) => write!(
                f,
                "Area '{a}' is not provisioned. Run: openmates server data-layer provision --area {a} --yes"
            ),
            Self::PendingMigrations(a, m) => write!(
                f,
                "Area '{a}' needs migrations that are not applied ({}). Run: openmates server data-layer provision --area {a} --yes",
                m.join(", ")
            ),
            Self::RequiresBase(a, base) => {
                write!(f, "Switch '{base}' to rust before '{a}'.")
            }
            Self::HasActiveDependents(a, d) => write!(
                f,
                "Areas still on rust depend on '{a}': {}. Switch them to directus first.",
                d.join(", ")
            ),
            Self::WildcardList(k) => write!(
                f,
                "{k} routes every collection ('*'); edit it with `openmates server env set` instead."
            ),
        }
    }
}

/// What a switch would change, and how to undo it.
#[derive(Debug, PartialEq, Eq)]
pub(super) struct SwitchPlan {
    /// Keys whose value changes, to the new value (empty: already applied).
    pub changes: BTreeMap<String, String>,
    /// The exact command that returns the area to its previous backend.
    pub rollback: String,
}

/// Catalog parsed from the embedded JSON.
///
/// # Errors
/// Fails only when the embedded asset is malformed, which tests rule out.
pub(super) fn catalog() -> crate::error::Result<Catalog> {
    serde_json::from_str(CATALOG_JSON).map_err(Into::into)
}

impl Catalog {
    /// Area by name.
    pub fn area(&self, name: &str) -> Result<&Area, PlanError> {
        self.areas
            .iter()
            .find(|a| a.name == name)
            .ok_or_else(|| PlanError::UnknownArea(name.to_owned()))
    }

    /// Migrations an area needs: everything up to and including its
    /// `migration_through`, or all of them when the area names none.
    pub fn required_migrations(&self, area: &Area) -> Vec<&str> {
        self.migrations
            .iter()
            .map(String::as_str)
            .filter(|m| area.migration_through.as_deref().is_none_or(|t| *m <= t))
            .collect()
    }
}

fn is_list_key(key: &str) -> bool {
    key.ends_with("COLLECTIONS")
}

fn items(value: &str) -> Vec<&str> {
    value.split(',').map(str::trim).filter(|s| !s.is_empty()).collect()
}

/// True when every routing setting of `area` for rust is already applied.
/// Lists count as applied when all their collections are routed (lists stack).
pub(super) fn is_active(area: &Area, env: &BTreeMap<String, String>) -> bool {
    area.routing.rust.iter().all(|(key, want)| {
        let have = env.get(key).map(String::as_str).unwrap_or("");
        if is_list_key(key) {
            let routed: BTreeSet<&str> = items(have).into_iter().collect();
            routed.contains("*") || items(want).iter().all(|i| routed.contains(i))
        } else {
            have == want
        }
    })
}

/// True when the area's logins and tokens exist: every URL key in the data
/// layer env file and every token key present in `configured`.
pub(super) fn is_provisioned(area: &Area, configured: &BTreeSet<String>) -> bool {
    area.workloads.iter().all(|w| {
        configured.contains(&w.url_env)
            && w.token_env.as_ref().is_none_or(|t| configured.contains(t))
    })
}

/// The command that sets `area` to `target`; used as the rollback text.
pub(super) fn switch_command(area: &str, target: &str) -> String {
    format!("openmates server data-layer switch --area {area} --to {target} --yes")
}

/// Plan a switch of `area` to `target` (`rust` or `directus`).
///
/// `env` is the root `.env`, `configured` the keys set in the data layer env
/// file and `applied` the migrations recorded as applied.
///
/// # Errors
/// Refuses unknown areas, areas not provisioned or with pending migrations,
/// a missing base area, active dependents on rollback, and wildcard lists.
pub(super) fn plan_switch(
    catalog: &Catalog,
    area_name: &str,
    target: &str,
    env: &BTreeMap<String, String>,
    configured: &BTreeSet<String>,
    applied: &BTreeSet<String>,
) -> Result<SwitchPlan, PlanError> {
    let area = catalog.area(area_name)?;
    let mut changes = BTreeMap::new();
    if target == "rust" {
        if !is_provisioned(area, configured) {
            return Err(PlanError::NotProvisioned(area.name.clone()));
        }
        let pending: Vec<String> = catalog
            .required_migrations(area)
            .into_iter()
            .filter(|m| !applied.contains(*m))
            .map(str::to_owned)
            .collect();
        if !pending.is_empty() {
            return Err(PlanError::PendingMigrations(area.name.clone(), pending));
        }
        if let Some(r) = &area.requires
            && !is_base_active(catalog, &r.area, &r.target, env)
        {
            return Err(PlanError::RequiresBase(area.name.clone(), r.area.clone()));
        }
        for (key, want) in &area.routing.rust {
            let have = env.get(key).map(String::as_str).unwrap_or("");
            if is_list_key(key) {
                let mut merged: Vec<&str> = items(have);
                if merged.contains(&"*") {
                    continue;
                }
                let before = merged.len();
                for item in items(want) {
                    if !merged.contains(&item) {
                        merged.push(item);
                    }
                }
                if merged.len() != before {
                    changes.insert(key.clone(), merged.join(","));
                }
            } else if have != want {
                changes.insert(key.clone(), want.clone());
            }
        }
    } else {
        let dependents = active_dependents(catalog, area, env);
        if !dependents.is_empty() {
            return Err(PlanError::HasActiveDependents(area.name.clone(), dependents));
        }
        let others: Vec<&Area> = catalog
            .areas
            .iter()
            .filter(|a| a.name != area.name && is_active(a, env))
            .collect();
        for (key, back) in &area.routing.directus {
            let have = env.get(key).map(String::as_str).unwrap_or("");
            if is_list_key(key) {
                // Remove only collections no other active area still routes.
                let kept: BTreeSet<&str> = others
                    .iter()
                    .filter_map(|a| a.routing.rust.get(key))
                    .flat_map(|v| items(v))
                    .collect();
                let current = items(have);
                if current.contains(&"*") {
                    return Err(PlanError::WildcardList(key.clone()));
                }
                let own: BTreeSet<&str> = area
                    .routing
                    .rust
                    .get(key)
                    .map(|v| items(v))
                    .unwrap_or_default()
                    .into_iter()
                    .collect();
                let next: Vec<&str> = current
                    .iter()
                    .copied()
                    .filter(|i| !own.contains(i) || kept.contains(i))
                    .collect();
                if next.len() != current.len() {
                    changes.insert(key.clone(), next.join(","));
                }
            } else if others.iter().any(|a| a.routing.rust.contains_key(key)) {
                // Another active area still needs this setting on rust.
            } else if have != back {
                changes.insert(key.clone(), back.clone());
            }
        }
    }
    let undo = if target == "rust" { "directus" } else { "rust" };
    Ok(SwitchPlan {
        changes,
        rollback: switch_command(&area.name, undo),
    })
}

fn is_base_active(
    catalog: &Catalog,
    base: &str,
    base_target: &str,
    env: &BTreeMap<String, String>,
) -> bool {
    catalog.area(base).is_ok_and(|a| {
        if base_target == "rust" {
            is_active(a, env)
        } else {
            !is_active(a, env)
        }
    })
}

/// Active areas that need `area` on rust, directly or through another area.
fn active_dependents(catalog: &Catalog, area: &Area, env: &BTreeMap<String, String>) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    let mut frontier = vec![area.name.clone()];
    while let Some(base) = frontier.pop() {
        for a in &catalog.areas {
            let needs = a.requires.as_ref().is_some_and(|r| r.area == base);
            if needs && !found.contains(&a.name) {
                if is_active(a, env) {
                    found.push(a.name.clone());
                }
                frontier.push(a.name.clone());
            }
        }
    }
    found.sort();
    found
}

/// Routing settings that put every routed area on the Rust data layer.
///
/// Used by the Directus cutover, where the release has no switches left and
/// every area must end on rust. Areas that switch through a database flag are
/// skipped (the caller flips them in SQL). Areas that already match are left
/// alone; base areas are applied before the areas that require them.
///
/// # Errors
/// Returns the first `PlanError` that remains after every area got a turn,
/// for example an area that is not provisioned.
pub(super) fn plan_all_rust(
    catalog: &Catalog,
    env: &BTreeMap<String, String>,
    configured: &BTreeSet<String>,
    applied: &BTreeSet<String>,
) -> Result<BTreeMap<String, String>, PlanError> {
    let mut working = env.clone();
    let mut all = BTreeMap::new();
    let mut pending: Vec<&Area> = catalog
        .areas
        .iter()
        .filter(|a| !a.is_database_flag() && !is_active(a, env))
        .collect();
    // Each pass resolves at least the areas whose base is done; a pass with no
    // progress means a real refusal, reported from the first stuck area.
    while !pending.is_empty() {
        let mut stuck = Vec::new();
        let mut first_error = None;
        for area in &pending {
            match plan_switch(catalog, &area.name, "rust", &working, configured, applied) {
                Ok(planned) => {
                    working.extend(planned.changes.clone());
                    all.extend(planned.changes);
                }
                Err(error) => {
                    first_error.get_or_insert(error);
                    stuck.push(*area);
                }
            }
        }
        if stuck.len() == pending.len() {
            return Err(first_error.unwrap_or_else(|| PlanError::UnknownArea(String::new())));
        }
        pending = stuck;
    }
    Ok(all)
}
