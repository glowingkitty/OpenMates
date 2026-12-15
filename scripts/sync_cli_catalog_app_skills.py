#!/usr/bin/env python3
"""Sync generated app-skill records of the CLI command catalog.

Source of truth: the generated `APP_SKILL_METADATA` in the npm CLI
(frontend/packages/openmates-cli/src/generated/appSkills.ts, itself generated
from backend app metadata by scripts/generate_sdk_app_skills.py). For every
skill this refreshes the catalog record's input schema and summary, adds a
record for skills the catalog does not know yet, and registers new schema
flags. Hand-written records (explicit commands, gaps, verification notes) are
kept. `--check` fails on drift without writing; afterwards run
`python3 scripts/sync_rust_cli_assets.py` to copy the catalog into the crate.
"""

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CATALOG = ROOT / "config/cli-command-catalog.json"
METADATA = ROOT / "frontend/packages/openmates-cli/src/generated/appSkills.ts"
SOURCE_PATH = "frontend/packages/openmates-cli/src/generated/appSkills.ts"
SUMMARY_LIMIT = 500
# Flags every generated skill command accepts besides its schema properties.
COMMON_FLAGS = [
    "api-key", "api-url", "disable-prompt-injection-protection", "help", "input",
    "json", "no-download", "output", "output-dir", "overwrite", "profile",
]
NEW_RECORD_GAP = (
    "Generated from APP_SKILL_METADATA; runs through the shared generated-skill "
    "path. Formatting, option variants, and complete protocol parity require validation."
)


def load_metadata() -> list[dict]:
    source = METADATA.read_text()
    marker = "APP_SKILL_METADATA = "
    start = source.index(marker) + len(marker)
    skills, _ = json.JSONDecoder().raw_decode(source[start:])
    return skills


def schema_flags(schema: dict) -> dict[str, str]:
    """Flag name -> arity for the request shape the native parser reads."""
    requests = schema.get("properties", {}).get("requests")
    shape = requests.get("items", schema) if requests and requests.get("type") == "array" else schema
    flags = {}
    for name, prop in shape.get("properties", {}).items():
        flags[name.replace("_", "-")] = "switch" if prop.get("type") == "boolean" else "value"
    return flags


def new_record(skill: dict) -> dict:
    app, skill_id = skill["app_id"], skill["skill_id"]
    return {
        "path": ["apps", app, skill_id],
        "summary": skill.get("description", "")[:SUMMARY_LIMIT],
        "usages": [f"apps {app} {skill_id} [value]"],
        "positionals": [{"name": "value", "required": False, "variadic": False, "at": 3, "synopsis": "[value]"}],
        "flags": sorted(set(COMMON_FLAGS) | set(schema_flags(skill["schema"]))),
        "source_locations": [{"path": SOURCE_PATH, "line": 1, "symbol": f"APP_SKILL_METADATA:{app}/{skill_id}"}],
        "skill_schema": skill["schema"],
        "app": app,
        "skill": skill_id,
        "implementation": {
            "parser": "native_clap",
            "handler": "client.run_app_skill",
            "status": "partial",
            "module": "frontend/packages/openmates-tui-native/src/cli/handlers.rs",
        },
        "gaps": [NEW_RECORD_GAP],
        "platforms": {"linux": "not_verified", "macos": "not_verified", "windows": "not_verified"},
    }


def sync(catalog: dict, skills: list[dict]) -> list[str]:
    changes = []
    commands = catalog["commands"]
    by_key = {(c.get("app"), c.get("skill")): c for c in commands if c.get("skill_schema") is not None}
    last_app_index = max(i for i, c in enumerate(commands) if c.get("skill_schema") is not None)
    flag_index = {f["long"]: f for f in catalog["flags"]}
    for skill in skills:
        key = (skill["app_id"], skill["skill_id"])
        record = by_key.get(key)
        if record is None:
            record = new_record(skill)
            last_app_index += 1
            commands.insert(last_app_index, record)
            changes.append(f"added apps {key[0]} {key[1]}")
        else:
            if record["skill_schema"] != skill["schema"]:
                record["skill_schema"] = skill["schema"]
                record["flags"] = sorted(set(record["flags"]) | set(schema_flags(skill["schema"])))
                changes.append(f"schema apps {key[0]} {key[1]}")
            summary = skill.get("description", "")[:SUMMARY_LIMIT]
            if summary and record["summary"] != summary:
                record["summary"] = summary
                changes.append(f"summary apps {key[0]} {key[1]}")
        for name, arity in schema_flags(skill["schema"]).items():
            if name not in flag_index:
                entry = {
                    "long": name, "arity": arity, "repeatable": True, "sensitive": False,
                    "sources": [{"path": SOURCE_PATH, "line": 1, "symbol": f"APP_SKILL_METADATA:{key[0]}/{key[1]}"}],
                }
                catalog["flags"].append(entry)
                flag_index[name] = entry
                changes.append(f"flag --{name}")
    statuses = [c["implementation"]["status"] for c in commands]
    coverage = catalog["coverage"]
    coverage["command_patterns"] = len(commands)
    coverage["flags"] = len(catalog["flags"])
    coverage["native_handlers_partial"] = statuses.count("partial")
    coverage["unsupported"] = statuses.count("unsupported")
    return changes


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", help="fail on drift, write nothing")
    args = parser.parse_args()
    catalog = json.loads(CATALOG.read_text())
    before = json.dumps(catalog, sort_keys=True)
    changes = sync(catalog, load_metadata())
    drift = json.dumps(catalog, sort_keys=True) != before
    for change in changes:
        print(change)
    if args.check:
        if drift:
            print("CLI catalog app skills drift from APP_SKILL_METADATA; run scripts/sync_cli_catalog_app_skills.py", file=sys.stderr)
            return 1
        return 0
    if drift:
        CATALOG.write_text(json.dumps(catalog, indent=2, ensure_ascii=False) + "\n")
    print(f"{len(changes)} change(s)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
