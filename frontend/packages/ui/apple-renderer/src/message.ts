// Message-level card layout for the Apple card renderer.
//
// The web parser decides how a reply's embeds become cards: groups, the
// Project folder card (more than five Project files collapse into one),
// large-preview promotion and focus-mode activation. So the native app hands
// over the whole decrypted message markdown once; `layoutMessage` parses it
// with the web's parse_message and returns the ordered top-level card slots
// with the embed ids each one shows. Native maps its embed blocks to slots by
// id, and `renderSlot` mounts one slot through ReadOnlyMessage, the component
// the web chat uses for every message, so each card goes through the same
// TipTap node view and the same embed renderer as on web.

import { mount, unmount, tick } from 'svelte';
import ReadOnlyMessage from '../../src/components/ReadOnlyMessage.svelte';
import { parse_message } from '../../src/message_parsing/parse_message';
import { registerEmbedRefIndex, resolveEmbedRefIndexReference } from '../../src/services/embedRefIndex';
import { chatProjectFocusStore } from '../../src/stores/chatProjectFocusStore';
import { seedEmbeds, type SeedEmbed } from './embedSource';

export interface LayoutRequest {
  messageId: string;
  markdown: string;
  role: 'user' | 'assistant' | 'system';
  chatId?: string;
  /** The chat's active Project; the web shows a reply with more than 5 files as the Projects folder tile. */
  projectFocus?: { projectId: string; name: string } | null;
  /** Every decrypted embed the message (and its child results) references. */
  embeds: SeedEmbed[];
}

export interface CardSlot {
  slotId: string;
  /** Comma-joined embed node types of the row, e.g. "app-skill-use-group", "project-files-group". */
  embedType: string;
  embedIds: string[];
}

export interface RenderSlotRequest {
  requestId: string;
  messageId: string;
  slotId: string;
  width: number;
}

export interface RenderResult {
  requestId: string;
  width: number;
  /** Laid-out width; larger than `width` when a card row scrolls horizontally. */
  contentWidth: number;
  height: number;
  /** True when the card painted nothing visible (no text, image or vector). */
  empty: boolean;
  /** Visible text, trimmed, for the native accessibility label and tests. */
  text: string;
  embedType: string;
}

interface TipTapNode {
  type?: string;
  attrs?: Record<string, unknown>;
  content?: TipTapNode[];
}

interface ParsedMessage {
  request: LayoutRequest;
  nodes: Map<string, TipTapNode[]>;
  slots: CardSlot[];
}

const SETTLE_QUIET_MS = 120;
const SETTLE_TIMEOUT_MS = 3000;
const IMAGE_TIMEOUT_MS = 1500;

const parsedMessages = new Map<string, ParsedMessage>();
let mounted: ReturnType<typeof mount> | null = null;

function registerRefs(records: SeedEmbed[]): void {
  for (const record of records) {
    const ref = record.content.embed_ref;
    if (typeof ref !== 'string' || !ref) continue;
    registerEmbedRefIndex(ref, {
      embedId: record.embed_id,
      appId: record.app_id ?? null,
      skillId: record.skill_id ?? null,
      type: record.type,
    });
  }
}

function nodeKind(node: TipTapNode): string {
  return node.type === 'embedPreviewLarge' ? 'large-preview' : String(node.attrs?.type ?? '');
}

/** Embed ids a node shows: its own reference plus every grouped item. */
function embedIdsOf(node: TipTapNode): string[] {
  const ids: string[] = [];
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(visit); return; }
    const record = value as Record<string, unknown>;
    if (typeof record.embedId === 'string' && record.embedId) ids.push(record.embedId);
    else if (typeof record.embedRef === 'string' && record.embedRef) {
      ids.push(resolveEmbedRefIndexReference(record.embedRef)?.entry.embedId ?? record.embedRef);
    }
    const contentRef = record.contentRef;
    if (typeof contentRef === 'string' && contentRef.startsWith('embed:')) {
      const ref = contentRef.slice('embed:'.length);
      ids.push(resolveEmbedRefIndexReference(ref)?.entry.embedId ?? ref);
    }
    for (const child of Object.values(record)) visit(child);
  };
  visit(node.attrs);
  return [...new Set(ids)];
}

