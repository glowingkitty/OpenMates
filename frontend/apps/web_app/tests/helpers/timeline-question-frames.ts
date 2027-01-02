/**
 * What the page and the server say to each other about a question, over all connections, so also
 * after the page was loaded again. Only types and ids are kept, no words of a message.
 */
import type { Page, WebSocket } from '@playwright/test';

/** With one of these a question leaves the page. */
const ASKING = ['chat_turn_admit', 'chat_turn_preflight', 'chat_message_added'];
const ANSWERS_TO_ASKING = ['chat_turn_preflight_ack', 'chat_message_confirmed', 'error'];

type QuestionFrame = { sent: boolean; type: string; chat?: string; message?: string; turn?: string; code?: string };

const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

/** Call it before anybody signs in: only connections opened afterwards are seen. The list grows by itself. */
function watchQuestionFrames(page: Page): QuestionFrame[] {
	const frames: QuestionFrame[] = [];
	const note = (sent: boolean, raw: string | Buffer): void => {
		let frame: { type?: unknown; payload?: Record<string, unknown> };
		try {
			frame = JSON.parse(raw.toString());
		} catch {
			// Heartbeats are no messages of the app.
			return;
		}
		const type = text(frame?.type);
		if (!type) return;
		const body = frame.payload ?? {};
		const inner = (body.message && typeof body.message === 'object' ? body.message : {}) as Record<string, unknown>;
		frames.push({
			sent,
			type,
			chat: text(body.chat_id) ?? text(inner.chat_id),
			message: text(body.message_id) ?? text(inner.message_id),
			turn: text(body.turn_id),
			code: text(body.code)
		});
	};
	page.on('websocket', (socket: WebSocket) => {
		socket.on('framesent', ({ payload }) => note(true, payload));
		socket.on('framereceived', ({ payload }) => note(false, payload));
	});
	return frames;
}

/** The times the question of this chat left the page, from position `from` on. */
const asked = (frames: QuestionFrame[], chat: string, from = 0): QuestionFrame[] =>
	frames.slice(from).filter((f) => f.sent && f.chat === chat && ASKING.includes(f.type));

/** What the server replied to exactly this sending. */
function repliesTo(frames: QuestionFrame[], asking: QuestionFrame): QuestionFrame[] {
	return frames
		.slice(frames.indexOf(asking) + 1)
		.filter(
			(f) =>
				!f.sent &&
				ANSWERS_TO_ASKING.includes(f.type) &&
				((!!asking.turn && f.turn === asking.turn) || (!!asking.message && f.message === asking.message))
		);
}

const received = (frames: QuestionFrame[], type: string, chat: string): QuestionFrame[] =>
	frames.filter((f) => !f.sent && f.type === type && f.chat === chat);

export { watchQuestionFrames, asked, repliesTo, received };
export type { QuestionFrame };
