/**
 * Model choice of the text field mapped onto the existing routing (no new mechanism):
 * Auto sends the text unchanged (the server picks), Fast and Thorough use the existing
 * model aliases (`@best-model:fast`, `@best-model:best`, the same mentions the current
 * composer's "@Fast" / "@Best" insert), and a model from the full list uses the existing
 * `applyChatModelSendRouting` with its exact `provider/model` selection.
 */
import {
	applyChatModelSendRouting,
	mentionPrefixSeparator
} from '@openmates/ui/src/components/enter_message/handlers/chatModelSendRouting';
import { input } from './inputState.svelte';
import { AGENTS, localAgents, type AgentChoice } from './localAgents.svelte';

export type PresetMode = 'auto' | 'fast' | 'thorough';

const ALIAS: Record<Exclude<PresetMode, 'auto'>, string> = { fast: 'fast', thorough: 'best' };

/** Presets need no storage: the choice applies to the next messages of this screen. */
export async function setModelMode(mode: PresetMode): Promise<void> {
	localAgents.chosen = null;
	input.model = mode;
	input.chosenModelId = null;
	input.chosenModelName = null;
}

/** New chats are answered by the agent on the person's computer; an open chat keeps what answers it. */
export function chooseAgent(choice: AgentChoice): void {
	localAgents.chosen = choice;
	input.model = 'agent';
	input.chosenModelId = null;
	input.chosenModelName = AGENTS[choice.agent].name;
}

export function chooseModel(selection: string, name: string): void {
	localAgents.chosen = null;
	input.model = 'chosen';
	input.chosenModelId = selection;
	input.chosenModelName = name;
}

/** The text as it is sent, with the model routing of the current choice in front. */
export function routeText(text: string): string {
	if (/@(?:ai-model|best-model):/.test(text)) return text;
	if (input.model === 'fast' || input.model === 'thorough') {
		return `@best-model:${ALIAS[input.model]}${mentionPrefixSeparator(text)}${text}`;
	}
	if (input.model === 'chosen' && input.chosenModelId) {
		return applyChatModelSendRouting(text, input.chosenModelId);
	}
	return text;
}
