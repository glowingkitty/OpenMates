//! `openmates server data-layer status|provision|switch`: turns proven Rust
//! data-layer areas on or off for a self-hosted core server, one area at a
//! time. CLI adapter around the pure planning in `data_layer_plan.rs`; mirrors
//! the dev-host script `scripts/data_layer_dev.py`. Credentials live only in the
//! data layer env file (mode 600); tokens the API reads are also written to the
//! server `.env`. Secret values are never printed.
use super::data_layer_plan::{self as plan, Area, Catalog};
use super::*;
use std::collections::BTreeSet;

const PROFILE: &str = "rust-data-layer";
const SERVICE_URL: &str = "http://data-layer:8073/";
const DB_HOST: &str = "cms-database:5432";
const ENV_FILE_KEY: &str = "OPENMATES_DATA_ENV_FILE";
const WINDOW_SECONDS: u64 = 60;
/// Succeeds when the data layer answers HTTP at all (any status), from inside the api container.
pub(super) const REACH_SCRIPT: &str = "import urllib.request as u, urllib.error as e\ntry:\n    u.urlopen('http://data-layer:8073/', timeout=5)\nexcept e.HTTPError:\n    pass\n";
pub(super) const HEALTH_SCRIPT: &str = "import urllib.request as u\nu.urlopen('http://127.0.0.1:8000/v1/health', timeout=5)\n";
/// Directus caches GETs; writes through Rust do not purge it, so a rollback must start empty.
pub(super) const CLEAR_CACHE_SCRIPT: &str = "import asyncio, httpx\nfrom backend.core.api.app.services.directus.directus import DirectusService\nasync def main():\n    s = DirectusService()\n    t = await s.ensure_auth_token(admin_required=True)\n    async with httpx.AsyncClient(trust_env=False) as c:\n        r = await c.post(f\"{s.base_url}/utils/cache/clear\", headers={\"Authorization\": f\"Bearer {t}\"})\n    r.raise_for_status()\nasyncio.run(main())\n";

pub(super) fn parse_env(content: &str) -> BTreeMap<String, String> {
    content
        .lines()
        .filter_map(|l| l.split_once('='))
        .map(|(k, v)| {
            (
                k.trim().to_owned(),
                v.trim().trim_matches('"').trim_matches('\'').to_owned(),
            )
        })
        .collect()
}
fn refuse(error: impl std::fmt::Display, message: &'static str) -> Error {
    eprintln!("{error}");
    Error::Invalid(message)
}
fn compose_dl(c: &Configuration) -> Vec<String> {
    let mut args = compose(c);
    args.extend(["--profile".into(), PROFILE.into()]);
    args
}
pub(super) fn dl(c: &Configuration, suffix: &[&str]) -> Result<Zeroizing<Vec<u8>>> {
    let mut args = compose_dl(c);
    args.extend(suffix.iter().map(|s| (*s).to_owned()));
    run("docker", &args, &c.install_path, None)
}
pub(super) fn data_env_path(c: &Configuration, root: &BTreeMap<String, String>) -> PathBuf {
    root.get(ENV_FILE_KEY)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| c.install_path.join(".data-layer.env"))
}
fn read_private(path: &Path) -> Result<Zeroizing<String>> {
    if !path.try_exists()? {
        return Ok(Zeroizing::new(String::new()));
    }
    let bytes = Zeroizing::new(fs::private_read(path, 4 * 1024 * 1024)?);
    Ok(Zeroizing::new(
        String::from_utf8(bytes.to_vec()).map_err(|_| Error::Invalid("Env files must be UTF-8."))?,
    ))
}
pub(super) fn ledger_path(data_env: &Path) -> PathBuf {
    data_env.with_file_name("data-layer-migrations.json")
}
pub(super) fn read_ledger(path: &Path) -> Result<BTreeMap<String, String>> {
    if !path.try_exists()? {
        return Ok(BTreeMap::new());
    }
    Ok(serde_json::from_slice(&fs::read(path, 1024 * 1024)?)?)
}
fn load(c: &Configuration, area_flags: &Flags) -> Result<(Catalog, Option<String>)> {
    if c.server_role != "core" {
        return Err(Error::Invalid("data-layer requires a core installation."));
    }
    Ok((
        plan::catalog()?,
        text(area_flags, "area").map(str::to_owned),
    ))
}
fn running(c: &Configuration) -> Result<bool> {
    let out = dl(c, &["ps", "--status", "running", "--services"])?;
    Ok(String::from_utf8_lossy(&out)
        .lines()
        .any(|l| l.trim() == "data-layer"))
}

