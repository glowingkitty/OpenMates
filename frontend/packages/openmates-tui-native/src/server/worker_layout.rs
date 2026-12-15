//! Select self-host worker capacity from Docker memory and retain the selection
//! for lifecycle commands. The server-management contract owns the modes.

use super::{Configuration, Error, Flags, Result, env, env_get, fs, marker, run_timeout, text};
use std::time::Duration;

const STANDARD_MEMORY_BYTES: u64 = 16_000_000_000;
const STATE: &str = ".openmates/core-worker-mode";
const LITE: &[&str] = &["lite-interactive-worker", "lite-background-worker"];
pub(super) const OPTIONAL_MONITORING: &[&str] = &[
    "openobserve",
    "promtail",
    "prometheus",
    "cadvisor",
    "node-exporter",
    "alertmanager",
];

const GROUPS: &[(&str, &str, &[&str])] = &[
    (
        "OPENMATES_INTERACTIVE_WORKERS",
        "interactive-worker",
        &["app-ai-worker", "app-ai-routing-worker"],
    ),
    (
        "OPENMATES_BACKGROUND_WORKERS",
        "background-worker",
        &[
            "task-worker",
            "user-init-worker",
            "core-worker",
            "reminder-worker",
            "app-social-media-worker",
        ],
    ),
    (
        "OPENMATES_USER_WORKERS",
        "user-work-worker",
        &["user-tasks-worker", "workflow-worker"],
    ),
    (
        "OPENMATES_HEAVY_WORKERS",
        "heavy-worker",
        &[
            "app-images-worker",
            "app-music-worker",
            "app-videos-worker",
            "app-pdf-worker",
            "app-docs-worker",
            "app-code-worker",
        ],
    ),
];

/// Grouped services use Compose-generated names and can have replicas.
pub(super) fn grouped_service(service: &str) -> bool {
    LITE.contains(&service) || GROUPS.iter().any(|(_, name, _)| *name == service)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Mode {
    Lite,
    Standard,
}

impl Mode {
    fn parse(value: &str) -> Result<Self> {
        match value {
            "lite" => Ok(Self::Lite),
            "standard" => Ok(Self::Standard),
            _ => Err(Error::Invalid(
                "Worker mode must be auto, lite, or standard.",
            )),
        }
    }

    fn value(self) -> &'static str {
        match self {
            Self::Lite => "lite",
            Self::Standard => "standard",
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::Lite => "Lite",
            Self::Standard => "Standard",
        }
    }
}

/// Worker services to select and the previously available alternatives.
pub(super) struct Layout {
    active: Vec<&'static str>,
    inactive: Vec<&'static str>,
    mode: Option<Mode>,
    explanation: Option<String>,
}

impl Layout {
    /// Identify the self-host footprint with the smaller worker and service budget.
    pub(super) fn is_lite(&self) -> bool {
        self.active.contains(&LITE[0])
    }

    /// Replace the default worker inventory while allowing explicit service operations.
    pub(super) fn select(&self, known: &mut Vec<&str>, defaults: &mut Vec<&str>) {
        defaults.retain(|name| !self.active.contains(name) && !self.inactive.contains(name));
        defaults.extend(self.active.iter().copied());
        known.extend(self.active.iter().chain(&self.inactive).copied());
    }

    /// Return all worker services required by the active layout.
    pub(super) fn active(&self) -> impl Iterator<Item = &'static str> + '_ {
        self.active.iter().copied()
    }

    /// Return the alternative services that can be retired in a full layout switch.
    pub(super) fn inactive(&self) -> impl Iterator<Item = &str> {
        self.inactive.iter().copied()
    }

    /// Identify the consumer that must stop during schema updates.
    pub(super) fn email_worker(&self) -> &'static str {
        ["lite-background-worker", "background-worker", "task-worker"]
            .into_iter()
            .find(|name| self.active.contains(name))
            .unwrap_or("task-worker")
    }

    /// Report and persist a mode only after the selected services started successfully.
    pub(super) fn record_start(&self, c: &Configuration) -> Result<()> {
        if let Some(mode) = self.mode {
            fs::write(&c.install_path.join(STATE), mode.value().as_bytes(), 0o600)?;
        }
        if let Some(message) = &self.explanation {
            eprintln!("{message}");
        }
        Ok(())
    }
}

fn build(default: Option<Mode>, official: bool, overrides: &[Option<bool>]) -> Layout {
    let mut active = Vec::new();
    let mut inactive = Vec::new();
    let use_lite =
        !official && default == Some(Mode::Lite) && overrides.iter().all(Option::is_none);
    if use_lite {
        active.extend_from_slice(LITE);
    } else {
        inactive.extend_from_slice(LITE);
    }
    for ((_, group, legacy), selection) in GROUPS.iter().zip(overrides) {
        if use_lite {
            inactive.push(group);
            inactive.extend_from_slice(legacy);
        } else if selection.unwrap_or(official || default.is_some()) {
            active.push(group);
            inactive.extend_from_slice(legacy);
        } else {
            active.extend_from_slice(legacy);
            inactive.push(group);
        }
    }
    Layout {
        active,
        inactive,
        mode: default,
        explanation: None,
    }
}

fn stored_mode(c: &Configuration) -> Result<Option<Mode>> {
    let path = c.install_path.join(STATE);
    if !path.try_exists()? {
        return Ok(None);
    }
    let content = fs::read(&path, 64)?;
    let value = std::str::from_utf8(&content).map_err(|_| Error::Protocol)?;
    Mode::parse(value.trim()).map(Some)
}

