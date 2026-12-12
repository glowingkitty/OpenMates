# Provider credit ledger

The local server administrator can enter a credit pool and associate it with the
credential slots that use it. The amounts are USD. Dates include a UTC offset.
The ledger keeps its monetary values in millionths of a dollar. The dashboard
balance and the total size of the grant are separate so a partly used grant can
still trigger percentage alerts.

Run these examples from the server's Compose project. The amounts and dates
are illustrative.

```sh
docker compose exec -T api python -m backend.scripts.provider_spend create-pool example-anthropic \
  --grant 200 --remaining 140 --expires-at 2027-01-31T23:59:59Z --monthly-grant 200
docker compose exec -T api python -m backend.scripts.provider_spend bind-key \
  anthropic example-anthropic --expires-at 2027-01-31T23:59:59Z
docker compose exec -T api python -m backend.scripts.provider_spend list
docker compose exec -T api python -m backend.scripts.provider_spend reconcile-pool example-anthropic 110
```

A managed pool starts with paid usage forbidden. Separate deployments use
separate ledgers. If their keys draw on the same provider account, divide the
grant across them and leave headroom for traffic outside OpenMates.

Anthropic documents historical usage and cost reporting. Subscriber grants
arrive shortly after payment and may expire on the subscription's billing
cycle. Check the console balance and enter only the allocation for this
deployment. [Anthropic usage and cost reporting](https://platform.claude.com/docs/en/manage-claude/usage-cost-analytics-api)
[Anthropic subscriber grants](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers)

Google documents AI Studio's Billing tab as the place to see Gemini Prepay
balances. Eligible Google Cloud credits may have a separate expiry from the
Gemini Prepay wallet. [Gemini billing](https://aistudio.google.com/docs/billing)

E2B documents metered sandbox usage and shows the balance in its console.
Its sandbox and team metrics APIs do not report the credit balance.
[E2B billing](https://docs.e2b.dev/billing)
[E2B API reference](https://docs.e2b.dev/api-reference/sandboxes/list-sandboxes)

For OpenRouter, optionally use `--balance-source openrouter` with an account
management key in Vault's `kv/data/providers/openrouter` entry under
`management_key`. The monitoring job reads the balance endpoint. OpenRouter
is excluded from the direct credit-routed chat path.
[OpenRouter credit balance API](https://openrouter.ai/docs/api/api-reference/credits/get-remaining-credits)

Set `OPENMATES_PROVIDER_SPEND_MANAGED_KEYS` to a comma-separated list of
managed slots, such as `anthropic,google_ai_studio,e2b`, after creating their
pool bindings. Activate automatic chat routing with
`OPENMATES_PROVIDER_CREDIT_ROUTING=1`. The model map and
`credit_routing.customer_price` are in `backend/apps/ai/app.yml`. The default
customer price policy is `normal_default`. Set `actual_model` only if you
intend to change the customer tariff.

For managed E2B, set `OPENMATES_E2B_MICROUSD_PER_SECOND_LIMIT` to the ceiling
for the largest template this server can launch. The guard reserves the whole
runtime before creation, resumption, or an extension. Confirm the provider
balance periodically to reconcile pessimistic holds. Allocate separately for
external tools and CI jobs that also spend on the provider account.
[E2B per-second rates](https://e2b.dev/pricing)

The daily operational monitoring job uses its configured email recipient and
the existing delivery ledger for credit thresholds, credit and key expiry,
supplier budgets, cost anomalies, and the Monday cost summary. Pending holds
are shown separately from reported spending. Use a provider-side spending cap
and disable unapproved automatic top-ups when using a console-entered balance.
