//! Cutover core with a fake host: step order, failure -> rollback mapping,
//! integrity comparison, detection and the rehearsal failure hook guard.
use super::directus_cutover::*;
use crate::error::{Error, Result};
use std::collections::{BTreeMap, BTreeSet};

fn digest(rows: u64, sum: &str) -> TableDigest {
    TableDigest { rows, checksum: sum.into() }
}
fn users() -> Digests {
    Digests::from([("directus_users".into(), digest(3, "100")), ("chats".into(), digest(5, "200"))])
}

/// Records every call; fails the named call; returns scripted digests.
#[derive(Default)]
struct Fake {
    calls: Vec<String>,
    fail: Option<&'static str>,
    snapshots: Vec<Digests>,
    restore_fails: bool,
}
impl Fake {
    fn call(&mut self, name: &'static str) -> Result<()> {
        self.calls.push(name.into());
        if self.fail == Some(name) { Err(Error::Protocol) } else { Ok(()) }
    }
}
impl Host for Fake {
    fn preflight(&mut self) -> Result<()> { self.call("preflight") }
    fn backup(&mut self) -> Result<()> { self.call("backup") }
    fn snapshot_complete(&mut self) -> Result<()> { self.call("snapshot") }
    fn pause(&mut self) -> Result<BTreeMap<String, u64>> {
        self.call("pause")?;
        Ok(BTreeMap::from([("celery".into(), 4), ("celery-low".into(), 2)]))
    }
    fn digests(&mut self, _only: Option<&[String]>) -> Result<Digests> {
        self.calls.push("digests".into());
        Ok(if self.snapshots.is_empty() { users() } else { self.snapshots.remove(0) })
    }
    fn store_digests(&mut self, _label: &str, _d: &Digests) -> Result<()> { Ok(()) }
    fn migrate(&mut self) -> Result<()> { self.call("migrate") }
    fn provision(&mut self) -> Result<()> { self.call("provision") }
    fn start(&mut self) -> Result<()> { self.call("start") }
    fn live_checks(&mut self) -> Result<()> { self.call("live_checks") }
    fn probe_tables(&self) -> BTreeSet<String> { BTreeSet::new() }
    fn stop_cms(&mut self) -> Result<()> { self.call("stop_cms") }
    fn stop_new(&mut self) -> Result<()> { self.call("stop_new") }
    fn restore_inputs(&mut self) -> Result<()> {
        self.calls.push("restore_inputs".into());
        if self.restore_fails { Err(Error::Io) } else { Ok(()) }
    }
    fn start_previous(&mut self) -> Result<()> { self.call("start_previous") }
}

#[test]
fn steps_run_in_the_documented_order_and_stop_cms_comes_last() {
    let names: Vec<_> = ORDER.iter().map(|s| s.name()).collect();
    assert_eq!(names, ["preflight", "backup", "snapshot", "pause", "integrity-before", "migrate", "integrity-migrated", "provision", "start", "live-checks", "integrity-final", "stop-cms"]);
    let mut host = Fake::default();
    let report = run(&mut host, None);
    assert_eq!(report.outcome, Outcome::Complete);
    assert_eq!(report.completed.len(), ORDER.len());
    let named: Vec<_> = host.calls.iter().filter(|c| *c != "digests").cloned().collect();
    assert_eq!(named, ["preflight", "backup", "snapshot", "pause", "migrate", "provision", "start", "live_checks", "stop_cms"]);
    assert_eq!(report.queues.values().sum::<u64>(), 6);
    assert_eq!(report.to_json()["queuedTasksAtPause"], 6);
}

#[test]
fn failure_before_pause_only_restores_inputs() {
    for (step, call) in [(Step::Preflight, "preflight"), (Step::Backup, "backup"), (Step::Snapshot, "snapshot")] {
        let mut host = Fake { fail: Some(call), ..Fake::default() };
        let report = run(&mut host, None);
        assert_eq!(report.outcome, Outcome::RolledBack);
        assert_eq!(report.failed_step, Some(step));
        assert_eq!(host.calls.last().unwrap(), "restore_inputs");
        assert!(!host.calls.iter().any(|c| c == "start_previous" || c == "stop_new" || c == "pause"));
    }
}

#[test]
fn failure_from_pause_on_stops_new_restores_inputs_then_starts_previous() {
    for (step, call) in [(Step::Pause, "pause"), (Step::Migrate, "migrate"), (Step::Provision, "provision"), (Step::Start, "start"), (Step::LiveChecks, "live_checks"), (Step::StopCms, "stop_cms")] {
        let mut host = Fake { fail: Some(call), ..Fake::default() };
        let report = run(&mut host, None);
        assert_eq!(report.outcome, Outcome::RolledBack, "{call}");
        assert_eq!(report.failed_step, Some(step));
        let tail: Vec<_> = host.calls.iter().rev().take(3).rev().cloned().collect();
        assert_eq!(tail, ["stop_new", "restore_inputs", "start_previous"], "{call}");
        assert_eq!(report.to_json()["failureCode"], step.failure_code());
    }
}

