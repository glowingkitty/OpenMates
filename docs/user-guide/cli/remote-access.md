---
status: draft
doc_type: reference
audience:
  - technical-users
last_verified: 2026-08-03
---

# Remote Access

`openmates remote-access` keeps a read-only connection open between your local
project files and OpenMates. The command runs in the foreground until you press
Ctrl+C, so closing it makes its sources unavailable in OpenMates.

## Commands

```bash
openmates remote-access [--path <folder>]... [--personal|--team <team>] [--enable-commands] [--publish-landed] [--enable-agents] [--json]
```

Interactive hosting confirms the current Personal or Team context before any
folder discovery. Non-interactive and JSON hosting must pass `--personal` or
`--team <team>`; otherwise it fails with `context_confirmation_required`.

Without `--path`, the CLI discovers accessible Git repositories below the
current folder, reconnects existing Project associations, and asks before
creating or binding missing Projects. Repeating `--path` replaces that default
discovery scope; only those folders are connected. The CLI warns and asks for
additional confirmation before exposing a broad root such as your home folder.

Pass `--enable-commands` when you want this source to run approved terminal
commands. On supported Linux systems, the CLI checks the required confinement
and performs its one-time setup from files shipped in the installed OpenMates
package. The operating system may ask for administrator authorization in that
interactive terminal. OpenMates never asks you to enter the password into chat.
Without this flag, missing command protection leaves browsing and file editing
available and terminal commands disabled.

Pass `--publish-landed` when changes that land on this machine should also be
pushed. When the assistant applies a chat's commits, OpenMates first shows an
approval card in the chat; only after you approve does this machine fetch the
target branch's configured upstream (for example `origin/dev`), rebase the
chat's commits onto it, push them without force and fast-forward your clean
local branch. Without the flag, an approved apply lands the commits on the
local branch only. Pushing uses your existing Git credentials on this machine.

Pass `--enable-agents` to use Claude Code on this computer from OpenMates.
Codex is coming: the command line can start it already, but it has not been tested
with a real subscription, so the web app does not offer it yet. This is an early test that is switched off on OpenMates servers
unless the operator enables it. Install the official program and sign in with it
yourself first; OpenMates never sees that sign-in, and the work uses your own
subscription, not OpenMates credits. It works in your personal Projects only. The
agent stays inside the connected folder and asks you before it writes. Without
`--path` and without a Git repository below it, the folder you started in is connected:

```bash
openmates projects agent start <project> --agent claude --message "Add a watering plan" --personal
openmates projects agent answer <project> --run <run-id> --question <id> --allow --personal
openmates projects agent send <project> --run <run-id> --message "Shorter, please" --personal
openmates projects agent watch <project> --run <run-id> --personal
openmates projects agent stop <project> --run <run-id> --personal
```

A later message continues the same session, also after you started `remote-access`
again. For that the computer keeps the ids of the sessions, not what was said.

Claude Code can also run commands, such as tests. Each one is shown to you in
full and runs only after your yes, in a sandbox: it can change only the connected
folder, private files such as `.env` look empty, Git data stays as it is, and there
is no network. Everything a command started ends with it, so start the finished
program yourself. Programs installed in your home folder are not visible there. If
the sandbox is missing, the agent gets no commands at all: on Linux, install
`bubblewrap`. Codex uses its own sandbox.

In the web app you choose Claude Code in the model menu, below the name of
the connected computer; the line above your words shows the folder, and a tap
changes it. Such a chat looks like every other chat. If the computer is not
reachable, your message waits encrypted in the chat and is sent when the computer
is back and OpenMates is open on one of your devices. If your own plan is used up,
you can let the computer go on by itself once it resets, or let OpenMates do it in
the same chat. Only the second costs credits.

Settings, AI, "Claude Code" shows the connected computer, its folders and whether
Claude Code says that someone is signed in there; it never shows which account.
"Disconnect this computer" ends what Claude Code is doing in these folders and removes
their connection. Your files stay as they are. To connect again, start
`remote-access` again.

The messages and step
lines of the chat are kept end-to-end encrypted, like those of your other chats. The agent
writes the data of the chat's picture together with its answer. If that is
missing or not usable, OpenMates makes the picture as for other chats: the text
of your question and of the final answer then goes to the OpenMates picture
model, with private details replaced on your device first. Files, commands and
their output that the agent worked with are not sent. Text it quotes in its
answer is part of the answer.

OpenMates can browse bounded directory listings, search safe text files, and
preview a selected text file while the source is connected. A preview remains
ephemeral unless you explicitly choose **Upload to OpenMates**.

Request those files from another authenticated CLI with deterministic commands:

```bash
openmates projects files list <project> --personal --json
openmates projects files search <project> billing --team acme --source <source-id> --json
openmates projects files read <project> src/billing.ts --team acme --source <source-id> --json
openmates projects remote run <project> --chat <chat-id> --personal --cwd web -- cargo test
openmates projects remote git status <project> --chat <chat-id> --personal
openmates projects remote git commit <project> --chat <chat-id> --personal --message "fix: typo"
openmates projects remote git land <project> --chat <chat-id> --personal
```

## Create a new Project folder on your machine

A connected machine can create a brand-new Project folder (a Git repository
with a first commit) for a Project. The machine owner first chooses the one
folder in which the host may create new Project folders. The host creates
folders only inside it, never overwrites an existing folder, and offers
nothing until the folder is set:

```bash
openmates remote-access new-projects-folder set /home/me/projects
openmates remote-access new-projects-folder show
openmates remote-access new-projects-folder clear
```

