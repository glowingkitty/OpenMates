---
name: verify-component-preview
description: Verify material changes to a web component's visible, interactive, or responsive behavior in runner-local bare preview before broader use-case specs. Do not use for mechanical edits with unchanged behavior.
---

# Verify Component Preview

Use this workflow before a broader route-level or use-case Playwright spec when
accepted work materially changes a component's visible, interactive, or
responsive behavior. Reuse existing preview fixtures and focused specs whenever
they cover the changed behavior. A mechanical edit with unchanged behavior does
not require a new preview fixture or spec. If Figma is involved, run
`figma-reference` first.

## Owner approval comes first

A new component or a changed look needs Marco's approval before it reaches the
product (owner rule, 6 Dec 2026): build it as a proposal under
`frontend/packages/ui/src/components/ui-proposals/<slug>/`, verify it with this
workflow, deploy the proposal, then ask with `scripts/ui_approval.py request`
and wait. The review page is `/dev/preview/compare/<slug>` (before and after
side by side). Flow: `docs/architecture/frontend/ui-approval.md`.

## Required Order

1. Identify every component materially changed by the task.
2. Ensure each component that needs focused proof has a colocated
   `ComponentName.preview.ts` fixture
   with one semantically valid default state and named variants where static
   state differs.
3. Open the component in runner-local bare capture mode for every automated
   inspection, test, screenshot, and recording. The focused spec navigates to:
   `/dev/preview/{component-path}?theme=light&background=%23dbeafe&width={width}&chrome=0`.
   Isolated GitHub CI supplies the `http://localhost:5173` base URL and exact
   candidate build; do not hardcode or pass `app.dev.openmates.org`.
4. Confirm the page shows only the component on the requested background. The
   preview toolbar, component catalogue, breadcrumb, props editor, variant bar,
   viewport guides, and status bar must not be visible.
5. If no focused component spec exists, create it under
   `frontend/apps/web_app/tests/components/`. Keep component specs separate
   from route-level and full use-case specs.
6. In the focused spec, drive meaningful hover, focus, keyboard, click,
   expanded/collapsed, on/off, loading, empty, error, and responsive states that
   apply to the component. Assert layout geometry, control visibility, icon
   presence, readable labels, clipping/overflow, and interaction results before
   each named proof checkpoint. At each checkpoint attach a named screenshot
   (`testInfo.attach('<state>-<width>', { body: await locator.screenshot(),
   contentType: 'image/png' })`) so the artifact holds one image per state.
7. Publish the immutable candidate with `sessions.py ci-source`, submit the
   focused spec through `ci_coordinator.py`, review its component-only artifact,
   and fix objective defects before creating, extending, or running the broader
   use-case spec. Open the screenshots yourself and send them to the user with
   `SendUserFile` right after each run (one line each: state shown, visible
   defects), including runs that still show defects you are about to fix. Do
   not hold them back for the final reply. The account-free marker routes it to the GitHub Vite-only
   profile; it must not start Docker/backend, build the CLI, or build the
   production web app. Do not deploy or wait for Vercel to obtain this proof.

## Component Spec Contract

- Include `// playwright-account: not_required reason=isolated_component_preview`
  when the fixture performs no authenticated server action.
- Navigate only to a URL-configured bare preview with `chrome=0`; never inspect
  or record the configuration UI.
- Use the `.preview.ts` default fixture when testing the standard state. Use
  query parameters for `theme`, `background`, `width`, `variant`, and `props`
  for every non-default input or configuration; do not operate the old preview
  controls to configure state.
- Assert the component and its behavior directly. Never use
  `preview-toolbar`, `preview-back-link`, `breadcrumb-name`,
  `preview-status-bar`, the props editor, or the component catalogue as proof
  that a component rendered correctly.
- The preview route's internal readiness marker may be used only to wait for
  mounting. It is not a product assertion or proof checkpoint.
- Use phone and laptop profiles only when responsive behavior differs.
- Retain the focused component artifact before moving to full-flow verification.
  Retrieve its existing recordings using the receipt's `ci_evidence_command`.
  Final chat links only the latest successful recording per requested check/flow,
  or its latest available failed recording if that request never succeeded.
  Include distinct required views; omit duplicates and superseded attempts, with
  no appendix of all recordings. Report missing recordings/upload failures for
  selected evidence explicitly. Extra edited/captioned proof production follows
  the accepted scope; selected recording delivery is mandatory.

## Stop Conditions

Do not continue to the broader use-case spec before the component screenshots
of the current candidate have been viewed and sent to the user.

Do not continue to the broader use-case spec when the focused component has a
missing or wrong icon, hidden control, overlap, clipping, overflow, invalid
default state, broken hover/focus/click behavior, render error, or unexplained
responsive difference. Fix and rerun the component spec first.

Do not modify a component or component spec owned by another live session.
Report the exact conflicting file and continue with non-conflicting workflow
or audit work.
