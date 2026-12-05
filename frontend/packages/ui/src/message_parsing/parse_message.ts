// figma-visual-proof: not-required (parsing and preview-kind logic; no design reference)
/* eslint-disable @typescript-eslint/no-explicit-any */
// Main entry point for the unified message parsing architecture
// Handles both write_mode (editing) and read_mode (display) parsing

import type { ParseMessageOptions } from "./types";
import { flattenWriteModeBlocks } from "./writeModeBlocks";
import { stripVoiceDeliveryCues } from "./voiceDeliveryCues";
import { markdownToTipTap } from "./serializers";
import { parseEmbedNodes } from "./embedParsing";
import { handleStreamingSemantics } from "./streamingSemantics";
import { enhanceDocumentWithEmbeds } from "./documentEnhancement";
import { groupConsecutiveEmbedsInDocument } from "./embedGrouping";
import { groupProjectFileEmbeds, PROJECT_FILES_GROUP_TYPE } from "./projectFilesGrouping";
import { migrateEmbedNodes, needsMigration } from "./migration";
import { resolveEmbedDisplayText } from "../utils/embedDisplayText";
import { parseEmbedLinkTarget } from "../utils/embedFragmentUtils";
import { repairInlineEmbedFences, reportRawEmbedReferences } from "./embedFenceRepair";
import {
  resolveEmbedRefIndexReference,
} from "../services/embedRefIndex";
import {
  assignCarouselRuns,
  bodyEmbedRefResolver,
  bodyEmbedSyncChildLookup,
  bodyMayShowEmbed,
  enforceBodyEmbedPolicy,
  isSkillUseEmbedType,
} from "./bodyEmbedPolicy";

// ─── Inline embed-link conversion ─────────────────────────────────────────────
//
// The LLM may write [display text](embed:some-ref-k8D) in its response.
// markdown-it parses this as a regular TipTap text node with a `link` mark
// whose href is "embed:some-ref-k8D".
//
// `convertEmbedLinks` walks the TipTap document tree (depth-first) and rewrites
// any such text-with-link-mark into an `embedInline` atom node.
//
// Only applied in read mode — the editor (write mode) should keep them as plain
// links so the user can still edit the raw markdown.
//
// TWO-PASS APPROACH for appId resolution:
//
// Pass 1 — collect appId from sibling `embed` nodes already in the document.
//   `embed` nodes (type "app-skill-use") carry `app_id` directly from the JSON
//   fenced block in the markdown — it is always available synchronously, on the
//   very first parse, even on page reload. We collect all app_ids present in the
//   document to use as a fallback when the in-memory ref index is empty.
//
// Pass 2 — convert embed: link marks to embedInline nodes.
//   Primary:  embedRefIndex — works during live streaming once the ref has been
//             registered via chatSyncServiceHandlersAI.
//   Fallback: app_id collected from sibling embed nodes (Pass 1) — always available,
//             gives instant correct colour/icon on page reload without any async wait.
//
// This means inline badges render with the correct gradient on the SAME render pass
// as the embed preview card, with zero additional async work.

const INLINE_CODE_EMBED_LINK_RE = /^\[([^\]\n]*)\]\(embed:([^)\n]+)\)$/;
const BARE_EMBED_SOURCE_LABEL_PREFIX = "Source: ";
const BARE_EMBED_REF_HYPHEN_SOURCE = String.raw`[\-\u2010\u2011\u2012\u2013\u2014\u2015\u2212]`;
const BARE_EMBED_REF_SUFFIX_SOURCE = String.raw`[A-Za-z0-9]{2,4}`;
const BARE_EMBED_REF_TOKEN_SOURCE = String.raw`(?:[A-Za-z0-9._~:][A-Za-z0-9._~:-]*${BARE_EMBED_REF_HYPHEN_SOURCE}${BARE_EMBED_REF_SUFFIX_SOURCE}|${BARE_EMBED_REF_HYPHEN_SOURCE}${BARE_EMBED_REF_SUFFIX_SOURCE})`;
const BARE_DOMAIN_EMBED_REF_TOKEN_SOURCE = String.raw`[A-Za-z0-9][-A-Za-z0-9.]*\.[A-Za-z]{2,}(?:\.[A-Za-z]{2,})?${BARE_EMBED_REF_HYPHEN_SOURCE}${BARE_EMBED_REF_SUFFIX_SOURCE}`;
const BARE_EMBED_REF_TOKEN_RE = new RegExp(
  `^${BARE_EMBED_REF_TOKEN_SOURCE}$`,
);
const BARE_DOMAIN_EMBED_REF_TOKEN_RE = new RegExp(
  `^${BARE_DOMAIN_EMBED_REF_TOKEN_SOURCE}$`,
);
const BARE_EMBED_REF_GROUP_RE = new RegExp(
  "\\[((?:" + BARE_EMBED_REF_TOKEN_SOURCE + ")(?:\\s*,\\s*(?:" +
    BARE_EMBED_REF_TOKEN_SOURCE + "))*)\\](?!\\()",
  "g",
);
const UNBRACKETED_DOMAIN_EMBED_REF_RE = new RegExp(
  `(^|[^A-Za-z0-9._~:/-])((?:Sources?:\\s*)?)(${BARE_DOMAIN_EMBED_REF_TOKEN_SOURCE})(?=\\b|[\\s.,;:!?)]|$)`,
  "g",
);

function hasCodeOrLinkMark(node: any): boolean {
  return Array.isArray(node?.marks) && node.marks.some(
    (mark: any) => mark?.type === "code" || mark?.type === "link",
  );
}

function createMarkedTextNode(text: string, sourceNode: any): any | null {
  if (!text) return null;
  const textNode: any = { type: "text", text };
  if (Array.isArray(sourceNode?.marks) && sourceNode.marks.length > 0) {
    textNode.marks = sourceNode.marks;
  }
  return textNode;
}