#[test]
fn failed_restore_reports_rollback_failed_without_starting_previous() {
    let mut host = Fake { fail: Some("migrate"), restore_fails: true, ..Fake::default() };
    let report = run(&mut host, None);
    assert_eq!(report.outcome, Outcome::RollbackFailed);
    assert_eq!(report.to_json()["failureCode"], "cutover_rollback_failed");
    assert!(!host.calls.iter().any(|c| c == "start_previous"));
}

#[test]
fn changed_table_after_migration_rolls_back_and_names_the_table() {
    let mut changed = users();
    changed.insert("chats".into(), digest(5, "201"));
    let mut host = Fake { snapshots: vec![users(), changed], ..Fake::default() };
    let report = run(&mut host, None);
    assert_eq!(report.failed_step, Some(Step::IntegrityMigrated));
    assert_eq!(report.mismatched_tables, ["chats"]);
    assert_eq!(report.to_json()["mismatchedTableCount"], 1);
    assert!(host.calls.iter().any(|c| c == "start_previous"));
    assert!(!host.calls.iter().any(|c| c == "provision"));
}

#[test]
fn rehearsal_hook_fails_after_the_named_step_ran() {
    let mut host = Fake::default();
    let report = run(&mut host, Some(Step::Migrate));
    assert_eq!(report.failed_step, Some(Step::Migrate));
    assert_eq!(report.outcome, Outcome::RolledBack);
    assert!(host.calls.iter().any(|c| c == "migrate"));
    assert!(!host.calls.iter().any(|c| c == "provision"));
}

#[test]
fn exact_comparison_flags_changes_missing_tables_and_ignores_new_ones() {
    let before = users();
    let mut after = users();
    after.insert("openmates_new".into(), digest(1, "9"));
    assert!(mismatches(&before, &after, Compare::Exact, &BTreeSet::new()).is_empty());
    after.insert("directus_users".into(), digest(3, "101"));
    assert_eq!(mismatches(&before, &after, Compare::Exact, &BTreeSet::new()), ["directus_users"]);
    after.remove("chats");
    assert_eq!(mismatches(&before, &after, Compare::Exact, &BTreeSet::new()), ["chats", "directus_users"]);
    let ignore = BTreeSet::from(["directus_users".to_owned(), "chats".to_owned()]);
    assert!(mismatches(&before, &after, Compare::Exact, &ignore).is_empty());
}

#[test]
fn no_loss_comparison_allows_growth_but_not_fewer_rows() {
    let before = users();
    let mut after = users();
    after.insert("chats".into(), digest(9, "999"));
    assert!(mismatches(&before, &after, Compare::NoLoss, &BTreeSet::new()).is_empty());
    after.insert("chats".into(), digest(4, "1"));
    assert_eq!(mismatches(&before, &after, Compare::NoLoss, &BTreeSet::new()), ["chats"]);
}

#[test]
fn cutover_is_off_by_default_and_runs_only_on_a_running_directus() {
    let facts = |rust, done, p, r| Facts { rust_selected: rust, cutover_done: done, previous_compose_has_cms: p, cms_running: r };
    // Off by default: without the switch nothing moves, whatever runs.
    assert_eq!(decide(&facts(false, false, true, true)), Decision::Skip);
    assert_eq!(decide(&facts(false, false, true, false)), Decision::Skip);
    // Switch set on a running Directus server: cutover.
    assert_eq!(decide(&facts(true, false, true, true)), Decision::Cutover);
    assert_eq!(decide(&facts(true, false, false, true)), Decision::Cutover);
    // Switch set but Directus stopped: refuse, nothing changed.
    assert_eq!(decide(&facts(true, false, true, false)), Decision::RefuseStopped);
    // Already moved, or a fresh Rust install: plain update.
    assert_eq!(decide(&facts(true, true, true, true)), Decision::Skip);
    assert_eq!(decide(&facts(true, false, false, false)), Decision::Skip);
}

#[test]
fn compose_service_detection_ignores_volumes_comments_and_prefixes() {
    let compose = "services:\n  # cms: old\n  api:\n    image: x\n  cms-database:\n    image: y\n  cms:\n    image: z\nvolumes:\n  data:\n";
    assert!(compose_has_service(compose, "cms"));
    assert!(compose_has_service(compose, "api"));
    assert!(!compose_has_service(compose, "cms-setup"));
    assert!(!compose_has_service("services:\n  cms-database:\n    image: y\nvolumes:\n  cms:\n", "cms"));
}

#[test]
fn only_writers_are_paused() {
    let all: Vec<String> = ["api", "cache", "cms", "cms-database", "task-scheduler", "core-worker", "app-ai-worker", "vault", "data-layer"].map(String::from).to_vec();
    assert_eq!(writer_services(&all), ["api", "task-scheduler", "core-worker", "app-ai-worker"]);
}

