/**
 * Code-group frame (header, scroll row, one card slot per file) built in the same
 * synchronous step that renders the message text, so the group's final size is on
 * screen before any awaited lookup finishes (TASK-3650, owner-approved embed loading
 * placeholder). GroupRenderer builds the frame at the start of render() and later
 * mounts the cards into its slots instead of rebuilding it.
 */
import type { EmbedNodeAttributes } from "../../../../message_parsing/types";
import { attachEmbedLoadingPlaceholder } from "../../../embeds/embedLoadingPlaceholder";

const PENDING_ATTRIBUTE = "data-code-group-shell-pending";

export interface CodeGroupShell {
  groupWrapper: HTMLElement;
  scrollContainer: HTMLElement;
  itemWrappers: { item: EmbedNodeAttributes; itemWrapper: HTMLElement }[];
}

function itemId(item: EmbedNodeAttributes): string {
  return item.id || item.contentRef || "unknown";
}

/** Builds the frame into `content`; every card slot holds the loading placeholder. */
export function buildCodeGroupShell(args: {
  baseType: string;
  groupDisplayName: string;
  items: EmbedNodeAttributes[];
  content: HTMLElement;
  onDownload: (items: EmbedNodeAttributes[]) => Promise<void>;
  pending: boolean;
}): CodeGroupShell {
  const { baseType, groupDisplayName, items, content, onDownload, pending } = args;
  const groupWrapper = document.createElement("div");
  groupWrapper.className = `${baseType}-preview-group`;
  groupWrapper.dataset.embedGroupBaseType = baseType;
  if (pending) groupWrapper.setAttribute(PENDING_ATTRIBUTE, "");

  const header = document.createElement("div");
  header.className = "group-header";
  const headerText = document.createElement("span");
  headerText.textContent = groupDisplayName;
  header.appendChild(headerText);

  const downloadIcon = document.createElement("span");
  downloadIcon.className = "clickable-icon icon_download group-download-icon";
  downloadIcon.title = "Download all code files";
  downloadIcon.setAttribute("role", "button");
  downloadIcon.setAttribute("tabindex", "0");
  downloadIcon.addEventListener("click", async (e) => {
    e.preventDefault();
    e.stopPropagation();
    await onDownload(items);
  });
  downloadIcon.addEventListener("keydown", async (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      await onDownload(items);
    }
  });
  header.appendChild(downloadIcon);

  const scrollContainer = document.createElement("div");
  scrollContainer.className = "group-scroll-container";
  groupWrapper.appendChild(header);
  groupWrapper.appendChild(scrollContainer);
  content.appendChild(groupWrapper);

  const itemWrappers: CodeGroupShell["itemWrappers"] = [];
  for (const item of items) {
    const itemWrapper = document.createElement("div");
    itemWrapper.className = "embed-group-item";
    itemWrapper.dataset.embedType = baseType;
    // Items keep their intrinsic (fixed) preview size within the horizontal scroll row.
    itemWrapper.style.flex = "0 0 auto";
    itemWrapper.setAttribute("data-embed-item-id", itemId(item));
    scrollContainer.appendChild(itemWrapper);
    attachEmbedLoadingPlaceholder(itemWrapper);
    itemWrappers.push({ item, itemWrapper });
  }
  return { groupWrapper, scrollContainer, itemWrappers };
}

/**
 * Returns the frame built at the start of render() when it still matches `items`
 * (same files, same order), and marks it taken. A frame that no longer matches is
 * removed so the caller renders the group from scratch.
 */
export function takePendingCodeGroupShell(
  content: HTMLElement,
  baseType: string,
  items: EmbedNodeAttributes[],
): CodeGroupShell | null {
  const groupWrapper = content.querySelector<HTMLElement>(`[${PENDING_ATTRIBUTE}]`);
  if (!groupWrapper) return null;
  if (groupWrapper.dataset.embedGroupBaseType !== baseType) {
    groupWrapper.remove();
    return null;
  }
  groupWrapper.removeAttribute(PENDING_ATTRIBUTE);
  const scrollContainer = groupWrapper.querySelector<HTMLElement>(".group-scroll-container");
  const slots = scrollContainer
    ? Array.from(scrollContainer.querySelectorAll<HTMLElement>(":scope > .embed-group-item"))
    : [];
  const matches =
    scrollContainer !== null &&
    slots.length === items.length &&
    slots.every((slot, index) => slot.getAttribute("data-embed-item-id") === itemId(items[index]));
  if (!matches || !scrollContainer) {
    groupWrapper.remove();
    return null;
  }
  return {
    groupWrapper,
    scrollContainer,
    itemWrappers: slots.map((itemWrapper, index) => ({ item: items[index], itemWrapper })),
  };
}
