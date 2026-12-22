# Discord quiet hours, morning briefing and evening summary

Owner rule (22 Dec): Discord pushes from the dev server respect the connector's quiet hours (20:00 to
10:30 Berlin, `quiet_hours.py` in the dev connector checkout; the one place the times are set, together
with `MORNING_BRIEFING_AT`, `EVENING_SUMMARY_AT` and `EVENING_SUMMARY_WEEKDAYS`). There is no override.

- **Hold.** `scripts/discord_quiet.py` wraps `urllib.request.urlopen` (installed when `notification_log`
  is imported). A Discord webhook post inside quiet hours is stored in the private notification log with
  `held: true` (full text and attachments, 14 days) and answered with a `held-` confirmation, so senders
  (`agent_question.py`, `discord_webhook.py`, run_tests, health and cron scripts) need no change.
  `/home/superdev/bin/notify-marco` calls `discord_quiet.hold_message` itself. If the policy file cannot be
  loaded the push is sent and a warning goes to stderr: a notification is never lost.
- **Read.** The connector `notifications` tool lists them (`kind=held` for the overnight pile); each entry is
  marked HELD.
- **Morning briefing (10:30, every day).** `scripts/discord_digest.py morning`: one message per project from
  the unbriefed held entries, what needs Marco first. Projects with nothing new get nothing.
- **Evening summary (19:30, Monday to Friday).** `scripts/discord_digest.py evening`: one calm, encouraging
  message per project with activity today.
- **Summaries.** One plain API call to Claude Sonnet (`claude-sonnet-5-5`, key from the dev Vault) and, if that
  fails for any reason, Gemini through AI Studio (`gemini-3-flash-preview`). If both fail the project gets a
  plain list instead of nothing. No Claude Code session is involved.
- **Timers** (user units, `systemctl --user`): `openmates-discord-briefing.timer`
  (`*-*-* 10:30:00 Europe/Berlin`) and `openmates-discord-evening.timer`
  (`Mon..Fri *-*-* 19:30:00 Europe/Berlin`). Both run the digest once a day; the digest itself refuses to run
  inside quiet hours or on weekends (evening).
- Tests: `scripts/tests/test_discord_quiet.py`.