/// Entry point for the `data-layer` subcommands.
///
/// # Errors
/// Refusals and failed live checks print their reason on stderr and return
/// `Error::Invalid`; Docker failures bubble up unchanged.
pub(super) fn execute(action: &str, c: &Configuration, flags: &Flags) -> Result<Value> {
    let (catalog, area) = load(c, flags)?;
    match action {
        "data-layer status" => status(c, &catalog),
        "data-layer provision" | "data-layer switch" => {
            let name = area.ok_or(Error::Invalid("Provide --area <name>."))?;
            if !boolean(flags, "yes") {
                apps::confirm(
                    &format!("Run `{action}` for area '{name}' on this server?"),
                    "Non-interactive data-layer changes require --yes; nothing was changed.",
                    flags,
                )?;
            }
            if action == "data-layer provision" {
                provision(c, &catalog, &name)
            } else {
                let to = text(flags, "to")
                    .filter(|t| matches!(*t, "rust" | "directus"))
                    .ok_or(Error::Invalid("Provide --to rust or --to directus."))?;
                switch(c, &catalog, &name, to, boolean(flags, "rollback-on-failure"))
            }
        }
        _ => Err(Error::Invalid("Unknown data-layer action.")),
    }
}

fn status(c: &Configuration, catalog: &Catalog) -> Result<Value> {
    let root = parse_env(&env(&c.install_path)?);
    let data_env = data_env_path(c, &root);
    let configured = configured_keys(&data_env)?;
    let ledger = read_ledger(&ledger_path(&data_env))?;
    let applied: BTreeSet<String> = ledger.keys().cloned().collect();
    let done = catalog.migrations.iter().filter(|m| applied.contains(*m)).count();
    let areas: Vec<Value> = catalog
        .areas
        .iter()
        .map(|a| {
            let missing = catalog
                .required_migrations(a)
                .iter()
                .filter(|m| !applied.contains(**m))
                .count();
            json!({
                "name": a.name,
                "backend": if plan::is_active(a, &root) { "rust" } else { "directus" },
                "provisioned": plan::is_provisioned(a, &configured),
                "migrationsReady": missing == 0,
            })
        })
        .collect();
    Ok(json!({
        "command": "data-layer status",
        "containerRunning": running(c)?,
        "migrations": {"applied": done, "total": catalog.migrations.len()},
        "areas": areas,
    }))
}
pub(super) fn configured_keys(data_env: &Path) -> Result<BTreeSet<String>> {
    Ok(parse_env(&read_private(data_env)?)
        .into_iter()
        .filter(|(_, v)| !v.is_empty())
        .map(|(k, _)| k)
        .collect())
}

fn ident(value: &str) -> Result<&str> {
    if !value.is_empty()
        && value
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
    {
        Ok(value)
    } else {
        Err(Error::Invalid("Invalid database role name in the catalog."))
    }
}
pub(super) fn psql(c: &Configuration, root: &BTreeMap<String, String>, sql: &str, single: bool) -> Result<String> {
    let user = root.get("DATABASE_USERNAME").map_or("directus", String::as_str);
    let db = root.get("DATABASE_NAME").map_or("directus", String::as_str);
    let mut args = compose_dl(c);
    args.extend(
        ["exec", "-T", "cms-database", "psql", "-X", "-At", "-v", "ON_ERROR_STOP=1"]
            .map(str::to_owned),
    );
    if single {
        args.push("--single-transaction".into());
    }
    args.extend(["-U", user, "--dbname", db, "-f", "-"].map(str::to_owned));
    let out = run("docker", &args, &c.install_path, Some(sql.as_bytes()))?;
    Ok(String::from_utf8_lossy(&out).into_owned())
}
fn hex_digest(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

/// Copy the migration files out of the data-layer image (works for images without a shell).
fn image_migrations(c: &Configuration, dir: &str) -> Result<Vec<(String, Vec<u8>)>> {
    // Same rule as install and update: locally built images are used as they are.
    if std::env::var("OPENMATES_SKIP_IMAGE_PULL").as_deref() != Ok("1") {
        dl(c, &["pull", "data-layer"])?;
    }
    let config = dl(c, &["config", "--format", "json"])?;
    let parsed: Value = serde_json::from_slice(&config)?;
    let image = parsed["services"]["data-layer"]["image"]
        .as_str()
        .ok_or(Error::Invalid("The compose file has no data-layer service."))?
        .to_owned();
    let id = String::from_utf8_lossy(&run("docker", &["create".into(), image], &c.install_path, None)?)
        .trim()
        .to_owned();
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Error::Protocol);
    }
    // A private scratch folder inside the install (no tempfile crate in release builds).
    let scratch = c.install_path.join(".openmates").join(format!("data-layer-migrations-{}", std::process::id()));
    if scratch.exists() {
        std::fs::remove_dir_all(&scratch)?;
    }
    std::fs::create_dir_all(&scratch)?;
    let target = scratch.join("m");
    let copied = run(
        "docker",
        &["cp".into(), format!("{id}:{dir}"), target.to_string_lossy().into_owned()],
        &c.install_path,
        None,
    );
    // Always remove the throwaway container, then report the copy result.
    let removed = run("docker", &["rm".into(), id], &c.install_path, None);
    copied?;
    removed?;
    let mut files = Vec::new();
    for entry in std::fs::read_dir(&target)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.ends_with(".sql") {
            files.push((name, std::fs::read(entry.path())?));
        }
    }
    files.sort();
    std::fs::remove_dir_all(&scratch)?;
    Ok(files)
}

