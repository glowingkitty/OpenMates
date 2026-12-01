---
paths:
  - "pnpm-lock.yaml"
  - "package.json"
  - "**/Cargo.lock"
  - "**/Cargo.toml"
  - "**/requirements*.txt"
  - ".github/dependabot.yml"
  - "scripts/security_monitoring/**"
---

# Dependency security (Dependabot)

- Open Dependabot alerts are handled by the daily dev-server lane
  `scripts/security_monitor.py dependabot` (docs:
  `docs/architecture/infrastructure/security-monitoring.md`, contract
  `security-monitoring.dependabot.daily-lane`). Critical/high daily,
  medium/low Mondays; fixes go to dev only and reach production with the next
  release PR. Never merge to `main`, never create Dependabot or other branches.
- Manual security fixes follow the same rules: oldest fixing version that is
  at least 7 days old (younger only for actively exploited flaws with the
  integrity checks of `release_age.py`); check new transitive packages too.
  npm transitive fixes: a minimal pin in root `package.json` `pnpm.overrides`
  plus the lockfile. Cargo: if `cargo update --precise` resolves elsewhere,
  pin `=<version>` temporarily, then restore the range.
- Major upgrades, no-fix alerts and GitHub Actions alerts are owner decisions:
  the lane creates one Task each; do not upgrade majors as a "security fix"
  without that decision.
