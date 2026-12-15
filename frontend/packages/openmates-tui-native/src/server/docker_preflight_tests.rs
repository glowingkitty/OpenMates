//! Docker preflight branches (Linux install, group re-login, macOS start/wait) with a scripted host.
use super::docker_preflight::*;
use std::collections::VecDeque;

struct Script {
    os: Os,
    tty: bool,
    answer: bool,
    infos: VecDeque<Exec>,
    compose: Exec,
    apps: Vec<&'static str>,
    waits_before_cancel: Option<usize>,
    user: Option<String>,
    inherit_ok: bool,
    log: Vec<String>,
}

fn script(os: Os, infos: Vec<Exec>) -> Script {
    Script {
        os,
        tty: true,
        answer: true,
        infos: infos.into(),
        compose: Exec::Ok,
        apps: vec![],
        waits_before_cancel: None,
        user: Some("alice".into()),
        inherit_ok: true,
        log: vec![],
    }
}

impl Host for Script {
    fn os(&self) -> Os {
        self.os
    }
    fn exec(&mut self, program: &str, args: &[&str]) -> Exec {
        self.log.push(format!("{program} {}", args.join(" ")));
        if args == ["info"] {
            self.infos.pop_front().unwrap_or(Exec::Ok)
        } else {
            self.compose.clone()
        }
    }
    fn exec_inherit(&mut self, program: &str, args: &[&str]) -> bool {
        self.log
            .push(format!("inherit {program} {}", args.join(" ")));
        self.inherit_ok
    }
    fn is_tty(&self) -> bool {
        self.tty
    }
    fn confirm(&mut self, _question: &str) -> bool {
        self.log.push("confirm".into());
        self.answer
    }
    fn say(&mut self, message: &str) {
        self.log.push(format!("say {message}"));
    }
    fn app_installed(&self, name: &str) -> bool {
        self.apps.contains(&name)
    }
    fn wait(&mut self) -> Result<(), PreflightError> {
        match &mut self.waits_before_cancel {
            Some(0) => Err(PreflightError::Cancelled),
            Some(n) => {
                *n -= 1;
                Ok(())
            }
            None => Ok(()),
        }
    }
    fn user(&self) -> Option<String> {
        self.user.clone()
    }
}

fn denied() -> Exec {
    Exec::Failed("permission denied while trying to connect to the Docker daemon socket".into())
}

#[test]
fn ready_docker_passes_without_prompting() {
    let mut host = script(Os::Linux, vec![Exec::Ok]);
    assert_eq!(ensure(&mut host, false), Ok(()));
    assert_eq!(host.log, ["docker info", "docker compose version"]);
}

#[test]
fn missing_compose_is_reported() {
    let mut host = script(Os::Linux, vec![Exec::Ok]);
    host.compose = Exec::Failed("unknown command".into());
    assert_eq!(ensure(&mut host, true), Err(PreflightError::ComposeMissing));
}

#[test]
fn linux_missing_docker_installs_then_asks_for_relogin() {
    let mut host = script(Os::Linux, vec![Exec::Missing, denied()]);
    assert_eq!(ensure(&mut host, false), Err(PreflightError::NeedsRelogin));
    assert!(host.log.contains(&"confirm".to_string()));
    let sh = host
        .log
        .iter()
        .position(|l| l == "inherit sh -c curl -fsSL https://get.docker.com | sudo sh")
        .expect("install script ran once");
    let usermod = host
        .log
        .iter()
        .position(|l| l == "inherit sudo usermod -aG docker alice")
        .expect("group change ran");
    assert!(sh < usermod);
    assert_eq!(host.log.iter().filter(|l| l.contains("sudo sh")).count(), 1);
}

#[test]
fn linux_install_with_yes_skips_the_question_and_continues_when_docker_works() {
    let mut host = script(Os::Linux, vec![Exec::Missing, Exec::Ok]);
    host.tty = false;
    assert_eq!(ensure(&mut host, true), Ok(()));
    assert!(!host.log.contains(&"confirm".to_string()));
}

