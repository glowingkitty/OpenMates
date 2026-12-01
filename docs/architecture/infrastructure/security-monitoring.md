# Automated security monitoring

Contract: `specifications/architecture/security-monitoring`.
Plan: `docs/plans/security-monitoring/plan.yml`.

The system watches for security advisories, exploitation signals and vendor
incidents that affect what OpenMates actually runs, judges real impact with a
read-only AI triage, applies guarded fixes to dev only, and tells the operator
what is left to do.

```mermaid
flowchart TD
    subgraph Servers["Hetzner servers: prod (core), upload, preview"]
        R["Host reporter (systemd, no login account)<br/>daily + boot + after apt"]
    end
    R -- "signed + encrypted report<br/>Hetzner private network only" --> C

    subgraph Dev["Dev server (private network address from local config)"]
        C["Collector<br/>verifies signer, rejects replays/extra fields"]
        I["Inventory (daily + after deploy)<br/>lockfiles, images, OS, kernels, vendors,<br/>skill providers, dev tools, CI actions<br/>+ not-used list with reasons"]
        S["Hourly source checks (no AI)<br/>OSV/MAL, GHSA, Dependabot, Ubuntu/Debian/Alpine,<br/>CISA KEV, EPSS, vendor bulletins, news"]
        M{"Match + score + dedupe"}
        X["Suppressed<br/>not used / recorded not-affected"]
        G["Daily digest only"]
        D{"Already triaged for these facts?<br/>triage chat already running?"}
        T["Triage chat (Claude, read-only)<br/>applicability, reachability,<br/>exploitability, blast radius"]
        V{"Verdict"}
        F["Fix chat (separate, structured input only)<br/>allowlisted fix, release-age rules,<br/>isolated CI, deploy to dev"]
        H["Intrusion signals (no AI)<br/>unknown key login, new key, sshd config,<br/>new account/sudoers, modified files"]
        N["Notifier (fixed templates)"]
    end

    C --> I
    C --> H
    I --> M
    S --> M
    M -- "not used / known verdict" --> X
    M -- "weak match, not critical" --> G
    M -- "relevant" --> D
    D -- "yes: carry forward, no new chat" --> G
    D -- "new or material change" --> T
    T --> V
    V -- "not affected (remembered)" --> G
    V -- "low" --> G
    V -- "fix soon" --> N
    V -- "urgent" --> F
    F --> N
    H --> N
    N --> DC["Discord #security"]
    N --> EM["Email"]
    N --> TK["OpenMates Task (fix soon)"]
    DC & EM --> OP(("Operator: prod release,<br/>server patch/reboot,<br/>secret rotation"))
```

## Rules in short

- **No false alarms for things we don't run.** The not-used list carries a
  reason for each entry, and anything installed on a host is never "not used".
- **One chat per change.** An advisory is triaged once per material change
  (new version or environment, severity up, first known exploitation, public
  exploit, advisory changed or withdrawn). Unread or unhandled notifications
  never start another chat. Only one triage chat runs at a time.
- **Read-only triage, separate fix.** Advisory and web text is untrusted. The
  fix chat only sees validated verdict fields and cannot touch agent config, CI
  workflows, deployment templates, secrets or this system's code.
- **Release age.** Routine updates wait 7 days. Security fixes use the oldest
  fixing version. At 72h or older it applies immediately. Younger versions apply
  only for reachable, exposed or exploited issues after integrity checks pass.
  Otherwise the fix chat mitigates first.
- **Dev only.** Production deploys, server patching, reboots and secret rotation
  stay manual and appear as a checklist in each notification.
- **Never silent.** Source failures, triage failures, failed or reverted fixes,
  stale host reports and a stopped watcher alert immediately. The daily digest
  proves liveness.

## Daily Dependabot lane (owner decision 1 Dec)

Goal: the owner can ignore GitHub's Dependabot emails. Entry point
`scripts/security_monitor.py dependabot` (module
`scripts/security_monitoring/dependabot_lane.py`), cron 05:50 UTC in the managed
security-monitoring crontab block. It is deterministic; AI runs only inside a
fix chat when a fix is due.

1. Read the open Dependabot alerts (`gh api .../dependabot/alerts`), group them
   per package; the target is the highest first-patched version of the group.
2. Read the installed versions from the dev checkout's `pnpm-lock.yaml` and
   `Cargo.lock` files. Already at or above the target on dev: skipped. The alert
   stays open on GitHub until the next release PR reaches `main`.
3. Critical and high: every day. Medium and low: Mondays only (weekly batch).
4. Same-major bump that passes the 7-day release-age rule: one guarded fix chat
   (`security-fix` skill via `autofix.run_fix`): own session, path guard,
   isolated CI, `sessions.py deploy` to dev only, dev smoke check. Max
   `autofixes_per_day` (3) shared with the other lanes. A package is tried once
   per target version; a failed or refused try becomes a Task.
5. Fixed version younger than 7 days: waits silently, retried daily.
6. Major upgrade, no fixed version, GitHub Actions, failed fix: one OpenMates
   Task per package (label `security`), created once.
7. At most one Discord notice per day (`agent_question.py notice`), only when a
   fix was deployed to dev or a new Task needs the owner. Otherwise silent.

Never: merging to `main`, production deploys, Dependabot PR branches (the repo
allows only `dev` and `main`, so automated security-update PRs stay off;
`.github/dependabot.yml` lists npm, pip, cargo, docker and GitHub Actions with
`open-pull-requests-limit: 0` so every manifest is scanned). Outside PRs stay
suggestions. Dry run: `python3 scripts/security_monitor.py --dry-run dependabot`.
Tests: `scripts/tests/test_security_monitoring_dependabot_lane.py`.
