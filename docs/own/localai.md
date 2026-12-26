# Use a local model

<picture><source media="(prefers-color-scheme: dark)" srcset="../images/pages/own-localai-dark.webp"><img width="164" alt="Local models" src="../images/pages/own-localai-light.webp"></picture>

The answer can come from your own machine. This is still experimental.

1. **Start the model** Ollama, llama.cpp, vLLM or LM Studio. <!-- server -->
2. **Add it** OpenMates tests it before saving. <!-- plus -->
3. **Choose it** In the model settings. <!-- ai -->

```bash
openmates server ai models add
openmates server restart
```

> **Note:** Titles, checks and preparation still need a cloud key. So it is not fully offline yet.

## In the code <!-- github -->

- [What must be true](../../specifications/features/ai-model-routing/specification.yml)
- [AI keys and models](../../frontend/packages/openmates-tui-native/src/server)

Last checked against the code: 26 December 2026
