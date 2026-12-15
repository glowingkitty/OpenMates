#!/usr/bin/env python3
"""Run one CLI command and report its own CPU time (user + sys) on stderr.

Used by cli-post-quantum-flow-timing.spec.ts: wall-clock samples of
network-bound flows vary by hundreds of milliseconds with server load, so
the client's added work (TLS, envelopes, X-Wing) is measured as CPU time of
the CLI process tree. stdout and stderr pass through unchanged; the last
stderr line is `__CLI_CPU_MS__ <milliseconds>`.
"""
import resource
import subprocess
import sys


def main() -> int:
    if len(sys.argv) < 2:
        print("usage: cli_cpu_run.py <command> [args...]", file=sys.stderr)
        return 2
    code = subprocess.call(sys.argv[1:])
    usage = resource.getrusage(resource.RUSAGE_CHILDREN)
    cpu_ms = (usage.ru_utime + usage.ru_stime) * 1000
    sys.stderr.write(f"\n__CLI_CPU_MS__ {cpu_ms:.3f}\n")
    return code


if __name__ == "__main__":
    sys.exit(main())