#[test]
fn linux_declined_install_changes_nothing() {
    let mut host = script(Os::Linux, vec![Exec::Missing]);
    host.answer = false;
    assert_eq!(ensure(&mut host, false), Err(PreflightError::Declined));
    assert!(!host.log.iter().any(|l| l.starts_with("inherit")));
}

#[test]
fn non_interactive_without_yes_names_the_fix() {
    let mut host = script(Os::Linux, vec![Exec::Missing]);
    host.tty = false;
    let error = ensure(&mut host, false).unwrap_err();
    assert_eq!(error, PreflightError::NonInteractive);
    assert!(error.message().contains("--yes"));
    assert!(!host.log.iter().any(|l| l.starts_with("inherit")));
}

#[test]
fn linux_permission_denied_asks_for_relogin_and_never_uses_sudo() {
    let mut host = script(Os::Linux, vec![denied()]);
    assert_eq!(ensure(&mut host, true), Err(PreflightError::NeedsRelogin));
    assert!(
        PreflightError::NeedsRelogin
            .message()
            .contains("newgrp docker")
    );
    assert!(!host.log.iter().any(|l| l.contains("sudo")));
}

#[test]
fn linux_stopped_daemon_is_a_plain_error() {
    let mut host = script(
        Os::Linux,
        vec![Exec::Failed("Cannot connect to the Docker daemon".into())],
    );
    assert_eq!(ensure(&mut host, true), Err(PreflightError::DaemonStopped));
}

#[test]
fn failed_install_script_stops_before_the_group_change() {
    let mut host = script(Os::Linux, vec![Exec::Missing]);
    host.inherit_ok = false;
    assert_eq!(ensure(&mut host, true), Err(PreflightError::InstallFailed));
    assert!(!host.log.iter().any(|l| l.contains("usermod")));
}

#[test]
fn mac_missing_docker_opens_download_page_and_waits_until_running() {
    let mut host = script(Os::MacOs, vec![Exec::Missing, Exec::Missing, Exec::Ok]);
    assert_eq!(ensure(&mut host, false), Ok(()));
    assert!(
        host.log
            .contains(&"inherit open https://www.docker.com/products/docker-desktop/".to_string())
    );
    assert!(host.log.iter().any(|l| l.contains("OrbStack")));
    assert!(host.log.iter().any(|l| l.contains("Ctrl+C")));
}

#[test]
fn mac_installed_docker_app_is_started_instead_of_downloaded() {
    let mut host = script(
        Os::MacOs,
        vec![Exec::Failed("Cannot connect".into()), Exec::Ok],
    );
    host.apps = vec!["Docker"];
    host.tty = false;
    assert_eq!(ensure(&mut host, false), Ok(()));
    assert!(host.log.contains(&"inherit open -a Docker".to_string()));
    assert!(!host.log.iter().any(|l| l.contains("download")));
}

#[test]
fn mac_orbstack_is_started_when_docker_desktop_is_absent() {
    let mut host = script(Os::MacOs, vec![Exec::Missing, Exec::Ok]);
    host.apps = vec!["OrbStack"];
    assert_eq!(ensure(&mut host, false), Ok(()));
    assert!(host.log.contains(&"inherit open -a OrbStack".to_string()));
}

#[test]
fn mac_download_page_needs_consent_when_non_interactive() {
    let mut host = script(Os::MacOs, vec![Exec::Missing]);
    host.tty = false;
    assert_eq!(
        ensure(&mut host, false),
        Err(PreflightError::NonInteractive)
    );
}

#[test]
fn mac_wait_can_be_aborted_with_ctrl_c() {
    let mut host = script(Os::MacOs, vec![Exec::Missing, Exec::Missing, Exec::Missing]);
    host.waits_before_cancel = Some(1);
    assert_eq!(ensure(&mut host, true), Err(PreflightError::Cancelled));
}

#[test]
fn preflight_errors_convert_without_stack_traces() {
    let error: crate::error::Error = PreflightError::Declined.into();
    assert!(matches!(error, crate::error::Error::Invalid(_)));
    let cancelled: crate::error::Error = PreflightError::Cancelled.into();
    assert!(matches!(cancelled, crate::error::Error::Cancelled));
}
