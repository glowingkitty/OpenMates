/**
 * Modules of other areas that area C calls (CONTRACT.md "Data modules"), loaded only when
 * they exist. The areas are built in parallel; `import.meta.glob` resolves to an empty map
 * while a file is missing, so this folder builds before the others land and lights up the
 * moment they do. Missing modules are reported as `undefined`, and the UI then shows the
 * part as not built instead of faking it.
 */
import type { Chat } from '@repo/ui';
import type { CardMeta, TimelineCard } from '../core/types';

interface CardsModule {
	timeline: { all: TimelineCard[] };
	cardById(id: string): TimelineCard | undefined;
}
interface CardMetaModule {
	readCardMeta(chat: Chat): Promise<CardMeta | undefined>;
}
interface CallModule {
	startCall(): Promise<void> | void;
}
interface ConversationModule {
	say(text: string, attachments?: File[]): Promise<void>;
}

const cards = import.meta.glob<CardsModule>('../data/cards.svelte.ts');
const cardMeta = import.meta.glob<CardMetaModule>('../data/cardMeta.ts');
const call = import.meta.glob<CallModule>('../call/api.svelte.ts');
const conversation = import.meta.glob<ConversationModule>('../conversation/api.svelte.ts');

async function first<T>(map: Record<string, () => Promise<T>>): Promise<T | undefined> {
	const load = Object.values(map)[0];
	return load ? load() : undefined;
}

export const loadCards = (): Promise<CardsModule | undefined> => first(cards);
export const loadCardMeta = (): Promise<CardMetaModule | undefined> => first(cardMeta);
export const loadCall = (): Promise<CallModule | undefined> => first(call);
export const loadConversation = (): Promise<ConversationModule | undefined> => first(conversation);
