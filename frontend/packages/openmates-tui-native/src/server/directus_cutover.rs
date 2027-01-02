//! Pure core of the automatic Directus -> Rust data layer cutover that runs
//! inside `openmates server update`: step order, failure-to-rollback mapping,
//! integrity comparison, detection and the rehearsal failure hook. All I/O is
//! behind the `Host` trait (real docker host: `directus_cutover_host.rs`).
//! Plan: docs/plans/directus-removal-release/plan.yml.
use crate::error::Result;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

/// One step of the cutover, in execution order.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Step {
    /// Postgres reachable, free disk, schema as expected.
    Preflight,
    /// Fresh logical backup, verified with `pg_restore --list`.
    Backup,
    /// The rollback snapshot (compose, .env, version, services) is complete.
    Snapshot,
    /// Writers stopped gracefully; queue lengths recorded.
    Pause,
    /// Integrity snapshot A: every user table before any change.
    IntegrityBefore,
    /// `openmates-schema migrate` (add-only).
    Migrate,
    /// Integrity snapshot B must equal A for every pre-existing table.
    IntegrityMigrated,
    /// Workload logins/tokens, routing every area to rust.
    Provision,
    /// Data layer, api, workers and scheduler of the new release started.
    Start,
    /// Read and write checks per area group.
    LiveChecks,
    /// Integrity snapshot C after the checks.
    IntegrityFinal,
    /// Directus container stopped (not removed).
    StopCms,
}

/// Every step in the order the cutover runs them.
pub(super) const ORDER: [Step; 12] = [
    Step::Preflight,
    Step::Backup,
    Step::Snapshot,
    Step::Pause,
    Step::IntegrityBefore,
    Step::Migrate,
    Step::IntegrityMigrated,
    Step::Provision,
    Step::Start,
    Step::LiveChecks,
    Step::IntegrityFinal,
    Step::StopCms,
];

impl Step {
    /// Stable machine name used in the failure hook and failure codes.
    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Preflight => "preflight",
            Self::Backup => "backup",
            Self::Snapshot => "snapshot",
            Self::Pause => "pause",
            Self::IntegrityBefore => "integrity-before",
            Self::Migrate => "migrate",
            Self::IntegrityMigrated => "integrity-migrated",
            Self::Provision => "provision",
            Self::Start => "start",
            Self::LiveChecks => "live-checks",
            Self::IntegrityFinal => "integrity-final",
            Self::StopCms => "stop-cms",
        }
    }
    /// Failure code written to the update status; never carries error text.
    pub(super) fn failure_code(self) -> String {
        format!("cutover_{}_failed", self.name().replace('-', "_"))
    }
    /// True when the step may already have changed the running system, so the
    /// previous services must be started again. Earlier failures only need
    /// the compose/.env of the previous version back, because the release
    /// files were swapped before the preflight.
    pub(super) fn needs_restart_of_previous(self) -> bool {
        self >= Self::Pause
    }
    fn parse(name: &str) -> Option<Self> {
        ORDER.iter().copied().find(|s| s.name() == name)
    }
}

/// Facts that decide whether this update must move the server from Directus
/// to the Rust data layer.
#[derive(Clone, Copy, Debug, Default)]
pub(super) struct Facts {
    /// The operator set `OPENMATES_DATA_BACKEND=rust` in the install `.env`.
    pub rust_selected: bool,
    /// A completed cutover left its marker (`.openmates/data-backend-rust.json`).
    pub cutover_done: bool,
    /// The installed (previous) compose file defines a `cms` service.
    pub previous_compose_has_cms: bool,
    /// A `cms` container is running now.
    pub cms_running: bool,
}

/// What `prepare` must do for these facts.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Decision {
    /// Plain update: Directus mode (the default), a fresh Rust install, or a
    /// server already moved to Rust.
    Skip,
    /// Run the cutover after the release files are in place.
    Cutover,
    /// Directus data exists but Directus is not running, so the integrity
    /// snapshots and live checks cannot run: refuse before changing anything.
    RefuseStopped,
}

/// Decide the cutover. It runs only when the operator asked for Rust (off by
/// default), it has not completed before, and this server has Directus. A
/// retry after a rolled-back attempt qualifies again once the switch is set.
pub(super) fn decide(f: &Facts) -> Decision {
    if !f.rust_selected || f.cutover_done || !(f.previous_compose_has_cms || f.cms_running) {
        Decision::Skip
    } else if f.cms_running {
        Decision::Cutover
    } else {
        Decision::RefuseStopped
    }
}

