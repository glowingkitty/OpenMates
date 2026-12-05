/**
 * Shared interfaces for data-driven embed fullscreen routing.
 *
 * Instead of ActiveChat extracting fields from decodedContent and passing
 * individual props, each fullscreen component receives a standardized `data`
 * prop and extracts its own fields internally.
 *
 * Architecture: docs/architecture/frontend/data-driven-embed-fullscreen-routing.md
 */

/** Raw embed data passed to every fullscreen component via the `data` prop */
export interface EmbedFullscreenRawData {
	embedType?: string;
	/** A newly created file opens with its editor active. */
	openInEditMode?: boolean;
	decodedContent: Record<string, unknown>;
	attrs?: Record<string, unknown>;
	embedData?: Record<string, unknown>;
	focusChildEmbedId?: string | null;
	restoreFromPip?: boolean;
	/** Quote text to highlight in the fullscreen content (from source quote block click) */
	highlightQuoteText?: string | null;
	/** Line range to highlight in a code embed fullscreen (from #L42 / #L10-L20 suffix) */
	focusLineRange?: { start: number; end: number } | null;
	/** Sheet cell/range to highlight in sheet fullscreen (from #cell/#range suffix) */
	focusSheetRange?: string | null;
	/** Ordered embed ids from the current chat, used by fullscreen tools such as Code Run. */
	chatEmbedIds?: string[];
}

/** Common props ALL fullscreen components share (passed as top-level props, not inside data) */
export interface EmbedFullscreenCommonProps {
	onClose: () => void;
	embedId?: string;
	hasPreviousEmbed?: boolean;
	hasNextEmbed?: boolean;
	onNavigatePrevious?: () => void;
	onNavigateNext?: () => void;
	navigateDirection?: 'previous' | 'next' | null;
	showChatButton?: boolean;
	onShowChat?: () => void;
}

/** Workspace-owned restoration state, inherited by nested fullscreen results. */
export const EMBED_CHAT_CONTEXT = Symbol('embed-chat-context');
/** Independent viewers inherit their host's close policy through nested renderers. */
export const EMBED_FULLSCREEN_LIFETIME_CONTEXT = Symbol('embed-fullscreen-lifetime');
export interface EmbedFullscreenLifetimeContext {
	readonly closeOnChatSelection: boolean;
}
/** Captured source chat for embed views, including imperative TipTap roots. */
export const EMBED_SOURCE_CHAT_CONTEXT = Symbol('embed-source-chat-context');
export interface EmbedSourceChatContext {
	readonly chatId: string | null;
	/** Lookup owner, also populated for normal owner chats; not a follow-up destination. */
	readonly lookupChatId?: string | null;
	/** Explicit host policy. Private interaction requires this to be false. */
	readonly isReadOnly?: boolean;
	/** Standalone host’s authenticated permission to hand off to a new chat. Omit for chat and Apps contexts. */
	readonly canStartFollowup?: boolean;
	readonly followupEmbedId?: string | null;
	readonly followupEmbedType?: string | null;
	readonly followupProject?: { projectId: string; projectName: string };

	/** Read-only public lookup scope; never a follow-up destination. */
	readonly exampleChatId?: string | null;
}
export interface EmbedChatContext {
	readonly showChatButton: boolean;
	/** Split movement belongs to the workspace, including nested result panes. */
	readonly isSplitPane?: boolean;
	/** Parent already resolved this embed before mounting its fullscreen. */
	readonly resolvedEmbedId?: string | null;
	/** This exact viewer replaces an already-visible host frame; skip its entrance. */
	readonly presentedEmbedId?: string | null;
	onShowChat: () => void;
}
