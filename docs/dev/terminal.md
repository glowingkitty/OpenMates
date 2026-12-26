# In the terminal

<picture><source media="(prefers-color-scheme: dark)" srcset="../images/pages/dev-terminal-dark.webp"><img width="164" alt="Terminal" src="../images/pages/dev-terminal-light.webp"></picture>

Chat, run skills and manage your account from the command line.

```bash
curl -fsSL https://openmates.org/install.sh | sh
openmates login
```

## Open the chat <!-- chat -->

Just type the name.

```bash
openmates
```

## One question, one answer <!-- question -->

Without opening the chat.

```bash
openmates chats new "Hi"
```

## What it can do <!-- app -->

All apps and their skills.

```bash
openmates apps list
```

## Logging in <!-- lock -->

With `openmates login` you confirm it in the web app and do not type your password. The chat in the terminal also has its own form for signing in. That one asks for your password.

## In the code <!-- github -->

- [What must be true](../../specifications/features/terminal-ui/specification.yml)
- [The program, in Rust](../../frontend/packages/openmates-tui-native/src)

Last checked against the code: 26 December 2026
