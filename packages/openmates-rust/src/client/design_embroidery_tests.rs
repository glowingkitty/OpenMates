//! Embroidery settings validation, npm-identical prompt, result classification and summary.
use super::*;

fn args(width: &str) -> EmbroideryArgs {
    EmbroideryArgs {
        width: Some(width.into()),
        ..Default::default()
    }
}

#[test]
fn prompt_matches_npm_bytes() {
    let mut a = args("90");
    a.hoop = Some("100x100".into());
    a.border_mm = Some("2.5".into());
    a.border_colour = Some("#112233".into());
    let settings = parse_settings(&a).unwrap();
    assert_eq!(
        embroidery_prompt(&settings, "/tmp/logo.svg"),
        "Convert the attached SVG graphic into embroidery machine files with design.embroidery. \
Use the attached graphic unchanged as the source and exactly these settings: width_mm=90, hoop=100x100, fabric=normal, border_mm=2.5, border_colour=#112233. \
Do not create, redraw or vectorize another graphic, and do not ask follow-up questions.\n\n@/tmp/logo.svg"
    );
    let fit = parse_settings(&EmbroideryArgs {
        fit_hoop: true,
        hoop: Some("130x180".into()),
        applique: true,
        ..Default::default()
    })
    .unwrap();
    assert!(
        embroidery_prompt(&fit, "a.svg")
            .contains("settings: fit_hoop=true, hoop=130x180, fabric=normal, applique=true.")
    );
}

#[test]
fn rejects_invalid_settings_with_npm_text() {
    let cases: Vec<(EmbroideryArgs, &str)> = vec![
        (
            EmbroideryArgs::default(),
            "Missing --width <mm> (or --fit-hoop with --hoop).",
        ),
        (
            args("10"),
            "--width must be a number of millimetres between 20 and 400.",
        ),
        (
            EmbroideryArgs {
                hoop: Some("9x9".into()),
                ..args("50")
            },
            "--hoop must be one of: 100x100, 130x180, 160x260, 200x300, none.",
        ),
        (
            EmbroideryArgs {
                fit_hoop: true,
                ..Default::default()
            },
            "--fit-hoop needs --hoop <size>.",
        ),
        (
            EmbroideryArgs {
                fabric: Some("silk".into()),
                ..args("50")
            },
            "--fabric must be one of: light, normal, stretchy.",
        ),
        (
            EmbroideryArgs {
                border_colour: Some("red".into()),
                ..args("50")
            },
            "--border-colour must be a hex colour like #000000.",
        ),
        (
            EmbroideryArgs {
                border_colour: Some("#000000".into()),
                ..args("50")
            },
            "--border-colour needs --border-mm.",
        ),
        (
            EmbroideryArgs {
                applique: true,
                border_mm: Some("1".into()),
                ..args("50")
            },
            "--applique needs --border-mm of at least 2.",
        ),
        (
            EmbroideryArgs {
                timeout: Some("10".into()),
                ..args("50")
            },
            "--timeout must be at least 30 seconds.",
        ),
    ];
    for (a, message) in cases {
        assert_eq!(parse_settings(&a).unwrap_err(), message);
    }
    assert_eq!(
        parse_settings(&args("50")).unwrap().timeout_secs,
        DEFAULT_TIMEOUT_SECS
    );
}

#[test]
fn classifies_results_and_summarizes() {
    let done =
        json!({"status": "finished", "title": "Logo", "stitch_count": 1200, "applique": true});
    let busy = json!({"status": "processing", "stage": "digitizing"});
    let bad = json!({"status": "error", "error": "too small"});
    let other = json!({"status": "finished"});
    let state = embroidery_results([
        ("embroidery_design", &done),
        ("embroidery_design", &busy),
        ("embroidery_design", &bad),
        ("image", &other),
    ]);
    assert_eq!(
        (
            state.finished.len(),
            state.pending.len(),
            state.failed.len()
        ),
        (1, 1, 1)
    );
    assert!(!state.settled());
    assert_eq!(state.stage(), "digitizing");
    assert_eq!(state.failure_reason(), "too small");
    let summary = embroidery_summary(&done);
    assert_eq!(summary["title"], "Logo");
    assert_eq!(summary["hoop"], Value::Null);
    assert_eq!(summary["applique"], true);
    assert_eq!(summary["threads"], json!([]));
}
