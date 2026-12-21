<script lang="ts">
    import { vibrateDevice } from '../services/eventSounds';
    import { onMount, onDestroy, tick } from 'svelte';
    import { Editor } from '@tiptap/core';
    import StarterKit from '@tiptap/starter-kit';
    import { text } from '@repo/ui';
    import { Embed } from '../components/enter_message/extensions/Embed';
    import { MateNode } from '../components/enter_message/extensions/MateNode';
    import { AIModelMentionNode } from '../components/enter_message/extensions/AIModelMentionNode';
    import { GenericMentionNode } from '../components/enter_message/extensions/GenericMentionNode';
    import { BestModelMentionNode } from '../components/enter_message/extensions/BestModelMentionNode';
    import { EmbedInlineNode } from '../components/enter_message/extensions/EmbedInlineNode';
    import { WikiInlineNode } from '../components/enter_message/extensions/WikiInlineNode';
    import { SourceQuoteNode } from '../components/enter_message/extensions/SourceQuoteNode';
    import { EmbedPreviewLargeNode } from '../components/enter_message/extensions/EmbedPreviewLargeNode';
    import { InteractiveQuestionNode } from '../components/enter_message/extensions/InteractiveQuestionNode';
    import { MarkdownExtensions } from '../components/enter_message/extensions/MarkdownExtensions';
    import { isMarkdownContent } from '../components/enter_message/utils/markdownParser';
    import { parse_message } from '../message_parsing/parse_message';
    import { applyIncrementalUpdate } from '../message_parsing/streamingDocDiff';
    import { appendedTextRanges } from '../message_parsing/streamingTextFade';
    import { createEventDispatcher } from 'svelte';
    import { contentCache } from '../utils/contentCache';
    import { locale } from 'svelte-i18n';
    import { Decoration, DecorationSet } from 'prosemirror-view';
    import { Plugin, PluginKey } from '@tiptap/pm/state';
    import { piiVisibilityStore } from '../stores/piiVisibilityStore';
    import { getPIILabel } from '../components/enter_message/services/piiDetectionService';
    import { createPIIDisplayAliases } from '../services/piiDisplayAliases';
    import { personalDataStore } from '../stores/personalDataStore';
    import { get } from 'svelte/store';
    import type { PIIMapping } from '../types/chat';
    import { settingsDeepLink } from '../stores/settingsDeepLinkStore';
    import { panelState } from '../stores/panelStateStore';
    import { getProject } from '../services/projectService';
    import { chatDB } from '../services/db';

    // Bump this when parse/render semantics change so stale in-memory parsed docs
    // (cached by markdown text) are invalidated and re-parsed with new logic.
    const READ_ONLY_PARSE_CACHE_VERSION = 'v8-voice-delivery-cues';

    // Props using Svelte 5 runes mode
    // _embedUpdateTimestamp is used to force re-render when embed data becomes available
    // (bypasses content cache since markdown string is unchanged but embed data is now decryptable)

    let {
        content,
        isStreaming = false,
        _embedUpdateTimestamp = 0,
        selectable = false,
        piiMappings = undefined,
        piiRevealed = false,
        role = undefined,
        chatId = '',
        speechActiveSegment = null,
        speechPlaying = false
    }: {
        content: string | Record<string, unknown> | null;
        isStreaming?: boolean;
        _embedUpdateTimestamp?: number;
        selectable?: boolean;
        piiMappings?: PIIMapping[];
        piiRevealed?: boolean; // Whether PII original values are visible (false = placeholders shown, true = originals shown)
        role?: "user" | "assistant" | "system"; // Message role — passed to parse_message for single-embed large promotion
        chatId?: string;
        speechActiveSegment?: number | null;
        speechPlaying?: boolean;
    } = $props(); // The message content from Tiptap JSON

    let editorElement: HTMLElement;
    let editor: Editor | null = null;
    const projectMentionNames = new Map<string, Promise<string>>();

    function refreshProjectMentionNames() {
        const targetEditor = editor;
        if (!targetEditor || targetEditor.isDestroyed) return;
        const pending = new Set<string>();
        targetEditor.state.doc.descendants((node) => {
            if (node.type.name === 'genericMention' && typeof node.attrs.projectId === 'string') pending.add(node.attrs.projectId);
        });
        for (const projectId of pending) {
            if (!projectMentionNames.has(projectId)) {
                projectMentionNames.set(projectId, (async () => {
                    const chat = chatId ? await chatDB.getChat(chatId) : null;
                    return (await getProject(projectId, { teamId: chat?.team_id })).name;
                })());
            }
            void projectMentionNames.get(projectId)!.then((name) => {
                if (editor !== targetEditor || targetEditor.isDestroyed) return;
                const transaction = targetEditor.state.tr;
                targetEditor.state.doc.descendants((node, position) => {
                    if (node.type.name !== 'genericMention' || node.attrs.projectId !== projectId) return;
                    const suffix = node.attrs.projectPath ? `-${String(node.attrs.projectPath).split('/').filter(Boolean).pop()}` : '';
                    const displayName = `${name}${suffix}`.replace(/\s+/g, '-');
                    if (node.attrs.displayName !== displayName) transaction.setNodeMarkup(position, undefined, { ...node.attrs, displayName });
                });
                if (transaction.docChanged) targetEditor.view.dispatch(transaction);
            }).catch(() => { /* Unavailable Projects keep a stable, non-sensitive fallback. */ });
        }
    }
    const dispatch = createEventDispatcher();

    $effect(() => {
        const activeSegment = speechActiveSegment;
        const playing = speechPlaying;
        void tick().then(() => {
            if (!editor?.view?.dom) return;
            const blocks = Array.from(editor.view.dom.querySelectorAll(':scope > p, :scope > ul, :scope > ol, :scope > blockquote, :scope > pre, :scope > table'));
            blocks.forEach((block, index) => {
                if (!playing || activeSegment === null) {
                    block.removeAttribute('data-assistant-speech-emphasis');
                } else {
                    block.setAttribute('data-assistant-speech-emphasis', index === activeSegment ? 'active' : 'muted');
                }
            });
        });
    });
    
    /**
     * Auto-selects all text content within the message.
     * Useful when 'Select' is chosen from the context menu.
     */
    export function selectAll() {
        if (!editorElement) return;
        
        // Wait for next tick to ensure any state changes are reflected in DOM
        tick().then(() => {
            const range = document.createRange();
            range.selectNodeContents(editorElement);
            const selection = window.getSelection();
            if (selection) {
                selection.removeAllRanges();
                selection.addRange(range);
                logger.debug('Text auto-selected');
            }
        });
    }

    /**
     * Selects the word at the specified coordinates, or the whole message as fallback.
     */
    export function selectAt(x: number, y: number) {
        if (!editor || !editor.view) return;

        tick().then(() => {
            const selection = window.getSelection();
            if (!selection) return;

            // Use TipTap's posAtCoords for better accuracy with its internal DOM structure
            const pos = editor.view.posAtCoords({ left: x, top: y });
            
            if (pos && pos.pos !== undefined) {
                try {
                    // Focus editor first
                    editor.commands.focus();
                    
                    // Get document and resolve position
                    const { doc } = editor.state;
                    const resolvedPos = doc.resolve(pos.pos);
                    
                    // Find word boundaries around the position
                    // We look for the start and end of the word containing the position
                    let start = pos.pos;
                    let end = pos.pos;
                    
                    const textContent = resolvedPos.parent.textContent;
                    
                    // Find start of word
                    while (start > resolvedPos.start() && /\w/.test(textContent[start - resolvedPos.start() - 1])) {
                        start--;
                    }
                    
                    // Find end of word
                    while (end < resolvedPos.end() && /\w/.test(textContent[end - resolvedPos.start()])) {
                        end++;
                    }
                    
                    if (start < end) {
                        // Select the word
                        editor.commands.setTextSelection({ from: start, to: end });
                        logger.debug(`Word selected at point: "${doc.textBetween(start, end)}"`);
                    } else {
                        // Fallback to select all if no word found
                        selectAll();
                    }
                } catch (e) {
                    logger.debug('Failed to expand selection via TipTap, falling back to select all', e);
                    selectAll();
                }
            } else {
                // Coordinate lookup failed, select all
                selectAll();
            }
        });
    }
    
    // Performance optimization: Lazy initialization with Intersection Observer
    // Only create the TipTap editor when the message becomes visible in the viewport
    let isVisible = $state(false);
    let editorCreated = $state(false);
    
    // STREAMING FIX: Track minimum height to prevent container collapse during chunk updates
    // When TipTap's setContent() replaces the document, it momentarily clears the DOM,
    // causing the container height to collapse to 0px before re-expanding.
    // We preserve the previous height as min-height to prevent this visual glitch.
    let preservedMinHeight = $state<number | null>(null);

    const STREAM_CHUNK_FADE_DURATION_MS = 180;
    const streamFadePluginKey = new PluginKey<DecorationSet>('readOnlyStreamChunkFade');
    const streamFadeTimers = new Map<number, ReturnType<typeof setTimeout>>();
    let nextStreamFadeId = 0;

    function fadeTextRanges(ranges: Array<{ from: number; to: number }>) {
        if (!isStreaming || !editor || editor.isDestroyed ||
            window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
        if (ranges.length === 0) return;
        const id = ++nextStreamFadeId;
        editor.view.dispatch(editor.state.tr.setMeta(streamFadePluginKey, { add: ranges, id }));
        const targetEditor = editor;
        streamFadeTimers.set(id, setTimeout(() => {
            streamFadeTimers.delete(id);
            if (!targetEditor.isDestroyed) {
                targetEditor.view.dispatch(targetEditor.state.tr.setMeta(streamFadePluginKey, { removeId: id }));
            }
        }, STREAM_CHUNK_FADE_DURATION_MS));
    }

    function fadeAppendedText(oldDoc: import('@tiptap/pm/model').Node) {
        if (!editor) return;
        fadeTextRanges(appendedTextRanges(oldDoc, editor.state.doc));
    }

    // Logger for debugging
    const logger = {
        debug: (...args: unknown[]) => console.debug('[ReadOnlyMessage]', ...args),
        info: (...args: unknown[]) => console.info('[ReadOnlyMessage]', ...args)
    };

    // Handle embed interactions directly from the editor element
    function _handleEmbedClick(event: CustomEvent) {
        event.stopPropagation();
        const target = event.target as HTMLElement;
        // Look for any embed container with either data attribute.
        // Include [data-type="embed-preview-large"] for embedPreviewLarge NodeViews.
        const embedContainer = target.closest('[data-embed-id], [data-code-embed], .preview-container, [data-type="embed-preview-large"]');
        // A surrounding preview/page can also use `.preview-container`.
        // Only map nodes owned by this TipTap editor; posAtDOM returns -1 for
        // ancestors outside it and ProseMirror throws on doc.nodeAt(-1).
        if (embedContainer && editor?.view.dom.contains(embedContainer)) {
            console.debug('[ReadOnlyMessage] Embed container clicked');
            
            // Get the node from the editor
            const pos = editor?.view.posAtDOM(embedContainer, 0);
            const node = typeof pos === 'number' && pos >= 0 ? editor?.state.doc.nodeAt(pos) : null;
            
            if (node) {
                const elementId = embedContainer.getAttribute('data-embed-id') || 
                                embedContainer.getAttribute('data-code-embed') || 
                                embedContainer.id;
                
                // Get container rect for menu positioning
                const rect = embedContainer.getBoundingClientRect();
                
                dispatch('message-embed-click', {
                    view: editor?.view,
                    node,
                    dom: embedContainer,
                    elementId,
                    rect // Pass the rect for proper menu positioning
                });
            }
        }
    }

    /**
     * Handle right-click (context menu) on embeds
     * Dispatches the same event as handleEmbedClick to show the context menu
     */
    function handleEmbedContextMenu(event: MouseEvent) {
        const target = event.target as HTMLElement;
        // Look for any embed container with either data attribute.
        // Include [data-type="embed-preview-large"] for embedPreviewLarge NodeViews
        // (their inner content may not have data-embed-id during loading).
        const embedContainer = target.closest('[data-embed-id], [data-code-embed], .preview-container, [data-type="embed-preview-large"]');
        if (embedContainer && editor?.view.dom.contains(embedContainer)) {
            // Prevent default browser context menu
            event.preventDefault();
            event.stopPropagation();
            
            logger.debug('[ReadOnlyMessage] Embed container right-clicked');
            
            // Get the node from the editor
            const pos = editor?.view.posAtDOM(embedContainer, 0);
            const node = typeof pos === 'number' && pos >= 0 ? editor?.state.doc.nodeAt(pos) : null;
            
            if (node) {
                const elementId = embedContainer.getAttribute('data-embed-id') || 
                                embedContainer.getAttribute('data-code-embed') || 
                                embedContainer.id;
                
                // Get container rect for menu positioning
                const rect = embedContainer.getBoundingClientRect();
                
                // Dispatch the same event as left-click to show the context menu
                // Pass the actual click coordinates for proper menu positioning
                dispatch('message-embed-click', {
                    view: editor?.view,
                    node,
                    dom: embedContainer,
                    elementId,
                    rect, // Pass the rect for embed info
                    x: event.clientX, // Actual click X coordinate
                    y: event.clientY // Actual click Y coordinate
                });
            }
        }
    }
    
    /**
     * Handle custom embed context menu events emitted by UnifiedEmbedPreview.
     * This is the canonical way for embed previews to request the EmbedContextMenu
     * (works for right-click and long-press, and avoids native browser menus).
     */
    function handleEmbedContextMenuEvent(event: CustomEvent) {
        const target = event.target as HTMLElement;
        const embedContainer = target.closest('[data-embed-id], [data-code-embed], .preview-container');
        if (!embedContainer || !editor?.view.dom.contains(embedContainer)) return;
        
        event.preventDefault?.();
        event.stopPropagation?.();
        
        logger.debug('[ReadOnlyMessage] Received embed-context-menu event');
        
        const pos = editor?.view.posAtDOM(embedContainer, 0);
        const node = typeof pos === 'number' && pos >= 0 ? editor?.state.doc.nodeAt(pos) : null;
        if (!node) return;
        
        const elementId =
            embedContainer.getAttribute('data-embed-id') ||
            embedContainer.getAttribute('data-code-embed') ||
            embedContainer.id;
        
        const rect = embedContainer.getBoundingClientRect();
        const x = event.detail?.x;
        const y = event.detail?.y;
        
        dispatch('message-embed-click', {
            view: editor?.view,
            node,
            dom: embedContainer,
            elementId,
            rect,
            x,
            y
        });
    }

    // Touch event handlers for long-press detection on embeds (mobile support)
    // Constants for touch handling
    const LONG_PRESS_DURATION = 500; // milliseconds
    const TOUCH_MOVE_THRESHOLD = 10; // pixels
    
    let touchTimer: ReturnType<typeof setTimeout> | null = null;
    let touchStartX = 0;
    let touchStartY = 0;
    let touchTarget: HTMLElement | null = null;

    /**
     * Handle touch start for long-press detection on embeds
     * Starts a timer that will show the context menu if the touch is held long enough
     */
    function handleTouchStart(event: TouchEvent) {
        // Only handle single touch
        if (event.touches.length !== 1) {
            clearTouchTimer();
            return;
        }

        const target = event.target as HTMLElement;
        // Check if touch is on an embed container
        const embedContainer = target.closest('[data-embed-id], [data-code-embed], .preview-container');
        if (!embedContainer || !editor?.view.dom.contains(embedContainer)) {
            return; // Not touching an embed, ignore
        }

        const touch = event.touches[0];
        touchStartX = touch.clientX;
        touchStartY = touch.clientY;
        touchTarget = embedContainer as HTMLElement;

        // Start long-press timer
        touchTimer = setTimeout(() => {
            if (touchTarget && editor) {
                logger.debug('[ReadOnlyMessage] Embed container long-pressed');
                
                // Get the node from the editor
                const pos = editor.view.posAtDOM(touchTarget, 0);
                const node = typeof pos === 'number' && pos >= 0 ? editor.state.doc.nodeAt(pos) : null;
                
                if (node) {
                    const elementId = touchTarget.getAttribute('data-embed-id') || 
                                    touchTarget.getAttribute('data-code-embed') || 
                                    touchTarget.id;
                    
                    // Get container rect for menu positioning
                    const rect = touchTarget.getBoundingClientRect();
                    
                    // Dispatch the same event as click to show the context menu
                    // Pass the actual touch coordinates for proper menu positioning
                    dispatch('message-embed-click', {
                        view: editor.view,
                        node,
                        dom: touchTarget,
                        elementId,
                        rect, // Pass the rect for embed info
                        x: touchStartX, // Actual touch X coordinate
                        y: touchStartY // Actual touch Y coordinate
                    });
                    
                    // Vibrate to provide haptic feedback (if supported)
                    vibrateDevice(50);
                }
            }
        }, LONG_PRESS_DURATION);
    }

    /**
     * Handle touch move - cancel long-press if finger moves too much
     */
    function handleTouchMove(event: TouchEvent) {
        if (!touchTimer || event.touches.length !== 1) {
            return;
        }

        const touch = event.touches[0];
        const deltaX = Math.abs(touch.clientX - touchStartX);
        const deltaY = Math.abs(touch.clientY - touchStartY);

        // If finger moved too much, cancel the long-press
        if (deltaX > TOUCH_MOVE_THRESHOLD || deltaY > TOUCH_MOVE_THRESHOLD) {
            clearTouchTimer();
        }
    }

    /**
     * Handle touch end - cancel long-press timer
     */
    function handleTouchEnd(_event: TouchEvent) {
        clearTouchTimer();
    }

    /**
     * Handle clicks on mention spans in read-only messages.
     * Detects which mention type was clicked and deep-links to the corresponding
     * settings entry (AI model, mate, skill, focus mode, or settings/memory category).
     *
     * Mention span data attributes:
     * - ai-model-mention: data-model-id="<modelId>"
     * - mate-mention: data-id="<mateCategory>"
     * - generic-mention: data-mention-type, data-mention-syntax="@skill:appId:id" etc.
     */
    function handlePIIInteraction(event: MouseEvent | KeyboardEvent): boolean {
        const target = event.target instanceof Element ? event.target : null;
        if (!chatId || !target?.closest('[data-pii-type][role="button"]')) return false;
        if (event instanceof KeyboardEvent && event.key !== 'Enter' && event.key !== ' ') return false;
        event.preventDefault();
        event.stopPropagation();
        piiVisibilityStore.toggle(chatId);
        return true;
    }

    function handleMentionClick(event: MouseEvent) {
        if (handlePIIInteraction(event)) return;
        const target = event.target as HTMLElement;

        // Climb up to find the mention span (click may land on child node)
        const mentionEl = target.closest('.best-model-mention, .ai-model-mention, .mate-mention, .generic-mention') as HTMLElement | null;
        if (!mentionEl) return;

        event.preventDefault();
        event.stopPropagation();

        let deepLinkPath: string | null = null;

        // --- Best-model alias mention (e.g., @Best, @Fast) ---
        if (mentionEl.classList.contains('best-model-mention')) {
            // Deep link to the resolved model's settings page
            // The category attribute tells us which alias (best/fast)
            const category = mentionEl.getAttribute('data-category');
            if (category) {
                // Map alias to resolved model ID for deep link
                const aliasModelMap: Record<string, string> = {
                    'best': 'claude-fable-5',
                    'fast': 'mercury-3',
                };
                const resolvedModelId = aliasModelMap[category];
                if (resolvedModelId) {
                    deepLinkPath = `ai/model/${resolvedModelId}`;
                }
            }
        }
        // --- AI model mention ---
        else if (mentionEl.classList.contains('ai-model-mention')) {
            const modelId = mentionEl.getAttribute('data-model-id');
            if (modelId) {
                deepLinkPath = `ai/model/${modelId}`;
            }
        }
        // --- Mate mention ---
        // data-name holds the mate category ID (e.g., "software_development")
        // data-id holds a UUID (instance identifier, not the category)
        else if (mentionEl.classList.contains('mate-mention')) {
            const mateName = mentionEl.getAttribute('data-name');
            if (mateName) {
                deepLinkPath = mateName === 'openmates' ? 'mates' : `mates/${mateName}`;
            }
        }
        // --- Generic mention (skill / focus_mode / settings_memory / settings_memory_entry) ---
        else if (mentionEl.classList.contains('generic-mention')) {
            const mentionType = mentionEl.getAttribute('data-mention-type');
            const mentionSyntax = mentionEl.getAttribute('data-mention-syntax') || '';

            // mentionSyntax formats:
            //   skill:            @skill:appId:skillId
            //   focus_mode:       @focus:appId:focusModeId
            //   settings_memory:  @memory:appId:categoryId:type
            //   entry:            same as settings_memory (links to category page)
            const parts = mentionSyntax.replace(/^@/, '').split(':');

            if (mentionType === 'project' || mentionType === 'project_folder' || mentionType === 'project_file') {
                const projectId = mentionEl.getAttribute('data-project-id');
                if (projectId) window.location.hash = `project-id=${encodeURIComponent(projectId)}`;
                return;
            } else if (mentionType === 'skill' && parts.length >= 3) {
                // parts[0]="skill", parts[1]=appId, parts[2]=skillId
                deepLinkPath = `apps/${parts[1]}/skill/${parts[2]}`;
            } else if (mentionType === 'focus_mode' && parts.length >= 3) {
                // parts[0]="focus", parts[1]=appId, parts[2]=focusModeId
                deepLinkPath = `apps/${parts[1]}/focus/${parts[2]}`;
            } else if ((mentionType === 'settings_memory' || mentionType === 'settings_memory_entry') && parts.length >= 3) {
                // parts[0]="memory", parts[1]=appId, parts[2]=categoryId, parts[3]=entry id (entry mentions)
                deepLinkPath = mentionType === 'settings_memory_entry' && parts[3]
                    ? `memories/${encodeURIComponent(parts[3].replace(/^account-memory-/, ''))}`
                    : 'settings_memories';
            }
        }

        if (deepLinkPath) {
            logger.debug('[ReadOnlyMessage] Mention clicked, deep linking to:', deepLinkPath);
            settingsDeepLink.set(deepLinkPath);
            panelState.openSettings();
        }
    }

    /**
     * Clear the touch timer
     */
    function clearTouchTimer() {
        if (touchTimer) {
            clearTimeout(touchTimer);
            touchTimer = null;
        }
        touchTarget = null;
    }

    function processContent(inputContent: string | Record<string, unknown> | null) {
        if (!inputContent) return null;
        
        try {
            // Check if the content is a plain string (markdown text)
            if (typeof inputContent === 'string') {
                logger.debug('Processing markdown text content:', inputContent.substring(0, 100) + '...');
                
                // Handle special translation keys
                if (inputContent === 'chat.an_error_occured') {
                    const translatedText = $text('chat.an_error_occured');
                    return parse_message(translatedText, 'read', { unifiedParsingEnabled: true, role, chatId });
                }

                // Performance optimization: Check cache before parsing
                // Include locale in cache key to invalidate cache on language change
                // CRITICAL: When _embedUpdateTimestamp is set, bypass cache to force re-render
                // This handles the case where embed data becomes available after initial render
                // (the markdown is unchanged but embeds can now be decrypted and rendered)
                const currentLocale = $locale || 'en';
                const cacheKey = `${READ_ONLY_PARSE_CACHE_VERSION}:${currentLocale}:${role || 'unknown'}:${chatId}:${inputContent}`;
                
                // Bypass cache if embed update is pending - forces fresh parsing and re-rendering
                // This is necessary because embed NodeViews need to call resolveEmbed() again
                // to get the newly available embed data
                const bypassCache = _embedUpdateTimestamp && _embedUpdateTimestamp > 0;
                
                if (!bypassCache) {
                    const cached = contentCache.get(cacheKey);
                    if (cached) {
                        logger.debug('Using cached content for markdown parsing');
                        return cached;
                    }
                } else {
                    logger.debug('Bypassing cache due to embed update timestamp:', _embedUpdateTimestamp);
                }

                // Parse markdown text to TipTap JSON with unified parsing (includes embed parsing)
                const parsed = parse_message(inputContent, 'read', { unifiedParsingEnabled: true, role, chatId });
                
                // Only cache if not bypassing (avoid polluting cache with stale embed state)
                if (!bypassCache) {
                    contentCache.set(cacheKey, parsed);
                }
                return parsed;
            }
            
            // Check if it's already TipTap JSON but contains markdown-like text
            if (inputContent && typeof inputContent === 'object' && inputContent.type === 'doc') {
                // Deep copy to avoid modifying the original prop
                const newContent = JSON.parse(JSON.stringify(inputContent));
                
                // Only a legacy document containing one raw markdown text node
                // needs reparsing. ChatHistory supplies fully parsed documents
                // whose later paragraphs and embed nodes must remain intact.
                const firstParagraph = newContent?.content?.[0];
                if (newContent.content?.length === 1 &&
                    firstParagraph?.type === 'paragraph' &&
                    firstParagraph.content?.length === 1 &&
                    firstParagraph.content[0]?.type === 'text' &&
                    !firstParagraph.content[0]?.marks?.length) {
                    const textContent = firstParagraph.content[0].text;
                    
                    if (textContent === 'chat.an_error_occured') {
                        // Replace the key with the translated text
                        firstParagraph.content[0].text = $text('chat.an_error_occured');
                    } else if (isMarkdownContent(textContent)) {
                        // If the text content looks like markdown, parse it with unified parsing
                        logger.debug('Converting TipTap JSON with markdown text to proper markdown structure');
                        return parse_message(textContent, 'read', { unifiedParsingEnabled: true, role, chatId });
                    }
                }
                
                // CRITICAL: When locale changes, TipTap JSON content might have old translations embedded
                // We can't re-translate it here because we don't have the original translation keys
                // Instead, we rely on ChatHistory to re-process messages from original_message when locale changes
                // Content is already processed by ChatHistory, don't double-process
                // NOTE: For locale changes, ChatHistory should provide new content with updated translations
                return newContent;
            }
            
            // If it's some other format, try to convert it to string and parse as markdown
            const stringContent = String(inputContent);
            if (isMarkdownContent(stringContent)) {
                logger.debug('Converting unknown content type to markdown');
                return parse_message(stringContent, 'read', { unifiedParsingEnabled: true, role, chatId });
            }
            
            // Fallback: return content as-is (should already be processed)
            return inputContent;
            
        } catch (e) {
            logger.debug("Error processing content, attempting markdown fallback", e);
            
            // Final fallback: try to parse as markdown text
            try {
                const stringContent = typeof inputContent === 'string' ? inputContent : String(inputContent);
                return parse_message(stringContent, 'read', { unifiedParsingEnabled: true, role, chatId });
            } catch (markdownError) {
                logger.debug("Markdown parsing also failed, returning simple paragraph", markdownError);
                
                // Ultimate fallback: return as simple text paragraph
                const fallbackText = typeof inputContent === 'string' ? inputContent : 'Error loading content';
                return {
                    type: 'doc',
                    content: [
                        {
                            type: 'paragraph',
                            content: [{ type: 'text', text: fallbackText }]
                        }
                    ]
                };
            }
        }
    }

    /**
     * Create the TipTap editor instance
     * Performance optimization: This is called lazily when the message becomes visible
     */
    function createEditor() {
        if (editorCreated || !editorElement) return;

        const processedContent = processContent(content);
        logger.debug('Creating Tiptap editor for visible message');
        
        // Check for duplicates in MarkdownExtensions
        const markdownExtNames = MarkdownExtensions.map(e => e.name);
        const duplicatesInMarkdown = markdownExtNames.filter((name, index) => markdownExtNames.indexOf(name) !== index);
        if (duplicatesInMarkdown.length > 0) {
            logger.debug('⚠️  DUPLICATES FOUND IN MarkdownExtensions:', duplicatesInMarkdown);
        }
        
        // Create extensions array
        // Important: StarterKit is a composite extension that includes many sub-extensions
        // We must disable any StarterKit extensions that we're providing custom versions of
        // NOTE: StarterKit does NOT include link, underline, highlight, or table by default
        // Those are provided through MarkdownExtensions
        const extensionsBeforeDedup = [
            StarterKit.configure({
                hardBreak: {
                    keepMarks: true,
                    HTMLAttributes: {}
                },
                // Disable extensions we provide through MarkdownExtensions to avoid duplicates
                // NOTE: StarterKit v3.4+ now includes link and underline by default
                strike: false, // Using MarkdownStrike instead
                link: false,   // Using MarkdownLink instead (with custom renderHTML for internal links)
                underline: false, // Using MarkdownUnderline instead
            }),
            Embed.configure({ chatId }),
            MateNode,
            AIModelMentionNode, // For @ai-model:id mentions (displays as @Claude-4.5-Opus)
            BestModelMentionNode, // For @best-model:best, @best-model:fast alias mentions
            GenericMentionNode, // For @skill:, @focus:, @memory: mentions
            EmbedInlineNode.configure({ chatId }), // For inline [text](embed:ref) links produced by the LLM
            WikiInlineNode, // For Wikipedia topic inline links from post-processing
            SourceQuoteNode, // For > [quoted text](embed:ref) verified source quotes
            EmbedPreviewLargeNode.configure({ chatId }), // For [!](embed:ref) and [](embed:ref) — responsive preview card (carousel-capable)
            InteractiveQuestionNode.configure({ chatId }), // For interactive questions embedded in LLM output
            ...MarkdownExtensions, // Spread the array of markdown extensions
        ];
        
        // Comprehensive deduplication: Remove any extension with a duplicate name
        // Keep only the FIRST occurrence of each extension name
        const seenNames = new Set<string>();
        const extensions = extensionsBeforeDedup.filter((ext, index) => {
            const name = ext.name;
            if (seenNames.has(name)) {
                logger.debug(`⚠️  Removing duplicate extension at index ${index}: "${name}"`);
                return false; // Filter out duplicate
            }
            seenNames.add(name);
            return true; // Keep first occurrence
        });
    
        try {
            editor = new Editor({
                element: editorElement,
                extensions: extensions,
                content: processedContent,
                editable: false, // Make it read-only
                injectCSS: false, // Don't inject default styles
                onCreate: ({ editor: createdEditor }) => {
                    // The immediate pass below masks source tokens before paint.
                    // Once mounted, measure the real inherited typography again.
                    void tick().then(() => {
                        if (editor !== createdEditor || createdEditor.isDestroyed || !createdEditor.view.dom.isConnected) return;
                        applyPIIDecorations(createdEditor);
                    });
                },
            });
        } catch (error) {
            // If TipTap editor creation fails (e.g., an embed NodeView throws),
            // render the raw text as a fallback so the message is still visible.
            // This prevents a single broken embed from taking down the entire message.
            console.error('[ReadOnlyMessage] TipTap editor creation failed, rendering text fallback:', error);
            if (editorElement) {
                const fallbackText = typeof processedContent === 'string'
                    ? processedContent
                    : (processedContent as Record<string, unknown>)?.text || content || '';
                const fallbackDiv = document.createElement('div');
                fallbackDiv.className = 'editor-fallback';
                fallbackDiv.textContent = String(fallbackText);
                editorElement.appendChild(fallbackDiv);
            }
            editorCreated = true;
            return;
        }

        editor.registerPlugin(new Plugin({
            key: streamFadePluginKey,
            state: {
                init: () => DecorationSet.empty,
                apply(transaction, previous) {
                    let decorations = previous.map(transaction.mapping, transaction.doc);
                    const update = transaction.getMeta(streamFadePluginKey) as
                        | { add?: Array<{ from: number; to: number }>; id?: number; removeId?: number }
                        | undefined;
                    if (update?.removeId !== undefined) {
                        decorations = decorations.remove(decorations.find(undefined, undefined,
                            spec => spec.id === update.removeId));
                    }
                    if (update?.add && update.id !== undefined) {
                        decorations = decorations.add(transaction.doc, update.add.map(range =>
                            Decoration.inline(range.from, range.to, {
                                class: 'stream-fade-chunk',
                                'data-stream-fade-chunk': String(update.id)
                            }, { id: update.id })));
                    }
                    return decorations;
                }
            },
            props: {
                decorations: state => streamFadePluginKey.getState(state) ?? DecorationSet.empty
            }
        }));
        if (isStreaming) {
            const initialRanges: Array<{ from: number; to: number }> = [];
            editor.state.doc.descendants((node, position) => {
                if (node.isText && node.nodeSize > 0) {
                    initialRanges.push({ from: position, to: position + node.nodeSize });
                }
            });
            fadeTextRanges(initialRanges);
        }
        
        // Listen for right-clicks on the editor (for embed context menu)
        // Left clicks are handled by UnifiedEmbedPreview components directly
        editor.view.dom.addEventListener('contextmenu', handleEmbedContextMenu as EventListener);
        editor.view.dom.addEventListener('embed-context-menu', handleEmbedContextMenuEvent as EventListener);
        editor.view.dom.addEventListener('touchstart', handleTouchStart as EventListener);
        editor.view.dom.addEventListener('touchmove', handleTouchMove as EventListener);
        editor.view.dom.addEventListener('touchend', handleTouchEnd as EventListener);
        editor.view.dom.addEventListener('touchcancel', handleTouchEnd as EventListener);
        // Handle clicks on mention spans for settings deep-linking
        editor.view.dom.addEventListener('click', handleMentionClick as EventListener);
        editor.view.dom.addEventListener('keydown', handlePIIInteraction as EventListener);
        editorCreated = true;
        refreshProjectMentionNames();
        
        // Apply PII highlighting decorations after editor is created
        applyPIIDecorations(editor);

        // Signal to parent (ChatMessage) that content is now in the DOM.
        // ChatMessage listens for this event to re-trigger search text highlighting.
        // The IntersectionObserver lazy-init means the editor may be created AFTER
        // ChatMessage's $effect already fired and found no text nodes to highlight.
        if (editorElement) {
            editorElement.dispatchEvent(new CustomEvent('contentready', { bubbles: true }));
        }
    }
    
    /**
     * Find PII original values directly in the ProseMirror document and return
     * their correct document positions. This avoids the position mismatch that
     * occurs when using flat-text indices (from editor.getText()) because
     * ProseMirror positions include structural offsets for block boundaries
     * (each paragraph open/close adds to the position count).
     *
     * Walks every text node in the document and searches for each PII original
     * value within that node's text content, yielding exact ProseMirror positions.
     */
    function findPIIPositionsInDoc(doc: import('prosemirror-model').Node, mappings: PIIMapping[]): Array<{
        from: number;
        to: number;
        type: string;
        label: string;
    }> {
        const results: Array<{ from: number; to: number; type: string; label: string }> = [];
        // Build lookup entries that search for BOTH originals and placeholders.
        // The text might contain either depending on the current visibility state.
        const piiLookup: Array<{ searchText: string; type: string; label: string }> = [];
        for (const m of mappings) {
            const type = m.type || 'UNKNOWN';
            const label = getPIILabel(type);
            if (m.original) {
                piiLookup.push({ searchText: m.original, type, label });
            }
            if (m.placeholder) {
                piiLookup.push({ searchText: m.placeholder, type, label });
            }
        }
        
        doc.descendants((node, pos) => {
            if (!node.isText || !node.text) return;
            const nodeText = node.text;
            // For each PII mapping, search for all occurrences within this text node
            for (const pii of piiLookup) {
                let searchFrom = 0;
                while (searchFrom < nodeText.length) {
                    const idx = nodeText.indexOf(pii.searchText, searchFrom);
                    if (idx === -1) break;
                    // ProseMirror position: pos is the absolute position of the text node start
                    const from = pos + idx;
                    const to = from + pii.searchText.length;
                    results.push({ from, to, type: pii.type, label: pii.label });
                    searchFrom = idx + pii.searchText.length;
                }
            }
        });
        
        // Sort by position and deduplicate overlapping ranges
        results.sort((a, b) => a.from - b.from);
        // Remove overlapping results (keep the first one found)
        const deduped: typeof results = [];
        let lastEnd = -1;
        for (const r of results) {
            if (r.from >= lastEnd) {
                deduped.push(r);
                lastEnd = r.to;
            }
        }
        return deduped;
    }

    /**
     * Apply ProseMirror decorations to highlight restored PII values in read-only messages.
     * 
     * Searches the ProseMirror document directly (not flat text) to find correct
     * positions for PII values. Also strips link marks from PII ranges so that
     * emails don't render as clickable <a> tags.
     *
     * Two modes:
     * - piiRevealed=true: Shows original values with orange bold text
     * - piiRevealed=false (default): Replaces originals with placeholders, shown in green bold text
     */
    function applyPIIDecorations(editorInstance: Editor) {
        if (!piiMappings || piiMappings.length === 0 || !editorInstance || editorInstance.isDestroyed) return;
        
        try {
            const { state, view } = editorInstance;
            const { doc } = state;
            
            // Find PII positions by walking the ProseMirror document directly.
            // This gives correct positions that account for block-level structural offsets.
            const piiPositions = findPIIPositionsInDoc(doc, piiMappings);
            
            if (piiPositions.length === 0) return;
            
            // Step 1: Remove link marks from PII ranges so emails/URLs don't
            // render as clickable <a> tags. PII values should be plain highlighted text.
            const linkMarkType = state.schema.marks.link;
            if (linkMarkType) {
                let tr = state.tr;
                let hasLinkRemovals = false;
                for (const pos of piiPositions) {
                    let hasLink = false;
                    doc.nodesBetween(pos.from, pos.to, (node) => {
                        if (node.isText && linkMarkType.isInSet(node.marks)) {
                            hasLink = true;
                        }
                    });
                    if (hasLink) {
                        tr = tr.removeMark(pos.from, pos.to, linkMarkType);
                        hasLinkRemovals = true;
                    }
                }
                if (hasLinkRemovals) {
                    view.dispatch(tr);
                }
            }
            
            // Step 2: In HIDDEN mode, replace the actual text with placeholders.
            // In REVEALED mode, restore originals (in case we previously replaced them).
            // This is done via ProseMirror transactions so the DOM updates naturally.
            const afterLinkState = editorInstance.state;
            const afterLinkDoc = afterLinkState.doc;
            const afterLinkPositions = findPIIPositionsInDoc(afterLinkDoc, piiMappings);
            
            // Build lookup maps for both directions
            const originalToPlaceholder = new Map<string, string>();
            const placeholderToOriginal = new Map<string, string>();
            for (const m of piiMappings) {
                originalToPlaceholder.set(m.original, m.placeholder);
                placeholderToOriginal.set(m.placeholder, m.original);
            }
            
            // Replace text content: swap originals↔placeholders depending on mode
            let replaceTr = afterLinkState.tr;
            let hasReplacements = false;
            // Process positions in reverse order to avoid offset shifts
            for (let i = afterLinkPositions.length - 1; i >= 0; i--) {
                const pos = afterLinkPositions[i];
                // Extract the current text in this range
                let currentText = '';
                afterLinkDoc.nodesBetween(pos.from, pos.to, (node, nodePos) => {
                    if (node.isText && node.text) {
                        const start = Math.max(0, pos.from - nodePos);
                        const end = Math.min(node.text.length, pos.to - nodePos);
                        currentText += node.text.slice(start, end);
                    }
                });
                
                let targetText: string | null = null;
                if (!piiRevealed && originalToPlaceholder.has(currentText)) {
                    // Hidden mode: replace original with placeholder
                    targetText = originalToPlaceholder.get(currentText)!;
                } else if (piiRevealed && placeholderToOriginal.has(currentText)) {
                    // Revealed mode: replace placeholder with original
                    targetText = placeholderToOriginal.get(currentText)!;
                }
                
                if (targetText && targetText !== currentText) {
                    const textNode = afterLinkState.schema.text(targetText);
                    replaceTr = replaceTr.replaceWith(pos.from, pos.to, textNode);
                    hasReplacements = true;
                }
            }
            if (hasReplacements) {
                view.dispatch(replaceTr);
            }
            
            // Step 3: Apply PII highlight decorations on the (potentially updated) doc.
            const updatedState = editorInstance.state;
            const updatedDoc = updatedState.doc;
            
            // Re-find positions in updated doc after text replacements
            const updatedPositions = findPIIPositionsInDoc(updatedDoc, piiMappings);
            
            const cssClass = piiRevealed ? 'pii-restored pii-revealed' : 'pii-restored pii-hidden';
            const titleSuffix = piiRevealed ? '(sensitive data)' : '(hidden for privacy)';
            // Derive labels from immutable source, never from an already decorated
            // document. Canonical tokens stay in the doc/selection/copy/send paths.
            const displayAliases = createPIIDisplayAliases(
                content,
                piiMappings,
                get(personalDataStore).map(entry => entry.replaceWith),
            );
            
            const decorations = updatedPositions.map(pos => {
                const canonicalText = updatedDoc.textBetween(pos.from, pos.to, '', '');
                const displayLabel = !piiRevealed ? displayAliases.get(canonicalText) : undefined;
                let fontSize = '';
                let letterSpacing = '';
                if (displayLabel) {
                    // Prefer the text-side DOM at mark boundaries, so a token
                    // starting inside inline code inherits code typography.
                    const dom = view.domAtPos(pos.from, 1).node;
                    let element = dom.nodeType === Node.ELEMENT_NODE ? dom as HTMLElement : dom.parentElement;
                    // On a repeated decoration pass the token already has zero
                    // font size; measure its surrounding text to keep heading,
                    // code and body labels at the exact inherited size.
                    element = element?.closest('[data-pii-display-label]')?.parentElement ?? element;
                    if (element) {
                        const inheritedStyle = getComputedStyle(element);
                        fontSize = inheritedStyle.fontSize;
                        letterSpacing = inheritedStyle.letterSpacing;
                    }
                }
                const actionLabel = $text(piiRevealed ? 'chat.pii_hide' : 'chat.pii_show');
                return Decoration.inline(pos.from, pos.to, {
                    class: `${cssClass}${displayLabel ? ' pii-compact-placeholder' : ''}`,
                    'data-pii-type': pos.type,
                    ...(displayLabel ? {
                        'data-testid': 'pii-placeholder-label',
                        'data-pii-display-label': displayLabel,
                        'aria-label': `${displayLabel} ${actionLabel}`,
                        ...(fontSize ? { style: `--pii-display-font-size: ${fontSize}; --pii-display-letter-spacing: ${letterSpacing}` } : {}),
                    } : {}),
                    ...(chatId ? { role: 'button', tabindex: '0', 'aria-label': displayLabel ? `${displayLabel} ${actionLabel}` : actionLabel } : {}),
                    title: `${pos.label} ${titleSuffix}`
                });
            });
            
            const decorationSet = DecorationSet.create(updatedDoc, decorations);
            view.setProps({
                decorations: () => decorationSet,
            });
            // Dispatch a no-op transaction to force ProseMirror to apply the decorations
            view.dispatch(updatedState.tr);
            
            logger.debug(`Applied ${decorations.length} PII decorations (revealed: ${piiRevealed}) to read-only message`);
        } catch (error) {
            console.error('[ReadOnlyMessage] Error applying PII decorations:', error);
        }
    }

    onMount(() => {
        if (!editorElement) return;

        // CRITICAL: Streaming messages must render immediately, not lazily
        // Otherwise content updates won't be visible until the message scrolls into view
        if (isStreaming) {
            isVisible = true;
            createEditor();
            return; // Skip Intersection Observer for streaming messages
        }

        // A message that is already on screen (or within the same 500px margin) when it
        // mounts builds its body now, in the frame that shows the chat: waiting for the
        // observer's first callback showed an opened chat's answer one or more frames after
        // the rest of the chat (TASK-3650).
        const observedElement = editorElement.closest('.chat-message') ?? editorElement;
        const mountedRect = observedElement.getBoundingClientRect();
        const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
        if (mountedRect.height > 0 && mountedRect.bottom >= -500 && mountedRect.top <= viewportHeight + 500) {
            isVisible = true;
            createEditor();
            return;
        }

        // Performance optimization: Use Intersection Observer for lazy initialization
        // Only create the TipTap editor when the message becomes visible
        const observer = new IntersectionObserver(
            (entries) => {
                const entry = entries[0];
                if (entry.isIntersecting && !isVisible) {
                    isVisible = true;
                    // Create editor when message enters viewport
                    createEditor();
                }
            },
            {
                // Start loading well before message becomes visible to prevent
                // content cutoff during fast scrolling. 500px buffer ensures editors
                // are initialized roughly half a mobile screen before entering viewport,
                // eliminating visual glitches while keeping memory usage reasonable
                // (only ~2-3 extra editors pre-initialized at any time).
                rootMargin: '500px',
                threshold: 0.01
            }
        );

        // A visible message may start with a tall Workflow provenance or thinking
        // card that pushes its editor below the scrollport. Observe the message
        // so its body initializes together with that visible leading content;
        // rootMargin alone cannot expand an ancestor's clipped scrollport.
        observer.observe(observedElement);

        // Cleanup observer on component destroy
        return () => {
            observer.disconnect();
        };
    });

    // Track previous locale to detect changes
    let previousLocale = $state($locale || 'en');
    let previousEmbedUpdateTimestamp = $state<number | null>(null);
    
    // Release the streaming height guard after the canonical final document renders.
    $effect(() => {
        if (!isStreaming) {
            // Clear preserved min-height after final content renders
            if (preservedMinHeight !== null) {
                const cleanup = setTimeout(() => {
                    preservedMinHeight = null;
                    if (editorElement) {
                        editorElement.style.minHeight = '';
                    }
                }, 100);
                
                return () => clearTimeout(cleanup);
            }
        }
    });
    
    // Reactive statement to update Tiptap editor when 'content' prop OR locale changes using $effect (Svelte 5 runes mode)
    /**
     * Apply a content update to the editor.
      * Every update after editor creation uses an incremental ProseMirror diff
      * so stable NodeViews survive streaming, completion, and metadata refreshes.
     *
     * @param processedContent - Pre-processed TipTap JSON content
      * @param streamingPresentation - Whether to apply streaming-only height and fade behavior
      */
    function applyContentUpdate(
        processedContent: Record<string, unknown> | null,
        streamingPresentation: boolean
    ) {
        if (!editor || editor.isDestroyed) return;
        const startedAt = typeof performance === 'undefined' ? 0 : performance.now();

        if (streamingPresentation && editorElement) {
            const currentHeight = editorElement.offsetHeight;
            if (currentHeight > 0) {
                editorElement.style.minHeight = `${currentHeight}px`;
                preservedMinHeight = currentHeight;
            }
        }

        const oldDoc = editor.state.doc;
        const result = applyIncrementalUpdate(editor, processedContent);
        if (!result.applied) {
            console.error('[ReadOnlyMessage] Incremental content update rejected; preserving last good document', {
                failureClass: 'streaming_document_convergence_failed',
                reason: JSON.stringify(result.reason ?? null)
            });
            return;
        }
        
        // Re-apply PII decorations after content update
        refreshProjectMentionNames();
        applyPIIDecorations(editor);

        // Decorate only newly inserted text; prior content and embed NodeViews stay stable.
        if (streamingPresentation && result.stepsApplied > 0) fadeAppendedText(oldDoc);
        
        // Update min-height to match actual rendered content
        if (streamingPresentation && editorElement) {
            requestAnimationFrame(() => {
                if (!editorElement) return;
                const newHeight = editorElement.scrollHeight;
                editorElement.style.minHeight = `${newHeight}px`;
                preservedMinHeight = newHeight;
            });
        }

        if (typeof performance !== 'undefined') {
            performance.measure('openmates.streaming.apply', {
                start: startedAt,
                end: performance.now(),
            });
        }
    }

    $effect(() => {
        // Track content even before the lazily initialized editor exists.
        const currentContent = content;
        // Include $locale in the effect to trigger re-processing on language change
        const currentLocale = $locale || 'en';
        const localeChanged = currentLocale !== previousLocale;

        // CRITICAL: Track embed update timestamp to force re-render when embed data arrives
        // This handles the race condition where embeds are initially unreadable (keys not cached)
        // but become decryptable after send_embed_data finishes processing
        const hasEmbedUpdate = previousEmbedUpdateTimestamp !== null &&
            _embedUpdateTimestamp > 0 &&
            _embedUpdateTimestamp !== previousEmbedUpdateTimestamp;
        previousEmbedUpdateTimestamp = _embedUpdateTimestamp;

        
        if (localeChanged) {
            previousLocale = currentLocale;
        }
        
        if (editor && currentContent) {
            // ChatHistory owns stream coalescing; apply each canonical document immediately.
            const newProcessedContent = processContent(currentContent);
            const currentEditorContent = editor.getJSON();
            const contentChanged = JSON.stringify(currentEditorContent) !== JSON.stringify(newProcessedContent);
            
            if (contentChanged || localeChanged || hasEmbedUpdate) {
                if (hasEmbedUpdate) {
                    logger.debug('Forcing re-render due to embed update at:', _embedUpdateTimestamp);
                }

                applyContentUpdate(newProcessedContent, isStreaming);
            }
        } else if (editor && !currentContent) {
            // Handle case where content becomes null/undefined after editor initialization
            editor.commands.clearContent(false);
        }
    });


    // Re-apply PII decorations when piiRevealed changes (user toggled visibility)
    // This allows instant switching between showing placeholders and original values
    // without re-processing the entire message content.
    let previousPiiRevealed = $state<boolean | null>(null);
    let previousConfiguredPIILabels = $state<string | null>(null);
    $effect(() => {
        // Owner settings can arrive after message rendering or update through
        // sync. Recompute display reservations without reloading source content.
        const configuredPIILabels = JSON.stringify($personalDataStore.map(entry => entry.replaceWith));
        if (previousPiiRevealed === null) {
            previousPiiRevealed = piiRevealed;
            previousConfiguredPIILabels = configuredPIILabels;
            return;
        }

        if (piiRevealed !== previousPiiRevealed || configuredPIILabels !== previousConfiguredPIILabels) {
            previousPiiRevealed = piiRevealed;
            previousConfiguredPIILabels = configuredPIILabels;
            if (editor && !editor.isDestroyed) {
                applyPIIDecorations(editor);
            }
        }
    });

    onDestroy(() => {
        if (editor) {
            logger.debug('Component destroying. Cleaning up Tiptap editor.');
            // Remove all event listeners
            editor.view.dom.removeEventListener('contextmenu', handleEmbedContextMenu as EventListener);
            editor.view.dom.removeEventListener('embed-context-menu', handleEmbedContextMenuEvent as EventListener);
            editor.view.dom.removeEventListener('touchstart', handleTouchStart as EventListener);
            editor.view.dom.removeEventListener('touchmove', handleTouchMove as EventListener);
            editor.view.dom.removeEventListener('touchend', handleTouchEnd as EventListener);
            editor.view.dom.removeEventListener('touchcancel', handleTouchEnd as EventListener);
            editor.view.dom.removeEventListener('click', handleMentionClick as EventListener);
            editor.view.dom.removeEventListener('keydown', handlePIIInteraction as EventListener);
            // Clear any pending touch timers
            clearTouchTimer();
            for (const timer of streamFadeTimers.values()) clearTimeout(timer);
            streamFadeTimers.clear();
            editor.destroy();
            editor = null;
        }
    });
</script>

<div class="read-only-message" data-testid="message-content" data-streaming={isStreaming} class:is-streaming={isStreaming} class:is-selectable={selectable}>
    <!-- STREAMING FIX: min-height is applied directly to the DOM via JavaScript (synchronously)
         before TipTap's setContent() clears the content. This prevents the visual collapse/stutter.
         Direct DOM manipulation is necessary because Svelte's reactive style updates are async. -->
    <div bind:this={editorElement} class="editor-content"></div>
</div>

<style>
    .read-only-message {
        width: 100%;
        /* Enable text selection by default */
        user-select: text !important;
        -webkit-user-select: text !important; /* Required for iOS Safari */
        -moz-user-select: text !important;
        -ms-user-select: text !important;
    }

    /* Keep is-selectable class for potentially future explicit overrides */
    .read-only-message.is-selectable {
        user-select: text !important;
        -webkit-user-select: text !important;
        -moz-user-select: text !important;
        -ms-user-select: text !important;
    }
    
    /* STREAMING FIX: Use CSS containment during streaming to prevent layout thrashing.
       contain: style prevents style recalculations from propagating to ancestors,
       while still allowing height changes to flow normally to the parent container.
       
       IMPORTANT: We previously used `contain: layout` which prevented the container from
       reporting its actual size to parent elements. This caused the "text stretching" glitch
       where content grew but the bubble/scroll container didn't resize properly.
       `contain: style` is sufficient to prevent style recalculation cascading without
       blocking height propagation. */
    .read-only-message.is-streaming {
        contain: style;
    }
    
    /* STREAMING FIX: Ensure editor-content transitions smoothly during streaming.
       overflow-anchor: none prevents the browser's automatic scroll anchoring from
       fighting with our manual scroll position management during streaming. */
    .editor-content {
        /* Prevent sudden height collapse by ensuring content always takes space */
        min-height: 1em;
    }

    .editor-content :global([data-assistant-speech-emphasis]) {
        transition: opacity var(--duration-normal) var(--easing-default);
    }

    .editor-content :global([data-assistant-speech-emphasis='muted']) {
        opacity: 0.38;
    }
    
    .read-only-message.is-streaming .editor-content {
        /* Disable browser's automatic scroll anchoring during streaming.
           Without this, the browser tries to "helpfully" adjust scroll position when
           content above the anchor changes height, causing visual jumps. */
        overflow-anchor: none;
    }

    .read-only-message.is-streaming :global(.stream-fade-chunk) {
        animation: stream-chunk-fade 180ms ease-out both;
    }

    @keyframes stream-chunk-fade {
        0% {
            opacity: 0;
        }
        100% {
            opacity: 1;
        }
    }

    @media (prefers-reduced-motion: reduce) {
        .read-only-message.is-streaming :global(.stream-fade-chunk) {
            animation: none;
        }
    }

    /* Style overrides for read-only mode */
    :global(.read-only-message .ProseMirror) {
        cursor: default;
        padding: 0;
        /* Enable text selection by default */
        user-select: text !important;
        -webkit-user-select: text !important; /* Required for iOS Safari */
        -moz-user-select: text !important;
        -ms-user-select: text !important;
    }

    :global(.read-only-message.is-selectable .ProseMirror) {
        /* Keep for consistency */
        user-select: text !important;
        -webkit-user-select: text !important;
        -moz-user-select: text !important;
        -ms-user-select: text !important;
    }

    :global(.read-only-message .ProseMirror p) {
        margin: 0;
        line-height: 1.5;
    }

    /* Hide trailing breaks that cause unwanted spacing in lists */
    :global(.read-only-message .markdown-list-item .markdown-paragraph .ProseMirror-trailingBreak) {
        display: none;
    }

    /* Hide trailing breaks in paragraphs that are followed by nested elements */
    :global(.read-only-message .markdown-paragraph:has(+ .markdown-bullet-list) .ProseMirror-trailingBreak),
    :global(.read-only-message .markdown-paragraph:has(+ .markdown-ordered-list) .ProseMirror-trailingBreak),
    :global(.read-only-message .markdown-paragraph:has(+ .markdown-blockquote) .ProseMirror-trailingBreak),
    :global(.read-only-message .markdown-paragraph:has(+ .markdown-code-block) .ProseMirror-trailingBreak),
    :global(.read-only-message .markdown-paragraph:has(+ .markdown-table) .ProseMirror-trailingBreak) {
        display: none;
    }

    /* Hide ProseMirror separator and trailingBreak after embed previews to reduce spacing */
    /* These are ProseMirror's internal elements used for cursor positioning in the editor,
       but they create unwanted gaps in read-only view. The separator is an <img> element
       that marks the end of a node view, and trailingBreak is a <br> for cursor positioning. */
    :global(.read-only-message .markdown-paragraph .embed-full-width-wrapper ~ .ProseMirror-separator),
    :global(.read-only-message .markdown-paragraph .embed-full-width-wrapper ~ .ProseMirror-trailingBreak),
    :global(.read-only-message .markdown-paragraph:has(.embed-full-width-wrapper) .ProseMirror-separator),
    :global(.read-only-message .markdown-paragraph:has(.embed-full-width-wrapper) .ProseMirror-trailingBreak) {
        display: none;
    }

    :global(code) {
        background-color: black;
        padding: 5px;
        border-radius: 7px; 
    }

    /* Link styling - target actual anchor tags with high specificity.
       External markdown links use the brand primary gradient (blue).
       Per-app-coloured links (embed/wiki inline) are rendered by their own
       Svelte components and set their own colours inline, so they're not
       affected by this rule. Internal deep links keep this gradient too
       but are also decorated with an OpenMates badge further below. */
    :global(.read-only-message .ProseMirror .markdown-link),
    :global(.read-only-message .ProseMirror .markdown-paragraph a),
    :global(.read-only-message .ProseMirror a),
    :global(.read-only-message .markdown-link),
    :global(.read-only-message .markdown-paragraph a),
    :global(.read-only-message a) {
        background: var(--color-primary) !important;
        background-clip: text !important;
        -webkit-background-clip: text !important;
        -webkit-text-fill-color: transparent !important;
        text-decoration: none !important;
        color: transparent !important;
        transition: none !important;
    }

    :global(.read-only-message .ProseMirror .markdown-link:hover),
    :global(.read-only-message .ProseMirror .markdown-paragraph a:hover),
    :global(.read-only-message .ProseMirror a:hover),
    :global(.read-only-message .markdown-link:hover),
    :global(.read-only-message .markdown-paragraph a:hover),
    :global(.read-only-message a:hover) {
        background: var(--color-primary) !important;
        background-clip: text !important;
        -webkit-background-clip: text !important;
        -webkit-text-fill-color: transparent !important;
        text-decoration: underline !important;
        color: transparent !important;
    }

    :global(.read-only-message .ProseMirror .markdown-link:focus),
    :global(.read-only-message .ProseMirror .markdown-paragraph a:focus),
    :global(.read-only-message .ProseMirror a:focus),
    :global(.read-only-message .markdown-link:focus),
    :global(.read-only-message .markdown-paragraph a:focus),
    :global(.read-only-message a:focus) {
        background: var(--color-primary) !important;
        background-clip: text !important;
        -webkit-background-clip: text !important;
        -webkit-text-fill-color: transparent !important;
        outline: 2px solid var(--color-primary) !important;
        outline-offset: 2px !important;
        color: transparent !important;
    }

    /* A Project mention link carries its access chip ("Read", "Read & Write"). The link rule above
       makes text transparent and clips the gradient to the glyphs, so the chip's opaque background
       would hide its own label and leave an empty pill. The chip paints its label itself. */
    :global(.read-only-message a.generic-mention .project-access-chip) {
        -webkit-text-fill-color: var(--color-font-secondary) !important;
        color: var(--color-font-secondary) !important;
    }

    /* Brighter link gradient for dark mode readability */
    :global([data-theme="dark"] .read-only-message .ProseMirror .markdown-link),
    :global([data-theme="dark"] .read-only-message .ProseMirror .markdown-paragraph a),
    :global([data-theme="dark"] .read-only-message .ProseMirror a),
    :global([data-theme="dark"] .read-only-message .markdown-link),
    :global([data-theme="dark"] .read-only-message .markdown-paragraph a),
    :global([data-theme="dark"] .read-only-message a) {
        background: linear-gradient(135deg, #6387ff 9.04%, #7ea4ff 90.06%) !important;
        -webkit-background-clip: text !important;
        background-clip: text !important;
    }

    /* ──────────────────────────────────────────────────────────────
       Internal deep links (hash-based: #settings/..., #chat-id=...).

       TipTap's MarkdownLink.renderHTML (extensions/MarkdownExtensions.ts)
       rewrites the href — e.g. "/#settings/apps/web" becomes
       "#settings/apps/web" — but stamps the anchor with the class
       `markdown-link-internal` and `data-internal="true"`. We target the
       class so the selector survives any future href-normalization.

       A small OpenMates-branded badge is rendered before the link text,
       mirroring the badge pattern used in EmbedInlineLink / WikiInlineLink
       so all three clickable-text types look visually consistent.

       Technique: ::before is the 20px OpenMates-gradient circle; ::after
       is the white OpenMates icon layered on top via negative margin so it
       sits inside the circle. Two pseudo-elements are needed because a
       single masked element can only render the icon shape IN the gradient
       (cut out), not on top of it.
       ────────────────────────────────────────────────────────────── */
    /* Anchor is a positioning context; reserve 23px of inline-start padding
       (20px badge + 3px gap) for the absolutely-positioned pseudo-elements.
       Absolute positioning keeps the badge and icon rock-solid regardless of
       where the text wraps — previous negative-margin approach made the icon
       drift to the right edge of the text when the anchor spanned more than
       one line. */
    :global(.read-only-message .markdown-link-internal) {
        position: relative;
        padding-inline-start: 23px;
        text-decoration: none !important;
    }

    /* Gradient circle, pinned to the inline-start edge of the first line. */
    :global(.read-only-message .markdown-link-internal)::before {
        content: "";
        position: absolute;
        inset-inline-start: 0;
        top: 0.15em;
        width: 20px;
        height: 20px;
        border-radius: 50%;
        background: var(--color-app-openmates);
    }

    /* White OpenMates icon, pinned to the same edge but offset 5px so it
       centers inside the 20px circle (20-10)/2 = 5. Vertical centering
       matches the ::before offset. */
    :global(.read-only-message .markdown-link-internal)::after {
        content: "";
        position: absolute;
        inset-inline-start: 5px;
        top: calc(0.15em + 5px);
        width: 10px;
        height: 10px;
        background-color: white;
        -webkit-mask-image: var(--icon-url-openmates);
        mask-image: var(--icon-url-openmates);
        -webkit-mask-repeat: no-repeat;
        mask-repeat: no-repeat;
        -webkit-mask-position: center;
        mask-position: center;
        -webkit-mask-size: contain;
        mask-size: contain;
        pointer-events: none;
    }

    /* Alternative approach for browsers that don't support :has() */
    :global(.read-only-message .markdown-list-item > .markdown-paragraph:not(:last-child) .ProseMirror-trailingBreak) {
        display: none;
    }

    /* List indentation - target the actual ul/ol elements with markdown classes */
    :global(.read-only-message ul.markdown-bullet-list),
    :global(.read-only-message ol.markdown-ordered-list) {
        padding-inline-start: 20px !important;
        margin: 0 !important;
    }

    /* Custom smaller heading styles for ReadOnlyMessage */
    :global(.read-only-message .markdown-h1) {
        font-size: 1.4em;
        font-weight: 600;
        margin: 1em 0 0.5em 0;
        border-bottom: 1px solid var(--color-border-secondary, #e1e5e9);
        padding-bottom: 0.2em;
    }

    :global(.read-only-message .markdown-h2) {
        font-size: 1.25em;
        font-weight: 600;
        margin: 0.8em 0 0.4em 0;
        border-bottom: 1px solid var(--color-border-secondary, #e1e5e9);
        padding-bottom: 0.15em;
    }

    :global(.read-only-message .markdown-h3) {
        font-size: 1.1em;
        font-weight: 600;
        margin: 0.7em 0 0.3em 0;
    }

    :global(.read-only-message .markdown-h4) {
        font-size: 1em;
        font-weight: 600;
        margin: 0.6em 0 0.3em 0;
    }

    :global(.read-only-message .markdown-h5) {
        font-size: 0.9em;
        font-weight: 600;
        margin: 0.5em 0 0.2em 0;
    }

    :global(.read-only-message .markdown-h6) {
        font-size: 0.85em;
        font-weight: 600;
        margin: 0.5em 0 0.2em 0;
        color: var(--color-font-secondary, #656d76);
    }

    /* First heading should have no top margin */
    :global(.read-only-message .markdown-heading:first-child) {
        margin-top: 0;
    }

    /* Preserve embed styles */
    /* ProseMirror uses pre-wrap for message text. Its whitespace also reaches
       nested Svelte preview markup, creating a line box before the card layout
       and clipping the fixed-height footer. Code blocks set their own pre mode. */
    :global(.read-only-message .unified-embed-preview) {
        white-space: normal;
    }

    :global(.read-only-message .preview-container) {
        pointer-events: all;
        cursor: pointer;
    }

    /* Ensure mate mentions are still clickable */
    :global(.read-only-message .mate-mention) {
        cursor: pointer;
    }

    /* Best-model alias mention styling (@Best, @Fast) - gold/orange gradient */
    :global(.read-only-message .best-model-mention) {
        display: inline;
        background: linear-gradient(
            135deg,
            #f6d365 0%,
            #fda085 100%
        );
        -webkit-background-clip: text;
        -webkit-text-fill-color: transparent;
        background-clip: text;
        font-weight: 600;
        cursor: pointer;
        white-space: nowrap;
    }

    :global(.read-only-message .best-model-mention:hover) {
        opacity: 0.8;
    }

    /* AI Model mention styling - uses AI app gradient for consistent look */
    :global(.read-only-message .ai-model-mention) {
        display: inline;
        background: linear-gradient(
            135deg,
            var(--color-app-ai-start) 0%,
            var(--color-app-ai-end) 100%
        );
        -webkit-background-clip: text;
        -webkit-text-fill-color: transparent;
        background-clip: text;
        font-weight: 500;
        cursor: pointer;
        white-space: nowrap;
    }

    :global(.read-only-message .ai-model-mention:hover) {
        opacity: 0.8;
    }

    /* Mate mention styling - uses mate's custom gradient color via CSS custom properties */
    :global(.read-only-message .mate-mention) {
        display: inline;
        background: linear-gradient(
            135deg,
            var(--mate-color-start, var(--color-app-ai-start)) 0%,
            var(--mate-color-end, var(--color-app-ai-end)) 100%
        );
        -webkit-background-clip: text;
        -webkit-text-fill-color: transparent;
        background-clip: text;
        font-weight: 500;
        cursor: pointer;
        white-space: nowrap;
    }

    :global(.read-only-message .mate-mention:hover) {
        opacity: 0.8;
    }

    /* Generic mention styling (skills, focus modes, settings/memories) */
    :global(.read-only-message .generic-mention) {
        display: inline;
        background: linear-gradient(
            135deg,
            var(--mention-color-start, var(--color-primary-start)) 0%,
            var(--mention-color-end, var(--color-primary-end)) 100%
        );
        -webkit-background-clip: text;
        -webkit-text-fill-color: transparent;
        background-clip: text;
        font-weight: 500;
        cursor: pointer;
        white-space: nowrap;
    }

    :global(.read-only-message .generic-mention:hover) {
        opacity: 0.8;
    }

    /* Skill mentions */
    :global(.read-only-message .generic-mention.mention-skill) {
        /* Uses gradient from inline custom properties */
    }

    /* Focus mode mentions */
    :global(.read-only-message .generic-mention.mention-focus-mode) {
        /* Uses gradient from inline custom properties */
    }

    /* Settings/memory mentions */
    :global(.read-only-message .generic-mention.mention-settings-memory) {
        /* Uses gradient from inline custom properties */
    }

    /* Dark mode support for custom headings */
    @media (prefers-color-scheme: dark) {
        :global(.read-only-message .markdown-h1),
        :global(.read-only-message .markdown-h2) {
            border-bottom-color: var(--color-border-secondary-dark, #30363d);
        }
        
        :global(.read-only-message .markdown-h6) {
            color: var(--color-font-secondary-dark, #8b949e);
        }
    }

    /* Empty paragraph styling for proper spacing */
    :global(.read-only-message .ProseMirror p) {
        min-height: 0.3em;
    }

    /* Remove artificial margins - whitespace should be preserved naturally */

    /* ==========================================================================
       PII RESTORED HIGHLIGHTING
       Bold colored text for ALL PII types in read-only messages.
       Same orange/amber color as the message input editor (MessageInput.styles.css).
       No links, no underlines — just bold colored text.
       
        Two modes controlled by CSS classes:
        - .pii-revealed: Original values shown in orange bold (warns sensitive data is exposed)
        - .pii-hidden: Placeholders shown in green bold (indicates data is safely anonymized)
       ========================================================================== */

    /* Base style for all restored PII — shared by both revealed and hidden modes.
       Uses bold colored text instead of background highlights for clean appearance. */
    :global(.read-only-message .pii-restored) {
        border-bottom: none;
        text-decoration: none !important;
        cursor: default;
        font-family: inherit;
        font-size: inherit;
        letter-spacing: inherit;
        font-weight: 600;
    }

    :global(.read-only-message .pii-restored[role="button"]) { cursor: pointer; }
    /* Keep source text canonical for native selection/copy. Generated visual text
       carries only the readable label and is never serialized as message data. */
    :global(.read-only-message .pii-restored.pii-compact-placeholder) {
        display: inline-block;
        font-size: 0;
        letter-spacing: 0;
    }
    :global(.read-only-message .pii-restored.pii-compact-placeholder::after) {
        content: attr(data-pii-display-label);
        font-size: var(--pii-display-font-size, var(--font-size-p));
        letter-spacing: var(--pii-display-letter-spacing, normal);
    }
    :global(.read-only-message .pii-restored[role="button"]:focus-visible) {
        outline: 2px solid currentColor;
        outline-offset: 2px;
    }

    /* REVEALED MODE: Orange/amber bold text — warns that sensitive data is exposed */
    :global(.read-only-message .pii-restored.pii-revealed) {
        color: #f59e0b;
    }

    /* HIDDEN MODE: Green-toned bold text — indicates data is safely anonymized.
       The original text is replaced by the placeholder in the DOM via ProseMirror,
       so no CSS overlay trick is needed. */
    :global(.read-only-message .pii-restored.pii-hidden) {
        color: #4ade80;
    }

    /* Override link styling when PII is inside an anchor tag (e.g. email auto-linked).
       PII values must NOT appear as clickable links — strip all link appearance. */
    :global(.read-only-message a .pii-restored),
    :global(.read-only-message .pii-restored a),
    :global(.read-only-message a.pii-restored),
    :global(.read-only-message .ProseMirror a .pii-restored),
    :global(.read-only-message .ProseMirror .pii-restored a),
    :global(.read-only-message .ProseMirror a.pii-restored) {
        -webkit-text-fill-color: inherit !important;
        color: inherit !important;
        text-decoration: none !important;
        pointer-events: none;
        cursor: default;
    }
</style>
