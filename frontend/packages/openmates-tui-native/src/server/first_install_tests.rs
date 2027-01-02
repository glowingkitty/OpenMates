//! One-command install: when it starts the server, how a second run continues,
//! host limits, readiness, provider key verdicts, pull retries and final text.
use super::tests::c;
use super::*;
use std::time::{Duration, Instant};

fn flags(pairs: &[(&str, Value)]) -> Flags {
    pairs
        .iter()
        .map(|(key, value)| ((*key).to_owned(), value.clone()))
        .collect()
}

fn private_dir() -> tempfile::TempDir {
    use std::os::unix::fs::PermissionsExt;
    tempfile::Builder::new()
        .permissions(std::fs::Permissions::from_mode(0o700))
        .tempdir()
        .unwrap()
}

// contract-test: direct surface=cli assertions=server-management.installation.one-command-running
#[test]
fn a_plain_install_starts_and_prepared_or_special_installs_do_not() {
    assert!(first_install::starts(&Flags::new(), false));
    assert!(first_install::starts(
        &flags(&[("role", json!("core"))]),
        false
    ));
    assert!(!first_install::starts(&Flags::new(), true));
    for (flag, value) in [
        ("no-start", json!(true)),
        ("no-pull", json!(true)),
        ("from-source", json!(true)),
        ("source-path", json!("/src")),
        ("role", json!("preview")),
        ("official-cloud", json!(true)),
        ("deployment-mode", json!("official_cloud")),
    ] {
        assert!(
            !first_install::starts(&flags(&[(flag, value)]), false),
            "{flag}"
        );
    }
}

// contract-test: direct surface=cli assertions=server-management.installation.resumable
#[test]
fn an_unfinished_folder_is_recognised_until_its_configuration_is_saved() {
    let dir = private_dir();
    assert!(!first_install::unfinished(dir.path()));
    first_install::begin(dir.path()).unwrap();
    assert!(first_install::unfinished(dir.path()));
    first_install::finish_setup(dir.path()).unwrap();
    assert!(!first_install::unfinished(dir.path()));
}

// contract-test: direct surface=cli assertions=server-management.installation.resumable
#[test]
fn a_second_install_continues_only_the_same_saved_installation() {
    let dir = private_dir();
    let state = dir.path().join("state");
    fs::directory(&state, true).unwrap();
    let path = dir.path().join("openmates");
    fs::directory(&path, true).unwrap();
    let none = Flags::new();
    assert!(
        first_install::resumable(&none, &state, &path)
            .unwrap()
            .is_none()
    );

    let mut saved = c();
    saved.install_path = path.clone();
    saved.image_tag = Some("dev".into());
    save_config(&state, &saved).unwrap();
    fs::write(&path.join(".env"), b"A=1\n", 0o600).unwrap();
    let compose = path.join(marker("core", "image"));
    fs::directory(compose.parent().unwrap(), true).unwrap();
    fs::write(&compose, b"services: {}\n", 0o600).unwrap();
    let found = first_install::resumable(&none, &state, &path)
        .unwrap()
        .unwrap();
    assert_eq!(found.install_path, path);
    let same = flags(&[("image-tag", json!("dev"))]);
    assert!(
        first_install::resumable(&same, &state, &path)
            .unwrap()
            .is_some()
    );

    let other = flags(&[("image-tag", json!("v9.9.9"))]);
    let error = first_install::resumable(&other, &state, &path)
        .err()
        .expect("another version is refused");
    assert!(matches!(error, Error::Invalid(m) if m.contains("server update")));
    let elsewhere = dir.path().join("elsewhere");
    assert!(
        first_install::resumable(&none, &state, &elsewhere)
            .unwrap()
            .is_none()
    );
}

