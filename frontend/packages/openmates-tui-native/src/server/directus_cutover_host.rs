//! Docker/Postgres implementation of the Directus cutover `Host`, plus the
//! pre-swap `prepare` that detects the cutover and snapshots the previous
//! version. Reuses `data_layer.rs` for logins, routing and probes.
//! Plan: docs/plans/directus-removal-release/plan.yml.
use super::directus_cutover::{
    self as cut, Digests, Facts, Host, LIST_TABLES_SQL, Report, Step, compose_has_service, digest_sql, schema_run_args, workload_probe_sql,
    Decision, decide, parse_digests, required_free_bytes, writer_services,
};
use super::*;
use std::collections::BTreeSet;
use std::os::unix::fs::PermissionsExt;
use std::time::Duration;

const FAIL_ENV: &str = "OPENMATES_CUTOVER_FAIL_AT";
const CMS: &str = "cms";
/// Succeeds when the data layer's own `/health` (a database check) answers 2xx, from inside the api container.
const DATA_HEALTH_SCRIPT: &str = "import urllib.request as u\nu.urlopen('http://data-layer:8073/health', timeout=5)\n";
/// Files `image_files` overwrites besides the compose file; copied before the swap and restored on rollback.
const RELEASE_FILES: [&str; 6] = [
    "backend/core/vault/config/vault.hcl",
    "backend/core/docker-compose.no-webapp.yml",
    "backend/core/monitoring/promtail/promtail-config.yaml",
    "backend/core/monitoring/prometheus/prometheus.yml",
    "backend/core/monitoring/prometheus/alert_rules.yml",
    "backend/core/monitoring/alertmanager/alertmanager.yml",
];
/// Compose, env and service list copied before the release files are replaced.
const SNAPSHOT_FILES: [&str; 3] = ["compose.yml", "env", "services.txt"];

/// A detected cutover, snapshotted and ready to run after the release files are in place.
pub(super) struct Cutover {
    dir: PathBuf,
    fail_at: Option<Step>,
}

/// Written once a cutover completed; later updates then skip the cutover.
pub(super) fn marker_path(c: &Configuration) -> PathBuf {
    c.install_path.join(".openmates/data-backend-rust.json")
}

fn compose_path(c: &Configuration) -> PathBuf {
    c.install_path.join(marker(&c.server_role, &c.install_mode))
}
fn lines_of(out: &[u8]) -> Vec<String> {
    String::from_utf8_lossy(out).lines().map(|l| l.trim().to_owned()).filter(|l| !l.is_empty()).collect()
}
fn running_services(c: &Configuration) -> Result<Vec<String>> {
    Ok(lines_of(&docker(c, ["ps", "--services", "--status", "running"].map(String::from))?))
}

/// Detect the cutover and snapshot the installed version. Call before the
/// release files replace the compose file.
///
/// # Errors
/// Refuses a rehearsal failure hook on a production profile without
/// `--rehearsal`; Docker and filesystem failures bubble up.
pub(super) fn prepare(c: &Configuration, flags: &Flags) -> Result<Option<Cutover>> {
    if c.server_role != "core" || c.install_mode != "image" {
        return Ok(None);
    }
    let fail_at = cut::fail_hook(std::env::var(FAIL_ENV).ok().as_deref(), &c.server_profile, boolean(flags, "rehearsal"))
        .map_err(|_| Error::Invalid("OPENMATES_CUTOVER_FAIL_AT is only allowed with --rehearsal on a non-production run, with a valid step name."))?;
    let previous = compose_path(c);
    let previous_text = if previous.try_exists()? { Some(String::from_utf8_lossy(&fs::read(&previous, 8 * 1024 * 1024)?).into_owned()) } else { None };
    let facts = Facts {
        rust_selected: data_backend::rust_mode(c)?,
        cutover_done: marker_path(c).try_exists()?,
        previous_compose_has_cms: previous_text.as_deref().is_some_and(|t| compose_has_service(t, CMS)),
        cms_running: previous_text.is_some() && running_services(c)?.iter().any(|s| s == CMS),
    };
    match decide(&facts) {
        Decision::Skip => return Ok(None),
        Decision::RefuseStopped => {
            return Err(Error::Invalid(
                "OPENMATES_DATA_BACKEND=rust is set but Directus is not running: start the server first so the cutover can check the data. Nothing was changed.",
            ));
        }
        Decision::Cutover => {}
    }
    let Some(previous_text) = previous_text else { return Ok(None) };
    let dir = c.install_path.join(".openmates/cutover").join(now().to_string());
    std::fs::create_dir_all(&dir)?;
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))?;
    fs::write(&dir.join(SNAPSHOT_FILES[0]), previous_text.as_bytes(), 0o600)?;
    fs::write(&dir.join(SNAPSHOT_FILES[1]), env(&c.install_path)?.as_bytes(), 0o600)?;
    fs::write(&dir.join(SNAPSHOT_FILES[2]), running_services(c)?.join("\n").as_bytes(), 0o600)?;
    for rel in RELEASE_FILES {
        let source = c.install_path.join(rel);
        if source.try_exists()? {
            let target = dir.join("files").join(rel);
            std::fs::create_dir_all(target.parent().ok_or(Error::Io)?)?;
            fs::write(&target, &fs::read(&source, 8 * 1024 * 1024)?, 0o600)?;
        }
    }
    let data_env = data_layer::data_env_path(c, &data_layer::parse_env(&env(&c.install_path)?));
    if data_env.try_exists()? {
        fs::write(&dir.join("data-layer.env"), &fs::private_read(&data_env, 4 * 1024 * 1024)?, 0o600)?;
    }
    Ok(Some(Cutover { dir, fail_at }))
}

