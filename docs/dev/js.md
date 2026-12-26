# JavaScript

<picture><source media="(prefers-color-scheme: dark)" srcset="../images/pages/dev-js-dark.webp"><img width="164" alt="JavaScript" src="../images/pages/dev-js-light.webp"></picture>

For Node and TypeScript. Every skill is a typed function.

```bash
npm install openmates
```

```js
import { OpenMates } from "openmates";

const om = new OpenMates({ apiKey: MY_KEY });

await om.chats.send("Summarise these notes");
```

## Is the chat saved? <!-- chat -->

Not by default. Add `saveToAccount: true` to save it. For that you need a key.

## All functions <!-- text -->

A complete list, made from the code: [SDK reference](../user-guide/developers/sdk-reference.md)

## In the code <!-- github -->

- [What must be true](../../specifications/architecture/app-skill-execution/specification.yml)
- [The JavaScript SDK](../../frontend/packages/openmates-cli/src/sdk.ts)

Last checked against the code: 26 December 2026
