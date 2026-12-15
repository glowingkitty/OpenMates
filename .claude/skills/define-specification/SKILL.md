---
name: define-specification
description: Discover, draft and validate a compact permanent OpenMates Specification, updated in the same commit as the code it describes
user-invocable: true
argument-hint: "<feature or existing specification ID>"
---

## Workflow

1. Search `specifications/generated/registry.yml`, existing Specifications,
   semantic pages, Plans, tests, source surfaces, and tracker context before
   drafting. Prefer extending an existing Specification for the owning feature,
   app skill, or shared behavior before creating a separate bundle. Record the
   closest existing contracts and why they cannot cover the behavior when a new
   bundle is necessary. Reuse shared models and architecture assertions rather
   than copying; individual focus-mode contracts reference the shared lifecycle.
2. Create or edit `specification.yml` plus `examples.yml` only in the active
   session worktree. Keep `specification.yml` compact; examples remain separate
   and are loaded for ambiguity and test derivation. Every new or changed
   requirement/assertion must have one or two concrete examples in `examples.yml`
   mapped via case `assertion_ids: [<id>]` or assertion
   `depends_on: [examples.<group>]` (one or two cases in that group), with realistic inputs or state, the action,
   and observable expected behavior. Write examples for the person approving the
   requirement: short natural-language `given`, `when`, `then` sentences, or a
   concrete `input: {language: sh, code: ...}` command and readable `expect` output.
   Do not use dictionaries of internal flags, fixture IDs and booleans as the
   human-facing example. Keep machine fixtures in tests. A reader must understand
   the scenario without decoding field names or nested tables.
   Reuse and update suitable examples where
   possible. Check coverage against the changed assertions before validation;
   an unrelated example elsewhere in the bundle does not satisfy this rule.
3. Validate with `python3 scripts/specifications.py validate <bundle>`, then run
   `python3 scripts/specifications.py generate`.
4. Commit the Specification together with the code and tests it describes, in
   the same deploy. No owner approval of the Specification text is needed
   (owner rule, 6 Dec 2026), and no approval PDF or `specifications.py approve`
   record: the deploy gate only validates the bundle, its test links and the
   generated artifacts. Name the changed Specification in the push. Owner
   approval is needed only for new or changed UI, on `/dev/preview`
   (`docs/architecture/frontend/ui-approval.md`); once he approved a UI change,
   write it into its Specification in that same commit.

## Rules

- Specifications define durable truth; never modify one merely to match code or tests.
- Describe observable agent behavior in the owning product contract when it is a
  promised outcome; keep prompt wording and implementation tactics in the app's
  instruction sources. Backfilling documents current behavior without treating
  known defects as approved truth.
- New features and semantic changes update the Specification in the same
  commit, without an approval round. A product decision the owner has not made
  yet is asked as a normal question (one ❓), never as a Specification review.
- Canonical surfaces are REST API, CLI, SDKs (npm/pip), and GUI (web/Apple).
- Do not add Specification references to product source headers.