// contract-test: direct surface=cli assertions=server-management.installation.one-command-running
#[test]
fn readiness_waits_for_health_but_accepts_finished_setup_containers() {
    let rows = [
        json!({"Service":"api","State":"running","Health":"healthy","ExitCode":0}),
        json!({"Service":"cache","State":"running","Health":"","ExitCode":0}),
        json!({"Service":"cms-setup","State":"exited","Health":"","ExitCode":0}),
        json!({"Service":"webapp","State":"running","Health":"starting","ExitCode":0}),
        json!({"Service":"vault","State":"exited","Health":"","ExitCode":1}),
        json!({"Service":"task-worker","State":"restarting","Health":"","ExitCode":1}),
    ];
    assert_eq!(
        first_install::not_ready(&rows),
        ["webapp", "vault", "task-worker"]
    );
}

// contract-test: direct surface=cli assertions=server-management.installation.one-command-running
#[test]
fn host_check_stops_on_too_little_and_warns_below_the_recommendation() {
    const GB: u64 = 1_000_000_000;
    let host = |memory, disk, downloaded| host_check::Host {
        memory: Some(memory),
        disk: Some(disk),
        downloaded,
    };
    assert_eq!(host_check::assess(host(8 * GB, 40 * GB, false)), Ok(vec![]));
    assert_eq!(
        host_check::assess(host(6 * GB, 21 * GB, false))
            .unwrap()
            .len(),
        2
    );
    assert!(host_check::assess(host(2 * GB, 40 * GB, false)).is_err());
    assert!(host_check::assess(host(8 * GB, 10 * GB, false)).is_err());
    // The images are already there, so little free space is no obstacle.
    assert_eq!(host_check::assess(host(8 * GB, 10 * GB, true)), Ok(vec![]));
    assert_eq!(host_check::assess(host_check::Host::default()), Ok(vec![]));
}

// contract-test: direct surface=cli assertions=server-management.installation.one-command-running
#[test]
fn host_check_names_the_port_another_program_uses() {
    assert_eq!(host_check::busy_port(|_| true), None);
    assert_eq!(
        host_check::busy_port(|port| port != 8000),
        Some((8000, "API"))
    );
}

// contract-test: direct surface=cli assertions=server-management.installation.one-command-running
#[test]
fn openrouter_answers_are_classified_like_npm_and_text_never_holds_the_key() {
    use provider_key::{KeyCheck, classify, describe};
    let body = json!({"data":{"limit_remaining":4.5}});
    assert_eq!(classify(200, &body), KeyCheck::Valid(Some(4.5)));
    assert_eq!(classify(200, &Value::Null), KeyCheck::Valid(None));
    assert_eq!(classify(401, &body), KeyCheck::Invalid);
    assert_eq!(classify(503, &body), KeyCheck::Unreachable);
    assert_eq!(
        describe(&KeyCheck::Valid(Some(4.5))),
        "Key valid. Remaining credit: $4.50."
    );
    assert!(provider_key::well_formed("sk-or-v1-0123abcd"));
    for bad in ["", "two words", "line\nbreak", "a$b", "a\"b", "a#b"] {
        assert!(!provider_key::well_formed(bad), "{bad:?}");
    }
}

