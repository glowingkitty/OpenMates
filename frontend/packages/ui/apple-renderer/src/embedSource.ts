// Replaces services/embedResolver.ts inside the Apple card renderer bundle.
//
// The native app decrypts embeds with its own keys and seeds the already
// decoded records here before a render. Lookups never touch IndexedDB, the
// websocket or the server: an embed the app did not hand over resolves to null.
// Everything else (TOON helpers, reference extraction) is the real module.

export * from '../../src/services/embedResolver';
import type { EmbedData } from '../../src/services/embedResolver';

const seeded = new Map<string, EmbedData>();

function bareId(embedId: string): string {
  return embedId.startsWith('embed:') ? embedId.slice('embed:'.length) : embedId;
}

/** Native seed record: decoded content plus the store fields cards read. */
export interface SeedEmbed {
  embed_id: string;
  type: string;
  status: EmbedData['status'];
  content: Record<string, unknown>;
  embed_ids?: string[];
  app_id?: string;
  skill_id?: string;
  file_path?: string;
}

export function seedEmbeds(records: SeedEmbed[]): void {
  for (const record of records) {
    const now = Date.now();
    seeded.set(bareId(record.embed_id), {
      ...record,
      embed_id: bareId(record.embed_id),
      // decodeToonContent returns objects unchanged, so decoded content
      // flows through every existing card without a TOON round trip.
      content: record.content as unknown as string,
      createdAt: now,
      updatedAt: now,
    });
  }
}

export function clearSeededEmbeds(): void {
  seeded.clear();
}

export async function resolveEmbed(embedId: string): Promise<EmbedData | null> {
  return seeded.get(bareId(embedId)) ?? null;
}

export async function resolveEmbedForOpen(embedId: string): Promise<EmbedData | null> {
  return resolveEmbed(embedId);
}

export async function requestEmbedFromServerOnce(): Promise<boolean> {
  return false;
}

export async function loadEmbeds(embedIds: string[]): Promise<EmbedData[]> {
  return embedIds.map((id) => seeded.get(bareId(id))).filter((e): e is EmbedData => Boolean(e));
}

export async function loadEmbedsWithRetry(embedIds: string[]): Promise<EmbedData[]> {
  return loadEmbeds(embedIds);
}
