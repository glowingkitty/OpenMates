/**
 * Chats of a project as small cards: the timeline's own card for that chat (chat A's
 * data/cards.svelte.ts: title, state, picture) when this build has it. The module is looked up
 * with import.meta.glob so this area builds and deploys independently of the shell's order.
 */
import type { TimelineCard } from '../core/types';

type CardsModule = { cardById: (id: string) => TimelineCard | undefined };

const modules = import.meta.glob<CardsModule>('../data/cards.svelte.ts', { eager: true });
const cards: CardsModule | undefined = Object.values(modules)[0];

export function timelineCard(chatId: string): TimelineCard | undefined {
	return cards?.cardById(chatId);
}

/** The timeline's card of a chat; one the timeline does not list yet gets a card with its name, so its picture is found too. */
export function cardOfChat(chatId: string, title: string): TimelineCard {
	return timelineCard(chatId) ?? { id: chatId, chatId, source: 'chat', state: 'done', title, time: 0 };
}
