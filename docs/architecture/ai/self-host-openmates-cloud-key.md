# Self-hosted instances with an OpenMates cloud API key

Status: implementing (TASK-9405). Proposal: `docs/proposals/self-host-free-usage.md`,
option 3. Plan: `docs/plans/self-host-openmates-cloud-key/plan.yml`.

A self-hosted instance can store one OpenMates API key, created by its admin in
the official cloud (openmates.org > Settings > Developers > API keys). Every AI
step and app skill that has no local provider key then runs through that key and
is charged to the key owner's credits at the normal price. Own provider keys
(OpenRouter, TypeSafe, Mistral, ...) and local models stay fully supported and
always win over the cloud key.

## Routing design and trade-off

Two designs were considered (proposal, "What is missing", item 1):

| | (a) Hand the whole turn to the cloud | (b) One cloud call per model step (chosen) |
|---|---|---|
| Where the pipeline runs | cloud `ai.ask` | the instance, unchanged |
| Calls per message | 1 | 2-3 inference calls + 2-4 `decide` calls |
| Cost | one cloud pipeline | each call at catalog price, no nested pipeline |
| Instance features (memories, focus modes, local skills, Projects, embeds) | must be re-sent as context and mapped back from cloud events; local skills become client tools | unchanged: the local pipeline still owns them |
| Permission and encryption checks | partly move to the cloud for that mode | unchanged: they run where they run today |
| Cloud surface | full `ai.ask` with external context | one stateless model call, no tools executed in the cloud |
| Code touched | pipeline entry, streaming, tool loop, embeds | the existing route-rewrite seam (`self_host_routes.py`) plus one provider client |

**Chosen: (b).** It plugs into the same seam that already sends routes without a
key to OpenRouter, so the instance pipeline, its permission checks and its
encryption stay exactly as they are; only the transport of each model call
changes. The cloud side is a plain, stateless model call that executes no tools
and keeps no chat. The price is a few more HTTP round trips per message
(~50-150 ms each from a European host), which is acceptable next to model
latency. `/v1/chat/completions` is **not** used: without tools it runs the whole
cloud `ai.ask` pipeline, and calling it per step would nest pipelines.

### Pieces

