# REST

<picture><source media="(prefers-color-scheme: dark)" srcset="../images/pages/dev-rest-dark.webp"><img width="164" alt="REST" src="../images/pages/dev-rest-light.webp"></picture>

For every other language. One address for each skill that is open to REST.

```http
POST https://api.openmates.org/v1/apps/web/skills/search
Authorization: Bearer FIRST_PART_OF_YOUR_KEY
Content-Type: application/json

{ "requests": [{ "query": "solar energy" }] }
```

> **Note:** A key has two parts with a dot between them. Send only the part before the dot. The part after it opens your saved chats: never send it to a server.

## Try it <!-- coding -->

Each skill has a form that sends a real request. Choose Authorize there and paste the first part of your key: [REST forms](https://app.openmates.org/docs/api)

> **Note:** To work with your saved, encrypted chats, use the SDK or the terminal.

## In the code <!-- github -->

- [What must be true](../../specifications/architecture/app-skill-execution/specification.yml)
- [The addresses](../../backend/core/api/app/routes/apps_api.py)

Last checked against the code: 26 December 2026
