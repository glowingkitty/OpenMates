# openmates

The OpenMates command line and terminal app, written in Rust. Use it to chat
with OpenMates from your terminal and to install and run your own self-hosted
OpenMates server.

> **Prerelease.** Versions `0.x.y-alpha.N` are early builds of the native CLI.
> The npm package `openmates` stays available as a fallback.

## Install

Prebuilt binary (macOS and Linux, no Rust needed):

```sh
curl -fsSL https://openmates.org/install.sh | sh
```

With Rust (install it from <https://rustup.rs>):

```sh
cargo install openmates --version 0.1.0-alpha.3 --locked
```

## Use

```sh
openmates login                 # pair with your account in the browser
openmates chats list            # your recent chats
openmates chats new "Hello!"    # start a chat
openmates                       # open the terminal app
```

Self-host OpenMates (needs Docker):

```sh
openmates server install        # sets everything up and starts it
openmates server status
```

`openmates --help` lists every command. Documentation:
<https://github.com/glowingkitty/OpenMates/tree/main/docs/self-hosting>.

## Library

One crate holds both: the library is the OpenMates Rust SDK (`openmates::…`,
API-key client in `openmates::sdk`), the binary is the CLI. For the library
only, without the CLI's dependencies:

```sh
cargo add openmates --no-default-features
```

## License

MIT for this crate (see `LICENSE` and `NOTICE`). The OpenMates server and web
app are AGPL-3.0-only.
