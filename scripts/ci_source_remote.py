"""Generate CI candidate metadata in the shared E2B pool and return only generated files."""

import argparse
from pathlib import Path
import shlex
import time

import e2b_dev_capacity
import heavy_remote
import lane_ci_source


def generate(root: Path, destination: Path, *, specifications: bool) -> None:
    """Sync the candidate checkout and download the allowlisted generator outputs."""
    from e2b import Sandbox, SandboxException

    slot = e2b_dev_capacity.acquire("CI source generation", 900, announce=heavy_remote.say)
    if slot is None:
        raise heavy_remote.RemoteUnavailable("no E2B capacity for CI source generation")
    with slot:
        if exhausted := e2b_dev_capacity.budget_exhausted():
            raise heavy_remote.RemoteUnavailable(exhausted)
        start = time.monotonic()
        sandbox = Sandbox.create(template=heavy_remote.TEMPLATE_ALIAS, timeout=1000,
                                 api_key=heavy_remote.e2b_api_key(), metadata=heavy_remote.owner_labels("ci-source", str(root), "CI source generation", 900))
        try:
            heavy_remote.prepare(sandbox, root, "pytest", ())
            remote = heavy_remote.plan.REMOTE_ROOT
            heavy_remote.say(f"CI source generation in E2B sandbox {sandbox.sandbox_id}")
            commands = ["python3 scripts/rust_migration_yaml.py"]
            if specifications:
                commands.insert(0, "python3 scripts/specifications.py generate --repo-root " + shlex.quote(remote))
            heavy_remote.checked(sandbox, "cd " + shlex.quote(remote) + " && " + " && ".join(commands),
                                 600, "generating CI source metadata")
            selected = lane_ci_source.RUST_MIGRATION_GENERATED_ARTIFACTS
            if specifications:
                selected = selected | lane_ci_source.SPECIFICATION_GENERATED_ARTIFACTS
            for name in sorted(selected):
                if not sandbox.files.exists(f"{remote}/{name}"):
                    continue
                path = destination / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(bytes(sandbox.files.read(f"{remote}/{name}", format="bytes")))
        finally:
            try:
                sandbox.kill()
            except SandboxException as error:
                heavy_remote.say(f"E2B cleanup will wait for expiration ({type(error).__name__})")
            e2b_dev_capacity.record_spend(time.monotonic() - start, heavy_remote.SANDBOX_CPUS,
                                          heavy_remote.SANDBOX_MEMORY_MB)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--specifications", action="store_true")
    args = parser.parse_args()
    generate(args.root, args.destination, specifications=args.specifications)
