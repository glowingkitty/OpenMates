---
status: draft
doc_type: guide
audience:
  - technical-users
---

# Workshop flow: after `openmates server install`

This is the path through the self-hosting workshop, in plain words. Preparation at home is in [Before the workshop](setup.md#before-the-workshop); problems are in the [Setup FAQ](workshop-faq.md).

## 0. What you already did at home

- A laptop with 8 GB RAM or more, Docker running, about 30 GB free disk.
- An OpenRouter key with a few dollars of credit (or a key from another supported AI provider).
- The `openmates` CLI installed.
- `openmates server install --profile minimal --path ~/openmates` finished: the folder `~/openmates` exists, the Docker images are downloaded (about 7 GB), and the installer printed your first invite code. The code is also in `~/openmates/.env` as `SELF_HOST_FIRST_INVITE_CODE`.
- The installation started OpenMates once, so the database is already set up, and you stopped it with `openmates server stop --path ~/openmates`.

## 1. Start the server

```bash
openmates server start --path ~/openmates
```

It prints the worker mode (Lite below 16 GB of memory for Docker, Standard above) and ends with `Server started.`. The first start ever takes 15-20 minutes (database setup); later starts take a few minutes.

## 2. Open the web app

- Web app: <http://localhost:5173>
- API: <http://localhost:8000> (check: `curl http://localhost:8000/v1/health`)

Everything runs on your laptop. Nothing is reachable from outside unless you set it up (step 6).

## 3. Create the first account and make it admin

1. Open <http://localhost:5173> and choose **Sign up**.
2. Enter the invite code from the installer, your email and a password (or a passkey).
3. Make that account the server admin:

   ```bash
   openmates server make-admin your@email.com --path ~/openmates
   ```

4. Reload the page. **Settings** now shows **Server** and **Logs**.

The server is invite-only by default, so a stranger who reaches it cannot sign up. Other signup modes (an email-domain allowlist) are in [Public server](setup.md#public-server).

## 4. Where API keys go

Provider keys live only on the server, in `~/openmates/.env`, never in the browser.

- OpenRouter (the one key for the workshop): `openmates server ai key openrouter --path ~/openmates`. The CLI checks the key with OpenRouter before saving it.
- Any other provider: `openmates server env set SECRET__<PROVIDER>__API_KEY --path ~/openmates`. `openmates server env list providers` lists the names.
- Web search needs a Brave Search key: `openmates server env set SECRET__BRAVE__API_KEY --path ~/openmates`.

After changing a key run `openmates server start --path ~/openmates` again (it recreates the containers that read the keys). Without any AI key the web app says "AI models not set up"; without a search key, web search says it is not set up on this server.

## 5. First chat

Send a message, for example "Explain what a reverse proxy does in three sentences." The answer streams in, the chat gets a title and follow-up suggestions. Your chats are encrypted in the browser before they reach your server; [Check the encryption](setup.md#check-the-encryption) shows how to see that in the database.

## 6. Remote access for a dev machine

Two different things are called remote access:

- **Use your server from another device** (phone, second laptop): the server only listens on `localhost`. From another machine, open an SSH tunnel: `ssh -L 5173:localhost:5173 -L 8000:localhost:8000 you@laptop`, then open <http://localhost:5173> there. For a permanent public server, use a reverse proxy with HTTPS ([Public server](setup.md#public-server)).
- **Let OpenMates work with code on a dev machine**: on the dev machine, log the CLI in to your server and connect a folder:

  ```bash
  openmates login --api-url http://localhost:8000
  openmates remote-access --path ~/projects/my-app --personal
  ```

  The connection stays open while the command runs (Ctrl+C ends it). By default OpenMates can browse and read files; terminal commands need `--enable-commands`. Details: [Remote Access](../user-guide/cli/remote-access.md).

## 7. Local models (optional, experimental)

OpenMates can use a model running on your laptop through any OpenAI-compatible server (Ollama, llama.cpp, LM Studio, vLLM):

```bash
openmates server ai models add --path ~/openmates
openmates server start --path ~/openmates
```

What it needs:

- The local server must listen on all interfaces (not only `127.0.0.1`), because the containers reach your laptop as `host.docker.internal`.
- Memory on top of OpenMates: a 3-8B model needs about 3-8 GB more. On an 8 GB laptop that leaves very little; use a small model or run the model on another machine.
- A cloud key is still needed: local models answer, while the internal steps (request checks, safety, title, suggestions) use the cloud key. Small models often fail at tool calls such as web search.

## 8. End of the day

```bash
openmates server stop --path ~/openmates
```

Your data stays in Docker volumes and is there at the next `server start`. `openmates server uninstall --path ~/openmates --yes` deletes everything.