/** Render the public @openmates handle with the same node and gradient as Mate mentions. */
function convertOpenMatesMentionsInTextNode(node: any): any | any[] {
  if (node.type !== "text" || typeof node.text !== "string" || hasCodeOrLinkMark(node)) return node;
  const pattern = /(^|[^\w@])(@openmates)(?![\w-]|\.[a-z0-9])/gi;
  const output: any[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(node.text)) !== null) {
    const start = match.index + match[1].length;
    const before = createMarkedTextNode(node.text.slice(lastIndex, start), node);
    if (before) output.push(before);
    output.push({
      type: "mate",
      attrs: {
        name: "openmates",
        displayName: match[2].slice(1),
        id: crypto.randomUUID(),
        colorStart: "var(--color-primary-start)",
        colorEnd: "var(--color-primary-end)",
      },
    });
    lastIndex = start + match[2].length;
  }
  if (!output.length) return node;
  const after = createMarkedTextNode(node.text.slice(lastIndex), node);
  if (after) output.push(after);
  return output;
}

function createInlineEmbedNodeFromRawRef(
  rawRef: string,
  fallbackAppId: string | null,
): any {
  const { cleanRef, lineStart, lineEnd, highlightQuoteText, sheetRange } =
    parseEmbedLinkTarget(rawRef);
  const resolvedRef = resolveEmbedRefIndexReference(cleanRef);
  const refEntry = resolvedRef?.entry ?? null;
  const embedRef = resolvedRef?.embedRef ?? cleanRef;
  const displayText = resolveEmbedDisplayText(embedRef, embedRef);
  return {
    type: "embedInline",
    attrs: {
      embedRef,
      embedId: refEntry?.embedId ?? null,
      displayText: `${BARE_EMBED_SOURCE_LABEL_PREFIX}${displayText}`,
      appId: refEntry?.appId ?? fallbackAppId,
      focusLineStart: lineStart,
      focusLineEnd: lineEnd,
      highlightQuoteText,
      focusSheetRange: sheetRange,
    },
  };
}

function normalizeBareEmbedRef(rawRef: string): string {
  return rawRef.startsWith("embed:") ? rawRef.slice("embed:".length) : rawRef;
}

function convertBareEmbedRefGroupsInTextNode(
  node: any,
  fallbackAppId: string | null,
): any | any[] {
  if (node.type !== "text" || typeof node.text !== "string") return node;
  if (hasCodeOrLinkMark(node)) return node;

  BARE_EMBED_REF_GROUP_RE.lastIndex = 0;
  if (!BARE_EMBED_REF_GROUP_RE.test(node.text)) return node;

  BARE_EMBED_REF_GROUP_RE.lastIndex = 0;
  const output: any[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = BARE_EMBED_REF_GROUP_RE.exec(node.text)) !== null) {
    const refs = match[1]
      .split(",")
      .map((ref) => ref.trim())
      .filter((ref) => BARE_EMBED_REF_TOKEN_RE.test(ref));
    let droppedSkillRef = false;
    const resolvedRefs = refs
      .map((ref) => {
        const normalizedRef = normalizeBareEmbedRef(ref);
        const resolved = resolveEmbedRefIndexReference(normalizedRef);
        // Source refs to an app skill invocation are not shown in the body.
        if (resolved && !bodyMayShowEmbed(resolved.embedRef, resolved.entry.type)) {
          droppedSkillRef = true;
          return null;
        }
        const resolvedRef = resolved?.embedRef;
        if (resolvedRef) return resolvedRef;
        // Cold shared-chat loads may parse messages before encrypted child embeds
        // warm the in-memory ref index. Domain-shaped refs are already specific
        // enough to render as inline links and self-repair through EmbedInlineLink.
        return BARE_DOMAIN_EMBED_REF_TOKEN_RE.test(normalizedRef) ? normalizedRef : null;
      })
      .filter((ref): ref is string => typeof ref === "string" && ref.length > 0);

    if (resolvedRefs.length === 0 && !droppedSkillRef) continue;

    const before = createMarkedTextNode(
      node.text.slice(lastIndex, match.index),
      node,
    );
    if (before) output.push(before);

    resolvedRefs.forEach((ref, index) => {
      if (index > 0) output.push({ type: "text", text: ", " });
      output.push(createInlineEmbedNodeFromRawRef(ref, fallbackAppId));
    });
    lastIndex = match.index + match[0].length;
  }

  if (output.length === 0) return node;
  const after = createMarkedTextNode(node.text.slice(lastIndex), node);
  if (after) output.push(after);
  return output;
}

function convertUnbracketedDomainEmbedRefsInTextNode(
  node: any,
  fallbackAppId: string | null,
): any | any[] {
  if (node.type !== "text" || typeof node.text !== "string") return node;
  if (hasCodeOrLinkMark(node)) return node;

  UNBRACKETED_DOMAIN_EMBED_REF_RE.lastIndex = 0;
  if (!UNBRACKETED_DOMAIN_EMBED_REF_RE.test(node.text)) return node;

  UNBRACKETED_DOMAIN_EMBED_REF_RE.lastIndex = 0;
  const output: any[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = UNBRACKETED_DOMAIN_EMBED_REF_RE.exec(node.text)) !== null) {
    const prefix = match[1];
    const sourceLabel = match[2];
    const ref = match[3];
    const tokenStart = match.index + prefix.length;
    const resolvedRef = resolveEmbedRefIndexReference(ref)?.embedRef ?? ref;
    if (!BARE_DOMAIN_EMBED_REF_TOKEN_RE.test(resolvedRef)) continue;

    const before = createMarkedTextNode(
      node.text.slice(lastIndex, tokenStart),
      node,
    );
    if (before) output.push(before);

    output.push(createInlineEmbedNodeFromRawRef(resolvedRef, fallbackAppId));
    lastIndex = tokenStart + sourceLabel.length + ref.length;
  }

  if (output.length === 0) return node;
  const after = createMarkedTextNode(node.text.slice(lastIndex), node);
  if (after) output.push(after);
  return output;
}

