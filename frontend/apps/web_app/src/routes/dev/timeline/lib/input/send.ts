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
import { NeedsAccountError, visitor } from '../shell/visitor.svelte';
import { CannotAddError, sendParts, type Part } from './composerSend';
import { draftPlace, inField, takeSent, type Taken } from './drafts';
import { input, showToast } from './inputState.svelte';
import { routeText } from './modelChoice';
import { sendingWords } from './privateDetails.svelte';
import { S } from './strings';

/** Puts the chosen model in front of the first words (existing mention routing). */
function routed(parts: Part[]): Part[] {
	const at = parts.findIndex((p) => typeof p === 'string');
	if (at < 0) return parts;
	return parts.map((p, i) => (i === at ? routeText(p as string) : p));
}

/**
 * Sends the field's content to the place that is open now. Until it has left, the words stay in the
 * field and this place sends nothing else; other places can. What was typed meanwhile stays there.
 * Returns true when it went out and nothing is left in the draft of its place.
 */
export async function submit(content: Part[], taken: Taken): Promise<boolean> {
	const place = draftPlace();
	if (content.length === 0 || input.onTheWay.includes(place)) return false;
	input.onTheWay.push(place);
	input.notSent = null;
	const choicesEnd = sendingWords(content.filter((part) => typeof part === 'string'));
	let went = false;
	try {
		const parts = routed(content);
		const open = nav.open?.kind === 'card' ? nav.open : null;
		const overResult = input.overResult;
		// Read at the press, as all of the above: the person may have moved on before it leaves.
		const about = open && input.about?.cardId === open.id ? input.about : null;
		const drawn = ink.handedOff;
		// The one conversation belongs to an account; a visitor's question is a chat of its own.
		const conversation = visitor.here ? undefined : await loadConversation();
		const [words, ...more] = parts;
		// Words that name another card go the way of the conversation, which sends them there.
		const elsewhere = open && conversation && !drawn && more.length === 0 && typeof words === 'string'
			&& (await namesAnotherCard(words, open.id));
		if (open && !elsewhere) {
			await sendPartsToCard(open.id, about ? [...parts, about] : parts);
			// Only once: after that the chat itself knows what it is about.
			if (about && input.about === about) input.about = null;
		} else {
			if (conversation) {
				const words = parts.filter((p): p is string => typeof p === 'string').join('\n\n');
				await conversation.say(words, parts.filter((p): p is File => p instanceof File));
			} else await startNewChat(parts);
		}
		went = true;
		const empty = takeSent(place, taken);
		if (place === draftPlace()) {
			drawingSent();
			input.plusOpen = false;
			input.modelOpen = false;
		}
		// In the chat itself the sent words are the confirmation.
		if (overResult) showToast(drawn ? S.drawingSent : S.sentToChat);
		return empty;
	} catch (err) {
		console.error('[timeline/input] sending failed', err);
		// The words stay in the field, with a line above them that stays until the next try.
		// Technical reasons are in the log only.
		const reason = err instanceof CannotAddError || err instanceof NeedsAccountError ? err.message : '';
		if (inField(place)) input.notSent = reason;
		// They wait in the draft of their place.
		else showToast(reason || S.notSentElsewhere, true);
		return false;
	} finally {
		input.onTheWay = input.onTheWay.filter((p) => p !== place);
		choicesEnd(went);
	}
}

export async function startNewChat(parts: Part[]): Promise<void> {
	let chatId = crypto.randomUUID();
	// The app gives a visitor's chat an id of its own.
	await sendParts(chatId, parts, { onLocalMessage: (message) => (chatId = message.chat_id as typeof chatId) });
	nav.freshCardId = chatId;
}
