---
status: active
last_verified: 2026-03-24
---

# Git and Deployment — Reference

Detailed commands, PR workflow, release creation, and linting reference.

---

# Git and Deployment Workflow (Full Guide)

Load this document when committing code, creating PRs, or deploying changes.

---

## Git Commit Best Practices

### Commit Message Format

Follow the [Conventional Commits](https://www.conventionalcommits.org/) specification:

**Format:** `<type>: <description>`

**Types:**

- `feat`: A new feature
- `fix`: A bug fix
- `docs`: Documentation only changes
- `style`: Formatting changes (no code meaning change)
- `refactor`: Code change that neither fixes a bug nor adds a feature
- `perf`: Performance improvement
- `test`: Adding or correcting tests
- `build`: Build system or dependency changes
- `ci`: CI configuration changes
- `chore`: Other changes that don't modify src or test files
- `revert`: Reverts a previous commit

**Rules:**

- **Scope**: NEVER add all files (`git add .`). Only add files modified in the current session.
- **No Co-authors**: NEVER add `--trailer` flags or `Co-authored-by` lines.
- Use imperative present tense: "change" not "changed"
- Don't capitalize the first letter of the description
- No dot (.) at the end of the title

**Examples:**

```bash
feat: add user authentication flow

- Implement JWT token generation and validation
- Add login and registration endpoints
- Secure existing API routes with auth middleware
```

```bash
fix: prevent duplicate messages after WebSocket reconnect

Symptom: users saw the same message twice after a brief connection drop
Cause: reconnect handler re-subscribed without clearing existing listeners
Fix: clear previous subscriptions before re-establishing the connection
```

### Bug Fix Commit Bodies (CRITICAL)

Every `fix:` commit body **must** include three lines so recurring bugs are easy to search for:

1. **Symptom** — what the user or developer experienced (observable behavior, not code internals)
2. **Cause** — the root cause (why it happened)
3. **Fix** — what was changed to resolve it

Use the exact prefixes `Symptom:`, `Cause:`, `Fix:` for grep-ability. Bad: `fix: update query`. Good: the example above.

This makes it trivial to detect repeating bugs — `git log --all --grep="Symptom: duplicate message"` instantly surfaces past occurrences and their root causes.

### Issue-Linked Commits

When fixing a reported issue (fully or partially), add an `Issue:` line **after** the Symptom/Cause/Fix block:

```
Issue: <issue_id> — <one sentence describing the problem, no PII>
```

No emails, usernames, or user IDs. Example:

```bash
fix: prevent WebSocket disconnect on embed send

Symptom: connection dropped immediately after sending a message containing an embed
Cause: message serializer exceeded max frame size for large embed payloads
Fix: chunk large payloads and send as continuation frames

Issue: 7f3a2c1d — WebSocket dropped after sending a message with an embed
```

For ad-hoc fixes without a formal issue ID, the Symptom/Cause/Fix block is still **mandatory** — omit only the `Issue:` line.

### Pre-commit Checklist

- [ ] Run linter: `./scripts/lint_changed.sh --path <your_changes>`
- [ ] Fix all linter and type errors
- [ ] Remove temporary `console.log` or `print` statements (unless permanent)
- [ ] Preview the scoped deploy with `python3 scripts/sessions.py prepare-deploy --session <ID>`

---

## Auto-Commit and Deployment Workflow

**After completing any task**, deploy scoped changes to `dev` through `sessions.py`:

1. Run the smallest relevant verification and fix errors
2. Preview with `python3 scripts/sessions.py prepare-deploy --session <ID>`
3. Deploy with `python3 scripts/sessions.py deploy --session <ID> --title "<type>: <description>" --message "<body>"`
4. Never use raw `git add`, `git commit`, or `git push` for normal agent deploys

**If translation YAML files were modified**, run `cd frontend/packages/ui && npm run build:translations` before restarting backend services. The generated locale JSON files are ignored by git but are required runtime artifacts mounted at `/translations`; production must not fall back to parsing YAML on worker startup.

After deploying backend changes, restart the affected services through `sessions.py`:

```bash
python3 scripts/sessions.py docker restart --session <ID> --service api --service task-worker
```

On managed dev, the command requests any missing ARM64 images from GitHub Actions
and stages the exact commit tags before draining dependent tests. If the hosted
job queues for 90 seconds and E2B overflow is enabled and has capacity, it uses
a disposable E2B Actions runner. BuildKit stores the dev build cache in GHCR.
After acquiring the runtime lease, the command recreates the affected services
and verifies health. Check active Docker operations with
`python3 scripts/sessions.py status`.

Use `--local-build` only for an emergency build on the dev host. Older commands
using `--build` also use CI images. The release workflow and self-hosted
installations use their published release tags and self-host Compose templates.

See `docs/contributing/guides/concurrent-sessions.md` for the lock protocol.

| Files Modified                | Services to Restart                         |
| ----------------------------- | ------------------------------------------- |
| `backend/core/api/`           | `api`                                       |
| `backend/core/api/app/tasks/` | `api`, `task-worker`, `task-scheduler`      |
| `backend/apps/<app>/`         | `app-<app>`, `app-<app>-worker` (if exists) |
| `backend/shared/`             | All services using shared code              |
| Directus schema files         | `cms`, `cms-setup`                          |

---

## Branch and Server Mapping

### Branch → Server Mapping

| Branch | Server      | URL                                                           |
| ------ | ----------- | ------------------------------------------------------------- |
| `dev`  | Development | `https://app.dev.openmates.org` / `https://api.dev.openmates.org` |
| `main` | Production  | `https://openmates.org` / `https://api.openmates.org`         |

- The **development server** runs the `dev` branch — this is where we work and push changes.
- The **production server** runs the `main` branch — this is the live server that users interact with.
- The repository default branch and current working branch must remain `dev`. Never change GitHub's default branch away from `dev`, and never switch the local working tree away from `dev` while operating on this dev server.

### Debugging Production Issues

When debugging issues that occur on the **production server**, the code running there may differ from the `dev` branch. Always inspect the production code on `main` first. Use the current `dev` branch only after that to check whether dev is also susceptible to the same issue, bug, or behavior, or whether dev already contains a fix.

**IMPORTANT: Always update the remote `main` ref first** before inspecting production code. Local refs can be stale since we never switch to them — run `git fetch origin main:refs/remotes/origin/main` and inspect `origin/main` to ensure you're viewing the actual production code:

```bash
# ALWAYS run this first to update the production branch ref
git fetch origin main:refs/remotes/origin/main

# View a specific file as it exists on the main (production) branch
git show origin/main:backend/core/api/app/routes/settings.py

# View a specific file at a specific line range (pipe through head/tail)
git show origin/main:backend/core/api/app/routes/settings.py | head -200

# Compare a file between dev and main
git diff origin/main..dev -- backend/core/api/app/routes/settings.py

# Check what's different between dev and main overall
git diff origin/main..dev --stat

# View the last few commits on main
git log origin/main --oneline -10
```

**Key rules:**

- Always use `git show origin/main:<path>` to check production code — **do NOT switch branches** on the dev server
- Use the Admin Debug API with the **production base URL** (`https://api.openmates.org`) to inspect production data and logs
- When a user reports a production issue, first inspect the relevant code on `main`; only then compare with `dev` to see if dev is also susceptible or already fixed

---

## Creating Pull Requests

**IMPORTANT: Only create a PR when the user explicitly asks for one.** Never create a PR on your own initiative.

### Branch Comparison (CRITICAL)

When comparing branches (e.g., for a PR from `dev` to `main`), **ALWAYS use remote refs** (`origin/main`, `origin/dev`) — never local branch refs (`main`, `dev`). Local refs can be stale and produce wildly incorrect commit counts.

```bash
# ✅ CORRECT - uses remote refs (matches what GitHub sees)
git rev-list --left-right --count origin/main...origin/dev
git log origin/main..origin/dev --oneline

# ❌ WRONG - local refs may be stale, inflating commit count
git log main..dev --oneline
```

**Always run `git fetch origin` before comparing branches** to ensure remote refs are up to date.

### PR Workflow

Follow these steps in order:

**Step 1 — Fetch and verify**

```bash
git fetch origin
git rev-list --left-right --count origin/main...origin/dev
# Confirm the commit count makes sense before proceeding
```

**Step 2 — Analyze all commits**

```bash
# Get a quick overview
git log origin/main..origin/dev --oneline

# Then read all full commit messages
git log origin/main..origin/dev --format="%h %s%n%b"
```

Read every commit message carefully. Group them by type:

- **Features** (`feat:`) — new functionality visible to users or developers
- **Bug fixes** (`fix:`) — issues that were resolved
- **Improvements** (`refactor:`, `perf:`, `style:`) — internal improvements
- **Other** (`docs:`, `chore:`, `build:`, `ci:`, `test:`) — maintenance changes

**Step 3 — Write the PR description**

Write a human-readable PR description (not just a commit list). Structure it as:

```markdown
## Summary

<2-4 sentence overview of what this PR does and why>

## Features

- <feature 1>
- <feature 2>

## Bug Fixes

- <fix 1>
- <fix 2>

## Other Changes

- <refactor, docs, chore items>
```

Only include sections that have content. Write for a developer audience — be specific and clear.

**Step 4 — Prepare and run the core journeys release gate**

Prepare the Docker-backed dev services from a clean `dev` checkout that matches
`origin/dev`. The command acquires the Docker lock, recreates the API and core
workers, checks health, and publishes a status on the exact commit:

```bash
sha=$(git rev-parse HEAD)
python3 scripts/prepare_release_candidate.py --session <SESSION_ID> --expected-commit "$sha"
```

For the first PR that introduces `.github/workflows/release-core-journeys.yml`
to `main`, use the existing test control plane because GitHub neither registers
nor triggers a brand-new workflow from a non-default branch:

```bash
python3 scripts/tests.py run --core-journeys --gate-deploy --expected-commit "$sha"
```

Inspect every exact-commit run in the generated release matrix. It includes core
chat and reachability plus all signup and billing specs matched by
`RELEASE_GATE_SPEC_PATTERNS` in `scripts/run_tests.py`. Starting with the next
promotion, require the automatic aggregate `Release Gate / Core Journeys` result
in the separate main-only ruleset; do not add it to the shared main/dev ruleset.

**Step 5 — Create the PR**

```bash
gh pr create --base main --head dev --title "<short descriptive title>" --body "$(cat <<'EOF'
<PR description here>
EOF
)"
```

**Step 6 — Verify automated release publication**

After the PR is merged, `Publish GitHub Release` waits for the CLI, Python SDK, and self-host image workflows from the exact merge commit. It verifies package and image provenance, creates the version tag, and publishes the GitHub pre-release. The CLI treats that published release as the `stable` channel. Use the workflow's manual dispatch with the exact commit only to recover a missed automatic trigger.

---

## Creating Releases

**IMPORTANT: Only create a release when the user explicitly asks for one**, OR as part of a PR workflow when the user asked to create a PR. Never create a release on your own initiative at other times.

Releases are published automatically as **pre-releases** while the product line is below 1.0 (`0.x`). Publication is fail-closed: all required workflows and artifacts must exist for the same `main` commit. Draft releases are optional editorial preparation; the automated publisher updates a matching draft or creates the release itself.

### Versioning Guidelines

OpenMates separates the **user-facing product line** from exact artifact versions:

- Product UI and marketing copy show `vMAJOR.MINOR`, for example `v0.36`.
- npm, PyPI, GHCR images, and GitHub release tags use exact SemVer/PEP 440 versions, for example `0.36.0-alpha.1`, `0.36.0a1`, or `v0.36.0-alpha.1` on the current prerelease train.
- `shared/config/product_version.json` is the source of truth: `userFacing` stores the product line, and `cli.stableBase` / `python.stableBase` store the fixed artifact base for that line.

Artifact releases use semantic versioning in the format `vMAJOR.MINOR.PATCH[-prerelease]`. The prerelease suffix is a version-train identifier only; it is never used as a product label in the UI, README, release titles or marketing copy. Use the status note "OpenMates is under active development, and new functions arrive regularly." wherever a status line is needed.

| Suffix        | Example          | When to use                                                                |
| ------------- | ---------------- | -------------------------------------------------------------------------- |
| `-alpha[.N]`  | `v0.36.0-alpha.1` | Prerelease artifacts of the `0.x` product lines, published from `dev`      |
| none          | `v1.0.0`         | Production-ready; all major user flows work reliably                       |

**Current phase:** `0.x`, under active development — the app currently shows **v0.36** as the user-facing product line. Dev artifacts publish on a fixed prerelease train such as `0.36.0-alpha.N` for npm/GHCR and `0.36.0aN` for PyPI. The next minor product line is `v0.36`.

**How to bump the version:**

- **Prerelease artifact** (`v0.36.0-alpha.0` → `v0.36.0-alpha.1`): additional dev publishes inside the same product line
- **Minor product line** (`v0.36` → `v0.36`): new features added or significant changes
- **Major change** (`v0.x` → `v1.0.0`): when core user flows are stable and the app is ready for a broader audience — **always confirm with the user before doing this**

**How to determine the next version:**

```bash
# Check current latest release tag on GitHub
gh release list --limit 5

# Or check git tags
git tag --sort=-v:refname | head -5
```

Inspect the commits going into the PR and decide:

- Mostly `fix:` commits → stay in the current product line; dev package/image workflows publish the next prerelease artifact automatically
- Any `feat:` commits → consider a new minor product line (e.g. `v0.36` → `v0.36`)
- Major milestone reached → consult the user before bumping major

**Note:** Run `python3 scripts/bump_alpha_version_line.py --minor <X>` when bumping the minor product line. Keep `userFacing` aligned with the short product line, e.g. `v0.36`, while `cli.stableBase` / `python.stableBase` define the fixed artifact base, e.g. `0.36.0`. Dev publishes prereleases on that fixed train (`0.36.0-alpha.0`, then `0.36.0-alpha.1` for npm/GHCR; `0.36.0a0`, then `0.36.0a1` for PyPI). Main publishes the configured stable base (`0.36.0`) and skips if that exact version is already published. After the stable base exists on PyPI, bump the product minor line before publishing more Python prereleases because PEP 440 alpha versions sort below the stable base. Keep `frontend/packages/ui/src/i18n/sources/signup/main.yml` → `version_title` aligned with `userFacing`, then regenerate locale JSON files (see `docs/contributing/guides/i18n.md`).

### Release Workflow

**Step 1 — Determine the next version tag**

```bash
gh release list --limit 3   # see current latest tag
```

Decide on the next tag (e.g. `v0.36.0-alpha`) based on the versioning rules above.

**Step 2 — Write release notes**

Write human-readable release notes aimed at **users and contributors** (not just a commit dump). Use the PR description as input but write in a more public-facing tone. Structure:

```markdown
## What's new in <version>

<1-3 sentence overview of the release>

## Features

- <user-facing description of feature 1>
- <user-facing description of feature 2>

## Bug Fixes

- <what was broken and is now fixed>

## Improvements

- <notable internal improvements that affect user experience>
```

Keep it concise. Skip purely internal changes (`chore:`, `ci:`, `build:`) unless they affect users.

**Step 3 — Create a draft pre-release**

```bash
gh release create <tag> \
  --target main \
  --title "<tag>" \
  --notes "$(cat <<'EOF'
<release notes here>
EOF
)" \
  --draft \
  --prerelease
```

Example:

```bash
gh release create v0.36.0-alpha \
  --target main \
  --title "v0.36: short summary of the release" \
  --notes "$(cat <<'EOF'
## What's new in v0.36

This release adds support for X and fixes several issues with Y.

## Features
- Added support for ...

## Bug Fixes
- Fixed an issue where ...
EOF
)" \
  --draft \
  --prerelease
```

**Step 4 — Report back to the user**

After creating the PR, tell the user:

- The PR URL
- The exact artifact version that will be published
- That GitHub publication will happen only after all required `main` artifact workflows succeed

The user publishes the release manually after merging, or can ask you to publish it:

```bash
gh release edit <tag> --draft=false
```

---

## Linting and Code Quality

**ALWAYS run the lint script after making code changes** to verify that your changes haven't introduced any errors.

### Lint Script Usage

The `scripts/lint_changed.sh` script checks uncommitted changes for linting and type errors.

**File type options:**

- `--py` - Python files (.py)
- `--ts` - TypeScript files (.ts, .tsx)
- `--svelte` - Svelte files (.svelte)
- `--css` - CSS files (.css)
- `--html` - HTML files (.html)

**Targeting options (always use these):**

- `--path <file|dir>` - Limit checks to a specific file or directory (repeatable)
- `-- <file|dir> ...` - Treat remaining args as target paths

**Examples:**

```bash
./scripts/lint_changed.sh --py --path backend/core/api              # Only Python changes in API
./scripts/lint_changed.sh --ts --svelte --path frontend/packages/ui # Only UI frontend changes
./scripts/lint_changed.sh --py --ts --path backend --path frontend/apps/web_app # Mixed changes
```

### Best Practices

- Always limit checks to the specific files or folders you touched
- Limit checks to changed file types (don't check TypeScript if you only modified Python)
- **CRITICAL**: Before every git commit, run the linter on all modified files and fix all errors
- **CRITICAL**: Only commit when the linter shows NO errors for modified files

### Pre-existing Linter Errors in Unrelated Files

When the linter reports errors in files **you did not modify**, apply this judgment:

- **Trivial, isolated fix** (e.g., unused import, missing type annotation on a single line):
  Fix it and include it in your commit with a note, e.g. `chore: fix pre-existing lint error in X`.

- **Complex or risky fix** (e.g., type error requiring logic changes, multiple files affected):
  Do NOT fix it. Report it to the user instead, noting the file and error. Only fix errors
  in files you actually changed.

- **If unsure**: Report it to the user, don't fix it.

The goal is a clean repo over time — but not at the cost of risky out-of-scope changes.
