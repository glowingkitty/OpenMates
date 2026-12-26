# Write a documentation page

One page is one Markdown file in `docs/use`, `docs/how`, `docs/dev` or `docs/own`. The same file is the
page on GitHub and at <https://app.openmates.org/docs>. Its place, menu name and tint are in `docs/pages.yml`.
What the pages must do: [Specification](../../../specifications/features/online-docs/specification.yml).

## What a page looks like

```md
# Title

One or two sentences.

## A part <!-- icon -->

1. **First step** What to do. <!-- icon -->

- **Name** What it is | value <!-- icon -->

> **Note:** One thing to know.

## In the code <!-- github -->

- [What the file does](../../path/to/file)

Last checked against the code: 26 December 2026
```

- The word in the comment is the name of a picture in `frontend/packages/ui/static/icons`.
- Write short, plain sentences. Check each one against the code, and say what is only planned.
- Never call the storage of chats end-to-end encryption. The promises are in `shared/docs/privacy_promises.yml`.
- Name only skills and models that work on openmates.org.

## Numbers, lists and pictures

Numbers between `<!-- auto: name -->` or `<!-- number: name -->` come from the code. Do not type them by hand.
In `frontend/apps/web_app`:

| Command | What it does |
| --- | --- |
| `node scripts/docs-numbers.mjs --write` | Writes the numbers into the pages |
| `node scripts/docs-numbers.mjs --check` | Fails when a number is old |
| `node scripts/process-docs.js` | Reads all pages and reports mistakes |
| `node scripts/docs-pictures.mjs --shoot <address>` | Draws the pictures for GitHub from a running web app |

The page of a skill takes its texts from `frontend/packages/ui/src/i18n/sources/app_skills/<app>.yml`.
`<skill>.start` is the beginning of a message behind "Try it in OpenMates", in every language.
