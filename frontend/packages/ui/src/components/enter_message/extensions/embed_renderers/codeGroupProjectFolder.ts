// figma-visual-proof: not-required (reuses the owner-approved Projects folder tile; checked on /dev/preview, owner approval 6 Dec)
/**
 * A reply that wrote more than 5 files to the chat's Project shows them as the Projects
 * folder tile (projects/ProjectFolderPreview, owner-approved 6 Dec) instead of a row of
 * code cards. Up to 5 files stay code or diff cards in one horizontal row.
 */
import { get } from "svelte/store";
import ProjectFolderPreview from "../../../projects/ProjectFolderPreview.svelte";
import type { EmbedNodeAttributes } from "../../../../message_parsing/types";
import { resolveEmbed, decodeToonContent } from "../../../../services/embedResolver";
import { chatProjectFocusStore, type ChatProjectFocus } from "../../../../stores/chatProjectFocusStore";
import { projectFolderEntries } from "../../../../utils/projectFolderEntries";
import { mount, unmount, onEmbedCleanup, isEmbedTargetDisposed } from "./mountedEmbedLifecycle";

/** More files than this in one reply become the folder tile. */
export const PROJECT_FOLDER_MIN_FILES = 5;

/** One pending wait for the chat's Project per group, replaced when the group re-renders. */
const pendingFocusWaits = new WeakMap<HTMLElement, () => void>();

async function itemFilename(item: EmbedNodeAttributes): Promise<string> {
  const embedId = item.contentRef?.startsWith("embed:") ? item.contentRef.slice("embed:".length) : "";
  if (embedId) {
    const embedData = await resolveEmbed(embedId, { chatId: item.sourceChatId });
    const decoded = embedData?.content ? await decodeToonContent(embedData.content) : null;
    if (typeof decoded?.filename === "string" && decoded.filename.trim()) return decoded.filename;
  }
  return item.filename ?? "";
}

async function mountFolderTile(
  items: EmbedNodeAttributes[],
  content: HTMLElement,
  focus: ChatProjectFocus,
  clearContent: () => void,
): Promise<void> {
  // Groups arrive newest-first (for the card row); the tile lists files in the reply's order.
  const paths = await Promise.all([...items].reverse().map(itemFilename));
  if (isEmbedTargetDisposed(content)) return;
  clearContent();
  const target = document.createElement("div");
  target.className = "code-project-folder";
  target.dataset.testid = "chat-reply-project-folder";
  content.appendChild(target);
  const component = mount(ProjectFolderPreview, {
    target,
    props: {
      id: `chat-reply-folder-${items[0]?.id ?? focus.projectId}`,
      name: focus.name,
      statusText: `${items.length} files`,
      entries: projectFolderEntries(paths.filter(Boolean)),
      onFullscreen: () => {
        window.location.hash = `project-id=${encodeURIComponent(focus.projectId)}`;
      },
    },
  });
  onEmbedCleanup(target, () => unmount(component));
}

/**
 * Renders the folder tile when the group has more than 5 files in a Project chat and
 * returns true; otherwise returns false and the caller renders the code-card row. When the
 * chat's Project is resolved only after this render, the tile replaces the row then.
 */
export async function renderCodeGroupAsProjectFolder(
  items: EmbedNodeAttributes[],
  content: HTMLElement,
  clearContent: () => void,
): Promise<boolean> {
  pendingFocusWaits.get(content)?.();
  pendingFocusWaits.delete(content);
  if (items.length <= PROJECT_FOLDER_MIN_FILES) return false;
  const focus = get(chatProjectFocusStore);
  if (focus) {
    await mountFolderTile(items, content, focus, clearContent);
    return true;
  }
  let done = false;
  let unsubscribe: () => void = () => undefined;
  unsubscribe = chatProjectFocusStore.subscribe((next) => {
    if (!next || done || isEmbedTargetDisposed(content)) return;
    done = true;
    pendingFocusWaits.delete(content);
    queueMicrotask(() => unsubscribe());
    mountFolderTile(items, content, next, clearContent).catch((error: unknown) => {
      console.error("[codeGroupProjectFolder] Could not show the Project folder tile:", error);
    });
  });
  if (!done) {
    pendingFocusWaits.set(content, unsubscribe);
    onEmbedCleanup(content, unsubscribe);
  }
  return false;
}
