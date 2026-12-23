# Handover: TASK-1604 newsletter (Apple beta + 40C3, three designs)

## Done
- Deployed to dev in 6df94be210: designs classic/gradient/mates (`newsletter_designs.py`, `newsletter-designs/*.mjml`), issue `backend/newsletters/issues/apple-beta-and-40c3.yml` with public TestFlight link https://testflight.apple.com/join/jbHpeV9F, `--design`/`--subject-prefix` (preview modes only; refused with `--send`), plain-text link/row fixes, spec assertion `newsletter.campaign.design-previews`, `/dev/preview/newsletter-drafts`.
- 208 newsletter/email tests green in E2B on 6df94be210.
- Three test emails "[Draft A/B/C]" sent ONLY to `$ADMIN_NOTIFY_EMAIL` inside the api container (Brevo accepted). Nothing sent to subscribers, nothing scheduled.
- Discord ❓ to Marco: design choice (A/B/C, recommended C) with screenshots; separate ❓ for the root-owned folder.
- Canonical checkout cleaned twice of identical leftovers. `backend/newsletters` is now owned by superdev again (Marco chowned), so deploys/fast-forwards work.

## Not done
- Preview page CSS fix in worktree (`frontend/apps/web_app/src/routes/dev/preview/newsletter-drafts/+page.svelte`): toggle label contrast, flex-wrap, column stacking under 760px, iframe max-width 100%. Not deployed.
- TASK-1604 not marked Done (waiting for that deploy).
- Subscriber broadcast: only after Marco's explicit yes on a design.

## Next step
1. Confirm the canonical checkout is clean and fast-forwarded to origin/dev (`git -C /home/superdev/projects/OpenMates status`).
2. In this worktree, the other modified files equal origin/dev content; sync the worktree to origin/dev so only `+page.svelte` differs, then deploy: `python3 scripts/sessions.py deploy --title "fix: newsletter drafts preview page contrast and phone layout" --message "..."` (trailers as in 6df94be210: Specifications feature.newsletter-campaigns@1, Plan: none).
3. Screenshot https://app.dev.openmates.org/dev/preview/newsletter-drafts in E2B (`/tmp/claude-1001/s/347956192139/scratchpad/nl/page.mjs` via `e2b-run --cwd`), send to user.
4. `openmates tasks done 78fcc503-3ad4-4108-a280-edd6570b4790`, then `agent_question.py done` only when no waits remain.

## Open decisions
- Marco: which design (A classic, B gradient, C mates) and any copy changes. Then broadcast with manifest `design:` set (never `--design` with `--send`).

## References
- Task 78fcc503-3ad4-4108-a280-edd6570b4790; session 4ea8; deployed commit 6df94be210.
- Waiter bb48e78eed (chown / design answer). Footer "Open" invisibility bug: Task 83217220. Voice calls left out (TASK-4103).
- Never print the admin address; read it as `$ADMIN_NOTIFY_EMAIL` inside the container.
