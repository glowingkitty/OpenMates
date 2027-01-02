# Timeline interface: wire contract (back end, area B)

Status: draft v2 (24 Dec 2026). Nothing in this contract is live on dev yet: the back end is held until
the 24 December release has been merged, so that it cannot ride along.
Until then every client reader answers "not available".
 Owner of this file: timeline build chat B.
Chats A, C and D build against these names. A change to a name or shape is announced to the
lead chat first. Specifications: `feature.timeline-card-details` (new), `feature.chat-awareness`
and `feature.chat-orchestration` (orchestrator exception, approved by Marco on 24 Dec).

Everything below is additive, ignored by the current app, and off unless the user's account is
on the timeline allowlist (see "Switch"). For every other account all payloads stay exactly as
today: the new keys are left out, not sent as null. The timeline uses the existing sync of the web app, so the new field arrives through it.

## 0. Switch

- Backend config `feature_flags.timeline_card_details` (bool, default off) plus
  `feature_flags.timeline_card_details_allowlist` (list of hashed user ids). Both must match for a
  user; the dev server lists the test account first, then the owner's account.
- The client asks once per connection:
  `-> {"type": "timeline_capabilities_get", "payload": {}}`
  `<- {"type": "timeline_capabilities", "payload": {"card_details": true|false, "orchestrator": true|false}}`
  When `card_details` is false the timeline shows only what it can derive on the device
  (CONTRACT.md "Card details before the back end is on").

- How other accounts stay unchanged (each point needs a test that compares the payload keys):
  - Sync feed (Rust data layer): `encrypted_card_meta` is NOT in the fixed column list. The API asks
    for it with an explicit request option that it sets only for an enabled user; without the option
    the column is not selected and the key does not exist in the row.
  - Every Python sync, load-more and broadcast payload adds the key only for an enabled user.
  - A write from an account that is not enabled is ignored for this field; nothing is stored.
  - `card_meta`, `card_meta_ready` and `chat_work_state` are sent to enabled users only.

## 1. Card details: `encrypted_card_meta`

One new nullable chat field, `chats.encrypted_card_meta` (text). Ciphertext of
`JSON.stringify(CardMeta)` encrypted with the chat key using exactly the function that encrypts
`encrypted_chat_summary` today (`encryptWithChatKey` / Rust `chat_crypto`). No new cryptography.
The server never reads it.

Decrypted shape = `CardMeta` in `frontend/apps/web_app/src/routes/dev/timeline/lib/core/types.ts`:

```ts
interface CardMeta {           // v: 1
  v: 1;
  line?: string;               // <= 140 chars
  doneMeans?: { text: string; checked: boolean }[];          // <= 5 points
  question?: { heading: string; text: string; multiple?: boolean;
               choices: { id: string; label: string; action?: 'camera' | 'file' | 'answer' }[] }; // <= 6 choices
  picture?: { kind: ResultKind; embedId: string };           // newest visual embed of the chat
  progress?: { done: number; total: number };
  updatedAt: number;           // ms, set by the device that encrypts; newer wins on merge
}
```

Readers ignore a blob whose `v` they do not know (no guessing). Writers keep unknown keys.

### Where it travels (same places as `encrypted_chat_summary`)

| Path | Field |
|---|---|
| Initial / phased sync chat records, load-more chats | `encrypted_card_meta` (string or absent) |
| `encrypted_chat_metadata` broadcast to the owner's other devices | `encrypted_card_meta` |
| IndexedDB chat record (`Chat` type in `frontend/packages/ui/src/types/chat.ts`) | `encrypted_card_meta?: string \| null` |
| Client -> server write | `update_post_processing_metadata` payload field `encrypted_card_meta` |
| Sealed recovery (all devices off) | `chat_metadata_recovery_jobs` field `card_meta` -> `encrypted_card_meta` |

The field is present only when the switch is on for the user; otherwise it is left out of every
payload. The current app's screens never read it (they keep the field in the chat record only).

### How plaintext card details reach a device

1. At an important step (the turn finished, the assistant asks the user something, a visual
   result was created) the server builds the plaintext card details for that chat.
2. It sends them to the owner's online devices inside the existing event
   `post_processing_completed` as `card_meta: CardMeta` (plaintext, transient, never stored),
   and, for a step inside a running turn, as
   `{"type": "card_meta_ready", "payload": {"chat_id", "task_id", "card_meta": CardMeta}}`.
3. Exactly as with the summary today, the device encrypts it with the chat key and sends
   `update_post_processing_metadata {chat_id, encrypted_card_meta, versions?}`; the server stores
   it and broadcasts `encrypted_chat_metadata {chat_id, encrypted_card_meta}` to the other devices.
   To build: today that handler broadcasts only when title, summary or follow-ups got new versions,
   so a write with card details alone does not reach the other devices yet.
