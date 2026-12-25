/** Where a card under Next or For you leads, the same from the list and from the strip above the input. */
import type { TimelineCard } from '../core/types';
import { go, openCard, openChatOf } from '../core/nav.svelte';

/** The page of the workflow or task, an idea with its question, else the chat; undefined when it leads nowhere yet. */
export function openPlan({ id, source, sourceId, chatId }: TimelineCard): (() => void) | undefined {
	if (source === 'workflow_run' && sourceId) return () => go({ view: 'workflow', workflowId: sourceId });
	if (source === 'task' && sourceId) return () => go({ view: 'task', taskId: sourceId });
	if (source === 'suggestion') return () => openCard(id);
	if (chatId) return () => openChatOf(chatId);
	return undefined;
}