// contract-test: direct surface=cli assertions=server-management.installation.resumable
#[test]
fn a_refused_download_is_tried_again() {
    let c = c();
    let pull = |output| {
        let mut args = compose(&c);
        args.push("pull".into());
        args.extend(services(&c, &Flags::new()).unwrap());
        fake::Call {
            program: "docker",
            args,
            output,
        }
    };
    let selected = services(&c, &Flags::new()).unwrap();
    let list = || {
        let mut args = compose(&c);
        args.extend(["config".into(), "--images".into()]);
        args.extend(selected.iter().cloned());
        fake::Call {
            program: "docker",
            args,
            output: Ok(b"postgres:13-alpine\nvault:1.19\nexample.org/openmates-api:dev\n".to_vec()),
        }
    };
    let docker = |args: &[&str], output| fake::Call {
        program: "docker",
        args: args.iter().map(|arg| (*arg).to_owned()).collect(),
        output,
    };
    let refused = || Err(Error::Invalid("refused"));
    let waits = [Duration::ZERO, Duration::ZERO];
    // The database image is on disk already, so its refusal no longer matters.
    // The missing one is refused once more and arrives on the next attempt.
    fake::with(
        vec![
            pull(refused()),
            list(),
            docker(&["pull", "example.org/openmates-api:dev"], Ok(vec![])),
            docker(&["image", "inspect", "postgres:13-alpine"], Ok(vec![])),
            docker(&["image", "inspect", "vault:1.19"], refused()),
            docker(&["pull", "vault:1.19"], refused()),
            list(),
            docker(&["pull", "example.org/openmates-api:dev"], Ok(vec![])),
            docker(&["image", "inspect", "postgres:13-alpine"], Ok(vec![])),
            docker(&["image", "inspect", "vault:1.19"], refused()),
            docker(&["pull", "vault:1.19"], Ok(vec![])),
        ],
        || assert_eq!(images::pull_with_retries(&c, &selected, &waits), Ok(())),
    );
    fake::with(vec![pull(refused())], || {
        let error = images::pull_services(&c, &selected).unwrap_err();
        assert!(error.to_string().contains("Run the same command again"));
    });
    fake::with(vec![pull(Err(Error::Cancelled))], || {
        assert_eq!(
            images::pull_with_retries(&c, &selected, &waits),
            Err(Error::Cancelled)
        );
    });
}

// contract-test: direct surface=cli assertions=server-management.installation.one-command-running
#[test]
fn final_text_shows_address_invite_code_admin_command_and_a_missing_provider() {
    let mut value = json!({"path":"/o","mode":"image","started":true,"inviteCode":"1234-5678-9012","aiProviderConfigured":true});
    let text = install_text::human("install", &value).unwrap();
    for part in [
        "OpenMates is running.",
        "http://localhost:5173",
        "1234-5678-9012",
        "openmates server make-admin your@email.com",
    ] {
        assert!(text.contains(part), "{part}");
    }
    assert!(!text.contains("cannot answer"));
    value["aiProviderConfigured"] = json!(false);
    let text = install_text::human("install", &value).unwrap();
    assert!(text.contains("cannot answer yet") && text.contains(provider_key::ADD_LATER));
    value["started"] = json!(false);
    let text = install_text::human("install", &value).unwrap();
    assert!(text.contains("not started") && text.contains("openmates server start"));
}

// contract-test: direct surface=cli assertions=server-management.installation.resumable
#[test]
fn install_continues_after_a_killed_command_but_never_takes_a_live_or_npm_lock() {
    let dir = private_dir();
    let marker = dir.path().join(".openmates/server-update.lock");

    let live = fs::Lock::acquire(dir.path()).unwrap();
    let left_behind = std::fs::read(&marker).unwrap();
    assert!(fs::Lock::acquire_to_continue(dir.path(), Duration::ZERO).is_err());
    drop(live);

    fs::write(&marker, &left_behind, 0o600).unwrap();
    assert!(fs::Lock::acquire(dir.path()).is_err());
    drop(fs::Lock::acquire_to_continue(dir.path(), Duration::ZERO).unwrap());
    assert!(!marker.exists());

    fs::write(&marker, b"4242:0123456789abcdef0123456789abcdef", 0o600).unwrap();
    // Nobody will release that marker, so this does not wait either.
    let started = Instant::now();
    assert!(fs::Lock::acquire_to_continue(dir.path(), Duration::from_secs(60)).is_err());
    assert!(started.elapsed() < Duration::from_secs(30));
    assert!(marker.exists());
}

// contract-test: direct surface=cli assertions=server-management.installation.resumable
#[test]
fn install_waits_for_the_step_an_interrupted_command_is_finishing() {
    let dir = private_dir();
    let live = fs::Lock::acquire(dir.path()).unwrap();
    let finishing = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(700));
        drop(live);
    });
    drop(fs::Lock::acquire_to_continue(dir.path(), Duration::from_secs(60)).unwrap());
    finishing.join().unwrap();
}
