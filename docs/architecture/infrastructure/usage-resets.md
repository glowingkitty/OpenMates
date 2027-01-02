# Weekly usage resets: no restriction while one is left

Owner rule (23 Dec 2026), per provider (Claude, Codex), evaluated separately:

- **A** A weekly reset is available: no hard stop, no voice reserve, no switch to a cheaper model, no held
  messages, no project weekly cap. Chats run up to 99% used.
- **B** At 1% left with a reset available: apply it (automatically when an official interface allows it,
  otherwise an urgent push to the owner at 3% and 1%), then continue under A if another one remains.
- **C** No reset available, or the reset data is unreadable, stale or from an unknown source: the normal
  limits (Claude switch at 30% left, voice-only at 10% left, hard floors).
- **D** A reset with a known expiry is applied 2 hours before it expires (one configurable value), at any
  usage percentage, earliest first. Without an automatic way, a reminder is pushed 3 hours and 1 hour before.

## Stored state

`~/.cache/openmates/usage-guard/reset-state.json`, one entry per provider: `available`, `source`
(`owner-confirmed`, `cli`, `official-api`), `kind`, `count` (null = unknown), `expiry`, `valid_until`,
`applied_at`. The limit code reads only this file (`owner_usage.reset_unrestricted`); it never polls a UI.
Applying a reset is logged in `reset-log.jsonl` under one lock so rules B and D cannot use two resets for
one event. Codex reports its resets through the official app-server (`account/rateLimits/read`,
`account/rateLimitResetCredit/consume`). Claude Code shows no count; the state is owner-confirmed.
