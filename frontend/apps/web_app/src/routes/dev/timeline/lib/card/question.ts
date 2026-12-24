/**
 * The "Needs your input" question of an opened card. Sources, in order, all real:
 * 1. the stored card question (TimelineCard.question / CardMeta.question, back end B);
 * 2. an unanswered interactive *choice* question in the chat's newest answer (the existing
 *    ```interactive_question``` blocks), mapped onto the timeline's question shape.
 * Nothing is invented: without either source the card has no question. Answers to a mapped
 * interactive question go back in the existing response format, so the current app reads
 * them as answered.
 */
import type { Message } from '@repo/ui';
import type { ChoiceQuestionData } from '@openmates/ui/src/components/interactive_questions/types';
import {
	findSubsequentResponse,
	formatInteractiveQuestionUserResponse,
	parseInteractiveQuestionPayloadCandidate
} from '@openmates/ui/src/components/interactive_questions/utils/questionState';
import type { CardQuestion, QuestionChoice } from '../core/types';
import type { ThreadMessage } from '../chat/thread.svelte';

export interface OpenQuestion {
	question: CardQuestion;
	/** Set when the question comes from an interactive question in the chat. */
	interactive?: ChoiceQuestionData;
}

const BLOCK_RE = /```interactive_question\s*([\s\S]*?)\s*```/g;

/** Choices that mean "take a photo" or "upload a file" act directly (prototype q1). */
function actionOf(text: string): QuestionChoice['action'] {
	const t = text.toLowerCase();
	if (/\b(take|make) a (photo|picture)\b/.test(t)) return 'camera';
	if (/\bupload\b/.test(t)) return 'file';
	return 'answer';
}

function asHistory(messages: ThreadMessage[]): Message[] {
	return messages.map((m) => ({
		message_id: m.id,
		chat_id: '',
		role: m.role,
		content: m.content,
		created_at: m.createdAt,
		status: 'synced'
	})) as Message[];
}

/** Newest unanswered choice question of the chat, if the newest answer carries one. */
export function interactiveQuestionOf(messages: ThreadMessage[]): OpenQuestion | undefined {
	let newest: ThreadMessage | undefined;
	for (let i = messages.length - 1; i >= 0 && !newest; i--) {
		if (messages[i].role === 'assistant') newest = messages[i];
	}
	if (!newest || newest.streaming) return undefined;
	const blocks = [...newest.content.matchAll(BLOCK_RE)];
	const history = asHistory(messages);
	for (let i = blocks.length - 1; i >= 0; i--) {
		const payload = parseInteractiveQuestionPayloadCandidate(blocks[i][1]);
		if (!payload || payload.type !== 'choice') continue;
		if (findSubsequentResponse(history, payload.id)) continue;
		const before = newest.content.slice(0, blocks[i].index ?? 0).replace(BLOCK_RE, '').trim();
		return {
			interactive: payload,
			question: {
				heading: payload.question,
				text: before.split(/\n{2,}/).at(-1)?.replace(/[*_#>`]/g, '').trim() ?? '',
				multiple: payload.multiple,
				choices: payload.options.map((o) => ({ id: o.id, label: o.text, action: actionOf(o.text) }))
			}
		};
	}
	return undefined;
}

/** The message that answers a question with the picked choices. */
export function answerText(open: OpenQuestion, picked: QuestionChoice[]): string {
	if (open.interactive) {
		return formatInteractiveQuestionUserResponse(open.interactive, {
			id: open.interactive.id,
			selection: picked.map((c) => c.id)
		});
	}
	return picked.map((c) => c.label).join(', ');
}
