/**
 * Asks the back end which card a sentence belongs to (docs/plans/timeline-interface/
 * wire-contract.md, "Which card a sentence belongs to"). The server answers with the raw
 * answers of its decision model; the Rust core on this device turns them into a route.
 */
import { webSocketService } from '@openmates/ui/src/services/websocketService';

const ANSWER_MESSAGE = 'orchestrator_route';
/** The server gives up after two seconds; the rest is the way there and back. */
const ANSWER_TIMEOUT_MS = 2500;

/**
 * True once the server answered a question in this page. A server that never did may not know
 * the question at all, which is not the same as being late.
 */
let everAnswered = false;
let gaveUp = false;

/** `unavailable`: nobody answers such questions here, so nothing may be concluded from silence. */
export type Answers = { state: 'answered'; answers: unknown } | { state: 'late' } | { state: 'unavailable' };

/** A new connection may be to a server that knows the question. */
webSocketService.addEventListener('open', () => {
	gaveUp = false;
});

export async function askWhere(chatId: string, route: Record<string, unknown>): Promise<Answers> {
	if (gaveUp || !webSocketService.isConnected()) return { state: 'unavailable' };
	const requestId = crypto.randomUUID();
	return new Promise((resolve, reject) => {
		const finish = (settle: () => void): void => {
			clearTimeout(timer);
			webSocketService.off(ANSWER_MESSAGE, onAnswer);
			settle();
		};
		const onAnswer = (payload: unknown): void => {
			const answer = payload as { request_id?: unknown; answers?: unknown } | null;
			if (answer?.request_id !== requestId) return;
			everAnswered = true;
			finish(() => resolve({ state: 'answered', answers: answer.answers ?? null }));
		};
		const timer = setTimeout(() => {
			// Asked once and never answered: do not make every sentence wait for it.
			gaveUp = !everAnswered;
			finish(() => resolve({ state: everAnswered ? 'late' : 'unavailable' }));
		}, ANSWER_TIMEOUT_MS);
		webSocketService.on(ANSWER_MESSAGE, onAnswer);
		webSocketService
			.sendMessage('orchestrator_route_get', { request_id: requestId, chat_id: chatId, route })
			.catch((error: unknown) => finish(() => reject(error)));
	});
}
