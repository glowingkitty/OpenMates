// figma-visual-proof: not-required (parsing and preview-kind logic; no design reference)
// Presentation grouping of Project-file code embeds (Specification assertion
// projects.agentic.folder-card). Pure and small on purpose so it can move into the
// Rust client core later: the backend marks each Project-file code embed reference
// with project_path/project_change; when ONE reply holds more than the threshold of
// them, they collapse into one `project-files-group` node.

import type { EmbedNodeAttributes, TipTapDoc, TipTapNode } from "./types";

/** More than this many Project-file code embeds in one reply collapse into a folder card. */
export const PROJECT_FILES_GROUP_THRESHOLD = 5;
export const PROJECT_FILES_GROUP_TYPE = "project-files-group";

/** True when a node is a chat code embed that shows a Project file. */
export function isProjectFileEmbedNode(node: TipTapNode | undefined): boolean {
  const attrs = node?.attrs as EmbedNodeAttributes | undefined;
  return (
    node?.type === "embed" &&
    // Parsed code references are "code-code" nodes (the registry's frontend type of backend "code").
    (attrs?.type === "code-code" || attrs?.type === "code") &&
    typeof attrs.project_path === "string" &&
    attrs.project_path.length > 0
  );
}

/** The one selection rule: group only when the reply has more than the threshold of files. */
export function shouldGroupProjectFiles(projectFileCount: number): boolean {
  return projectFileCount > PROJECT_FILES_GROUP_THRESHOLD;
}

function collect(node: TipTapNode, found: TipTapNode[]): void {
  if (isProjectFileEmbedNode(node)) {
    found.push(node);
    return;
  }
  node.content?.forEach((child) => collect(child, found));
}

function rewrite(
  nodes: TipTapNode[],
  first: TipTapNode,
  group: TipTapNode,
  members: Set<TipTapNode>,
): TipTapNode[] {
  const result: TipTapNode[] = [];
  for (const node of nodes) {
    if (node === first) {
      result.push(group);
    } else if (members.has(node)) {
      continue;
    } else if (node.content) {
      const content = rewrite(node.content, first, group, members);
      const emptiedParagraph =
        node.type === "paragraph" && content.length === 0 && node.content.length > 0;
      if (!emptiedParagraph) result.push({ ...node, content });
    } else {
      result.push(node);
    }
  }
  return result;
}

/**
 * One entry per Project path, in first-seen order. A reply that creates a file and edits it later
 * lists it once: the latest embed (its final content) with the first change ("new" stays "new").
 */
function filesOnce(items: EmbedNodeAttributes[]): EmbedNodeAttributes[] {
  const byPath = new Map<string, EmbedNodeAttributes>();
  for (const item of items) {
    const path = item.project_path as string;
    const first = byPath.get(path);
    byPath.set(path, first ? { ...item, project_change: first.project_change } : item);
  }
  return [...byPath.values()];
}

/** Replace all Project-file code embeds by one group node at the position of the first. */
export function groupProjectFileEmbeds(doc: TipTapDoc): TipTapDoc {
  if (!doc?.content) return doc;
  const found: TipTapNode[] = [];
  doc.content.forEach((node) => collect(node, found));
  const items = filesOnce(found.map((node) => node.attrs as EmbedNodeAttributes));
  if (!shouldGroupProjectFiles(items.length)) return doc;
  const group: TipTapNode = {
    type: "embed",
    attrs: {
      id: `group_${items[0].contentRef || items[0].id}`,
      type: PROJECT_FILES_GROUP_TYPE,
      status: "finished",
      contentRef: null,
      groupedItems: items,
      groupCount: items.length,
    },
  };
  return { ...doc, content: rewrite(doc.content, found[0], group, new Set(found)) };
}
