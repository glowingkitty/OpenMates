/**
 * The text of a message as it is sent for a card (newAnswerPicture.ts): its words, and the tables
 * that belong to them. The app stores a table of an answer beside its words, so the number that was
 * asked for can stand only there. Tables are read from this device alone; what is private in them is
 * replaced with the rest of the text (askCard.ts).
 */
import { resolveEmbed } from '@openmates/ui/src/services/embedResolver';
import { embedIdsOf, openEmbed, wordsOf } from '../card/result';
import { sheetOf } from '../pictures/results/resultPicture';
import type { LatestMessage } from './chatContent';

/** Rows and letters of one table; the first ones say what it is about. */
const MOST_ROWS = 30;
const MOST_LETTERS = 4000;

export async function answerText(chatId: string, { role, content }: Pick<LatestMessage, 'role' | 'content'>): Promise<string> {
	const words = wordsOf(content);
	if (role !== 'assistant') return words;
	const tables: string[] = [];
	// The ids come last first.
	for (const id of embedIdsOf({ content }).reverse()) {
		const embed = await openEmbed(id, (one) => resolveEmbed(one, { chatId, localOnly: true }));
		if (embed?.key !== 'sheets-sheet') continue;
		const { title, headers, rows } = sheetOf(embed.content);
		let table = title;
		for (const line of [headers, ...rows.slice(0, MOST_ROWS)].map((cells) => cells.join(' | '))) {
			if (table.length + line.length > MOST_LETTERS) break;
			table += `\n${line}`;
		}
		tables.push(table.trim());
	}
	return [words, ...tables].filter(Boolean).join('\n\n');
}