/// True when the compose text defines `name` under its top-level `services:`.
pub(super) fn compose_has_service(compose: &str, name: &str) -> bool {
    let mut in_services = false;
    for line in compose.lines() {
        let trimmed = line.trim_end();
        if trimmed.is_empty() || trimmed.trim_start().starts_with('#') {
            continue;
        }
        if !trimmed.starts_with(' ') {
            in_services = trimmed == "services:";
            continue;
        }
        if in_services && trimmed.strip_prefix("  ") == Some(&format!("{name}:")) {
            return true;
        }
    }
    false
}

/// The services that write data and are paused during the cutover: the api,
/// the scheduler and every `*-worker`. Databases, cache and Vault stay up.
pub(super) fn writer_services(services: &[String]) -> Vec<String> {
    services
        .iter()
        .filter(|s| matches!(s.as_str(), "api" | "task-scheduler") || s.ends_with("-worker"))
        .cloned()
        .collect()
}

/// Why the rehearsal failure hook was refused.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum HookError {
    /// The step name is not one of `ORDER`.
    UnknownStep,
    /// The hook was set on a production profile without `--rehearsal`.
    ProductionWithoutRehearsal,
}

/// Resolve `OPENMATES_CUTOVER_FAIL_AT`. Inert (`Ok(None)`) when unset or
/// empty; refused on a production profile unless `--rehearsal` was passed, so
/// a stray variable can never break a real update.
///
/// # Errors
/// `HookError` for an unknown step name or a production profile without rehearsal.
pub(super) fn fail_hook(value: Option<&str>, profile: &str, rehearsal: bool) -> std::result::Result<Option<Step>, HookError> {
    let Some(name) = value.map(str::trim).filter(|v| !v.is_empty()) else {
        return Ok(None);
    };
    if profile == "production" && !rehearsal {
        return Err(HookError::ProductionWithoutRehearsal);
    }
    Step::parse(name).map(Some).ok_or(HookError::UnknownStep)
}

/// Row count and order-independent checksum of one table.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct TableDigest {
    /// Number of rows.
    pub rows: u64,
    /// Decimal sum of the first 64 bits of `md5(row::text)` over all rows.
    /// `row::text` renders text and bytea exactly, so encrypted fields count byte for byte.
    pub checksum: String,
}

/// Digests of the public user tables by table name.
pub(super) type Digests = BTreeMap<String, TableDigest>;

/// How strictly two snapshots must match.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Compare {
    /// Writers are stopped: rows and checksum must be identical.
    Exact,
    /// Traffic may have resumed: no table of the earlier snapshot may be gone
    /// or have fewer rows. Changes by users are not distinguishable here.
    NoLoss,
}

/// Tables of `before` that differ in `after`. Tables only in `after` (created
/// by migrations) are ignored; tables in `ignore` (rows written by probes) are skipped.
pub(super) fn mismatches(before: &Digests, after: &Digests, mode: Compare, ignore: &BTreeSet<String>) -> Vec<String> {
    before
        .iter()
        .filter(|(name, _)| !ignore.contains(*name))
        .filter(|(name, was)| match after.get(*name) {
            None => true,
            Some(now) => match mode {
                Compare::Exact => now != *was,
                Compare::NoLoss => now.rows < was.rows,
            },
        })
        .map(|(name, _)| name.clone())
        .collect()
}

