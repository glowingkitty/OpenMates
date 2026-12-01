/**
 * Collect every decrypted embed a saved chat references, for `chats files`
 * and `chats download`.
 *
 * Messages reference embeds by UUID (json_embed blocks, message embed ids) or
 * by slug (`[!](embed:generated-design-4c076013094a)`, the embed's
 * `embed_ref`). Slugs are resolved like the web app's embedRefToIdIndex: from
 * `embed_ref` / `output_embed_refs` of embeds already loaded, then from the
 * chat's cached embeds. Children (`embed_ids`) and inputs (`input_embed_ids`)
 * are followed so generated results and their source uploads are included.
 */
import type { DecryptedEmbed, DecryptedMessage } from "./client.js";
import { parseMessageSegments } from "./messageSegments.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INLINE_EMBED_REF_RE = /embed:([a-zA-Z0-9_.:-]+)/g;
const MAX_EMBEDS = 500;

export interface ChatEmbedSource {
  getEmbed(id: string, options: { chatId: string }): Promise<DecryptedEmbed>;
  findChatEmbedByRef(ref: string, chatId: string): Promise<DecryptedEmbed | null>;
}

export interface ChatEmbedCollection {
  embeds: DecryptedEmbed[];
  errors: Array<{ embed_id: string; message: string }>;
}

const stringList = (value: unknown): string[] =>
  (Array.isArray(value) ? value : typeof value === "string" ? value.split(/[|,]/) : [])
    .map((item) => (typeof item === "string" ? item.trim() : ""))
    .filter(Boolean);

/** Embed ids and slug refs in message order, without duplicates. */
export function collectMessageEmbedRefs(messages: Array<Pick<DecryptedMessage, "content" | "embedIds">>): string[] {
  const refs = new Set<string>();
  for (const message of messages) {
    for (const id of message.embedIds ?? []) if (id) refs.add(id);
    const content = message.content ?? "";
    for (const match of Array.from(content.matchAll(INLINE_EMBED_REF_RE))) if (match[1]) refs.add(match[1]);
    for (const segment of parseMessageSegments(content)) {
      if (segment.type === "embed" && segment.value) refs.add(segment.value);
    }
  }
  return Array.from(refs);
}

/** Map an embed's own slug and its output slugs (parallel to `embed_ids`) to ids. */
export function embedRefAliases(embed: DecryptedEmbed): Array<[string, string]> {
  const aliases: Array<[string, string]> = [];
  const own = embed.content?.embed_ref;
  if (typeof own === "string" && own) aliases.push([own, embed.embedId]);
  const outputs = stringList(embed.content?.output_embed_refs);
  const children = stringList(embed.content?.embed_ids);
  outputs.forEach((ref, index) => {
    if (children[index]) aliases.push([ref, children[index]]);
  });
  return aliases;
}

export async function collectChatEmbeds(
  source: ChatEmbedSource,
  chatId: string,
  messages: Array<Pick<DecryptedMessage, "content" | "embedIds">>,
): Promise<ChatEmbedCollection> {
  const refs = collectMessageEmbedRefs(messages);
  const aliases = new Map<string, string>();
  const loaded = new Map<string, DecryptedEmbed>();
  const failed = new Set<string>();
  const errors: ChatEmbedCollection["errors"] = [];

  const load = async (initial: string[]) => {
    const queue = [...initial];
    while (queue.length > 0 && loaded.size < MAX_EMBEDS) {
      const id = queue.shift()!;
      if (loaded.has(id) || failed.has(id)) continue;
      try {
        const embed = await source.getEmbed(id, { chatId });
        loaded.set(embed.embedId, embed);
        for (const [ref, target] of embedRefAliases(embed)) aliases.set(ref, target);
        for (const next of [...stringList(embed.content?.embed_ids), ...stringList(embed.content?.input_embed_ids)]) {
          if (!loaded.has(next)) queue.push(next);
        }
      } catch (error) {
        failed.add(id);
        errors.push({ embed_id: id, message: error instanceof Error ? error.message : String(error) });
      }
    }
  };

  await load(refs.filter((ref) => UUID_RE.test(ref)));
  for (const ref of refs.filter((candidate) => !UUID_RE.test(candidate))) {
    const known = aliases.get(ref);
    if (known) {
      await load([known]);
      continue;
    }
    const found = await source.findChatEmbedByRef(ref, chatId);
    if (found) {
      aliases.set(ref, found.embedId);
      await load([found.embedId]);
    } else {
      errors.push({
        embed_id: ref,
        message: `Embed reference '${ref}' is not in this chat's local data. Run 'openmates chats show ${chatId}' to refresh it.`,
      });
    }
  }
  return { embeds: Array.from(loaded.values()), errors };
}
