//! What is taken out of a program's own sign-in status.
// contract-test: supporting surface=sdks.rust assertions=projects.local-agents.sign-in

use super::program::Program;
use super::sign_in::SignInCheck;
use std::path::PathBuf;

fn says(script: &str) -> Option<bool> {
    let program = Program {
        path: PathBuf::from("/bin/sh"),
        prefix: vec!["-c".into(), script.into(), "claude".into()],
    };
    SignInCheck::default().signed_in(&program)
}

// contract-test: supporting surface=sdks.rust assertions=projects.local-agents.sign-in
#[test]
fn only_a_clear_answer_of_the_program_counts() {
    let asked = r#"[ "$*" = "auth status --json" ] && echo '{"loggedIn":true,"email":"a@example.org"}'"#;
    assert_eq!(says(asked), Some(true));
    assert_eq!(says(r#"echo '{"loggedIn":false}'; exit 1"#), Some(false));
    assert_eq!(says("echo 'error: unknown option'; exit 1"), None);
    assert_eq!(says("echo '{}'"), None);
}