fn apply_migrations(
    c: &Configuration,
    catalog: &Catalog,
    root: &BTreeMap<String, String>,
    ledger_file: &Path,
) -> Result<Vec<String>> {
    let mut ledger = read_ledger(ledger_file)?;
    if catalog.migrations.iter().all(|m| ledger.contains_key(m)) {
        return Ok(Vec::new());
    }
    let files = image_migrations(c, &catalog.migrations_path)?;
    let mut applied = Vec::new();
    for (name, body) in files {
        let digest = hex_digest(&body);
        if let Some(seen) = ledger.get(&name) {
            if *seen != digest {
                return Err(Error::Invalid(
                    "An applied migration changed; add a new migration instead.",
                ));
            }
            continue;
        }
        let sql = String::from_utf8(body).map_err(|_| Error::Invalid("Migrations must be UTF-8."))?;
        psql(c, root, &sql, true)?;
        ledger.insert(name.clone(), digest);
        fs::write(ledger_file, serde_json::to_string_pretty(&ledger)?.as_bytes(), 0o600)?;
        applied.push(name);
    }
    Ok(applied)
}

fn existing_password(url: &str, login: &str, db: &str) -> Option<String> {
    let rest = url.strip_prefix(&format!("postgres://{login}:"))?;
    let password = rest.strip_suffix(&format!("@{DB_HOST}/{db}"))?;
    (password.len() == 64 && password.bytes().all(|b| b.is_ascii_hexdigit())).then(|| password.to_owned())
}

fn provision(c: &Configuration, catalog: &Catalog, name: &str) -> Result<Value> {
    provision_with(c, catalog, name, true, true)
}

