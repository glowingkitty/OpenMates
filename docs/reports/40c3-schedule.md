# 40C3 schedule: meetup slots, clashes and picks

Hamburg, 27–30 December 2026 (Day 1 to Day 4). Data as of 14 December 2026, 15:51 UTC. All times are Hamburg time.

## Recommendation

**Put the OpenMates meetup on Day 3, 18:45–19:45, and leave Onesie Makers where it is (Day 3, 16:00). No swap is needed.**

- No hall talk is scheduled in that hour: the talks end at 18:45 and start again at 19:45. At the same time there are only two Späti music/comedy slots and a game of Blood on the Clocktower.
- No other AI, privacy, self-hosting or open-source session overlaps it.
- You get a break after the Onesie meetup, and Day 4 stays free of hosting.

Risks: it is dinner time, and new self-organized sessions will still be added. Check again on Day 0.

**Also to do:** your three published meetups all have the room listed as **TBD**. Book rooms when booking opens a few days before the congress, and create the OpenMates session in the hub.

## Your days

| Day | Time | Meetup | Clash with a similar topic? |
|---|---|---|---|
| 1 (27 Dec) | 15:00–16:00 | Social Media Without Enshittification | None. The related talk on decentralized identity is at 22:30. |
| 2 (28 Dec) | 17:30–18:30 | AI and Mental Health | No direct one. The Digital Omnibus workshop (EU data law) overlaps from 18:00. |
| 3 (29 Dec) | 16:00–17:00 | Onesie Makers | None. No sewing or craft session overlaps. |
| 3 (29 Dec) | **18:45–19:45** | **OpenMates (proposed)** | None. |

Related sessions just before the mental health meetup, useful for inviting people: "Do you have trust issues with your AI?" (14:00) and "The Internet is for agents now" (16:30). There is also a German exchange on AI in software development, listed at 15:00, but its host says that time is a placeholder. Check that it does not move onto 17:30.

### Other options for the OpenMates meetup

| Option | Verdict |
|---|---|
| Day 3, 16:00, Onesie moves to Day 4 (your current idea) | Works, as nothing on AI or privacy overlaps. But it forces Onesie onto the short last day. If you do this, 12:00–13:00 is a good Onesie slot. |
| Day 3, 17:00–18:00 | Second half overlaps "Haunted by Design" (data brokers and AI, 17:30). |
| Day 4, any time before closing | Not recommended. Privacy tools (11:55) and private AI inference (12:25) compete for exactly your audience, and people are leaving. |

## Picks

★ = top pick. "Hall talk" means the official programme in the halls access, distribute, fork, inspect and modify. These are normally recorded, so a missed one can usually be watched later. Self-organized sessions usually cannot. (de) = German.

| Day, time | Room | Session | Why | Clash |
|---|---|---|---|---|
| D1 11:35 | distribute | Notes from AI Hell | AI agents acting for people | Same time as the next one |
| D1 11:35 | inspect | KI-Bullshit im Beruf (de) | AI at work, job worries | Same time as the one above |
| ★ D1 17:30 | modify | I Broke Your "Secure Agent" by Teaching it a Novel ConLang | Agent security | None |
| D1 20:40 | modify | Gestrickte Subversion (de) | Political knitting | None |
| ★ D1 21:35 | access | We don't need Mythos, we have Mythos at home | Running open models yourself for security work | Same time as "RIP AI" |
| D1 21:35 | modify | "RIP AI" (de) | AI companions and grief | Same time as Mythos |
| ★ D1 22:30 | modify | Abolish centralized identity | Moving beyond server-controlled accounts | None |
| D1 night, 00:15 | distribute | Textile Repairs for Everyone | Mending and sewing | None |
| D2 13:00–14:30 | no room yet | Hacking LLM Chatbots (workshop) | Hands-on agent attacks | Overlaps the next two by 30 min |
| ★ D2 14:00 | no room yet | Do you have trust issues with your AI? | Trusting AI you do not host | Same time as the next one |
| D2 14:20 | fork | Small, quirky, needy: language models from scratch | Small local models | Same time as trust issues |
| D2 15:00 | TBD | KI in der Softwareentwicklung (de) | How AI changes coding | Time not final |
| ★ D2 16:30 | no room yet | The Internet is for agents now | A message board built for AI agents | None (ends 15 min before your meetup) |
| D2 22:05 | inspect | Market power in the AI industry and the Digital Markets Act | AI and open competition | None |
| D3 11:00 | TBA | A Primer on LLM Security and Secure LLMOps | Running models safely | None among your picks |
| D3 12:00 | modify | Embroidery between oppression and empowerment | Making | None |
| D3 17:30 | access | Haunted by Design | Data brokers and AI | None |
| D3 19:45 | modify | Weaponizing Privacy (Safari tracking prevention) | Privacy | Starts as the OpenMates meetup ends |
| D3 21:10 | fork | 10 Years of Open-Source Machine Building | Making and open source | None |
| D4 11:00 | access | Scaling Firefox Security in the Age of LLMs | AI agents on a large open-source codebase | None |
| D4 11:55 | access | Model Citizens Need Privacy Tools | Legal threats to privacy software | Overlaps the next one by 30 min |
| ★ D4 12:25 | distribute | Confidential VMs do not keep prompts confidential | Limits of "private" AI inference; directly relevant to OpenMates | See above |

