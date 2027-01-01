#!/usr/bin/env python3
"""Assemble the single published `openmates` crate (CLI/TUI binary + Rust SDK library).

The repository keeps two internal workspace crates: `openmates-sdk`
(`packages/openmates-rust`, also used by the web, Apple and session bindings) and
the CLI (`frontend/packages/openmates-tui-native`). crates.io gets ONE crate,
`openmates` (owner decision 2026-12-05): `cargo install openmates` installs the
CLI, `cargo add openmates --no-default-features` gives only the SDK.

Layout of the assembled package (outside the workspace, its own `[workspace]`):
- `src/`      the SDK sources; `src/lib.rs` is the library root, so every SDK
              `crate::` path stays valid (`openmates::sdk` is the SDK's own
              API-key module, as in `openmates_sdk::sdk`).
- `cli/src/`  the CLI sources; `cli/src/main.rs` is the binary root. It declares
              the former CLI-library modules itself, names the SDK
              `openmates_sdk` (extern crate alias) and reads `openmates::x` of the
              old CLI library as `crate::x`.
- `src/answer_picture/` the sources of the internal crate `openmates-answer-picture`
              as a private module (crates.io takes no path dependency).
- `cli/assets/` the CLI assets (relative `include_*!` paths keep working).
Dependencies are merged: SDK entries stay as they are (features of the CLI's
entry for the same crate are added), CLI-only dependencies stay optional behind
the default `cli` feature.

Usage: assemble_openmates_crate.py --out DIR [--version X.Y.Z-alpha.N]
Then `cargo package --allow-dirty` / `cargo publish` inside DIR.
"""
from __future__ import annotations

import argparse
import re
import shutil
import sys
import tomllib
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
SDK_DIR = REPO / "packages/openmates-rust"
CLI_DIR = REPO / "frontend/packages/openmates-tui-native"
SDK_PACKAGE = "openmates-sdk"
PICTURE_DIR = REPO / "packages/openmates-answer-picture"
PICTURE_PACKAGE = "openmates-answer-picture"
DESCRIPTION = (
    "OpenMates CLI/TUI and Rust SDK in one crate: cargo install openmates for the "
    "command line, or the library with default-features = false"
)
WASM_TABLE = "cfg(target_arch = \"wasm32\")"
# SDK-only targets: the CLI never builds there, so its features stay out (the
# 32-bit Apple Watch table must keep its TLS-free reqwest/tungstenite).
SDK_ONLY_TABLES = {WASM_TABLE, 'cfg(all(target_os = "watchos", target_pointer_width = "32"))'}
CLI_LIB_PATH = re.compile(r"(?<![\w$])openmates::")


class AssemblyError(Exception):
    """The two manifests cannot be merged without a manual decision."""


def _entry(value: object) -> dict:
    return dict(value) if isinstance(value, dict) else {"version": value}


def _major(req: str) -> str:
    """Compatibility class of a version requirement (`=0.10.7` -> `0.10`)."""
    numbers = re.findall(r"\d+", req)
    if not numbers:
        return req
    return numbers[0] if numbers[0] != "0" else ".".join(numbers[:2])


def merge_dependency(sdk: dict, cli: dict, name: str) -> dict:
    """SDK entry plus the CLI entry's features; refuses incompatible versions."""
    merged = dict(sdk)
    if sdk.get("package") != cli.get("package"):
        raise AssemblyError(f"{name}: SDK and CLI use different packages")
    if sdk.get("version") and cli.get("version") and _major(sdk["version"]) != _major(cli["version"]):
        raise AssemblyError(f"{name}: SDK {sdk['version']} vs CLI {cli['version']}")
    features = list(sdk.get("features", []))
    features += [f for f in cli.get("features", []) if f not in features]
    if features:
        merged["features"] = features
    if cli.get("default-features", True) and not sdk.get("default-features", True):
        merged.pop("default-features", None)
    return merged