/// Provision one area. `migrate` applies the image's numbered SQL migrations
/// (the Directus cutover leaves that to `openmates-schema migrate`); `start`
/// recreates the data-layer container (the cutover starts it once, last).
fn provision_with(c: &Configuration, catalog: &Catalog, name: &str, migrate: bool, start: bool) -> Result<Value> {
    let area = catalog.area(name).map_err(|e| refuse(e, "Unknown data-layer area."))?;
    let _critical = operation::critical()?;
    let mut root_text = env(&c.install_path)?;
    let root = parse_env(&root_text);
    let db = root.get("DATABASE_NAME").map_or("directus", String::as_str);
    if !db.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
        return Err(Error::Invalid("DATABASE_NAME is invalid in the server .env."));
    }
    let data_path = data_env_path(c, &root);
    if let Some(parent) = data_path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let ledger_file = ledger_path(&data_path);
    // The api reads tokens and the URL from .env. Compose reads the data-layer
    // env file from OPENMATES_DATA_ENV_FILE or `<install>/.data-layer.env`; enable
    // the profile for later `up` runs by merging it into COMPOSE_PROFILES.
    let mut profiles: Vec<&str> = root.get("COMPOSE_PROFILES").map_or("", String::as_str)
        .split(',').filter(|p| !p.is_empty()).collect();
    if !profiles.contains(&PROFILE) && !profiles.contains(&"*") {
        profiles.push(PROFILE);
    }
    env_set(&mut root_text, "COMPOSE_PROFILES", &profiles.join(","));
    fs::write(&c.install_path.join(".env"), root_text.as_bytes(), 0o600)?;
    let applied = if migrate { apply_migrations(c, catalog, &root, &ledger_file)? } else { Vec::new() };
    let mut data_text = read_private(&data_path)?;
    let data = parse_env(&data_text);
    for w in &area.workloads {
        let (login, group) = (ident(&w.login)?, ident(&w.group)?);
        let password = data
            .get(&w.url_env)
            .and_then(|u| existing_password(u, login, db))
            .unwrap_or_else(|| random_hex(32));
        psql(
            c,
            &root,
            &format!(
                "DO $do$ BEGIN\n  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{login}') THEN\n    CREATE ROLE {login} LOGIN INHERIT;\n  END IF;\nEND $do$;\nALTER ROLE {login} WITH LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '{password}';\nGRANT {group} TO {login};\n"
            ),
            false,
        )?;
        env_set(&mut data_text, &w.url_env, &format!("postgres://{login}:{password}@{DB_HOST}/{db}"));
        if let Some(token_env) = &w.token_env {
            let token = data
                .get(token_env)
                .filter(|t| t.len() == 64 && t.bytes().all(|b| b.is_ascii_hexdigit()))
                .cloned()
                .unwrap_or_else(random_hex_token);
            env_set(&mut data_text, token_env, &token);
            let mut root_now = env(&c.install_path)?;
            env_set(&mut root_now, token_env, &token);
            fs::write(&c.install_path.join(".env"), root_now.as_bytes(), 0o600)?;
        }
    }
    fs::write(&data_path, data_text.as_bytes(), 0o600)?;
    let mut root_now = env(&c.install_path)?;
    env_set(&mut root_now, "OPENMATES_DATA_URL", SERVICE_URL);
    fs::write(&c.install_path.join(".env"), root_now.as_bytes(), 0o600)?;
    if start {
        start_data_layer(c)?;
    }
    Ok(json!({
        "command": "data-layer provision", "status": "success", "area": area.name,
        "migrationsAppliedNow": applied, "workloads": area.workloads.len(),
        "credentialsFile": data_path, "next": plan::switch_command(&area.name, "rust"),
    }))
}
/// Recreate the data-layer container and wait until it answers.
pub(super) fn start_data_layer(c: &Configuration) -> Result<()> {
    dl(c, &["up", "-d", "--force-recreate", "data-layer"])?;
    if !wait_for(c, REACH_SCRIPT, 120)? {
        eprintln!("The data layer did not become reachable within 120 s. Check: openmates server logs --services data-layer");
        return Err(Error::Invalid("The data layer did not start."));
    }
    Ok(())
}
fn random_hex_token() -> String {
    random_hex(32)
}

pub(super) fn api_exec(c: &Configuration, script: &str) -> Result<()> {
    run(
        "docker",
        &[compose(c), vec!["exec".into(), "-T".into(), "api".into(), "python3".into(), "-c".into(), script.into()]].concat(),
        &c.install_path,
        None,
    )
    .map(|_| ())
}
pub(super) fn wait_for(c: &Configuration, script: &str, seconds: u64) -> Result<bool> {
    let end = std::time::Instant::now() + std::time::Duration::from_secs(seconds);
    loop {
        operation::check()?;
        if api_exec(c, script).is_ok() {
            return Ok(true);
        }
        if std::time::Instant::now() >= end {
            return Ok(false);
        }
        std::thread::sleep(std::time::Duration::from_secs(3));
    }
}
/// Running services built from the catalog's api images, plus the extra ones.
fn services_of(c: &Configuration, catalog: &Catalog) -> Result<Vec<String>> {
    let rule = &catalog.recreate_services;
    let out = dl(c, &["ps", "--format", "json"])?;
    let text = String::from_utf8_lossy(&out);
    let mut found = BTreeSet::new();
    for line in text.lines().filter(|l| !l.trim().is_empty()) {
        let v: Value = serde_json::from_str(line)?;
        let (service, image) = (v["Service"].as_str().unwrap_or(""), v["Image"].as_str().unwrap_or(""));
        if rule.image_names.iter().any(|n| image.contains(&format!("/{n}:")) || image.starts_with(&format!("{n}:"))) {
            found.insert(service.to_owned());
        }
    }
    if rule.required_services.iter().any(|r| !found.contains(r)) {
        return Err(Error::Invalid("The api service is not running; refusing a partial switch."));
    }
    found.extend(rule.also_restart.iter().cloned());
    Ok(found.into_iter().collect())
}

