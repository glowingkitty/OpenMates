# When it does not run

<picture><source media="(prefers-color-scheme: dark)" srcset="../images/pages/own-fix-dark.webp"><img width="164" alt="Fix problems" src="../images/pages/own-fix-light.webp"></picture>

Start with this command. It says what is missing.

```bash
openmates server check
```

## Often it is this <!-- warning -->

- **It restarts all the time** Too little memory. Use Lite mode <!-- reload -->
- **The first start stops** Start again, it continues <!-- time -->
- **No answer in the chat** No AI key, or it has no credit <!-- chat -->
- **The page does not open** Look at ports 5173, 8000 and 8001 <!-- web -->

```bash
openmates server logs --tail 200
```

## In the code <!-- github -->

- [What must be true](../../specifications/architecture/server-management/specification.yml)
- [The check](../../frontend/packages/openmates-tui-native/src/server)
- [More answers](../self-hosting/workshop-faq.md)

Last checked against the code: 26 December 2026
