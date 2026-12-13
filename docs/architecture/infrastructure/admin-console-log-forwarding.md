---
status: active
last_verified: 2026-06-18
key_files:
- frontend/packages/ui/src/services/clientLogForwarder.ts
- frontend/packages/ui/src/services/logCollector.ts
- backend/core/api/app/routes/admin_client_logs.py
- backend/core/api/app/services/openobserve_push_service.py
claims:
- id: arch-infrastructure-admin-console-log-forwarding-behavior
  type: unit
  claim: Admin Console Log Forwarding is grounded in current source-of-truth files that parse or resolve successfully.
  source:
  - frontend/packages/ui/src/services/clientLogForwarder.ts
  - frontend/packages/ui/src/services/logCollector.ts
  - backend/core/api/app/routes/admin_client_logs.py
  - backend/core/api/app/services/openobserve_push_service.py
  test:
    file: scripts/tests/test_architecture_behavioral_claims.py
    command: python3 -m pytest scripts/tests/test_architecture_behavioral_claims.py
    assertion: arch-infrastructure-admin-console-log-forwarding-behavior
  verified: '2026-06-11'
- id: arch-infrastructure-admin-console-log-forwarding-source-1
  type: static
  file: scripts/tests/test_architecture_static_claims.py
  assertion: arch-infrastructure-admin-console-log-forwarding-source-1
  anchors:
  - type: file_exists
    path: backend/core/api/app/routes/admin_client_logs.py
- id: arch-infrastructure-admin-console-log-forwarding-source-2
  type: static
  file: scripts/tests/test_architecture_static_claims.py
  assertion: arch-infrastructure-admin-console-log-forwarding-source-2
  anchors:
  - type: file_exists
    path: backend/core/api/app/services/openobserve_push_service.py
- id: arch-infrastructure-admin-console-log-forwarding-source-3
  type: static
  file: scripts/tests/test_architecture_static_claims.py
  assertion: arch-infrastructure-admin-console-log-forwarding-source-3
  anchors:
  - type: file_exists
    path: frontend/packages/ui/src/services/clientLogForwarder.ts
---

# Admin Console Log Forwarding

> Browser console logs from admin users are forwarded in real-time to OpenObserve via a backend proxy, providing unified client+server observability.

## Why This Exists

Debugging client-side issues requires seeing browser logs alongside server logs. Admin-only forwarding keeps the feature scoped (no regular user data leaves the browser) while providing a unified timeline in OpenObserve.

## How It Works

### Architecture

```
Browser (admin only)
  logCollector.ts       -- patches console.{log,info,warn,error,debug}
  clientLogForwarder.ts -- batches every 5s, durable IndexedDB queue
      | POST /v1/admin/client-logs (credentials: include, keepalive: true)
  FastAPI (admin_client_logs.py)
      | Loki-compat push (aiohttp)
  OpenObserve :5080 (stream: "client-console", job="client-console")
```

Playwright E2E runs use the same collector and queue, but when the page is loaded
with `#e2e-debug=...&e2e-token=...`, `clientLogForwarder.ts` sends the main queue
only to `POST /e2e/client-logs` with `X-E2E-Debug-Token`. It intentionally skips
the admin endpoint in E2E mode so admin test accounts do not produce browser CORS
errors while the test-only log capture path remains active.

### Forwarder Lifecycle

| Event                              | Action                                     |
|------------------------------------|--------------------------------------------|
| Login with `is_admin: true`        | `clientLogForwarder.start()`               |
| Session restore with `is_admin`    | `clientLogForwarder.start()`               |
| Logout                             | `clientLogForwarder.stop()` (drains first) |
| Session expiry                     | `clientLogForwarder.stop()`                |
| E2E debug hash detected            | `clientLogForwarder.startE2E()`            |

The `is_admin` flag comes from `/v1/auth/login` and `/v1/auth/session` responses, sourced from the Redis user profile cache. When admin status changes via `AdminMethods.make_user_admin()` / `revoke_admin_privileges()`, the cache key is deleted immediately.

### Batching

- Flush interval: 5 seconds
- Max batch size: 200 entries (the server accepts up to 200 per request)
- Admin warnings and errors wait for the next 5-second flush, so one interval sends one request; only E2E log capture sends a line at once when no flush is running
- Max batches per flush cycle: 25
- Durable IndexedDB queue (`openmates_admin_client_log_queue`) survives page refreshes

### Privacy

- Non-admin users: forwarder never starts. Logs stay in `logCollector` circular buffers; only sent on explicit issue submission.
- Messages sanitized client-side: API keys (`sk-api-*`), bearer tokens, and common sensitive fields redacted.
- OpenObserve endpoint never exposed to browser -- all pushes go through the backend proxy.

### Querying in OpenObserve

```sql
SELECT _timestamp, user_email, level, message
FROM "client-console"
WHERE _timestamp > NOW() - INTERVAL '1 hour'
ORDER BY _timestamp DESC
```

Stream labels: `job="client-console"`, `level`, `user_email`, `server_env`, `source="browser"`.

### Environment Variables

| Variable                  | Where   | Purpose                          |
|---------------------------|---------|----------------------------------|
| `OPENOBSERVE_ROOT_EMAIL`  | Backend | Basic auth for server-side push  |
| `OPENOBSERVE_ROOT_PASSWORD`| Backend | Basic auth for server-side push |

## Edge Cases

- If IndexedDB is unavailable (e.g., private browsing), falls back to a volatile in-memory queue.
- Transient backend proxy failures retain queued entries for the next flush cycle.
- Cookie-authenticated uploads rejected with 401 or 403 stop forwarding and discard authenticated queues. Session expiry stops uploads without sending a final batch; reload validates the restored session before restarting forwarding. Network errors and session-check 503 responses preserve offline access.

## Related Docs

- [Logging System](./logging.md) -- server-side logging architecture
- Server logs reach OpenObserve via Promtail (Docker socket + file discovery)
