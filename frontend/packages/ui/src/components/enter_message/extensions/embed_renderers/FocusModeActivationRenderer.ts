/**
 * Renderer for focus_mode_activation embeds.
 *
 * Mounts FocusModeActivationEmbed.svelte which shows:
 * - A compact card with app icon + focus mode name
 * - A countdown timer (4,3,2,1) with progress bar
 * - Click-to-reject during countdown
 * - "Focus activated" state after countdown
 *
 * The renderer checks the current chat's active focus mode state (from IndexedDB/cache)
 * to determine if the focus mode is already active. If so, it passes `alreadyActive=true`
 * to the component, which skips the countdown and shows the activated state immediately.
 * This prevents the countdown from replaying when the user revisits a chat.
 *
 * On rejection the renderer:
 * 1. Dispatches a "focusModeRejected" custom event on document (picked up by ActiveChat)
 * 2. Sends a deactivation request to the backend via WebSocket
 */

import type { EmbedRenderer, EmbedRenderContext } from "./types";
import type { EmbedNodeAttributes } from "../../../../message_parsing/types";
import { mount, unmount, disposeEmbedTree } from "./mountedEmbedLifecycle";
import FocusModeActivationEmbed from "../../../embeds/focus_mode/FocusModeActivationEmbed.svelte";
import { setCleanHtml } from "../../../../utils/cleanHtml";
import { activeChatStore } from "../../../../stores/activeChatStore";
import { chatMetadataCache } from "../../../../services/chatMetadataCache";
import { chatDB } from "../../../../services/db";
import { activateProjectFocusAfterConsent } from "../../../../services/projectFocusSendPreflight";
import { createdProjectIsGone, createdProjectUndoAvailable } from "../../../../services/projectCreatedUndo";
import { deactivateProjectFocus, getActiveProjectFocus } from "../../../../services/projectService";
import { webSocketService } from "../../../../services/websocketService";
import { pendingFocusActivationStore } from "../../../../stores/pendingFocusActivationStore";
import { resolveEmbed, decodeToonContent } from "../../../../services/embedResolver";
import { loadSelectedProjectFocusDocuments } from "../../../../services/agenticProjectContextService";

// Track mounted components for cleanup
const mountedComponents = new WeakMap<HTMLElement, ReturnType<typeof mount>>();

export class FocusModeActivationRenderer implements EmbedRenderer {
  type = "focus-mode-activation";

