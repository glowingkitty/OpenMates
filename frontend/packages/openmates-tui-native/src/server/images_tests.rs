//! Offline images, readiness check and pull-skipping logic with scripted Docker calls.
use super::images::*;
use super::tests::c;
use super::*;

/// `docker compose <tail> <default services of c>`: pull/export/import select the
/// services `server start` runs, never the whole Compose project.
fn selected(c: &Configuration, tail: &[&str], output: Result<Vec<u8>>) -> fake::Call {
    let mut call = call(c, tail, output);
    call.args.extend(services(c, &Flags::new()).unwrap());
    call
}

fn call(c: &Configuration, tail: &[&str], output: Result<Vec<u8>>) -> fake::Call {
    let mut args = compose(c);
    args.extend(tail.iter().map(|arg| (*arg).to_owned()));
    fake::Call {
        program: "docker",
        args,
        output,
    }
}

fn plain(tail: &[&str], output: Result<Vec<u8>>) -> fake::Call {
    fake::Call {
        program: "docker",
        args: tail.iter().map(|arg| (*arg).to_owned()).collect(),
        output,
    }
}

fn flags(pairs: &[(&str, Value)]) -> Flags {
    pairs
        .iter()
        .map(|(key, value)| ((*key).to_owned(), value.clone()))
        .collect()
}

#[test]
fn parses_compose_image_lists_like_npm() {
    let parsed = parse_compose_images("# note\nb:1\n\na:1\nb:1\nWARN something odd\n");
    assert_eq!(parsed, ["a:1", "b:1"]);
}

#[test]
fn ready_check_text_matches_npm() {
    let (ready, lines) = render_ready_check(&ReadyInput {
        docker_running: true,
        images: Some((3, 3)),
        openrouter_key_set: false,
        invite_code: Some("1234-5678-9012".into()),
    });
    assert!(ready);
    assert_eq!(
        lines,
        [
            "Installation check:",
            "  ✓ Docker running",
            "  ✓ Images present: 3/3",
            "  - OpenRouter key skipped (add later: openmates server ai key openrouter)",
            "  ✓ Invite code: 1234-5678-9012",
            "",
            "Installation complete. Start OpenMates with: openmates server start",
        ]
    );
    let (ready, lines) = render_ready_check(&ReadyInput {
        docker_running: true,
        images: Some((1, 3)),
        openrouter_key_set: true,
        invite_code: None,
    });
    assert!(!ready);
    assert!(
        lines.contains(&"  ✗ Images present: 1/3 (run: openmates server images pull)".to_owned())
    );
    assert!(lines.last().unwrap().starts_with("Not ready yet"));
}

#[test]
fn all_images_present_skips_the_pull() {
    let c = c();
    let mut seen = Vec::new();
    let present = all_present_with(&c, &["api".into()], &mut |args| {
        seen.push(args.to_vec());
        if args.iter().any(|a| a == "config") {
            Ok(b"a:1\nb:1\n".to_vec())
        } else {
            Ok(vec![])
        }
    });
    assert!(present);
    assert_eq!(seen.len(), 3);
    assert!(seen[0].ends_with(&["config".into(), "--images".into(), "api".into()]));
}

#[test]
fn one_missing_or_unknown_image_means_pull() {
    let c = c();
    let missing = all_present_with(&c, &[], &mut |args| {
        if args.iter().any(|a| a == "config") {
            Ok(b"a:1\nb:1\n".to_vec())
        } else if args.last().map(String::as_str) == Some("b:1") {
            Err(Error::Io)
        } else {
            Ok(vec![])
        }
    });
    assert!(!missing);
    assert!(!all_present_with(&c, &[], &mut |_| Err(Error::Io)));
    assert!(!all_present_with(&c, &[], &mut |_| Ok(vec![])));
}

#[test]
fn export_saves_every_image_into_one_tar() {
    let c = c();
    fake::with(
        vec![
            selected(&c, &["config", "--images"], Ok(b"b:1\na:1\n".to_vec())),
            plain(&["image", "inspect", "a:1"], Ok(vec![])),
            plain(&["image", "inspect", "b:1"], Ok(vec![])),
            plain(
                &["save", "-o", "/tmp/om-images.tar", "a:1", "b:1"],
                Ok(vec![]),
            ),
        ],
        || {
            let out = export(&c, &flags(&[("output", json!("/tmp/om-images.tar"))])).unwrap();
            assert_eq!(out["images"], 2);
            assert_eq!(out["path"], "/tmp/om-images.tar");
            let text = human(
                "images export",
                &json!({"images":2,"path":"/tmp/om-images.tar","sizeBytes":1610612736u64}),
            )
            .unwrap();
            assert!(text.starts_with("Exported 2 images to /tmp/om-images.tar (1.5 GB)."));
        },
    );
}

#[test]
fn export_refuses_when_an_image_is_not_downloaded() {
    let c = c();
    fake::with(
        vec![
            selected(&c, &["config", "--images"], Ok(b"a:1\n".to_vec())),
            plain(&["image", "inspect", "a:1"], Err(Error::Io)),
        ],
        || {
            let error = export(&c, &flags(&[("output", json!("/tmp/om-images.tar"))])).unwrap_err();
            assert!(matches!(error, Error::Invalid(m) if m.contains("images pull")));
        },
    );
}

#[test]
fn import_loads_the_archive_then_reports_readiness() {
    let c = c();
    let dir = std::env::temp_dir().join(format!("om-images-import-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let archive = dir.join("images.tar");
    std::fs::write(&archive, b"tar").unwrap();
    let path = archive.to_string_lossy().into_owned();
    fake::with(
        vec![
            plain(&["load", "-i", &path], Ok(vec![])),
            plain(&["version"], Ok(vec![])),
            selected(&c, &["config", "--images"], Ok(b"a:1\n".to_vec())),
            plain(&["image", "inspect", "a:1"], Ok(vec![])),
        ],
        || {
            let out = import(&c, &Flags::new(), std::slice::from_ref(&path)).unwrap();
            assert_eq!(out["command"], "images import");
            assert_eq!(out["status"], "success");
            assert!(
                human("images import", &out)
                    .unwrap()
                    .contains("Images present: 1/1")
            );
        },
    );
    std::fs::remove_dir_all(dir).unwrap();
    assert!(matches!(
        import(&c, &Flags::new(), &["/tmp/om-no-such-archive.tar".into()]),
        Err(Error::Invalid("Image archive not found."))
    ));
    assert!(import(&c, &Flags::new(), &[]).is_err());
}

#[test]
fn check_reports_not_ready_with_a_failed_status() {
    let c = c();
    fake::with(vec![plain(&["version"], Err(Error::Io))], || {
        let out = check(&c, &Flags::new()).unwrap();
        assert_eq!(out["status"], "failed");
        assert_eq!(out["ready"], false);
        assert!(
            human("check", &out)
                .unwrap()
                .contains("✗ Docker not running")
        );
    });
}

#[test]
fn install_pull_downloads_and_failure_stays_resumable() {
    let c = c();
    fake::with(vec![selected(&c, &["pull"], Ok(vec![]))], || {
        assert!(pull_after_install(&c, &Flags::new()));
    });
    fake::with(vec![selected(&c, &["pull"], Err(Error::Io))], || {
        assert!(!pull_after_install(&c, &Flags::new()));
    });
    let mut source = c.clone();
    source.install_mode = "source".into();
    assert!(!pull_after_install(&source, &Flags::new()));
}
