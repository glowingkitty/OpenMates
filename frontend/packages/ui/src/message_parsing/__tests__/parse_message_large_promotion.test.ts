// frontend/packages/ui/src/message_parsing/__tests__/parse_message_large_promotion.test.ts
//
// Purpose: verify assistant read-mode promotion rules for large embed previews.
// Ensures non app-skill embeds are promoted to `embedPreviewLarge`, while code
// groups remain in horizontal regular-size grouped rendering.
//
// Architecture: docs/architecture/embeds.md
// Related parser: frontend/packages/ui/src/message_parsing/parse_message.ts

import { afterEach, describe, expect, it } from "vitest";
import { parse_message } from "../parse_message";
import { embedStore } from "../../services/embedStore";

function parseAssistant(markdown: string): any {
  return parse_message(markdown, "read", {
    unifiedParsingEnabled: true,
    role: "assistant",
  });
}

function findInlineEmbeds(nodes: any[]): any[] {
  const out: any[] = [];
  for (const node of nodes || []) {
    if (node?.type === "embedInline") out.push(node);
    if (Array.isArray(node?.content)) out.push(...findInlineEmbeds(node.content));
  }
  return out;
}

function findNodesByType(nodes: any[], type: string): any[] {
  const out: any[] = [];
  for (const node of nodes || []) {
    if (node?.type === type) out.push(node);
    if (Array.isArray(node?.content)) out.push(...findNodesByType(node.content, type));
  }
  return out;
}