/**
 * Embed nodes of a top-level block that is a card row: embeds are inline nodes,
 * and the web shows a paragraph made only of embeds (and line breaks) as cards.
 * A paragraph that mixes text and an embed is an inline citation, which stays
 * native text.
 */
function cardEmbeds(block: TipTapNode): TipTapNode[] {
  // A standalone result the parser promoted to a large preview is its own
  // block; one hidden by the body-embed policy shows nothing on web either.
  if (block.type === 'embedPreviewLarge') return block.attrs?.bodyHidden ? [] : [block];
  if (block.type === 'embed') return [block];
  const children = block.content ?? [];
  const embeds = children.filter((child) => child.type === 'embed');
  if (!embeds.length) return [];
  const onlyEmbeds = children.every((child) =>
    child.type === 'embed' || child.type === 'hardBreak'
    || (child.type === 'text' && !String((child as { text?: string }).text ?? '').trim()));
  return onlyEmbeds ? embeds : [];
}

export function layoutMessage(request: LayoutRequest): { slots: CardSlot[] } {
  seedEmbeds(request.embeds);
  registerRefs(request.embeds);
  const doc = parse_message(request.markdown, 'read', {
    unifiedParsingEnabled: true,
    role: request.role,
    chatId: request.chatId,
  }) as TipTapNode;

  const nodes = new Map<string, TipTapNode[]>();
  const slots: CardSlot[] = [];
  let lastRun = '';
  (doc.content ?? []).forEach((block, index) => {
    const embeds = cardEmbeds(block);
    if (!embeds.length) {
      lastRun = '';
      return;
    }
    // Consecutive large previews of one run are one carousel on web: one slot.
    const run = block.type === 'embedPreviewLarge' ? String(block.attrs?.runRef ?? '') : '';
    const previous = slots[slots.length - 1];
    if (run && run === lastRun && previous) {
      nodes.get(previous.slotId)!.push(block);
      previous.embedIds = [...new Set([...previous.embedIds, ...embeds.flatMap(embedIdsOf)])];
      return;
    }
    lastRun = run;
    const slotId = `${request.messageId}:${index}`;
    nodes.set(slotId, [block]);
    slots.push({
      slotId,
      embedType: embeds.map(nodeKind).join(','),
      embedIds: [...new Set(embeds.flatMap(embedIdsOf))],
    });
  });
  parsedMessages.set(request.messageId, { request, nodes, slots });
  return { slots };
}

export function forgetMessage(messageId: string): void {
  parsedMessages.delete(messageId);
}

function stage(): HTMLElement {
  const element = document.getElementById('card-stage');
  if (!element) throw new Error('card stage missing');
  return element;
}

/** Resolves once the DOM under `root` has not changed for SETTLE_QUIET_MS. */
function domSettled(root: HTMLElement): Promise<void> {
  return new Promise((resolve) => {
    let timer = setTimeout(done, SETTLE_QUIET_MS);
    const observer = new MutationObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(done, SETTLE_QUIET_MS);
    });
    observer.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
    function done(): void {
      observer.disconnect();
      resolve();
    }
  });
}

async function imagesLoaded(root: HTMLElement): Promise<void> {
  const pending = Array.from(root.querySelectorAll('img')).filter((img) => !img.complete);
  if (!pending.length) return;
  await Promise.race([
    Promise.all(pending.map((img) => new Promise((resolve) => {
      img.addEventListener('load', resolve, { once: true });
      img.addEventListener('error', resolve, { once: true });
    }))),
    new Promise((resolve) => setTimeout(resolve, IMAGE_TIMEOUT_MS)),
  ]);
}

