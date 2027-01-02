import { describe, it, expect, beforeEach, vi } from 'vitest';
import { EmbedStore } from '../embedStore';
import * as cryptoService from '../cryptoService';
import * as parsingUtils from '../../message_parsing/utils';
import type { EmbedStoreEntry } from '../../message_parsing/types';

// Opening the database reads the sign-in state. The real store loads the whole interface, which takes longer than a test may.
vi.mock('../../stores/authStore', async () => {
  const { readable } = await import('svelte/store');
  return { authStore: readable({ isAuthenticated: true, isInitialized: true }) };
});

describe('EmbedStore.putEncrypted ref indexing', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  // contract-test: supporting surface=gui.web assertions=chats.rendering.assistant-document-convergence,chats.rendering.inline-entity-interaction
  it('defers child ref indexing until finalized parent data is readable', async () => {
    const store = new EmbedStore();
    const registerEmbedRef = vi.spyOn(store, 'registerEmbedRef');
    const indexChildEmbedRefs = vi
      .spyOn(store as unknown as { indexChildEmbedRefs(decoded: unknown): Promise<void> }, 'indexChildEmbedRefs')
      .mockImplementation(async () => {
        await expect(store.getRawEntry('embed:parent-1')).resolves.toMatchObject({
          embed_id: 'parent-1',
          status: 'finished',
        });
      });

    await store.putEncrypted(
      'embed:parent-1',
      {
        embed_id: 'parent-1',
        encrypted_content: '<encrypted>',
        status: 'finished',
        embed_ids: ['child-1'],
      },
      'app_skill_use',
      JSON.stringify({
        app_id: 'events',
        skill_id: 'search',
        embed_ref: 'events-parent-A1b',
        embed_ids: ['child-1'],
      }),
      { app_id: 'events', skill_id: 'search' },
      {
        skipEmbedRefRegistration: true,
        deferChildEmbedRefRegistration: true,
      },
    );

    expect(registerEmbedRef).not.toHaveBeenCalled();
    expect(indexChildEmbedRefs).toHaveBeenCalledTimes(1);
  });
});

