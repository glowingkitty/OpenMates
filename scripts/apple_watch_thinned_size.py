#!/usr/bin/env python3
"""Upper bound of the Watch app's size after App Store thinning, from an iOS archive.

App Store Connect rejects an iOS build whose embedded watchOS app exceeds 75 MB after
app thinning (ITMS-90389; iOS build 101 measured 76-77 MB). Thinning gives each Watch
one architecture slice of every Mach-O file, so the bound counts each Mach-O at its
largest single slice and every other file at full size. Asset catalogs thin further,
so the real variant is at most this size. The release scripts fail above LIMIT_MB
(70 MB, a 5 MB margin) before anything is uploaded.

Usage: apple_watch_thinned_size.py <OpenMates.xcarchive | OpenMates.app | OpenMatesWatch.app> [--limit-mb N] [--json]
Exit 0 within the limit, 1 over it, 2 when no Watch app is found. Stdlib only.
"""
from __future__ import annotations

import argparse
import json
import struct
import sys
from pathlib import Path

LIMIT_MB = 70.0
MB = 1000 * 1000  # App Store Connect reports decimal megabytes
FAT_MAGIC = {b"\xca\xfe\xba\xbe": False, b"\xca\xfe\xba\xbf": True}  # value: 64-bit fat_arch
THIN_MAGIC = {b"\xfe\xed\xfa\xce", b"\xce\xfa\xed\xfe", b"\xfe\xed\xfa\xcf", b"\xcf\xfa\xed\xfe"}


def thinned_file_size(path: Path) -> tuple[int, bool]:
    """(bytes after thinning, is Mach-O) for one regular file."""
    size = path.stat().st_size
    with path.open("rb") as handle:
        header = handle.read(8)
        magic = header[:4]
        if magic in THIN_MAGIC:
            return size, True
        if magic not in FAT_MAGIC or len(header) < 8:
            return size, False
        count = struct.unpack(">I", header[4:8])[0]
        if count == 0 or count > 32:  # Java class files share 0xcafebabe
            return size, False
        wide = FAT_MAGIC[magic]
        entry, layout = (32, ">iiQQII") if wide else (20, ">iiIII")
        slices = []
        for _ in range(count):
            fields = struct.unpack(layout, handle.read(entry))
            slices.append(fields[3])
        return max(slices), True


def find_watch_app(path: Path) -> Path | None:
    if path.name == "OpenMatesWatch.app" or (path.suffix == ".app" and (path / "Info.plist").exists()
                                              and path.parent.name == "Watch"):
        return path
    for candidate in ("Products/Applications/OpenMates.app/Watch", "Watch"):
        folder = path / candidate
        if folder.is_dir():
            apps = sorted(folder.glob("*.app"))
            if apps:
                return apps[0]
    return None


def measure(watch_app: Path) -> dict[str, object]:
    total = full = binaries = 0
    largest: list[tuple[int, str]] = []
    for path in sorted(watch_app.rglob("*")):
        if path.is_symlink() or not path.is_file():
            continue
        thinned, macho = thinned_file_size(path)
        full += path.stat().st_size
        total += thinned
        binaries += thinned if macho else 0
        largest.append((thinned, str(path.relative_to(watch_app))))
    largest.sort(reverse=True)
    return {"watch_app": watch_app.name, "thinned_bytes": total, "unthinned_bytes": full,
            "macho_thinned_bytes": binaries, "largest": [{"path": p, "bytes": b} for b, p in largest[:8]]}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("path", type=Path)
    parser.add_argument("--limit-mb", type=float, default=LIMIT_MB)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)
    watch_app = find_watch_app(args.path)
    if watch_app is None:
        print(f"watch_thinned_size=missing_watch_app path={args.path}")
        return 2
    report = measure(watch_app)
    report["limit_mb"] = args.limit_mb
    report["thinned_mb"] = round(report["thinned_bytes"] / MB, 2)
    report["passed"] = report["thinned_bytes"] <= args.limit_mb * MB
    if args.json:
        print(json.dumps(report, indent=2))
    else:
        print(f"watch_thinned_size_mb={report['thinned_mb']} limit_mb={args.limit_mb:g} "
              f"unthinned_mb={round(report['unthinned_bytes'] / MB, 2)} "
              f"status={'passed' if report['passed'] else 'over_limit'}")
        for item in report["largest"][:5]:
            print(f"  {round(item['bytes'] / MB, 2):>7} MB  {item['path']}")
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
