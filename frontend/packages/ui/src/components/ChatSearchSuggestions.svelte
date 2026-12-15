<!--
  Native Swift counterparts:
  - apple/OpenMates/Sources/Features/Chat/Input/ComposerSearchSuggestions.swift
  - apple/OpenMates/Sources/App/MainAppView.swift
  - apple/OpenMates/Sources/Features/Chat/Views/ChatView.swift

  ChatSearchSuggestions.svelte — Horizontal search result cards for open chats.

  When the user types in the message input while an existing chat is open,
  this component searches across chats and shows matching results as
  horizontally scrollable gradient cards — same visual style as NewChatSuggestions.
  The container is hidden entirely when there are no results.

  Authenticated users: searches personal chats plus public static chats.
  Unauthenticated users: searches intro, example, and legal chats (public static content only),
    using cleartext category/icon fields instead of the encrypted metadata cache.

  Architecture: reuses searchService for full-text search, chatMetadataCache
  for icon/category resolution (authenticated only), and categoryUtils for gradient colors.
-->
<script lang="ts">
  import { search as performSearch, type EmbedSearchResult } from '../services/searchService';
  import { searchSavedEmbeds, type SavedEmbedSuggestion } from '../services/embedSuggestionSearch';
  import { searchProjectEmbedSuggestions, type ProjectEmbedSuggestion } from '../services/projectEmbedSuggestions';
  import ProjectEmbedSuggestionCards from './ProjectEmbedSuggestionCards.svelte';
  import { userProfile } from '../stores/userProfile';
  import { chatDB } from '../services/db';
  import { chatMetadataCache } from '../services/chatMetadataCache';
  import { getLucideIcon, getValidIconName, getFallbackIconForCategory, getCategoryGradientColors } from '../utils/categoryUtils';
  import { getAppGradientBackground } from './activeChatUtils';
  import { authStore } from '../stores/authStore';
  import { activeTeamId } from '../stores/teamStore';
  import { text } from '@repo/ui';
  import { get } from 'svelte/store';
  import {
    INTRO_CHATS, translateDemoChats, getAllExampleChats,
    convertDemoChatToChat,
  } from '../demo_chats';
  import type { Chat } from '../types/chat';
  import Icon from './Icon.svelte';
  import { embedStore, type UploadedFileSearchResult } from '../services/embedStore';

  /** Maximum number of existing chat results to show */
  const MAX_CHAT_RESULTS = 5;

  let {
    messageInputContent = '',
    onChatNavigate,
    onFileSelect,
    onEmbedSelect,
    currentChatId = undefined,
    reserveFocusPillSpace = false,
  }: {
    messageInputContent?: string;
    onChatNavigate: (chatId: string) => void;
    onFileSelect: (file: UploadedFileSearchResult) => void;
    onEmbedSelect: (embedId: string, settingsPath?: string, embedChatId?: string, savedEmbed?: boolean, projectEmbed?: ProjectEmbedSuggestion) => void;
    currentChatId?: string | undefined;
    reserveFocusPillSpace?: boolean;
  } = $props();

  interface ChatResultCard {
    chatId: string;
    title: string;
    iconName: string;
    gradientStart: string;
    gradientEnd: string;
    dateLabel: string;
  }

  let chatSearchResults = $state<ChatResultCard[]>([]);
  let fileSearchResults = $state<UploadedFileSearchResult[]>([]);
  let savedEmbedResults = $state<SavedEmbedSuggestion[]>([]);
  let recentEmbedResults = $state<EmbedSearchResult[]>([]);
  let projectEmbedResults = $state<ProjectEmbedSuggestion[]>([]);
  const unlistedRecentEmbeds = $derived(recentEmbedResults.filter(
    embed => !projectEmbedResults.some(project => project.embedId === embed.embedId),
  ));
  $effect(() => {
    const query = filterQuery;
    const teamId = $activeTeamId;
    projectEmbedResults = [];
    if (!query || !$authStore.isAuthenticated || !$userProfile.user_id) return;
    const controller = new AbortController();
    void searchProjectEmbedSuggestions(query, teamId, controller.signal).then(results => {
      if (!controller.signal.aborted) projectEmbedResults = results;
    }).catch(error => {
      if (!controller.signal.aborted) console.warn('[ComposerSearch] Project files unavailable:', error);
    });
    return () => controller.abort();
  });
  let searchGeneration = 0;
  let activeSearchController: AbortController | null = null;

  function getPublicSearchChats(): Chat[] {
    const translatedPublicChats = translateDemoChats([...INTRO_CHATS]).map(convertDemoChatToChat);
    return [...translatedPublicChats, ...getAllExampleChats()];
  }

  function uniqueChatsById(chats: Chat[]): Chat[] {
    const seen = new Set<string>();
    return chats.filter((chat) => {
      if (seen.has(chat.chat_id)) return false;
      seen.add(chat.chat_id);
      return true;
    });
  }

  // Debounced filter query — updated 400ms after user pauses typing
  let filterQuery = $state('');
  let _filterDebounceTimer: ReturnType<typeof setTimeout> | undefined;

  $effect(() => {
    const raw = messageInputContent.trim().toLowerCase();
    searchGeneration += 1;
    activeSearchController?.abort();
    if (_filterDebounceTimer) clearTimeout(_filterDebounceTimer);
    _filterDebounceTimer = setTimeout(() => {
      filterQuery = raw;
    }, 400);
    return () => {
      if (_filterDebounceTimer) clearTimeout(_filterDebounceTimer);
    };
  });

  /**
   * Format a timestamp into a short relative/absolute date label.
   * e.g., "Today", "Yesterday", "Mar 15", "Dec 2025"
   */
  function formatChatDate(timestamp: number): string {
    const date = new Date(typeof timestamp === 'number' && timestamp < 1e12 ? timestamp * 1000 : timestamp);
    if (isNaN(date.getTime())) return '';

    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

    if (diffDays === 0) return 'Today';
    if (diffDays === 1) return 'Yesterday';
    if (diffDays < 7) return `${diffDays}d ago`;

    const sameYear = date.getFullYear() === now.getFullYear();
    const month = date.toLocaleString('default', { month: 'short' });
    return sameYear ? `${month} ${date.getDate()}` : `${month} ${date.getFullYear()}`;
  }

  /**
   * Search existing chats when filterQuery changes.
   * - Authenticated users: searches personal chats plus public static chats.
   * - Unauthenticated users: searches intro, example, and legal chats (public static content only).
   */
  $effect(() => {
    const query = filterQuery;
    if (!query || !$authStore.isAuthenticated) {
      savedEmbedResults = [];
      return;
    }
    let cancelled = false;
    void searchSavedEmbeds(query).then((results) => { if (!cancelled) savedEmbedResults = results; });
    return () => { cancelled = true; };
  });

  $effect(() => {
    const query = filterQuery;
    if (!query) {
      chatSearchResults = [];
      fileSearchResults = [];
      recentEmbedResults = [];
      return;
    }

    const gen = ++searchGeneration;
    const controller = new AbortController();
    activeSearchController = controller;
    const { signal } = controller;
    const textFn = get(text);
    const isAuthenticated = $authStore.isAuthenticated;
    const contextTeamId = $activeTeamId;

    (async () => {
      try {
        let chatsToSearch: Chat[];

        const publicChats = getPublicSearchChats();

        if (isAuthenticated) {
          await chatDB.init();
          signal.throwIfAborted();
          const dbChats = await chatDB.getAllChats();
          const visibleChats = dbChats.filter((chat) =>
            !chat.is_hidden && !chat.is_hidden_candidate &&
            (chat.team_id ?? null) === contextTeamId,
          );
          chatsToSearch = uniqueChatsById([...publicChats, ...visibleChats]);
        } else {
          chatsToSearch = publicChats;
        }

        const [results, fileResults] = await Promise.all([
          performSearch(query, chatsToSearch, textFn, [], isAuthenticated, false, signal, true),
          embedStore.searchUploadedFiles(query, undefined, signal),
        ]);
        // Stale guard — a newer search was triggered while this one ran
        if (signal.aborted || gen !== searchGeneration) return;

        // Exclude only the currently open chat. Public/static chats are intentionally searchable
        // for both authenticated and unauthenticated users so the input search can switch to them.
        const filteredResults = results.chats.filter((r) => {
          if (r.chat.chat_id === currentChatId) return false;
          return true;
        });

        // Resolve metadata (icon, category) for each result.
        // For authenticated user chats: use chatMetadataCache (encrypted metadata).
        // For public chats (intro/example/legal): use the cleartext fields on the Chat object directly.
        const processed = await Promise.all(
          filteredResults.slice(0, MAX_CHAT_RESULTS).map(async (result) => {
            const isPublicResult = publicChats.some((chat) => chat.chat_id === result.chat.chat_id);
            const metadata = isAuthenticated && !isPublicResult
              ? await chatMetadataCache.getDecryptedMetadata(result.chat)
              : null;
            const category = metadata?.category || result.chat.category || 'general_knowledge';
            const icon = metadata?.icon || result.chat.icon || getFallbackIconForCategory(category);
            const validIcon = getValidIconName(icon, category);
            const gradient = getCategoryGradientColors(category) || { start: '#DE1E66', end: '#FF763B' };
            const timestamp = result.chat.last_edited_overall_timestamp || result.chat.created_at || 0;

            return {
              chatId: result.chat.chat_id,
              title: result.decryptedTitle || metadata?.title || result.chat.title || 'Untitled',
              iconName: validIcon,
              gradientStart: gradient.start,
              gradientEnd: gradient.end,
              dateLabel: isPublicResult ? '' : formatChatDate(timestamp),
            };
          })
        );

        // Final stale guard after async metadata resolution
        if (signal.aborted || gen !== searchGeneration) return;
        chatSearchResults = processed;
        fileSearchResults = fileResults;
        const savedIds = new Set(savedEmbedResults.map((entry) => entry.embedId));
        recentEmbedResults = results.embeds.filter((entry) => !savedIds.has(entry.embedId));
      } catch (error) {
        if (signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) return;
        console.error('[ChatSearchSuggestions] Chat search error:', error);
        if (gen === searchGeneration) {
          chatSearchResults = [];
          fileSearchResults = [];
          recentEmbedResults = [];
        }
      }
    })();
    return () => controller.abort();
  });
