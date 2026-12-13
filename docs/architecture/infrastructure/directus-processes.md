# Directus processes

The CMS container starts Directus with PM2 (`ecosystem.config.cjs` of the base
image). `PM2_INSTANCES`, set from `DIRECTUS_PROCESSES` in the compose files,
chooses how many Node processes serve the CMS port in cluster mode.

- One process serves every Directus request of the stack. Under an edit turn
  it handles about 250 requests every 5 seconds, so transactions that take
  20 ms alone wait up to 0.6 s. A second process halves that queue.
- Measured in the isolated warm-edit benchmark (same code, 13 Dec 2026):
  one process used 320 MiB (peak 443 MiB), two processes 476 MiB (peak
  635 MiB), about +160 MiB at rest. Save transactions fell from 20-673 ms to
  9-180 ms and the edit was saved after 3.0-3.4 s instead of 4.3-5.1 s.
- Several processes share their bus, locks and schema invalidation through
  Redis: Directus switches to Redis as soon as a `REDIS_*` setting is present.
  Dev, production and the self-hosted stacks already set one for the cache.
- Background work of our extensions runs once, in PM2 process 0
  (`NODE_APP_INSTANCE`): the `chat-sync` and `project-task-sync` commit
  listeners and the chat-sync retention pruning. PM2 restarts a crashed
  process under the same number, so the owner never changes.
- Extensions keep no other shared in-memory state; anything a request needs
  from another request is in PostgreSQL. A per-process cache (for example the
  routing-proof schema check) may only remember facts that every process
  would read the same way.
- Self-hosting Lite keeps one process (`DIRECTUS_PROCESSES` defaults to 1 in
  `docker-compose.selfhost.yml`) to stay within its memory budget.
- Isolated CI follows the candidate source: `scripts/ci_environment.py` reads
  the default of `DIRECTUS_PROCESSES` from the source's
  `backend/core/docker-compose.yml` and, for more than one process, connects
  the CMS to the stack's Redis and raises its memory limit.
