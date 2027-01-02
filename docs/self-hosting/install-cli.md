# Install the OpenMates CLI

The `openmates` CLI is a single native binary. It installs your own server with
`openmates server install`.

## Option 1: installer (no Rust needed)

```sh
curl -fsSL https://openmates.org/install.sh | sh
```

Supported: macOS (Apple silicon, Intel) and Linux (x86_64, arm64). The script
downloads the release binary from GitHub, verifies its SHA-256 checksum and
copies it to `~/.local/bin` (override with `OPENMATES_INSTALL_DIR`). It works
without sudo and does not touch Docker. If that directory is not on your `PATH`,
the script adds one line to your shell profile for new terminals. For the
terminal you are in, it links the program into a directory that is already on
the `PATH`; it asks first when that needs sudo. The last line it prints is the
command to type next. `OPENMATES_NO_MODIFY_PATH=1` turns both off. Pin a version with
`OPENMATES_VERSION=0.1.0-alpha.3`.

Linux runtime: the keyring uses `libdbus-1-3`, which standard desktops and
servers already ship (`apt install libdbus-1-3` otherwise).

## Option 2: build with cargo

```sh
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
cargo install openmates --version 0.1.0-alpha.3 --locked
```

On Linux this needs `libdbus-1-dev` and `pkg-config` to compile. Compiling takes about 5 minutes on 8 cores and needs
about 4 GB of free RAM; on small servers use the installer instead.

## Next

```sh
openmates --version
openmates server install
```
