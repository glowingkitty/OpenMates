# Install OpenMates

<picture><source media="(prefers-color-scheme: dark)" srcset="../images/pages/own-install-dark.webp"><img width="164" alt="Install" src="../images/pages/own-install-light.webp"></picture>

Two commands. Then it runs on your own machine.

## You need <!-- server -->

- **8 GB** memory <!-- server -->
- **30 GB** free disk <!-- cloud -->

## And <!-- coding -->

A Mac or a Linux machine with Docker. On a Mac, Docker Desktop or OrbStack.

```bash
curl -fsSL https://openmates.org/install.sh | sh
openmates server install
```

If the terminal does not know `openmates` yet, run the command that the first line printed last.

## The second line does the rest <!-- download -->

It asks for your AI key or your local model, downloads everything, sets up the database and starts. The first time can take 20 minutes, longer on a slow connection. Then open `localhost:5173`. If it stops on the way, run the same line again and it continues.

1. **Use the invite code** The installer shows it. <!-- mail -->
2. **Become the admin** With this command. <!-- user -->

```bash
openmates server make-admin you@example.com
```

> **Note:** On a Mac, Docker Desktop uses only a part of the memory. Under Settings, Resources give it at least 6 GB.

## One small program <!-- coding -->

The first line gets the OpenMates program, written in Rust. If you use Rust yourself, take this instead:

```bash
cargo install openmates --version '^0.1.0-alpha.2' --locked
```

## Later <!-- reload -->

To start it again after a stop:

```bash
openmates server start
```

## Read on <!-- book -->

- [Connect an AI](aikeys.md)
- [Make it reachable](online.md)
- [Update and back up](update.md)

## In the code <!-- github -->

- [What must be true](../../specifications/architecture/server-management/specification.yml)
- [The program, in Rust](../../frontend/packages/openmates-tui-native/src/server.rs)
- [The install script](../../frontend/apps/website/static/install.sh)
- [Every step in detail](../self-hosting/setup.md)

Last checked against the code: 26 December 2026
