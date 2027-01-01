"""Manifest merge and binary-root rewrite of the single published `openmates` crate."""
# contract-test-file: tooling
from __future__ import annotations

import sys
import tempfile
import tomllib
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import assemble_openmates_crate as assemble  # noqa: E402  (path set up above)

WATCH = 'cfg(all(target_os = "watchos", target_pointer_width = "32"))'
NATIVE = 'cfg(not(target_arch = "wasm32"))'

SDK = {
    "package": {"name": "openmates-sdk", "version": "0.1.0-alpha.1", "publish": False},
    "features": {"workflow-yaml": ["dep:serde_yaml"]},
    "dependencies": {"serde": {"version": "1", "features": ["derive"]}, "serde_yaml": {"version": "=0.10.7", "optional": True}},
    "target": {
        NATIVE: {"dependencies": {
            "tokio": {"version": "=1.54.1", "features": ["rt"]},
            "reqwest": {"version": "0.12", "default-features": False, "features": ["json"]},
        }},
        WATCH: {"dependencies": {"reqwest": {"version": "0.12", "default-features": False, "features": ["json"]}}},
        assemble.WASM_TABLE: {"dependencies": {"uuid": {"version": "1", "features": ["js"]}}},
    },
}
CLI = {
    "package": {"name": "openmates", "version": "0.1.0-alpha.2", "publish": False, "autobins": False, "license": "MIT"},
    "features": {"default": ["cli"], "cli": ["dep:serde", "dep:tokio", "dep:clap", "dep:reqwest"]},
    "dependencies": {
        "openmates-sdk": {"version": "=0.1.0-alpha.1", "path": "../sdk", "features": ["workflow-yaml"]},
        "serde": {"version": "1", "features": ["derive", "rc"], "optional": True},
        "tokio": {"version": "=1.54.1", "features": ["signal"], "optional": True},
        "clap": {"version": "4", "optional": True},
        "reqwest": {"version": "0.12", "features": ["rustls-tls"], "optional": True},
    },
}


class MergeManifestsTests(unittest.TestCase):
    def setUp(self) -> None:
        self.manifest = assemble.merge_manifests(SDK, CLI, "0.1.0-alpha.2")

    def test_one_publishable_package_with_library_and_cli_binary(self) -> None:
        package = self.manifest["package"]
        self.assertEqual((package["name"], package["version"]), ("openmates", "0.1.0-alpha.2"))
        self.assertNotIn("publish", package)
        self.assertEqual(self.manifest["lib"]["path"], "src/lib.rs")
        self.assertEqual(self.manifest["bin"], [{"name": "openmates", "path": "cli/src/main.rs", "required-features": ["cli"]}])
        self.assertEqual(self.manifest["features"]["default"], ["cli"])

    def test_shared_dependencies_keep_sdk_entry_and_gain_cli_features(self) -> None:
        self.assertEqual(self.manifest["dependencies"]["serde"]["features"], ["derive", "rc"])
        self.assertNotIn("optional", self.manifest["dependencies"]["serde"])
        self.assertEqual(self.manifest["target"][NATIVE]["dependencies"]["tokio"]["features"], ["rt", "signal"])
        cli = self.manifest["features"]["cli"]
        self.assertNotIn("dep:serde", cli)
        self.assertNotIn("dep:tokio", cli)
        self.assertIn("dep:clap", cli)
        self.assertIn("workflow-yaml", cli)
        self.assertTrue(self.manifest["dependencies"]["clap"]["optional"])
        self.assertNotIn("openmates-sdk", self.manifest["dependencies"])

    def test_the_picture_crate_is_a_module_and_no_dependency(self) -> None:
        path_dependency = {assemble.PICTURE_PACKAGE: {"path": "../openmates-answer-picture"}}
        sdk = {**SDK, "dependencies": {**SDK["dependencies"], **path_dependency}}
        manifest = assemble.merge_manifests(sdk, CLI, "0.1.0-alpha.2")
        self.assertNotIn(assemble.PICTURE_PACKAGE, manifest["dependencies"])
        with tempfile.TemporaryDirectory() as folder:
            src = Path(folder) / "src"
            src.mkdir()
            (src / "lib.rs").write_text("fn f() { openmates_answer_picture::tool(); }\n")
            assemble.embed_picture_crate(src)
            self.assertIn("crate::answer_picture::tool()", (src / "lib.rs").read_text())
            module = src / "answer_picture"
            self.assertTrue((module / "answer_picture.schema.json").is_file())
            text = "".join(path.read_text() for path in module.glob("*.rs"))
            self.assertNotIn("../", text)

    def test_sdk_only_targets_never_gain_cli_features(self) -> None:
        native = self.manifest["target"][NATIVE]["dependencies"]["reqwest"]
        self.assertEqual(native["features"], ["json", "rustls-tls"])
        watch = self.manifest["target"][WATCH]["dependencies"]["reqwest"]
        self.assertEqual(watch["features"], ["json"])
        self.assertEqual(self.manifest["target"][assemble.WASM_TABLE]["dependencies"]["uuid"]["features"], ["js"])

    def test_incompatible_versions_are_refused(self) -> None:
        cli = {**CLI, "dependencies": {**CLI["dependencies"], "clap": {"version": "4"}, "serde": {"version": "2", "optional": True}}}
        with self.assertRaises(assemble.AssemblyError):
            assemble.merge_manifests(SDK, cli, "0.1.0-alpha.2")

    def test_rendered_manifest_is_valid_toml(self) -> None:
        parsed = tomllib.loads(assemble.render_manifest(self.manifest))
        self.assertEqual(parsed["package"]["name"], "openmates")
        self.assertEqual(parsed["target"][WATCH]["dependencies"]["reqwest"]["default-features"], False)
        self.assertEqual(parsed["workspace"], {})


class BinaryRootTests(unittest.TestCase):
    def test_library_modules_move_into_the_binary_root(self) -> None:
        lib = "//! lib docs\n#![forbid(unsafe_code)]\n\npub use openmates_sdk as sdk;\n\n#[cfg(feature = \"cli\")]\npub mod cli;\n"
        main = "//! main docs\nmod runtime;\nuse openmates::cli::{self, CliError};\nuse openmates::cli;\nfn main() { openmates::cli::run(); }\n"
        root = assemble.binary_root(main, lib)
        self.assertTrue(root.startswith("//! main docs\n#![forbid(unsafe_code)]"))
        self.assertIn("extern crate openmates as openmates_sdk;", root)
        self.assertIn("\nuse openmates_sdk as sdk;", root)
        self.assertIn("pub mod cli;", root)
        self.assertIn("use crate::cli::{CliError};", root)
        self.assertNotIn("use crate::cli;\n", root)
        self.assertIn("crate::cli::run()", root)
        self.assertNotIn("openmates::", root.replace("extern crate openmates as", ""))


if __name__ == "__main__":
    unittest.main()