1. **Cloud: `POST /v1/inference/chat/completions`** (developer API-key REST, API
   key only, no session). One model call through `call_main_llm_stream`, the same
   path `/v1/chat/completions` already uses for client-tool requests. Request and
   response are OpenAI chat-completions shaped (stream or not, tool definitions
   allowed, tools are returned to the caller, never executed).
   - Scope: app skill `ai:inference` (full-access keys pass, as everywhere).
   - Models: catalog text models with pricing only; unknown ids give 404.
   - Price: catalog token price via `calculate_total_credits`, minimum 1 credit.
   - Pre-check: a ceiling quote (request bytes as an upper bound of input tokens,
     plus `max_tokens`, capped by the model's output limit) must fit the account
     balance and the key's budget, or the call is refused with 402 before any
     provider is called. The final charge uses the real usage and is never above
     the quote.
   - Rate limit: per API key (not per IP, so a venue behind one IP still works).
   - Nothing is stored except the usage record that every API-key call leaves.
   - Gemini tool turns: a returned tool call carries Gemini's thought signature
     as `tool_calls[].extra_content.google` (`thought_signature`,
     `signature_provider`), the form Google's own OpenAI-compatible API uses.
     The instance stores it with the tool call and sends it back the same way;
     the cloud hands it to the Google client again. Without it Gemini refuses
     the answer that follows an app skill. Conversion:
     `backend/shared/python_utils/gemini_signature_wire.py`.
2. **Cloud: `GET /v1/api-key/status`**: balance of the key owner, the key's
   budget and remaining credits, and the key's scopes. Read-only, API key only.
3. **Instance: `openmates` host** in `backend/apps/ai/utils/self_host_routes.py`
   (`SECRET__OPENMATES_CLOUD__API_KEY`, Vault `kv/data/providers/openmates_cloud`;
   only the key's bearer part `sk-api-<bearer>` is stored and sent: the `.<suffix>`
   unwraps the owner's account key, so the CLI drops it on save and the backend
   drops it again before any request;
   the proposal's `SECRET__OPENMATES__API_KEY` would collide with the built-in
   `openmates` provider that needs no key).
   Precedence for a route whose own host has no key: OpenMates key, then
   OpenRouter key. A route is rewritten to `openmates/<provider>/<model>` and
   served by `llm_providers/openmates_cloud_client.py`.
4. **Instance: Jev decisions** go to the cloud's existing
   `POST /v1/apps/ai/skills/decide` as a third `JevDecisionClient` provider. Order:
   TypeSafe key, OpenMates key, OpenRouter key. Decisions are never answered by a
   general LLM through the cloud key.
   The instance's preprocessing batches use the internal decision format
   (structured instructions, long choice lists) and are larger than the public
   decide limits. The cloud therefore accepts a larger, still hard-capped body
   (`ai_decide_selfhost.py`: 100 questions, 128 KB, 40 options) only from an API
   key whose device was approved with access type `selfhost`; anonymous, session
   and other developer calls keep 16 questions, 16 KB and 16 options. Billing
   stays per token on the key. Later: shrink these requests by letting the cloud
   supply the standard app skill and focus mode lists, so the instance sends
   only what differs.
5. **Instance: remote app skills.** Skills whose providers all lack a local key
   run through `POST /v1/apps/<app>/skills/<skill>` (long-running ones polled via
   `GET /v1/tasks/<id>`) when they are on the remote-safe allowlist (stateless
   skills with external providers only; never skills that read instance data).
   The allowlist starts with `web:search` (`backend/shared/providers/openmates_cloud/remote_skills.py`).
   Only the skill's `requests` list leaves the instance, with every internal
   `_` field (user, chat, team, key and embed ids) removed. The hook sits in
   `BaseApp._dispatch_skill_with_class`, so the assistant, REST and workflow
   paths share it, and `apps.is_skill_available` offers the skill to the model
   when only the cloud can run it. A working local provider always wins.
   Results are embedded locally as for a local run. The cloud charges the key
   owner in real credits; the instance's own credit accounting for its users is
   unchanged (it is the admin's quota, not a second payment).
6. **Device approval.** The instance sends `X-OpenMates-SDK: selfhost` and a
   stable instance identity, so the approval survives IP changes. Every process
   (api, workers, the status helper) must send the same value, so it comes from
   `.env`, which all containers share: `OPENMATES_CLOUD_INSTANCE_ID` if set, else
   a one-way hash of the install's random `DIRECTUS_SECRET`. It is never derived
   from the key, and Vault cannot hold it (services may only read provider
   secrets there). The
   first call returns 403 until the admin approves the instance in Settings >
   Developers > Devices; the CLI explains this and waits.
7. **Balance display** in `openmates server ai status` and the self-host admin
   settings.

## Billing

- The key owner's account pays at the normal price. Every user of the instance
  spends the admin's credits; the per-key budget caps a runaway instance.
- The instance keeps recording usage locally without debiting (unchanged).
- Suggested key preset "Self-hosted instance": scopes `ai:inference`,
  `ai:decide` and the remote-safe skills; monthly budget 3,000 credits (~3 USD,
  ~80-100 messages).

### Free usage (proposed numbers, not built yet)

Free usage is only ever credits on an openmates.org account, never anonymous or
IP based (a venue shares one IP).

- **Gift codes** (exist today): workshop code of 1,500 credits per attendee
  (~40 messages); 100 attendees = at most 150 USD.
- **Starter grant** (needs a grant mechanism): 300 credits per verified account
  per month, global cap 300,000 credits (300 USD) per month, central off switch.

## Privacy

Chats, files, memories, accounts and encryption keys stay on the instance.
Each model, decision or skill request is processed by the OpenMates cloud the
same way as for openmates.org users and is not stored; only usage metadata
(model, tokens, credits) is kept for billing. This is the same trust boundary as
an OpenRouter key: whoever runs inference sees the prompt and the history sent
with it. It is not "fully private"; fully independent setups use own provider
keys or local models.

## Errors

| Cloud answer | Instance behaviour |
|---|---|
| 401 (revoked, expired, unknown key) | step fails with "The OpenMates API key was rejected (revoked or invalid). Replace it with `openmates server ai key openmates`." |
| 403 device not approved | "Approve this server in openmates.org > Settings > Developers > Devices." |
| 403 missing scope | names the missing scope |
| 402 balance or key budget | "Not enough OpenMates credits (balance or key budget)." |
| 429 | rate limited; the normal fallback chain may try another configured host |