function stripWriteModeLinkMarks(node: any): any {
  if (!node || typeof node !== "object") return node;

  const nextNode = { ...node };

  if (Array.isArray(nextNode.marks)) {
    const marks = nextNode.marks.filter((mark: any) => mark?.type !== "link");
    if (marks.length > 0) {
      nextNode.marks = marks;
    } else {
      delete nextNode.marks;
    }
  }

  if (Array.isArray(nextNode.content)) {
    nextNode.content = nextNode.content.map(stripWriteModeLinkMarks);
  }

  return nextNode;
}

/**
 * Pass 1: Walk the document tree and collect all `app_id` values from `embed`
 * nodes (type "app-skill-use"). These are always populated from the raw JSON
 * fenced block in the markdown, so they are available on the first synchronous
 * parse without any IDB or network access.
 *
 * Returns a Map<embedRef | "*", appId> where "*" is a catch-all for the most
 * common app_id in the document (used when a ref can't be matched specifically).
 */
function collectEmbedAppIds(doc: any): string | null {
  // We walk the tree and collect all app_id values from `embed` nodes.
  // In practice a single message belongs to one app, so we return the first found.
  const appIds: string[] = [];

  function walk(node: any): void {
    if (!node) return;
    // `embed` nodes produced by enhanceDocumentWithEmbeds / groupConsecutiveEmbedsInDocument
    // carry attrs.app_id or attrs.appId from the fenced JSON block.
    if (node.type === "embed" || node.type === "app-skill-use") {
      const id = node.attrs?.app_id || node.attrs?.appId;
      if (typeof id === "string" && id) appIds.push(id);
    }
    if (Array.isArray(node.content)) {
      for (const child of node.content) walk(child);
    }
  }

  walk(doc);
  // Return the most-frequent app_id (or the only one). For mixed-app messages
  // this gives the dominant app; for single-app messages (the common case) it's exact.
  if (appIds.length === 0) return null;
  const freq = new Map<string, number>();
  for (const id of appIds) freq.set(id, (freq.get(id) ?? 0) + 1);
  let best = appIds[0];
  let bestCount = 0;
  for (const [id, count] of Array.from(freq.entries())) {
    if (count > bestCount) {
      best = id;
      bestCount = count;
    }
  }
  return best;
}

function decodeWikiTitle(encodedTitle: string): string {
  try {
    return decodeURIComponent(encodedTitle);
  } catch {
    // Keep malformed legacy titles readable instead of failing the whole message.
    return encodedTitle;
  }
}

/**
 * Pass 2 inner: walk a node and convert embed: link marks to embedInline nodes.
 * Uses the pre-collected `fallbackAppId` when the live ref index has no entry.
 */
