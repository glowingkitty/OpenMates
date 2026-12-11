# openmates

<img src="https://openmates.org/favicon.png" alt="OpenMates" width="72">

**Your agentic operating system for everyday tasks, learning & work. With user interests & privacy first.**

Terminal CLI for OpenMates. Use it to chat from your shell, run app skills,
inspect encrypted account data, export chats, browse docs, and install or manage
self-hosted OpenMates servers.

[OpenMates](https://openmates.org) | [CLI docs](https://openmates.org/docs/user-guide/cli) | [Self-hosting docs](https://openmates.org/docs/self-hosting/setup) | [Source](https://github.com/glowingkitty/OpenMates/tree/dev/frontend/packages/openmates-cli)

## Install

```bash
npm install -g openmates
```

Requires Node.js 20 or newer.

Opening `openmates` in a terminal first offers optional enhanced offline personal
data detection on supported devices, once per installation. Any available CLI
update appears next as a fullscreen choice. Choose Update to install and reopen,
or Skip for now to enter the workspace and defer the reminder for 24 hours.
Once these choices are handled, later starts go directly to your chat workspace
unless an update reminder is due. Existing detection stays available if you
decline the offline model; `/privacy install` enables it later.

Install the latest dev prerelease:

```bash
npm install -g openmates@alpha
```

Update an existing global install:

```bash
openmates update
openmates update --dry-run
openmates update --version alpha
```

## Quick Start

Run the interactive terminal chat UI:

```bash
openmates
```

In the TUI, use `/help`, `/examples`, `/login`, `/signup`, and `/exit`.
When stdin or stdout is redirected, plain `openmates` prints a script-friendly
quickstart instead of opening the TUI.

Login with pair-auth:

```bash
openmates login
openmates whoami --json
```

The CLI displays a QR code or pair PIN. Approve it in the OpenMates web app.
During login, the CLI never asks for your account password.

Switch to a dev account using an isolated profile; upgrading to a prerelease
preserves your existing login and does not change the API server:

```bash
openmates --profile dev --api-url https://api.dev.openmates.org login
export OPENMATES_PROFILE=dev
openmates whoami
```

Approve pairing in the dev web app with your dev account. The profile saves the
API URL. Run `unset OPENMATES_PROFILE` to return to the default profile, keeping
its existing production login. Without an environment selection, pass
`--profile dev` on each dev command. Release/update channels and login profiles
are independent.

Create a new account from the terminal:

```bash
openmates signup
```

Signup collects passwords, 2FA codes, backup codes, and recovery keys through
hidden prompts or owner-only files, not command-line password flags.

## Common Commands

### Chat from the shell

```bash
openmates chats list
openmates chats show last
openmates chats new "Help me plan my day"
openmates chats send --chat <chat-id> "continue"
openmates chats incognito "Answer without saving this chat"
```

Without login, `openmates chats list`, `show`, and `open` display clearly labeled
public example chats from the web app.

### Attach local files and mentions

```bash
openmates chats new "@Sophia review @./src/app.ts"
openmates chats new "@Best summarize @./notes.md"
openmates mentions list
```

The CLI redacts likely secrets before sending file content. Private keys and
high-risk files are blocked by default.

### Export, share, and delete chats

```bash
openmates chats download last --output ~/exports
openmates chats download <chat-id> --zip
openmates chats share last --expires 604800
openmates chats delete <chat-id> --yes
```

Exports include YAML and Markdown. When present, code embeds, video transcripts,
and calendar events are written as separate files. Calendar files appear in
`calendar/` as `.ics` files, each containing only its primary event.

The TypeScript SDK also supports local calendar export from decrypted embed
content. `buildCalendarEventFile(embedId, content)` returns an RFC 5545 string;
it requires a valid finished calendar event and does not contact a calendar provider.

### Use apps and typed commands

```bash
openmates apps list
openmates apps skill-info web search
openmates tasks create --title "Draft launch checklist"
openmates workflows list
openmates workflows export <workflow-id> --output morning.workflow.yml
openmates workflows import --file morning.workflow.yml --project <project-id>
openmates apps code run --language python --code 'print("Hello from CLI")'
```

Typed app commands use your logged-in session by default. For non-interactive scripts,
create an API key in **Settings > Developers > API Keys**, then pass
`--api-key <key>` or set `OPENMATES_API_KEY`.

Workflow export writes a portable `.workflow.yml` with the saved authoring graph
and binding requirements. It excludes run history and account-specific bindings.
Import creates a disabled workflow so you can review its bindings before enabling
it. The optional `--project` and `--folder` flags add an encrypted Project link.

### Transcribe a local recording

```bash
openmates apps audio transcribe --file ./recording.m4a
openmates apps audio transcribe --file ./meeting.mov --output transcript.txt
openmates apps audio transcribe --file ./recording.mp4 --json
openmates apps skill-info audio transcribe
```

Sign in with `openmates login` and install FFmpeg on the device running the
CLI. It prepares the first audio track locally and uploads only the audio.
Standard output contains the original speech recognition text. `--output`
writes the text to a new file, and `--json` includes the transcript, model,
processed duration and minute rate.

Batch transcription costs 3 credits per started minute. The extracted audio
must fit within the 100 MiB upload limit. Transcribing a recording around an
hour long can take several minutes.

Run `openmates chats usage <chat-id> [--json]` for attributed charges and a
total, including chat-triggered skills and paid attachment processing. Older
attachment charges stored without a chat ID remain in account usage.

### Account settings and data

```bash
openmates settings --help
openmates settings account export data --json
openmates settings memories list --json
openmates learning-mode status --json
openmates learning-mode enable --age-group 16_18 --passcode <passcode> --no-collaborative-build
openmates learning-mode collaborative on --passcode <passcode>
openmates docs search "API keys"
```

Predefined settings commands are supported. Raw settings path passthrough is not
available. Security-sensitive actions such as passkey management, password
changes, API key creation, device approvals, and card checkout stay in the web
app. The code-level guard is `BLOCKED_SETTINGS_MUTATE_PATHS` in `src/client.ts`.

### Embeds, docs, and benchmarks

```bash
openmates embeds show <embed-id>
openmates embeds share <embed-id> --expires 604800
openmates docs list
openmates docs download cli/server-management
openmates benchmark model google/gemini-3.5-flash --dry-run --json
```

Benchmark commands run real product-path model calls when not in `--dry-run`, so
review the spend confirmation before live runs.

### Local source bridge

```bash
openmates remote-access --personal
openmates remote-access --team <team> --path ./my-repo --path ../shared
openmates remote-access --personal --path ./my-repo --json
openmates projects files list <project> --personal --json
openmates projects files search <project> <query> --team <team> --source <source-id> --json
openmates projects files read <project> <relative-path> --team <team> --source <source-id> --json
```

The command discovers Git repositories below the current folder by default;
explicit `--path` values replace that scope. It remains in the foreground,
reconnects after temporary network loss, and marks sources offline when it
stops. OpenMates can request bounded directory listings, text search, and
selected text previews. The bridge is read-only, excludes ignored, protected,
binary, and out-of-root files, and never uploads a preview unless you explicitly
choose to upload it.

Interactive hosting confirms Personal or Team context before discovery.
Non-interactive/JSON hosting and live file requests require `--personal` or
`--team <team>`. Team permissions are enforced by the API; live filesystem
methods remain CLI-only and are not exposed by the npm SDK.
Project deletion requires the exact Project ID, and source removal requires the
exact source ID, both in the CLI prompt and in the server request. Generic
boolean confirmation is not supported.

Project keys authenticate end-to-end encryption between trusted clients. The
backend receives routing metadata and opaque ciphertext, not filesystem paths,
queries, snippets, file contents, or encryption keys. Local source associations
are stored with owner-only permissions under `~/.openmates/remote-sources.json`.

## Self-Host Server Management

The CLI can install and manage a self-hosted OpenMates server. Server commands do
not require an OpenMates cloud login. They operate on the local Docker Compose
runtime.

### Install a server

```bash
openmates server install
openmates server start
openmates server status
```

The default install path is `~/openmates`. Use `--path <folder>` only when you
want to install somewhere else:

```bash
openmates server install --path /opt/openmates
openmates server start --path /opt/openmates
```

Contributors can adopt an existing checkout without cloning or changing its Git
state:

```bash
openmates server register --path /path/to/OpenMates
```

Registered working-tree servers build the current checkout and persist their
service selection. Regular self-host installs include the bundled web app.

Default installs use prebuilt GHCR images and do not require Git or a source
checkout. The installer writes a runtime directory, creates `.env`, generates
local secrets, saves the self-host API target in `~/.openmates/server.json`, and
prints the first invite code.

After startup, open:

| Service | URL |
| --- | --- |
| Web app | `http://localhost:5173` |
| Backend API | `http://localhost:8000` |

The first invite creates a normal user. Promote your account separately:

```bash
openmates server make-admin your@email.com
```

### Add AI providers or local models

A fresh self-hosted server can start without provider keys, but AI chat and model
processing stay unavailable until at least one real model provider is configured.

Edit `~/openmates/.env` and add a provider key, then restart:

```env
SECRET__OPENAI__API_KEY=sk-...
SECRET__ANTHROPIC__API_KEY=sk-ant-...
SECRET__GOOGLE_AI_STUDIO__API_KEY=...
```

```bash
openmates server restart
```

Or use an OpenMates API key (charged to the key owner's credits; own provider
keys take precedence):

```bash
openmates server ai key openmates [--key sk-api-...] [--no-wait]
openmates server ai status [--json]
```

Or add a local OpenAI-compatible model served by Ollama, LM Studio, or another
runtime:

```bash
openmates server ai models add
openmates server ai models list
openmates server ai models test alibaba/qwen3-8b-local
```

### Operate and update a server

```bash
openmates server logs --tail 200
openmates server logs --container api --follow
openmates server update --dry-run
openmates server update
openmates server backup
openmates server stop
```

Updates pull the matching prebuilt images, restart containers, and wait for
health checks. Before replacing data-bearing services, the CLI creates a
rotating pre-update backup.

Run `openmates server --help` or read the self-hosting docs for advanced server
operations beyond the default install/start/update flow.

## Targets and Environment Variables

The CLI derives the web app URL from the API URL so pair-auth opens the matching
environment.

| Target | Command prefix |
| --- | --- |
| OpenMates cloud | none |
| Dev server | `OPENMATES_API_URL=https://api.dev.openmates.org` |
| Installed self-hosted server | none after `openmates server install` |
| Remote self-hosted server | `OPENMATES_API_URL=https://api.example.com` |

Useful variables:

| Variable | Purpose |
| --- | --- |
| `OPENMATES_API_URL` | Override the API endpoint. |
| `OPENMATES_APP_URL` | Override the derived web app URL for pair-auth. |
| `OPENMATES_API_KEY` | API key for app-skill and SDK calls. |

You can also pass `--api-url <url>`, `--api-key <key>`, and `--json` to most
commands.

## Local Files

The CLI stores local state under `~/.openmates/` with owner-only permissions.

| File | Purpose |
| --- | --- |
| `session.json` | Pair-auth CLI session. |
| `sync_cache.json` | Cached decrypted account data for CLI use. |
| `server.json` | Self-host install path and local API target. |
| `remote-sources.json` | Local source bridge metadata. |

Treat these files like account credentials.

## Node.js SDK

The npm package also exports a Node.js SDK. Without an API key, supported app
skills and `chats.send()` use the shared free allowance without an account.
A configured `OPENMATES_API_KEY` automatically uses your account instead.

```typescript
import { OpenMates } from "openmates";

const om = new OpenMates();

const search = await om.apps.web.search({
  requests: [{ query: "OpenMates SDK examples" }],
});

const response = await om.chats.send("Summarize this release note draft.");
```

Check the allowance with `await om.anonymous.status()`. No identity setup is
needed. Free usage is limited by public IP and a shared daily, weekly, and monthly
service allowance; people on the same network may share the IP limit.
When the allowance is used or unavailable, `OpenMatesSignupRequiredError` exposes
`signupRequired`, `code`, and `reason`, with a message directing users to create
an account. Provider and network failures remain separate errors.

Pass `apiKey` or set `OPENMATES_API_KEY` to use an account. Invalid or exhausted
keys never fall back to free usage. For advanced free-only use, `anonymous: true`
ignores an environment key; it cannot be combined with an explicit `apiKey`.

SDK chats are non-persistent by default. Account-only options, including saved
chats, Memories, Teams, focus modes, and model overrides, require an API key.
Use `chats.send()` for anonymous AI chat with automatic routing; `apps.ai.ask()`
requires an account. With an API key, use `saveToAccount: true` when you want the
chat saved to the OpenMates account.

### API keys only, never the CLI login

The SDK authenticates only with an API key you pass explicitly (or configure via
`OPENMATES_API_KEY`). It is completely separate from the `openmates` command
line: it never reads the CLI's `~/.openmates/session.json`, its state directory
or the OS keychain, so a script can use a different account than the one logged
in to the CLI. Create an API key in Settings → Developers. Each key carries its
own wrapped copy of your account key, so the SDK decrypts your chats locally,
in memory, with only that key.

Since 0.36.0 the root `OpenMatesClient` is the API-key client and requires
`apiKey`; constructing it without one throws `OpenMatesApiKeyRequiredError`
(code `OPENMATES_SDK_API_KEY_REQUIRED`). The former `session` and
`loadStoredSession` options are rejected.

```typescript
import { OpenMatesClient } from "openmates";

const om = new OpenMatesClient({ apiKey: process.env.MY_OPENMATES_KEY! });
```

### Native session SDK (preview)

`openmates/sdk/v1` exports `SessionClient`, `RustApiKeyClient` and related
types. Every operation runs in the shared OpenMates Rust core through a native
Node-API module loaded from `native/<platform>-<arch>.node`; the SDK never
launches the CLI and never reads CLI login state. Its password/imported-session
login modes (`loginPassword()`, `importSession()`) are deprecated: public SDKs
are API-key only, and these modes are removed once every capability they offer
is available through API-key authentication (tracked in
`config/sdk-capabilities.json`). Use an API key for new integrations. If the native
module for your platform is missing or incompatible, construction throws
`SessionClientError` with code `native_binding_unavailable` (no TypeScript
fallback). The SDK is moving to one portable WebAssembly build of the core
(`wasm/openmates_sdk_bg.wasm`, for Node, Deno, Bun, edge and browsers): privacy
helpers, task ordering and embed-version reconstruction already use it. Prebuilt
artifacts are not yet published; from a source checkout run
`npm run build:sdk:wasm` and `npm run build:sdk:native`.

## Versioning

OpenMates shows the short product line, for example `v0.36`, in the web app.
The npm package uses exact artifact versions:

- `0.36.0-alpha.N` is a prerelease from the `dev` branch published under the
  `alpha` npm tag.
- `0.36.0` is a stable release from `main` published under the `latest` npm tag.

Install stable releases with `npm install -g openmates`. Install prereleases with
`npm install -g openmates@alpha`.

## More Documentation

- [CLI guide](https://openmates.org/docs/user-guide/cli)
- [Self-hosting setup](https://openmates.org/docs/self-hosting/setup)
- [SDK guide](https://openmates.org/docs/user-guide/developers/sdk)
- [Source code](https://github.com/glowingkitty/OpenMates/tree/dev/frontend/packages/openmates-cli)
- [Issue tracker](https://github.com/glowingkitty/OpenMates/issues)
## Experimental image decisions

`apps.ai.decide` supports Jev 1.14 decisions over inline PNG/JPEG images:

```typescript
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { OpenMates } from "openmates";

const om = new OpenMates();
const ref = randomUUID();
const result = await om.apps.ai.decide({
  state: { board: ref },
  questions: { clear: { type: "noul", instructions: "Is the path to the exit clear?" } },
  assets: {
    [ref]: { type: "image", format: "png", data_base64: (await readFile("board.png")).toString("base64") }
  }
});
console.log(result);
```

Every asset needs a canonical lowercase UUID key referenced in a string value
in state, instructions, or criteria. OpenMates validates up to four still images,
1 MiB decoded per image and 4 MiB total, with both dimensions 280–1568 pixels.
State/questions remain limited to 16 KiB; the complete JSON body is limited to
6 MiB. Use `jpg` or `jpeg` for JPEG bytes. CLI callers can pass the same JSON
shape with `openmates apps ai decide --input '<JSON>' --json`.

This prototype feature calls TypeSafe directly, never OpenRouter fallback.
Image tokens use the same applicable free allowance or account credits. No
provider key or image header is required from the caller. It does not fetch
remote images or create stored uploads; account upload flows still need signup.
See [REST image decisions](https://github.com/glowingkitty/OpenMates/blob/dev/docs/architecture/apps/rest-api.md#experimental-image-decisions).
