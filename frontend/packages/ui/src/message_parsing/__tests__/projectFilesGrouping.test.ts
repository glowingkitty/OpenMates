// figma-visual-proof: not-required (parsing and preview-kind logic; no design reference)
import { describe, expect, it } from "vitest";
import {
  groupProjectFileEmbeds,
  PROJECT_FILES_GROUP_THRESHOLD,
  shouldGroupProjectFiles,
} from "../projectFilesGrouping";
import type { TipTapDoc, TipTapNode } from "../types";

const file = (n: number, change: "new" | "changed" = "new"): TipTapNode => ({
  type: "embed",
  attrs: {
    id: `e${n}`, type: "code-code", status: "finished", contentRef: `embed:e${n}`,
    project_path: `src/f${n}.ts`, project_change: change,
  },
});
const docOf = (count: number): TipTapDoc => ({
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "Here" }] },
    ...Array.from({ length: count }, (_, i) => ({ type: "paragraph", content: [file(i)] })),
    { type: "paragraph", content: [{ type: "text", text: "Done" }] },
  ],
});

describe("groupProjectFileEmbeds", () => {
  // contract-test: supporting surface=gui.web assertions=projects.agentic.folder-card
  it("uses a threshold of five", () => {
    expect(PROJECT_FILES_GROUP_THRESHOLD).toBe(5);
    expect(shouldGroupProjectFiles(5)).toBe(false);
    expect(shouldGroupProjectFiles(6)).toBe(true);
  });

  // contract-test: supporting surface=gui.web assertions=projects.agentic.folder-card

  it("lists a file created and then edited in the same reply once, as new, with its latest embed", () => {
    const doc = docOf(6);
    const edit: TipTapNode = {
      type: "embed",
      attrs: { ...file(0).attrs, id: "e0-edit", contentRef: "embed:e0-edit", project_change: "changed" },
    };
    doc.content.splice(doc.content.length - 1, 0, { type: "paragraph", content: [edit] });
    const grouped = groupProjectFileEmbeds(doc);
    const group = grouped.content!.flatMap((node) => node.content ?? []).find((node) => node.attrs?.type === "project-files-group");
    const items = group?.attrs?.groupedItems as { project_path: string; project_change: string; contentRef: string }[];
    expect(items).toHaveLength(6);
    expect(items.filter((item) => item.project_path === "src/f0.ts")).toEqual([
      expect.objectContaining({ project_change: "new", contentRef: "embed:e0-edit" }),
    ]);
  });

  // contract-test: supporting surface=gui.web assertions=projects.agentic.folder-card
  it("leaves five or fewer files untouched", () => {
    const doc = docOf(5);
    expect(groupProjectFileEmbeds(doc)).toBe(doc);
  });

  // contract-test: supporting surface=gui.web assertions=projects.agentic.folder-card

  it("collapses more than five files into one group at the first position, in order", () => {
    const grouped = groupProjectFileEmbeds(docOf(7));
    expect(grouped.content).toHaveLength(3);
    const group = grouped.content![1].content![0];
    expect(group.attrs?.type).toBe("project-files-group");
    expect(group.attrs?.groupCount).toBe(7);
    expect(group.attrs?.groupedItems?.map((i) => i.project_path)).toEqual(
      Array.from({ length: 7 }, (_, i) => `src/f${i}.ts`),
    );
  });

  // contract-test: supporting surface=gui.web assertions=projects.agentic.folder-card

  // contract-test: supporting surface=gui.web assertions=projects.agentic.folder-card
  it("keeps a still streaming file inside the one group node so no card stacks below it", () => {
    const doc = docOf(7);
    const live = doc.content![7].content![0];
    live.attrs = { ...live.attrs!, status: "processing" };
    const grouped = groupProjectFileEmbeds(doc);
    const embedNodes: TipTapNode[] = [];
    const walk = (nodes: TipTapNode[] = []) => nodes.forEach((n) => { if (n.type === "embed") embedNodes.push(n); walk(n.content); });
    walk(grouped.content);
    expect(embedNodes).toHaveLength(1);
    const items = embedNodes[0].attrs?.groupedItems ?? [];
    expect(items).toHaveLength(7);
    expect(items[6].status).toBe("processing");
  });

  // contract-test: supporting surface=gui.web assertions=projects.agentic.folder-card
  it("ignores ordinary code embeds", () => {
    const doc: TipTapDoc = {
      type: "doc",
      content: Array.from({ length: 8 }, (_, i) => ({
        type: "paragraph",
        content: [{ type: "embed", attrs: { id: `c${i}`, type: "code", status: "finished", contentRef: null } }],
      })),
    };
    expect(groupProjectFileEmbeds(doc)).toBe(doc);
  });

  // contract-test: supporting surface=gui.web assertions=projects.agentic.folder-card
  it("groups real streamed Project file references (parsed as code-code nodes)", async () => {
    const { parse_message } = await import("../parse_message");
    const refs = Array.from({ length: 6 }, (_, i) =>
      "```json\n" + JSON.stringify({
        type: "code", embed_id: `00000000-0000-4000-8000-00000000000${i}`,
        project_path: `src/f${i}.js`, project_change: i < 2 ? "changed" : "new",
      }) + "\n```\n",
    );
    const doc = parse_message(`I changed the app.\n\n${refs.join("\n")}\nDone.`, "read", { unifiedParsingEnabled: true, role: "assistant" });
    const groups: TipTapNode[] = [];
    const walk = (nodes: TipTapNode[] = []) => nodes.forEach((n) => {
      if (n.attrs?.type === "project-files-group") groups.push(n);
      walk(n.content);
    });
    walk(doc.content);
    expect(groups).toHaveLength(1);
    expect(groups[0].attrs?.groupCount).toBe(6);
  });
});