describe('EmbedStore.getEmbedKey', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    new EmbedStore().clearEmbedKeyCache();
    vi.spyOn(parsingUtils, 'computeSHA256').mockImplementation(async (id) => `hash-${id}`);
  });

  // contract-test: supporting surface=gui.web assertions=chats.sync.key-gated-recovery,chats.persistence.client-encrypted
  it('reuses the parent embed key for child embeds', async () => {
    const store = new EmbedStore();

    const expectedKey = new Uint8Array([9, 8, 7, 6]);
    vi.spyOn(cryptoService, 'unwrapEmbedKeyWithMasterKey').mockResolvedValue(expectedKey);

    vi.spyOn(store, 'getRawEntry').mockImplementation(async (contentRef: string) => {
      if (contentRef === 'embed:child-embed') {
        return { parent_embed_id: 'parent-embed', embed_ids: undefined };
      }
      return { parent_embed_id: undefined, embed_ids: undefined };
    });

    vi.spyOn(store, 'getEmbedKeyEntries').mockImplementation(async (hash) => hash === 'hash-parent-embed' ? [
      {
        hashed_embed_id: 'hash-parent-embed',
        key_type: 'master',
        hashed_chat_id: null,
        encrypted_embed_key: 'wrapped-parent-key',
        hashed_user_id: 'hashed-user',
        created_at: 0
      }
    ] : []);

    const key1 = await store.getEmbedKey('child-embed', 'hashed-chat');
    expect(key1).toBe(expectedKey);

    const key2 = await store.getEmbedKey('child-embed', 'hashed-chat');
    expect(key2).toBe(expectedKey);

    expect(cryptoService.unwrapEmbedKeyWithMasterKey).toHaveBeenCalledTimes(1);
  });

  // contract-test: supporting surface=gui.web assertions=authored-results.lifecycle.encrypted-and-stable,authored-results.actions.truthful-and-explicit
  it('shares an independently encrypted child with its own key after cold-cache recovery', async () => {
    const store = new EmbedStore();
    const childKey = new Uint8Array([1, 2, 3, 4]);
    const parentKey = new Uint8Array([9, 8, 7, 6]);
    vi.spyOn(store, 'getRawEntry').mockResolvedValue({ parent_embed_id: 'carrier' });
    const wrappers = vi.spyOn(store, 'getEmbedKeyEntries').mockResolvedValue([{
      hashed_embed_id: 'hash-authored-child', key_type: 'master', hashed_chat_id: null,
      encrypted_embed_key: 'wrapped-child', hashed_user_id: 'owner', created_at: 0,
    }]);
    const unwrap = vi.spyOn(cryptoService, 'unwrapEmbedKeyWithMasterKey').mockResolvedValue(childKey);
    store.setEmbedKeyInCache('carrier', parentKey);

    // Owner rendering can have a chat-scoped key while share generation asks
    // without a chat ID. Both lookups must resolve the same child authority.
    expect(await store.getEmbedKey('authored-child', 'chat-hash')).toBe(childKey);
    expect(await store.getEmbedKey('authored-child')).toBe(childKey);
    expect(wrappers).toHaveBeenCalledWith('hash-authored-child');
    expect(unwrap).toHaveBeenCalledWith('wrapped-child', 'authored-child');
    expect(await store.getEmbedKey('embed:authored-child')).toBe(childKey);
  });

  // contract-test: supporting surface=gui.web assertions=authored-results.lifecycle.encrypted-and-stable,chats.persistence.client-encrypted
  it('does not substitute a parent key when a direct child wrapper cannot be unwrapped', async () => {
    const store = new EmbedStore();
    store.setEmbedKeyInCache('carrier', new Uint8Array([9, 8, 7, 6]));
    const parentLookup = vi.spyOn(store, 'getRawEntry').mockResolvedValue({ parent_embed_id: 'carrier' });
    vi.spyOn(store, 'getEmbedKeyEntries').mockResolvedValue([{
      hashed_embed_id: 'hash-inaccessible-child', key_type: 'master', hashed_chat_id: null,
      encrypted_embed_key: 'invalid-wrapper', hashed_user_id: 'owner', created_at: 0,
    }]);
    vi.spyOn(cryptoService, 'unwrapEmbedKeyWithMasterKey').mockResolvedValue(null);

    expect(await store.getEmbedKey('inaccessible-child')).toBeNull();
    expect(parentLookup).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=chats.sync.key-gated-recovery,chats.persistence.client-encrypted
  it('guards against cycles in parent_embed_id chains', async () => {
    const store = new EmbedStore();

    vi.spyOn(store, 'getRawEntry').mockImplementation(async (contentRef: string) => {
      if (contentRef === 'embed:a') return { parent_embed_id: 'b', embed_ids: undefined };
      if (contentRef === 'embed:b') return { parent_embed_id: 'a', embed_ids: undefined };
      return { parent_embed_id: undefined, embed_ids: undefined };
    });
    vi.spyOn(store, 'getEmbedKeyEntries').mockResolvedValue([]);

    const key = await store.getEmbedKey('a', 'hashed-chat');
    expect(key).toBeNull();
  });
});