#[test]
fn fail_hook_is_inert_unset_and_refused_on_production_without_rehearsal() {
    assert_eq!(fail_hook(None, "production", false), Ok(None));
    assert_eq!(fail_hook(Some(""), "production", false), Ok(None));
    assert_eq!(fail_hook(Some("migrate"), "production", false), Err(HookError::ProductionWithoutRehearsal));
    assert_eq!(fail_hook(Some("migrate"), "production", true), Ok(Some(Step::Migrate)));
    assert_eq!(fail_hook(Some("live-checks"), "development", false), Ok(Some(Step::LiveChecks)));
    assert_eq!(fail_hook(Some("nonsense"), "development", false), Err(HookError::UnknownStep));
}

#[test]
fn disk_requirement_is_ten_gb_or_twice_the_database() {
    assert_eq!(required_free_bytes(1_000_000_000), 10_000_000_000);
    assert_eq!(required_free_bytes(8_000_000_000), 16_000_000_000);
}

#[test]
fn digest_sql_and_parser_round_trip_and_reject_unsafe_names() {
    let sql = digest_sql(&["directus_users".into(), "chats".into()], None).unwrap();
    assert!(sql.contains("UNION ALL") && sql.contains("md5(t::text)") && sql.ends_with(';'));
    assert!(digest_sql(&["a\"; DROP TABLE x; --".into()], None).is_err());
    let parsed = parse_digests("chats|5|200\ndirectus_users|3|100\n").unwrap();
    assert_eq!(parsed, users());
    assert!(parse_digests("chats|x|1").is_err());
}

#[test]
fn schema_argv_names_the_url_variable_but_carries_no_password() {
    let prefix: Vec<String> = ["compose", "--env-file", ".env", "-f", "c.yml"].map(String::from).to_vec();
    let args = schema_run_args(&prefix, "migrate");
    assert!(args.iter().any(|a| a == "OPENMATES_SCHEMA_DATABASE_URL"));
    assert!(!args.iter().any(|a| a.contains("postgres://") || a.contains('@') || a.contains("OPENMATES_SCHEMA_DATABASE_URL=")));
    assert_eq!(args.last().unwrap(), "migrate");
}

#[test]
fn workload_probe_is_rolled_back_and_read_groups_never_update() {
    let tables = vec!["chats".to_owned()];
    let writer = workload_probe_sql("openmates_items_write", "om_data_items_write", &tables).unwrap();
    assert!(writer.starts_with("BEGIN;") && writer.trim_end().ends_with("ROLLBACK;") && writer.contains("WHERE false"));
    let reader = workload_probe_sql("openmates_items_read", "om_data_items_read", &tables).unwrap();
    assert!(!reader.contains("UPDATE"));
    assert!(workload_probe_sql("x; drop", "g", &tables).is_err());
}

#[test]
fn live_check_failure_carries_the_area_name_and_code() {
    struct Host2(Fake);
    impl Host for Host2 {
        fn preflight(&mut self) -> Result<()> { self.0.preflight() }
        fn backup(&mut self) -> Result<()> { self.0.backup() }
        fn snapshot_complete(&mut self) -> Result<()> { self.0.snapshot_complete() }
        fn pause(&mut self) -> Result<BTreeMap<String, u64>> { self.0.pause() }
        fn digests(&mut self, o: Option<&[String]>) -> Result<Digests> { self.0.digests(o) }
        fn store_digests(&mut self, l: &str, d: &Digests) -> Result<()> { self.0.store_digests(l, d) }
        fn migrate(&mut self) -> Result<()> { self.0.migrate() }
        fn provision(&mut self) -> Result<()> { self.0.provision() }
        fn start(&mut self) -> Result<()> { self.0.start() }
        fn live_checks(&mut self) -> Result<()> { self.0.live_checks() }
        fn probe_tables(&self) -> BTreeSet<String> { BTreeSet::new() }
        fn failed_area(&self) -> Option<String> { Some("chat-sync".into()) }
        fn stop_cms(&mut self) -> Result<()> { self.0.stop_cms() }
        fn stop_new(&mut self) -> Result<()> { self.0.stop_new() }
        fn restore_inputs(&mut self) -> Result<()> { self.0.restore_inputs() }
        fn start_previous(&mut self) -> Result<()> { self.0.start_previous() }
    }
    let mut host = Host2(Fake { fail: Some("live_checks"), ..Fake::default() });
    let report = run(&mut host, None);
    let json = report.to_json();
    assert_eq!(json["failureCode"], "cutover_live_checks_failed");
    assert_eq!(json["failedArea"], "chat-sync");
}

#[test]
fn digests_after_migration_hash_only_the_columns_recorded_before() {
    let columns = parse_columns("chats|id,title\ndirectus_users|id\n").unwrap();
    let sql = digest_sql(&["chats".into(), "directus_users".into(), "embeds".into()], Some(&columns)).unwrap();
    assert!(sql.contains(r#"md5(ROW(t."id", t."title")::text)"#));
    assert!(sql.contains(r#"md5(ROW(t."id")::text)"#));
    // A table that did not exist before keeps the whole-row formula.
    assert!(sql.contains(r#"md5(t::text), 1, 16))::bit(64)::bigint::numeric), 0)::text FROM public."embeds""#));
    let bad = parse_columns("chats|id,x\"y\n").unwrap();
    assert!(digest_sql(&["chats".into()], Some(&bad)).is_err());
    assert!(parse_columns("no-separator").is_err());
}
