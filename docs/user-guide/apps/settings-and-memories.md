---
status: active
doc_type: guide
audience:
  - end-users
last_verified: 2026-06-11
claims:
  - id: user-guide-apps-settings-and-memories-source
    type: unit
    claim: The Settings and Memories guide is grounded in app memory settings components.
    file: scripts/tests/test_user_guide_app_docs_claims.py
    assertion: user-guide-apps-settings-and-memories-source
---

# Memories

> Save your preferences so your digital team mates remember them across conversations.

Memories save facts, preferences, and reusable guidance across conversations. Go to **Settings → Memories** to create, edit, or delete a personal memory. You can also ask your mate to remember something or review a suggestion and save it.

## When memories are included

New personal memories are set to **Include automatically**. If your message is relevant, your mate can use the memory right away. The chat shows an **Included memories** notice. In the memory’s settings you can choose:

- **Include automatically** uses the memory when relevant, without an approval prompt.
- **Always ask** shows a prompt so you can approve or decline before the memory is used.
- **Only when I mention it** keeps the memory hidden from the assistant until you select it with an explicit @-mention.

Existing memories with a saved mode keep it. A memory with no saved mode uses **Include automatically**.

## Privacy and sync

Personal memories are encrypted on your device before storage and sync across your devices. To decide what is relevant, the assistant can see the title and when-to-use text of memories set to **Include automatically** or **Always ask**. Your device shares the selected memory body transiently when its mode permits it or when you explicitly mention it.

Apps also provide read-only public memories that load when relevant. Project memories require active Project access.

## Related

- [Apps](./app-store.md) -- Browse and manage apps and their settings
- [Skills](./skills.md) -- Skills can use your saved data when you give permission
- [Focus Modes](./focus-modes.md) -- Focus modes can access your data for personalised guidance
