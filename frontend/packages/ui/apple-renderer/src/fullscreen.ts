// Live fullscreen views for the Apple card renderer.
//
// Fullscreen is interactive (scrolling, tabs, copy), so it is mounted live in
// the web view the native fullscreen container shows; it is never a snapshot.
// Closing posts a bridge event; the native container dismisses itself.

import { mount, unmount } from 'svelte';
import { loadFullscreenComponent, resolveRegistryKey } from '../../src/services/embedFullscreenResolver';
import { seedEmbeds, clearSeededEmbeds, type SeedEmbed } from './embedSource';
import { postBridgeEvent } from './bridge';

export interface FullscreenRequest {
  embed: SeedEmbed;
  related?: SeedEmbed[];
  chatId?: string;
  chatEmbedIds?: string[];
}

export interface FullscreenResult {
  registryKey: string | null;
  mounted: boolean;
}

let mountedFullscreen: ReturnType<typeof mount> | null = null;

function host(): HTMLElement {
  const element = document.getElementById('fullscreen-stage');
  if (!element) throw new Error('fullscreen stage missing');
  return element;
}

export async function openFullscreen(request: FullscreenRequest): Promise<FullscreenResult> {
  await closeFullscreen();
  clearSeededEmbeds();
  seedEmbeds([request.embed, ...(request.related ?? [])]);
  const decoded = { ...request.embed.content, app_id: request.embed.app_id, skill_id: request.embed.skill_id };
  const registryKey = resolveRegistryKey(request.embed.type, decoded);
  const component = registryKey ? await loadFullscreenComponent(registryKey) : null;
  if (!component) return { registryKey, mounted: false };

  const target = host();
  target.replaceChildren();
  document.body.classList.add('fullscreen-active');
  mountedFullscreen = mount(component as never, {
    target,
    props: {
      embedId: request.embed.embed_id,
      data: {
        embedType: request.embed.type,
        decodedContent: request.embed.content,
        embedData: request.embed,
        chatEmbedIds: request.chatEmbedIds ?? [],
      },
      onClose: () => postBridgeEvent({ type: 'closeFullscreen', embedId: request.embed.embed_id }),
      showChatButton: false,
    },
  });
  return { registryKey, mounted: true };
}

export async function closeFullscreen(): Promise<void> {
  if (mountedFullscreen) {
    await unmount(mountedFullscreen);
    mountedFullscreen = null;
  }
  document.body.classList.remove('fullscreen-active');
  host().replaceChildren();
}