describe('EmbedStore uploaded file search metadata', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  // contract-test: supporting surface=gui.web assertions=message-input.embeds.gated-send,chats.persistence.client-encrypted
  it('can derive a code filename from encrypted local embed content without file_path', async () => {
    const store = new EmbedStore();
    // search reads the decrypted embed through the store's own resolver
    const get = vi.spyOn(store, 'get').mockResolvedValue({
      filename: 'example.ts',
      language: 'typescript',
    } as never);

    const entry: EmbedStoreEntry = {
      contentRef: 'embed:code-file-1',
      type: 'code-code',
      createdAt: 1,
      updatedAt: 1,
      embed_id: 'code-file-1',
      encrypted_content: '<encrypted>',
      hashed_chat_id: 'hashed-chat',
    };

    const names = await (store as unknown as {
      getSearchableFileNames(entry: EmbedStoreEntry): Promise<string[]>;
    }).getSearchableFileNames(entry);

    expect(names).toContain('example.ts');
    expect(get).toHaveBeenCalledWith('embed:code-file-1');
  });

  // contract-test: supporting surface=gui.web assertions=message-input.embeds.gated-send,chats.persistence.client-encrypted
  it('keeps decrypted filename searchable when generic metadata exists', async () => {
    const store = new EmbedStore();
    vi.spyOn(store, 'get').mockResolvedValue({ filename: 'upload_to_api_video.sh' } as never);

    const entry: EmbedStoreEntry = {
      contentRef: 'embed:code-file-1',
      type: 'code-code',
      createdAt: 1,
      updatedAt: 1,
      embed_id: 'code-file-1',
      encrypted_content: '<encrypted>',
      hashed_chat_id: 'hashed-chat',
      metadata: { title: 'Code file' },
    };

    const names = await (store as unknown as {
      getSearchableFileNames(entry: EmbedStoreEntry): Promise<string[]>;
    }).getSearchableFileNames(entry);

    expect(names).not.toContain('Code file');
    expect(names).toContain('upload_to_api_video.sh');
  });

  // contract-test: supporting surface=gui.web assertions=message-input.embeds.gated-send,chats.persistence.client-encrypted
  it('allows encrypted shared embed rows to be inspected for upload filenames', () => {
    const store = new EmbedStore();
    const entry: EmbedStoreEntry = {
      contentRef: 'embed:shared-code-file',
      type: 'app-skill-use',
      createdAt: 1,
      updatedAt: 1,
      embed_id: 'shared-code-file',
      encrypted_content: '<encrypted-content>',
      encrypted_type: '<encrypted-type>',
      hashed_chat_id: 'hashed-chat',
    };

    const hasEvidence = (store as unknown as {
      hasUploadSearchEvidence(entry: EmbedStoreEntry): boolean;
    }).hasUploadSearchEvidence(entry);

    expect(hasEvidence).toBe(true);
  });

  // contract-test: supporting surface=gui.web assertions=message-input.embeds.gated-send,chats.persistence.client-encrypted
  it('does not treat web-search documents as uploaded-file candidates', () => {
    const store = new EmbedStore();
    const entry: EmbedStoreEntry = {
      contentRef: 'embed:web-result-1',
      type: 'docs-doc',
      createdAt: 1,
      updatedAt: 1,
      embed_id: 'web-result-1',
      encrypted_content: '<encrypted>',
      metadata: { title: 'Woher stammt Japans Name? | Blog japanwelt.de' },
    };

    const hasEvidence = (store as unknown as {
      hasUploadSearchEvidence(entry: EmbedStoreEntry): boolean;
    }).hasUploadSearchEvidence(entry);

    expect(hasEvidence).toBe(false);
  });
});