/// Everything the cutover does to the machine; faked in tests.
pub(super) trait Host {
    /// Postgres reachable, free disk >= max(10 GB, 2x database), `openmates-schema verify`.
    fn preflight(&mut self) -> Result<()>;
    /// Fresh `pg_dump -Fc` verified with `pg_restore --list`.
    fn backup(&mut self) -> Result<()>;
    /// The rollback snapshot exists and is complete.
    fn snapshot_complete(&mut self) -> Result<()>;
    /// Stop writers gracefully and return the queue lengths for the report.
    fn pause(&mut self) -> Result<BTreeMap<String, u64>>;
    /// Digests of public tables; `only` limits it to those names.
    fn digests(&mut self, only: Option<&[String]>) -> Result<Digests>;
    /// Persist a digest snapshot (`a`, `b`, `c`) into the cutover directory.
    fn store_digests(&mut self, label: &str, digests: &Digests) -> Result<()>;
    /// `openmates-schema migrate` through the data-layer image.
    fn migrate(&mut self) -> Result<()>;
    /// Workload logins/tokens and routing every area to rust.
    fn provision(&mut self) -> Result<()>;
    /// Start data layer, api, workers and scheduler of the new release.
    fn start(&mut self) -> Result<()>;
    /// Read and write checks per area group; probes must not touch user tables.
    fn live_checks(&mut self) -> Result<()>;
    /// Tables written by probes and cleaned up exactly; skipped in snapshot C.
    fn probe_tables(&self) -> BTreeSet<String>;
    /// Code-owned area name that failed the last live check, for the receipt.
    fn failed_area(&self) -> Option<String> {
        None
    }
    /// Stop (not remove) the Directus container.
    fn stop_cms(&mut self) -> Result<()>;
    /// Stop the new release's writers and the data layer.
    fn stop_new(&mut self) -> Result<()>;
    /// Put the snapshotted compose/.env/version back.
    fn restore_inputs(&mut self) -> Result<()>;
    /// Start the previous services (cms included), clear the Directus cache, verify them healthy.
    fn start_previous(&mut self) -> Result<()>;
}

/// How the cutover ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Outcome {
    /// Every step passed and Directus is stopped.
    Complete,
    /// A step failed and the previous version runs again.
    RolledBack,
    /// A step failed and the previous version could not be restored.
    RollbackFailed,
}

/// Result of a cutover run; contains codes and counts only, never error text.
#[derive(Debug)]
pub(super) struct Report {
    /// Final state.
    pub outcome: Outcome,
    /// First step that failed.
    pub failed_step: Option<Step>,
    /// Steps that completed, in order.
    pub completed: Vec<Step>,
    /// Tables whose digests differed when an integrity step failed.
    pub mismatched_tables: Vec<String>,
    /// Queue lengths seen at the pause (tasks stay queued and run after restart).
    pub queues: BTreeMap<String, u64>,
    /// Number of tables compared.
    pub tables_checked: usize,
    /// Data-layer area whose live check failed (an identifier, never error text).
    pub failed_area: Option<String>,
}

impl Report {
    /// Receipt fragment for the update status JSON.
    pub(super) fn to_json(&self) -> Value {
        json!({
            "status": match self.outcome {
                Outcome::Complete => "complete",
                Outcome::RolledBack => "rolled_back",
                Outcome::RollbackFailed => "rollback_failed",
            },
            "failedStep": self.failed_step.map(Step::name),
            "failureCode": match (self.outcome, self.failed_step) {
                (Outcome::RollbackFailed, _) => Some("cutover_rollback_failed".to_owned()),
                (_, Some(step)) => Some(step.failure_code()),
                _ => None,
            },
            "completedSteps": self.completed.iter().map(|s| s.name()).collect::<Vec<_>>(),
            "failedArea": self.failed_area,
            "tablesChecked": self.tables_checked,
            "mismatchedTableCount": self.mismatched_tables.len(),
            "queuedTasksAtPause": self.queues.values().sum::<u64>(),
        })
    }
}

fn execute_step(host: &mut dyn Host, step: Step, st: &mut State) -> std::result::Result<(), ()> {
    let fail = |_| ();
    match step {
        Step::Preflight => host.preflight().map_err(fail),
        Step::Backup => host.backup().map_err(fail),
        Step::Snapshot => host.snapshot_complete().map_err(fail),
        Step::Pause => {
            st.queues = host.pause().map_err(fail)?;
            Ok(())
        }
        Step::IntegrityBefore => {
            st.a = host.digests(None).map_err(fail)?;
            host.store_digests("a", &st.a).map_err(fail)
        }
        Step::Migrate => host.migrate().map_err(fail),
        Step::IntegrityMigrated => {
            let names: Vec<String> = st.a.keys().cloned().collect();
            let b = host.digests(Some(&names)).map_err(fail)?;
            host.store_digests("b", &b).map_err(fail)?;
            st.compare(&b, Compare::Exact, &BTreeSet::new())
        }
        Step::Provision => host.provision().map_err(fail),
        Step::Start => host.start().map_err(fail),
        Step::LiveChecks => host.live_checks().map_err(fail),
        Step::IntegrityFinal => {
            let names: Vec<String> = st.a.keys().cloned().collect();
            let c = host.digests(Some(&names)).map_err(fail)?;
            host.store_digests("c", &c).map_err(fail)?;
            let ignore = host.probe_tables();
            st.compare(&c, Compare::NoLoss, &ignore)
        }
        Step::StopCms => host.stop_cms().map_err(fail),
    }
}

