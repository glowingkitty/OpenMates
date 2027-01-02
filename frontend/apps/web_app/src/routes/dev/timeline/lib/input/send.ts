/**
 * Where typed or dictated words go (CONTRACT.md "Routing"): a card is open -> `sendToCard`;
 * otherwise, and with the conversation opened over a card -> `say()` (conversation/api). That one
 * puts words typed in the opened conversation or in a call into the conversation, and gives a
 * question asked on the timeline a chat and a card of its own.
 */
import { nav } from '../core/nav.svelte';
import { sendPartsToCard } from '../card/api';
import { loadConversation } from '../card/peers';
import { drawingSent } from '../draw/handoff';
import { ink } from '../draw/ink.svelte';
import { NeedsAccountError, visitor } from '../shell/visitor.svelte';
import { CannotAddError, sendParts, type Part } from './composerSend';
import { draftPlace, inField, takeSent, type Taken } from './drafts';
import { clearStoredDraft } from './storedDraft';
import { input, showToast } from './inputState.svelte';
import { routeText } from './modelChoice';
import { sendingWords } from './privateDetails.svelte';
import { S } from './strings';

/** Names what the question is about: a stored result behind the words, an article in front of them. */
function withAbout(parts: Part[], about: typeof input.about): Part[] {
	if (!about) return parts;
	if (!('mention' in about)) return [...parts, about];
	const at = parts.findIndex((p) => typeof p === 'string');
	return at < 0 ? [about.mention, ...parts] : parts.map((p, i) => (i === at ? `${about.mention} ${p as string}` : p));
}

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
		const inFront = nav.drawer;
		const open = nav.open?.kind === 'card' && !inFront ? nav.open : null;
		const overResult = input.overResult && !inFront;
		// Read at the press, as all of the above: the person may have moved on before it leaves.
		const about = open && input.about?.cardId === open.id ? input.about : null;
		const drawn = ink.handedOff;
		// The one conversation belongs to an account; a visitor's question is a chat of its own.
		const conversation = visitor.here ? undefined : await loadConversation();
		// With a card open its chat gets exactly these words, whatever they name (owner, 25 Dec).
		if (open) {
			await sendPartsToCard(open.id, withAbout(parts, about));
			// Only once: after that the chat itself knows what it is about.
			if (about && input.about === about) input.about = null;
		} else {
			if (conversation) {
				const words = parts.filter((p): p is string => typeof p === 'string').join('\n\n');
				await conversation.say(words, parts.filter((p): p is File => p instanceof File));
			} else await startNewChat(parts);
		}
		went = true;
		// A draft that this chat had stored was sent with it: the app's own service deletes it.
		if (open) clearStoredDraft(open.id).catch((err: unknown) => console.error('[timeline/input] the stored draft was not deleted', err));
		const empty = takeSent(place, taken);
		if (place === draftPlace()) {
			// Strokes on a result under the conversation are not part of what was said in it.
			if (!inFront) drawingSent();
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
	// From the first moment of the card on. The app gives a visitor's chat an id of its own.
	await sendParts(crypto.randomUUID(), parts, { onLocalMessage: (message) => (nav.freshCardId = message.chat_id) });
}
