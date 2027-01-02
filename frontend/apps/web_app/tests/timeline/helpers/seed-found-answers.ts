/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
/**
 * Five finished chats whose answers found something: flights, videos, recipes, places and events.
 * Questions, answers and results are those of the published example chats, word for word as they are
 * stored, so nothing is searched here. Only the ids are new, and the parts of an answer that point at
 * something it made itself (a table) are left out: this is about what an answer found.
 */
import type { Page } from '@playwright/test';
import type { ExampleChat } from '../../../../../packages/ui/src/demo_chats/types';
import type { FinishedChat } from './store-finished-chats';

const { randomUUID } = require('node:crypto');
const { creativityDrawingMeetupsBerlinChat } = require('../../../../../packages/ui/src/demo_chats/data/example_chats/creativity-drawing-meetups-berlin');
const { flightsBerlinBangkokChat } = require('../../../../../packages/ui/src/demo_chats/data/example_chats/flights-berlin-to-bangkok');
const { quietCafesTempelhoferFeldChat } = require('../../../../../packages/ui/src/demo_chats/data/example_chats/quiet-cafes-tempelhofer-feld');
const { ragExplainedVideosChat } = require('../../../../../packages/ui/src/demo_chats/data/example_chats/rag-explained-videos');
const { vegetarianRecipesFromFridgeVegetablesChat } = require('../../../../../packages/ui/src/demo_chats/data/example_chats/vegetarian-recipes-from-fridge-vegetables');
const words = require('../../../../../packages/ui/src/i18n/locales/en.json');
const { storeFinishedChats } = require('./store-finished-chats');

/** The template that shows what each chat found, oldest chat first. */
const FOUND: [string, ExampleChat][] = [
	['timetable', creativityDrawingMeetupsBerlinChat],
	['place', quietCafesTempelhoferFeldChat],
	['recipe', vegetarianRecipesFromFridgeVegetablesChat],
	['videos', ragExplainedVideosChat],
	['flight', flightsBerlinBangkokChat]
];
/** A stored table of an answer. */
const OWN_TABLE = /```json\s*\{"type": "sheet"[^}]*\}\s*```/g;

export interface FoundChat {
	id: string;
	template: string;
	title: string;
}

function text(key: string): string {
	let at: unknown = words;
	for (const part of key.split('.')) at = (at as Record<string, unknown> | undefined)?.[part];
	const found = typeof at === 'string' ? at : (at as { text?: unknown } | undefined)?.text;
	if (typeof found !== 'string' || !found) throw new Error(`The example chats have no text ${key}`);
	return found;
}

function finished(chat: ExampleChat, at: number): FinishedChat {
	const said = (role: string) => chat.messages.filter((m) => m.role === role).map((m) => text(m.content));
	const embeds = chat.embeds ?? [];
	const ids = new Map(embeds.map((embed) => [embed.embed_id, randomUUID() as string]));
	const renewed = (stored: string) => [...ids].reduce((now, [old, id]) => now.replaceAll(old, id), stored);
	const appOf = (id: string) => {
		const content = embeds.find((embed) => embed.embed_id === id)?.content ?? '';
		return { appId: content.match(/^app_id: (\S+)/m)?.[1] ?? 'web', skillId: content.match(/^skill_id: (\S+)/m)?.[1] ?? 'search' };
	};
	return {
		id: randomUUID(),
		title: text(chat.title),
		icon: chat.icon,
		category: chat.category,
		question: said('user')[0],
		answer: renewed(said('assistant')[0].replace(OWN_TABLE, '')),
		at,
		embeds: embeds.map((embed) => ({
			id: ids.get(embed.embed_id) as string,
			type: embed.type,
			...appOf(embed.parent_embed_id ?? embed.embed_id),
			content: renewed(embed.content),
			...(embed.parent_embed_id && ids.has(embed.parent_embed_id) ? { parentId: ids.get(embed.parent_embed_id) } : {})
		}))
	};
}

/** Stores the five chats on the account signed in on `page`. `page` is left on another address. */
export async function seedFoundAnswers(page: Page): Promise<FoundChat[]> {
	const now = Math.floor(Date.now() / 1000);
	const chats = FOUND.map(([, chat], i) => finished(chat, now - 60 * (FOUND.length - i)));
	await storeFinishedChats(page, chats);
	return chats.map(({ id, title }, i) => ({ id, title, template: FOUND[i][0] }));
}