No pick overlaps one of your meetups, including the proposed OpenMates hour.

## How complete the data is

- **323 entries:** 93 on Day 1, 113 on Day 2, 90 on Day 3, 27 on Day 4. This covers 224 official programme items, 77 self-organized sessions and 22 assembly events.
- Three official sources agree on 323: the merged schedule export, the hub API's calendar feed, and the hub's own schedule page. Every slug on the hub's self-organized and assembly lists is in the export.
- Every entry has a day, start, end and description. **Rooms are the weak point:** 31 have no room at all, and many others say "TBD" or a free-text place.
- **It will change.** Sessions are added up to and during the congress. The Lounge programme (abfahrplan) was not yet released and is not included.
- Hub "projects" and unpublished drafts are not sessions and are not included.
- Picks come from titles and descriptions, searched by keyword and read in part. Nobody has checked talk quality.

Sources:

- Everything: `https://fahrplan.events.ccc.de/congress/2026/schedules/schedule.v2.json`
- Official programme only: `…/schedules/fahrplan.v2.json`
- Calendar feed: `https://api.events.ccc.de/congress/2026/ical/events/`
- Hub page: `https://events.ccc.de/congress/2026/hub/en/schedule/`

## Proposal: CCC events in OpenMates event search (not implemented)

**Today.** The events app already searches GPN24 and 37C3–39C3 through the `pretalx` provider (`backend/apps/events/providers/pretalx.py`). 40C3 is missing.

**Source.** Use the public merged export `schedule.v2.json`. No key or login is needed. The classic `schedule.json` would work with the current parser but held only 230 of the 323 entries, so it misses most self-organized sessions. The hub API's JSON lists need a login; its calendar feed is open and a fallback. The v2 format is marked beta.

**Changes.**

1. Add a parser for the v2 format and a `40c3` conference entry with its aliases.
2. Make "CCC congress" mean the current year (today it points to 39C3).
3. Add 40C3 to the skill's provider and conference lists in `app.yml`.
4. Update the events Specification and tests with a synthetic schedule fixture.

**Refresh.** Keep the current 2-hour cache; use 10–15 minutes from 26 to 30 December, with conditional requests (the server sends an ETag). Keep serving the last good copy if a refresh fails, as now.

**Filters.** Day, time window ("what is on now or next"), text, room, language, session type, and official versus self-organized. The last one needs a second list (official programme or `?kind=official` calendar) to compare against.

**Privacy.** Download the whole schedule and search it on our server, so the user's question never reaches CCC. Store no favourites or hub accounts. Return speaker names only as published. Always link back to the hub page. Ask the hub team (hub@cccv.de) about reuse terms before release.

**Other CCC events.** GPN, Easterhegg, Camp and future Congresses publish similar exports. Keep one small entry per event (name, dates, export URL, format) instead of code per event. Do not guess URLs: 40C3 moved them compared with 39C3.

**Effort.** Small: one parser, configuration and tests, about one focused agent chat plus CI. It should ship before 26 December to be useful.

The matching proposal for the second app is deliberately not in this public repository. It is in TASK-6722.