/// Write the changed keys to the server `.env` and recreate the listed services.
fn apply(c: &Configuration, changes: &BTreeMap<String, String>, services: &[String]) -> Result<()> {
    let _critical = operation::critical()?;
    let mut content = env(&c.install_path)?;
    for (key, value) in changes {
        env_set(&mut content, key, value);
    }
    fs::write(&c.install_path.join(".env"), content.as_bytes(), 0o600)?;
    let mut args = vec!["up", "-d", "--no-deps", "--force-recreate"];
    args.extend(services.iter().map(String::as_str));
    dl(c, &args)?;
    Ok(())
}

fn live_check(c: &Configuration, services: &[String], target: &str) -> Result<Value> {
    let reachable = wait_for(c, REACH_SCRIPT, 120)?;
    let healthy = wait_for(c, HEALTH_SCRIPT, 120)?;
    let mut cache_cleared = true;
    if target == "directus" {
        cache_cleared = api_exec(c, CLEAR_CACHE_SCRIPT).is_ok();
    }
    for _ in 0..WINDOW_SECONDS {
        operation::check()?;
        std::thread::sleep(std::time::Duration::from_secs(1));
    }
    let mut args = vec!["logs".to_owned(), "--no-color".into(), "--since".into(), format!("{WINDOW_SECONDS}s")];
    args.extend(services.iter().cloned());
    let logs = docker(c, args)?;
    let errors: Vec<String> = String::from_utf8_lossy(&logs)
        .lines()
        .filter(|l| l.contains("ERROR") && (l.contains("data-layer") || l.contains("8073")))
        .take(10)
        .map(|l| l.chars().take(240).collect())
        .collect();
    Ok(json!({
        "ok": reachable && healthy && errors.is_empty() && cache_cleared,
        "dataLayerReachable": reachable, "apiHealthy": healthy,
        "directusCacheCleared": cache_cleared, "errorLines": errors, "windowSeconds": WINDOW_SECONDS,
    }))
}

fn switch(c: &Configuration, catalog: &Catalog, name: &str, to: &str, rollback_on_failure: bool) -> Result<Value> {
    let root_text = env(&c.install_path)?;
    let root = parse_env(&root_text);
    let data_path = data_env_path(c, &root);
    let configured = configured_keys(&data_path)?;
    let applied: BTreeSet<String> = read_ledger(&ledger_path(&data_path))?.into_keys().collect();
    if catalog.area(name).is_ok_and(Area::is_database_flag) {
        return switch_database_flag(c, catalog, name, to, &root, &configured, &applied);
    }
    let planned = plan::plan_switch(catalog, name, to, &root, &configured, &applied)
        .map_err(|e| refuse(e, "Refused; nothing was changed."))?;
    if planned.changes.is_empty() {
        return Ok(json!({"command": "data-layer switch", "status": "unchanged", "area": name, "to": to}));
    }
    let services = services_of(c, catalog)?;
    let before: BTreeMap<String, String> = planned
        .changes
        .keys()
        .map(|k| (k.clone(), root.get(k).cloned().unwrap_or_default()))
        .collect();
    apply(c, &planned.changes, &services)?;
    let check = live_check(c, &services, to)?;
    let ok = check["ok"] == true;
    let changed: Vec<&String> = planned.changes.keys().collect();
    if ok {
        return Ok(json!({
            "command": "data-layer switch", "status": "success", "area": name, "to": to,
            "changedKeys": changed, "liveCheck": check, "rollback": planned.rollback,
        }));
    }
    eprintln!("Live check FAILED for '{name}' -> {to}: {check}");
    if rollback_on_failure {
        // Restore the exact previous values; an unset key becomes empty, which the services treat as unset.
        apply(c, &before, &services)?;
        eprintln!("Rolled back automatically (--rollback-on-failure).");
    } else {
        eprintln!("Roll back with: {}", planned.rollback);
    }
    Err(Error::Invalid("The data-layer live check failed; see the details above."))
}

