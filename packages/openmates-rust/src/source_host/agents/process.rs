//! One running agent program: JSON lines in, JSON lines out, in its own process
//! group so that ending it also ends everything it started. Reader and writer
//! threads keep the host loop free: a program that stops reading can never
//! block it.

use super::super::command_process::signal_group;
use serde_json::Value;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver, Sender, TryRecvError};

/// Longest accepted line; a longer one ends the process.
const MAX_LINE_BYTES: u64 = 16 * 1024 * 1024;

/// What the program produced.
pub(super) enum Output {
    /// One JSON line.
    Line(Value),
    /// The output ended; the program is gone or going.
    Closed,
}

/// Handle of a running program. Dropping it ends the whole process group.
pub(super) struct AgentProcess {
    child: Option<Child>,
    group: rustix::process::Pid,
    input: Option<Sender<Vec<u8>>>,
    output: Receiver<Output>,
}

impl AgentProcess {
    /// Start `command`.
    ///
    /// # Errors
    /// The operating system's error when the program cannot start.
    pub(super) fn start(mut command: Command) -> std::io::Result<Self> {
        use std::os::unix::process::CommandExt;
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .process_group(0);
        let mut child = command.spawn()?;
        let group = rustix::process::Pid::from_child(&child);
        let (sender, output) = mpsc::channel();
        if let Some(stdout) = child.stdout.take() {
            std::thread::spawn(move || read_lines(stdout, &sender));
        }
        let (input, lines) = mpsc::channel::<Vec<u8>>();
        if let Some(mut stdin) = child.stdin.take() {
            std::thread::spawn(move || {
                for line in lines {
                    if stdin.write_all(&line).and_then(|()| stdin.flush()).is_err() {
                        // The program closed its input; its end is reported by
                        // the reader.
                        break;
                    }
                }
            });
        }
        Ok(Self {
            child: Some(child),
            group,
            input: Some(input),
            output,
        })
    }

    /// Queue one JSON line for the program.
    pub(super) fn write(&self, value: &Value) {
        if let Some(input) = &self.input {
            let mut line = value.to_string().into_bytes();
            line.push(b'\n');
            // A closed writer means the program ended; the reader reports it.
            let _ = input.send(line);
        }
    }

    /// Next output without waiting.
    pub(super) fn next(&self) -> Option<Output> {
        match self.output.try_recv() {
            Ok(output) => Some(output),
            Err(TryRecvError::Empty) => None,
            Err(TryRecvError::Disconnected) => Some(Output::Closed),
        }
    }
}

impl Drop for AgentProcess {
    fn drop(&mut self) {
        self.input = None;
        signal_group(self.group, rustix::process::Signal::TERM);
        let group = self.group;
        let Some(mut child) = self.child.take() else {
            return;
        };
        // Waiting happens on its own thread so the host loop never blocks.
        std::thread::spawn(move || {
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
            while std::time::Instant::now() < deadline && matches!(child.try_wait(), Ok(None)) {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            signal_group(group, rustix::process::Signal::KILL);
            let _ = child.wait();
        });
    }
}

fn read_lines(stdout: impl Read, sender: &Sender<Output>) {
    let mut reader = BufReader::new(stdout);
    loop {
        let mut line = Vec::new();
        match reader
            .by_ref()
            .take(MAX_LINE_BYTES)
            .read_until(b'\n', &mut line)
        {
            Ok(n) if n > 0 && line.ends_with(b"\n") => {}
            _ => break,
        }
        // Non-JSON output is a diagnostic of the program, not an event.
        if let Ok(value) = serde_json::from_slice::<Value>(&line)
            && sender.send(Output::Line(value)).is_err()
        {
            return;
        }
    }
    let _ = sender.send(Output::Closed);
}