4. When no device is online, the same plaintext goes into the sealed generated-metadata job
   (`METADATA_FIELDS["card_meta"] = "encrypted_card_meta"`, X25519 recovery key, 7 days). The next
   device that connects opens it, encrypts with the chat key and stores it through the same write.

Client reader (chat B owns it): `routes/dev/timeline/lib/data/cardMeta.ts`
`readCardMeta(chat)` decrypts `chat.encrypted_card_meta`; `writeCardMeta(chatId, meta)` encrypts
and sends the write above. A missing or undecryptable blob gives `undefined` and is reported,
never filled in.

## 2. State: running / needs you / done

Plaintext, no content: the server only says which chat is working or waiting.

- Push to all of the owner's devices:
  `{"type": "chat_work_state", "payload": {"chat_id", "state": "running"|"needs_you"|"done", "since": <ms>}}`
- Snapshot on connect / on demand:
  `-> {"type": "chat_work_states_get", "payload": {}}`
  `<- {"type": "chat_work_states", "payload": {"states": [{"chat_id", "state", "since"}]}}`
  Only chats that are `running` or `needs_you` are listed; every other chat is `done`.
- Sources: the running AI task of a chat (`running`), a spawned chat's `waiting_for_user`
  (`SpawnedChatState`) or a stored question in the newest card details (`needs_you`), the end of
  the turn (`done`). Kept in the cache for 72 hours, like the spawned-chat state.

## 3. The orchestrator conversation and its one-time consent

One ordinary chat per user, client-encrypted with its own chat key, marked as the user's
orchestrator conversation ("the conversation"). Its id is created on the device the first time
the user speaks with no card open.

### Consent calls (WebSocket)

```
-> {"type": "orchestrator_consent_get", "payload": {}}
<- {"type": "orchestrator_consent", "payload": {
      "state": "unknown" | "granted" | "declined" | "unavailable",
      "orchestrator_chat_id": "<uuid>" | null,
      "decided_at": <ms> | null }}

-> {"type": "orchestrator_consent_set", "payload": {
      "decision": "granted" | "declined",
      "orchestrator_chat_id": "<uuid>" }}          // the conversation's chat id
<- {"type": "orchestrator_consent", "payload": {...same as above...}}  // also broadcast to the owner's other devices
```

- Question text shown once: "May I know which chats you have, and write in them when you ask me to?"
- Revoking = `orchestrator_consent_set {decision: "declined"}` (Settings). Effective at once:
  the next turn of the conversation gets no records and no cross-chat writes.
- Every consent message gets an answer. `unavailable` means nothing was read or stored: switched off for this
  account, or no answer from the data layer within 2 seconds. It is never shown as saved and is not sent to other devices.
- `asked` is a client-only state (`conversation.consent` in chat D's `api.svelte.ts`).
- Client module (chat B owns it): `routes/dev/timeline/lib/data/consent.svelte.ts` with `readConsent()`,
  `setConsent(decision, orchestratorChatId)` and `onConsentChanged(listener)`. `null` from the first two
  means the switch is off for this account and nothing was stored.
- Stored server-side per user (user id and its hash, orchestrator chat id, decision, time). No chat
  content. The consent is valid ONLY for turns in `orchestrator_chat_id`.
- The table is `public.orchestrator_consents`. Its rules live in the data layer
  (`src/orchestrator_conversation.rs`), read fresh for every use; anything unreadable counts as no consent.
  The row is tied to the account by a foreign key, so it is removed in the transaction that deletes the
  account, and a decision for a deleted account is refused.

### Sending what the user said

Now: the message carries no chat records. The device finds the card the sentence belongs to (section 5) and sends the
words there itself. The records on the message and the writing by the conversation's own model, described in the rest
of this section, are a later step and not built.

The user's words go as a normal message in the conversation's chat through the existing send path
(`chat_turn_preflight` / `chat_turn_admit` / `chat_message_added`). Before send, the device ranks
the user's chats ON THE DEVICE (a new ranking in the Rust client core over locally decrypted titles
and summaries; no such ranking exists in the code today, `@related-chats` is only specified) and adds at most eight records to the turn's routing context
frame (`chat_turn_context_ready`, phase `routing`):

```json
"context": {
  "orchestrator_chat_records": [
    { "chat_id": "<uuid>", "title": "Bakery logo", "line": "Three variants ready",
      "state": "needs_you", "project_id": "<uuid or null>" }
  ]
}
```

Never messages. Max 8 records, title <= 200, line <= 140 chars. The server drops the field unless
consent is `granted` and the frame's chat id equals `orchestrator_chat_id`, and checks every
`chat_id` belongs to the user. The records enter model context as delimited untrusted data.

Reading transcript parts: only through the existing device search job (`read_chat` orchestration
job, device-executed, bounded excerpts), allowed for record chat ids only. To build: that job accepts
linked chats only today.