def merge_manifests(sdk: dict, cli: dict, version: str) -> dict:
    """The manifest of the single published crate (pure; tested)."""
    package = dict(cli["package"])
    package.update(version=version, description=DESCRIPTION, readme="README.md")
    for key in ("autobins", "include", "publish", "default-run"):
        package.pop(key, None)
    package["autoexamples"] = False
    package["autotests"] = False
    package["autobenches"] = False
    package["include"] = ["Cargo.toml", "Cargo.lock", "README.md", "LICENSE", "NOTICE", "src/**", "cli/src/**", "cli/assets/**"]

    sdk_tables: dict[str, dict] = {
        "": {name: spec for name, spec in sdk.get("dependencies", {}).items() if name != PICTURE_PACKAGE}
    }
    for cfg, table in sdk.get("target", {}).items():
        if "dependencies" in table:
            sdk_tables[cfg] = table["dependencies"]
    tables = {cfg: {name: _entry(spec) for name, spec in deps.items()} for cfg, deps in sdk_tables.items()}

    cli_feature = [f for f in cli["features"]["cli"]]
    sdk_features_needed: list[str] = []
    for name, raw in cli.get("dependencies", {}).items():
        spec = _entry(raw)
        if spec.get("path") or name == SDK_PACKAGE or spec.get("package") == SDK_PACKAGE:
            sdk_features_needed += spec.get("features", [])
            continue
        holders = [cfg for cfg, deps in tables.items() if name in deps and cfg not in SDK_ONLY_TABLES]
        if holders:
            for cfg in holders:
                tables[cfg][name] = merge_dependency(tables[cfg][name], spec, name)
            cli_feature = [f for f in cli_feature if f != f"dep:{name}"]
            continue
        if any(name in tables.get(cfg, {}) for cfg in SDK_ONLY_TABLES):
            raise AssemblyError(f"{name}: only an SDK-only-target dependency; merge it by hand")
        tables[""][name] = spec
    features = {k: list(v) for k, v in sdk.get("features", {}).items()}
    for name, items in cli.get("features", {}).items():
        if name in ("default", "cli"):
            continue
        if name in features:
            raise AssemblyError(f"feature {name} exists in both crates")
        features[name] = list(items)
    features["cli"] = cli_feature + [f for f in sdk_features_needed if f not in cli_feature]
    features["default"] = ["cli"]

    manifest: dict = {
        "package": package,
        "lib": {"name": "openmates", "path": "src/lib.rs"},
        "bin": [{"name": "openmates", "path": "cli/src/main.rs", "required-features": ["cli"]}],
        "features": features,
        "dependencies": tables.pop(""),
        "target": {cfg: {"dependencies": deps} for cfg, deps in tables.items()},
        "profile": {"release": {"strip": True, "lto": "thin"}},
        "workspace": {},
    }
    return manifest


def _value(value: object) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return str(value)
    if isinstance(value, str):
        return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'
    if isinstance(value, list):
        return "[" + ", ".join(_value(v) for v in value) + "]"
    if isinstance(value, dict):
        return "{ " + ", ".join(f"{_key(k)} = {_value(v)}" for k, v in value.items()) + " }"
    raise AssemblyError(f"unsupported TOML value {value!r}")


def _key(key: str) -> str:
    return key if re.fullmatch(r"[A-Za-z0-9_-]+", key) else _value(key)


def _table(lines: list[str], header: str, body: dict) -> None:
    lines.append(f"\n[{header}]")
    for key, value in body.items():
        lines.append(f"{_key(key)} = {_value(value)}")


def render_manifest(manifest: dict) -> str:
    """Minimal TOML writer for the fixed manifest shape built above."""
    lines = ["# Generated by scripts/assemble_openmates_crate.py; do not edit."]
    _table(lines, "package", manifest["package"])
    _table(lines, "lib", manifest["lib"])
    for target in manifest["bin"]:
        lines.append("\n[[bin]]")
        lines += [f"{_key(k)} = {_value(v)}" for k, v in target.items()]
    _table(lines, "features", manifest["features"])
    _table(lines, "dependencies", manifest["dependencies"])
    for cfg, table in manifest["target"].items():
        _table(lines, f"target.{_quote_cfg(cfg)}.dependencies", table["dependencies"])
    _table(lines, "profile.release", manifest["profile"]["release"])
    lines.append("\n[workspace]\n")
    return "\n".join(lines)


def _quote_cfg(cfg: str) -> str:
    return "'" + cfg + "'" if "'" not in cfg else _value(cfg)


