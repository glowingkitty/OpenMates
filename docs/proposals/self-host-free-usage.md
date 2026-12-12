# Proposal: usable AI for self-hosted instances at minimal cost and setup

Status: for discussion, nothing implemented. Written 2026-12-04 against the
current `dev` code. Live OpenRouter data was read the same day.

## TL;DR

| | 1. Free OpenRouter models | 2. Free allowance from the official cloud | 3. OpenMates API key (user's own credits) |
|---|---|---|---|
| User setup | OpenRouter account + key (no top-up) | Nothing, or one "connect" click | openmates.org account, credits, API key, approve device |
| Cost to user | 0 | 0 | normal price (~3-4 ct/message) |
| Cost to us | 0 | ~0.03-0.04 USD per message we give away | none (we earn the normal margin) |
| Quality | weak: low-tier models, unreliable tool calls | full (same pipeline as the cloud) | full |
| Reliability | 50 req/day per key, 20/min, single provider per model, churn | as good as our cloud, but capped | as good as our cloud |
| Privacy | prompts go to free providers that may log or train | prompts go to OpenMates cloud transiently | prompts go to OpenMates cloud transiently |
| Chats/files/accounts stay local | yes | yes | yes |
| Jev / decision steps | no free Jev; needs a substitute model or a few cents of credit | runs in the cloud | runs in the cloud |
| Effort (days) | 2-3 | 6-9 | 5-8 (LLM only), +4-6 for app skills |
| Fit for 40C3 (27 Dec) | poor: 50 req/day and shared NAT per key is fine, but weak answers and tool calls fail on stage | good if we fund an event budget; must not key on the venue's single IP | good with workshop gift codes; most setup steps of all |

**Recommendation:** make **option 3 (OpenMates API key)** the default
"no provider account needed" path, and fund the workshop by handing out
**gift card codes** that attendees redeem on openmates.org. Keep the existing
**own OpenRouter key** path as the sovereignty-first alternative. Option 1
(free OpenRouter models) is rejected: Marco decided on 12 Dec 2026 that
OpenMates offers no free models, not even as an opt-in trial. Option 2 is option 3
with a free starter allowance attached to the account, so it should be built as
a credit grant on top of option 3, not as a separate anonymous channel.

## Current architecture (what every option must fit)

- **Deployment mode.** `backend/core/api/app/utils/server_mode.py` resolves
  `self_host` or `official_cloud` and fails closed to `self_host`. Billing,
  payments, anonymous free usage and teams billing exist only on a verified
  official cloud (`backend/core/api/main.py:1375-1412`).
- **Credits on self-host.** Usage is recorded, nothing is debited, and no
  balance check runs (`billing_service.py:628-633`). A self-hosted user with
  zero credits can chat (Specification assertion
  `self-hosting-zero-credits-can-send`). The instance operator pays the AI
  provider directly.
- **AI steps per message** (`backend/apps/ai/app.yml:373-410`):
  - decision, safety, prompt-injection and import checks: `typesafe/jev-1.14`
    (Jev, TypeSafe's bounded typed-decision model; direct TypeSafe host,
    OpenRouter `typesafe/jev-1.14` as the fallback host; 0.042 USD per 1M
    input tokens, output free);
  - preprocessing and utility text (title, suggestions):
    `google/gemini-3.5-flash-lite`;
  - main answer: `google/gemini-3.8-flash` (simple and complex use the same
    model by default).
- **OpenRouter-only self-host path.** `backend/apps/ai/utils/self_host_routes.py`
  rewrites every route whose host has no credential to the same logical model on
  OpenRouter (or a stated substitute, e.g. Mercury 3 to Gemini 3.5 Flash Lite).
  It runs only off the official cloud and only when an OpenRouter key exists.
  With one OpenRouter key every step works; `docs/self-hosting/setup.md`
  estimates 3-4 US cents per message including the internal steps.
- **Local models.** Any OpenAI-compatible server (Ollama, llama.cpp, LM Studio,
  vLLM) can answer (`llm_providers/local_openai_compatible.py`), but internal
  steps still need a cloud key, small models fail at tool calls, and an 8 GB
  laptop has no memory left for a model next to OpenMates Lite (~2.5 GB at rest).
- **What a key does not cover today.** Web search needs a Brave key; image
  generation and most app skills need their own provider keys.
- **Developer API on the official cloud.**
  - `POST /v1/chat/completions` and `GET /v1/models`
    (`routes/openai_compat.py`): OpenAI-compatible, charged in credits. It runs
    the cloud's `ai.ask` pipeline with OpenMates apps disabled and passes
    client tool calls back to the caller.
  - `/v1/apps/<app>/skills/<skill>` (`routes/apps_api.py`): every app skill,
    charged per skill, rate limited per route (60/min GET, 30/min POST,
    10/min generate).
  - `/v1/apps/ai/skills/decide`: Jev typed decisions.
  - API keys have scopes (apps all/selected, skills), per-key credit budgets
    (daily/weekly/monthly/lifetime), and device approval: a new machine or IP is
    registered unapproved and gets HTTP 403 until the user confirms it in
    Settings > Developers > Devices (`utils/api_key_auth.py`).
- **Anonymous free usage on the official cloud.** `/v1/anonymous/chat/stream`,
  `/v1/anonymous/apps/ai/skills/decide`
  (`routes/anonymous.py`, `services/anonymous_free_usage_service.py`).
  Hard caps per public IP and installation identity: 400 credits per identity
  per day, 3,000 per day, 15,000 per week and 60,000 per month for the whole
  service (1 credit = 0.001 USD). It creates no saved chats.
- **Encryption.** Chats are encrypted on the client; the server stores
  ciphertext. For inference the server decrypts transiently in memory and never
  persists the plaintext (`docs/architecture/core/encryption-architecture.md`).
  Whoever runs inference (OpenRouter, a provider, our cloud) therefore sees the
  plaintext of the prompt and the chat history sent with it. None of the three
  options changes that boundary; they only change who that party is.

## Option 1: free OpenRouter models

> Rejected (Marco, 12 Dec 2026): no free models. Kept only as the analysis behind that decision.

### What exists today (live, 2026-12-04)

Source: `https://openrouter.ai/api/v1/models`, filtered to zero prompt and
completion price, plus each model's `/endpoints`.

| Model | Context | Tools | Image in | Single provider | AA intelligence index |
|---|---|---|---|---|---|
| `openrouter/free` (router to a random free model) | 200k | yes | yes | n/a | n/a |
| `nvidia/nemotron-3-ultra-550b-a55b:free` | 1M | yes | no | NVIDIA (trial terms) | 12 |
| `nvidia/nemotron-3.5-super-vl:free` | 1M | yes | yes | NVIDIA | 14 |
| `nvidia/nemotron-3.5-lightning:free` | 1M | yes | no | NVIDIA | 6 |
| `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free` | 256k | yes | yes | NVIDIA | n/a |
| `google/gemma-4-31b-it:free` | 262k | yes | yes | Google AI Studio | 4 |
| `google/gemma-4-26b-a4b-it:free` | 262k | yes | yes | Google AI Studio | 4 |
| `baidu/ernie-5.5-flash-preview:free` | 1M | yes | no | Baidu (HQ China) | n/a |
| `particle-ai/particle-1:free` | 1M | yes | yes | Particle AI | n/a |
| `liquid/lfm-3-1.7b:free` | 262k | yes | no | Liquid | 6 |
| `scaledown/toolcall:free` | 1M | yes | no | ScaleDown | n/a |
| `recursive/flint-v1.1:free` | 262k | yes | no | Recursive | n/a |

- Only 12 free models plus the router remain, far fewer than in earlier years.
  Four of them were added in the last six weeks, so the list changes often.
- **There is no free Jev, and no free Gemini 3.5 Flash Lite or 3.8 Flash.**
- "Tools: yes" is what each model advertises. We have no benchmark of their
  tool-call reliability, and the intelligence index of every free model is low.

### Limits

From `openrouter.ai/docs/api-reference/limits`:

- 20 requests per minute on free models.
- 50 free-model requests per day per account if it bought less than ~10 USD of
  credits in total, 1,000 per day after that. The day resets at UTC midnight.
- One OpenMates chat message makes about 4-6 LLM calls (decision, preprocessing,
  answer, safety, title and suggestions), so **50 requests ≈ 8-12 messages per
  day per OpenRouter account**.
- The limits are per account, not per instance user: a family instance sharing
  one key shares those 50 requests.
- A key is required, but the account needs no balance. A negative balance can
  return 402 even on free models.

### Overload behaviour

- Every free model currently has **exactly one provider endpoint**, so
  OpenRouter has no other provider to fall back to.
- Overload shows as HTTP 429: either our account limit or "rate-limited
  upstream" (`error.metadata.provider_code`). Mid-stream it arrives as an SSE
  error event.
- `openrouter/free` picks a random free model with the needed capabilities.
  That is more available, but answers and tool behaviour vary from message to
  message and latency rises at peak times.
- Our pipeline would need a fallback chain of `:free` ids and a clear message
  ("the free model is busy, try again or add credit") rather than an endless
  retry loop.

### Training and logging (must be stated in the UI and docs)

- OpenRouter logs nothing by default, but has separate account toggles that
  allow routing **free** requests to providers that may retain or train on
  prompts. With the toggle off, free models can fail with "no endpoints".
- The current free providers are NVIDIA (trial terms of service), Google AI
  Studio (the unpaid Gemini API tier lets Google use inputs to improve
  products, with human review), Baidu (headquartered in China), and several
  small or new US providers.
- Per-endpoint training flags were not in the public API response. **Assume
  every free model may log and train on prompts** until we check each
  provider's terms.
- Proposed UI copy, shown before the free mode is turned on and as a badge on
  every chat answered by a free model: "Free models are run by third parties
  that may store your messages and use them to train AI. Don't use free mode
  for anything private." The admin setting needs the same text.

### Can Jev and the decision steps run free?

- Not as Jev: it has no `:free` variant, so routing it needs a key with
  credit. Jev is very cheap: about 0.04 USD per million input tokens, roughly
  0.01 ct per message.
- Substitutes are possible:
  - **(a) Run decisions on a free model** (e.g. Gemma 4 26B A4B with
    structured output). This lowers safety and prompt-injection quality on
    exactly the free, untrusted path, so I advise against it.
  - **(b) Send decisions to the official cloud's anonymous `decide` endpoint.**
    It is free for the user, but costs us per message and sends the decision
    input to our cloud.
  - **(c) Require 1-2 USD of OpenRouter credit for the decision steps only.**
    Then the setup is not "free" any more.
- (c) has a side effect: an account that has bought ≥10 USD gets 1,000 free
  requests per day, which makes option 1 actually usable. That route is then
  "free answers, paid account".

### Setup steps (user)

1. Create an OpenRouter account and a key. No top-up.
2. Allow free endpoints that may train, in OpenRouter's privacy settings.
3. `openmates server ai key openrouter` and choose "free models only".
4. Accept the training warning.

### Our cost and risk

- Cost: zero money.
- Risk to reputation: "OpenMates is dumb" first impressions, and failed web
  search and other tool calls.
- Privacy optics: the product recommends training-enabled providers.
- Maintenance: free model ids disappear without notice. We need a live lookup
  of `:free` models, not a hard-coded list.

### Effort: 2-3 days

- Free-mode flag and model chain substitution in `self_host_routes.py`.
- Live `:free` discovery with a fallback chain.
- 429 handling and the user-facing message.
- Decision-step policy (one of a/b/c above).
- UI and docs warning, CLI prompt, E2E on the OpenRouter-only path.

### 40C3 fit: poor

- 50 requests per attendee account covers only 8-12 messages, and each attendee
  needs their own OpenRouter account anyway.
- Answer quality and tool use would be on display in front of a room.
- Asking a privacy-minded CCC audience to tick "allow training on my prompts"
  is a bad message.

## Option 2: free allowance from the official OpenMates cloud

### Idea

The instance is treated as one device and account on openmates.org and gets a
small daily allowance for its AI steps. Chats, files and accounts stay on the
instance.

### How it would authenticate

- **Not anonymous.** The existing anonymous free usage keys on public IP plus
  an installation identity. Both are trivial to fake for a server: anyone
  can spin up thousands of "instances". At a venue, every attendee is behind
  one NAT IP, so the per-IP cap stops the whole room after a few people.
- **Instead:** the instance admin links one openmates.org account with an
  OAuth-style device flow. The CLI shows a code, the admin approves it in
  openmates.org > Settings > Developers > Devices, and the cloud mints a
  scoped API key (scopes `ai.ask` and `ai.decide`, plus an optional skill
  list) with a per-key budget. That is exactly the API key, scope, budget and
  device-approval machinery that already exists.
- The free allowance is then simply **credits granted to that account**: a
  monthly starter grant or an event gift code. **This makes option 2 a special
  case of option 3**: same transport, same code, the only difference is who
  pays for the credits.

### Abuse and rate limits

- One allowance per verified openmates.org account, not per instance. Account
  signup already has its own abuse controls (email verification and payment
  gating on the cloud).
- Per-key budget enforced by `require_api_key_budget_for_charge`. Existing
  route limits apply (30/min POST).
- Add a global monthly cap on granted free credits, like the anonymous caps,
  so the worst case is bounded.
- Revocation: the admin revokes the key or device; we can disable grants
  centrally.

### Cost to us

- About 0.03-0.04 USD per message (supplier cost, before margin).
- Example grant of 300 credits per month (~10 messages): at most ~0.30 USD per
  linked account per month. 1,000 active linked instances ≈ 300 USD per month
  worst case. The global cap bounds this.
- Workshop, 100 attendees × 30 messages ≈ 100 USD.

### Data that leaves the instance

For each AI step, the cloud receives the decrypted prompt: the current message,
the chat history the pipeline sends as context, and tool results. It processes
them transiently like any cloud chat (no saved chat, no embed; usage metadata is
recorded for billing). The cloud's providers (Google, TypeSafe, ...) see the
same as they do for cloud users. Chats, files, memories, accounts and
encryption keys stay on the instance; the cloud never gets chat keys. It is the
same trust model as option 1, with OpenMates instead of a free third party as
the receiver, and no training.

### Effort: 6-9 days

- Option 3's 5-8 days.
- Device-flow linking of an instance: 1-2 days, partly the existing device
  approval.
- Credit grant mechanism with a global cap: 1 day.
- Abuse review and Specification.

### 40C3 fit: good, if it is just option 3 with a gift code

As an anonymous IP-based allowance it would fail at the venue: one NAT IP, and
the service-wide anonymous cap is 3,000 credits (~3 USD) per day.

## Option 3: OpenMates API key inside self-hosting

### Idea

The instance has one new provider, `openmates` (key `SECRET__OPENMATES__API_KEY`).
LLM steps, and optionally app skills, go to `api.openmates.org` and are charged
to the key owner's credits at the normal price. Chats, files and accounts stay
local.

### What the API already supports

- `POST /v1/chat/completions` with catalog models, streaming, client tool calls
  and credit charging. The self-host pipeline already emits OpenAI-style
  requests, so this is the natural transport.
- `/v1/apps/ai/skills/decide` for Jev decisions.
- `/v1/apps/<app>/skills/<skill>` for search, images and every other skill, each
  charged and rate limited.
- Scopes, per-key credit budgets, device approval with email and WebSocket
  notice, and revocation.

### What is missing

1. **A raw per-step inference mode.** `/v1/chat/completions` runs the full
   cloud `ai.ask` pipeline (its own Jev checks, preprocessing, model choice)
   rather than one plain model call. The self-host pipeline would call it 4-6
   times per message and pay for nested pipelines. Two ways out:
   - **(a) Delegate the whole turn.** The instance sends one request per
     message, and the cloud runs decisions, preprocessing, answer and safety
     once. Skills the instance runs locally go as client tools. Cheapest,
     and the same quality as the cloud; but the instance's own pipeline steps
     are skipped for that mode.
   - **(b) Add a "single model call" flag** for API keys with an
     `ai.inference` scope: plain model call at the catalog price, no nested
     steps.

   I recommend (a) for chat and (b) only if we want local pipelines to stay in
   control.
2. **An `openmates` host in `self_host_routes.py`** so every route without a
   local credential is rewritten to the OpenMates API, in the same place the
   OpenRouter rewrite lives. Precedence: a local provider key first, then
   OpenMates, then OpenRouter, or as the admin chooses.
3. **Remote app skills.** A generic "skill via OpenMates API" provider so
   search, images and other skills work without Brave or image keys. Skills
   already have one REST shape, so this is one adapter plus result-to-embed
   mapping. Long-running skills need task polling.
4. **Device approval UX.** The self-host server's first call returns 403 until
   the user approves the device on openmates.org. The CLI must explain this
   and wait (`openmates server ai key openmates` → "approve this server in
   Settings > Developers > Devices").
5. **Usage display.** Show the cloud credit balance and spend in the self-host
   settings, read from the key, so users understand they pay.
6. **Specification + E2E.** Self-host instance with only an OpenMates key: chat,
   web search and image generation work on the real stack.

### Pricing and credit flow

- The user buys credits on openmates.org, or redeems a gift card.
- The self-host instance records usage locally without debiting (as today).
- The cloud debits the key owner's credits at the normal price (supplier cost
  plus margin, `cost_plus_pricing.py`).
- One message ≈ 30-40 credits (0.03-0.04 USD). The per-key budget caps a
  runaway instance.
- No new billing code: the existing `charge_credits_via_internal_api` path
  already serves API keys.

### Privacy story

- Same as option 2: the decrypted prompt and context reach our cloud
  transiently; nothing is stored as a chat; providers see what they see for
  cloud users; nothing trains.
- Chats, files, accounts, memories and keys stay on the instance.
- Honest framing: "Your data lives on your server. Each AI request is processed
  by the OpenMates cloud the same way as for openmates.org users, and is not
  stored." Fully sovereign remains possible: use own provider keys or local
  models.

### Setup steps (user)

1. Sign up at openmates.org and buy credits or redeem a gift code.
2. Settings > Developers > API keys: create a key (preset "self-hosted
   instance": scopes `ai` + selected skills, monthly budget).
3. `openmates server ai key openmates`.
4. Approve the device when the email arrives.
5. Restart.

A future device flow can shrink this to "run the command, click approve".

### Our cost and risk

- Cost: none; we earn the margin.
- Risk:
  - load on our cloud from instances;
  - a new public-facing use of the API (already rate limited and budgeted);
  - support questions about device approval;
  - "self-hosted but depends on openmates.org" criticism, answered by keeping
    own-key and local paths first-class.

### Effort

- 5-8 days for LLM steps: whole-turn delegation, routing, CLI command,
  device-approval UX, balance display, Specification, E2E.
- +4-6 days for remote app skills (search, images, long-running polling).

### 40C3 fit: good

- No provider accounts, works behind one NAT (keys, not IPs), full quality
  including Jev and tool use.
- The cost is bounded by the gift codes we hand out.
- The longest setup of the three (account + key + approval), but every step is
  on openmates.org, which the workshop can show live.
- The 8 GB laptops are unaffected: all inference is remote.

## Comparison: workshop logistics (27 Dec, many attendees, 8 GB laptops)

| | Own OpenRouter key (today) | Option 1 | Option 2/3 with gift codes |
|---|---|---|---|
| Attendee prerequisites | OpenRouter account, 5 USD card payment | OpenRouter account | openmates.org account (gift code, no card) |
| Works behind one venue IP | yes | yes (per account limits) | yes |
| Web search / images | need Brave / image keys | no | yes (if remote skills land) |
| Ready by 27 Dec | yes | yes | LLM steps: tight but feasible (5-8 days); skills: unlikely |

The default for 27 Dec stays **own OpenRouter key**, the path that works today.
Option 3 joins it if it passes E2E by about 20 Dec; gift codes then remove the
card payment.

## Recommendation

1. **Default:** option 3, OpenMates API key, LLM steps via whole-turn delegation.
   One key, full quality, users pay the normal price, data stays local except
   transient inference.
2. **Free starter:** no anonymous channel. A small monthly credit grant or
   event gift codes on the openmates.org account (option 2 built on option 3),
   with a global cap.
3. **Fallbacks:**
   - own provider keys (OpenRouter today, others as before) for full sovereignty
     over the provider choice;
   - local models for the answer;
   - option 1 free models only as an opt-in "trial" mode with the training
     warning and a free-tier decision substitute, never as the default.
4. **40C3:** ship the OpenRouter-key path as planned. Build option 3 (LLM
   steps) now. If it is green in CI by about 20 Dec, offer gift codes as the
   no-card alternative.

## Decisions for Marco

1. **Default path:** make the OpenMates API key (option 3) the recommended
   setup for self-hosters, with own provider keys as the sovereign alternative?
   Recommendation: yes.
2. **Free usage model:** per-account credit grants and gift codes (bounded,
   abuse-resistant) instead of an anonymous per-instance allowance?
   Recommendation: grants and gift codes. Decided (Marco, 12 Dec 2026): no new
   grant or gift-code system; self-hosters redeem an existing gift card on their
   openmates.org account and the API key uses those credits.
3. **Cloud transport:** delegate the whole turn to the cloud (cheaper, cloud
   quality), or add a single-call inference scope so local pipelines stay in
   control? Recommendation: whole turn first.
4. **Free OpenRouter models:** offer them at all, given that every current free
   provider may log or train on prompts? Decided (Marco, 12 Dec 2026): no.
   OpenMates offers no free models, not even as an opt-in trial.
5. **40C3 budget:** fund gift codes for attendees (≈100 USD for 100 people × 30
   messages), and is option 3 a workshop goal or a stretch?
   Recommendation: stretch; the OpenRouter-key path stays the workshop default.

## Sources

- Code:
  - `backend/apps/ai/utils/self_host_routes.py`
  - `backend/apps/ai/app.yml:373-410`
  - `backend/providers/typesafe.yml`
  - `backend/core/api/app/utils/server_mode.py`
  - `backend/core/api/app/services/billing_service.py:628-633`
  - `backend/core/api/app/routes/openai_compat.py`
  - `backend/core/api/app/routes/apps_api.py`
  - `backend/core/api/app/utils/api_key_auth.py`
  - `backend/core/api/app/services/api_key_authorization.py`
  - `backend/core/api/app/services/anonymous_free_usage_service.py:29-32`
  - `backend/shared/python_utils/billing_utils.py` (`USD_PER_CREDIT`)
- Docs:
  - `docs/self-hosting/setup.md`
  - `docs/architecture/apps/rest-api.md`
  - `docs/architecture/core/encryption-architecture.md`
- OpenRouter (read 2026-12-04):
  - `https://openrouter.ai/api/v1/models`
  - `https://openrouter.ai/api/v1/models/<id>/endpoints`
  - `https://openrouter.ai/api/v1/providers`
  - `https://openrouter.ai/docs/api-reference/limits`
  - `https://openrouter.ai/docs/features/privacy-and-logging`
  - `https://openrouter.ai/docs/guides/routing/routers/free-models-router`
- Unverified: per-endpoint training flags of the free providers (not exposed in
  the public API), and real tool-call reliability of the free models (no
  benchmark found; needs our own run before any free mode ships).