</script>

{#if chatSearchResults.length > 0 || fileSearchResults.length > 0 || savedEmbedResults.length > 0 || unlistedRecentEmbeds.length > 0 || projectEmbedResults.length > 0}
  <div class="chat-search-wrapper" class:focus-clearance={reserveFocusPillSpace} data-testid="chat-search-suggestions" data-preserve-composer-focus="true">
    <div class="chat-search-header">
      {$text('chats.search.results_label')}
    </div>
    <div class="chat-search-scroll">
      {#each savedEmbedResults as embed (embed.embedId)}
        <div class="chat-result-wrapper">
          <button class="suggestion-card embed-result-card" data-testid="saved-embed-search-result" data-embed-id={embed.embedId} data-app-id={embed.appId} style:background={getAppGradientBackground(embed.appId)} onclick={() => onEmbedSelect(embed.embedId, embed.settingsPath, undefined, true)}>
            <span class="card-icon"><Icon name={embed.appId} type="app" size="24px" noAnimation noMargin /></span>
            <span class="card-text">{embed.title}</span>
          </button>
        </div>
      {/each}

      <ProjectEmbedSuggestionCards entries={projectEmbedResults}
        onSelect={(embed) => onEmbedSelect(embed.embedId, undefined, undefined, false, embed)} />

      {#each unlistedRecentEmbeds as embed (embed.embedId)}
        <div class="chat-result-wrapper">
          <button class="suggestion-card embed-result-card" data-testid="recent-embed-search-result" data-embed-id={embed.embedId} data-app-id={embed.appId || ''} style:background={getAppGradientBackground(embed.appId)} onclick={() => onEmbedSelect(embed.embedId, undefined, embed.chatId)}>
            <span class="card-icon"><Icon name={embed.appId || 'search'} type={embed.appId ? 'app' : 'skill'} size="24px" noAnimation noMargin /></span>
            <span class="card-text">{embed.title}{#if embed.subtitle}<br /><small>{embed.subtitle}</small>{/if}</span>
          </button>
        </div>
      {/each}

      {#if (savedEmbedResults.length > 0 || unlistedRecentEmbeds.length > 0 || projectEmbedResults.length > 0) && (fileSearchResults.length > 0 || chatSearchResults.length > 0)}
        <div class="chat-results-divider"></div>
      {/if}

      {#each fileSearchResults as fileResult (fileResult.embedId)}
        <div class="chat-result-wrapper">
          <button
            class="suggestion-card file-result-card"
            data-testid="file-search-result"
            onclick={() => onFileSelect(fileResult)}
          >
            <span class="card-icon">
              <Icon name={fileResult.iconName} type="skill" size="24px" noAnimation noMargin />
            </span>
            <span class="card-text">{fileResult.title}</span>
          </button>
          <span class="card-date">{fileResult.subtitle}</span>
        </div>
      {/each}

      {#if fileSearchResults.length > 0 && chatSearchResults.length > 0}
        <div class="chat-results-divider"></div>
      {/if}

      {#each chatSearchResults as chatResult (chatResult.chatId)}
        {@const IconComponent = getLucideIcon(chatResult.iconName)}
        <div class="chat-result-wrapper">
          <button
            class="suggestion-card chat-result-card"
            data-testid="chat-search-result"
            style="background: linear-gradient(135deg, {chatResult.gradientStart}, {chatResult.gradientEnd});"
            onclick={() => onChatNavigate(chatResult.chatId)}
          >
            <span class="card-icon chat-result-icon">
              <IconComponent size={24} color="white" />
            </span>
            <span class="card-text">{chatResult.title}</span>
          </button>
          {#if chatResult.dateLabel}
            <span class="card-date">{chatResult.dateLabel}</span>
          {/if}
        </div>
      {/each}
    </div>
  </div>
{/if}

<style>
  .chat-search-wrapper {
    container: composer-search / inline-size;
    --search-fade-width: clamp(16px, 4%, 28px);
    animation: fadeIn 200ms ease-out;
    animation-delay: 200ms;
    animation-fill-mode: backwards;
    transition: opacity 200ms ease;
    opacity: 1;
    width: 100%;
    -webkit-mask-image: linear-gradient(to right, transparent, black var(--search-fade-width), black calc(100% - var(--search-fade-width)), transparent);
    mask-image: linear-gradient(to right, transparent, black var(--search-fade-width), black calc(100% - var(--search-fade-width)), transparent);
  }

  /* The active focus pill extends 36px above the message field. */
  .chat-search-wrapper.focus-clearance {
    margin-bottom: 36px;
  }

  .chat-search-header {
    color: var(--color-grey-60);
    font-size: var(--font-size-p);
    padding: 0 0 0 calc(50% - 150px);
    letter-spacing: 0.5px;
    opacity: 0.9;
    margin-bottom: var(--spacing-3);
    width: 100%;
    box-sizing: border-box;
  }

  @keyframes fadeIn {
    from { opacity: 0; }
    to { opacity: 1; }
  }

  .chat-search-scroll {
    display: flex;
    flex-direction: row;
    align-items: center;
    gap: var(--spacing-6);
    overflow-x: auto;
    overflow-y: hidden;
    -webkit-overflow-scrolling: touch;
    scroll-behavior: smooth;
    scrollbar-width: none;
    -ms-overflow-style: none;
    padding: 4px 48px 14px calc(50% - 150px);
    margin-bottom: -4px;
    box-sizing: border-box;
    width: 100%;
    max-width: 100%;
  }

  .chat-search-scroll::-webkit-scrollbar {
    display: none;
  }

  .suggestion-card {
    display: flex;
    flex-direction: row;
    align-items: center;
    gap: var(--spacing-5);
    width: 300px;
    min-width: 300px;
    min-height: 56px;
    height: auto;
    padding: var(--spacing-6) var(--spacing-8);
    border: none;
    border-radius: 15px;
    cursor: pointer;
    flex-shrink: 0;
    box-shadow: 0px 4px 8px rgba(0, 0, 0, 0.3);
    transition: transform var(--duration-fast) var(--easing-default), box-shadow var(--duration-fast) var(--easing-default);
  }

  .suggestion-card:hover {
    transform: translateY(-1px);
    box-shadow: 0px 6px 8px 0px rgba(0, 0, 0, 0.3);
  }

  .suggestion-card:active {
    transform: scale(0.97);
    box-shadow: 0px 2px 4px 0px rgba(0, 0, 0, 0.2);
  }

  .card-icon {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 27px;
    height: 27px;
  }

  .chat-result-icon {
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .file-result-card {
    background: var(--color-app-files, linear-gradient(135deg, #4867cd, #a0beff));
  }

  .chat-results-divider {
    width: 1px;
    min-width: 1px;
    height: 40px;
    background: var(--color-grey-30);
    opacity: 0.4;
    flex-shrink: 0;
    border-radius: 1px;
    align-self: center;
  }

  .card-text {
    color: var(--color-font-button);
    font-size: var(--font-size-small);
    font-weight: 700;
    line-height: 1.3;
    text-align: left;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    overflow: hidden;
    min-width: 0;
  }

  .chat-result-wrapper {
    width: 300px;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--spacing-2);
    flex-shrink: 0;
  }

  .card-date {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--color-grey-50);
    font-size: var(--font-size-tiny);
    font-weight: 400;
    line-height: 1.2;
    white-space: nowrap;
    text-align: center;
    opacity: 0.8;
  }

  @container composer-search (max-width: 730px) {
    .chat-search-header {
      padding: 0 0 0 calc(50% - 105px);
      font-size: var(--font-size-small);
    }

    .chat-search-scroll {
      gap: var(--spacing-5);
      padding: 4px 15px 8px calc(50% - 105px);
    }

    .suggestion-card {
      width: 210px;
      min-width: 210px;
      padding: var(--spacing-5) var(--spacing-6);
      gap: var(--spacing-4);
    }

    .chat-result-wrapper { width: 210px; }

    .card-text {
      font-size: var(--font-size-xs);
    }
  }
</style>
