# Your first request

<picture><source media="(prefers-color-scheme: dark)" srcset="../images/pages/dev-first-dark.webp"><img width="164" alt="First request" src="../images/pages/dev-first-light.webp"></picture>

Search the web from your own code. You do not need an account for this.

```bash
npm install openmates
```

```js
import { OpenMates } from "openmates";

const om = new OpenMates();
const result = await om.apps.web.search({
  requests: [{ query: "solar energy" }],
});
```

## Without an account <!-- user -->

<!-- auto: free-skills -->
- **14 skills** Search, weather and more <!-- skill -->
<!-- /auto -->
- **A free limit** Then you need a key <!-- time -->

## Read on <!-- book -->

- [JavaScript](js.md)
- [Python](python.md)
- [Keys, limits and errors](keys.md)

## In the code <!-- github -->

- [What must be true](../../specifications/architecture/app-skill-execution/specification.yml)
- [The JavaScript SDK](../../frontend/packages/openmates-cli/src/sdk.ts)
- [What works without an account](../../backend/shared/python_utils/anonymous_skill_policy.py)

Last checked against the code: 26 December 2026
