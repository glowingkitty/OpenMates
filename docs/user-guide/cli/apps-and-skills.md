---
status: active
doc_type: reference
audience:
  - end-users
  - technical-users
last_verified: 2026-06-11
claims:
  - id: cli-apps-code-run-uses-app-skill-endpoint
    type: unit
    claim: The Code Run convenience command uses the canonical app-skill run endpoint.
    source:
      - frontend/packages/openmates-cli/src/cli.ts
      - frontend/packages/openmates-cli/src/client.ts
    test:
      file: frontend/packages/openmates-cli/tests/cli.test.ts
      command: cd frontend/packages/openmates-cli && npm run build && npm run test:unit:cli
      assertion: cli-apps-code-run-uses-app-skill-endpoint
    verified: '2026-06-11'
  - id: cli-apps-docs-cover-code-run-commands
    type: unit
    claim: Apps docs cover the Code Run command forms exposed by CLI help.
    source:
      - frontend/packages/openmates-cli/src/cli.ts
      - frontend/packages/openmates-cli/src/client.ts
      - frontend/packages/openmates-cli/src/codeRunInput.ts
    test:
      file: frontend/packages/openmates-cli/tests/cli.test.ts
      command: cd frontend/packages/openmates-cli && npm run build && npm run test:unit:cli
      assertion: cli-apps-docs-cover-code-run-commands
    verified: '2026-06-11'
  - id: cli-apps-images-detect-ai-command
    type: unit
    claim: The Images AI detection CLI command uploads a local image through the authenticated upload pipeline and summarizes Sightengine metadata.
    source:
      - frontend/packages/openmates-cli/src/cli.ts
      - frontend/packages/openmates-cli/src/uploadService.ts
    test:
      file: frontend/packages/openmates-cli/tests/imagesDetectAi.test.ts
      command: cd frontend/packages/openmates-cli && npm run build && node --test tests/imagesDetectAi.test.ts
      assertion: cli-apps-images-detect-ai-command
    verified: '2026-08-10'
---

# Apps & Skills

List available apps, inspect skill schemas, and use dedicated typed app commands from the terminal. Skills can also be invoked via @mentions in chat messages.

## Listing Apps

```
openmates apps list
openmates apps list --json
```

Shows all available apps with their IDs and descriptions.

## App Info

```
openmates apps web
openmates apps info web
openmates apps web --json
```

Both `openmates apps <app-id>` and `openmates apps info <app-id>` display details about an app, including its available skills.

## Skill Info

```
openmates apps skill-info web search
openmates apps skill-info web search --json
```

Shows the skill's description, required parameters, input schema, and any public example chats linked to that app skill. Use this to understand what a skill expects before invoking it through chat, SDKs, or a dedicated typed CLI command. Skills that only run inside chats (for example `design embroidery` or `design author`) are described from the app metadata and name the typed command or chat route that runs them.

## Skill Example Chats

```
openmates apps examples travel search_connections
openmates apps examples travel search_connections --json
openmates apps examples travel
```

Lists public example chats connected to an app skill via the same curated example metadata used by the web app store. The command works without login because example chats are bundled public content. Use the printed `openmates chats show ...` command to read the transcript in the terminal, or `openmates chats open ...` to open the web example page.

## Typed App Commands

Generic `openmates apps <app-id> <skill-id>` execution is not supported. Use app-specific typed commands with command-specific help, validation, and examples instead.

```
openmates tasks create --title "Draft launch checklist"
openmates tasks list
openmates workflows list
openmates apps images detect-ai --file ./image.png
```

Use `openmates <command> --help` for each typed command's accepted flags and examples.

### Images AI Detection

The Images app has a dedicated command for checking whether a local image is likely AI-generated. It reuses the authenticated upload pipeline, so the image is uploaded, scanned by Sightengine, stored like a normal upload, and returned with detection metadata.

```
openmates apps images detect-ai --file ./image.png
openmates apps images detect-ai ./image.webp --json
```

The JSON output includes `ai_generated` as a `0.0` to `1.0` probability, the `sightengine` provider metadata, and a stable `classification` value.

### Design Embroidery

Turns a local SVG into embroidery machine files (DST, PES, EXP, JEF, VP3), a stitch preview and the prepared SVG:

```
openmates apps design embroidery --file ./graphic.svg --width 90 --hoop 100x100
openmates apps design embroidery --file ./logo.svg --width 70 --fabric stretchy --border-mm 2 --output ./logo-files --json
```

The skill works on graphics inside a chat, so the command uploads the SVG encrypted into a temporary chat, runs the conversion with exactly the given settings, saves the decrypted files to `--output` (default `./<file name>-embroidery`) and deletes the temporary chat (`--keep-chat` keeps it). It is charged like the same request in a chat. Photos and other pixel images must be vectorized first.

### Travel Booking Links

A specialized command for resolving booking URLs from travel search results:

```
openmates apps travel booking-link --token "<booking_token>"
openmates apps travel booking-link --token "<booking_token>" --context '{"currency":"EUR"}'
```

The `booking_token` is included in travel search results returned by the app or SDK.

## Code Run

The Code app has a dedicated convenience command for running local snippets or project files through the app-skill endpoint:

```
openmates apps code run --language python --code 'print("Hello")'
openmates apps code run --entry main.py --file main.py --file requirements.txt
openmates apps code run --entry main.py --dir ./project --exclude node_modules
```

Use inline `--code` for short snippets, repeated `--file` flags for a small set of files, or `--dir` plus `--entry` for a project folder. The command streams status/output when available and falls back to polling the execution status endpoint.

## Electronic Parts and BOM Pricing

