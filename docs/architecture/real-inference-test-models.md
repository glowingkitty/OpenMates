# Real-inference test models

Owner rule (21 Dec 2026): every test that calls a real model uses one of two
tiers from one setting. Our test credits are on Anthropic's own platform, so both
tiers run on the Anthropic API directly.

| Tier | Model | Host | Use for |
|---|---|---|---|
| `simple` | Claude Haiku 5.5 (`anthropic/claude-haiku-5-5`) | `anthropic` (Anthropic API) | most specs: chat replies, skills, focus modes, voice |
| `complex` | Claude Sonnet 5.6 (`anthropic/claude-sonnet-5-6`) | `anthropic` (Anthropic API) | agentic coding, Project agents, multi-step browse proofs |

## The setting

`backend/shared/testing/real_inference_models.json` is the only place the models
are named. Each tier is one line with `provider` (the catalog file
`backend/providers/<provider>.yml`), `model` (the catalog model id) and `host`
(the server id inside that model entry). Changing a model or host is a one-line
change there.

Readers:

- Playwright specs: `realInferenceModel('simple' | 'complex')` in
  `frontend/apps/web_app/tests/helpers/real-inference-model.ts`. It returns the
  mention query, the `@Name` mention for CLI prompts, the display name, the
  `generated-by` matcher and the direct-call log pattern. The catalog supplies
  the names, and the helper throws if the host is not in the catalog.
- Backend and tooling tests: `backend/shared/testing/real_inference_models.py`
  (`real_inference_model(tier)`, `load_real_inference_models()`).
- AI routing (`backend/apps/ai/utils/llm_utils.py`): in a real-inference CI stack
  (`OPENMATES_CI_REAL_INFERENCE=1`) a tier model resolves only to its pinned
  host, with no fallback servers and no implicit OpenRouter route. If the
  catalog lacks that host, routing raises `RealInferenceModelConfigError` and
  the test fails. Routing outside that stack is unchanged.
- CI (`.github/workflows/isolated-tests.yml`, `scripts/ci_environment.py`) and
  E2B runs read the same file from the checkout.

## Overrides

`OPENMATES_TEST_MODELS` holds a JSON object with some or all tiers, for example
`{"simple": {"provider": "anthropic", "model": "claude-haiku-5-5", "host": "anthropic"}}`.
It overrides the file for one run. The GitHub repository variable of the same
name overrides it for every isolated CI job, including the backend containers.
Leave it empty to use the file.

## Rules

- A real-model spec picks a tier and nothing else. Never hard-code a model
  string, and never use Gemini, Mercury or another model, unless the test is
  about that provider (`real-inference-gemini-chat.spec.ts`,
  `mercury3-model-picker.spec.ts`, image-model checks).
- Mocked and replayed turns (`TEST_MOCK`/`TEST_LIVE_MOCK` markers) and billing
  fixtures that use a model id only as data keep their ids.
- A billing or credit error means the Anthropic test credits are used up.
  Report it; do not switch to another model or host.
- Proofs assert the persisted reply's `generated-by` matches the tier's model,
  and `readModelProviderReceipt()` shows direct calls with no OpenRouter request.

Known gap: the CLI terminal UI and web voice-processing specs that run in the
Codex lanes still use Mercury 3, because those lanes hold only their own keys.