function frames(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

/** A card is empty when it shows no text, image, vector or canvas content. */
function isEmpty(root: HTMLElement): boolean {
  if ((root.innerText || '').trim().length > 0) return false;
  return !root.querySelector('img, svg, canvas, video, picture');
}

function cardHeight(root: HTMLElement): number {
  const wrapper = root.querySelector<HTMLElement>('.embed-full-width-wrapper') ?? root;
  const rect = wrapper.getBoundingClientRect();
  // Card shadows and hover tilt overflow the wrapper; include them in the snapshot.
  return Math.ceil(Math.max(rect.bottom - root.getBoundingClientRect().top, wrapper.scrollHeight));
}

let mountedKey = '';

/** Settles the stage: DOM quiet, fonts and images loaded, two frames painted. */
export async function settleStage(): Promise<void> {
  const root = stage();
  const settle = (async () => {
    await tick();
    await domSettled(root);
    await document.fonts.ready;
    await imagesLoaded(root);
    await frames();
  })();
  await Promise.race([settle, new Promise((resolve) => setTimeout(resolve, SETTLE_TIMEOUT_MS))]);
}

/**
 * Horizontal card rows scroll on web. For a snapshot the stage grows until no
 * row clips, so the native side can scroll the whole row image.
 */
async function unclipRows(root: HTMLElement, width: number): Promise<number> {
  let overflow = 0;
  root.querySelectorAll<HTMLElement>('.group-scroll-container').forEach((row) => {
    overflow = Math.max(overflow, row.scrollWidth - row.clientWidth);
    row.scrollLeft = 0;
  });
  if (overflow <= 0) return width;
  const contentWidth = Math.ceil(width + overflow);
  root.style.width = `${contentWidth}px`;
  await frames();
  return contentWidth;
}

function measure(request: RenderSlotRequest, root: HTMLElement, contentWidth: number, blocks: TipTapNode[]): RenderResult {
  return {
    requestId: request.requestId,
    width: request.width,
    contentWidth,
    height: cardHeight(root),
    empty: isEmpty(root),
    text: (root.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 400),
    embedType: blocks.flatMap(cardEmbeds).map(nodeKind).join(','),
  };
}

/** Mounts a slot unless it is already the one on stage at this width. */
export async function ensureSlot(request: RenderSlotRequest): Promise<TipTapNode[]> {
  const parsed = parsedMessages.get(request.messageId);
  const blocks = parsed?.nodes.get(request.slotId);
  if (!parsed || !blocks) throw new Error(`unknown card slot ${request.slotId}`);
  const key = `${request.messageId}|${request.slotId}|${request.width}`;
  if (mounted && key === mountedKey) return blocks;
  seedEmbeds(parsed.request.embeds);
  const focus = parsed.request.projectFocus;
  chatProjectFocusStore.set(focus && parsed.request.chatId
    ? { chatId: parsed.request.chatId, projectId: focus.projectId, name: focus.name || 'Project' }
    : null);

  if (mounted) {
    await unmount(mounted);
    mounted = null;
  }
  const root = stage();
  root.replaceChildren();
  root.style.width = `${request.width}px`;
  const host = document.createElement('div');
  // The bubble is native; the host only carries the web's message-content class
  // hooks so card rules scoped to read-only messages still apply.
  host.className = 'read-only-message-host';
  root.appendChild(host);

  mounted = mount(ReadOnlyMessage, {
    target: host,
    props: {
      content: { type: 'doc', content: blocks },
      role: parsed.request.role,
      chatId: parsed.request.chatId,
      selectable: false,
    },
  });
  mountedKey = key;
  await settleStage();
  return blocks;
}

export async function renderSlot(request: RenderSlotRequest): Promise<RenderResult> {
  mountedKey = '';
  const blocks = await ensureSlot(request);
  const root = stage();
  const contentWidth = await unclipRows(root, request.width);
  return measure(request, root, contentWidth, blocks);
}

/** Re-measures the slot on stage after an interaction changed it. */
export async function remeasure(request: RenderSlotRequest): Promise<RenderResult> {
  const blocks = await ensureSlot(request);
  await settleStage();
  const root = stage();
  root.style.width = `${request.width}px`;
  const contentWidth = await unclipRows(root, request.width);
  return measure(request, root, contentWidth, blocks);
}