fn detected_mode(bytes: u64) -> Mode {
    if bytes >= STANDARD_MEMORY_BYTES {
        Mode::Standard
    } else {
        Mode::Lite
    }
}

fn resolve_start(c: &Configuration, override_mode: Option<&str>) -> Result<(Mode, String)> {
    if let Some(value) = override_mode.filter(|value| *value != "auto") {
        let mode = Mode::parse(value)?;
        return Ok((
            mode,
            format!("Worker mode {} selected by --worker-mode.", mode.name()),
        ));
    }
    let total = run_timeout(
        "docker",
        &["info".into(), "--format".into(), "{{.MemTotal}}".into()],
        &c.install_path,
        None,
        Duration::from_secs(10),
    )?;
    let bytes = std::str::from_utf8(&total)
        .map_err(|_| Error::Protocol)?
        .trim()
        .parse::<u64>()
        .map_err(|_| Error::Invalid("Docker did not report available memory."))?;
    let mode = detected_mode(bytes);
    Ok((
        mode,
        format!(
            "Worker mode {} selected because Docker has {:.1} GB of memory available.",
            mode.name(),
            bytes as f64 / 1e9
        ),
    ))
}

/// Check whether the installed Compose file defines grouped services.
pub(super) fn supported(c: &Configuration) -> Result<bool> {
    if c.server_role != "core" {
        return Ok(false);
    }
    let compose = c.install_path.join(marker(&c.server_role, &c.install_mode));
    if !compose.try_exists()? {
        return Ok(false);
    }
    let bytes = fs::read(&compose, 16 * 1024 * 1024)?;
    let document: serde_yaml::Value =
        serde_yaml::from_slice(&bytes).map_err(|_| Error::Invalid("Invalid Compose YAML."))?;
    Ok(document
        .get("services")
        .and_then(|services| services.get(LITE[0]))
        .is_some())
}

/// Resolve the layout only when the installed manifest declares grouped workers.
pub(super) fn resolve(c: &Configuration, flags: &Flags, starting: bool) -> Result<Option<Layout>> {
    let requested = text(flags, "worker-mode");
    if c.server_role != "core" {
        return if requested.is_some() {
            Err(Error::Invalid(
                "--worker-mode applies to core self-host installations.",
            ))
        } else {
            Ok(None)
        };
    }
    if !supported(c)? {
        return if requested.is_some() {
            Err(Error::Invalid(
                "Update the installation before selecting a worker mode.",
            ))
        } else {
            Ok(None)
        };
    }
    let values = env(&c.install_path)?;
    let overrides = GROUPS
        .iter()
        .map(|(key, _, _)| match env_get(&values, key) {
            None => Ok(None),
            Some("grouped") => Ok(Some(true)),
            Some("legacy") => Ok(Some(false)),
            Some(_) => Err(Error::Invalid(
                "Worker group switches must be grouped or legacy.",
            )),
        })
        .collect::<Result<Vec<_>>>()?;
    let official = c.deployment_mode == "official_cloud";
    let mixed = overrides.iter().any(Option::is_some);
    if requested.is_some() && (official || mixed) {
        return Err(Error::Invalid(
            "--worker-mode requires a self-host installation without group overrides.",
        ));
    }
    let saved = stored_mode(c)?;
    if official || mixed {
        // An update can replace a legacy Compose file without switching its
        // live workers. Apply the official defaults on the first full start.
        let grouped = starting || saved.is_some();
        let mut layout = build(None, official && grouped, &overrides);
        if starting {
            layout.mode = Some(Mode::Standard);
            layout.explanation = Some("Using the configured prefork worker groups.".into());
        }
        return Ok(Some(layout));
    }
    if !starting {
        return Ok(Some(build(saved, false, &overrides)));
    }
    let (mode, explanation) = resolve_start(c, requested)?;
    let mut layout = build(Some(mode), false, &overrides);
    layout.explanation = Some(explanation);
    Ok(Some(layout))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auto_selects_standard_at_sixteen_gb() {
        assert_eq!(detected_mode(15_999_999_999), Mode::Lite);
        assert_eq!(detected_mode(16_000_000_000), Mode::Standard);
    }

    #[test]
    fn self_host_profiles_replace_every_legacy_worker() {
        let lite = build(Some(Mode::Lite), false, &[None; 4]);
        assert_eq!(lite.active, LITE);
        assert_eq!(lite.email_worker(), "lite-background-worker");
        let standard = build(Some(Mode::Standard), false, &[None; 4]);
        assert_eq!(
            standard.active,
            [
                "interactive-worker",
                "background-worker",
                "user-work-worker",
                "heavy-worker"
            ]
        );
        assert_eq!(standard.email_worker(), "background-worker");
        assert!(standard.inactive.contains(&"app-ai-worker"));
    }

    #[test]
    fn mixed_layout_rolls_back_one_group() {
        let layout = build(None, true, &[None, None, Some(false), None]);
        assert_eq!(
            layout.active,
            [
                "interactive-worker",
                "background-worker",
                "user-tasks-worker",
                "workflow-worker",
                "heavy-worker"
            ]
        );
        assert_eq!(layout.email_worker(), "background-worker");
        assert!(layout.inactive.contains(&"user-work-worker"));
    }
}
