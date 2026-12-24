/**
 * A message whose confirmation was lost (the page was left right after sending it) is sent again by
 * the existing path when the page comes back. The server then says that it was answered long ago and
 * processes nothing. The existing path marks that message as sent, but its place in the chat's queue
 * stays taken, so the next message would wait behind it for nothing. Here that place is given up:
 * only when the server names the stored answer, and only once that answer is on this device, so the
 * next message never goes out without it. The next message itself is sent and checked as always.
 */
import { chatDB } from '@openmates/ui/src/services/db';
import { completePersonalChatMessage } from '@openmates/ui/src/services/personalChatTurnBarrier';
import { webSocketService } from '@openmates/ui/src/services/websocketService';

interface Finished {
	chat_id: string;
	message_id: string;
	assistant_message_id: string;
	new_messages_v: number;
}

const LOOK_EVERY_MS = 100;
const LOOK_FOR_MS = 30_000;

function isFinished(payload: unknown): payload is Finished {
	if (typeof payload !== 'object' || payload === null) return false;
	const p = payload as Record<string, unknown>;
	return (
		p.turn_already_completed === true &&
		typeof p.chat_id === 'string' &&
		typeof p.message_id === 'string' &&
		typeof p.assistant_message_id === 'string' &&
		Number.isSafeInteger(p.new_messages_v)
	);
}

async function answerIsHere({ chat_id, assistant_message_id }: Finished): Promise<boolean> {
	for (const end = Date.now() + LOOK_FOR_MS; Date.now() < end; ) {
		const answer = await chatDB.getMessage(assistant_message_id);
		if (answer?.chat_id === chat_id && answer.role === 'assistant') return true;
		await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY_MS));
	}
	return false;
}

/** Gives up the queue place of a message that the server had already answered. */
async function finishedBefore(payload: unknown): Promise<void> {
	if (!isFinished(payload) || !(await answerIsHere(payload))) return;
	if (completePersonalChatMessage(payload.chat_id, payload.message_id, payload.new_messages_v)) {
		console.info('[timeline/input] an earlier message was already answered; the next one can go');
	}
}

function onConfirmed(payload: unknown): void {
	finishedBefore(payload).catch((error: unknown) =>
		console.error('[timeline/input] the answer to an earlier message could not be read', error)
	);
}

function listen(): void {
	webSocketService.on('chat_message_confirmed', onConfirmed);
}
listen();
// Signing out takes every listener off the shared connection.
webSocketService.addEventListener('handlers_cleared', listen);