  async render(context: EmbedRenderContext): Promise<void> {
    const { attrs, content } = context;

    // Extract focus mode metadata from attrs (parsed from JSON embed reference)
    const focusId = attrs.focus_id || "";
    const appId = attrs.app_id || "";
    const focusModeName = attrs.focus_mode_name || focusId;

    if (!focusId) {
      console.warn(
        "[FocusModeActivationRenderer] Missing focus_id in attrs, skipping render",
      );
      disposeEmbedTree(content, false);
      content.innerHTML = "";
      return;
    }

    // Check if this focus mode is already active on the current chat.
    // This prevents the countdown from replaying when the user revisits
    // a chat where a focus mode was previously activated.
    // `attrs.status` is the generic embed completion status, not the focus
    // activation state. A freshly suggested focus embed can be `finished` while
    // the user still has a chance to reject it.
    const chatId = activeChatStore.get() || "";
    const projectId = focusId.startsWith("project-") && !focusId.startsWith("project-focus:") ? focusId.slice("project-".length) : null;
    let alreadyActive = false;
    try {
      if (chatId) {
        const chat = await chatDB.getChat(chatId);
        if (chat) {
          const metadata = await chatMetadataCache.getDecryptedMetadata(chat);
          if (metadata?.activeFocusId === focusId) {
            alreadyActive = true;
          }
          if (projectId) alreadyActive = (await getActiveProjectFocus(chatId))?.project_id === projectId;
        }
      }
    } catch (e) {
      // Non-blocking: if we can't determine the active state, render inert historical content
      console.debug(
        "[FocusModeActivationRenderer] Could not check active focus state:",
        e,
      );
    }

    // An assistant-created Project activation has no countdown: it shows as the regular
    // activated embed unless the Project was undone. The "Created <name> project" event
    // with its Undo lives in the chat history (ProjectCreatedEvent), not in this embed.
    try {
      const embed = (context.decodedContent ? { content: null } : attrs.id ? await resolveEmbed(attrs.id) : null) as { content?: unknown } | null;
      const fields = context.decodedContent
        ?? (embed?.content ? ((await decodeToonContent(embed.content as string)) as Record<string, unknown> | null) : null);
      if (fields?.project_created === true && typeof fields.project_id === "string") {
        alreadyActive = !(createdProjectUndoAvailable() && await createdProjectIsGone(fields.project_id));
      }
    } catch (e) {
      console.debug("[FocusModeActivationRenderer] Could not read activation embed content:", e);
    }

    console.debug("[FocusModeActivationRenderer] Rendering:", {
      focusId,
      appId,
      focusModeName,
      embedId: attrs.id,
      alreadyActive,
    });

    // Cleanup any existing mounted component
    const existingComponent = mountedComponents.get(content);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn(
          "[FocusModeActivationRenderer] Error unmounting existing component:",
          e,
        );
      }
    }

    // Clear the content element
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    // Set data attributes for context menu detection in ChatMessage.svelte
    const container = content.parentElement || content;
    container.setAttribute("data-embed-type", "focus-mode-activation");
    container.setAttribute("data-focus-id", focusId);
    container.setAttribute("data-app-id", appId);
    container.setAttribute("data-focus-mode-name", focusModeName);

    try {
      const component = mount(FocusModeActivationEmbed, {
        target: content,
        props: {
          id: attrs.id || "",
          focusId,
          appId,
          focusModeName,
          alreadyActive,
          chatId,
          onAcceptProject: async () => {
            if (!projectId || activeChatStore.get() !== chatId) throw new Error("Project request is no longer current");
            const chat = await chatDB.getChat(chatId);
            let activation: Awaited<ReturnType<typeof activateProjectFocusAfterConsent>>;
            try {
              activation = await activateProjectFocusAfterConsent({
                projectId, chatId, requestId: attrs.id || "", teamId: chat?.team_id,
                approved: pendingFocusActivationStore.getPolicy(attrs.id || "") === "approval",
              });
            } catch (error) {
              console.error(`[ProjectFocusActivation] failed stage=activate_project code=${
                error instanceof Error && /^PROJECT_[A-Z_]+$/.test(error.message) ? error.message : "UNCLASSIFIED"
              }`);
              throw error;
            }
            const { chatSyncService } = await import("../../../../services/chatSyncService");
            let stage = "sync_metadata";
            try {
              await chatSyncService.applyConfirmedFocusActivation(chatId, activation.focus_id, activation.project_name);
              stage = "load_specialist";
              // figma-visual-proof: not-required. Read the selected documents through the existing consent card.
              const selected = pendingFocusActivationStore.getSelectedSpecialists(attrs.id || "");
              let specialistDocuments: Array<{ focus_id: string; item_id: string; revision: string; document: string }> = [];
              if (selected.length && selected.every(row => row.focus_id === `project-focus:${projectId}:${row.item_id}`)) {
                try {
                  const loaded = await loadSelectedProjectFocusDocuments(chatId, projectId, selected.map(row => row.item_id));
                  const available = selected.flatMap(row => {
                    const match = loaded.find(entry => entry.id === row.item_id && entry.revision === row.revision);
                    return match ? [{ focus_id: row.focus_id, item_id: match.id, revision: match.revision, document: match.markdown }] : [];
                  });
                  if (available.length === selected.length) specialistDocuments = available;
                } catch {
                  // A stale or invalid optional specialist must not block accepted Project access.
                }
              }
              stage = "send_decision";
              await webSocketService.sendMessage("project_focus_decision", {
                chat_id: chatId, request_id: attrs.id, accepted: true,
                ...(specialistDocuments.length === 1 ? { specialist_document: specialistDocuments[0] } : {}),
                ...(specialistDocuments.length > 1 ? { specialist_documents: specialistDocuments } : {}),
              });
            } catch (error) {
              console.error(`[ProjectFocusActivation] failed stage=${stage} code=UNCLASSIFIED`);
              await deactivateProjectFocus(chatId).catch(() => undefined);
              throw error;
            }
            pendingFocusActivationStore.clear(attrs.id || "");
          },
          onReject: (rejectedFocusId: string, rejectedName: string) => {
            if (activeChatStore.get() !== chatId) return;
            if (projectId) {
              void webSocketService.sendMessage("project_focus_decision", { chat_id: chatId, request_id: attrs.id, accepted: false });
              pendingFocusActivationStore.clear(attrs.id || "");
              return;
            }
            console.debug(
              "[FocusModeActivationRenderer] Focus mode rejected:",
              rejectedFocusId,
            );
            // Dispatch a custom event for ActiveChat / ChatMessage to handle
            // This will create a system message and deactivate the focus mode
            document.dispatchEvent(
              new CustomEvent("focusModeRejected", {
                bubbles: true,
                detail: {
                  focusId: rejectedFocusId,
                  focusModeName: rejectedName,
                  appId,
                  embedId: attrs.id,
                  chatId,
                },
              }),
            );
          },
          onDeactivate: (deactivatedFocusId: string) => {
            if (activeChatStore.get() !== chatId) return;
            console.debug(
              "[FocusModeActivationRenderer] Focus mode deactivated:",
              deactivatedFocusId,
            );
            document.dispatchEvent(
              new CustomEvent("focusModeDeactivated", {
                bubbles: true,
                detail: {
                  focusId: deactivatedFocusId,
                  appId,
                  embedId: attrs.id,
                  chatId,
                },
              }),
            );
          },
          onDetails: (detailsFocusId: string, detailsAppId: string) => {
            if (projectId) { window.location.hash = `project-id=${encodeURIComponent(projectId)}`; return; }
            if (detailsFocusId.startsWith("project-focus:")) {
              window.location.hash = `project-id=${encodeURIComponent(detailsFocusId.split(":")[1])}`;
              return;
            }
            console.debug(
              "[FocusModeActivationRenderer] Focus mode details requested:",
              detailsFocusId,
            );
            document.dispatchEvent(
              new CustomEvent("focusModeDetailsRequested", {
                bubbles: true,
                detail: {
                  focusId: detailsFocusId,
                  appId: detailsAppId,
                },
              }),
            );
          },
          onContextMenu: (
            event: MouseEvent | TouchEvent,
            state: { isActivated: boolean; isRejected: boolean },
          ) => {
            if (activeChatStore.get() !== chatId) return;
            console.debug(
              "[FocusModeActivationRenderer] Context menu requested:",
              { focusId, state },
            );
            document.dispatchEvent(
              new CustomEvent("focusModeContextMenu", {
                bubbles: true,
                detail: {
                  focusId,
                  appId,
                  focusModeName,
                  embedId: attrs.id,
                  chatId,
                  event,
                  isActivated: state.isActivated,
                  isRejected: state.isRejected,
                },
              }),
            );
          },
        },
      });

      mountedComponents.set(content, component);
    } catch (e) {
      console.error(
        "[FocusModeActivationRenderer] Error mounting component:",
        e,
      );
      disposeEmbedTree(content, false);
      setCleanHtml(content, `<span style="color: var(--color-grey-50); font-size: 12px;">Focus mode: ${focusModeName}</span>`);
    }
  }

  toMarkdown(attrs: EmbedNodeAttributes): string {
    const focusModeName =
      attrs.focus_mode_name || attrs.focus_id || "Focus mode";
    return `[Focus: ${focusModeName}]`;
  }

  destroy(context: EmbedRenderContext): void {
    const { content } = context;
    const existingComponent = mountedComponents.get(content);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn(
          "[FocusModeActivationRenderer] Error unmounting on destroy:",
          e,
        );
      }
      mountedComponents.delete(content);
    }
  }
}
