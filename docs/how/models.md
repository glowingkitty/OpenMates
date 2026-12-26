# Which AI answers

<picture><source media="(prefers-color-scheme: dark)" srcset="../images/pages/how-models-dark.webp"><img width="164" alt="AI models" src="../images/pages/how-models-light.webp"></picture>

OpenMates looks at your question and picks a model that fits. You can also choose one.

1. **How hard is it?** Four levels, from simple to very demanding. <!-- insight -->
2. **A model is chosen** Your saved choice comes first, as long as that model is available. <!-- ai -->
3. **If it is not available** The next one takes over. <!-- reload -->

## Where your text goes <!-- server -->

The country is the place where your text is processed first, not the home of the company. Models from China never run on servers in China. If a server does not answer, another one can take over, also in another country. Small helper models in the USA can read your message too, for example to pick the right tool.

## The current list <!-- coins -->

The number says about how many words a model writes for 1 €. An email has about 150, a novel 90,000. Strong models usually cost more. The list comes straight from the code.

<!-- auto: all-models -->
- **Claude Fable 5.2** 🇺🇸 USA | 15,000 words <!-- anthropic -->
- **GPT-6 Astra** 🇺🇸 USA | 11,000 words <!-- openai -->
- **Claude Opus 5.6** 🇺🇸 USA | 26,000 words <!-- anthropic -->
- **GPT-6.1 Sol** 🇺🇸 USA | 53,000 words <!-- openai -->
- **Gemini 3.8 Flash** 🇺🇸 USA | 68,000 words <!-- google -->
- **Mistral Large 4** 🇫🇷 France | 240,000 words <!-- mistral -->
- **GLM 5.3** 🇫🇷 France | 120,000 words <!-- zai -->
- **DeepSeek V4.1 Flash** 🇫🇷 France | 420,000 words <!-- deepseek -->
- **Claude Sonnet 5.6** 🇺🇸 USA | 53,000 words <!-- anthropic -->
- **GPT-5.6 Terra** 🇺🇸 USA | 45,000 words <!-- openai -->
- **Gemini 3.5 Flash** 🇺🇸 USA | 56,000 words <!-- google -->
- **Claude Haiku 5.5** 🇺🇸 USA | 1 million words <!-- anthropic -->
- **GPT-6 Luna** 🇺🇸 USA | 1 million words <!-- openai -->
- **Gemini 3.5 Flash-Lite** 🇺🇸 USA | 200,000 words <!-- google -->
<!-- /auto -->

[All models, their prices and all their servers](https://app.openmates.org/docs/models)

## In the code <!-- github -->

- [What must be true](../../specifications/features/ai-model-routing/specification.yml)
- [How a model is chosen](../../backend/apps/ai/processing/model_routing.py)
- [Which servers are allowed](../../backend/shared/python_utils/server_policy.py)
- [All models](../../backend/providers)

Last checked against the code: 26 December 2026