describe("parse_message assistant large promotion", () => {
  afterEach(() => {
    embedStore.clearEmbedRefIndex();
  });

  // contract-test: supporting surface=gui.web assertions=chats.rendering.assistant-document-convergence

  it("promotes a single sheet embed to embedPreviewLarge", () => {
    const doc = parseAssistant(
      '```json\n{"type":"sheet","embed_id":"sheet-1"}\n```',
    );

    expect(doc.content?.[0]?.type).toBe("embedPreviewLarge");
    expect(doc.content?.[0]?.attrs?.embedRef).toBe("sheet-1");
    expect(doc.content?.[0]?.attrs?.carouselTotal).toBe(1);
  });

  // contract-test: supporting surface=gui.web assertions=chats.rendering.assistant-document-convergence

  it("expands multiple non-code embeds into large slideshow nodes", () => {
    const markdown = [
      "```json",
      '{"type":"sheet","embed_id":"sheet-1"}',
      "```",
      "",
      "```json",
      '{"type":"sheet","embed_id":"sheet-2"}',
      "```",
    ].join("\n");

    const doc = parseAssistant(markdown);
    const largeNodes = (doc.content || []).filter(
      (node: any) => node.type === "embedPreviewLarge",
    );

    expect(largeNodes).toHaveLength(2);
    expect(largeNodes[0].attrs.embedRef).toBe("sheet-1");
    expect(largeNodes[1].attrs.embedRef).toBe("sheet-2");
    expect(largeNodes[0].attrs.carouselTotal).toBe(2);
    expect(largeNodes[1].attrs.carouselTotal).toBe(2);
  });

  // contract-test: supporting surface=gui.web assertions=chats.rendering.assistant-document-convergence

  it("groups [!](embed:ref) links separated by blank line into carousel", () => {
    // When the LLM writes two [!](embed:ref) on separate lines with a blank
    // line between them, the preprocessor inserts an <!-- EMPTY_PARAGRAPH -->
    // which becomes an empty paragraph.  Phase B must skip these so the
    // large-preview nodes form a single carousel run.
    const markdown = [
      "[!](embed:ref-alpha)",
      "",
      "[!](embed:ref-beta)",
      "",
      "[!](embed:ref-gamma)",
    ].join("\n");

    const doc = parseAssistant(markdown);
    const largeNodes = (doc.content || []).filter(
      (node: any) => node.type === "embedPreviewLarge",
    );

    expect(largeNodes).toHaveLength(3);
    expect(largeNodes[0].attrs.carouselTotal).toBe(3);
    expect(largeNodes[1].attrs.carouselTotal).toBe(3);
    expect(largeNodes[2].attrs.carouselTotal).toBe(3);
    expect(largeNodes[0].attrs.carouselIndex).toBe(0);
    expect(largeNodes[1].attrs.carouselIndex).toBe(1);
    expect(largeNodes[2].attrs.carouselIndex).toBe(2);
    expect(largeNodes[1].attrs.runRef).toBe("ref-alpha");
  });

  // contract-test: supporting surface=gui.web assertions=chats.rendering.assistant-document-convergence

  it("groups [!](embed:ref) links on consecutive lines (no blank) into carousel", () => {
    // Single newlines — markdown-it keeps them in one paragraph with breaks.
    // Phase A must filter out hardBreak/softBreak nodes to hoist properly.
    const markdown = [
      "[!](embed:ref-one)",
      "[!](embed:ref-two)",
    ].join("\n");

    const doc = parseAssistant(markdown);
    const largeNodes = (doc.content || []).filter(
      (node: any) => node.type === "embedPreviewLarge",
    );

    expect(largeNodes).toHaveLength(2);
    expect(largeNodes[0].attrs.carouselTotal).toBe(2);
    expect(largeNodes[1].attrs.carouselTotal).toBe(2);
  });

  // contract-test: supporting surface=gui.web assertions=chats.rendering.assistant-document-convergence

  it("hoists consecutive image preview links before trailing punctuation into one carousel", () => {
    const markdown = [
      "[!](embed:e95be006-767b-4db8-9124-19d7f8c66285)",
      "[!](embed:9515ef2b-222c-4f66-af3a-6f99e76c157b)",
      "[!](embed:064fe57f-136e-44a3-a852-419a9324d64f)",
      "!",
    ].join("");

    const doc = parseAssistant(markdown);
    const largeNodes = (doc.content || []).filter(
      (node: any) => node.type === "embedPreviewLarge",
    );

    expect(largeNodes).toHaveLength(3);
    expect(largeNodes[0].attrs.carouselTotal).toBe(3);
    expect(largeNodes[1].attrs.carouselTotal).toBe(3);
    expect(largeNodes[2].attrs.carouselTotal).toBe(3);
    expect(largeNodes[0].attrs.carouselIndex).toBe(0);
    expect(largeNodes[1].attrs.carouselIndex).toBe(1);
    expect(largeNodes[2].attrs.carouselIndex).toBe(2);
    expect(largeNodes[0].attrs.runRef).toBe(
      "e95be006-767b-4db8-9124-19d7f8c66285",
    );
    expect(doc.content?.at(-1)).toEqual({
      type: "paragraph",
      content: [{ type: "text", text: "!" }],
    });
  });

  // contract-test: supporting surface=gui.web assertions=chats.rendering.assistant-document-convergence

  it("hoists trailing [!](embed:ref) from list items with text and groups into carousel", () => {
    // Real-world pattern: LLM writes a bullet list where each item has text
    // followed by one or more [!](embed:ref) links on separate lines.
    // The embeds must be split out of the paragraph and grouped.
    const markdown = [
      "*   **Acquisition:** OpenAI has acquired TBPN.",
      "    [!](embed:cnbc.com-qDe)",
      "    [!](embed:nytimes.com-BVV)",
      "*   **Sora Shutdown:** OpenAI shut down Sora.",
    ].join("\n");

    const doc = parseAssistant(markdown);

    function findLarge(nodes: any[]): any[] {
      const out: any[] = [];
      for (const node of nodes || []) {
        if (node?.type === "embedPreviewLarge") out.push(node);
        if (Array.isArray(node?.content)) out.push(...findLarge(node.content));
      }
      return out;
    }

    const largeNodes = findLarge(doc.content || []);
    expect(largeNodes).toHaveLength(2);
    expect(largeNodes[0].attrs.embedRef).toBe("cnbc.com-qDe");
    expect(largeNodes[1].attrs.embedRef).toBe("nytimes.com-BVV");
    expect(largeNodes[0].attrs.carouselTotal).toBe(2);
    expect(largeNodes[1].attrs.carouselTotal).toBe(2);
  });

  // contract-test: supporting surface=gui.web assertions=chats.rendering.assistant-document-convergence

  it("keeps multi code blocks as horizontal grouped embeds", () => {
    const markdown = [
      "```ts",
      "const a = 1;",
      "```",
      "",
      "```js",
      "const b = 2;",
      "```",
    ].join("\n");

    const doc = parseAssistant(markdown);
    const firstNode = doc.content?.[0];

    expect(firstNode?.type).toBe("paragraph");
    expect(firstNode?.content?.[0]?.type).toBe("embed");
    expect(firstNode?.content?.[0]?.attrs?.type).toBe("code-code-group");
    expect(
      (doc.content || []).some(
        (node: any) => node.type === "embedPreviewLarge",
      ),
    ).toBe(false);
  });

  // contract-test: supporting surface=gui.web assertions=chats.rendering.assistant-document-convergence

  it("does not promote app-skill-use embeds", () => {
    const doc = parseAssistant(
      '```json\n{"type":"app_skill_use","embed_id":"skill-1","app_id":"web","skill_id":"search"}\n```',
    );

    const firstNode = doc.content?.[0];
    expect(firstNode?.type).toBe("paragraph");
    expect(firstNode?.content?.[0]?.type).toBe("embed");
    expect(firstNode?.content?.[0]?.attrs?.type).toBe("app-skill-use");
  });

  // contract-test: supporting surface=gui.web assertions=chats.rendering.assistant-document-convergence

  it("keeps registered app-skill refs compact even when [!] large syntax is used", () => {
    embedStore.registerStaticEmbed({
      embedId: "skill-1",
      type: "app_skill_use",
      content: [
        "app_id: travel",
        "skill_id: search_connections",
        "embed_ref: travel-search-parent",
      ].join("\n"),
      appId: "travel",
      skillId: "search_connections",
    });
    embedStore.registerEmbedRef("travel-search-parent", "skill-1", "travel");

    const doc = parseAssistant("[!](embed:travel-search-parent)");

    expect(
      (doc.content || []).some(
        (node: any) => node.type === "embedPreviewLarge",
      ),
    ).toBe(false);

    const firstNode = doc.content?.[0];
    expect(firstNode?.type).toBe("paragraph");
    expect(firstNode?.content?.[0]?.type).toBe("embed");
    expect(firstNode?.content?.[0]?.attrs).toMatchObject({
      id: "skill-1",
      type: "app-skill-use",
      status: "finished",
      contentRef: "embed:skill-1",
      app_id: "travel",
      skill_id: "search_connections",
    });
  });

  // contract-test: supporting surface=gui.web assertions=chats.rendering.assistant-document-convergence

  it("keeps direct app-skill embed IDs compact when [!] large syntax is used", () => {
    embedStore.registerStaticEmbed({
      embedId: "events-search-parent-id",
      type: "app_skill_use",
      content: [
        "app_id: events",
        "skill_id: search",
        "embed_ref: events-search-parent-ref",
      ].join("\n"),
      appId: "events",
      skillId: "search",
    });
    embedStore.registerEmbedRef(
      "events-search-parent-ref",
      "events-search-parent-id",
      "events",
    );

    const doc = parseAssistant("[!](embed:events-search-parent-id)");

    expect(findNodesByType(doc.content || [], "embedPreviewLarge")).toHaveLength(0);
    const compactEmbeds = findNodesByType(doc.content || [], "embed");
    expect(compactEmbeds).toHaveLength(1);
    expect(compactEmbeds[0].attrs).toMatchObject({
      id: "events-search-parent-id",
      type: "app-skill-use",
      contentRef: "embed:events-search-parent-id",
      app_id: "events",
      skill_id: "search",
    });
  });

  // contract-test: supporting surface=gui.web assertions=chats.rendering.assistant-document-convergence

  it("keeps multiple registered app-skill [!] refs compact and grouped", () => {
    embedStore.registerStaticEmbed({
      embedId: "maps-search-1",
      type: "app_skill_use",
      content: [
        "app_id: maps",
        "skill_id: search",
        "embed_ref: maps-search-parent-1",
      ].join("\n"),
      appId: "maps",
      skillId: "search",
    });
    embedStore.registerEmbedRef("maps-search-parent-1", "maps-search-1", "maps");
    embedStore.registerStaticEmbed({
      embedId: "maps-search-2",
      type: "app_skill_use",
      content: [
        "app_id: maps",
        "skill_id: search",
        "embed_ref: maps-search-parent-2",
      ].join("\n"),
      appId: "maps",
      skillId: "search",
    });
    embedStore.registerEmbedRef("maps-search-parent-2", "maps-search-2", "maps");

    const doc = parseAssistant([
      "[!](embed:maps-search-parent-1)",
      "",
      "[!](embed:maps-search-parent-2)",
    ].join("\n"));

    expect(findNodesByType(doc.content || [], "embedPreviewLarge")).toHaveLength(0);

    const embeds = findNodesByType(doc.content || [], "embed");
    expect(embeds).toHaveLength(1);
    expect(embeds[0].attrs).toMatchObject({
      type: "app-skill-use-group",
      groupCount: 2,
    });
    expect(embeds[0].attrs.groupedItems).toEqual([
      expect.objectContaining({
        id: "maps-search-1",
        type: "app-skill-use",
        app_id: "maps",
        skill_id: "search",
      }),
      expect.objectContaining({
        id: "maps-search-2",
        type: "app-skill-use",
        app_id: "maps",
        skill_id: "search",
      }),
    ]);
  });

  // contract-test: supporting surface=gui.web assertions=chats.rendering.assistant-document-convergence

  it("renders focus mode activation before app skill previews", () => {
    const markdown = [
      '```json\n{"type":"app_skill_use","embed_id":"skill-1","app_id":"videos","skill_id":"transcript"}\n```',
      '',
      '```json\n{"type":"focus_mode_activation","embed_id":"focus-1","focus_id":"videos-analyze_video","app_id":"videos","focus_mode_name":"Analyze video"}\n```',
      '',
      'Here is the analysis.',
    ].join("\n");

    const doc = parseAssistant(markdown);
    const firstNode = doc.content?.[0];
    const secondNode = doc.content?.[1];

    expect(firstNode?.type).toBe("paragraph");
    expect(firstNode?.content?.[0]?.attrs?.type).toBe("focus-mode-activation");
    expect(secondNode?.type).toBe("paragraph");
    expect(secondNode?.content?.[0]?.attrs?.type).toBe("app-skill-use");
  });

  // contract-test: supporting surface=gui.web assertions=chats.rendering.assistant-document-convergence

  it("marks read-mode focus activation embeds as finished", () => {
    const doc = parseAssistant(
      '```json\n{"type":"focus_mode_activation","embed_id":"focus-1","focus_id":"videos-analyze_video","app_id":"videos","focus_mode_name":"Analyze video"}\n```',
    );

    const firstNode = doc.content?.[0];
    expect(firstNode?.content?.[0]?.attrs?.type).toBe("focus-mode-activation");
    expect(firstNode?.content?.[0]?.attrs?.status).toBe("finished");
  });

  // contract-test: supporting surface=gui.web assertions=chats.rendering.assistant-document-convergence

  it("promotes a sheet embed surrounded by markdown headings", () => {
    const markdown = [
      "### Comparison Table",
      "",
      "```json",
      '{"type": "sheet", "embed_id": "b7654dc1-07e7-4703-bb58-a135e36bf3ec"}',
      "```",
      "",
      "Which should you choose?",
    ].join("\n");

    const doc = parseAssistant(markdown);
    const largeNodes = (doc.content || []).filter(
      (node: any) => node.type === "embedPreviewLarge",
    );
    expect(largeNodes).toHaveLength(1);
    expect(largeNodes[0].attrs.embedRef).toBe(
      "b7654dc1-07e7-4703-bb58-a135e36bf3ec",
    );
  });

  // contract-test: supporting surface=gui.web assertions=chats.rendering.embed-prose-flow
  it.each(["   ", ""])("keeps a code embed inside its numbered list item (body indent %j)", (indent) => {
    const codeId = "d1acb994-29fd-48d8-9920-c6a8e990d6d3";
    const markdown = [
      "3. Read the script.",
      "",
      "   ```json",
      `${indent}{"type":"code","embed_id":"${codeId}"}`,
      "   ```",
      "",
      "   Try the example.",
      "4. Share the result.",
    ].join("\n");

    const doc = parseAssistant(markdown);
    expect(doc.content).toMatchObject([{
      type: "orderedList",
      attrs: { start: 3 },
      content: [
        { type: "listItem", content: [
          { type: "paragraph", content: [{ type: "text", text: "Read the script." }] },
          { type: "embedPreviewLarge", attrs: { embedRef: codeId } },
          { type: "paragraph", content: [{ type: "text", text: "Try the example." }] },
        ] },
        { type: "listItem", content: [
          { type: "paragraph", content: [{ type: "text", text: "Share the result." }] },
        ] },
      ],
    }]);
  });

  // contract-test: supporting surface=gui.web assertions=chats.rendering.inline-entity-interaction

  it("keeps legal markdown SVG images as inline image embeds", () => {
    const markdown = [
      "![Contact information 1](/images/legal/1.svg)",
      "",
      "![Contact information 2](/images/legal/2.svg)",
      "",
      "![Contact information 3](/images/legal/3.svg)",
      "",
      "![Contact information 4](/images/legal/4.svg)",
    ].join("\n");

    const doc = parseAssistant(markdown);

    const largeNodes = (doc.content || []).filter(
      (node: any) => node.type === "embedPreviewLarge",
    );
    expect(largeNodes).toHaveLength(0);

    const imageUrls = (doc.content || [])
      .map((node: any) => node?.content?.[0])
      .filter(
        (node: any) => node?.type === "embed" && node?.attrs?.type === "image",
      )
      .map((node: any) => node.attrs.url);

    expect(imageUrls).toEqual([
      "/images/legal/1.svg",
      "/images/legal/2.svg",
      "/images/legal/3.svg",
      "/images/legal/4.svg",
    ]);
  });

  // contract-test: supporting surface=gui.web assertions=chats.rendering.inline-entity-interaction

  it("does not expose non-domain embed refs as inline display text", () => {
    const doc = parseAssistant("Best option: [ice-0800-PsB](embed:ice-0800-PsB)");
    const inline = findInlineEmbeds(doc.content || [])[0];

    expect(inline?.attrs?.embedRef).toBe("ice-0800-PsB");
    expect(inline?.attrs?.displayText).toBe("ICE 08:00");
  });

  // contract-test: supporting surface=gui.web assertions=chats.rendering.inline-entity-interaction

  it("derives a safe label for empty non-domain inline embed links", () => {
    const doc = parseAssistant("Best option: [](embed:ExampleCoach-1423-3VT)");
    const inline = findInlineEmbeds(doc.content || [])[0];

    expect(inline?.attrs?.embedRef).toBe("ExampleCoach-1423-3VT");
    expect(inline?.attrs?.displayText).toBe("ExampleCoach 14:23");
  });

  // contract-test: supporting surface=gui.web assertions=chats.rendering.inline-entity-interaction

  it("renders backticked inline embed links as embedInline nodes", () => {
    const doc = parseAssistant(
      "- `[Ausflugsziele in Brandenburg - Die Top 20](embed:komoot.com-2gG)`",
    );
    const inline = findInlineEmbeds(doc.content || [])[0];

    expect(inline?.attrs?.embedRef).toBe("komoot.com-2gG");
    expect(inline?.attrs?.displayText).toBe(
      "Ausflugsziele in Brandenburg - Die Top 20",
    );
  });
});