def binary_root(main_rs: str, lib_rs: str) -> str:
    """The CLI binary root: main.rs plus the module tree of the old CLI library."""
    def inner(text: str) -> tuple[list[str], list[str], str]:
        docs, attrs, rest = [], [], []
        body = True
        for line in text.splitlines():
            if body and line.startswith("//!"):
                docs.append(line)
            elif body and line.startswith("#!["):
                attrs.append(line)
            elif body and not line.strip():
                continue
            else:
                body = False
                rest.append(line)
        return docs, attrs, "\n".join(rest)

    main_docs, main_attrs, main_body = inner(main_rs)
    _, lib_attrs, lib_body = inner(lib_rs)
    # A binary cannot `pub` re-export an extern crate; crate-internal is enough.
    lib_body = lib_body.replace("pub use openmates_sdk as sdk;", "use openmates_sdk as sdk;")
    attrs = main_attrs + [a for a in lib_attrs if a not in main_attrs]
    attrs.append("// The former CLI library's public API is compiled into this binary; items")
    attrs.append("// only the library's own users needed are unused here.")
    attrs.append("#![allow(dead_code)]")
    header = main_docs + attrs + [
        "",
        "// The SDK is this package's library; the CLI code names it `openmates_sdk`.",
        "extern crate openmates as openmates_sdk;",
        "",
        "// --- former CLI library root (frontend/packages/openmates-tui-native/src/lib.rs) ---",
        lib_body.strip(),
        "",
        "// --- binary root (frontend/packages/openmates-tui-native/src/main.rs) ---",
    ]
    body = CLI_LIB_PATH.sub("crate::", main_body)
    # The library's modules are now declared in this same root: importing one
    # of them again (`use crate::cli::{self, ..}`, `use crate::cli;`) would
    # define the name twice.
    body = re.sub(r"(use crate::\w+::\{)self,\s*", r"\1", body)
    body = re.sub(r"^use crate::\w+;\n", "", body, flags=re.M)
    return "\n".join(header) + "\n" + body + "\n"


def embed_picture_crate(src: Path) -> None:
    """Put the picture crate into the SDK sources as the module `answer_picture`."""
    for path in src.rglob("*.rs"):
        text = path.read_text()
        rewritten = text.replace("openmates_answer_picture::", "crate::answer_picture::")
        if rewritten != text:
            path.write_text(rewritten)
    module = src / "answer_picture"
    shutil.copytree(PICTURE_DIR / "src", module)
    (module / "lib.rs").rename(module / "mod.rs")
    for path in module.rglob("*.rs"):
        text = path.read_text().replace("crate::", "crate::answer_picture::")
        for name in re.findall(r'"\.\./\.\./\.\./shared/config/([\w.]+)"', text):
            shutil.copy(REPO / "shared/config" / name, module / name)
        path.write_text(text.replace("../../../shared/config/", ""))
    root = src / "lib.rs"
    root.write_text(
        root.read_text().rstrip("\n")
        + "\n\n// Shared with the server; only a part of it is used here.\n"
        + "#[allow(dead_code, unused_imports)]\nmod answer_picture;\n"
    )


def assemble(out: Path, version: str) -> Path:
    """Write the package to `out` (replaced) and return it."""
    sdk = tomllib.loads((SDK_DIR / "Cargo.toml").read_text())
    cli = tomllib.loads((CLI_DIR / "Cargo.toml").read_text())
    manifest = merge_manifests(sdk, cli, version)
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    shutil.copytree(SDK_DIR / "src", out / "src", ignore=shutil.ignore_patterns("bin"))
    embed_picture_crate(out / "src")
    shutil.copytree(CLI_DIR / "src", out / "cli/src", ignore=shutil.ignore_patterns("bin", "lib.rs"))
    shutil.copytree(CLI_DIR / "assets", out / "cli/assets")
    for path in (out / "cli/src").rglob("*.rs"):
        text = path.read_text()
        rewritten = CLI_LIB_PATH.sub("crate::", text)
        if rewritten != text:
            path.write_text(rewritten)
    (out / "cli/src/main.rs").write_text(
        binary_root((CLI_DIR / "src/main.rs").read_text(), (CLI_DIR / "src/lib.rs").read_text())
    )
    readme = CLI_DIR / "CRATE_README.md"
    shutil.copy(readme, out / "README.md")
    for name in ("LICENSE", "NOTICE"):
        if (CLI_DIR / name).exists():
            shutil.copy(CLI_DIR / name, out / name)
    shutil.copy(REPO / "Cargo.lock", out / "Cargo.lock")
    (out / "Cargo.toml").write_text(render_manifest(manifest))
    return out


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--version", help="defaults to the CLI crate version")
    args = parser.parse_args(argv)
    version = args.version or tomllib.loads((CLI_DIR / "Cargo.toml").read_text())["package"]["version"]
    try:
        out = assemble(args.out.resolve(), version)
    except AssemblyError as error:
        print(f"assemble_openmates_crate: {error}", file=sys.stderr)
        return 1
    print(f"Assembled openmates {version} in {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
