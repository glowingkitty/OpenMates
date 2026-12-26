---
status: active
doc_type: how-to
audience:
  - technical-users
last_verified: 2026-11-28
claims:
  - id: self-hosting-cli-detects-openmates-installation-path
    type: unit
    file: frontend/packages/openmates-cli/tests/server.test.ts
    assertion: cli-server-path-resolution-validates-installation
  - id: self-hosting-cli-detects-real-llm-api-key
    type: unit
    file: frontend/packages/openmates-cli/tests/server.test.ts
    assertion: cli-server-requires-real-llm-api-key
  - id: self-hosting-cli-starts-without-provider-keys
    type: e2e
    file: .github/workflows/selfhost-smoke.yml
    assertion: self-host install smoke passes without provider API keys
  - id: self-hosting-signup-admin-smoke
    type: e2e
    file: frontend/apps/web_app/tests/selfhost-smoke.spec.ts
    assertion: invite signup creates a normal user and make-admin promotes that user
  - id: self-hosting-zero-credits-can-send
    type: e2e
    file: frontend/apps/web_app/tests/selfhost-smoke.spec.ts
    assertion: a self-hosted user with zero credits can still send messages
  - id: self-hosting-openrouter-only-chat
    type: e2e
    file: frontend/apps/web_app/tests/selfhost-smoke.spec.ts
    assertion: an instance with only an OpenRouter key routes every AI step through OpenRouter
  - id: self-hosting-chat-stored-encrypted
    type: e2e
    file: frontend/apps/web_app/tests/selfhost-smoke.spec.ts
    assertion: self-hosted chat messages are stored only as client-side ciphertext
coverage:
  policy: assertion-backed
  reviewed_context:
    - frontend/packages/openmates-cli/src/server.ts
    - frontend/packages/openmates-cli/src/serverConfig.ts
    - frontend/apps/web_app/tests/selfhost-smoke.spec.ts
---

# Self-Host OpenMates

This guide sets up your own OpenMates instance with the `openmates` CLI and prebuilt Docker images. You control the server, the Docker stack, the `.env` file, provider keys and backups. It also works as a hands-on handout: every command below is meant to be copied exactly as written.

One command does the setup: `openmates server install` creates the instance, asks for your OpenRouter key, downloads every Docker image, sets up the database and starts OpenMates. Do this at home, on a good connection. With `--no-start` it only prepares everything. After a stop, `openmates server start` starts it again from the downloaded images, without a big download.

## Before the workshop

Do this at home, at least a day before. It takes about 45-75 minutes, mostly waiting for the download and the one-time database setup.