### What the orchestrator may do (server-enforced)

- Start a chat: existing `start-chat` skill (job `start_chat`, device-executed).
- Write into a chat: existing `send-to-spawned-chat` skill, widened for this one conversation to
  any chat id from the turn's records (to build; linked chats only today), and only in a
  user-requested turn. Loop limits, the
  "user requested only" rule and "visible on both sides" stay unchanged.
- Every other chat keeps `chat-orchestration.safety.linked-chats-only` unchanged.

### The answer

The assistant answer streams like any chat answer. Two extra events, both stored by the device as
client-encrypted system messages in the conversation's chat (JSON `type`, like
`chat_orchestration` events today):

```
<- {"type": "orchestrator_answer_cards", "payload": {
      "chat_id": "<orchestrator chat id>", "message_id": "<assistant message id>",
      "cards": [ { "chat_id": "<uuid>", "relation": "started" | "changed" | "talked_about" } ] }}
      // 0..3 cards; shown under the answer as "In this answer"; may be empty (then nothing is shown)

<- {"type": "orchestrator_project_switch", "payload": {
      "chat_id": "<orchestrator chat id>", "message_id": "<assistant message id>",
      "project_id": "<uuid>" | null }}            // automatic project switch line in the conversation
```

Chat B's client part stores them, chat D only reads them from the conversation's messages. Stored JSON:
`{"type": "orchestrator_answer_cards", "message_id": "<assistant message id>", "cards": [...]}` and
`{"type": "orchestrator_project_switch", "message_id": "<assistant message id>", "project_id": "..."}`.
`message_id` says which answer the entry belongs to. The id of the stored system message is derived from
that id and the type, so two online devices store one entry, not two. Card titles are resolved on the
device from its own chats.

Follow-up suggestions under an answer are the existing `follow_up_request_suggestions`.

## 4. New chats while no device is online (plan only, not built tonight)

See `plan.yml` task `night-chats`: reuse the workflow chat delivery
(`workflows.chat-delivery.pending-private`) or a small stock of device-registered chat ids with
wrapped chat key and recovery public key. The server never gets a chat key.

## 5. Which card a sentence belongs to

Specification: `feature.conversation-routing`. The device asks before it sends; the answer changes nothing by itself.

```
-> {"type": "orchestrator_route_get", "payload": {
      "request_id": "<uuid>", "chat_id": "<orchestrator chat id>",
      "route": {
        "sentence": "...",                      // personal data replaced, at most 2000 characters
        "open_card": { "title", "line", "project" } | null,     // the card in Now; project is its name or null
        "cards": [ { "title", "line", "project" } ],            // at most 8, best match first
        "projects": [ "<name>" ],                               // at most 40
        "splits": [ { "first_end", "second_start" } ] } }}      // at most 3, in Unicode characters

<- {"type": "orchestrator_route", "payload": { "request_id": "<uuid>", "answers": { ... } | null }}
```

- Built and read only by the Rust client core (`client/orchestrator_moment.rs`, `client/orchestrator_route.rs`).
- The API hands `{enabled, user_id, chat_id, route}` to `POST /internal/v1/orchestrator-questions` of the data layer.
  That address alone decides: it refuses while `enabled` is false, reads the stored consent (section 3) for exactly this
  `chat_id`, and writes the questions only for a clear stored yes. No consent, a withdrawn one or one that cannot be read
  is refused, and a `route` that carries a consent is refused too. The decision model answers, and the API passes the answers on unread.
- At most 500 questions per account and UTC day, counted by the data layer after the stored yes; a restart begins again at zero.
- `answers: null`: switched off, no consent, the day's limit, no answer in time, or an error. The server gives up after 2 seconds, the device after 2.5.
- Without the consent the device sends no `orchestrator_route_get` at all: no sentence, no card, no project name. The words
  go into the conversation as before. A withdrawn consent counts at once, also for a sentence on its way. A server that never answers is
  asked once per connection.
- With a card in Now the server also asks `amends`: does the sentence only change the request just made? A client that
  does not know this answer ignores it, and a client that misses it decides without it.
- Nothing of the question or the answers is stored or logged.

News for a running call (an answer is ready on its card, or it is unclear which card was meant):

```
-> {"type": "orchestrator_call_news", "payload": {
      "creator_chat_id": "<orchestrator chat id>", "spawned_chat_id": "<chat of the card>",
      "event_message_id": "<uuid>", "title": "..." | absent, "text": "..." } }   // personal data replaced; at most 200 and 800 characters
```

- No answer. The server speaks it through the existing spoken updates of a call (`chat_orchestration_interpretation.py`)
  once nobody is speaking. It does nothing while the part is switched off, without the stored yes for exactly this
  conversation, or without a call running in it. Until spoken the news is kept sealed in the cache, never logged.
