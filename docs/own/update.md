# Update and back up

<picture><source media="(prefers-color-scheme: dark)" srcset="../images/pages/own-update-dark.webp"><img width="164" alt="Update" src="../images/pages/own-update-light.webp"></picture>

Make a backup, then update with one command.

```bash
openmates server backup --role core
openmates server update
```

1. **Look first** With `--dry-run` nothing is changed. <!-- visible -->
2. **Update** New versions are loaded and started. <!-- download -->

> **Note:** A backup contains your server’s secrets. Keep it on an encrypted disk.

## In the code <!-- github -->

- [What must be true](../../specifications/architecture/server-management/specification.yml)
- [Updates and backups](../../frontend/packages/openmates-tui-native/src/server)

Last checked against the code: 26 December 2026
