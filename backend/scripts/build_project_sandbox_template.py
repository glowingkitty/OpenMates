#!/usr/bin/env python3
"""Build the hosted Project sandbox template (daemon + toolchains, no sudo for `user`).

Run inside the API container with Vault-backed E2B credentials and cost consent.
The daemon (`openmates-sandbox-host`, built from packages/openmates-rust with
`--features sandbox-host`) is copied to /usr/local/bin owned by root. The
backend starts it as root; model commands run as `user`, who must not be able
to become root, so every sudo grant of `user` is removed. Prints the template
id; select it with E2B_PROJECT_SANDBOX_TEMPLATE after the smoke checks pass.

Usage:
  python backend/scripts/build_project_sandbox_template.py --execute \
      --name project-sandbox-1 --binary target/release/openmates-sandbox-host \
      [--base-template <code-run template id>]
"""

from __future__ import annotations

import argparse
import asyncio
import json
import time
from pathlib import Path

from e2b import Template

from backend.core.api.app.utils.secrets_manager import SecretsManager
from backend.shared.providers.e2b_code_runner import get_e2b_api_key_async

BINARY_TARGET = "/usr/local/bin/openmates-sandbox-host"
WHISPER_SOURCE = "927cfce34f31707e17f2bff35c349632fb9e2c3a"
WHISPER_MODEL = "c521a4b02f422512d734391fdf08bb08c0862f68"

# Install a pinned CPU-only recognizer at template build time. No runtime
# dependency downloads or provider credentials are needed to process recordings.
INSTALL_TRANSCRIPTION = f"""set -eu
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
curl -fLSs --retry 2 --max-time 60 -o source.tar.gz https://codeload.github.com/ggml-org/whisper.cpp/tar.gz/{WHISPER_SOURCE}
curl -fLSs --retry 2 --max-time 75 -o model.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/{WHISPER_MODEL}/ggml-tiny-q5_1.bin
printf '%s\n' \\
    '41b664fee09e79176ac277b5237debec34f8d74af3c7d71f333f1ec67989ecde  source.tar.gz' \\
    '818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7  model.bin' | sha256sum -c -
mkdir src
tar -xzf source.tar.gz -C src --strip-components=1
cmake -S src -B build -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF -DBUILD_SHARED_LIBS=OFF -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF
cmake --build build --parallel 2 --target whisper-cli
install -m 755 build/bin/whisper-cli /usr/local/bin/om-project-whisper
install -m 644 model.bin /usr/local/share/om-project-whisper.bin
"""

# Drop every sudo path of `user`: sudoers entries and the sudo group.
REMOVE_SUDO = (
    "for f in /etc/sudoers.d/*; do [ -e \"$f\" ] && sed -i '/^user[[:space:]]/d' \"$f\"; done; "
    "sed -i '/^user[[:space:]]/d;/^%sudo/d;/^%admin/d' /etc/sudoers 2>/dev/null; "
    "(deluser user sudo || gpasswd -d user sudo || true) 2>/dev/null; "
    "! (sudo -n -l -U user 2>/dev/null | grep -q 'may run')"
)


async def _api_key() -> str:
    manager = SecretsManager()
    await manager.initialize()
    try:
        return await get_e2b_api_key_async(manager)
    finally:
        await manager.aclose()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    parser.add_argument("--execute", action="store_true")
    parser.add_argument("--name", required=True)
    parser.add_argument("--binary", required=True, help="Linux x86_64 openmates-sandbox-host build")
    parser.add_argument("--base-template", help="existing Code Run template id (keeps its toolchains)")
    parser.add_argument("--cpu-count", type=int, default=2)
    parser.add_argument("--memory-mb", type=int, default=1024)
    args = parser.parse_args()
    if not args.execute:
        parser.error("--execute and prior cost consent are required")
    binary = Path(args.binary).resolve()
    if not binary.is_file():
        parser.error(f"binary not found: {binary}")
    with binary.open("rb") as source:
        elf = source.read(20)
    if len(elf) != 20 or elf[:6] != b"\x7fELF\x02\x01" or int.from_bytes(elf[18:20], "little") != 62:
        parser.error("--binary must be a Linux x86-64 ELF executable")
    template = Template(file_context_path=str(binary.parent))
    if args.base_template:
        builder = template.from_template(args.base_template)
    else:
        builder = (
            template.from_base_image()
            .set_user("root")
            .run_cmd("apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y "
                     "--no-install-recommends build-essential rustc cargo golang-go && "
                     "rm -rf /var/lib/apt/lists/*")
            .run_cmd("npm install --global --no-audit --no-fund tsx@4.20.6")
        )
    builder = (
        builder.set_user("root")
        .run_cmd("apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y "
                 "--no-install-recommends git ca-certificates curl poppler-utils ffmpeg "
                 "bubblewrap ripgrep jq tesseract-ocr tesseract-ocr-deu cmake g++ make "
                 "&& rm -rf /var/lib/apt/lists/*")
        .run_cmd(INSTALL_TRANSCRIPTION)
        .copy(binary.name, BINARY_TARGET, user="root", mode=0o755)
        .run_cmd(f"chown root:root {BINARY_TARGET} && chmod 0755 {BINARY_TARGET}")
        .run_cmd("mkdir -p /home/user/project && chown user:user /home/user/project")
        .run_cmd(REMOVE_SUDO)
        .run_cmd("git --version && test -x /usr/local/bin/openmates-sandbox-host")
        .set_user("user")
        .set_workdir("/home/user")
    )
    started = time.monotonic()
    result = Template.build(builder, name=args.name, api_key=asyncio.run(_api_key()),
                            cpu_count=args.cpu_count, memory_mb=args.memory_mb)
    print(json.dumps({"template_id": result.template_id, "alias": args.name,
                      "build_seconds": round(time.monotonic() - started, 3),
                      "cpu_count": args.cpu_count, "memory_mb": args.memory_mb}))


if __name__ == "__main__":
    main()
