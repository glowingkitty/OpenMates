/**
 * A finished chat of short messages: several of them are on the screen at once when it is opened,
 * so a message that appears late is seen. Stored encrypted; no inference runs.
 */
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { storeFinishedChats } from './store-finished-chats';

export async function seedShortTalk(page: Page): Promise<{ kind: string; chatId: string; title: string }> {
	const chatId = randomUUID();
	const title = 'Soup for the weekend';
	await storeFinishedChats(page, [
		{
			id: chatId,
			title,
			icon: 'utensils',
			category: 'cooking_food',
			question: 'Which soup is good for ten people?',
			between: [
				{ role: 'assistant', content: 'Lentil soup. It is cheap and keeps well.' },
				{ role: 'user', content: 'Can I cook it the day before?' },
				{ role: 'assistant', content: 'Yes, it even tastes better then.' },
				{ role: 'user', content: 'How many lentils do I need?' },
				{ role: 'assistant', content: 'About 800 grams, plus two litres of stock.' },
				{ role: 'user', content: 'And what goes with it?' },
				{ role: 'assistant', content: 'Fresh bread and a little yoghurt.' },
				{ role: 'user', content: 'Can it be frozen?' }
			],
			answer: 'Yes, for about three months.',
			at: Math.floor(Date.now() / 1000) - 40,
			embeds: []
		}
	]);
	return { kind: 'talk', chatId, title };
}
