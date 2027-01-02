/**
 * The two system messages the orchestrator's answers leave in the conversation (wire
 * contract, section 3 "The answer"): which chats an answer touched, and an automatic
 * project switch. Anything that does not match exactly is ignored, never guessed.
 */
export type CardRelation = 'started' | 'changed' | 'talked_about';

export type OrchestratorEvent =
	| { type: 'orchestrator_answer_cards'; messageId: string; cards: { chatId: string; relation: CardRelation }[] }
	| { type: 'orchestrator_project_switch'; projectId: string | null };

const RELATIONS: ReadonlySet<unknown> = new Set<CardRelation>(['started', 'changed', 'talked_about']);

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseOrchestratorEvent(content: string): OrchestratorEvent | null {
	if (!content.includes('"orchestrator_')) return null;
	let value: unknown;
	try {
		value = JSON.parse(content);
	} catch (error) {
		console.warn('[timeline/conversation] unreadable orchestrator event', error);
		return null;
	}
	if (!isRecord(value)) return null;
	if (value.type === 'orchestrator_project_switch') {
		const id = value.project_id;
		return id === null || typeof id === 'string' ? { type: value.type, projectId: id } : null;
	}
	if (value.type === 'orchestrator_answer_cards' && typeof value.message_id === 'string' && Array.isArray(value.cards)) {
		const cards = value.cards.flatMap((card: unknown) =>
			isRecord(card) && typeof card.chat_id === 'string' && RELATIONS.has(card.relation)
				? [{ chatId: card.chat_id, relation: card.relation as CardRelation }]
				: []
		);
		return { type: value.type, messageId: value.message_id, cards };
	}
	return null;
}