`electronics search_components` looks up exact parts, searches a parts catalog
and prices a bill of materials. It has no built-in provider: it works on servers
whose operator installed a parts provider
([instance app packages](../../architecture/apps/instance-app-packages.md));
otherwise it reports `provider_unavailable`.

```bash
# Exact parts: supplier numbers (C2040) or manufacturer part numbers, priced at a quantity
openmates apps electronics search_components --input '{"requests":[{"part_numbers":["RP2350B","C2040"],"quantity":10}]}' --json
# Keyword search with filters
openmates apps electronics search_components --input '{"requests":[{"query":"16 channel analog multiplexer","category":"analog_switches","in_stock_only":true}]}'
# Price a BOM for 5 boards
openmates apps electronics price-bom --file bom.csv --boards 5
openmates apps electronics price-bom --parts "RP2350B:1,CH446Q:4,W25Q128JV" --json
```

Each part result has the supplier and manufacturer part numbers, package,
library type (basic, preferred or extended in the assembler's parts library),
stock, all price breaks, the unit and extended price at the quantity, a datasheet
link, how it matched the requested part and the data source.

`price-bom` reads a CSV or TSV with a header (a part column such as `Part`,
`MPN` or `Supplier Part`, and a quantity column such as `Qty`; designator and
comment columns are kept) or plain lines `PART QTY`. It merges duplicate parts,
multiplies quantities by `--boards`, prices every part at its total quantity and
prints per line the matched part, stock, unit and extended price and a status
(`ok`, `variant`, `insufficient_stock`, `out_of_stock`, `missing`), then the
order and per-board totals and the missing and out-of-stock parts. Check
`variant` lines: the requested part matched a longer orderable part number.

## 3D Model Search

The 3D Models app has a dedicated search command that returns provider link-out cards. It does not download, cache, or convert model files.

```
openmates apps models3d search --query benchy
openmates apps models3d search --query benchy --count 2 --json
openmates apps models3d search --query "phone stand" --sort newest --free-only
```

Use `--providers` with a comma-separated list or repeated `--provider` flags. Supported sort values are `best_match`, `popular`, `downloads`, and `newest`.

## Authentication

Skills use your logged-in session by default. Alternatively, pass an API key:

```
openmates workflows list --api-key <key>
```

Or set the `OPENMATES_API_KEY` environment variable.

## Memories

Memories are per-app key-value entries stored in Memories. They are encrypted and synced via WebSocket.

### Memories

Typed app memories (per-app categories with field schemas) were replaced by Memories: personal documents you create and organize in the web app under Settings > Memories. The CLI no longer creates typed entries.

```
openmates settings memories list
openmates settings memories list --json
openmates settings memories update --id account-memory-<id> --data '{"title":"...","document":"..."}'
openmates settings memories delete --id <uuid>
```

`list` and `delete` also cover legacy typed entries until the web app has migrated them. `settings memories create` and `settings memories types` print a pointer to Settings > Memories and exit with an error. Mention a Memory document with `@OpenMates-Memories-<title>`.

## Key Files

- See [cli.ts](../../../frontend/packages/openmates-cli/src/cli.ts) for `handleApps()` and `handleMemories()`
- See [client.ts](../../../frontend/packages/openmates-cli/src/client.ts) for `runSkill()`, `listApps()`, `getSkillInfo()`, `getSkillSchema()`, and the `MEMORY_TYPE_REGISTRY`

## Related Docs

- [README](./README.md) -- CLI overview
- [Settings](./settings.md) -- settings management (memories are a sub-command of settings)
- [Embeds & Sharing](./embeds-and-sharing.md) -- @mentions for skills in chat messages
- [CLI Standards](../../contributing/standards/cli.md) -- Rule 3 on keeping `MEMORY_TYPE_REGISTRY` in sync with `app.yml`


## Downloading generated files

All file-generating app skills use the same download options, including image,
video, music, audio, 3D, and code-generated artifacts. Without `--json`, files
are saved in the directory where you run the command. Automatic names are
unique: existing files are never overwritten. Redundant previews are omitted.

`--json` alone returns structured results with download URLs and their expiry
information, without saving files. These URLs are temporary bearer links.
Explicit destination options trigger downloading even with `--json`; the JSON
then also contains `local_files` with saved absolute paths.

| Options | Behavior |
| --- | --- |
| `--output-dir ./media` | Create/use a directory; preserve existing files with unique automatic names. |
| `--filename background.wav` | Save one file in the current directory under this name. |
| `--output-dir ./media --filename background.wav` | Choose both the directory and filename. |
| `--output ./media/background.wav` | Choose a complete file path; cannot combine with the other destination options. |
| `--json --output ./media/background.wav` | Download the file and return machine-readable results and its local path. |
| `--no-download` | Return results without saving files. |

An explicit filename always overwrites an existing target, but only after the
new download completes successfully. A failed transfer leaves the old file
intact. A batch that produces multiple files needs a directory, not one filename.
Download errors do not automatically repeat generation or incur another charge.

```bash
openmates apps music generate "Warm instrumental background" --output-dir ./music
openmates apps music generate "Warm instrumental background" --json
openmates apps music generate "Warm instrumental background" --json --output ./music/background.wav
openmates apps audio generate "Soft notification chime" --provider elevenlabs --output ./sounds/chime.mp3
```

For inline Code Run, `--source-filename` names the source script; `--filename`
names the generated output artifact. For example:

```bash
openmates apps code run --language python --source-filename main.py --code 'open("result.csv", "w").write("value\n42\n")' --filename result.csv
```

If Code Run live streaming is unavailable, the CLI reports that it is polling
the existing execution for its final status and generated artifacts. This does
not start a second run.
