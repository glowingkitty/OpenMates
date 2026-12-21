import { cutNotificationBody, notificationBodyText } from "./notificationBodyText";
// frontend/packages/ui/src/services/chatSyncUpdatesPolicy.ts
// Flag gate for the chat-update / recovery decision helpers. Default builds use
// the TypeScript helpers of chatSyncUpdatesLogic.ts unchanged; with
// VITE_OPENMATES_RUST_CORE=1 the handlers await the shared Rust Worker `sync`
// unit through rustCore/sync/rustChatUpdatesPolicy.ts (loaded lazily, never
// bundled into default builds). There is no TypeScript fallback with the flag on.
export { messagePreview, recoveredThinkingFields } from "./chatSyncUpdatesLogic";

export const RUST_UPDATES_POLICY: boolean = import.meta.env.VITE_OPENMATES_RUST_CORE === "1";

/** Notice/OS notification body of a message: `[Type]` labels for embeds, Rust when the flag is on. */
export async function notificationBodyFor(content: string | undefined | null): Promise<string> {
  return RUST_UPDATES_POLICY
    ? (await rustUpdatesPolicy()).notificationBody(content)
    : notificationBodyText(content);
}

/** In-app notice body: the generic text when nothing readable is left, else cut to 120 units plus "...". */
export function noticeBody(body: string): string {
  const text = body.trim();
  return text ? cutNotificationBody(text, 120) : "New AI response ready";
}

export function rustUpdatesPolicy() {
  return import("./rustCore/sync/rustChatUpdatesPolicy");
}
