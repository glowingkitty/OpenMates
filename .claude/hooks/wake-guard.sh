#!/usr/bin/env bash
# A chat's own background waiting command wakes it once per command. With the wake_jobs switch on
# (saving.json of the dev connector) `devhost wake guard` refuses it and names the right command
# (waiting goes through the service: one wake for all waits of a chat). Off, a helper, or any
# other command: exit 0 without output. Rust: openmates-dev-mcp/rust/src/wake.rs (TASK-3364).
exec /home/superdev/.local/bin/devhost wake guard
