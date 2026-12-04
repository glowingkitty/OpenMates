// figma-visual-proof: not-required — the folder card has no Figma frame; verified in the chat-project-folder-card component preview screenshots.
// Renders the folder card that collects the Project files one assistant reply wrote
// (Specification assertion projects.agentic.folder-card). The group node is built by
// message_parsing/projectFilesGrouping.ts; each child is a normal code embed.

import { mount, unmount } from "./mountedEmbedLifecycle";
import type { EmbedRenderer, EmbedRenderContext } from "./types";
import type { EmbedNodeAttributes } from "../../../../message_parsing/types";
import ChatProjectFolderCard from "../../../embeds/projects/ChatProjectFolderCard.svelte";
import type { ProjectFolderItem } from "../../../embeds/projects/chatProjectFolderCardTypes";
import { resolveEmbed, decodeToonContent } from "../../../../services/embedResolver";
import { dispatchEmbedFullscreen } from "../../../../services/embedFullscreenController";
import { PROJECT_FILES_GROUP_TYPE } from "../../../../message_parsing/projectFilesGrouping";

const mountedComponents = new WeakMap<HTMLElement, ReturnType<typeof mount>>();

type Status = ProjectFolderItem["status"];

function embedIdOf(item: EmbedNodeAttributes): string {
  return item.contentRef?.startsWith("embed:") ? item.contentRef.slice("embed:".length) : item.id;
}

/** Read one code embed from the store and merge it into the folder item. */
async function loadItem(attrs: EmbedNodeAttributes): Promise<ProjectFolderItem> {
  const embedId = embedIdOf(attrs);
  const base: ProjectFolderItem = {
    embedId,
    path: attrs.project_path || attrs.filename || embedId,
    change: attrs.project_change === "changed" ? "changed" : "new",
    status: "finished",
  };
  const embedData = await resolveEmbed(embedId, { chatId: attrs.sourceChatId });
  const decoded = embedData?.content ? await decodeToonContent(embedData.content) : null;
  const status = (decoded?.status || embedData?.status || "finished") as Status;
  return {
    ...base,
    status,
    language: decoded?.language || undefined,
    lineCount: decoded?.lineCount || 0,
    codeContent: decoded?.code || "",
  };
}

export class ProjectFilesGroupRenderer implements EmbedRenderer {
  type = PROJECT_FILES_GROUP_TYPE;

  async render(context: EmbedRenderContext): Promise<void> {
    const { attrs, container, content } = context;
    this.destroy(context);
    container.setAttribute("data-testid", "project-files-group-renderer");
    container.setAttribute("data-embed-type", PROJECT_FILES_GROUP_TYPE);
    const children = attrs.groupedItems || [];
    const items = await Promise.all(children.map(loadItem));
    // A newer render may have replaced this one while the embeds were loading.
    this.destroy(context);

    const byId = new Map(children.map((child) => [embedIdOf(child), child]));
    const component = mount(ChatProjectFolderCard, {
      target: content,
      props: {
        items,
        isMobile: false,
        onOpenFile: (item: ProjectFolderItem) => {
          const child = byId.get(item.embedId);
          dispatchEmbedFullscreen({
            embedId: item.embedId,
            embedData: null,
            decodedContent: {
              code: item.codeContent || "",
              language: item.language || "text",
              filename: item.path,
              lineCount: item.lineCount || 0,
              status: item.status,
            },
            embedType: "code",
            attrs: child,
            sourceChatId: child?.sourceChatId ?? null,
          });
        },
        refreshItem: (item: ProjectFolderItem) => {
          const child = byId.get(item.embedId);
          return child ? loadItem(child) : Promise.resolve(item);
        },
      },
    });
    mountedComponents.set(content, component);
  }

  toMarkdown(attrs: EmbedNodeAttributes): string {
    return (attrs.groupedItems || [])
      .map((item) =>
        "```json\n" +
        JSON.stringify({
          type: "code",
          embed_id: embedIdOf(item),
          project_path: item.project_path,
          project_change: item.project_change,
        }) +
        "\n```",
      )
      .join("\n\n");
  }

  update(context: EmbedRenderContext): boolean {
    void this.render(context);
    return true;
  }

  destroy(context: EmbedRenderContext): void {
    const component = mountedComponents.get(context.content);
    if (!component) return;
    unmount(component);
    mountedComponents.delete(context.content);
  }
}
