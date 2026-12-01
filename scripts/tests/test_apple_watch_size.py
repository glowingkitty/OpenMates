# contract-test-file: tooling
"""Watch app size guards: thinned-size bound (ITMS-90389) and the pruned Watch locales."""
from __future__ import annotations

import importlib.util
import json
import struct
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "scripts"))

import apple_watch_thinned_size as size  # noqa: E402  (path set above)

_spec = importlib.util.spec_from_file_location("bundle_watch_locales",
                                               REPO / "apple/OpenMatesWatch/bundle_watch_locales.py")
locales = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(locales)


def _fat(path: Path, slices: list[int]) -> None:
    header = b"\xca\xfe\xba\xbe" + struct.pack(">I", len(slices))
    offset = 4096
    for length in slices:
        header += struct.pack(">iiIII", 12, 0, offset, length, 14)
        offset += length
    path.write_bytes(header + b"\0" * (offset - len(header)))


def _watch_archive(tmp_path: Path, binary_slices: list[int], resource_bytes: int) -> Path:
    archive = tmp_path / "OpenMates.xcarchive"
    watch = archive / "Products/Applications/OpenMates.app/Watch/OpenMatesWatch.app"
    watch.mkdir(parents=True)
    (watch / "Info.plist").write_bytes(b"plist")
    _fat(watch / "OpenMatesWatch", binary_slices)
    (watch / "model.bin").write_bytes(b"\0" * resource_bytes)
    return archive


def test_thinned_size_counts_largest_slice_only(tmp_path: Path) -> None:
    archive = _watch_archive(tmp_path, [3_000, 5_000], 1_000)
    report = size.measure(size.find_watch_app(archive))
    assert report["macho_thinned_bytes"] == 5_000
    assert report["thinned_bytes"] == 5_000 + 1_000 + len(b"plist")
    assert report["unthinned_bytes"] > report["thinned_bytes"]


def test_thinned_size_gate_fails_over_limit(tmp_path: Path) -> None:
    archive = _watch_archive(tmp_path, [40 * size.MB, 39 * size.MB], 31 * size.MB)
    assert size.main([str(archive)]) == 1
    assert size.main([str(archive), "--limit-mb", "75"]) == 0


def test_thinned_size_reports_missing_watch(tmp_path: Path) -> None:
    assert size.main([str(tmp_path)]) == 2


def test_watch_locales_keep_referenced_keys_and_server_namespaces(tmp_path: Path) -> None:
    project = tmp_path / "apple/project.yml"
    sources = tmp_path / "apple/OpenMatesWatch/Sources"
    sources.mkdir(parents=True)
    project.write_text("targets:\n  OpenMatesWatch:\n    type: application\n    sources:\n"
                       "      - path: OpenMatesWatch/Sources\n  Other:\n    type: application\n",
                       encoding="utf-8")
    (sources / "View.swift").write_text(
        'Text(WatchLocalization.text("chat.new_chat"))\n'
        'let dynamic = "embeds.\\(kind).title"\n'
        'let trimmed = key.dropFirst("example_chats.".count)\n', encoding="utf-8")
    locale_dir = tmp_path / "locales"
    locale_dir.mkdir()
    full = {"chat": {"new_chat": {"text": "New"}, "unused": {"text": "x"}},
            "embeds": {"web": {"title": {"text": "Web"}}},
            "example_chats": {"big": {"text": "y" * 1000}},
            "apps": {"weather": {"text": "Weather"}},
            "legal": {"text": "z" * 1000}}
    (locale_dir / "en.json").write_text(json.dumps(full), encoding="utf-8")
    out = tmp_path / "out"
    assert locales.main(["--project", str(project), "--locales", str(locale_dir), "--output", str(out)]) == 0
    bundled = json.loads((out / "en.json").read_text(encoding="utf-8"))
    assert bundled == {"chat": {"new_chat": {"text": "New"}},
                       "embeds": {"web": {"title": {"text": "Web"}}},
                       "apps": {"weather": {"text": "Weather"}}}
