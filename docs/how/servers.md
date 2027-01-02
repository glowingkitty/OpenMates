# Servers and data

<picture><source media="(prefers-color-scheme: dark)" srcset="../images/pages/how-servers-dark.webp"><img width="164" alt="Servers and data" src="../images/pages/how-servers-light.webp"></picture>

One main server, and two small ones that are kept apart.

## The parts <!-- server -->

- **Main server** Answers, chats, long jobs <!-- server -->
- **Upload server** Checks files for viruses <!-- upload -->
- **Preview server** Fetches pictures from the web <!-- image -->

## What is saved where <!-- cloud -->

- **Postgres** Encrypted chats, accounts <!-- lock -->
- **Vault** Keys of the server <!-- secret -->
- **Cache** Recent chats, up to 72 hours <!-- time -->

## Read on <!-- book -->

- [Install OpenMates](../own/install.md)

## In the code <!-- github -->

- [What must be true](../../specifications/architecture/server-management/specification.yml)
- [Main server](../../backend/core/docker-compose.selfhost.yml)
- [Upload server](../../backend/upload/docker-compose.selfhost.yml)
- [Preview server](../../backend/preview/docker-compose.selfhost.yml)
- [3 chats, 72 hours](../../backend/core/api/app/services/cache_config.py)

Last checked against the code: 26 December 2026