impl Cutover {
    /// Path of the verified cutover dump, once the backup step ran.
    pub(super) fn backup_path(&self) -> Option<String> {
        std::fs::read_to_string(self.dir.join("backup-path.txt")).ok()
    }
    /// Run the cutover with the new release files already in place and the
    /// new images pulled. Never returns an error for a failed step: the
    /// `Report` says what happened and whether the previous version runs again.
    pub(super) fn run(&self, c: &Configuration) -> Report {
        let mut host = DockerHost { c, dir: self.dir.clone(), probes: BTreeSet::new(), failed_area: None, columns: None };
        cut::run(&mut host, self.fail_at)
    }
}

struct DockerHost<'a> {
    c: &'a Configuration,
    dir: PathBuf,
    probes: BTreeSet<String>,
    failed_area: Option<String>,
    /// Columns per table at `integrity-before`; later digests hash only these.
    columns: Option<BTreeMap<String, Vec<String>>>,
}

impl DockerHost<'_> {
    fn root(&self) -> Result<BTreeMap<String, String>> {
        Ok(data_layer::parse_env(&env(&self.c.install_path)?))
    }
    fn psql(&self, sql: &str) -> Result<String> {
        data_layer::psql(self.c, &self.root()?, sql, false)
    }
    fn database_url(&self) -> Result<String> {
        let root = self.root()?;
        let get = |k: &str| root.get(k).cloned().ok_or(Error::Invalid("The server .env lacks database credentials."));
        let enc = |v: String| v.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-._~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect::<String>();
        Ok(format!("postgres://{}:{}@cms-database:5432/{}", enc(get("DATABASE_USERNAME")?), enc(get("DATABASE_PASSWORD")?), enc(get("DATABASE_NAME")?)))
    }
    /// `openmates-schema <command>` through the data-layer image of the release.
    fn schema(&self, command: &str) -> Result<()> {
        let args = schema_run_args(&compose(self.c), command);
        let url = self.database_url()?;
        run_env(&args, &self.c.install_path, &[("OPENMATES_SCHEMA_DATABASE_URL", &url)]).map(|_| ())
    }
    fn release_services(&self) -> Result<Vec<String>> {
        Ok(lines_of(&docker(self.c, ["config", "--services"].map(String::from))?))
    }
    fn snapshot_services(&self) -> Result<Vec<String>> {
        Ok(lines_of(&fs::read(&self.dir.join(SNAPSHOT_FILES[2]), 1024 * 1024)?))
    }
    fn queue_lengths(&self) -> BTreeMap<String, u64> {
        // Best effort: queue lengths only feed the report; tasks stay queued either way.
        let mut lengths = BTreeMap::new();
        let Ok(root) = self.root() else { return lengths };
        let Some(password) = root.get("DRAGONFLY_PASSWORD") else { return lengths };
        let cli = |tail: &[&str]| {
            let mut args = compose(self.c);
            args.extend(["exec", "-T", "-e", "REDISCLI_AUTH", "cache", "redis-cli", "--no-auth-warning"].map(String::from));
            args.extend(tail.iter().map(|s| (*s).to_owned()));
            run_env(&args, &self.c.install_path, &[("REDISCLI_AUTH", password)])
        };
        if let Ok(keys) = cli(&["--scan", "--pattern", "celery*"]) {
            for key in lines_of(&keys) {
                if let Ok(n) = cli(&["LLEN", &key]) {
                    if let Some(n) = String::from_utf8_lossy(&n).trim().parse::<u64>().ok() {
                        lengths.insert(key, n);
                    }
                }
            }
        }
        lengths
    }
}

