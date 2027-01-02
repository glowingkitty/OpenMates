---
status: active
last_verified: 2026-12-26
key_files:
- frontend/apps/web_app/scripts/process-docs.js
- frontend/apps/web_app/scripts/vite-plugin-docs.js
- frontend/apps/web_app/src/routes/docs/+layout.svelte
- frontend/apps/web_app/src/routes/docs/+page.ts
- frontend/apps/web_app/src/routes/docs/[...slug]/+page.svelte
- frontend/apps/web_app/src/routes/docs/[...slug]/+page.ts
- frontend/apps/web_app/src/routes/docs/api/+page.svelte
- frontend/apps/web_app/scripts/docs-site.mjs
- frontend/apps/web_app/src/lib/docs/Frame.svelte
- frontend/apps/web_app/src/lib/generated/docs-site.json
- frontend/apps/web_app/static/generated/docs/
claims:
- id: arch-frontend-docs-web-app-behavior
  type: unit
  claim: Docs Web App is grounded in current source-of-truth files that parse or resolve successfully.
  source:
  - frontend/apps/web_app/scripts/process-docs.js
  - frontend/apps/web_app/scripts/vite-plugin-docs.js
  - frontend/apps/web_app/src/routes/docs/+layout.svelte
  - frontend/apps/web_app/src/routes/docs/+page.ts
  - frontend/apps/web_app/src/routes/docs/[...slug]/+page.svelte
  test:
    file: scripts/tests/test_architecture_behavioral_claims.py
    command: python3 -m pytest scripts/tests/test_architecture_behavioral_claims.py
    assertion: arch-frontend-docs-web-app-behavior
  verified: '2026-06-11'
- id: arch-frontend-docs-web-app-source-1
  type: static
  file: scripts/tests/test_architecture_static_claims.py
  assertion: arch-frontend-docs-web-app-source-1
  anchors:
  - type: file_exists
    path: frontend/apps/web_app/scripts/process-docs.js
- id: arch-frontend-docs-web-app-source-2
  type: static
  file: scripts/tests/test_architecture_static_claims.py
  assertion: arch-frontend-docs-web-app-source-2
  anchors:
  - type: file_exists
    path: frontend/apps/web_app/scripts/vite-plugin-docs.js
- id: arch-frontend-docs-web-app-source-3
  type: static
  file: scripts/tests/test_architecture_static_claims.py
  assertion: arch-frontend-docs-web-app-source-3
  anchors:
  - type: file_exists
    path: frontend/apps/web_app/scripts/docs-site.mjs
---

# Docs Web App

> The public documentation at `app.openmates.org/docs`: short pages with pictures, and a directory of all apps, skills and AI models with their prices.

## Why This Exists

Each page is one Markdown file in `docs/{use,how,dev,own}/`, readable on GitHub and drawn in the design of the app online. Everything else in `docs/` is for contributors: it stays in the repository, is excluded by `docs/.docsignore`, and its former online addresses redirect.

## How It Works

1. `docs/pages.yml` lists the sections and pages in order, with colour and former addresses.
2. `scripts/process-docs.js` calls `buildSite` in `scripts/docs-site.mjs`, which parses the pages into parts (steps, rows, notes, code) and fails on unknown icons, missing pages or broken links.
3. `scripts/docs-numbers.mjs` fills numbers and tables from the code. `--check` fails when a page is behind.
4. `scripts/docs-apps.mjs` and `scripts/docs-models.mjs` build the directory from `app.yml`, the provider files and `shared/config/pricing.yml`. A skill or model that visitors cannot use is left out.
5. The results are `src/lib/generated/docs-site.json`, `docs-apps.json`, `docs-models.json`, one JSON file per page, the Markdown copies under `static/docs/` and the search index. None of them is committed.
6. `vite-plugin-docs.js` runs the same steps again when a page changes during development.

The components are in `src/lib/docs/`: the frame with menu and search, the tiles, and `pictures.ts` with the picture of each page. `scripts/docs-pictures.mjs --shoot <url>` photographs the same pictures for GitHub.

## Related Docs

- [How to write a page](../../contributing/guides/online-docs.md)
- [Web App Architecture](./web-app.md)
