---
name: verify-ui-change
description: Verify changed UI appearance or interaction behavior against exact source in isolated GitHub CI, with deploy or visual smoke only when the accepted scope requires it. Do not trigger for mechanical UI-file edits with unchanged behavior.
user-invocable: true
argument-hint: "<spec-name>.spec.ts [--account N]"
---

# Verify UI Change

Use this skill when accepted work changes web UI appearance, interaction,
responsive behavior, Playwright behavior, or Apple/web visual parity and needs
browser verification. Do not invoke it solely because a mechanical refactor,
rename, generated-file update, or non-visual change touches a UI file. It composes existing OpenMates
guardrails; it does not replace `sessions.py deploy`, `scripts/tests.py`, or
`scripts/verify_parity.py`.

## Policy

Browser E2E and component proof run before deployment against the exact candidate
inside isolated GitHub CI. They never require a Vercel deployment or shared-dev
runtime. Scoped `dev` deploys through `sessions.py deploy` remain pre-authorized
for assigned implementation work and post-deploy visual smoke.

Ask first for production deploys, raw git commit/push, broad or unscoped dirty
deploys, destructive data/migrations, secrets, unclear privacy/billing/security
scope, same-file overlap that cannot be safely staged, or planning/review-only
requests.

Session edits should happen in the automatic worktree returned by
`python3 scripts/sessions.py worktree ensure --session <SESSION_ID>`. The root
checkout remains the orchestration control plane and the short-lived `dev`
integration point only.

## Workflow

1. Identify the exact Playwright spec and any account slot.
   ```bash
   python3 scripts/tests.py run --spec <name>.spec.ts --dry-run
   ```
   When a component's visible or interactive behavior changed, use
   `verify-component-preview` as the single source for focused preview setup and
   proof. Reuse an existing fixture/spec where it covers the change; do not create
   a new preview merely because a component file was edited. Broader route or flow
   specs come after any required focused component proof.

2. Ensure there is an active session and inspect blockers.
   ```bash
   python3 scripts/sessions.py status
   python3 scripts/sessions.py doctor --session <SESSION_ID>
   ```

3. Publish the immutable source and submit each relevant spec to isolated CI.
   ```bash
   python3 scripts/sessions.py ci-source --session <SESSION_ID>
   python3 scripts/ci_coordinator.py submit \
     --session <SESSION_ID> \
     --source <source-sha> \
     --spec <name>.spec.ts \
     --mode e2e
   python3 scripts/ci_coordinator.py wait <request-id>
   ```
   A multi-spec coordinator submission is split into one GitHub-hosted job per
   spec. Each job has its own disposable backend stack, database, accounts and
   runner-local web process. Never pass `--preview-url` for ordinary E2E.

4. Inspect the source-bound result and component artifact. A queued, running,
   stale, skipped or cleanup-incomplete job is not a pass. Fix objective defects
   and republish the candidate before continuing. Open the run's screenshots
   and send them to the user with `SendUserFile` after each run (one line each:
   what it shows, visible defects), not only in the final reply.
   Retrieve existing recordings. Successful `wait` retrieves the artifact; use
   `ci_coordinator.py result <request-id>` for failed/cancelled runs with a run ID.
   Run the receipt's `ci_evidence_command` and select final links from its
   inventory: only the latest successful recording per requested check/flow, or
   its latest available failed recording if that request never succeeded. Include
   distinct required views; omit duplicates and superseded attempts, with no
   appendix of all recordings. Report missing capture/upload failures for selected
   evidence explicitly. Follow `.claude/rules/testing.md` for the full policy.

5. After isolated CI is green, perform the scoped deploy for assigned
   implementation work.
   ```bash
   python3 scripts/sessions.py deploy --session <SESSION_ID> \
     --title "type: short description" \
     --message "Why this UI/spec change is needed and isolated CI evidence"
   ```
   Wait for the exact Vercel commit only when the task also needs post-deploy
   readiness, manual confirmation or visual smoke. Deployment is not E2E setup.

6. The dev server is not a test target (owner, 5 Dec; `.claude/rules/testing.md`):
   visual review uses the CI screenshots and recordings of the isolated run. A
   deployed visual smoke against `app.dev.openmates.org` is a dev-server test and
   needs Marco's OK first (`agent_question.py ask`, then the commands below
   prefixed `OPENMATES_DEV_TEST_APPROVAL=<receipt>`; the Bash guard refuses them
   otherwise). Only with that OK, and when the accepted task or Plan requires
   post-deploy review for a material user-visible change, run a deployed
   Playwright visual smoke against the affected route(s) after Playwright and
   before user confirmation or session completion. The helper captures laptop and
   mobile screenshots and hard-fails console/page/network/layout problems; it
   intentionally records `blocked` until the screenshots are reviewed:
   ```bash
   node frontend/apps/web_app/scripts/visual-smoke.mjs \
     --url https://app.dev.openmates.org/<route> \
     --session <SESSION_ID>
   ```

   Open the generated laptop and mobile PNGs. If objective visual defects appear
   (clipping, overlap, overflow, hidden controls, broken media, error text, long
   loading, or unresponsive primary controls), fix, redeploy, rerun Playwright if
   affected, and rerun visual smoke. If the screenshots are acceptable, record the
   pass explicitly:
   ```bash
   python3 scripts/sessions.py visual-smoke --session <SESSION_ID> \
     --url https://app.dev.openmates.org/<route> \
     --viewport laptop \
     --viewport mobile \
     --result passed \
     --method playwright \
     --run-id test-results/visual-smoke/<run>/summary.json \
     --summary "Reviewed laptop and mobile screenshots. Defects: none. Accepted differences: none."
   ```

   Use Firecrawl only as an explicit fallback when Playwright is impractical or
   blocked; keep calls minimal and record why. Skip only for Tier 0/non-visual
   work with `--skip-visual-smoke "reason"`.

7. When cross-client parity is in the accepted verification scope, use the parity wrapper after deploy.
   ```bash
   python3 scripts/verify_parity.py --run --web-spec <name>.spec.ts --apple build
   ```

## Failure Handling

- If `doctor` reports unrelated dirty files, keep the deploy scoped with tracked
  files, `--exclude`, or `--use-staged` for safe same-file hunks.
- If the spec is missing or untracked, include it in the immutable candidate;
  `ci-source` transports dirty candidate bytes without a branch or deploy.
- If candidate E2E fails, do not deploy merely to retry it. Inspect its isolated
  artifact, fix the cause, publish a new candidate and resubmit.
- If Vercel is not Ready after deployment, fix readiness before post-deploy
  visual smoke; this does not invalidate earlier exact-source E2E evidence.
- If the test fails, use `e2e-test-investigator` or `stabilize-e2e-pattern` for
  root-cause work rather than adding one-off waits.
- If visual smoke shows objective visual, error, loading, or responsiveness
  defects, fix them automatically, redeploy, and rerun it before completion.

## Output

Return a concise verification note:

```markdown
Source: <candidate sha>
Spec: <name>.spec.ts
Isolated CI: <request id and GitHub Actions run id>
Recordings: <latest success per requested flow; latest failure only if never successful; required views only; or selected-evidence missing/upload reason>
Deployed commit: <sha or not required>
Visual smoke: <summary path/screenshot paths or skipped reason>
Result: <passed|failed|blocked>
Blocker: <only if blocked>
```