function convertEmbedLinksInNode(
  node: any,
  fallbackAppId: string | null,
  role?: ParseMessageOptions["role"],
  chatId?: string,
): any | any[] {
  // Public examples use their selected group, never the private ref namespace.
  const resolveRef = bodyEmbedRefResolver(chatId);
  if (node.type === "codeBlock") return node;

  if (role === "user" && node.type === "genericMention" && node.attrs?.mentionType === "wikipedia") {
    const match = String(node.attrs.mentionSyntax || "").match(/^@wikipedia:([a-z]{2,10}):([^\s]+)$/i);
    if (!match) return node;
    const wikiTitle = decodeWikiTitle(match[2]);
    return {
      type: "wikiInline",
      attrs: {
        displayText: wikiTitle.replace(/_/g, " "),
        wikiTitle,
        language: match[1].toLowerCase(),
        wikidataId: null,
        thumbnailUrl: null,
        description: null,
      },
    };
  }

  // Leaf text node — check for embed: or wiki: link mark
  if (node.type === "text" && Array.isArray(node.marks)) {
    const codeMarkIndex = node.marks.findIndex((m: any) => m.type === "code");
    if (codeMarkIndex !== -1 && typeof node.text === "string") {
      const inlineCodeEmbedMatch = node.text.match(INLINE_CODE_EMBED_LINK_RE);
      if (inlineCodeEmbedMatch) {
        const displayText = inlineCodeEmbedMatch[1];
        const rawRef = inlineCodeEmbedMatch[2];
        const { cleanRef, lineStart, lineEnd, highlightQuoteText, sheetRange } =
          parseEmbedLinkTarget(rawRef);
        const resolvedDisplayText = resolveEmbedDisplayText(displayText, cleanRef);
        const refEntry = resolveRef(cleanRef);
        // Invocation refs keep only their words in the answer body.
        if (!bodyMayShowEmbed(cleanRef, refEntry?.type)) {
          return { type: "text", text: resolvedDisplayText };
        }
        const resolvedEmbedId = refEntry?.embedId ?? null;
        const resolvedLiveAppId = refEntry?.appId ?? null;
        const appId = resolvedLiveAppId ?? fallbackAppId;

        return {
          type: "embedInline",
          attrs: {
            embedRef: cleanRef,
            embedId: resolvedEmbedId,
            displayText: resolvedDisplayText,
            appId,
            focusLineStart: lineStart,
            focusLineEnd: lineEnd,
            highlightQuoteText,
            focusSheetRange: sheetRange,
          },
        };
      }
    }

    // ── Wikipedia inline link: [display text](wiki:Article_Title) ─────────
    // The main processor includes Wikipedia topic references inline in its
    // response (see base_wikipedia_linking_instruction.md). Invalid titles
    // have already been stripped by the backend before this runs.
    const wikiMarkIndex = node.marks.findIndex(
      (m: any) =>
        m.type === "link" &&
        typeof m.attrs?.href === "string" &&
        m.attrs.href.startsWith("wiki:"),
    );
    if (wikiMarkIndex !== -1) {
      const linkMark = node.marks[wikiMarkIndex];
      const href: string = linkMark.attrs.href as string;
      const wikiTitle = decodeWikiTitle(href.slice("wiki:".length));
      const displayText = node.text || wikiTitle.replace(/_/g, " ");
      return {
        type: "wikiInline",
        attrs: {
          displayText,
          wikiTitle,
          wikidataId: null,
          thumbnailUrl: null,
          description: null,
        },
      };
    }

    const linkMarkIndex = node.marks.findIndex(
      (m: any) =>
        m.type === "link" &&
        typeof m.attrs?.href === "string" &&
        m.attrs.href.startsWith("embed:"),
    );

    if (linkMarkIndex !== -1) {
      const linkMark = node.marks[linkMarkIndex];
      const href: string = linkMark.attrs.href as string;
      const rawRef = href.slice("embed:".length);
      const displayText = node.text || "";

      // ── Embed preview large: [!](embed:ref) ──────────────────────────────
      // The LLM signals a full-width large preview card by using "!" as the
      // display text. This becomes a block-level embedPreviewLarge node.
      if (displayText === "!") {
        // Strip any accidental #L suffix (preview cards don't use line highlighting)
        const { cleanRef } = parseEmbedLinkTarget(rawRef);
        const refEntry = resolveRef(cleanRef);
        // Invocation refs are kept as block previews here; enforceBodyEmbedPolicy
        // (end of convertEmbedLinks) turns them into "Used the app" activity
        // nodes plus their result children, never a body card.
        const resolvedId = refEntry?.embedId ?? null;
        const resolvedAppId = refEntry?.appId ?? null;
        return {
          type: "embedPreviewLarge",
          attrs: {
            embedRef: cleanRef,
            embedId: resolvedId,
            appId: resolvedAppId ?? fallbackAppId,
            carouselIndex: 0, // will be overwritten by _hoistBlockEmbedPreviews Phase B
            carouselTotal: 1,
          },
        };
      }

      // ── Standard inline embed link: [display text](embed:ref) ────────────
      // Parse optional #L line-range fragment from the embed ref.
      const { cleanRef, lineStart, lineEnd, highlightQuoteText, sheetRange } = parseEmbedLinkTarget(rawRef);

      // When the LLM omits display text ([](embed:ref)) or uses a technical
      // ref as text, derive a safe user-facing label instead of showing the
      // raw embed_ref slug.
      // Note: [!](embed:ref) is handled above as embedPreviewLarge.
      const resolvedDisplayText = resolveEmbedDisplayText(displayText, cleanRef);

      // Primary: check the in-memory ref index (populated during live streaming).
      // Fallback: use app_id from sibling embed nodes collected in Pass 1 —
      //   always available on first parse, even on page reload, with no async work.
      const refEntry = resolveRef(cleanRef);
      if (!bodyMayShowEmbed(cleanRef, refEntry?.type)) {
        const plainMarks = node.marks.filter((mark: any) => mark?.type !== "link");
        return plainMarks.length > 0
          ? { type: "text", text: resolvedDisplayText, marks: plainMarks }
          : { type: "text", text: resolvedDisplayText };
      }
      const resolvedEmbedId = refEntry?.embedId ?? null;
      const resolvedLiveAppId = refEntry?.appId ?? null;
      const appId = resolvedLiveAppId ?? fallbackAppId;

      return {
        type: "embedInline",
        attrs: {
          embedRef: cleanRef,
          embedId: resolvedEmbedId, // resolved synchronously when available
          displayText: resolvedDisplayText,
          appId,
          focusLineStart: lineStart,
          focusLineEnd: lineEnd,
          highlightQuoteText,
          focusSheetRange: sheetRange,
        },
      };
    }
  }

  const bareEmbedRefConversion = convertBareEmbedRefGroupsInTextNode(
    node,
    fallbackAppId,
  );
  if (Array.isArray(bareEmbedRefConversion) || bareEmbedRefConversion !== node) {
    return bareEmbedRefConversion;
  }

  const unbracketedSourceRefConversion = convertUnbracketedDomainEmbedRefsInTextNode(
    node,
    fallbackAppId,
  );
  if (
    Array.isArray(unbracketedSourceRefConversion) ||
    unbracketedSourceRefConversion !== node
  ) {
    return unbracketedSourceRefConversion;
  }

  const openMatesMentionConversion = convertOpenMatesMentionsInTextNode(node);
  if (Array.isArray(openMatesMentionConversion)) return openMatesMentionConversion;

  // Recurse into children
  if (node.content && Array.isArray(node.content)) {
    const newContent: any[] = [];
    for (const child of node.content) {
      const result = convertEmbedLinksInNode(child, fallbackAppId, role, chatId);
      if (Array.isArray(result)) {
        newContent.push(...result);
      } else {
        newContent.push(result);
      }
    }
    return { ...node, content: newContent };
  }

  return node;
}

/**
 * Apply embed: link → embedInline conversion to a full TipTap document.
 *
 * Two-pass: first collects app_id from sibling embed nodes (always available),
 * then converts embed: links using that as a fallback for the appId gradient.
 * Returns a new document object (does not mutate the input).
 */
function convertEmbedLinks(doc: any, role?: ParseMessageOptions["role"], chatId?: string): any {
  if (!doc || !doc.content) return doc;
  // Pass 1: collect app_id from embed nodes already in the document.
  const fallbackAppId = collectEmbedAppIds(doc);
  // Pass 2: convert embed: links, using fallbackAppId when ref index has no entry.
  const withInlineNodes = convertEmbedLinksInNode(doc, fallbackAppId, role, chatId);
  // Pass 3: hoist embedPreviewLarge nodes out of their
  // paragraph wrappers to become true block-level document nodes.
  const hoisted = _hoistBlockEmbedPreviews(withInlineNodes);
  // Pass 4: app skill invocations never render in the answer body.
  return enforceBodyEmbedPolicy(hoisted, {
    resolve: bodyEmbedRefResolver(chatId),
    childIds: bodyEmbedSyncChildLookup(chatId),
  });
}

