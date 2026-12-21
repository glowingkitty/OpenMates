#!/usr/bin/env python3
"""Inspect or prepare OpenMates TestFlight metadata with the existing Mac signing credential."""

import argparse
import json
import subprocess
import sys

import apple_no_delete_guard as guard
import apple_remote


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--build", default="", help="Optional iPhone build number to inspect")
    parser.add_argument("--apply", action="store_true", help="Read proposed beta metadata JSON from stdin and save it")
    args = parser.parse_args()
    try:
        guard.require_safe_operation("testflight-beta-setup")
        raw = sys.stdin.buffer.read(16385) if args.apply else b"{}"
        if len(raw) > 16384:
            parser.error("Beta metadata request exceeds 16 KiB")
        try:
            fields = json.loads(raw)
        except (ValueError, UnicodeError):
            parser.error("Invalid beta metadata JSON")
        local_config = apple_remote.load_local_config()
        config = apple_remote.resolve_remote_config(local_config=local_config)
        signing = apple_remote.app_store_connect_api_options(args, local_config)
        apple_remote.require_app_store_connect_api_options(signing, "apple_beta_setup")
        request = {"build": args.build, "fields": fields, "signing": signing}
        result = subprocess.run(apple_remote.ssh_command(config, guard.beta_setup_command()),
                                input=json.dumps(request), capture_output=True, text=True,
                                timeout=240, check=False)
    except (apple_remote.AppleRemoteError, guard.UnsupportedRemoteOperation) as error:
        parser.exit(2, f"{error}\n")
    except (OSError, subprocess.SubprocessError):
        parser.exit(2, "TestFlight metadata transport failed.\n")
    if result.stdout:
        print(result.stdout.strip())
    if result.returncode and not result.stdout:
        print("TestFlight metadata operation failed before returning a report.", file=sys.stderr)
    return result.returncode


if __name__ == "__main__":
    sys.exit(main())
