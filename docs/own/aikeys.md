# Connect an AI

<picture><source media="(prefers-color-scheme: dark)" srcset="../images/pages/own-aikeys-dark.webp"><img width="164" alt="Connect an AI" src="../images/pages/own-aikeys-light.webp"></picture>

One key is enough to start. You can add more later.

## Choose one <!-- secret -->

- **OpenRouter** One key for many models <!-- openrouter -->
- **Your OpenMates account** Still experimental <!-- openmates -->
- **Direct keys** Google, OpenAI, Anthropic and more <!-- ai -->

## Add or change it later <!-- settings -->

It asks for the key without showing it.

```bash
openmates server ai key openrouter
```

> **Note:** Whoever runs the model can read what is sent to it.

## Keys for skills <!-- skill -->

Some skills ask another company, and need its key. Without the key such a skill is not offered. All other skills work without one.

<!-- auto: skill-keys -->
- **Anthropic** Design (Create design), Videos (Generate) <!-- secret -->
- **Black Forest Labs** Images (Generate Draft) <!-- secret -->
- **Brave Search** News (Search), Videos (Search), Web (Search), Images (Search) <!-- secret -->
- **Companies House** Business (Company ownership) <!-- secret -->
- **Context7** Code (Get docs) <!-- secret -->
- **E2B** Code (Run), Code (Screenshot to HTML), Design (Embroidery), Videos (Generate), Images (Modify) <!-- secret -->
- **Edamam** Nutrition (Search Recipes) <!-- secret -->
- **ElevenLabs** Audio (Generate SFX), Audio (Generate speech) <!-- secret -->
- **fal.ai** Videos (Generate) <!-- secret -->
- **Geoapify** Maps (Search) <!-- secret -->
- **Google** Code (Screenshot to HTML), Design (Create design), Maps (Search), Videos (Generate), Images (Generate), Images (Modify), Music (Generate) <!-- secret -->
- **OpenAI** Design (Create design), Videos (Generate), Images (Generate) <!-- secret -->
- **OpenRegister** Business (Company ownership) <!-- secret -->
- **Recraft** Images (Generate), Images (Vectorize), Images (Generate Draft) <!-- secret -->
<!-- /auto -->

## Read on <!-- book -->

- [Use a local model](localai.md)

## In the code <!-- github -->

- [What must be true](../../specifications/architecture/self-host-cloud-key/specification.yml)
- [AI keys and models](../../frontend/packages/openmates-tui-native/src/server)

Last checked against the code: 26 December 2026