- [ ] A Linux machine (Ubuntu or Debian recommended) or a Linux VM with **8 GB RAM** (OpenMates itself uses about 2.5 GB in Lite mode) and **30 GB free disk**. See [Requirements](#requirements).
- [ ] Docker installed and running: `docker info` prints server details.
- [ ] An **OpenRouter account with a key and at least 5 USD credit**. This is the only key you need. See [One OpenRouter key](#one-openrouter-key).
- [ ] The CLI installed: `curl -fsSL https://openmates.org/install.sh | sh` (or `cargo install openmates` if you have Rust). Check with `openmates --version`.
- [ ] The instance installed, with your key and all images: `openmates server install --profile minimal --path ~/openmates`.
- [ ] The final installation check is all green: `openmates server check --path ~/openmates`.
- [ ] It has run once: the installation starts OpenMates by itself (15-20 minutes the first time, for the database setup). Then stop it: `openmates server stop --path ~/openmates`. Later starts take a few minutes.

Bring: the prepared laptop and its charger, and the invite code the installer printed (it is also in `~/openmates/.env` as `SELF_HOST_FIRST_INVITE_CODE`).

At the workshop you only run `openmates server start --path ~/openmates`. If you could not finish the download at home, ask for the USB stick and see [No download at home](#no-download-at-home).

For daily use beyond the workshop, separate keys per provider (Google AI Studio, OpenAI, Anthropic, ...) give you more control over models and costs. For the workshop, the single OpenRouter key is enough.

## Requirements

- Linux with systemd and an administrator (root) shell. Ubuntu 24.04 or Debian 12 are tested.
- Docker Engine with the Compose plugin. Install it with Docker's script:

  ```bash
  curl -fsSL https://get.docker.com | sh
  ```

- The `openmates` CLI: a single binary for Linux and macOS (x86_64 and arm64), no Node.js needed. The npm package (`npm install -g openmates`, Node.js 20 or newer) still works; it does not start the server after the installation, so run `openmates server start` there.
- 8 GB RAM or more. Below 16 GB the CLI starts OpenMates in **Lite** mode: two combined background workers instead of one per app, about 2.5 GB in total at rest. With 16 GB or more it uses **Standard** mode (more workers, faster with several users). `openmates server start` prints the chosen mode; force one with `--worker-mode lite` or `--worker-mode standard`. The default `production` profile adds monitoring containers and needs more memory; the workshop uses `minimal`. In a VM, give it at least 8 GB.
- 30 GB free disk. The `minimal` images take about 7 GB; the rest is room for the database, logs and updates.
- Internet access during install. Starting and using OpenMates later only needs access to your AI provider.

macOS: Docker Desktop or OrbStack is enough. Windows: use a Linux VM with the resources above.

## One OpenRouter key

OpenMates uses several AI steps per message: request checks, preprocessing, the answer itself, safety checks, and the follow-up suggestions and title. With only an OpenRouter key set, a self-hosted instance routes every one of those steps through OpenRouter, so this single key gives a fully working chat.

1. Sign up at <https://openrouter.ai>.
2. Create a key at <https://openrouter.ai/keys>.
3. Add credits at <https://openrouter.ai/settings/credits>. 5 USD is the smallest top-up and lasts a long time: a chat message costs about 3-4 US cents with the default models, including the internal steps (classification, follow-up suggestions) that also run through OpenRouter. A workshop session of 20-30 messages costs about 1 USD.

The installer asks for the key and checks it with OpenRouter before saving it. The input is hidden. You can skip it and add it later:

```bash
openmates server ai key openrouter --path ~/openmates
```

The key is stored in `~/openmates/.env` as `SECRET__OPENROUTER__API_KEY`, readable only by its owner.

Not covered by the OpenRouter key: web search (needs a Brave Search key) and image generation. Chat, writing, code and the other text features work.

## Or: one OpenMates API key (experimental)

Instead of a provider account, the server can use an API key from your openmates.org account. Every AI step, decision check and supported app skill (for now web search) that has no provider key of its own then runs through the OpenMates cloud and is charged to that account's credits at the normal openmates.org price, about 30-40 credits (3-4 US cents) per message.

What stays on your server and what does not:

- Chats, files, memories, accounts and encryption keys stay on your server.
- Each AI, decision or skill request (the message, the chat history sent with it, tool results) is processed by the OpenMates cloud and its AI providers, the same way as for openmates.org users, and is not stored. Only usage (model, tokens, credits) is kept for billing.
- This is the same trust boundary as an OpenRouter key: whoever runs the model sees the prompt. It is not "fully private". For a fully independent setup use your own provider keys or local models.

Setup:

1. Sign up at openmates.org and buy credits or redeem a gift card on your account.
2. Settings > Developers > API keys: create a key with the scopes `ai:inference`, `ai:decide` and the app skills you want (for example `web:search`), and set a monthly budget, for example 3,000 credits.
3. Save it on the server and approve the server when asked:

   ```bash
   openmates server ai key openmates --path ~/openmates
   ```

   The CLI asks you to approve this server in openmates.org > Settings > Developers > Devices and waits until you did. If the server is already running, run `openmates server start --path ~/openmates` afterwards: it recreates the containers so they pick up the key (`server restart` keeps their old settings).
4. Check the balance at any time: `openmates server ai status --path ~/openmates`.

Precedence: a provider key you added yourself is always used first for the models it serves, then the OpenMates key, then an OpenRouter key. All users of your server spend the credits of the account that owns the key; the key's budget caps the spend. Revoking the key on openmates.org stops it at once.

## Install

Run everything in a root shell, for example after `sudo -i`.

Install the CLI:

```bash
curl -fsSL https://openmates.org/install.sh | sh
```

It puts one binary into `~/.local/bin`, checks its checksum, and adds that folder to your `PATH` if needed (open a new shell afterwards). With Rust installed, `cargo install openmates` does the same.

Install the instance:

```bash
openmates server install --profile minimal --path ~/openmates
```

The installer:

- creates `~/openmates` with a generated `.env` and secrets,
- prints your first invite code,
- asks whether you have an OpenRouter account, shows the sign-up steps if not, and asks for the key (hidden),
- downloads all Docker images with progress output (about 7 GB on disk for `minimal`),
- ends with an installation check and the next command.

Non-interactive install (scripts, CI):

```bash
openmates server install --profile minimal --path ~/openmates --openrouter-key "$OPENROUTER_API_KEY" --yes
```

If the download breaks off, resume it:

```bash
openmates server images pull --path ~/openmates
```

Check that everything is ready:

```bash
openmates server check --path ~/openmates
```

## Start again

The installation already started OpenMates. After a stop, or after an installation with `--no-start`:

```bash
openmates server start --path ~/openmates
```

The first start sets up the database once. It prints `First start: setting up the database` and takes 15 to 20 minutes on a laptop; later starts take a few minutes. When it prints `Server started.`:

- Web app: <http://localhost:5173>
- Backend health: `curl http://localhost:8000/v1/health`

## Create your first account

1. Open <http://localhost:5173>.
2. Sign up with the invite code from the installer.
3. Make your account an admin:

   ```bash
   openmates server make-admin your@email.com --path ~/openmates
   ```

4. Refresh the page. The `Server` and `Logs` settings appear.

## First chat

Send a message in the web app, for example "Explain what a reverse proxy does in three sentences." The answer streams in, the chat gets a title, and follow-up suggestions appear below the answer.

## Check the encryption

Chats are encrypted in your browser before they reach the server. Check that the database never sees your text. Send a message with a word you will recognise, for example `pineapple`, then run:

```bash
docker exec cms-database sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -t -c "SELECT count(*) FROM messages WHERE encrypted_content ILIKE '"'"'%pineapple%'"'"';"'
```

It prints `0`: the word is not stored in plain text. To see what is stored instead:

```bash
docker exec cms-database sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -t -c "SELECT left(encrypted_content, 60) FROM messages LIMIT 3;"'
```

You see encrypted, unreadable data.

## No download at home

The images can be copied from a prepared machine instead of downloaded.

On a machine where `openmates server check` is green:

```bash
openmates server images export --path ~/openmates --output openmates-images.tar
```

On the unprepared machine, after installing the CLI and `openmates server install --profile minimal --path ~/openmates --no-pull`:

```bash
openmates server images import openmates-images.tar --path ~/openmates
```

The import ends with the installation check.

### For organizers: many attendees in one room

The `minimal` images are about 7 GB. Thirty attendees downloading them over a shared event network at the same time would need about 200 GB and can take hours, so plan for the attendees who could not prepare at home:

1. On a prepared machine, export the images once (`openmates server images export` above) and also save the CLI: the `openmates-<version>-<target>.tar.gz` files for Linux x86_64 and arm64 from the [releases page](https://github.com/glowingkitty/OpenMates/releases) (each holds one `openmates` binary).
2. Copy both files to several USB sticks (one stick per 5-8 attendees; a USB 3 stick copies 7 GB in a few minutes), or serve them from a laptop on the room's wired network: `python3 -m http.server 8080` in the folder that holds them.
3. Attendees install the CLI from the file and import the images, with no download from the internet:

   ```bash
   tar -xzf openmates-<version>-<target>.tar.gz && install -m 755 openmates-<version>-<target>/openmates /usr/local/bin/openmates
   openmates server install --profile minimal --path ~/openmates --no-pull
   openmates server images import openmates-images.tar --path ~/openmates
   ```

   From the laptop instead of a stick: `curl -O http://<laptop-address>:8080/openmates-images.tar` first.

An interrupted download resumes where it stopped: run `openmates server images pull --path ~/openmates` again; layers already downloaded are kept.

## Other AI providers

Any provider key you add is used first for the models it serves; OpenRouter covers the rest. Set keys with the env helper, which backs up `.env`, keeps restricted permissions and hides values:

```bash
openmates server env set SECRET__GOOGLE_AI_STUDIO__API_KEY --path ~/openmates
openmates server restart --path ~/openmates
```

`openmates server env list providers` lists all supported keys.

### Hetzner Inference (optional, EU-hosted)

GLM 5.3 and GLM 5.3 Flash can run on [Hetzner Inference](https://docs.hetzner.com/ai/inference-api/overview), hosted in the EU. Create an inference token in the Hetzner Console, set its monthly spend cap, then:

```bash
openmates server env set SECRET__HETZNER__API_KEY --path ~/openmates
openmates server restart --path ~/openmates
```

Select `GLM 5.3 (Hetzner EU)` or `GLM 5.3 Flash (Hetzner EU)` in the model settings or with `@` in the message field. These models are never picked automatically and have no fallback to another host. Internal steps such as preprocessing and safety checks still use your other providers.

## Local models (experimental)

OpenMates can call a local OpenAI-compatible server. Local models are experimental: they are selectable for the answer, while the internal steps (preprocessing, safety, title) still need a cloud key such as OpenRouter. Small models also often fail at tool calls.

Add a model interactively, or with flags:

```bash
openmates server ai models add --path ~/openmates
openmates server restart --path ~/openmates
```

The CLI tests the model before saving it. `openmates server ai models list|test|remove` manage saved models. The containers reach your host as `host.docker.internal`, so the local server must listen on all interfaces, not only `127.0.0.1`.

### Ollama

```bash
OLLAMA_HOST=0.0.0.0 ollama serve
ollama pull qwen3:0.6b
openmates server ai models add --runtime ollama --model qwen3:0.6b --creator alibaba --name "Qwen3 0.6B (local)" --context-window 8192 --timeout 900 --path ~/openmates
```

Base URL: `http://host.docker.internal:11434/v1`.

### llama.cpp server

```bash
llama-server -m ./model.gguf --host 0.0.0.0 --port 8080 --jinja
openmates server ai models add --runtime llama-cpp --model model --creator meta --name "Local llama.cpp" --context-window 8192 --path ~/openmates
```

Base URL: `http://host.docker.internal:8080/v1`. `--jinja` enables tool calls.

### vLLM

```bash
vllm serve Qwen/Qwen3-0.6B --host 0.0.0.0 --port 8100 --enable-auto-tool-choice --tool-call-parser hermes
openmates server ai models add --runtime vllm --model Qwen/Qwen3-0.6B --creator alibaba --name "Qwen3 0.6B (vLLM)" --context-window 8192 --path ~/openmates
```

Base URL: `http://host.docker.internal:8100/v1`. Port 8000 and 8001 are taken by OpenMates.

### LM Studio

Start the server in LM Studio (Developer tab) with "Serve on Local Network" enabled, then:

```bash
openmates server ai models add --runtime lm-studio --model qwen3-0.6b --creator alibaba --name "Qwen3 0.6B (LM Studio)" --context-window 8192 --path ~/openmates
```

Base URL: `http://host.docker.internal:1234/v1`.

### Any OpenAI-compatible endpoint

```bash
openmates server ai models add --runtime custom --base-url http://host.docker.internal:9000/v1 --model my-model --creator example --name "My model" --context-window 8192 --path ~/openmates
```

Slow CPU models: raise `--timeout` (seconds, default 600).

## Updating

```bash
openmates server update --path ~/openmates --dry-run
openmates server update --path ~/openmates
```

Updates pull new images, restart the containers and run a runtime check before reporting success.

## Backups

```bash
openmates server backup --path ~/openmates --role core
openmates server backup list --path ~/openmates
```

Backups contain secrets. Keep them on an encrypted disk.

## Common commands

| Task | Command |
| --- | --- |
| Installation check | `openmates server check --path ~/openmates` |
| Status | `openmates server status --path ~/openmates` |
| Logs | `openmates server logs --path ~/openmates --tail 200` |
| Follow API logs | `openmates server logs --path ~/openmates --container api --follow` |
| Restart | `openmates server restart --path ~/openmates` |
| Stop | `openmates server stop --path ~/openmates` |
| Uninstall | `openmates server uninstall --path ~/openmates --yes` |

See [CLI server management](../user-guide/cli/server-management.md) for every command.

## Public server

For a server reachable from the internet, put OpenMates behind a reverse proxy with HTTPS:

```caddyfile
api.example.com {
    reverse_proxy localhost:8000
}

app.example.com {
    reverse_proxy localhost:5173
}
```

Set the public web app origin in `~/openmates/.env`, then restart:

```env
PRODUCTION_URL="https://app.example.com"
```

Signup modes (`~/openmates/.env`):

| Mode | Best for | Required |
| --- | --- | --- |
| `invite_only` | Private servers (default) | Valid invite code |
| `domain_allowlist` | Teams with one email domain | Allowed email domain |
| `invite_and_domain` | Restricted teams | Invite code and allowed email domain |

Use the `production` profile (`--profile production`) for monitoring with OpenObserve, Promtail, Prometheus and cAdvisor, and read [Server Hardening](server-hardening.md).

Source mode (contributors): `openmates server install --from-source --path ~/openmates-source`.

## Troubleshooting

**Install fails with `Could not resolve the stable OpenMates release from GitHub`.** GitHub limits anonymous requests per network address, which a shared network (an event, an office) reaches quickly. The CLI then falls back to the public release feed. If that also fails, set a GitHub token (`export GITHUB_TOKEN=<token>`, no scopes needed) or pass the release directly, using the newest tag from <https://github.com/glowingkitty/OpenMates/releases>: `openmates server install --image-tag <release-tag> --profile minimal --path ~/openmates`.

**The first start fails with `dependency failed to start: container cms is unhealthy`.** The database setup did not finish in time. Run `openmates server start --path ~/openmates` again; it continues the setup. `docker logs cms-setup` shows its progress.

**`openmates server check` shows missing images.** Run `openmates server images pull --path ~/openmates`, or import the USB bundle.

**The server does not start.** Check Docker: `docker info`. Check ports 5173, 8000 and 8001: `ss -ltnp | grep -E ':(5173|8000|8001) '`. Read the logs: `openmates server logs --path ~/openmates --tail 200`.

**Chat accepts messages but never answers, after `server start` printed `Skipping app-ai-routing-worker`.** The installed release is older than the CLI. Run `openmates server update --path ~/openmates`, then start again; `docker ps` must list `app-ai-routing-worker`.

**Chat does not answer.** Run `curl http://localhost:8000/v1/settings/server-status`. If `ai_models_configured` is `false`, add the key with `openmates server ai key openrouter --path ~/openmates` and restart. An OpenRouter error about credits means the balance is empty: top up at <https://openrouter.ai/settings/credits>.

**The browser cannot reach the backend.** Check `curl http://localhost:8000/v1/health`. On a remote machine, open the app through an SSH tunnel (`ssh -L 5173:localhost:5173 -L 8000:localhost:8000 user@host`) or set up the reverse proxy above.

**Start over.** This deletes the instance data:

```bash
openmates server uninstall --path ~/openmates --yes
openmates server install --profile minimal --path ~/openmates
```

## Getting help

Open a GitHub issue with the output of `openmates server check --path ~/openmates` and `openmates server logs --path ~/openmates --tail 200`. Remove keys and email addresses before posting.
