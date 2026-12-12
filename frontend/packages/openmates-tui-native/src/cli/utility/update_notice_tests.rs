//! Native out-of-date decision: only a newer major.minor release warns.
use super::*;

#[test]
fn warns_only_for_a_newer_release() {
    let text = notice_text("0.1.3", Some("0.2.0")).unwrap();
    assert_eq!(
        text,
        "OpenMates CLI 0.1.3 is outdated (latest 0.2.0). Older CLIs can fail against the current server; run: openmates upgrade"
    );
    assert!(notice_text("0.1.0", Some("0.1.9")).is_none());
    assert!(notice_text("0.3.0", Some("0.2.0")).is_none());
    assert!(notice_text("0.1.0", None).is_none());
    assert!(notice_text("0.1.0", Some("garbage")).is_none());
}

#[test]
fn session_free_commands_skip_the_notice() {
    for path in ["help", "version", "upgrade", "login", "server install", ""] {
        assert!(!applies_to(path), "{path}");
    }
    assert!(applies_to("chats list"));
}
