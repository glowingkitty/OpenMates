---
paths:
  - "docs/plans/**"
  - "specifications/**"
---
# Planning

- Discover source, tests, Specifications and prior decisions before asking.
  A clear implementation request authorizes routine implementation and focused
  verification. Ask only for unresolved behavior, material risk or scope.
- Durable `docs/plans/<slug>/plan.yml` for the risk areas listed in CLAUDE.md
  ("Discover, specify, prove") and multi-session work; only explicitly required
  checks gate completion. Validate with `scripts/plan_validate.py <plan>`;
  verify with `scripts/plan_verify.py <plan> --phase complete`.
- Specifications when defining/changing a product contract (design/UI
  included); engineering workflow changes need none. They are updated in the
  same commit as the code, without an owner approval of their text (owner,
  6 Dec); only UI/design changes need his approval, on `/dev/preview`.
- Keep refactors coherent: move call sites with the implementation.