describe('EmbedStore.resolveByRefDeep', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  // contract-test: supporting surface=gui.web assertions=chats.rendering.assistant-document-convergence,chats.rendering.inline-entity-interaction
  it('repairs plaintext TOON refs without logging JSON parse errors', async () => {
    const store = new EmbedStore();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const content = 'type: image\nembed_ref: berlin-weather-image\nurl: https://example.com/image.png';

    store.registerStaticEmbed({
      embedId: 'image-embed-id',
      type: 'image',
      content,
    });

    await expect(store.get('embed:image-embed-id')).resolves.toMatchObject({
      embed_id: 'image-embed-id',
      type: 'image',
      embed_type: 'image',
      status: 'finished',
      content,
    });
    await expect(store.resolveByRefDeep('berlin-weather-image')).resolves.toBe(
      'image-embed-id',
    );
    expect(consoleError).not.toHaveBeenCalledWith(
      '[EmbedStore] Error parsing stored data as JSON:',
      expect.anything(),
    );
  });

  // contract-test: supporting surface=gui.web assertions=chats.rendering.assistant-document-convergence,chats.rendering.inline-entity-interaction
  it('falls back to broad repair when a file ref ends with a six-hex content hash', async () => {
    const store = new EmbedStore();

    store.registerStaticEmbed({
      embedId: 'pdf-embed-id',
      type: 'pdf',
      content: 'type: pdf\nembed_ref: sample-pdf-a1b2c3\nfilename: sample.pdf',
    });

    await expect(store.resolveByRefDeep('sample-pdf-a1b2c3')).resolves.toBe(
      'pdf-embed-id',
    );
    expect(store.resolveByRef('sample-pdf-a1b2c3')).toBe('pdf-embed-id');
  });

  // contract-test: supporting surface=gui.web assertions=chats.rendering.assistant-document-convergence,chats.rendering.inline-entity-interaction
  it('ignores non-TOON plaintext ref repair candidates without logging parse errors', async () => {
    const store = new EmbedStore();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    store.registerStaticEmbed({
      embedId: 'plain-text-embed-id',
      type: 'text',
      content: 'Dear [Recipient],\n\nThis is plain text, not a TOON or JSON embed payload.',
    });

    await expect(store.resolveByRefDeep('missing-embed-ref')).resolves.toBeNull();
    expect(consoleError).not.toHaveBeenCalledWith(
      '[EmbedStore] JSON fallback also failed:',
      expect.anything(),
    );
  });

  // contract-test: supporting surface=gui.web assertions=chats.rendering.assistant-document-convergence,chats.rendering.inline-entity-interaction
  it('returns memory-only embeds without logging every cache hit', async () => {
    const store = new EmbedStore();
    const consoleDebug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);

    store.setInMemoryOnly('embed:memory-only-id', {
      embed_id: 'memory-only-id',
      type: 'image_result',
      skill_id: 'search',
    });

    await expect(store.get('embed:memory-only-id')).resolves.toMatchObject({
      embed_id: 'memory-only-id',
      type: 'image_result',
      skill_id: 'search',
    });
    expect(consoleDebug).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=chats.rendering.assistant-document-convergence,chats.rendering.inline-entity-interaction
  it('repairs video source quote refs that use a YouTube video ID', async () => {
    const store = new EmbedStore();

    vi.spyOn(store as unknown as {
      collectAllRefRepairCandidatesFromCache(): string[];
    }, 'collectAllRefRepairCandidatesFromCache').mockReturnValue([
      'video-embed-id',
    ]);
    vi.spyOn(store as unknown as {
      collectAllRefRepairCandidatesFromIndexedDb(): Promise<string[]>;
    }, 'collectAllRefRepairCandidatesFromIndexedDb').mockResolvedValue([]);
    vi.spyOn(store, 'get').mockResolvedValue({
      contentRef: 'embed:video-embed-id',
      status: 'finished',
      content: JSON.stringify({
        video_id: 'vS-gfLhxYDg',
        title: 'Sample YouTube video',
      }),
      embed_id: 'video-embed-id',
    } as Record<string, unknown>);

    await expect(store.resolveByRefDeep('vS-gfLhxYDg')).resolves.toBe(
      'video-embed-id',
    );
    expect(store.resolveByRef('vS-gfLhxYDg')).toBe('video-embed-id');
    expect(store.resolveAppIdByRef('vS-gfLhxYDg')).toBe('videos');
  });
});

// contract-test: supporting surface=gui.web assertions=video-call.video.source-frame-provenance
it('returns source image canonical ciphertext and original indexes without changing them', async () => {
  const store = new EmbedStore();
  await store.putEncrypted('embed:reused-source-payload', {
    embed_id: 'reused-source-payload', encrypted_type: 'canonical-image-type',
    encrypted_content: 'canonical-ciphertext', status: 'finished',
    hashed_chat_id: 'original-chat', hashed_message_id: 'original-user-turn', hashed_user_id: 'owner',
    content_hash: 'exact-pixel-hash', createdAt: 1700000000000, updatedAt: 1700000001000,
  }, 'images-image', JSON.stringify({ type: 'image', filename: 'original-source.jpg' }));
  await expect(store.getPersistencePayload('reused-source-payload')).resolves.toMatchObject({
    embed_id: 'reused-source-payload', encrypted_type: 'canonical-image-type',
    encrypted_content: 'canonical-ciphertext', hashed_chat_id: 'original-chat',
    hashed_message_id: 'original-user-turn', hashed_user_id: 'owner', content_hash: 'exact-pixel-hash',
    created_at: 1700000000, updated_at: 1700000001,
  });
});
