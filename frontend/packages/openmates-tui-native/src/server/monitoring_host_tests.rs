//! Host checks that decide whether `server install` sets up monitoring units.
use super::skip_reason_for;

#[test]
fn installs_only_on_linux_with_systemd_as_root() {
    assert_eq!(skip_reason_for(true, true, true), None);
}

#[test]
fn skips_on_macos_without_systemd_or_without_root() {
    assert!(
        skip_reason_for(false, false, false)
            .unwrap()
            .contains("Linux")
    );
    assert!(
        skip_reason_for(true, false, true)
            .unwrap()
            .contains("systemd is not running")
    );
    assert!(skip_reason_for(true, true, false).unwrap().contains("sudo"));
}