// ─── Block embed preview hoisting ────────────────────────────────────────────
//
// When the LLM writes [](embed:ref) or [!](embed:ref), markdown-it wraps the
// link inside a <p> tag, resulting in a paragraph node containing a single
// embedPreviewLarge child. We hoist those nodes to the
// document level so TipTap treats them as block-level elements.
//
// Hoisting handles three scenarios:
//   1. Paragraph with ONLY embed links → hoist each embed as a block node.
//   2. Paragraph with embed links mixed with surrounding text/punctuation →
//      split text into paragraph chunks and hoist embeds as separate blocks.
//   3. Embeds inside list items / blockquotes → recurse into nested content.
//
// After hoisting, Phase B groups consecutive embedPreviewLarge nodes into
// carousel runs (assigning carouselIndex, carouselTotal, runRef).  Empty
// paragraphs (from blank lines between [!] links) are tolerated and discarded.

const BLOCK_EMBED_PREVIEW_TYPES = new Set(["embedPreviewLarge"]);

/** True for whitespace-only text, hardBreak, softBreak — nodes that are
 *  insignificant separators between [!](embed:ref) links. */
function _isIgnorableInlineNode(c: any): boolean {
  if (c.type === "hardBreak" || c.type === "softBreak") return true;
  if (c.type === "text" && !c.text?.trim()) return true;
  return false;
}

/**
 * Phase A: Hoist embedPreviewLarge nodes out of paragraphs.
 *
 * For each paragraph, split content around block previews so text remains in
 * paragraph nodes while previews can be grouped as top-level carousel blocks.
 * Recurses into list items, blockquotes, and other container nodes.
 */
function _hoistEmbeds(nodes: any[]): any[] {
  const result: any[] = [];

  for (const node of nodes) {
    // Recurse into container nodes (lists, blockquotes, list items, etc.)
    if (
      node.type !== "paragraph" &&
      Array.isArray(node.content) &&
      node.content.length > 0
    ) {
      result.push({ ...node, content: _hoistEmbeds(node.content) });
      continue;
    }

    // Only inspect paragraph nodes for potential hoisting
    if (node.type !== "paragraph" || !Array.isArray(node.content)) {
      result.push(node);
      continue;
    }

    const hasBlockPreview = node.content.some((c: any) =>
      BLOCK_EMBED_PREVIEW_TYPES.has(c.type),
    );
    if (!hasBlockPreview) {
      result.push(node);
      continue;
    }

    const paragraphContent: any[] = [];

    const flushParagraphContent = (): void => {
      while (
        paragraphContent.length > 0 &&
        _isIgnorableInlineNode(paragraphContent[0])
      ) {
        paragraphContent.shift();
      }
      while (
        paragraphContent.length > 0 &&
        _isIgnorableInlineNode(paragraphContent[paragraphContent.length - 1])
      ) {
        paragraphContent.pop();
      }
      if (paragraphContent.length === 0) return;
      result.push({ ...node, content: paragraphContent.splice(0) });
    };

    for (const child of node.content) {
      if (BLOCK_EMBED_PREVIEW_TYPES.has(child.type)) {
        flushParagraphContent();
        result.push(child);
        continue;
      }

      // Hard/soft breaks and whitespace around hoisted preview blocks are layout
      // separators, not content. Drop them so consecutive previews remain a
      // contiguous carousel run even when the model adds line breaks.
      if (_isIgnorableInlineNode(child) && paragraphContent.length === 0) {
        continue;
      }

      paragraphContent.push(child);
    }

    flushParagraphContent();
  }

  return result;
}

// Phase B (carousel metadata for consecutive embedPreviewLarge runs) is the
// shared assignCarouselRuns in bodyEmbedPolicy.ts.

function _hoistBlockEmbedPreviews(doc: any): any {
  if (!doc || !doc.content) return doc;

  const hoisted = _hoistEmbeds(doc.content);
  const withCarousels = assignCarouselRuns(hoisted);
  return { ...doc, content: withCarousels };
}

// ─── Source quote detection ──────────────────────────────────────────────────
//
// After `convertEmbedLinks` replaces embed: link marks with `embedInline` atoms,
// we check each `blockquote` node to see if it contains a single paragraph with
// a single `embedInline` child. This pattern matches the verified source quote
// syntax:
//
//   > [quoted text](embed:some-ref-k8D)
//
// If it matches, we replace the entire blockquote with a `sourceQuote` atom node
// that renders as a styled clickable card instead of a plain blockquote.
//
// This MUST run after convertEmbedLinks (which produces embedInline nodes) and
// convertEmbedLinksInNode (which is responsible for the embed: → embedInline transform).

/**
 * Walk a TipTap document and convert blockquotes that contain a single
 * embedInline node into sourceQuote block-level atom nodes.
 *
 * A blockquote matches when its structure is:
 *   blockquote > paragraph > [single child of type embedInline]
 *
 * The embedInline's displayText becomes the quoteText, and its embedRef/appId
 * are carried over to the sourceQuote node attributes.
 *
 * Returns a new document object (does not mutate the input).
 */
function convertSourceQuotes(doc: any): any {
  if (!doc || !doc.content) return doc;

  const newContent = doc.content.flatMap((node: any) => {
    const converted = _convertSourceQuoteNode(node);
    return Array.isArray(converted) ? converted : [converted];
  });

  return { ...doc, content: newContent };
}

/**
 * Convert an inline source quote pattern inside a paragraph:
 *
 *   <prefix text> > [quoted text](embed:ref)
 *
 * into:
 *   - paragraph(<prefix text>)   (optional, omitted if empty)
 *   - sourceQuote(quoted text, embedRef)
 *
 * This handles list-item cases where the quote marker appears inline after
 * an attribution (e.g. "Name: > [quote](embed:ref)") and markdown-it does
 * not produce a blockquote node.
 */