#[derive(Default)]
struct State {
    queues: BTreeMap<String, u64>,
    a: Digests,
    mismatched: Vec<String>,
}

impl State {
    fn compare(&mut self, after: &Digests, mode: Compare, ignore: &BTreeSet<String>) -> std::result::Result<(), ()> {
        self.mismatched = mismatches(&self.a, after, mode, ignore);
        if self.mismatched.is_empty() { Ok(()) } else { Err(()) }
    }
}

/// Run the cutover. `fail_at` forces a failure right after the named step
/// ran (rehearsal only; resolved by `fail_hook`). Any failure restores the
/// previous version: writers' services are restarted from the snapshot for
/// steps from `Pause` on, and the compose/.env are always put back.
pub(super) fn run(host: &mut dyn Host, fail_at: Option<Step>) -> Report {
    let mut st = State::default();
    let mut completed = Vec::new();
    for step in ORDER {
        let mut failed = execute_step(host, step, &mut st).is_err();
        if !failed && fail_at == Some(step) {
            failed = true;
        }
        if !failed {
            completed.push(step);
            continue;
        }
        let restored = rollback(host, step);
        return Report {
            outcome: if restored { Outcome::RolledBack } else { Outcome::RollbackFailed },
            failed_step: Some(step),
            completed,
            mismatched_tables: st.mismatched,
            queues: st.queues,
            tables_checked: st.a.len(),
            failed_area: host.failed_area().filter(|_| step == Step::LiveChecks),
        };
    }
    Report {
        outcome: Outcome::Complete,
        failed_step: None,
        completed,
        mismatched_tables: Vec::new(),
        queues: st.queues,
        tables_checked: st.a.len(),
        failed_area: None,
    }
}

/// Undo what the failed step and its predecessors changed. Data is never
/// touched: migrations only add objects the previous version ignores.
fn rollback(host: &mut dyn Host, failed: Step) -> bool {
    let restart = failed.needs_restart_of_previous();
    if restart {
        // Best effort: if stopping fails, starting the previous services below
        // still recreates them and the final health check decides the outcome.
        let _ = host.stop_new();
    }
    let restored = host.restore_inputs().is_ok();
    restored && (!restart || host.start_previous().is_ok())
}

/// Bytes that must be free before the cutover: max(10 GB, 2x the database).
pub(super) fn required_free_bytes(database_bytes: u64) -> u64 {
    const FLOOR: u64 = 10 * 1_000_000_000;
    FLOOR.max(database_bytes.saturating_mul(2))
}

/// SQL listing the public user tables (views, partitions and `openmates_schema.*` excluded).
pub(super) const LIST_TABLES_SQL: &str = "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1;";

/// SQL printing `table|col1,col2,...` (live columns in attnum order) per public
/// table. The cutover records it at `integrity-before` and digests only those
/// columns afterwards: migrations only add, and a new column would otherwise
/// change every row's text although no stored value changed.
pub(super) const LIST_COLUMNS_SQL: &str = "SELECT c.relname || '|' || string_agg(a.attname, ',' ORDER BY a.attnum) \
FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace \
WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped GROUP BY c.relname ORDER BY 1;";

/// Parse `LIST_COLUMNS_SQL` output into table → columns.
///
/// # Errors
/// `Error::Protocol` when a line is malformed.
pub(super) fn parse_columns(output: &str) -> Result<BTreeMap<String, Vec<String>>> {
    let mut map = BTreeMap::new();
    for line in output.lines().filter(|l| !l.trim().is_empty()) {
        let (table, cols) = line.trim().split_once('|').ok_or(crate::error::Error::Protocol)?;
        map.insert(table.to_owned(), cols.split(',').map(str::to_owned).collect());
    }
    Ok(map)
}

