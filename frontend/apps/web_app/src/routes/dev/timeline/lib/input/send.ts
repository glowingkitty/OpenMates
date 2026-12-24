/**
 * Where typed or dictated words go (CONTRACT.md "Routing"): a card's chat is open ->
 * `sendToCard`; otherwise -> `say()` of the one conversation (chat D). Until chat D's module
 * exists, words typed with no card open start a normal new chat through the existing send
 * path, and that card is large under Now for that moment (`nav.freshCardId`).
 */
import { nav } from '../core/nav.svelte';
import { sendPartsToCard } from '../card/api';
import { loadConversation } from '../card/peers';
import { namesAnotherCard } from '../data/routing.svelte';
import { drawingSent } from '../draw/handoff';
import { ink } from '../draw/ink.svelte';
import { NotSentError, sendParts, type Part } from './composerSend';
import { clearAttachments, input, showToast } from './inputState.svelte';
import { routeText } from './modelChoice';
import { S } from './strings';

/** The draft of the text field; kept while the field is closed. */
export const draft = { html: '' };

/** Puts the chosen model in front of the first words (existing mention routing). */
function routed(parts: Part[]): Part[] {
	const at = parts.findIndex((p) => typeof p === 'string');
	if (at < 0) return parts;
	return parts.map((p, i) => (i === at ? routeText(p as string) : p));
}

/** Sends the field's content. Returns true when it went out; the field then empties and closes itself. */
export async function submit(content: Part[]): Promise<boolean> {
	if (content.length === 0) return false;
	input.sending = true;
	input.notSent = null;
	try {
		const parts = routed(content);
		const open = nav.open?.kind === 'card' ? nav.open : null;
		const inResult = open?.mode === 'result';
		const drawn = ink.handedOff;
		const conversation = await loadConversation();
		const [words, ...more] = parts;
		// Words that name another card go the way of the conversation, which sends them there.
		const elsewhere = open && conversation && !drawn && more.length === 0 && typeof words === 'string'
			&& (await namesAnotherCard(words, open.id));
		if (open && !elsewhere) {
			await sendPartsToCard(open.id, parts);
		} else {
			if (conversation) {
				const words = parts.filter((p): p is string => typeof p === 'string').join('\n\n');
				await conversation.say(words, parts.filter((p): p is File => p instanceof File));
			} else await startNewChat(parts);
		}
		clearAttachments();
		drawingSent();
		input.plusOpen = false;
		input.modelOpen = false;
		if (inResult) showToast(drawn ? S.drawingSent : S.sentToChat);
		return true;
	} catch (err) {
		console.error('[timeline/input] sending failed', err);
		// The words stay in the field, with a line above them that stays until the next try.
		input.notSent = err instanceof NotSentError ? '' : err instanceof Error ? err.message : String(err);
		return false;
	} finally {
		input.sending = false;
	}
}

async function startNewChat(parts: Part[]): Promise<void> {
	const chatId = crypto.randomUUID();
	await sendParts(chatId, parts);
	nav.freshCardId = chatId;
}