The path must be absolute, an existing directory and not a symlink. Restart
`remote-access` after changing it. From another authenticated CLI, list the
Project's connected machines and create the folder. Running `create` is your
confirmation; there is no extra prompt:

```bash
openmates projects remote hosts <project> --personal --json
openmates projects remote create <project> --chat <chat-id> --personal --host <device-hash> --name "Kitchen renovation"
```

The command prints the created path, folder name, branch and first commit. If
the machine refuses (for example `creation_not_configured`, `target_exists`),
it prints the stable code and the pending placeholder source id; retry with
`--source <placeholder-id>` instead of `--host`, or remove the placeholder with
`openmates projects sources remove`.

### From a chat

When you ask in a chat for a new project on your own machine, the assistant
asks for confirmation before anything is created. In the CLI you answer that
request on the same `chats send` call:

```bash
openmates chats send "Start a new project on my machine for a recipe manager" --confirm-machine-project
openmates chats send "..." --machine-project-host <device-hash>   # pick one of several machines
openmates chats send "..." --decline-machine-project
```

`--confirm-machine-project` works when exactly one connected machine can create
folders; with several, name one with `--machine-project-host` (list them with
`openmates projects remote hosts`). Without any of these flags nothing is
created, and the CLI prints which flag to add. On success the Project, its focus
and the new folder exist together; if the machine refuses, the new Project is
removed again and the stable error code is shown.

Live filesystem hosting and requests are CLI-only; stored encrypted Project data
is the separate surface intended for npm and pip SDK parity.

Live file requests always require an explicit Personal or Team flag in JSON or
non-interactive mode. Multiple online sources require `--source`; reads require
an exact source-relative path returned by list or search. These operations have
fixed path, depth, query, result-byte, concurrency, rate, and protocol-timeout
limits and never fall back to an AI model or broader source/context.

Use `openmates projects --help` for deterministic list/show/open/create/update,
archive/unarchive/delete, item, and source commands. Stored Project commands may
use the persisted context. Team viewers can read, members can mutate Projects
and remove links/sources they attached, and owners/admins can change settings,
remove any link/source, and permanently delete. API permission denials remain
stable machine-readable errors.
Project deletion sends the exact Project ID to the server for confirmation, and
source removal sends the exact source ID. Missing or mismatched IDs are rejected;
a generic boolean confirmation is not accepted.

The CLI reconnects automatically after temporary network interruptions with a
bounded backoff. OpenMates marks the source offline after missed heartbeats and
blocks new reads until the foreground command reconnects.

## Safety

Deterministic list, search, and read requests cannot mutate or execute files.
Separate Project write and remote-command flows require their own current focus,
policy, approval, confinement, and freshness checks. Every operation stays inside
the approved real path and rejects symlink escapes, unsupported binary files, and
oversized results. Source associations are stored with owner-only permissions
under `~/.openmates/remote-sources.json`.

Git-ignore rules reduce discovery noise; they are not a privacy boundary.
Untracked ignored files do not appear in list or search and cannot be opened by
an exact read until the client shows that exact file to you for confirmation.
Approval creates a short-lived signed grant for that Project, source, chat,
request, and exact relative file. It does not approve a directory or wildcard.
Matching applies regardless of whether Git already tracks the file and behaves
the same in Git, hosted, and plain-folder sources. An approved confined command
may still need ignored dependencies such as `node_modules` or ignored build
outputs such as `dist/`.

Private paths are a separate deny boundary. OpenMates has built-in private rules
for credential and control files, including `.env`, `.git/config`, and
`.openmates/permissions.yml`. You can define normalized source-relative files or
directories in `.openmates/permissions.yml` and explicitly activate them as
trusted policy outside agent-controlled Project operations:

```yaml
file_access:
  private_paths:
    - secrets/
    - private/client-notes/
    - certificates/customer.pem
```

Private paths are omitted from dedicated Project list and search results and are
denied for reads, imports, edits, and recovery. A confined terminal may show that
a private filename exists, but it cannot open, read, execute, or change its
content. On supported Linux remote executors, an AppArmor-first adapter enforces
that boundary on every access to the original live folder. It covers newly created
matching private paths, symlinks that resolve into denied paths, and known
pre-existing hard-link aliases. The confined command cannot create or rename a
private file into an allowed alias. It does not copy the Project, create another
worktree, stage changes, or reconcile a writeback tree. If the boundary cannot be
enforced, the command reports unsupported confinement instead of running directly.

This protection is path based; it does not label or taint the bytes forever. If an
external unconfined owner deliberately copies or hard-links private data to a new
allowed pathname, that action republishes the data outside this boundary, just as
copying a secret into ordinary source would. Other processes that own the source
should use the same private-path policy.

Private rules are checked locally before file bytes leave the source. Ignored-file
confirmation, command approval, repository instructions, or agent changes to the
permissions file cannot weaken built-in or activated private rules. Deleting or
changing the Project copy does not silently relax an already activated rule.
These checks do not change remote or hosted encryption, and the backend receives
no new plaintext path or file-content authority.

Paths, queries, snippets, and file previews are encrypted end to end between
the OpenMates client and CLI. The backend routes opaque ciphertext and live
status only; encryption keys and filesystem plaintext are not sent to it.

## Examples

```bash
# Discover repositories below the current folder
openmates remote-access --personal

# Connect only these approved roots
openmates remote-access --team acme --path ./web --path ../api

# Emit structured lifecycle events while remaining in the foreground
openmates remote-access --personal --path ./my-repo --json
```
