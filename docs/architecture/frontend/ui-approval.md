# UI approval: no new or changed UI without the owner's OK on /dev/preview

Owner rule, 6 Dec 2026. Applies to web and Apple, to every agent (Claude, Codex,
sub-agents) and to every chat.

## Why

Agents kept inventing UI Marco never approved. The trigger: in the agentic coding
recordings a separate "file folder" view appeared, a completely different
container type, although Marco had made it clear that coding chats must show
files with the **existing** Projects file/folder embed preview UI (the folder
tile, `projects/ProjectFolderPreview`, and the code cards) that the
Projects workspace already uses. Building a new container next to an existing
component splits the product's look, needs its own Apple port and tests, and
costs Marco review rounds to undo. Asking first is cheaper.

## The rule

1. **Preview and approval first.** Before building a new UI component or changing
   how an existing one looks (layout, spacing, colour, typography, icons, new
   container, new state), put it on `/dev/preview` with realistic example data and
   ask Marco to review it. A change to existing UI shows **before and after side by
   side** on `/dev/preview/compare/<slug>`. Only after his explicit approval may it
   be built into the product.
2. **Reuse first.** Reuse existing components and embeds (the Projects file/folder
   embed preview, code cards, focus-mode activation, `UnifiedEmbedPreview`, ...).
   Never invent a new container type to show something an existing component
   already covers. If you believe a new component is truly needed, that belief is
   itself a proposal that goes through (1).
3. **Apple.** Same rule, with the approved web preview as the reference: the
   proposal adds a simulator screenshot of the Apple version next to the web
   before/after (Apple preview host: `docs/architecture/apple/component-previews.md`).

Not covered: logic-only edits of a component (script, props wiring, test ids,
translations) whose rendering is unchanged, and bug fixes that do not change the
look. Restoring a look Marco already approved is fine with a waiver (below).

## Flow

1. Create the proposal (needs no approval, can be deployed to dev):
   - `frontend/packages/ui/src/components/ui-proposals/<slug>/proposal.ts` exporting a
     `UiProposal` (`ui-proposals/types.ts`): title, summary, `reuses`, `before`
     (the current component path, `null` only for a genuinely new component) and
     `after`.
   - For a change: `After.svelte` (an edited copy of the component, imports made
     absolute) and `After.preview.ts` with **realistic** fixture data (real-looking
     file names, messages, numbers; never "foo", "lorem ipsum" or placeholders).
   - Apple: put the simulator screenshot(s) next to it and import them as
     `apple: { before, after }` image URLs.
2. Verify it like any component (`/verify-component-preview`), deploy it to dev,
   take a screenshot of the compare page.
3. Ask Marco, one push, and wait:
   `python3 scripts/ui_approval.py request --slug <slug> --summary "<what changes>" --attach <compare.png> [--apple-screenshot <sim.png>]`.
   It checks the proposal is on `origin/dev`, sends one ❓ push with the link
   `https://app.dev.openmates.org/dev/preview/compare/<slug>` and registers a
   waiter so the chat is reopened when he answers. Park the work meanwhile.
4. On his approving connector message (receipt in its header):
   `python3 scripts/ui_approval.py trailers --slug <slug> --receipt <receipt>`
   verifies it and prints the deploy flags. Apply the change to the real
   component, write the approved change into its Specification
   (`specifications/.../specification.yml` or `examples.yml`, no owner approval
   of that text needed), delete the proposal folder, and deploy it all in one
   commit with those flags:
   `sessions.py deploy --title ... --message ... --trailer "UI-Approved: <receipt>" --trailer "UI-Approval-Preview: /dev/preview/compare/<slug>"`.
   If he asks for changes, update the proposal and request again.

Ad-hoc comparison of two existing preview paths, without a manifest:
`/dev/preview/compare/adhoc?before=<path>&after=<path>[&beforeVariant=..&afterVariant=..&beforeProps=<json>&afterProps=<json>&theme=dark&width=480]`.
`/dev/preview/compare` lists open proposals.

## Enforcement (`scripts/ui_approval_guard.py`)

- **What it flags:** a new `.svelte` file or new SwiftUI view file; a changed
  `<style>` block or inline `style=` / `style:` in a `.svelte` file; any change to
  a frontend `.css` file; changed SwiftUI visual modifier lines (`.padding(`,
  `.font(`, `.foregroundStyle(`, `Color(`, `RoundedRectangle(` ...).
- **Exempt:** `ui-proposals/`, `/dev/` routes, `*.preview.ts`, tests, generated
  files, the Apple `DevPreview` host, and deletions. Product code importing
  `ui-proposals/` is always refused.
- **Markers (commit trailers):** `UI-Approved: <receipt>` (required);
  `UI-Approval-Preview: /dev/preview/compare/<slug>` (which proposal; written by
  the helper); `UI-Look-Unchanged: <reason, 20+ chars>` only for a pixel-identical
  refactor or restoring an already approved look. It can never waive a new
  component, and using it for a visible change breaks the owner's rule.
- **Specification with it (owner, 6 Dec 12:12):** a commit carrying
  `UI-Approved` must also change a Specification bundle file
  (`specifications/**.yml`, not `generated/`): each approved UI change is
  written into its spec in the same commit. The spec text itself needs no owner
  approval; the deploy refuses an approved UI change without it, and CI checks
  it for commits from 6 Dec 12:00 UTC on.
- **Where:** `sessions.py deploy` (preflight, before any expensive gate) refuses
  a missing marker and verifies every `UI-Approved` receipt live with
  `owner_message.py verify` (issued by Marco's connector to this chat). GitHub CI
  (`.github/workflows/ui-approval-guard.yml`) re-checks every pushed commit since
  the rule's start for a well-formed marker; receipts expire after 48 hours, so
  only the deploy can verify them.

Why this design: the proposal sandbox lets an agent show real, live UI on dev
without touching the product, so asking costs nothing; approval is tied to the
existing, unforgeable owner-connector receipt instead of a new approvals ledger;
and the check is a cheap text diff that runs before any build.

Tests: `scripts/tests/test_ui_approval_guard.py`,
`frontend/apps/web_app/src/routes/dev/preview/compare/compareConfig.test.ts`,
`frontend/apps/web_app/tests/components/ui-compare-preview.spec.ts`.
