# Discord quiet hours, the service check, morning message and evening summary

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
- **Service check.** The same wrapper asks the orchestration service for every other post
  (`devhost notify outgoing`, sender = script name): a notice about a finished Task or a chat that is gone is
  kept back, and the same notice (same sender, chat and reason, whatever the numbers in the text) goes out at
  most once in 6 hours. Production alarms (`prod_*`, infrastructure, security, status server) always pass, as
  do the helpers the service already decided for. Without the service the post is sent.
- **One morning message (11:00, every day; owner format of 23 Dec).** Sent by the orchestration service
  (`devhost summary morning --apply`), one message for all projects: first what needs Marco's answer (at most
  three points, each with its recommendation), then one picture of what was finished since the evening with
  the real screenshots from the chats, then one line per project only where something is stuck. No commit
  lists, usage numbers or server blips; if nothing happened it is one line. It is built from the records
  alone, without a model, so it can never fall back to raw notes. Questions, reminders and finished-work
  messages that are due in the same round travel inside it instead of going out on their own. The former
  per-project Python briefing, the progress report, the separate daily focus message and the connector's
  own reminder message are gone.
- **Questions.** A held question or result of `agent_question.py` is handed to the service's queue when it is due
  (`devhost notify keep`), so all questions of one round leave as one message. An answered question is
  dropped, and a reminder never goes out next to its own question.
- **Evening summary (19:30, Monday to Friday).** Sent by the orchestration service
  (`devhost summary evening --apply`), not by this script: a handful of plain lines (what was finished today,
  what waits on Marco), one small graphic for the day (finished, still in progress, waiting on him) and up
  to three proof pictures from the day's finished work. It passes the same gate and format rules as every
  other message; details stay on the Tasks.
- **Timers** (user units, `systemctl --user`): `openmates-discord-briefing.timer`
  (`*-*-* 10:50:00 Europe/Berlin`, prepares `devhost summary morning --apply`, which leaves with the 11:00 round) and
  `openmates-discord-evening.timer` (`Mon..Fri *-*-* 19:30:00 Europe/Berlin`, runs
  `devhost summary evening --apply`). Each runs once a day.
- Tests: `scripts/tests/test_discord_quiet.py`.
