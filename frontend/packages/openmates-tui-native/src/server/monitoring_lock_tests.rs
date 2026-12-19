//! The runtime monitor never blocks server commands and never interleaves its own state writes (TASK-702).
use super::*;
use std::os::unix::fs::PermissionsExt;

fn server_folder() -> (tempfile::TempDir, Configuration) {
    let root = tempfile::Builder::new()
        .permissions(std::fs::Permissions::from_mode(0o700))
        .tempdir()
        .unwrap();
    let mut c = super::super::tests::c();
    c.install_path = root.path().into();
    // Notification delivery reads the server environment, as on a real install.
    fs::write(
        &root.path().join(".env"),
        b"SERVER_ENVIRONMENT=production\n",
        0o600,
    )
    .unwrap();
    (root, c)
}

fn watchdog_flags() -> Flags {
    let mut flags = Flags::new();
    flags.insert("watchdog".into(), json!(true));
    flags
}

// contract-test: direct surface=cli assertions=server-management.monitoring.never-blocks-operations
#[test]
fn only_the_timer_run_and_status_skip_the_operation_lock() {
    assert!(observer("monitoring run"));
    assert!(observer("monitoring status"));
    for action in [
        "start",
        "stop",
        "check",
        "update",
        "verify",
        "monitoring install-service",
    ] {
        assert!(!observer(action), "{action} must take the operation lock");
    }
}

// contract-test: direct surface=cli assertions=server-management.monitoring.never-blocks-operations
#[test]
fn timer_run_skips_while_a_server_command_holds_the_lock() {
    let (_root, c) = server_folder();
    let held = fs::Lock::acquire(&c.install_path).unwrap();
    let output = timer_run(&c, &watchdog_flags()).unwrap();
    assert_eq!(output["status"], "skipped");
    assert_eq!(output["reason"], "server_operation_in_progress");
    assert!(!path(&c).exists(), "a skipped run writes no incident state");
    drop(held);
    // The probe released the lock: the next server command still gets it.
    assert!(fs::Lock::acquire(&c.install_path).is_ok());
}

// contract-test: direct surface=cli assertions=server-management.monitoring.never-blocks-operations
#[test]
fn a_running_monitor_never_blocks_a_server_command() {
    let (_root, c) = server_folder();
    let _monitoring = state_lock(&c).unwrap().expect("state lock is free");
    assert!(fs::Lock::acquire(&c.install_path).is_ok());
}

// contract-test: direct surface=cli assertions=server-management.monitoring.never-blocks-operations
#[test]
fn concurrent_monitoring_runs_skip_or_refuse_instead_of_interleaving() {
    let (_root, c) = server_folder();
    let held = state_lock(&c).unwrap().expect("state lock is free");
    let output = timer_run(&c, &watchdog_flags()).unwrap();
    assert_eq!(output["reason"], "monitoring_in_progress");
    assert!(matches!(
        execute("verify", &c, &Flags::new()),
        Err(Error::Invalid(message)) if message.contains("already running")
    ));
    drop(held);
    let output = timer_run(&c, &watchdog_flags()).unwrap();
    assert_eq!(output["role"], json!(c.server_role));
    assert!(
        path(&c).exists(),
        "the watchdog saves its state once the lock is free"
    );
}

// contract-test: direct surface=cli assertions=server-management.monitoring.never-blocks-operations
#[test]
fn the_busy_error_names_the_server_lock_not_the_credential_store() {
    let (_root, c) = server_folder();
    let _held = fs::Lock::acquire(&c.install_path).unwrap();
    let Err(Error::Invalid(message)) = fs::Lock::acquire(&c.install_path) else {
        panic!("a second server command must be refused");
    };
    assert!(message.contains("Another OpenMates server command is running"));
    assert!(!message.contains("credential store"));
}
