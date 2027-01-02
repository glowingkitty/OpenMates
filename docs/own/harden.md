# Make it secure

<picture><source media="(prefers-color-scheme: dark)" srcset="../images/pages/own-harden-dark.webp"><img width="164" alt="Secure it" src="../images/pages/own-harden-light.webp"></picture>

For a server on the internet. Work through it once.

1. **Your own user** Do not work as root. <!-- user -->
2. **Log in with a key** No password over SSH. <!-- secret -->
3. **A second factor** A code from your phone. <!-- phone -->
4. **Close the ports** Only open what you need. <!-- lock -->
5. **Automatic updates** For the system. <!-- reload -->
6. **Look at the logs** And know how to undo a step. <!-- log -->

> **Note:** Keep a second connection open while you change the login. Otherwise you can lock yourself out.

## In the code <!-- github -->

- [Every step in detail](../self-hosting/server-hardening.md)

Last checked against the code: 26 December 2026
