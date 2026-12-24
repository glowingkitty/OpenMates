/**
 * Modules of other areas that area C calls (CONTRACT.md "Data modules"), loaded only when
 * they exist. The areas are built in parallel; `import.meta.glob` resolves to an empty map
 * while a file is missing, so this folder builds before the others land and lights up the
 * moment they do. Missing modules are reported as `undefined`, and the UI then leaves
 * the part out instead of faking it.
 */
import type { Chat } from '@repo/ui';
import type { CardMeta, CardPicture, TimelineCard } from '../core/types';

interface CardsModule {
	timeline: { all: TimelineCard[] };
	cardById(id: string): TimelineCard | undefined;
	chatLook(id: string): { icon?: string; category?: string } | undefined;
}
interface PicturesModule {
	/** The picture the card shows on the timeline; undefined until there is one. */
	pictureOf(card: TimelineCard): CardPicture | undefined;
}
interface CardMetaModule {
	readCardMeta(chat: Chat): Promise<CardMeta | undefined>;
}
export interface CallModule {
	/** A tap on the big button starts a call; false: it dictates. */
	tapCalls: boolean;
	/** Has to be called inside the tap itself: a phone allows sound only then. */
	startCall(): Promise<void>;
}
interface ConversationModule {
	say(text: string, attachments?: File[]): Promise<void>;
}

interface ForYouModule {
	forYou: { error: string | null };
	/** Saves the idea as a chat and returns the chat's id; null with the reason in `forYou.error`. */
	openForYou(sourceId: string): Promise<string | null>;
}

const cards = import.meta.glob<CardsModule>('../data/cards.svelte.ts');
const pictures = import.meta.glob<PicturesModule>('../data/cardPictures.svelte.ts');
const cardMeta = import.meta.glob<CardMetaModule>('../data/cardMeta.ts');
const forYou = import.meta.glob<ForYouModule>('../data/forYou.svelte.ts');
const call = import.meta.glob<CallModule>('../call/api.svelte.ts');
const conversation = import.meta.glob<ConversationModule>('../conversation/api.svelte.ts');

async function first<T>(map: Record<string, () => Promise<T>>): Promise<T | undefined> {
	const load = Object.values(map)[0];
	return load ? load() : undefined;
}

export const loadCards = (): Promise<CardsModule | undefined> => first(cards);
export const loadPictures = (): Promise<PicturesModule | undefined> => first(pictures);
export const loadCardMeta = (): Promise<CardMetaModule | undefined> => first(cardMeta);
export const loadForYou = (): Promise<ForYouModule | undefined> => first(forYou);
export const loadCall = (): Promise<CallModule | undefined> => first(call);
export const loadConversation = (): Promise<ConversationModule | undefined> => first(conversation);
