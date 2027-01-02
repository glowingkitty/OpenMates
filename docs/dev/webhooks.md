# Start a chat from outside

<picture><source media="(prefers-color-scheme: dark)" srcset="../images/pages/dev-webhooks-dark.webp"><img width="164" alt="Webhooks" src="../images/pages/dev-webhooks-light.webp"></picture>

GitHub, a cron job or your own program can start a chat.

```bash
curl -X POST https://api.openmates.org/v1/webhooks/incoming \
  -H "Authorization: Bearer wh-…" \
  -H "Content-Type: application/json" \
  -d '{"message": "The build failed"}'
```

1. **Make a webhook key** Settings, Developers. <!-- secret -->
2. **Send one message** It opens a new chat. <!-- chat -->
3. **OpenMates answers** Even if none of your devices is on. <!-- server -->

> **Note:** If you want to confirm each message first, the answer waits for your yes. Until one of your devices has saved the chat, the server holds the message for up to 24 hours in a form it can open.

## In the code <!-- github -->

- [Incoming messages](../../backend/core/api/app/routers/webhooks.py)
- [Checking the key](../../backend/core/api/app/utils/webhook_auth.py)

Last checked against the code: 26 December 2026