/// Run docker with secret values in the child's environment only (argv names the variable).
fn run_env(args: &[String], cwd: &Path, envs: &[(&str, &str)]) -> Result<Vec<u8>> {
    operation::check()?;
    let out = std::process::Command::new("docker")
        .args(args)
        .current_dir(cwd)
        .env("GIT_WORK_DIR", cwd)
        .envs(envs.iter().copied())
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .map_err(|_| Error::Invalid("Required system tool could not be started."))?;
    if out.status.success() { Ok(out.stdout) } else { Err(Error::Invalid("System operation failed. Inspect server status and logs.")) }
}
fn docker_run(args: &[String], cwd: &Path) -> Result<Zeroizing<Vec<u8>>> {
    run("docker", args, cwd, None)
}

impl Host for DockerHost<'_> {
    fn preflight(&mut self) -> Result<()> {
        self.psql("SELECT 1;")?;
        let size: u64 = self.psql("SELECT pg_database_size(current_database());")?.trim().parse().map_err(|_| Error::Protocol)?;
        if fs2::available_space(&self.c.install_path)? < required_free_bytes(size) {
            return Err(Error::Invalid("Not enough free disk for the cutover."));
        }
        self.schema("verify")
    }
    fn backup(&mut self) -> Result<()> {
        let root = self.root()?;
        let (user, db) = (root.get("DATABASE_USERNAME").map_or("directus", String::as_str), root.get("DATABASE_NAME").map_or("directus", String::as_str));
        let dir = self.c.install_path.join("backups").join(&self.c.server_role);
        fs::directory(&dir, true)?;
        let dump = dir.join(format!("cutover-{}.dump", now()));
        let mut args = compose(self.c);
        args.extend(["exec", "-T", "cms-database", "pg_dump", "-Fc", "-U", user, "--dbname", db].map(String::from));
        fs::publish(&dump, 0o600, |output| {
            operation::to_file("docker", &args, &self.c.install_path, output, Duration::from_secs(60 * 60))?;
            Ok(())
        })?;
        // pg_restore --list reads the whole archive TOC: it fails on a truncated or corrupt dump.
        let mut list = compose(self.c);
        list.extend(["exec", "-T", "cms-database", "pg_restore", "--list"].map(String::from));
        let out = std::process::Command::new("docker")
            .args(&list)
            .current_dir(&self.c.install_path)
            .stdin(std::fs::File::open(&dump)?)
            .stderr(std::process::Stdio::null())
            .output()?;
        fs::write(&self.dir.join("backup-path.txt"), dump.to_string_lossy().as_bytes(), 0o600)?;
        let toc = String::from_utf8_lossy(&out.stdout);
        if !out.status.success() || !toc.contains("TABLE DATA") {
            return Err(Error::Invalid("The cutover backup could not be verified."));
        }
        Ok(())
    }
    fn snapshot_complete(&mut self) -> Result<()> {
        for name in SNAPSHOT_FILES {
            if !self.dir.join(name).try_exists()? {
                return Err(Error::Invalid("The rollback snapshot is incomplete."));
            }
        }
        Ok(())
    }
    fn pause(&mut self) -> Result<BTreeMap<String, u64>> {
        let release: BTreeSet<String> = self.release_services()?.into_iter().collect();
        let writers: Vec<String> = writer_services(&self.snapshot_services()?).into_iter().filter(|s| release.contains(s)).collect();
        let queues = self.queue_lengths();
        // Celery workers finish running tasks on SIGTERM (warm shutdown); 120 s grace per container.
        docker(self.c, ["stop", "-t", "120"].map(String::from).into_iter().chain(writers.iter().cloned()))?;
        let still: Vec<String> = running_services(self.c)?.into_iter().filter(|s| writers.contains(s)).collect();
        if !still.is_empty() {
            return Err(Error::Invalid("Writers are still running after the pause."));
        }
        Ok(queues)
    }
    fn digests(&mut self, only: Option<&[String]>) -> Result<Digests> {
        let names = match only {
            Some(names) => names.to_vec(),
            None => {
                // The first, full snapshot fixes the column set for the later ones.
                self.columns = Some(cut::parse_columns(&self.psql(cut::LIST_COLUMNS_SQL)?)?);
                lines_of(self.psql(LIST_TABLES_SQL)?.as_bytes())
            }
        };
        if names.is_empty() {
            return Ok(Digests::new());
        }
        parse_digests(&self.psql(&digest_sql(&names, self.columns.as_ref())?)?)
    }
    fn store_digests(&mut self, label: &str, digests: &Digests) -> Result<()> {
        fs::write(&self.dir.join(format!("digests-{label}.json")), &serde_json::to_vec_pretty(digests)?, 0o600)
    }
    fn migrate(&mut self) -> Result<()> {
        self.schema("migrate")
    }
    fn provision(&mut self) -> Result<()> {
        data_layer::cutover_provision_all(self.c)?;
        data_layer::cutover_route_all_rust(self.c)
    }
    fn start(&mut self) -> Result<()> {
        data_layer::start_data_layer(self.c)?;
        let writers = writer_services(&self.release_services()?);
        let mut up = vec!["up".to_owned(), "-d".into(), "--no-deps".into(), "--force-recreate".into()];
        up.extend(writers);
        docker(self.c, up)?;
        Ok(())
    }
    fn live_checks(&mut self) -> Result<()> {
        // Data layer: its /health runs a database check; api: health plus the existing provider-free runtime probes.
        if !data_layer::wait_for(self.c, data_layer::REACH_SCRIPT, 120)? || !data_layer::wait_for(self.c, DATA_HEALTH_SCRIPT, 120)? {
            self.failed_area = Some("data-layer".into());
            return Err(Error::Invalid("The data layer is not healthy."));
        }
        if !data_layer::wait_for(self.c, data_layer::HEALTH_SCRIPT, 180)? {
            self.failed_area = Some("api".into());
            return Err(Error::Invalid("The api is not healthy."));
        }
        update::verify_runtime(self.c)?;
        // One read (and, for writer groups, one zero-row write) per workload login, as that login,
        // in a rolled-back transaction: proves grants and tables per area without touching user rows.
        for area in &data_layer_plan::catalog()?.areas {
            let tables: Vec<String> = area.routing.rust.iter().filter(|(k, _)| k.ends_with("WRITE_COLLECTIONS")).flat_map(|(_, v)| v.split(',').map(|t| t.trim().to_owned()).filter(|t| !t.is_empty())).collect();
            for w in &area.workloads {
                let verdict = workload_probe_sql(&w.login, &w.group, &tables).and_then(|sql| self.psql(&sql));
                if !verdict.is_ok_and(|out| out.lines().any(|l| l.trim() == "probe-ok")) {
                    self.failed_area = Some(area.name.clone());
                    return Err(Error::Invalid("A data-layer area live check failed."));
                }
            }
        }
        Ok(())
    }
    fn failed_area(&self) -> Option<String> {
        self.failed_area.clone()
    }
    fn probe_tables(&self) -> BTreeSet<String> {
        self.probes.clone()
    }
    fn stop_cms(&mut self) -> Result<()> {
        let args = ["stop".to_owned(), CMS.to_owned()];
        docker_run(&args, &self.c.install_path)?;
        let running = lines_of(&docker_run(&["ps".into(), "--filter".into(), format!("name=^{CMS}$"), "--format".into(), "{{.Names}}".into()], &self.c.install_path)?);
        if running.is_empty() { Ok(()) } else { Err(Error::Invalid("The Directus container is still running.")) }
    }
    fn stop_new(&mut self) -> Result<()> {
        let mut services = writer_services(&self.release_services()?);
        services.push("data-layer".into());
        docker(self.c, std::iter::once("stop".to_owned()).chain(services))?;
        Ok(())
    }
    fn restore_inputs(&mut self) -> Result<()> {
        fs::write(&compose_path(self.c), &fs::read(&self.dir.join(SNAPSHOT_FILES[0]), 8 * 1024 * 1024)?, 0o600)?;
        // The previous version runs Directus again: the switch goes back to
        // `directus` so restarts keep it; a retry needs the operator to set `rust` again.
        let saved = fs::private_read(&self.dir.join(SNAPSHOT_FILES[1]), 4 * 1024 * 1024)?;
        let mut text = String::from_utf8(saved).map_err(|_| Error::Invalid("Saved environment is not UTF-8."))?;
        data_backend::set(&mut text, data_backend::DIRECTUS);
        fs::write(&self.c.install_path.join(".env"), text.as_bytes(), 0o600)?;
        zeroize::Zeroize::zeroize(&mut text);
        for rel in RELEASE_FILES {
            let saved = self.dir.join("files").join(rel);
            if saved.try_exists()? {
                fs::public_write(&self.c.install_path.join(rel), &fs::read(&saved, 8 * 1024 * 1024)?)?;
            }
        }
        let saved = self.dir.join("data-layer.env");
        if saved.try_exists()? {
            let target = data_layer::data_env_path(self.c, &data_layer::parse_env(&env(&self.c.install_path)?));
            fs::write(&target, &fs::private_read(&saved, 4 * 1024 * 1024)?, 0o600)?;
        }
        Ok(())
    }
    fn start_previous(&mut self) -> Result<()> {
        let services = self.snapshot_services()?;
        docker(self.c, ["up".to_owned(), "-d".into()].into_iter().chain(services))?;
        // Writes through Rust do not purge Directus's GET cache: start from empty.
        if !data_layer::wait_for(self.c, data_layer::CLEAR_CACHE_SCRIPT, 180)? || !data_layer::wait_for(self.c, data_layer::HEALTH_SCRIPT, 180)? {
            return Err(Error::Invalid("The previous version did not become healthy."));
        }
        update::verify_runtime(self.c).map(|_| ())
    }
}