function _convertInlineSourceQuoteParagraph(node: any): any[] | null {
  if (node.type !== "paragraph" || !Array.isArray(node.content)) {
    return null;
  }

  const firstEmbedInlineIndex = node.content.findIndex(
    (child: any) => child?.type === "embedInline",
  );

  if (firstEmbedInlineIndex === -1) {
    return null;
  }

  const embedInlineCount = node.content.filter(
    (child: any) => child?.type === "embedInline",
  ).length;
  if (embedInlineCount !== 1) {
    return null;
  }

  const afterEmbedNodes = node.content.slice(firstEmbedInlineIndex + 1);

  const beforeEmbedNodes = node.content.slice(0, firstEmbedInlineIndex);
  const beforeEmbedText = beforeEmbedNodes
    .filter((child: any) => child?.type === "text")
    .map((child: any) => child.text || "")
    .join("");

  if (!/(^|\s)>\s*$/.test(beforeEmbedText)) {
    return null;
  }

  const cleanedPrefixNodes = beforeEmbedNodes.map((child: any) => ({
    ...child,
  }));

  for (let i = cleanedPrefixNodes.length - 1; i >= 0; i--) {
    const child = cleanedPrefixNodes[i];
    if (child?.type !== "text") {
      continue;
    }

    const text = child.text || "";
    const markerMatch = text.match(/^(.*?)(\s*>\s*)$/);
    if (!markerMatch) {
      break;
    }

    const withoutMarker = markerMatch[1] || "";
    if (withoutMarker.length > 0) {
      child.text = withoutMarker;
    } else {
      cleanedPrefixNodes.splice(i, 1);
    }
    break;
  }

  const hasMeaningfulPrefix = cleanedPrefixNodes.some((child: any) => {
    if (child?.type !== "text") {
      return true;
    }
    return /\S/.test(child.text || "");
  });

  const embedInline = node.content[firstEmbedInlineIndex];
  const cleanedSuffixNodes = afterEmbedNodes.map((child: any) => ({
    ...child,
  }));

  // Remove pure leading/trailing whitespace from the suffix paragraph to avoid
  // creating empty-looking lines around author attributions like
  // " – Hermann Hesse".
  while (cleanedSuffixNodes.length > 0) {
    const first = cleanedSuffixNodes[0];
    if (first?.type !== "text") {
      break;
    }
    const text = first.text || "";
    if (/^\s+$/.test(text)) {
      cleanedSuffixNodes.shift();
      continue;
    }
    first.text = text.replace(/^\s+/, "");
    break;
  }
  while (cleanedSuffixNodes.length > 0) {
    const last = cleanedSuffixNodes[cleanedSuffixNodes.length - 1];
    if (last?.type !== "text") {
      break;
    }
    const text = last.text || "";
    if (/^\s+$/.test(text)) {
      cleanedSuffixNodes.pop();
      continue;
    }
    last.text = text.replace(/\s+$/, "");
    break;
  }

  const hasMeaningfulSuffix = cleanedSuffixNodes.some((child: any) => {
    if (child?.type !== "text") {
      return true;
    }
    return /\S/.test(child.text || "");
  });

  const sourceQuoteNode = {
    type: "sourceQuote",
    attrs: {
      quoteText: embedInline?.attrs?.displayText || "",
      embedRef: embedInline?.attrs?.embedRef || "",
      appId: embedInline?.attrs?.appId || null,
    },
  };

  const outputNodes: any[] = [];

  if (hasMeaningfulPrefix) {
    outputNodes.push({
      ...node,
      content: cleanedPrefixNodes,
    });
  }

  outputNodes.push(sourceQuoteNode);

  if (hasMeaningfulSuffix) {
    outputNodes.push({
      ...node,
      content: cleanedSuffixNodes,
    });
  }

  return outputNodes;
}

/**
 * Inner recursive walker: checks if a node is a blockquote matching the
 * source quote pattern, and if so replaces it with a sourceQuote node.
 * Otherwise recurses into children.
 */
function _convertSourceQuoteNode(node: any): any {
  // Check if this is a blockquote that contains exactly one paragraph
  // with exactly one embedInline child — the source quote pattern.
  if (node.type === "blockquote" && Array.isArray(node.content)) {
    // Filter to meaningful content (skip empty paragraphs)
    const meaningfulChildren = node.content.filter(
      (child: any) =>
        child.type === "paragraph" &&
        Array.isArray(child.content) &&
        child.content.length > 0,
    );

    if (meaningfulChildren.length === 1) {
      const paragraph = meaningfulChildren[0];
      if (Array.isArray(paragraph.content) && paragraph.content.length > 0) {
        const embedIndexes = paragraph.content
          .map((child: any, index: number) =>
            child?.type === "embedInline" ? index : -1,
          )
          .filter((index: number) => index !== -1);

        if (embedIndexes.length === 1) {
          const embedIndex = embedIndexes[0];
          const embedInline = paragraph.content[embedIndex];

          const prefixNodes = paragraph.content
            .slice(0, embedIndex)
            .map((child: any) => ({ ...child }));
          const suffixNodes = paragraph.content
            .slice(embedIndex + 1)
            .map((child: any) => ({ ...child }));

          while (prefixNodes.length > 0) {
            const first = prefixNodes[0];
            if (first?.type !== "text") break;
            const text = first.text || "";
            if (/^\s+$/.test(text)) {
              prefixNodes.shift();
              continue;
            }
            first.text = text.replace(/^\s+/, "");
            break;
          }
          while (prefixNodes.length > 0) {
            const last = prefixNodes[prefixNodes.length - 1];
            if (last?.type !== "text") break;
            const text = last.text || "";
            if (/^\s+$/.test(text)) {
              prefixNodes.pop();
              continue;
            }
            last.text = text.replace(/\s+$/, "");
            break;
          }

          while (suffixNodes.length > 0) {
            const first = suffixNodes[0];
            if (first?.type !== "text") break;
            const text = first.text || "";
            if (/^\s+$/.test(text)) {
              suffixNodes.shift();
              continue;
            }
            first.text = text.replace(/^\s+/, "");
            break;
          }
          while (suffixNodes.length > 0) {
            const last = suffixNodes[suffixNodes.length - 1];
            if (last?.type !== "text") break;
            const text = last.text || "";
            if (/^\s+$/.test(text)) {
              suffixNodes.pop();
              continue;
            }
            last.text = text.replace(/\s+$/, "");
            break;
          }

          const hasMeaningfulPrefix = prefixNodes.some((child: any) => {
            if (child?.type !== "text") return true;
            return /\S/.test(child.text || "");
          });

          const hasMeaningfulSuffix = suffixNodes.some((child: any) => {
            if (child?.type !== "text") return true;
            return /\S/.test(child.text || "");
          });

          const outputNodes: any[] = [];
          if (hasMeaningfulPrefix) {
            outputNodes.push({
              type: "paragraph",
              content: prefixNodes,
            });
          }

          outputNodes.push({
            type: "sourceQuote",
            attrs: {
              quoteText: embedInline.attrs?.displayText || "",
              embedRef: embedInline.attrs?.embedRef || "",
              appId: embedInline.attrs?.appId || null,
            },
          });

          if (hasMeaningfulSuffix) {
            outputNodes.push({
              type: "paragraph",
              content: suffixNodes,
            });
          }

          return outputNodes;
        }
      }
    }
  }

  // Fallback pattern: inline quote marker in a paragraph
  // e.g. "Attribution: > [quoted text](embed:ref)"
  const inlineConversion = _convertInlineSourceQuoteParagraph(node);
  if (inlineConversion) {
    return inlineConversion;
  }

  // Not a source quote blockquote — recurse into children
  if (node.content && Array.isArray(node.content)) {
    const newContent = node.content.flatMap((child: any) => {
      const converted = _convertSourceQuoteNode(child);
      return Array.isArray(converted) ? converted : [converted];
    });
    return { ...node, content: newContent };
  }

  return node;
}