fn safe_ident(name: &str) -> bool {
    !name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

/// One query printing `name|rows|checksum` per table. With `columns`, a table's
/// rows are hashed over exactly those columns (the set recorded before the
/// migration, in the same order), so the checksum equals the whole-row one
/// before the migration and still compares every stored byte afterwards.
/// Names are validated because they are spliced into SQL.
///
/// # Errors
/// Refuses table or column names outside `[A-Za-z0-9_]`.
pub(super) fn digest_sql(tables: &[String], columns: Option<&BTreeMap<String, Vec<String>>>) -> Result<String> {
    let mut parts = Vec::new();
    for name in tables {
        if !safe_ident(name) {
            return Err(crate::error::Error::Invalid("A table name has unsupported characters."));
        }
        let row = match columns.and_then(|map| map.get(name)) {
            Some(cols) => {
                if !cols.iter().all(|c| safe_ident(c)) {
                    return Err(crate::error::Error::Invalid("A column name has unsupported characters."));
                }
                let list: Vec<String> = cols.iter().map(|c| format!("t.\"{c}\"")).collect();
                // ROW(a) of one column prints "(a)" like t::text does for a one-column table.
                format!("ROW({})::text", list.join(", "))
            }
            None => "t::text".to_owned(),
        };
        parts.push(format!(
            "SELECT '{name}', count(*), coalesce(sum(('x' || substr(md5({row}), 1, 16))::bit(64)::bigint::numeric), 0)::text FROM public.\"{name}\" t"
        ));
    }
    Ok(format!("{};", parts.join(" UNION ALL ")))
}

/// Parse the `name|rows|checksum` lines printed by `digest_sql`.
///
/// # Errors
/// `Error::Protocol` when a line is malformed.
pub(super) fn parse_digests(output: &str) -> Result<Digests> {
    let mut digests = Digests::new();
    for line in output.lines().filter(|l| !l.trim().is_empty()) {
        let mut parts = line.trim().splitn(3, '|');
        let (Some(name), Some(rows), Some(sum)) = (parts.next(), parts.next(), parts.next()) else {
            return Err(crate::error::Error::Protocol);
        };
        let rows = rows.parse::<u64>().map_err(|_| crate::error::Error::Protocol)?;
        digests.insert(name.to_owned(), TableDigest { rows, checksum: sum.to_owned() });
    }
    Ok(digests)
}

/// Argv for `openmates-schema <command>` through the data-layer image. The
/// database URL is passed by name only; the caller sets its value in the
/// child's environment so no password reaches the host process list.
pub(super) fn schema_run_args(compose_prefix: &[String], command: &str) -> Vec<String> {
    let mut args = compose_prefix.to_vec();
    args.extend(["--profile", "rust-data-layer", "run", "--rm", "--no-deps", "--entrypoint", "openmates-schema", "-e", "OPENMATES_SCHEMA_DATABASE_URL", "data-layer"].map(String::from));
    args.push(command.into());
    args
}

/// SQL probing one workload login inside a rolled-back transaction: the login
/// reads each table and, unless it is a read-only group, runs a zero-row
/// UPDATE on it. No row is ever written.
///
/// # Errors
/// Refuses identifiers outside `[a-z0-9_]`.
pub(super) fn workload_probe_sql(login: &str, group: &str, write_tables: &[String]) -> Result<String> {
    let ok = |v: &str| !v.is_empty() && v.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_');
    if !ok(login) || !ok(group) || write_tables.iter().any(|t| !ok(t)) {
        return Err(crate::error::Error::Invalid("A probe identifier has unsupported characters."));
    }
    let read_only = group.ends_with("_read");
    let mut sql = format!("BEGIN;\nSET LOCAL ROLE {login};\n");
    for table in write_tables {
        sql.push_str(&format!(
            "DO $p$ DECLARE c text; BEGIN SELECT column_name INTO STRICT c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = '{table}' ORDER BY ordinal_position LIMIT 1; EXECUTE format('SELECT 1 FROM public.%I LIMIT 1', '{table}');{write} END $p$;\n",
            write = if read_only { String::new() } else { format!(" EXECUTE format('UPDATE public.%I SET %I = %I WHERE false', '{table}', c, c);") },
        ));
    }
    sql.push_str("SELECT 'probe-ok';\nROLLBACK;\n");
    Ok(sql)
}