/// Areas without routing settings (chat-sync-retention) switch through a database flag.
fn switch_database_flag(
    c: &Configuration,
    catalog: &Catalog,
    name: &str,
    to: &str,
    root: &BTreeMap<String, String>,
    configured: &BTreeSet<String>,
    applied: &BTreeSet<String>,
) -> Result<Value> {
    if to == "rust" {
        // Same refusals as a routing switch: provisioned and migrated first.
        plan::plan_switch(catalog, name, to, root, configured, applied)
            .map_err(|e| refuse(e, "Refused; nothing was changed."))?;
    }
    let flag = if to == "rust" { "true" } else { "false" };
    let result = psql(
        c,
        root,
        &format!("WITH switched AS (UPDATE public.openmates_chat_sync_retention SET use_rust = {flag} WHERE singleton RETURNING 1) SELECT count(*) FROM switched;"),
        false,
    )?;
    if result.trim() != "1" {
        return Err(Error::Invalid("The chat sync retention setting is unavailable."));
    }
    let undo = if to == "rust" { "directus" } else { "rust" };
    Ok(json!({"command": "data-layer switch", "status": "success", "area": name, "to": to,
        "liveCheck": {"ok": true, "skipped": "database flag"}, "rollback": plan::switch_command(name, undo)}))
}

/// Human text for the data-layer commands, or `None` for other actions.
pub fn human(action: &str, value: &Value) -> Option<String> {
    match action {
        "data-layer status" => {
            let mut lines = vec![format!(
                "Data layer: {}, migrations {} of {} applied",
                if value["containerRunning"] == true { "running" } else { "not running" },
                value["migrations"]["applied"], value["migrations"]["total"]
            )];
            for a in value["areas"].as_array()? {
                lines.push(format!(
                    "  {:<28} {:<8} {}{}",
                    a["name"].as_str()?,
                    a["backend"].as_str()?,
                    if a["provisioned"] == true { "provisioned" } else { "not provisioned" },
                    if a["migrationsReady"] == true { "" } else { ", migrations pending" },
                ));
            }
            Some(lines.join("\n"))
        }
        "data-layer provision" => Some(format!(
            "Provisioned '{}' ({} workloads, migrations applied now: {}).\nCredentials are stored in {} (not shown).\nNext: {}",
            value["area"].as_str()?, value["workloads"], value["migrationsAppliedNow"].as_array()?.len(),
            value["credentialsFile"].as_str()?, value["next"].as_str()?
        )),
        "data-layer switch" => Some(match value["status"].as_str()? {
            "unchanged" => format!("'{}' already routes to {}; nothing changed.", value["area"].as_str()?, value["to"].as_str()?),
            _ => format!(
                "Switched '{}' to {}; live check passed.\nRoll back with: {}",
                value["area"].as_str()?, value["to"].as_str()?, value["rollback"].as_str()?
            ),
        }),
        _ => None,
    }
}

/// Directus cutover: logins and tokens for every area, without migrations and
/// without starting the container (the cutover applies migrations through
/// `openmates-schema migrate` and starts the data layer afterwards).
pub(super) fn cutover_provision_all(c: &Configuration) -> Result<()> {
    let catalog = plan::catalog()?;
    for area in &catalog.areas {
        provision_with(c, &catalog, &area.name, false, false)?;
    }
    Ok(())
}

/// Directus cutover: route every area to Rust. The release has no switches,
/// so settings that still exist in the env are forced to the Rust values; the
/// database-flag areas are flipped in SQL. Services are recreated by the caller.
pub(super) fn cutover_route_all_rust(c: &Configuration) -> Result<()> {
    let catalog = plan::catalog()?;
    let _critical = operation::critical()?;
    let root_text = env(&c.install_path)?;
    let root = parse_env(&root_text);
    let configured = configured_keys(&data_env_path(c, &root))?;
    // The cutover applied the whole schema, so every catalog migration counts as applied.
    let applied: BTreeSet<String> = catalog.migrations.iter().cloned().collect();
    let changes = plan::plan_all_rust(&catalog, &root, &configured, &applied)
        .map_err(|e| refuse(e, "A data-layer area could not be routed to Rust."))?;
    let mut content = root_text;
    for (key, value) in &changes {
        env_set(&mut content, key, value);
    }
    fs::write(&c.install_path.join(".env"), content.as_bytes(), 0o600)?;
    for area in catalog.areas.iter().filter(|a| a.is_database_flag()) {
        let done = psql(
            c,
            &root,
            "WITH switched AS (UPDATE public.openmates_chat_sync_retention SET use_rust = true WHERE singleton RETURNING 1) SELECT count(*) FROM switched;",
            false,
        )?;
        if done.trim() != "1" {
            eprintln!("Area '{}' has no database flag row.", area.name);
            return Err(Error::Invalid("The chat sync retention setting is unavailable."));
        }
    }
    Ok(())
}