// ──────────────────────────────────────────────────────────────────────────────

/**
 * Unified message parser for both write and read modes
 * @param markdown - The raw markdown content to parse
 * @param mode - 'write' for editing mode, 'read' for display mode
 * @param opts - Parsing options including feature flags
 * @returns TipTap document JSON with unified embed nodes
 */
// ─── Assistant embed → large preview promotion ────────────────────────────────
//
// Assistant read-mode messages should render non app-skill embeds as large cards.
//
// Rules:
// - Non app-skill single embeds (including code) are promoted to embedPreviewLarge.
// - Non app-skill groups are expanded into consecutive embedPreviewLarge nodes so
//   _hoistBlockEmbedPreviews() can turn them into a slideshow run.
// - Code groups keep the existing horizontal regular-size layout (no promotion).
// - App-skill-use and app-skill-use-group never get auto-promoted here.

function getEmbedBaseType(type: string): string {
  return type.endsWith("-group") ? type.slice(0, -"-group".length) : type;
}

function extractEmbedId(attrs: any): string | null {
  if (!attrs) return null;

  // Only promote embeds that have a real EmbedStore reference.
  // Static markdown images (e.g. legal SVGs) have random local IDs but no
  // embed:<id> contentRef, so treating attrs.id as an embedRef would create
  // unresolved large-preview shells.
  if (
    typeof attrs.contentRef === "string" &&
    attrs.contentRef.startsWith("embed:")
  ) {
    return attrs.contentRef.replace("embed:", "");
  }

  return null;
}

function createLargePreviewNode(embedId: string, appId: string | null, attrs: any = {}): any {
  return {
    type: "embedPreviewLarge",
    attrs: {
      embedRef: embedId,
      embedId,
      appId,
      receiver: attrs.receiver,
      subject: attrs.subject,
      content: attrs.content,
      footer: attrs.footer,
      carouselIndex: 0,
      carouselTotal: 1,
    },
  };
}

function promoteEmbedAttrsToLargeNodes(attrs: any): any[] | null {
  if (!attrs || typeof attrs.type !== "string") return null;

  const embedType = attrs.type as string;
  const baseType = getEmbedBaseType(embedType);

  if (isSkillUseEmbedType(embedType)) return null;

  // Focus mode activation embeds have their own dedicated renderer
  // (FocusModeActivationRenderer) — never promote them to large preview cards.
  if (embedType === "focus-mode-activation") return null;

  // The helpline card is a compact inline card with its own renderer.
  if (embedType === "helplines") return null;

  // Keep static/legal image embeds inline.
  if (baseType === "image") return null;

  // The Project folder card stays one card; it is not a carousel of its files.
  if (embedType === PROJECT_FILES_GROUP_TYPE) return null;

  // Keep code groups as regular horizontal scroll previews.
  if (embedType.endsWith("-group") && baseType === "code-code") {
    return null;
  }

  // Expand non-code groups to consecutive large preview nodes.
  if (embedType.endsWith("-group")) {
    const groupedItems = Array.isArray(attrs.groupedItems)
      ? attrs.groupedItems
      : [];
    const largeNodes = groupedItems
      .map((item: any) => {
        const embedId = extractEmbedId(item);
        if (!embedId) return null;
        return createLargePreviewNode(embedId, getAppIdFromEmbedAttrs(item), item);
      })
      .filter(Boolean);

    return largeNodes.length > 0 ? largeNodes : null;
  }

  const embedId = extractEmbedId(attrs);
  if (!embedId) return null;
  return [createLargePreviewNode(embedId, getAppIdFromEmbedAttrs(attrs), attrs)];
}

/**
 * Derive the appId hint for the embedPreviewLarge node from embed attrs.
 * Used for fast routing in EmbedPreviewLarge.svelte before async resolution.
 */
function getAppIdFromEmbedAttrs(attrs: any): string | null {
  if (!attrs) return null;
  // For app-skill-use, use the explicit app_id
  if (attrs.app_id) return attrs.app_id;
  // For direct types, extract the app prefix (e.g. "docs-doc" → "docs")
  if (typeof attrs.type === "string" && attrs.type.includes("-")) {
    return attrs.type.split("-")[0];
  }
  return null;
}

