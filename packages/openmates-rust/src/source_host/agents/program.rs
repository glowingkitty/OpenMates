//! Finds the agent programs installed on this computer and builds their
//! environment. Only the names of a few variables pass through, never
//! keys or tokens: the program finds its own sign-in in its own folder, and a
//! stray API key in the shell must not silently replace the subscription.
//! spec: specifications/features/projects `projects.local-agents.sign-in`.

use crate::local_agents::AgentKind;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Command;

/// Variables an agent program needs to run and to find its own settings folder.
const PASSED_VARIABLES: [&str; 11] = [
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "SHELL",
    "LANG",
    "LC_ALL",
    "TMPDIR",
    "XDG_RUNTIME_DIR",
    "CODEX_HOME",
    "CLAUDE_CONFIG_DIR",
];

/// One installed agent program.
#[derive(Clone, Debug)]
pub(crate) struct Program {
    /// Path to start.
    pub(super) path: PathBuf,
    /// Leading arguments before the adapter's own (tests only).
    pub(super) prefix: Vec<OsString>,
}

impl Program {
    /// Find the program for `kind` on `PATH`.
    pub(super) fn find(kind: AgentKind) -> Option<Self> {
        use std::os::unix::fs::PermissionsExt;
        let name = match kind {
            AgentKind::Claude => "claude",
            AgentKind::Codex => "codex",
        };
        std::env::split_paths(&std::env::var_os("PATH")?)
            .filter(|dir| dir.is_absolute())
            .map(|dir| dir.join(name))
            .find(|path| {
                std::fs::metadata(path)
                    .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
            })
            .map(|path| Self {
                path,
                prefix: Vec::new(),
            })
    }

    /// The program's own install location. Codex starts itself again inside its
    /// sandbox and must be able to read exactly this.
    pub(super) fn install_location(&self) -> PathBuf {
        let real = std::fs::canonicalize(&self.path).unwrap_or_else(|_| self.path.clone());
        real.ancestors()
            .filter(|dir| dir.file_name().is_some_and(|name| name == "@openai"))
            .last()
            .map_or_else(|| real.clone(), Path::to_path_buf)
    }

    /// Command with a clean environment in `cwd`.
    pub(super) fn command(&self, arguments: Vec<OsString>, cwd: &Path) -> Command {
        let mut command = Command::new(&self.path);
        command
            .args(&self.prefix)
            .args(arguments)
            .current_dir(cwd)
            .env_clear();
        for name in PASSED_VARIABLES {
            if let Some(value) = std::env::var_os(name) {
                command.env(name, value);
            }
        }
        command
    }
}
