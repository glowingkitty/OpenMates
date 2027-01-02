# Make it reachable

<picture><source media="(prefers-color-scheme: dark)" srcset="../images/pages/own-online-dark.webp"><img width="164" alt="Reachable" src="../images/pages/own-online-light.webp"></picture>

Give it your own address, with HTTPS.

1. **Two addresses** One for the app, one for the API. <!-- web -->
2. **Put Caddy in front** It takes care of HTTPS. <!-- lock -->
3. **Tell OpenMates** Set `PRODUCTION_URL`. <!-- settings -->

```caddyfile
app.example.com {
  reverse_proxy localhost:5173
}
api.example.com {
  reverse_proxy localhost:8000
}
```

## Who may sign up? <!-- user -->

- **Only with an invite** This is the default <!-- mail -->
- **Only your domain** For a team <!-- team -->

## In the code <!-- github -->

- [What must be true](../../specifications/architecture/server-management/specification.yml)
- [Every step in detail](../self-hosting/setup.md)
- [All server settings](../../.env.example)

Last checked against the code: 26 December 2026