/**
 * Promote eligible assistant embeds to embedPreviewLarge nodes.
 *
 * For paragraph nodes that contain only embed children (plus optional whitespace),
 * each eligible non app-skill embed is replaced with one or more embedPreviewLarge
 * block nodes. Group nodes may expand into multiple large nodes.
 *
 * This runs recursively so embeds in lists/blockquotes are handled too.
 */
function promoteAssistantEmbedsToLarge(doc: any, role?: string): any {
  if (role !== "assistant") return doc;

  function walkNodes(nodes: any[]): any[] {
    const result: any[] = [];

    for (const node of nodes) {
      if (!node || !Array.isArray(node.content)) {
        result.push(node);
        continue;
      }

      if (node.type === "paragraph") {
        const meaningful = node.content.filter(
          (c: any) => !(c.type === "text" && !c.text?.trim()),
        );

        const isEmbedOnlyParagraph =
          meaningful.length > 0 &&
          meaningful.every((c: any) => c.type === "embed");

        if (isEmbedOnlyParagraph) {
          const promoted = meaningful
            .map((embedNode: any) =>
              promoteEmbedAttrsToLargeNodes(embedNode.attrs),
            )
            .filter((parts: any[] | null) => Array.isArray(parts))
            .flat();

          if (promoted.length > 0) {
            result.push(...promoted);
            continue;
          }
        }

        result.push({ ...node, content: walkNodes(node.content) });
        continue;
      }

      result.push({ ...node, content: walkNodes(node.content) });
    }

    return result;
  }

  if (!Array.isArray(doc.content)) return doc;
  return {
    ...doc,
    content: walkNodes(doc.content),
  };
}

export function parse_message(
  markdown: string,
  mode: "write" | "read",
  opts: ParseMessageOptions = {},
): any {
  const doc = parseMessageDocument(repairInlineEmbedFences(markdown), mode, opts);
  // A user message that still shows a raw embed reference is a rendering
  // defect nobody sees in error logs: report it (content-free) so the error
  // monitoring picks it up (TASK-1610).
  if (mode === "read" && opts.role === "user") {
    reportRawEmbedReferences(doc, { role: "user", messageKey: String(markdown.length) + ":" + markdown.slice(-24) });
  }
  return doc;
}

function parseMessageDocument(
  markdown: string,
  mode: "write" | "read",
  opts: ParseMessageOptions,
): any {
  if (mode === "read" && opts.role === "assistant") {
    markdown = stripVoiceDeliveryCues(markdown);
  }
  // If unified parsing is not enabled, fallback to existing behavior
  if (!opts.unifiedParsingEnabled) {
    const doc = markdownToTipTap(markdown, mode === "read" && opts.role === "user");
    // Still apply embed: link + source quote conversion in read mode even on the fast path
    if (mode === "read") {
      const withLinks = convertEmbedLinks(doc, opts.role, typeof opts.chatId === "string" ? opts.chatId : undefined);
      return convertSourceQuotes(withLinks);
    }
    return flattenWriteModeBlocks(stripWriteModeLinkMarks(doc));
  }

  // First, parse basic markdown structure using existing parser
  let basicDoc = markdownToTipTap(markdown, mode === "read" && opts.role === "user");

  // Check if the content needs migration from old embed node types
  if (needsMigration(basicDoc)) {
    basicDoc = migrateEmbedNodes(basicDoc);
  }

  // Parse normal embed nodes
  const embedNodes = parseEmbedNodes(markdown, mode).map((node) => {
    if (node.type !== "sub-chat-batch") return node;
    const currentChatId = typeof opts.chatId === "string" ? opts.chatId : "";
    if (!currentChatId) return node;
    return {
      ...node,
      parentChatId: currentChatId,
      subChatIds: node.parentChatId && node.parentChatId !== currentChatId ? [] : node.subChatIds,
    };
  });

  // Handle streaming semantics for partial/unclosed blocks
  const streamingData = handleStreamingSemantics(markdown, mode);

  // Combine normal embeds with partial embeds for write mode
  const allEmbeds =
    mode === "write"
      ? [...embedNodes, ...streamingData.partialEmbeds]
      : embedNodes;

  // Create a new document with individual embed nodes first
  // This preserves document structure so we can accurately determine what's consecutive
  const docWithIndividualEmbeds = enhanceDocumentWithEmbeds(
    basicDoc,
    allEmbeds,
    mode,
  );

  // Group consecutive embeds of the same type at the document level where we can see actual text between them
  let unifiedDoc = groupConsecutiveEmbedsInDocument(
    mode === "write" ? docWithIndividualEmbeds : groupProjectFileEmbeds(docWithIndividualEmbeds),
  );

  // Promote eligible non app-skill embeds to large preview in assistant messages.
  // This runs AFTER grouping (so groups can be converted to slideshow runs) and
  // BEFORE convertEmbedLinks (so _hoistBlockEmbedPreviews can assign carousel metadata).
  if (mode === "read" && opts.role === "assistant") {
    unifiedDoc = promoteAssistantEmbedsToLarge(unifiedDoc, opts.role);
  }

  // Convert embed: link marks to embedInline atom nodes, then detect
  // blockquotes that are source quotes and convert them (read mode only)
  if (mode === "read") {
    unifiedDoc = convertEmbedLinks(unifiedDoc, opts.role, typeof opts.chatId === "string" ? opts.chatId : undefined);
    // Link-based app-skill refs (`[!](embed:ref)`) become activity nodes only
    // in convertEmbedLinks(), so run grouping again to keep consecutive ones
    // in one compact row of the "Used the app" container.
    unifiedDoc = groupConsecutiveEmbedsInDocument(unifiedDoc);
    unifiedDoc = convertSourceQuotes(unifiedDoc);
  }

  // Add streaming metadata for write mode highlighting
  if (mode === "write" && streamingData.unclosedBlocks.length > 0) {
    unifiedDoc._streamingData = streamingData;
  }

  if (mode === "write") {
    return flattenWriteModeBlocks(stripWriteModeLinkMarks(unifiedDoc));
  }

  return unifiedDoc;
}
