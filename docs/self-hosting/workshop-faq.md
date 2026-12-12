---
status: draft
doc_type: troubleshooting
audience:
  - technical-users
---

# Self-hosting setup FAQ

Short answers to the problems people hit while setting up OpenMates for the workshop. The full guide is [Self-Host OpenMates](setup.md); the flow after install is [Workshop flow](workshop-flow.md).

When asking for help, bring the output of `openmates server check --path ~/openmates` and `openmates server logs --path ~/openmates --tail 200`, with keys and email addresses removed.

## Docker

**`Cannot connect to the Docker daemon` / `docker info` fails.** Docker is not running. Linux: `sudo systemctl start docker`. macOS: open Docker Desktop and wait until it says it is running. Then run the OpenMates command again.

**`permission denied while trying to connect to the Docker daemon socket`.** Your user may not use Docker. Run the commands in a root shell (`sudo -i`), as the guide does, or add your user to the `docker` group and log in again.

**macOS: containers are stopped or `api is unhealthy` on a Mac with enough memory.** Docker Desktop gives its VM only part of your memory. Settings, Resources: give it at least 6 GB, then `openmates server start` again.

## Memory

**How much memory does OpenMates need?** In Lite mode (chosen automatically when Docker has less than 16 GB) about 2.5 GB at rest. An 8 GB laptop works if the browser and other apps stay modest. `openmates server start` prints which mode it chose.

**`container api is unhealthy`, containers restart, or the laptop freezes.** Out of memory. Close other apps, check `docker stats --no-stream`, and make sure Lite mode is used: `openmates server start --path ~/openmates --worker-mode lite`.

## Download

**The image download is slow or breaks off.** Run `openmates server images pull --path ~/openmates` again: finished layers are kept and it continues where it stopped. At the event, ask for the USB stick instead of downloading over the event network ([No download at home](setup.md#no-download-at-home)).

**`Could not resolve the stable OpenMates release from GitHub`.** Too many people on one network asked GitHub at once. Set `export GITHUB_TOKEN=<token>` (no scopes needed), or pass the release: `--image-tag <release-tag>` from the [releases page](https://github.com/glowingkitty/OpenMates/releases).

**Not enough disk space.** The images take about 7 GB; keep 30 GB free. `docker system df` shows what Docker uses; `docker image prune` removes old images you no longer need.

## Starting

**The first start takes very long.** The first start sets up the database once: 15-20 minutes on a laptop. Later starts take a few minutes.

**The first start stops with `dependency failed to start: container cms is unhealthy` or `System operation failed`.** The database setup did not finish in time. Run `openmates server start --path ~/openmates` again; it continues where it stopped.

**`port is already allocated` / `address already in use`.** Something else uses port 5173, 8000 or 8001 (often another dev server). Find it with `ss -ltnp | grep -E ':(5173|8000|8001) '` (macOS: `lsof -i :5173`) and stop it.

**`Server paths must not traverse directories writable or owned by another user`.** The install folder, or a folder above it, can be written by other users. Install into a folder you own, for example `~/openmates`, and do not use `sudo` with a path inside another user's home. The line above the error names the folder and how to fix it.

## Signing up

**I lost the invite code.** It is in `~/openmates/.env` as `SELF_HOST_FIRST_INVITE_CODE`.

**I do not see the Server settings.** Your account is not admin yet: `openmates server make-admin your@email.com --path ~/openmates`, then reload the page.

**The page loads but nothing works / "cannot reach the server".** Check `curl http://localhost:8000/v1/health`. If you opened the app from another machine, use the SSH tunnel from [Workshop flow](workshop-flow.md#6-remote-access-for-a-dev-machine).

## AI keys and chat

**"AI models not set up".** No AI provider key is configured. `openmates server ai key openrouter --path ~/openmates`, then `openmates server start --path ~/openmates`.

**The CLI says the OpenRouter key is invalid.** Copy it again from <https://openrouter.ai/keys> (it starts with `sk-or-`), without spaces. A new key can take a minute to work.

**Chat answers with an error about credits or payment.** Your OpenRouter balance is empty: top up at <https://openrouter.ai/settings/credits>. 5 USD lasts for the whole workshop.

**Every chat answers "The AI service encountered an error", although the key is saved.** Check `openmates server logs --path ~/openmates --tail 200` for `Permission denied: '/vault-data/api.token'`. Images up to v0.31.0 write that file so only root can read it, and the AI workers cannot load your key. Update to the current release (`openmates server update --path ~/openmates`).

**Can I use my openmates.org account instead of an OpenRouter key?** Yes, experimental: `openmates server ai key openmates --path ~/openmates` with an API key from openmates.org > Settings > Developers > API keys, then approve the server under Devices. Requests are charged to that account's credits; chats, files and memories stay on your server, each AI request is processed by OpenMates and not stored. See [One OpenMates API key](setup.md#or-one-openmates-api-key-experimental).

**"The OpenMates API key was rejected".** The key was revoked, has expired or was mistyped. Create a new one on openmates.org and run `openmates server ai key openmates --path ~/openmates` again.

**"Approve this server in openmates.org > Settings > Developers > Devices".** The key works, but this server is a new device for it. Approve it there; the next message works.

**"Not enough OpenMates credits".** The account balance or the key's budget is used up. Buy credits or redeem a gift card on your openmates.org account, or raise the key's budget.

**I changed a key but nothing changed.** Run `openmates server start --path ~/openmates` after editing keys; it recreates the containers that read them.

**Web search says it is not set up on this server.** Web search needs a Brave Search key: `openmates server env set SECRET__BRAVE__API_KEY --path ~/openmates`, then `openmates server start`. Chat without web search works with the OpenRouter key alone.

## Updating

**`openmates server update` ends with `System operation failed`, but the server runs.** In CLI 0.1.0-alpha.1 the last update step (the monitoring timers) fails; the containers are already updated and healthy. Check with `openmates server status --path ~/openmates`. A newer CLI fixes it: run the install command from [Before the workshop](setup.md#before-the-workshop) again.

## Starting over

```bash
openmates server uninstall --path ~/openmates --yes
openmates server install --profile minimal --path ~/openmates
```

This deletes the instance data (accounts, chats).
